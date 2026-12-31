/**
 * Habits: custom tick habits plus templates (prayer, reading, exercise,
 * language, quran, water, sleep, coding). A template habit carries a JSON
 * config (habits.config, migration 0008) and logs an amount per day
 * (habit_days.value) against config.dailyTarget. Prayer habits additionally
 * track each of the five prayers (prayer_days), qada owed/made up
 * (prayer_qada), computed times (prayer.ts, no external API), and reminder
 * preferences — all settings live in the habit config.
 */
import { addDays, isoDateInTz, todayInTz, ValidationError, zonedToInstant } from "@omnicore/core";
import { z } from "zod";
import type { AppContext } from "./context.js";
import {
  PRAYER_KEYS, PRAYER_LABELS, PRAYER_METHODS, prayerTimes, tzOffsetHours,
  type PrayerKey,
} from "./prayer.js";

export const HABIT_TEMPLATES = ["prayer", "reading", "exercise", "language", "quran", "water", "sleep", "coding"] as const;
export type HabitTemplate = (typeof HABIT_TEMPLATES)[number];

const PrayerToggles = z.object({
  fajr: z.boolean().optional(), dhuhr: z.boolean().optional(), asr: z.boolean().optional(),
  maghrib: z.boolean().optional(), isha: z.boolean().optional(),
}).strict();

/** Single source for habit config: API validation, plan import, export example. */
export const HabitConfigSchema = z.object({
  /** Work-window area (0.9.26). Absent = personal. Prayer always shows in both. */
  area: z.enum(["work", "personal"]).optional(),
  /** What one logged amount means, e.g. "pages", "minutes", "glasses", "hours". */
  unit: z.string().trim().min(1).max(24).optional(),
  /** Amount that counts as done for a day. */
  dailyTarget: z.number().positive().max(100_000).optional(),
  // reading
  bookName: z.string().trim().max(160).optional(),
  totalPages: z.number().int().positive().max(1_000_000).optional(),
  // exercise
  exerciseType: z.string().trim().max(80).optional(),
  // language
  language: z.string().trim().max(60).optional(),
  // quran
  quranUnit: z.enum(["pages", "ayahs", "minutes"]).optional(),
  // sleep
  bedtime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "bedtime must be HH:mm").optional(),
  // prayer
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  locationLabel: z.string().trim().max(120).optional(),
  method: z.enum(Object.keys(PRAYER_METHODS) as [keyof typeof PRAYER_METHODS, ...Array<keyof typeof PRAYER_METHODS>]).optional(),
  asrSchool: z.enum(["shafii", "hanafi"]).optional(),
  /** Per-prayer reminder on/off (default on). */
  reminders: PrayerToggles.optional(),
  /** Per-prayer silent on/off: notify without sound/adhan tone (default off). */
  silent: PrayerToggles.optional(),
  /** Play the generated adhan tone when a prayer reminder fires in the open app. */
  adhanTone: z.boolean().optional(),
}).strict();
export type HabitConfig = z.infer<typeof HabitConfigSchema>;

/** Defaults a template starts with; user config overrides field by field. */
export const TEMPLATE_DEFAULTS: Record<HabitTemplate, { name: string; config: HabitConfig }> = {
  prayer: { name: "Prayer", config: { unit: "prayers", dailyTarget: 5, method: "umm-al-qura", asrSchool: "shafii", adhanTone: true } },
  reading: { name: "Reading", config: { unit: "pages", dailyTarget: 10 } },
  exercise: { name: "Exercise", config: { unit: "minutes", dailyTarget: 30, exerciseType: "Workout" } },
  language: { name: "Language", config: { unit: "minutes", dailyTarget: 15 } },
  quran: { name: "Quran", config: { unit: "pages", dailyTarget: 2, quranUnit: "pages" } },
  water: { name: "Water", config: { unit: "glasses", dailyTarget: 8 } },
  sleep: { name: "Sleep", config: { unit: "hours", dailyTarget: 8, bedtime: "23:00" } },
  coding: { name: "Coding / study", config: { unit: "minutes", dailyTarget: 60 } },
};

