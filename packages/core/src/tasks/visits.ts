import { splitLines } from "../markdown/parse.js";
import { singleLine } from "../markdown/tasks.js";
import { sha256 } from "../util/hash.js";

/**
 * Project visit reports live in the project note under `## Visit reports`,
 * one `###` block per site visit, so Obsidian shows/edits them as Markdown:
 *
 *   ### 2026-12-16 — Riyadh DC ^visit-abcd1234
 *   - Who: Sabbir
 *   - Purpose: UPS inspection
 *   - Comments: Battery swelling ↩ second line
 *   - Follow-up: Order batteries (due 2026-12-20)
 *   - Follow-up task: ^anchor123
 *   - Attachments: ![[assets/visits/visit-abcd1234-photo.jpg]]
 */
export interface ProjectVisit {
  id: string;
  date: string;
  site: string;
  who: string | null;
  purpose: string | null;
  comments: string | null;
  followUp: string | null;
  followUpDue: string | null;
  followUpTaskAnchor: string | null;
  attachments: string[];
}

const HEAD_RE = /^###\s+(\d{4}-\d{2}-\d{2})\s*[—-]\s*(.+?)(?:\s+\^(visit-[a-z0-9]+))?\s*$/i;
const FIELD_RE = /^\s*[-*+]\s+(Who|Purpose|Comments|Follow-up task|Follow-up|Attachments):\s*(.*)$/i;

export const cleanVisitText = (s: string | null | undefined, max = 4000): string | null => {
  const t = (s ?? "").replace(/\r/g, "").trim().slice(0, max);
  return t || null;
};
export const cleanVisitLine = (s: string | null | undefined, max = 200): string | null =>
  cleanVisitText(s ? singleLine(s) : null, max);

export function renderVisitBlock(v: ProjectVisit): string {
  const lines = [`### ${v.date} — ${singleLine(v.site)} ^${v.id}`];
  if (v.who) lines.push(`- Who: ${singleLine(v.who)}`);
  if (v.purpose) lines.push(`- Purpose: ${singleLine(v.purpose)}`);
  if (v.comments) lines.push(`- Comments: ${v.comments.replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean).join(" ↩ ")}`);
  if (v.followUp) lines.push(`- Follow-up: ${singleLine(v.followUp)}${v.followUpDue ? ` (due ${v.followUpDue})` : ""}`);
  if (v.followUpTaskAnchor) lines.push(`- Follow-up task: ^${v.followUpTaskAnchor}`);
  if (v.attachments.length) {
    const embeds = v.attachments.map((a) => (/\.(png|jpe?g|gif|webp)$/i.test(a) ? `![[${a}]]` : `[[${a}]]`));
    lines.push(`- Attachments: ${embeds.join(" ")}`);
  }
  return lines.join("\n");
}

export interface VisitBlock { start: number; end: number; visit: ProjectVisit }

/** Blocks under `## Visit reports` (until the next level-1/2 heading). */
export function visitBlocks(lines: string[]): VisitBlock[] {
  const out: VisitBlock[] = [];
  let inSection = false;
  let cur: VisitBlock | null = null;
  const flush = (end: number) => { if (cur) { cur.end = end; out.push(cur); cur = null; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^#{1,2}\s/.test(line)) {
      flush(i);
      inSection = /^##\s+Visit reports\s*$/i.test(line);
      continue;
    }
    if (!inSection) continue;
    const head = line.match(HEAD_RE);
    if (head) {
      flush(i);
      const site = head[2]!.trim();
      cur = {
        start: i, end: i + 1,
        visit: {
          id: head[3]?.toLowerCase() ?? `visit-${sha256(line.trim()).slice(0, 8)}`,
          date: head[1]!, site, who: null, purpose: null, comments: null,
          followUp: null, followUpDue: null, followUpTaskAnchor: null, attachments: [],
        },
      };
      continue;
    }
    if (!cur) continue;
    const f = line.match(FIELD_RE);
    if (!f) continue;
    const key = f[1]!.toLowerCase();
    const val = f[2]!.trim();
    if (key === "who") cur.visit.who = val || null;
    else if (key === "purpose") cur.visit.purpose = val || null;
    else if (key === "comments") cur.visit.comments = val ? val.split(" ↩ ").join("\n") : null;
    else if (key === "follow-up task") cur.visit.followUpTaskAnchor = val.replace(/^\^/, "").trim() || null;
    else if (key === "follow-up") {
      const due = val.match(/^(.*?)\s*\(due (\d{4}-\d{2}-\d{2})\)\s*$/);
      cur.visit.followUp = (due ? due[1]! : val).trim() || null;
      cur.visit.followUpDue = due ? due[2]! : null;
    } else if (key === "attachments") {
      cur.visit.attachments = [...val.matchAll(/!?\[\[([^\]]+)\]\]/g)].map((m) => m[1]!.trim()).filter(Boolean);
    }
  }
  flush(lines.length);
  // Trim trailing blank lines from each block span.
  for (const b of out) while (b.end > b.start + 1 && !lines[b.end - 1]!.trim()) b.end--;
  return out;
}

export function parseVisits(raw: string): ProjectVisit[] {
  return visitBlocks(splitLines(raw)).map((b) => b.visit)
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}
