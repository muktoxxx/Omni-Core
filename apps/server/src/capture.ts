/**
 * Capture: voice note / typed sentence → understood actions → (after the user's preview)
 * real tasks, reminders, projects, notes and log entries.
 *
 * Transcription is pluggable and optional. In order:
 *   1. a transcript the client already made (browser/Android speech recognition) — no keys;
 *   2. an OpenAI-compatible Whisper endpoint (STT_BASE_URL / STT_API_KEY / STT_MODEL);
 *   3. a local command (STT_COMMAND, e.g. whisper-cli) run without a shell.
 * Understanding uses the configured AI model when there is one, and always falls back to the
 * deterministic parser, so capture works with AI_PROVIDER=none and no keys at all.
 * Nothing is applied without the preview step: /capture/understand only proposes.
 */
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import {
  cleanCaptureAction,
  extractActions,
  projects,
  understandCapture,
  type CaptureAction,
} from "@omnicore/core";
import { asc } from "drizzle-orm";
import type { AppContext } from "./context.js";

const run = promisify(execFile);

export class CaptureError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const AUDIO_EXT: Record<string, string> = {
  "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/mpeg": "mp3",
  "audio/wav": "wav", "audio/x-wav": "wav", "audio/aac": "aac", "audio/flac": "flac",
};

export function transcriptionStatus(ctx: AppContext) {
  const c = ctx.config;
  return {
    clientTranscript: true,
    whisperApi: !!c.STT_BASE_URL,
    localCommand: !!c.STT_COMMAND,
    model: c.STT_BASE_URL ? c.STT_MODEL : null,
    aiUnderstanding: ctx.ai.enabled,
  };
}

/** Keep the recording in the vault (attachments/voice/…) so it is the user's file, not a blob. */
export async function saveAudio(ctx: AppContext, base64: string, mime: string): Promise<string> {
  const ext = AUDIO_EXT[mime.split(";")[0]!.trim().toLowerCase()];
  if (!ext) throw new CaptureError("bad_audio_type", `Audio type ${mime} isn't supported — record in the app or send webm/ogg/mp4/mp3/wav.`, 415);
  const buf = Buffer.from(base64, "base64");
  if (!buf.length || buf.length > 25 * 1024 * 1024) throw new CaptureError("bad_audio_size", "Audio must be between 1 byte and 25 MB.", 413);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const rel = `attachments/voice/${stamp}.${ext}`;
  const abs = join(ctx.vault.root, rel);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, buf);
  return rel;
}

async function transcribeWithApi(ctx: AppContext, audioPath: string): Promise<string> {
  const { readFile } = await import("node:fs/promises");
  const buf = await readFile(join(ctx.vault.root, audioPath));
  try {
    const text = await ctx.ai.transcribe(new Uint8Array(buf), audioPath.split("/").pop() ?? "voice.webm", "audio/webm");
    if (!text.trim()) throw new CaptureError("stt_empty", "The transcription server returned no text for that recording.", 502);
    return text.trim();
  } catch (e) {
    if (e instanceof CaptureError) throw e;
    throw new CaptureError("stt_failed", `Transcription failed: ${(e as Error).message.slice(0, 200)} Check STT_BASE_URL / STT_API_KEY / STT_MODEL.`, 502);
  }
}

async function transcribeWithCommand(ctx: AppContext, audioPath: string): Promise<string> {
  const abs = join(ctx.vault.root, audioPath);
  // No shell: split on spaces, {file} is one argument. Quoted args are not supported (documented).
  const parts = ctx.config.STT_COMMAND!.split(/\s+/).filter(Boolean).map((p) => p.replaceAll("{file}", abs));
  if (!parts.length) throw new CaptureError("stt_unconfigured", "STT_COMMAND is empty.", 503);
  try {
    const { stdout } = await run(parts[0]!, parts.slice(1), { timeout: 180_000, maxBuffer: 4 * 1024 * 1024 });
    const text = stdout.trim();
    if (!text) throw new CaptureError("stt_empty", "The local transcription command produced no text.", 502);
    return text;
  } catch (e) {
    if (e instanceof CaptureError) throw e;
    throw new CaptureError("stt_failed", `Local transcription command failed: ${(e as Error).message.slice(0, 200)}`, 502);
  }
}

export interface UnderstandInput {
  text?: string;
  transcript?: string;
  audioBase64?: string;
  audioMime?: string;
  source?: string;
}