interface HabitRow { id: string; name: string; createdAt: string; template: string | null; config: string }
const rows = (ctx: AppContext) => ctx.db.$client
  .prepare("SELECT id, name, created_at AS createdAt, template, config FROM habits WHERE archived = 0 ORDER BY sort_order IS NULL, sort_order, created_at")
  .all() as unknown as HabitRow[];

function parseConfig(raw: string): HabitConfig {
  try {
    const r = HabitConfigSchema.safeParse(JSON.parse(raw));
    return r.success ? r.data : {};
  } catch { return {}; }
}
export const targetOf = (h: { template: string | null; config: HabitConfig }) =>
  h.config.dailyTarget ?? (h.template ? TEMPLATE_DEFAULTS[h.template as HabitTemplate]?.config.dailyTarget ?? 1 : 1);

export interface PrayerState {
  needsLocation: boolean;
  date: string;
  isFriday: boolean;
  locationLabel: string | null;
  method: string;
  asrSchool: string;
  times: { key: PrayerKey; label: string; time: string | null; at: string | null; prayed: boolean; reminder: boolean; silent: boolean }[];
  sunrise: string | null;
  nextPrayer: { key: PrayerKey; label: string; time: string } | null;
  /** Past Isha + 60 min with prayers still unmarked: the guilt prompt. */
  unmarkedAfterIsha: boolean;
  unmarked: PrayerKey[];
  qada: { key: PrayerKey; label: string; count: number }[];
  qadaTotal: number;
}

function prayerState(ctx: AppContext, h: HabitRow, config: HabitConfig, today: string, now: Date): PrayerState {
  const prayedRows = ctx.db.$client
    .prepare("SELECT prayer FROM prayer_days WHERE habit_id = ? AND day = ? AND prayed = 1").all(h.id, today) as { prayer: string }[];
  const prayed = new Set(prayedRows.map((r) => r.prayer));
  const hasLoc = typeof config.lat === "number" && typeof config.lng === "number";
  const method = config.method ?? "umm-al-qura";
  const asrSchool = config.asrSchool ?? "shafii";
  const times = hasLoc
    ? prayerTimes(today, config.lat!, config.lng!, tzOffsetHours(ctx.config.TIMEZONE, today), method, asrSchool)
    : null;
  const label = (k: PrayerKey) => (k === "dhuhr" && times?.isFriday ? "Jumuah" : PRAYER_LABELS[k]);
  const list = PRAYER_KEYS.map((key) => ({
    key,
    label: label(key),
    time: times ? times[key] : null,
    at: times ? zonedToInstant(today, times[key], ctx.config.TIMEZONE).toISOString() : null,
    prayed: prayed.has(key),
    reminder: config.reminders?.[key] !== false,
    silent: config.silent?.[key] === true,
  }));
  const unmarked = PRAYER_KEYS.filter((k) => !prayed.has(k));
  const next = list.find((t) => t.at && Date.parse(t.at) > now.getTime() && !t.prayed)
    ?? list.find((t) => t.at && Date.parse(t.at) > now.getTime()) ?? null;
  const ishaAt = list.find((t) => t.key === "isha")?.at;
  // Qada owed: every unmarked prayer on a past day since the habit was created
  // (capped lookback), minus what has been made up. Derived, never a counter.
  const createdDay = isoDateInTz(new Date(h.createdAt), ctx.config.TIMEZONE);
  const from = createdDay > addDays(today, -365) ? createdDay : addDays(today, -365);
  const madeUp = new Map((ctx.db.$client
    .prepare("SELECT prayer, made_up AS n FROM prayer_qada WHERE habit_id = ?").all(h.id) as { prayer: string; n: number }[])
    .map((r) => [r.prayer, r.n]));
  const prayedPast = new Map<string, number>();
  for (const r of ctx.db.$client
    .prepare("SELECT prayer, count(*) AS n FROM prayer_days WHERE habit_id = ? AND prayed = 1 AND day >= ? AND day < ? GROUP BY prayer")
    .all(h.id, from, today) as { prayer: string; n: number }[]) prayedPast.set(r.prayer, r.n);
  const pastDays = Math.max(0, Math.round((Date.parse(today) - Date.parse(from)) / 86_400_000));
  const qada = PRAYER_KEYS.map((key) => ({
    key, label: PRAYER_LABELS[key],
    count: Math.max(0, pastDays - (prayedPast.get(key) ?? 0) - (madeUp.get(key) ?? 0)),
  }));
  return {
    needsLocation: !hasLoc,
    date: today,
    isFriday: times?.isFriday ?? new Date(`${today}T12:00:00Z`).getUTCDay() === 5,
    locationLabel: config.locationLabel ?? null,
    method, asrSchool,
    times: list,
    sunrise: times?.sunrise ?? null,
    nextPrayer: next?.time ? { key: next.key, label: next.label, time: next.time } : null,
    unmarkedAfterIsha: !!ishaAt && now.getTime() > Date.parse(ishaAt) + 60 * 60_000 && unmarked.length > 0,
    unmarked,
    qada,
    qadaTotal: qada.reduce((s, q) => s + q.count, 0),
  };
}

