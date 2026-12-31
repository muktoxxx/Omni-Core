import { addDays, isoDateInTz, localTimeHHMM, zonedToInstant } from "../util/time.js";
import type { ProjectArea } from "./area.js";

/**
 * Work window (0.9.26): during work hours on work days the app is in
 * "work" area and personal reminders are held; outside it, work
 * reminders are held. Priority-1 and pinned tasks always break through.
 * `todayOff` is the one-day override ("I'm off today") — in prefs it is
 * a plain boolean for today; internally `todayOffDate` pins it to the
 * date it was set for, so evaluating a future instant (a scheduled
 * alert tomorrow) is not suppressed by today's day off.
 */
export interface WorkWindow {
  enabled: boolean;
  /** HH:mm local. */
  start: string;
  /** HH:mm local; the window is [start, end). May wrap midnight. */
  end: string;
  /** Weekday codes: "sat" | "sun" | "mon" | "tue" | "wed" | "thu" | "fri". */
  days: string[];
  todayOff: boolean;
  /** Internal: the YYYY-MM-DD `todayOff` applies to. Absent = the evaluated day. */
  todayOffDate?: string | null;
}

export const DEFAULT_WORK_WINDOW: WorkWindow = {
  enabled: true,
  start: "08:00",
  end: "17:00",
  days: ["sat", "sun", "mon", "tue", "wed", "thu"],
  todayOff: false,
};

const DAY_CODES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

/** Weekday code ("sat"…) of a YYYY-MM-DD calendar date. */
export function weekdayOfDate(isoDate: string): string {
  return DAY_CODES[new Date(`${isoDate}T12:00:00Z`).getUTCDay()]!;
}

const normDays = (days: string[]) => new Set(days.map((d) => d.trim().toLowerCase().slice(0, 3)));

/** Is `date` (YYYY-MM-DD) a work day under this window, honouring the day-off override? */
function isWorkDate(win: WorkWindow, date: string, evaluatedDate: string): boolean {
  if (!normDays(win.days).has(weekdayOfDate(date))) return false;
  if (win.todayOff && (win.todayOffDate ? win.todayOffDate === date : date === evaluatedDate)) return false;
  return true;
}

/**
 * The area in force at `now`: "work" inside the window, "personal"
 * outside it, null when the window is disabled (nothing is held).
 */
export function currentArea(win: WorkWindow, now: Date, timeZone: string): ProjectArea | null {
  if (!win.enabled) return null;
  if (win.start === win.end) return "personal"; // empty window: never work
  const date = isoDateInTz(now, timeZone);
  // A day off is personal all day, including an overnight window's spill.
  if (win.todayOff && (!win.todayOffDate || win.todayOffDate === date)) return "personal";
  const t = localTimeHHMM(timeZone, now);
  if (win.start < win.end) {
    return isWorkDate(win, date, date) && t >= win.start && t < win.end ? "work" : "personal";
  }
  // Wrapping window (e.g. 22:00–06:00): the evening part belongs to the
  // start date, the morning part to yesterday's start date.
  if (t >= win.start) return isWorkDate(win, date, date) ? "work" : "personal";
  if (t < win.end) return isWorkDate(win, addDays(date, -1), date) ? "work" : "personal";
  return "personal";
}

export interface AreaBypass {
  priority?: number;
  pinned?: boolean;
}

/**
 * May a reminder/list entry for `area` show at `now`? Held when the
 * window is enabled and the other area is in force, unless the task is
 * priority 1 or pinned. A null area (no project) counts as personal.
 */
export function areaVisible(
  win: WorkWindow | null | undefined,
  area: ProjectArea | null | undefined,
  now: Date,
  timeZone: string,
  bypass: AreaBypass = {},
): boolean {
  if (!win || !win.enabled) return true;
  if (bypass.priority === 1 || bypass.pinned) return true;
  const cur = currentArea(win, now, timeZone);
  return cur === null || cur === (area ?? "personal");
}

/** Inverse of areaVisible, for readability at hold sites. */
export const heldByWindow = (
  win: WorkWindow | null | undefined,
  area: ProjectArea | null | undefined,
  now: Date,
  timeZone: string,
  bypass: AreaBypass = {},
): boolean => !areaVisible(win, area, now, timeZone, bypass);

/**
 * Next instant `area` becomes the current area, at or after `from`
 * (`from` itself when it already is). Null when the window is disabled
 * or the area never opens within two weeks (e.g. no work days set).
 * Used to shift held alerts to the moment their window opens.
 */
export function nextWindowOpen(input: WorkWindow, area: ProjectArea, from: Date, timeZone: string): Date | null {
  if (!input.enabled) return null;
  // Pin a bare todayOff boolean to `from`'s date so tomorrow still opens.
  const win = input.todayOff && !input.todayOffDate
    ? { ...input, todayOffDate: isoDateInTz(from, timeZone) }
    : input;
  if (currentArea(win, from, timeZone) === area) return from;
  const base = isoDateInTz(from, timeZone);
  const candidates: Date[] = [];
  for (let i = -1; i <= 14; i++) {
    const date = addDays(base, i);
    // Boundaries where the area can flip: window start, window end, midnight.
    for (const hhmm of [win.start, win.end, "00:00"]) {
      const at = zonedToInstant(date, hhmm, timeZone);
      if (at > from) candidates.push(at);
    }
  }
  candidates.sort((a, b) => a.getTime() - b.getTime());
  for (const at of candidates) {
    if (currentArea(win, at, timeZone) === area) return at;
  }
  return null;
}
