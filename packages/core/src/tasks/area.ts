/**
 * Project area: Personal or Work (0.9.21).
 *
 * The project note's `area:` frontmatter is the source of truth (so vault
 * sync / Obsidian carry it); `projects.area` indexes it. A note without
 * `area:` never resets the indexed value — existing projects were
 * auto-sorted once by migration 0018, and a hand-deleted frontmatter line
 * must not silently move a project back to Work.
 */
export const PROJECT_AREAS = ["work", "personal"] as const;
export type ProjectArea = (typeof PROJECT_AREAS)[number];

/** Valid area from frontmatter / API input, else null (absent or junk). */
export function parseProjectArea(v: unknown): ProjectArea | null {
  if (typeof v !== "string") return null;
  const t = v.trim().toLowerCase();
  return t === "personal" || t === "work" ? t : null;
}

/**
 * One-time auto-sort for projects that predate areas: study/personal
 * projects (CCNA, cybersecurity, Personal, OmniCore, OpenQuran) go to
 * Personal; client/site/smart-home and anything unknown stays Work.
 * Only used when a project first appears without an explicit area —
 * never to override a choice the user made.
 */
export function inferProjectArea(title: string, slug = ""): ProjectArea {
  const hay = ` ${`${title} ${slug}`.toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ")} `;
  if (/ ccna /.test(hay)) return "personal";
  if (/ cyber/.test(hay)) return "personal";
  if (/ personal /.test(hay)) return "personal";
  if (/ omni /.test(hay) || / omnicore /.test(hay)) return "personal";
  if (/ open quran /.test(hay) || / openquran /.test(hay)) return "personal";
  return "work";
}

/**
 * Set `area:` in a project note's frontmatter, preserving everything
 * else (including the file's line endings). Creates frontmatter with
 * `project:` when the note has none, so the area travels with the note.
 */
export function setNoteArea(raw: string, area: ProjectArea, projectTitle: string): string {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(/\r?\n/);
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
    if (end > 0) {
      const at = lines.findIndex((l, i) => i > 0 && i < end && /^area\s*:/i.test(l));
      if (at >= 0) lines[at] = `area: ${area}`;
      else lines.splice(end, 0, `area: ${area}`);
      return lines.join(eol);
    }
  }
  return `---${eol}project: ${JSON.stringify(projectTitle)}${eol}title: ${JSON.stringify(projectTitle)}${eol}area: ${area}${eol}tags: [project]${eol}---${eol}${eol}${raw}`;
}