export function listHabits(ctx: AppContext, now = new Date(), area?: "work" | "personal" | null) {
  const today = todayInTz(ctx.config.TIMEZONE, now);
  return rows(ctx)
    // Area filter (work window): prayer bypasses it — always both areas.
    .filter((h) => !area || h.template === "prayer" || (parseConfig(h.config).area ?? "personal") === area)
    .map((h) => {
    const config = parseConfig(h.config);
    const target = targetOf({ template: h.template, config });
    const days = ctx.db.$client
      .prepare("SELECT day, value FROM habit_days WHERE habit_id = ? ORDER BY day DESC").all(h.id) as { day: string; value: number }[];
    const byDay = new Map(days.map((d) => [d.day, d.value]));
    const met = (day: string) => (byDay.get(day) ?? 0) >= target;
    let streak = 0;
    let cursor = met(today) ? today : addDays(today, -1);
    while (met(cursor)) { streak++; cursor = addDays(cursor, -1); }
    const todayValue = byDay.get(today) ?? 0;
    const totalValue = days.reduce((s, d) => s + d.value, 0);
    return {
      id: h.id, name: h.name, createdAt: h.createdAt,
      template: h.template as HabitTemplate | null,
      area: config.area ?? "personal",
      config,
      unit: config.unit ?? null,
      dailyTarget: target,
      todayValue,
      doneToday: met(today),
      streak,
      totalDays: days.filter((d) => d.value >= target).length,
      totalValue,
      // Reading progress through the book (also useful for any totalPages habit).
      progressPct: config.totalPages ? Math.min(100, Math.round((totalValue / config.totalPages) * 100)) : null,
      last7: Array.from({ length: 7 }, (_, i) => {
        const d = addDays(today, i - 6);
        return { date: d, done: met(d), value: byDay.get(d) ?? 0 };
      }),
      prayer: h.template === "prayer" ? prayerState(ctx, h, config, today, now) : null,
    };
  });
}
export type HabitView = ReturnType<typeof listHabits>[number];

