import { splitLines } from "../markdown/parse.js";
import { singleLine } from "../markdown/tasks.js";
import { sha256 } from "../util/hash.js";

/**
 * Generic project updates live in the project note under `## Updates`,
 * one dated bullet each, so Obsidian shows/edits them as plain Markdown
 * and they travel with vault sync/export like ## People / ## Ideas:
 *   - **2026-12-29** Cables pulled to floor 2 <!-- oc-updated:2026-12-29T08:00:00.000Z --> ^update-abcd1234
 * The date is the day the update was added (editing keeps it); the
 * oc-updated comment is the last-edit stamp snapshot merge uses so a
 * stale copy can never revert a newer edit. It is invisible in
 * Obsidian's reading view. Plain bullets typed in Obsidian under
 * ## Updates are read as updates too (date optional).
 * This is the project-level log; per-topic remarks ("Update" on a task)
 * are unchanged and live on the task.
 */
export interface ProjectUpdate {
  id: string;
  text: string;
  /** Day added (YYYY-MM-DD); null for a plain Obsidian bullet with no date. */
  date: string | null;
  /** Last explicit edit (snapshot merge stamp); absent on legacy/plain lines. */
  updatedAt?: string | null;
}

const LINE_RE = /^\s*[-*+]\s+(.*\S)\s*$/;
const ANCHOR_RE = /\s\^(update-[a-z0-9]+)\s*$/i;
const STAMP_RE = /\s*<!--\s*oc-updated:([0-9T:.+-]+Z?)\s*-->/i;
const DATE_RE = /^(?:\*\*)?(\d{4}-\d{2}-\d{2})(?:\*\*)?\s*(?:[—–-]\s*)?/;

export function renderProjectUpdateLine(u: ProjectUpdate): string {
  const parts = ["-"];
  if (u.date) parts.push(`**${u.date}**`);
  parts.push(singleLine(u.text));
  if (u.updatedAt) parts.push(`<!-- oc-updated:${u.updatedAt} -->`);
  parts.push(`^${u.id}`);
  return parts.join(" ");
}

export function parseProjectUpdateLine(line: string): ProjectUpdate | null {
  const m = line.match(LINE_RE);
  if (!m) return null;
  let rest = m[1]!.trim();
  if (/^\[[ xX/-]\]\s/.test(rest)) return null; // a task, not an update
  let id: string | null = null;
  const anchor = rest.match(ANCHOR_RE);
  if (anchor) { id = anchor[1]!.toLowerCase(); rest = rest.slice(0, anchor.index).trim(); }
  let updatedAt: string | null = null;
  const stamp = rest.match(STAMP_RE);
  if (stamp) {
    updatedAt = Number.isNaN(Date.parse(stamp[1]!)) ? null : new Date(stamp[1]!).toISOString();
    rest = rest.replace(STAMP_RE, " ").trim();
  }
  let date: string | null = null;
  const dm = rest.match(DATE_RE);
  // Only a leading date counts, and only when text follows it — an update
  // that is just a date, or starts with a year in prose, stays whole.
  if (dm && rest.slice(dm[0].length).trim()) {
    date = dm[1]!;
    rest = rest.slice(dm[0].length).trim();
  }
  const text = singleLine(rest);
  if (!text) return null;
  return { id: id ?? `update-${sha256(line.trim()).slice(0, 8)}`, text, date, updatedAt };
}

/** Line indices + updates under the `## Updates` heading (until the next heading). */
export function projectUpdateLines(lines: string[]): { index: number; update: ProjectUpdate }[] {
  const out: { index: number; update: ProjectUpdate }[] = [];
  let inside = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^#{1,6}\s/.test(line)) { inside = /^##\s+Updates\s*$/i.test(line); continue; }
    if (!inside) continue;
    const update = parseProjectUpdateLine(line);
    if (update) out.push({ index: i, update });
  }
  return out;
}

/** Newest first: by date, then edit stamp; undated plain bullets last, file order kept within a day reversed (later line = newer). */
export function sortProjectUpdates(updates: ProjectUpdate[]): ProjectUpdate[] {
  return updates
    .map((u, i) => ({ u, i }))
    .sort((a, b) =>
      (b.u.date ?? "").localeCompare(a.u.date ?? "") ||
      (b.u.updatedAt ?? "").localeCompare(a.u.updatedAt ?? "") ||
      b.i - a.i)
    .map((x) => x.u);
}

export function parseProjectUpdates(raw: string): ProjectUpdate[] {
  return sortProjectUpdates(projectUpdateLines(splitLines(raw)).map((x) => x.update));
}

export function cleanProjectUpdateText(text: string): string {
  return singleLine(text)
    .replace(/^\[[ xX/-]\]\s*/, "")
    .replace(STAMP_RE, " ")
    .replace(/\s\^update-[a-z0-9]+\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}
