/** Inline validation for the New task box, mirroring the server parser's
 * token stripping: "#project/personal" alone sets a project, it is not a
 * task title, and the user should hear that before any save is attempted. */

const TOKEN =
  /(?:^|\s)(?:#project\/(?:"[^"]+"|'[^']+')|#[\p{L}\p{N}_/-]+|!p[1-4]|@[a-z]+|@\+\d{1,3}d|📅\s*\d{4}-\d{2}-\d{2}|⏳\s*\d{4}-\d{2}-\d{2}|🛫\s*\d{4}-\d{2}-\d{2}|✅\s*\d{4}-\d{2}-\d{2}|🔁\s*(?:every\s+(?:\d+\s+)?(?:days?|weeks?|months?|years?|weekdays?|mon|tue|wed|thu|fri|sat|sun)(?:\s*,\s*(?:mon|tue|wed|thu|fri|sat|sun))*)|daily|weekly|monthly|yearly|(?:[01]?\d|2[0-3]):[0-5]\d)(?=\s|$)/giu;

/** What is left of one quick-add line once its tokens are removed. */
export function taskTitleOf(line: string): string {
  return line
    .replace(/^\s*(?:\d{1,3}[.)-]\s+|-\s+\[[ xX]?\]\s+|\[[ xX]?\]\s+|[-*•–]\s+)/, "")
    .replace(TOKEN, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The inline problem with the New task text, or null when it can be saved.
 * `parsedTitle`/`parsedItems` come from the server preview when available;
 * the local token strip covers the moment before the preview returns.
 */
export function taskInputProblem(
  text: string,
  parsed?: { title?: string | null; items?: (string | null)[] | null } | null,
): string | null {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return null; // empty box: hint text already explains
  const titles = parsed?.items?.length
    ? parsed.items
    : lines.length > 1
      ? lines.map(taskTitleOf)
      : [parsed?.title ?? taskTitleOf(text)];
  if (titles.some((t) => t?.trim())) return null;
  const project = text.match(/#project\/(?:"([^"]+)"|'([^']+)'|([\p{L}\p{N}_-]+))/u);
  if (project) { const name = project[1] ?? project[2] ?? project[3]; const shown = /\s/.test(name!) ? `#project/"${name}"` : `#project/${name}`; return `Add a task title — ${shown} only sets the project. Example: "Call the ISP ${shown}".`; }
  if (/#[\p{L}\p{N}_/-]+/u.test(text)) return "Add a task title — a #tag on its own is not a task. Example: \"Buy milk #groceries\".";
  return "Add a task title — dates, times and priorities on their own are not a task.";
}