export function createHabit(
  ctx: AppContext,
  input: { name?: string; template?: HabitTemplate; config?: HabitConfig } | string,
) {
  const opts = typeof input === "string" ? { name: input } : input;
  const template = opts.template ?? null;
  const defaults = template ? TEMPLATE_DEFAULTS[template] : null;
  const config: HabitConfig = { ...(defaults?.config ?? {}), ...(opts.config ?? {}) };
  if (template === "quran" && config.quranUnit) config.unit = config.quranUnit;
  const name = (opts.name?.trim() || defaults?.name || "Habit").slice(0, 80);
  const id = `hab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  ctx.db.$client.prepare("INSERT INTO habits(id, name, created_at, template, config) VALUES (?, ?, ?, ?, ?)")
    .run(id, name, new Date().toISOString(), template, JSON.stringify(config));
  return listHabits(ctx);
}

function habitRow(ctx: AppContext, id: string): HabitRow | undefined {
  return rows(ctx).find((h) => h.id === id);
}

/** Log an amount for today: mode "add" adds (water +1), "set" replaces. 0 clears. */
export function logHabit(ctx: AppContext, id: string, amount: number, mode: "add" | "set" = "add", day?: string) {
  const date = day ?? todayInTz(ctx.config.TIMEZONE);
  const existing = ctx.db.$client
    .prepare("SELECT value FROM habit_days WHERE habit_id = ? AND day = ?").get(id, date) as { value: number } | undefined;
  const value = Math.max(0, mode === "add" ? (existing?.value ?? 0) + amount : amount);
  if (value === 0) ctx.db.$client.prepare("DELETE FROM habit_days WHERE habit_id = ? AND day = ?").run(id, date);
  else ctx.db.$client.prepare(
    "INSERT INTO habit_days(habit_id, day, value) VALUES (?, ?, ?) ON CONFLICT(habit_id, day) DO UPDATE SET value = excluded.value",
  ).run(id, date, value);
  return listHabits(ctx);
}

/** Classic tick: done -> clear, not done -> set to the daily target. */
export function tickHabit(ctx: AppContext, id: string, day?: string) {
  const date = day ?? todayInTz(ctx.config.TIMEZONE);
  const h = habitRow(ctx, id);
  const target = h ? targetOf({ template: h.template, config: parseConfig(h.config) }) : 1;
  const existing = ctx.db.$client
    .prepare("SELECT value FROM habit_days WHERE habit_id = ? AND day = ?").get(id, date) as { value: number } | undefined;
  return logHabit(ctx, id, existing && existing.value >= target ? 0 : target, "set", date);
}

export function updateHabit(ctx: AppContext, id: string, patch: { name?: string; config?: HabitConfig }) {
  const h = habitRow(ctx, id);
  if (!h) return listHabits(ctx);
  const config: HabitConfig = { ...parseConfig(h.config), ...(patch.config ?? {}) };
  if (h.template === "quran" && config.quranUnit) config.unit = config.quranUnit;
  ctx.db.$client.prepare("UPDATE habits SET name = ?, config = ? WHERE id = ?")
    .run((patch.name?.trim() || h.name).slice(0, 80), JSON.stringify(config), id);
  return listHabits(ctx);
}

export function deleteHabit(ctx: AppContext, id: string) {
  ctx.db.$client.prepare("UPDATE habits SET archived = 1 WHERE id = ?").run(id);
  return listHabits(ctx);
}

/** Mark/unmark one prayer today; habit day value mirrors the prayed count. */
export function markPrayer(ctx: AppContext, id: string, prayer: PrayerKey, prayed: boolean, day?: string) {
  const date = day ?? todayInTz(ctx.config.TIMEZONE);
  ctx.db.$client.prepare(
    "INSERT INTO prayer_days(habit_id, day, prayer, prayed) VALUES (?, ?, ?, ?) ON CONFLICT(habit_id, day, prayer) DO UPDATE SET prayed = excluded.prayed",
  ).run(id, date, prayer, prayed ? 1 : 0);
  const n = (ctx.db.$client
    .prepare("SELECT count(*) AS n FROM prayer_days WHERE habit_id = ? AND day = ? AND prayed = 1").get(id, date) as { n: number }).n;
  if (date === todayInTz(ctx.config.TIMEZONE)) logHabit(ctx, id, n, "set", date);
  else if (n === 0) ctx.db.$client.prepare("DELETE FROM habit_days WHERE habit_id = ? AND day = ?").run(id, date);
  else ctx.db.$client.prepare(
    "INSERT INTO habit_days(habit_id, day, value) VALUES (?, ?, ?) ON CONFLICT(habit_id, day) DO UPDATE SET value = excluded.value",
  ).run(id, date, n);
  return listHabits(ctx);
}

/** One qada made up: only counts while some are actually owed. */
export function clearQada(ctx: AppContext, id: string, prayer: PrayerKey) {
  const view = listHabits(ctx).find((h) => h.id === id);
  if (!view?.prayer || (view.prayer.qada.find((q) => q.key === prayer)?.count ?? 0) <= 0) return listHabits(ctx);
  ctx.db.$client.prepare(
    "INSERT INTO prayer_qada(habit_id, prayer, made_up) VALUES (?, ?, 1) ON CONFLICT(habit_id, prayer) DO UPDATE SET made_up = made_up + 1",
  ).run(id, prayer);
  return listHabits(ctx);
}

export interface PrayerReminderDue {
  habitId: string; prayer: PrayerKey; label: string; time: string;
  silent: boolean; adhanTone: boolean; kind: "prayer" | "unmarked";
}

/**
 * Prayer reminders due in the last `windowMinutes` (server tick + schedule):
 * prayer times with reminder on, plus the Isha+60 unmarked prompt.
 */
export function duePrayerReminders(ctx: AppContext, now = new Date(), windowMinutes = 1): PrayerReminderDue[] {
  const out: PrayerReminderDue[] = [];
  for (const h of listHabits(ctx, now)) {
    if (!h.prayer || h.prayer.needsLocation) continue;
    for (const t of h.prayer.times) {
      if (!t.at || !t.reminder) continue;
      const diffMin = (now.getTime() - Date.parse(t.at)) / 60_000;
      if (diffMin >= 0 && diffMin < windowMinutes)
        out.push({ habitId: h.id, prayer: t.key, label: t.label, time: t.time!, silent: t.silent, adhanTone: h.config.adhanTone !== false, kind: "prayer" });
    }
    const isha = h.prayer.times.find((t) => t.key === "isha");
    if (isha?.at && h.prayer.unmarked.length > 0) {
      const diffMin = (now.getTime() - (Date.parse(isha.at) + 60 * 60_000)) / 60_000;
      if (diffMin >= 0 && diffMin < windowMinutes)
        out.push({ habitId: h.id, prayer: "isha", label: "Unmarked prayers", time: isha.time!, silent: false, adhanTone: false, kind: "unmarked" });
    }
  }
  return out;
}

/** Upcoming prayer reminder entries for the Android notification schedule. */
export function prayerScheduleEntries(ctx: AppContext, days = 7) {
  const today = todayInTz(ctx.config.TIMEZONE);
  const out: { habitId: string; prayer: PrayerKey; label: string; at: string; date: string; silent: boolean; kind: "prayer" | "unmarked" }[] = [];
  for (const h of rows(ctx)) {
    if (h.template !== "prayer") continue;
    const config = parseConfig(h.config);
    if (typeof config.lat !== "number" || typeof config.lng !== "number") continue;
    for (let i = 0; i < days; i++) {
      const date = addDays(today, i);
      const times = prayerTimes(date, config.lat, config.lng, tzOffsetHours(ctx.config.TIMEZONE, date),
        config.method ?? "umm-al-qura", config.asrSchool ?? "shafii");
      for (const key of PRAYER_KEYS) {
        if (config.reminders?.[key] === false) continue;
        const at = zonedToInstant(date, times[key], ctx.config.TIMEZONE);
        if (at.getTime() > Date.now())
          out.push({
            habitId: h.id, prayer: key,
            label: key === "dhuhr" && times.isFriday ? "Jumuah" : PRAYER_LABELS[key],
            at: at.toISOString(), date, silent: config.silent?.[key] === true, kind: "prayer",
          });
      }
      // Isha + 60 unmarked prompt (worded conditionally; marking all five
      // after the phone synced can still leave this one to fire).
      const promptAt = new Date(zonedToInstant(date, times.isha, ctx.config.TIMEZONE).getTime() + 60 * 60_000);
      if (promptAt.getTime() > Date.now())
        out.push({ habitId: h.id, prayer: "isha", label: "Unmarked prayers", at: promptAt.toISOString(), date, silent: false, kind: "unmarked" });
    }
  }
  return out;
}

/** Drag-reorder habits. Exact current set or refused. */
export function reorderHabits(ctx: AppContext, orderedIds: string[]): { order: string[] } {
  const all = rows(ctx);
  const ids = new Set(all.map((h) => h.id));
  if (orderedIds.length !== all.length || new Set(orderedIds).size !== orderedIds.length || orderedIds.some((id) => !ids.has(id)))
    throw new ValidationError("That list changed while you were dragging — refresh and try again.");
  const upd = ctx.db.$client.prepare("UPDATE habits SET sort_order = ? WHERE id = ?");
  orderedIds.forEach((id, i) => upd.run(i, id));
  return { order: orderedIds };
}