export async function understand(ctx: AppContext, input: UnderstandInput) {
  let audioPath: string | null = null;
  if (input.audioBase64) audioPath = await saveAudio(ctx, input.audioBase64, input.audioMime ?? "audio/webm");

  let transcript = (input.transcript ?? input.text ?? "").trim();
  let transcribedBy: string | null = transcript ? "client" : null;
  if (!transcript && audioPath) {
    if (ctx.config.STT_BASE_URL) { transcript = await transcribeWithApi(ctx, audioPath); transcribedBy = "whisper-api"; }
    else if (ctx.config.STT_COMMAND) { transcript = await transcribeWithCommand(ctx, audioPath); transcribedBy = "local-command"; }
    else {
      throw new CaptureError(
        "no_transcriber",
"Recording saved, but this browser gave no transcript and no transcriber is configured on the server. " +
          "Type or dictate the words instead (no keys needed), use the Android app, or set STT_BASE_URL / STT_COMMAND in .env.",
        503,
      );
    }
  }
  if (!transcript) throw new CaptureError("empty_capture", "Nothing to understand — record, dictate, or type something first.");

  const known = ctx.db.select({ slug: projects.slug, title: projects.title }).from(projects).orderBy(asc(projects.title)).all();
  let summary = "";
  let actions: CaptureAction[] = [];
  let understoodBy = "rules";
  if (ctx.ai.enabled) {
    try {
      // Capture is interactive: a slow local model must not hold the preview
      // hostage for the full AI timeout (90 s seen live). Past the budget the
      // deterministic parser below answers instantly instead.
      const r = await extractActions({ db: ctx.db, ai: ctx.ai, semantic: ctx.semantic, nag: ctx.nag }, transcript, { timeoutMs: ctx.config.CAPTURE_AI_TIMEOUT_SECONDS * 1000 });
      if (r.actions.length) {
        actions = r.actions;
        summary = r.summary;
        understoodBy = `ai:${r.provider}/${r.model}`;
      }
    } catch {
      /* model down or unusable — the rule parser below still gets it done */
    }
  }
  if (!actions.length) {
    const r = understandCapture(transcript, { timeZone: ctx.config.TIMEZONE, projects: known });
    actions = r.actions;
    summary = r.summary;
    understoodBy = "rules";
  }
  if (!actions.length) {
    actions = [{ kind: "note", title: transcript.slice(0, 80), body: transcript, tags: [], confidence: 0.4, source: transcript }];
    summary = "Kept as a note.";
  }

  const id = `cap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  ctx.db.$client
    .prepare("INSERT INTO captures(id, source, transcript, audio_path, actions, status, created_at) VALUES (?, ?, ?, ?, ?, 'preview', ?)")
    .run(id, input.source ?? (audioPath ? "voice" : "text"), transcript, audioPath, JSON.stringify(actions), new Date().toISOString());
  return { id, transcript, audioPath, transcribedBy, understoodBy, summary, actions };
}

export interface AppliedItem { kind: string; title: string; ref: string }

/** Apply the (possibly edited) preview. Every action is re-validated here — client JSON is untrusted. */
export async function applyCapture(ctx: AppContext, captureId: string | undefined, rawActions: unknown[]): Promise<{ applied: AppliedItem[]; notePath: string }> {
  const actions = rawActions.map(cleanCaptureAction).filter((a): a is CaptureAction => !!a).slice(0, 20);
  if (!actions.length) throw new CaptureError("no_actions", "Nothing valid to apply — check the preview and try again.");

  const row = captureId
    ? (ctx.db.$client.prepare("SELECT transcript, audio_path, status FROM captures WHERE id = ?").get(captureId) as
        | { transcript: string; audio_path: string | null; status: string }
        | undefined)
    : undefined;
  if (captureId && !row) throw new CaptureError("capture_not_found", "That capture is gone — record it again.", 404);
  if (row?.status === "applied") throw new CaptureError("already_applied", "That capture was already applied.", 409);

  // Projects first, so tasks can land in a project created by the same voice note.
  const slugByName = new Map<string, string>();
  const applied: AppliedItem[] = [];
  for (const a of actions.filter((x) => x.kind === "project")) {
    const p = await ctx.tasks.createProject(a.title);
    slugByName.set(a.title.toLowerCase(), p.slug);
    applied.push({ kind: "project", title: a.title, ref: p.path });
  }
  for (const a of actions) {
    if (a.kind === "project") continue;
    if (a.kind === "note") {
      const path = await ctx.tasks.captureNote(a.title, a.body ?? a.title);
      applied.push({ kind: "note", title: a.title, ref: path });
    } else if (a.kind === "log") {
      const path = await ctx.tasks.appendLog(a.body ?? a.title);
      applied.push({ kind: "log", title: a.title, ref: path });
    } else {
      let projectSlug = a.projectSlug;
      if (!projectSlug && a.projectName) {
        const known = slugByName.get(a.projectName.toLowerCase());
        if (known) projectSlug = known;
        else {
          const p = await ctx.tasks.createProject(a.projectName);
          slugByName.set(a.projectName.toLowerCase(), p.slug);
          projectSlug = p.slug;
          applied.push({ kind: "project", title: a.projectName, ref: p.path });
        }
      }
      const tags = [...a.tags, ...(a.kind === "reminder" ? ["reminder"] : [])];
      const text = [
        a.title,
        a.priority ? `!p${a.priority}` : "",
        a.dueDate ? `📅 ${a.dueDate}${a.dueTime ? ` ${a.dueTime}` : ""}` : "",
        a.recurrence ? `🔁 ${a.recurrence}` : "",
        ...tags.map((t) => `#${t}`),
      ].filter(Boolean).join(" ");
      const task = await ctx.tasks.create({ text, projectSlug });
      applied.push({ kind: a.kind, title: task.title, ref: task.id });
    }
  }

  // Audit trail: the original words (and recording) stay findable in the vault.
  const transcript = row?.transcript ?? actions.map((a) => a.source).join("\n");
  const notePath = await ctx.tasks.captureNote(
    `Capture ${new Date().toISOString().slice(0, 16).replace("T", " ")}`,
    [
      `> ${transcript.replace(/\n/g, "\n> ")}`,
      "",
      ...(row?.audio_path ? [`Recording: [[${row.audio_path}]]`, ""] : []),
      "Applied:",
      ...applied.map((i) => `- ${i.kind}: ${i.title}`),
    ].join("\n"),
  );
  if (captureId) {
    ctx.db.$client.prepare("UPDATE captures SET status = 'applied', actions = ?, applied_at = ? WHERE id = ?")
      .run(JSON.stringify(actions), new Date().toISOString(), captureId);
  }
  return { applied, notePath };
}

export function listCaptures(ctx: AppContext, limit = 30) {
  return ctx.db.$client
    .prepare("SELECT id, source, transcript, audio_path AS audioPath, status, created_at AS createdAt, applied_at AS appliedAt FROM captures ORDER BY created_at DESC LIMIT ?")
    .all(Math.min(100, Math.max(1, limit)));
}
