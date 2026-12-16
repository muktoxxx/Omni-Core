import { splitLines } from "../markdown/parse.js";
import { singleLine } from "../markdown/tasks.js";
import { sha256 } from "../util/hash.js";

/**
 * Project ideas live in the project note under `## Ideas`, one bullet each,
 * so Obsidian shows/edits them as plain Markdown:
 *   - 📌 [Topic] Idea text ➕ 2026-12-16 ^idea-abcd1234
 * 📌 = pinned, [Topic] optional, ➕ created date, ^idea-… stable id.
 * Plain bullets typed in Obsidian under ## Ideas are read as ideas too.
 */
export interface ProjectIdea {
  id: string;
  text: string;
  topic: string | null;
  pinned: boolean;
  created: string | null;
}

const IDEA_LINE_RE = /^(\s*)[-*+]\s+(.*\S)\s*$/;
const ANCHOR_RE = /\s\^(idea-[a-z0-9]+)\s*$/i;

export function renderIdeaLine(idea: ProjectIdea): string {
  const parts = ["-"];
  if (idea.pinned) parts.push("📌");
  if (idea.topic) parts.push(`[${idea.topic.replace(/[\[\]]/g, "")}]`);
  // Escape a leading [ so text like "[IGGY] idea" is not read back as a topic.
  parts.push(idea.text.startsWith("[") ? `\\${idea.text}` : idea.text);
  if (idea.created) parts.push(`➕ ${idea.created}`);
  parts.push(`^${idea.id}`);
  return parts.join(" ");
}

export function parseIdeaLine(line: string): ProjectIdea | null {
  const m = line.match(IDEA_LINE_RE);
  if (!m) return null;
  let rest = m[2]!.trim();
  if (/^\[[ xX/-]\]\s/.test(rest)) return null; // a task, not an idea
  let id: string | null = null;
  const anchor = rest.match(ANCHOR_RE);
  if (anchor) {
    id = anchor[1]!.toLowerCase();
    rest = rest.slice(0, anchor.index).trim();
  }
  let created: string | null = null;
  const createdMatch = rest.match(/\s➕\s*(\d{4}-\d{2}-\d{2})\s*$/);
  if (createdMatch) {
    created = createdMatch[1]!;
    rest = rest.slice(0, createdMatch.index).trim();
  }
  let pinned = false;
  if (rest.startsWith("📌")) {
    pinned = true;
    rest = rest.slice("📌".length).trim();
  }
  let topic: string | null = null;
  const escaped = rest.startsWith("\\[");
  if (escaped) rest = rest.slice(1);
  const topicMatch = escaped ? null : rest.match(/^\[([^\]]{1,60})\]\s+(.+)$/);
  if (topicMatch) {
    topic = topicMatch[1]!.trim();
    rest = topicMatch[2]!.trim();
  }
  const text = singleLine(rest);
  if (!text) return null;
  return { id: id ?? `idea-${sha256(line.trim()).slice(0, 8)}`, text, topic, pinned, created };
}

/** Line indices + ideas under the `## Ideas` heading (until the next heading). */
export function ideaLines(lines: string[]): { index: number; idea: ProjectIdea }[] {
  const out: { index: number; idea: ProjectIdea }[] = [];
  let inIdeas = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^#{1,6}\s/.test(line)) {
      inIdeas = /^##\s+Ideas\s*$/i.test(line);
      continue;
    }
    if (!inIdeas) continue;
    const idea = parseIdeaLine(line);
    if (idea) out.push({ index: i, idea });
  }
  return out;
}

export function parseIdeas(raw: string): ProjectIdea[] {
  const ideas = ideaLines(splitLines(raw)).map((x) => x.idea);
  // Pinned first, then newest first; stable for equal keys.
  return ideas
    .map((idea, i) => ({ idea, i }))
    .sort((a, b) =>
      Number(b.idea.pinned) - Number(a.idea.pinned) ||
      (b.idea.created ?? "").localeCompare(a.idea.created ?? "") ||
      a.i - b.i,
    )
    .map((x) => x.idea);
}

export function cleanIdeaText(text: string): string {
  return singleLine(text).replace(/^\[[ xX/-]\]\s*/, "").replace(/\s\^idea-[a-z0-9]+\s*$/i, "").trim();
}

export function cleanIdeaTopic(topic: string | null | undefined): string | null {
  if (!topic) return null;
  const t = singleLine(topic).replace(/[[\]]/g, "").trim().slice(0, 60);
  return t || null;
}
