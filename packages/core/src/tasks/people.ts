import { splitLines } from "../markdown/parse.js";
import { singleLine } from "../markdown/tasks.js";
import { sha256 } from "../util/hash.js";

/**
 * Project people (contact details) live in the project note under
 * `## People` — project info, not on each inquiry:
 *   - **Ahmed** (Technician) · 📞 +9665… ^person-abcd1234
 * An inquiry only stores the person's id; name/role/phone are read from
 * here, so editing the person fixes every inquiry at once. Location is
 * NOT a person field — it belongs to the project (## Location below).
 * Plain bullets typed in Obsidian under ## People are read too.
 */
export interface ProjectPerson {
  id: string;
  name: string;
  role: string | null;
  phone: string | null;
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
  const segs = rest.split("·").map((s) => s.trim()).filter(Boolean);
  const head = segs.shift() ?? "";
  for (const seg of segs) {
    if (seg.startsWith("📞")) phone = cleanPersonField(seg.slice(2), 40);
    else if (seg.startsWith("📍")) { /* legacy person location: migrated to project ## Location, never shown on the person */ }
    else if (!phone && /^[+\d][\d\s-]{5,}$/.test(seg)) phone = cleanPersonField(seg, 40);
  }
  let role: string | null = null;
  let namePart = head;
  const roleMatch = head.match(/^(.*?)\s*\(([^)]{1,60})\)\s*$/);
  if (roleMatch) { namePart = roleMatch[1]!; role = cleanPersonField(roleMatch[2], 60); }
  const name = cleanPersonField(namePart.replace(/\*\*/g, ""), 120);
  if (!name) return null;
  return { id: id ?? `person-${sha256(line.trim()).slice(0, 8)}`, name, role, phone };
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

/** Legacy 📍 locations still sitting on person lines (pre-0.9.17), for migration to the project. */
export function legacyPersonLocations(raw: string): string[] {
  const out: string[] = [];
  for (const { index } of personLines(splitLines(raw))) {
    const line = splitLines(raw)[index]!;
    const segs = line.split("·").map((s) => s.trim()).filter(Boolean);
    segs.shift(); // name/role head
    for (const seg of segs) {
      const bare = seg.replace(/\^person-[a-z0-9]+\s*$/i, "").trim();
      if (bare.startsWith("📞") || /^[+\d][\d\s-]{5,}$/.test(bare)) continue;
      // 📍 segment, or a plain segment the old parser read as location.
      const v = cleanPersonField(bare.startsWith("📍") ? bare.slice(2) : bare, 200);
      if (v && !out.includes(v)) out.push(v);
    }
  }
  return out;
}

/**
 * Project location lives in the project note under `## Location`:
 *   - [Site gate](https://maps.app.goo.gl/…)
 * Paste a maps URL once; tapping it opens Maps. Label-only is allowed
 * (migrated text) until a URL is pasted.
 */
export interface ProjectLocation { label: string | null; url: string | null }

export function cleanLocationUrl(v: string | null | undefined): string | null {
  if (!v) return null;
  const t = v.trim();
  if (!t) return null;
  if (t.length > 500) throw new Error("That location link is too long — paste the short maps share link instead.");
  if (/[\s\u0000-\u001f\u007f]/.test(t)) throw new Error("That location link has spaces in it — paste the full maps link, starting with https://");
  let u: URL;
  try { u = new URL(t); } catch { throw new Error("That location link isn't a valid URL — paste the full maps link, starting with https://"); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Location link must start with https:// (paste the maps share link).");
  if (u.username || u.password) throw new Error("That link contains a username/password — paste the plain maps share link instead.");
  // Percent-encode brackets so the Markdown link round-trips.
  return u.toString().replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/\[/g, "%5B").replace(/\]/g, "%5D");
}
export function cleanLocationLabel(v: string | null | undefined): string | null {
  if (!v) return null;
  // No truncation here: the 10000 label growth cap lives in the service/standalone;
  // a merged legacy label must never be silently sliced.
  const t = singleLine(v).replace(/[\[\]()]/g, " ").replace(/\s+/g, " ").trim();
  return t || null;
}
const isUrlValue = (v: string) => { try { return cleanLocationUrl(v); } catch { return null; } };
/**
 * Merge legacy location values into a project location with no silent
 * loss: every distinct value survives (exact dedupe, order kept, no
 * truncation). A bare http(s) value becomes the maps URL if none is
 * set, otherwise it stays as a label component.
 */
export function mergeLocationValues(current: ProjectLocation, values: string[]): ProjectLocation {
  let url = current.url ? isUrlValue(current.url) : null;
  const parts: string[] = [];
  const add = (v: string | null) => { if (v && !parts.includes(v)) parts.push(v); };
  const feed = (raw: string | null | undefined) => {
    if (!raw) return;
    for (const piece of raw.split(" · ")) {
      const v = piece.trim(); if (!v) continue;
      const asUrl = isUrlValue(v);
      if (asUrl && !url) url = asUrl;
      else if (asUrl) { if (asUrl !== url) add(asUrl); }
      else add(cleanLocationLabel(v));
    }
  };
  feed(current.label);
  if (current.url && !url) feed(current.url);
  for (const v of values) feed(v);
  // Canonical order: text components first, extra URL components last
  // (matches renderLocationLine: link line, then extra-URL bullets),
  // so save -> note -> reindex returns the identical label.
  const ordered = [...parts.filter((x) => !isUrlValue(x)), ...parts.filter((x) => isUrlValue(x))];
  return { label: ordered.length ? ordered.join(" · ") : null, url };
}
export function renderLocationLine(loc: ProjectLocation): string {
  const parts = (loc.label ?? "").split(" · ").map((s) => s.trim()).filter(Boolean);
  const labels = parts.filter((x) => !isUrlValue(x));
  const extraUrls = parts.filter((x) => isUrlValue(x));
  const lines: string[] = [];
  if (loc.url) lines.push(`- [${labels.join(" · ") || "Open in Maps"}](${loc.url})`);
  else if (labels.length) lines.push(`- ${labels.join(" · ")}`);
  for (const u of extraUrls) lines.push(`- ${u}`);
  return lines.join("\n");
}
/** Exact heading, plus near-miss hand edits (### Location, ## Locations:, ## 📍 Location). */
export const LOCATION_HEADING_RE = /^#{1,6}\s*(?:📍\s*)?Locations?\s*:?\s*$/i;
export const hasLocationSection = (raw: string) => splitLines(raw).some((l) => LOCATION_HEADING_RE.test(l));

export function parseProjectLocation(raw: string): ProjectLocation {
  let inLoc = false;
  let loc: ProjectLocation = { label: null, url: null };
  for (const line of splitLines(raw)) {
    if (LOCATION_HEADING_RE.test(line)) { inLoc = true; continue; }
    if (/^#{1,2}\s/.test(line)) { inLoc = false; continue; }
    if (!inLoc || !line.trim()) continue;
    // A ### subsection under ## Location is extra content: keep its
    // heading text and bullets as label components, never delete on save.
    const body = (line.match(/^\s*[-*+]\s+(.*\S)\s*$/)?.[1] ?? line.replace(/^#{3,6}\s*/, "")).trim();
    const link = body.match(/^\[(.*)\]\((https?:\/\/[^)\s]+)\)$/);
    if (link) {
      const label = cleanLocationLabel(link[1]) === "Open in Maps" ? null : link[1]!;
      loc = mergeLocationValues(loc, [label ?? "", link[2]!].filter(Boolean));
    } else {
      loc = mergeLocationValues(loc, [body]);
    }
  }
  return loc;
}
