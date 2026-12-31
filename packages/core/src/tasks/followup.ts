import { isRealDate, zonedToInstant } from "../util/time.js";

/**
 * Follow-up (0.9.26): "check back on this if nothing happens".
 * Two modes, exactly one set:
 *  - intervalDays: due when no update has landed for that many days
 *    (nextAt = lastUpdateAt + interval). Any update (task remark /
 *    project update) resets the clock, so a weekly follow-up with a
 *    remark on day 6 next fires on day 13, not day 7.
 *  - date: due on that date (09:00 local) regardless of updates.
 * A snooze overrides both until it ends; then it is due at once.
 * Stored as JSON in tasks.follow_up / projects.follow_up (migration
 * 0021) — DB-only state like remarks, preserved across re-index.
 */
export interface FollowUp {
  intervalDays: number | null;
  /** YYYY-MM-DD (date mode). */
  date: string | null;
  /** Instant it next comes due (ISO); recomputed on update/snooze. */
  nextAt: string | null;
  /** Last remark / project update seen (ISO). */
  lastUpdateAt: string | null;
  snoozedUntil: string | null;
  updatedAt: string;
}

export interface FollowUpInput {
  intervalDays?: number | null;
  date?: string | null;
  /** Seed for interval mode (defaults to now): e.g. the last remark time. */
  lastUpdateAt?: string | null;
}

const DAY_MS = 86_400_000;
/** Date-mode follow-ups fire at 09:00 local, like a dateless due task. */
export const FOLLOW_UP_TIME = "09:00";

const iso = (v: string | Date | null | undefined): string | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

export function makeFollowUp(input: FollowUpInput, now = new Date(), timeZone = "UTC"): FollowUp {
  const intervalDays = input.intervalDays ?? null;
  const date = input.date ?? null;
  if ((intervalDays === null) === (date === null))
    throw new Error("Pick either an interval (every N days without an update) or a date — not both, not neither.");
  const nowIso = now.toISOString();
  if (intervalDays !== null) {
    if (!Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 365)
      throw new Error("Follow-up interval must be a whole number of days, 1–365.");
    const lastUpdateAt = iso(input.lastUpdateAt) ?? nowIso;
    return {
      intervalDays,
      date: null,
      nextAt: new Date(Date.parse(lastUpdateAt) + intervalDays * DAY_MS).toISOString(),
      lastUpdateAt,
      snoozedUntil: null,
      updatedAt: nowIso,
    };
  }
  if (!isRealDate(date!)) throw new Error(`"${date}" is not a real calendar date (YYYY-MM-DD).`);
  return {
    intervalDays: null,
    date,
    nextAt: zonedToInstant(date!, FOLLOW_UP_TIME, timeZone).toISOString(),
    lastUpdateAt: iso(input.lastUpdateAt),
    snoozedUntil: null,
    updatedAt: nowIso,
  };
}

/**
 * When this follow-up comes due, taking the newest known update into
 * account: in interval mode a remark newer than lastUpdateAt pushes
 * the due instant out even if the stored nextAt was not rewritten.
 * A snooze in the future is the due instant (it fires when it ends).
 */
export function followUpDueAt(f: FollowUp | null | undefined, lastRemarkAt?: string | Date | null): Date | null {
  if (!f) return null;
  let base: number | null = null;
  if (f.intervalDays !== null) {
    const last = Math.max(
      f.lastUpdateAt ? Date.parse(f.lastUpdateAt) : Number.NEGATIVE_INFINITY,
      lastRemarkAt ? new Date(lastRemarkAt).getTime() : Number.NEGATIVE_INFINITY,
    );
    base = Number.isFinite(last)
      ? last + f.intervalDays * DAY_MS
      : f.nextAt
        ? Date.parse(f.nextAt)
        : null;
  } else if (f.nextAt) {
    base = Date.parse(f.nextAt);
  }
  if (base === null || Number.isNaN(base)) return null;
  const snoozed = f.snoozedUntil ? Date.parse(f.snoozedUntil) : null;
  return new Date(snoozed !== null && !Number.isNaN(snoozed) ? Math.max(base, snoozed) : base);
}

export function followUpDue(
  f: FollowUp | null | undefined,
  lastRemarkAt: string | Date | null | undefined,
  now = new Date(),
): boolean {
  const at = followUpDueAt(f, lastRemarkAt);
  return at !== null && now.getTime() >= at.getTime();
}

/**
 * An update landed (task remark / project update): record it and, in
 * interval mode, reset nextAt to update + interval. Date mode keeps
 * its date. An active snooze is kept (it still overrides until it ends).
 */
export function touchFollowUp(f: FollowUp, at: string | Date): FollowUp {
  const atIso = iso(at) ?? new Date().toISOString();
  return {
    ...f,
    lastUpdateAt: atIso,
    nextAt:
      f.intervalDays !== null
        ? new Date(Date.parse(atIso) + f.intervalDays * DAY_MS).toISOString()
        : f.nextAt,
    updatedAt: atIso,
  };
}

/** Snooze for `days` from now; it comes due the moment the snooze ends. */
export function snoozeFollowUp(f: FollowUp, days: number, now = new Date()): FollowUp {
  if (!Number.isInteger(days) || days < 1 || days > 365)
    throw new Error("Snooze must be a whole number of days, 1–365.");
  const until = new Date(now.getTime() + days * DAY_MS).toISOString();
  return {
    ...f,
    snoozedUntil: until,
    nextAt: f.nextAt && f.nextAt > until ? f.nextAt : until,
    updatedAt: now.toISOString(),
  };
}

/** Defensive parse of a stored JSON value (object or string); junk → null. */
export function parseFollowUp(raw: unknown): FollowUp | null {
  let v: unknown = raw;
  if (typeof v === "string") {
    if (!v.trim()) return null;
    try { v = JSON.parse(v); } catch { return null; }
  }
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const intervalDays =
    typeof o.intervalDays === "number" && Number.isInteger(o.intervalDays) && o.intervalDays >= 1 && o.intervalDays <= 365
      ? o.intervalDays
      : null;
  const date = typeof o.date === "string" && isRealDate(o.date) ? o.date : null;
  if ((intervalDays === null) === (date === null)) return null;
  return {
    intervalDays,
    date,
    nextAt: iso(o.nextAt as string),
    lastUpdateAt: iso(o.lastUpdateAt as string),
    snoozedUntil: iso(o.snoozedUntil as string),
    updatedAt: iso(o.updatedAt as string) ?? new Date(0).toISOString(),
  };
}
