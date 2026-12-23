/**
 * Routing for Android shade notification actions.
 *
 * Every scheduled entry carries an explicit `kind` so a prayer reminder can
 * never be mistaken for a task (the old bug: the habit id rode in `taskId`,
 * Done called the task API with it, failed silently, and just opened the app).
 * Shade actions (Done / Snooze / Prayed) act in place with
 * `foreground: false`; only Open, a body tap, or a failed action navigates —
 * exactly once, never silently swallowed.
 */
export type PrayerKey = "fajr" | "dhuhr" | "asr" | "maghrib" | "isha";
export type NotificationKind = "task" | "prayer" | "unmarked";

export interface ScheduleEntry {
  id: number;
  kind: NotificationKind;
  taskId?: string;
  habitId?: string;
  prayer?: PrayerKey;
  /** Local date the entry belongs to (YYYY-MM-DD), fixed at schedule time. */
  date?: string;
  title: string;
  body: string;
  at: string;
  url: string;
  silent?: boolean;
}

export interface NotificationExtra {
  url?: string;
  kind?: string;
  taskId?: string;
  habitId?: string;
  prayer?: string;
  date?: string;
}

export type RoutedAction =
  | { type: "task-done"; taskId: string; url: string }
  | { type: "task-snooze"; taskId: string; url: string }
  | { type: "prayed"; habitId: string; prayer: PrayerKey; date?: string; url: string }
  | { type: "open"; url: string };

const PRAYERS: PrayerKey[] = ["fajr", "dhuhr", "asr", "maghrib", "isha"];
const isPrayer = (v: unknown): v is PrayerKey => PRAYERS.includes(v as PrayerKey);
const isDate = (v: unknown): v is string =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** Pure routing: what should this shade tap do? */
export function routeNotificationAction(actionId: string, extra: NotificationExtra = {}): RoutedAction {
  const url = extra.url || "/";
  if (actionId === "prayed" && extra.kind === "prayer" && extra.habitId && isPrayer(extra.prayer)) {
    return { type: "prayed", habitId: extra.habitId, prayer: extra.prayer, date: isDate(extra.date) ? extra.date : undefined, url };
  }
  if ((actionId === "done" || actionId === "snooze") && extra.kind === "task" && extra.taskId) {
    return { type: actionId === "done" ? "task-done" : "task-snooze", taskId: extra.taskId, url };
  }
  // Legacy entries scheduled by an older app version carry no `kind`; a task
  // url means a real task, anything else (old prayer entries put the habit id
  // in taskId with url /habits) can only open the right screen.
  if ((actionId === "done" || actionId === "snooze") && !extra.kind && extra.taskId && url.startsWith("/task/")) {
    return { type: actionId === "done" ? "task-done" : "task-snooze", taskId: extra.taskId, url };
  }
  return { type: "open", url };
}

export interface NotificationActionDeps {
  taskAction: (taskId: string, action: "done" | "snooze1h") => Promise<unknown>;
  markPrayer: (habitId: string, prayer: PrayerKey, prayed: boolean, date?: string) => Promise<unknown>;
  navigate: (url: string) => void;
}

/**
 * Dedupe shade events: Android can deliver the same action twice (double tap,
 * retry after process death). One notification id + action runs at most once
 * per app session; the server/standalone writes are idempotent underneath
 * (prayer upsert by habit+day+prayer, task done only on status change), so a
 * replay after restart is still safe.
 */
const handled = new Set<string>();
export function resetHandledNotificationActions() { handled.clear(); }

export async function handleNotificationAction(
  notificationId: number | undefined,
  actionId: string,
  extra: NotificationExtra,
  deps: NotificationActionDeps,
): Promise<"acted" | "opened" | "duplicate" | "failed-opened"> {
  // Include identity: standalone schedule ids are reused (1..n each sync),
  // so id+action alone would block a later, different prayer in one session.
  const key = notificationId != null
    ? `${notificationId}:${actionId}:${extra.kind ?? ""}:${extra.habitId ?? extra.taskId ?? ""}:${extra.prayer ?? ""}:${extra.date ?? ""}`
    : null;
  if (key) {
    if (handled.has(key)) return "duplicate";
    handled.add(key);
  }
  const routed = routeNotificationAction(actionId, extra);
  if (routed.type === "open") {
    deps.navigate(routed.url);
    return "opened";
  }
  try {
    if (routed.type === "prayed") await deps.markPrayer(routed.habitId, routed.prayer, true, routed.date);
    else await deps.taskAction(routed.taskId, routed.type === "task-done" ? "done" : "snooze1h");
    return "acted";
  } catch {
    // Never swallow: land on the screen where the user can do it by hand.
    deps.navigate(routed.url);
    return "failed-opened";
  }
}
