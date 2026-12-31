import type { FollowUp, Habit, Prefs, ProjectArea, TaskCard, WorkWindow } from "./types";

/** Pure work-window / follow-up logic. No I/O, no Date.now() unless passed in
 *  as the default — every function takes `now` so it is unit-testable. */

export type WindowView = "auto" | ProjectArea | "all";
export const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
/** Matches the core/standalone default (Sat–Thu, 08:00–17:00). */
export const DEFAULT_WORK_WINDOW: WorkWindow = {
  enabled: true, start: "08:00", end: "17:00",
  days: ["sat", "sun", "mon", "tue", "wed", "thu"], todayOff: false,
};

export const workWindowOf = (prefs: Prefs | null | undefined): WorkWindow =>
  prefs?.workWindow ?? DEFAULT_WORK_WINDOW;

export const localDateKey = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const minutesOf = (hhmm: string): number | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm?.trim() ?? "");
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  return h <= 23 && min <= 59 ? h * 60 + min : null;
};

/**
 * Which area is "now". Null when the window is off (show everything).
 * todayOff / a non-work day / outside start–end all mean personal.
 * Overnight windows (end <= start, e.g. 22:00–06:00): the evening part
 * belongs to that day being a work day, the early-morning part to the
 * previous day having been one. Times are device-local.
 */
export function currentArea(prefs: Prefs | null | undefined, now: Date = new Date()): ProjectArea | null {
  const w = workWindowOf(prefs);
  if (!w.enabled) return null;
  if (w.todayOff) return "personal";
  const start = minutesOf(w.start), end = minutesOf(w.end);
  if (start === null || end === null || start === end) return "personal";
  const days = new Set(w.days.map((d) => d.toLowerCase()));
  const mins = now.getHours() * 60 + now.getMinutes();
  const todayKey = DAY_KEYS[now.getDay()]!;
  if (start < end) return days.has(todayKey) && mins >= start && mins < end ? "work" : "personal";
  // Overnight.
  if (mins >= start) return days.has(todayKey) ? "work" : "personal";
  if (mins < end) {
    const yesterday = new Date(now); yesterday.setDate(yesterday.getDate() - 1);
    return days.has(DAY_KEYS[yesterday.getDay()]!) ? "work" : "personal";
  }
  return "personal";
}

export const taskArea = (card: Pick<TaskCard, "projectArea">): ProjectArea => card.projectArea ?? "personal";
export const habitArea = (h: Pick<Habit, "area" | "config" | "template">): ProjectArea =>
  h.area ?? h.config?.area ?? "personal";
/** Prayer is never held back by the window. */
export const isAlwaysVisibleHabit = (h: Pick<Habit, "template">): boolean => h.template === "prayer";

/** Urgent (priority 1) and pinned tasks bypass the window in every view. */
export const bypassesWindow = (card: Pick<TaskCard, "priority" | "pinned">): boolean =>
  card.priority === 1 || card.pinned;

export function visibleInWindow(
  card: Pick<TaskCard, "projectArea" | "priority" | "pinned">,
  view: WindowView,
  prefs: Prefs | null | undefined,
  now: Date = new Date(),
): boolean {
  if (view === "all" || bypassesWindow(card)) return true;
  const target = view === "auto" ? currentArea(prefs, now) : view;
  if (!target) return true;
  return taskArea(card) === target;
}

export function visibleHabitInWindow(
  h: Pick<Habit, "area" | "config" | "template">,
  view: WindowView,
  prefs: Prefs | null | undefined,
  now: Date = new Date(),
): boolean {
  if (view === "all" || isAlwaysVisibleHabit(h)) return true;
  const target = view === "auto" ? currentArea(prefs, now) : view;
  if (!target) return true;
  return habitArea(h) === target;
}

/** Open cards the current view is holding back (urgent/pinned never held). */
export const heldCount = (
  cards: Pick<TaskCard, "projectArea" | "priority" | "pinned" | "status">[],
  view: WindowView, prefs: Prefs | null | undefined, now: Date = new Date(),
): number => cards.filter((c) => c.status !== "done" && c.status !== "cancelled" && !visibleInWindow(c, view, prefs, now)).length;

/**
 * When the next window opens. With `area`, the next time that area's window
 * opens (if it is open now, the following opening — so snoozing a work task
 * during work lands on the next work period). Without, the next change of
 * area. Null when the window is off or never opens within two weeks.
 */
export function nextWindowOpen(
  prefs: Prefs | null | undefined, now: Date = new Date(), area?: ProjectArea,
): Date | null {
  const w = workWindowOf(prefs);
  if (!w.enabled) return null;
  const here = currentArea(prefs, now);
  let leftCurrent = !area || here !== area;
  // Minute scan: boundaries are minute-aligned, and 14 days is 20k cheap
  // iterations — far simpler and safer than overnight/todayOff arithmetic.
  const t = new Date(now); t.setSeconds(0, 0); t.setMinutes(t.getMinutes() + 1);
  for (let i = 0; i < 14 * 24 * 60; i++, t.setMinutes(t.getMinutes() + 1)) {
    const a = currentArea(prefs, t);
    if (area) {
      if (a !== area) leftCurrent = true;
      else if (leftCurrent) return new Date(t);
    } else if (a !== here) return new Date(t);
  }
  return null;
}

export const SNOOZE_OPTIONS = [
  { label: "Tomorrow", days: 1 },
  { label: "In 3 days", days: 3 },
  { label: "Next week", days: 7 },
] as const;

export type FollowUpState = "none" | "due" | "upcoming" | "snoozed";
export function followUpState(f: FollowUp | null | undefined, now: Date = new Date()): FollowUpState {
  if (!f) return "none";
  if (f.snoozedUntil && new Date(f.snoozedUntil).getTime() > now.getTime()) return "snoozed";
  if (f.nextAt && new Date(f.nextAt).getTime() <= now.getTime()) return "due";
  return "upcoming";
}
export const isFollowUpDue = (f: FollowUp | null | undefined, now: Date = new Date()): boolean =>
  followUpState(f, now) === "due";

/** Short label: "Follow up weekly · next Mon 5 Jan" / "Follow-up due". */
export function followUpLabel(f: FollowUp | null | undefined, now: Date = new Date()): string | null {
  if (!f) return null;
  const cadence = f.date ? `on ${f.date}`
    : f.intervalDays === 7 ? "weekly"
    : f.intervalDays ? `every ${f.intervalDays} day${f.intervalDays === 1 ? "" : "s"}` : "";
  const state = followUpState(f, now);
  if (state === "due") return `Follow-up due${cadence ? ` (${cadence})` : ""}`;
  const next = f.snoozedUntil && state === "snoozed" ? f.snoozedUntil : f.nextAt;
  const when = next
    ? new Date(next).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })
    : null;
  return [`Follow up ${cadence}`.trim(), when ? `${state === "snoozed" ? "snoozed to" : "next"} ${when}` : ""]
    .filter(Boolean).join(" · ");
}

/** Days since an ISO timestamp/date, or null. For stale (>= 7d) highlights. */
export function ageDays(iso: string | null | undefined, now: Date = new Date()): number | null {
  if (!iso) return null;
  const t = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).getTime();
  return Number.isFinite(t) ? Math.floor((now.getTime() - t) / 86_400_000) : null;
}
export const isStale = (iso: string | null | undefined, now: Date = new Date(), days = 7): boolean => {
  const a = ageDays(iso, now);
  return a !== null && a >= days;
};
