import { splitLines } from "../markdown/parse.js";
import { singleLine } from "../markdown/tasks.js";
import { sha256 } from "../util/hash.js";

/**
 * Project people (contact details) live in the project note under
 * `## People` — project info, not on each inquiry:
 *   - **Ahmed** (Technician) · 📞 +9665… · 📍 Room B2 ^person-abcd1234
 * An inquiry only stores the person's id; name/role/phone/location are
 * read from here, so editing the person fixes every inquiry at once.
 * Plain bullets typed in Obsidian under ## People are read too.
 */
export interface ProjectPerson {
  id: string;
  name: string;
  role: string | null;
  phone: string | null;
  location: string | null;
}

const LINE_RE = /^\s*[-*+]\s+(.*\S)\s*$/;
const ANCHOR_RE = /\s\^(person-[a-z0-9]+)\s*$/i;

export function cleanPersonField(v: string | null | undefined, max: number): string | null {
  if (!v) return null;
  const t = singleLine(v).replace(/[·*^]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return t || null;
}

export function renderPersonLine(p: ProjectPerson): string {
  const parts = [`- **${p.name}**`];
  if (p.role) parts.push(`(${p.role})`);
  if (p.phone) parts.push(`· 📞 ${p.phone}`);
  if (p.location) parts.push(`· 📍 ${p.location}`);
  parts.push(`^${p.id}`);
  return parts.join(" ");
}

export function parsePersonLine(line: string): ProjectPerson | null {
  const m = line.match(LINE_RE);
  if (!m) return null;
  let rest = m[1]!.trim();
  if (/^\[[ xX/-]\]\s/.test(rest)) return null; // a task, not a person
  let id: string | null = null;
  const anchor = rest.match(ANCHOR_RE);
  if (anchor) { id = anchor[1]!.toLowerCase(); rest = rest.slice(0, anchor.index).trim(); }
  let phone: string | null = null;
  let location: string | null = null;
  const segs = rest.split("·").map((s) => s.trim()).filter(Boolean);
  const head = segs.shift() ?? "";
  for (const seg of segs) {
    if (seg.startsWith("📞")) phone = cleanPersonField(seg.slice(2), 40);
    else if (seg.startsWith("📍")) location = cleanPersonField(seg.slice(2), 200);
    else if (!phone && /^[+\d][\d\s-]{5,}$/.test(seg)) phone = cleanPersonField(seg, 40);
    else if (!location) location = cleanPersonField(seg, 200);
  }
  let role: string | null = null;
  let namePart = head;
  const roleMatch = head.match(/^(.*?)\s*\(([^)]{1,60})\)\s*$/);
  if (roleMatch) { namePart = roleMatch[1]!; role = cleanPersonField(roleMatch[2], 60); }
  const name = cleanPersonField(namePart.replace(/\*\*/g, ""), 120);
  if (!name) return null;
  return { id: id ?? `person-${sha256(line.trim()).slice(0, 8)}`, name, role, phone, location };
}

export function personLines(lines: string[]): { index: number; person: ProjectPerson }[] {
  const out: { index: number; person: ProjectPerson }[] = [];
  let inPeople = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^#{1,6}\s/.test(line)) { inPeople = /^##\s+People\s*$/i.test(line); continue; }
    if (!inPeople) continue;
    const person = parsePersonLine(line);
    if (person) out.push({ index: i, person });
  }
  return out;
}

export function parsePeople(raw: string): ProjectPerson[] {
  return personLines(splitLines(raw)).map((x) => x.person);
}
