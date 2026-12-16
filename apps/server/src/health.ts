/**
 * Health sync: daily metrics from Android Health Connect and Huawei Health
 * export imports, auto-logged into template habits.
 *
 * Routes in: Huawei Health does not document a direct Health Connect sync
 * in most regions (some regional privacy notices describe consent-based
 * sharing under Me → Privacy management → Data sharing). The reliable
 * Android path today is Huawei band → Huawei Health → Health Sync bridge
 * app → Health Connect → OmniCore, or Huawei Health's own data-sharing
 * toggle where it exists. Direct Huawei Health Kit needs a Huawei
 * developer account, HUAWEI ID + Health Kit scope approval (restricted
 * scopes: manual review ~15 working days, 100-user test cap) and the
 * signing fingerprint registered in AppGallery Connect — that is Sabbir's
 * account step, documented in docs/GUIDE.md, not code we can ship blind.
 * The third route is the Huawei data copy (Privacy Centre → Request Your
 * Data → Health): a password ZIP of JSON; the JSON files import here.
 */
import { z } from "zod";
import type { AppContext } from "./context.js";
import { listHabits, logHabit } from "./habits.js";

export const HealthDaySchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  steps: z.number().int().min(0).max(500_000).optional(),
  activeKcal: z.number().min(0).max(50_000).optional(),
  totalKcal: z.number().min(0).max(50_000).optional(),
  workoutMinutes: z.number().min(0).max(1_440).optional(),
  sleepHours: z.number().min(0).max(24).optional(),
  avgHr: z.number().min(20).max(250).optional(),
  weightKg: z.number().min(10).max(500).optional(),
  waterLiters: z.number().min(0).max(30).optional(),
  distanceM: z.number().min(0).max(500_000).optional(),
}).strict();
export type HealthDay = z.infer<typeof HealthDaySchema>;

export const HealthSyncSchema = z.object({
  source: z.enum(["health-connect", "huawei-import"]),
  days: z.array(HealthDaySchema).min(1).max(366),
}).strict();

const COLS = [
  ["steps", "steps"], ["activeKcal", "active_kcal"], ["totalKcal", "total_kcal"],
  ["workoutMinutes", "workout_minutes"], ["sleepHours", "sleep_hours"],
  ["avgHr", "avg_hr"], ["weightKg", "weight_kg"], ["waterLiters", "water_liters"],
  ["distanceM", "distance_m"],
] as const;

/**
 * Store days (newer sync wins per metric, nulls never erase) and auto-log
 * template habits: exercise ← workout minutes (or steps/kcal when the
 * habit unit says so), sleep ← sleep hours, water ← litres→glasses.
 * Auto-log only ever raises a day's value; manual entries are never lowered.
 */
export function syncHealth(ctx: AppContext, source: string, days: HealthDay[]) {
  const now = new Date().toISOString();
  for (const d of days) {
    const vals = COLS.map(([k]) => d[k] ?? null);
    ctx.db.$client.prepare(
      `INSERT INTO health_days(day, source, ${COLS.map(([, c]) => c).join(", ")}, updated_at)
       VALUES (?, ?, ${COLS.map(() => "?").join(", ")}, ?)
       ON CONFLICT(day, source) DO UPDATE SET
         ${COLS.map(([, c]) => `${c} = COALESCE(excluded.${c}, health_days.${c})`).join(", ")},
         updated_at = excluded.updated_at`,
    ).run(d.day, source, ...vals, now);
  }
  const applied: { habit: string; day: string; value: number }[] = [];
  for (const h of listHabits(ctx)) {
    if (!h.template) continue;
    for (const d of days) {
      let value: number | undefined;
      if (h.template === "exercise") {
        const unit = (h.config.unit ?? "minutes").toLowerCase();
        value = unit.startsWith("step") ? d.steps
          : unit.includes("kcal") || unit.includes("cal") ? (d.activeKcal ?? d.totalKcal)
          : d.workoutMinutes;
      } else if (h.template === "sleep") value = d.sleepHours;
      else if (h.template === "water" && d.waterLiters != null) {
        const unit = (h.config.unit ?? "glasses").toLowerCase();
        value = unit.includes("liter") || unit === "l" || unit.includes("litre")
          ? d.waterLiters : Math.round(d.waterLiters / 0.25);
      }
      if (value == null || value <= 0) continue;
      const rounded = Math.round(value * 100) / 100;
      const existing = ctx.db.$client
        .prepare("SELECT value FROM habit_days WHERE habit_id = ? AND day = ?").get(h.id, d.day) as { value: number } | undefined;
      if ((existing?.value ?? 0) < rounded) {
        logHabit(ctx, h.id, rounded, "set", d.day);
        applied.push({ habit: h.name, day: d.day, value: rounded });
      }
    }
  }
  return { stored: days.length, applied, health: healthSummary(ctx), habits: listHabits(ctx) };
}

export function healthSummary(ctx: AppContext) {
  const rows = ctx.db.$client.prepare(
    `SELECT day, source, steps, active_kcal AS activeKcal, total_kcal AS totalKcal,
            workout_minutes AS workoutMinutes, sleep_hours AS sleepHours, avg_hr AS avgHr,
            weight_kg AS weightKg, water_liters AS waterLiters, distance_m AS distanceM,
            updated_at AS updatedAt
     FROM health_days ORDER BY day DESC, updated_at DESC LIMIT 60`,
  ).all() as Record<string, unknown>[];
  // One entry per day: the most recently updated source wins.
  const byDay = new Map<string, Record<string, unknown>>();
  for (const r of rows) if (!byDay.has(r.day as string)) byDay.set(r.day as string, r);
  return { days: [...byDay.values()].slice(0, 30), lastSync: rows[0]?.updatedAt ?? null };
}

// ---------------------------------------------------------- Huawei import
/**
 * Parse Huawei Health data-copy JSON (motion path detail / daily summary
 * shapes vary by region and year, so this is deliberately tolerant):
 * walks any nested structure collecting records with a start time plus
 * calories/distance/duration/steps, and daily objects with a date plus
 * step/calorie/sleep fields. Unknown shapes yield no days, never a crash.
 */
export function parseHuaweiExport(input: unknown): HealthDay[] {
  const byDay = new Map<string, HealthDay & { _workout: number; _kcal: number; _dist: number }>();
  const get = (day: string) => {
    let d = byDay.get(day);
    if (!d) { d = { day, _workout: 0, _kcal: 0, _dist: 0 }; byDay.set(day, d); }
    return d;
  };
  const num = (v: unknown): number | undefined => {
    const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  const dayOf = (v: unknown): string | undefined => {
    if (typeof v === "number" && v > 1e11) return new Date(v).toISOString().slice(0, 10);
    if (typeof v === "number" && v > 1e8) return new Date(v * 1000).toISOString().slice(0, 10);
    if (typeof v === "string") {
      const m = v.match(/(\d{4})[-/](\d{2})[-/](\d{2})/);
      if (m) return `${m[1]}-${m[2]}-${m[3]}`;
      const t = Date.parse(v);
      if (Number.isFinite(t)) return new Date(t).toISOString().slice(0, 10);
    }
    return undefined;
  };
  const pick = (o: Record<string, unknown>, keys: string[]) => {
    for (const k of keys) if (o[k] !== undefined) return o[k];
    return undefined;
  };
  let seen = 0;
  const walk = (v: unknown, depth: number) => {
    if (depth > 8 || seen > 200_000 || v == null) return;
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (typeof v !== "object") return;
    seen++;
    const o = v as Record<string, unknown>;
    const day = dayOf(pick(o, ["startTime", "start_time", "beginTime", "date", "day", "recordDay", "time", "timestamp"]));
    if (day) {
      const d = get(day);
      const steps = num(pick(o, ["steps", "stepCount", "totalSteps", "step"]));
      if (steps != null && steps > 0) d.steps = Math.max(d.steps ?? 0, Math.round(steps));
      const kcal = num(pick(o, ["calories", "calorie", "activeCalories", "totalCalories", "kcal"]));
      const end = dayOf(pick(o, ["endTime", "end_time", "finishTime"]));
      const startMs = typeof o.startTime === "number" ? o.startTime : undefined;
      const endMs = typeof o.endTime === "number" ? o.endTime : undefined;
      const durMin = num(pick(o, ["durationMinutes", "workoutMinutes"]))
        ?? (num(pick(o, ["duration", "totalTime", "sportTime"])) != null
          ? (num(pick(o, ["duration", "totalTime", "sportTime"]))! > 600
            ? num(pick(o, ["duration", "totalTime", "sportTime"]))! / 60
            : num(pick(o, ["duration", "totalTime", "sportTime"])))
          : undefined)
        ?? (startMs && endMs && endMs > startMs ? (endMs - startMs) / 60_000 : undefined);
      // A record with an end/duration is a workout; calories accumulate.
      if (durMin != null && durMin > 0 && durMin <= 1_440 && (end || startMs)) {
        d._workout += durMin;
        if (kcal != null) d._kcal += kcal > 20_000 ? kcal / 1000 : kcal; // some exports use cal
      } else if (kcal != null && kcal > 0) {
        d.activeKcal = Math.max(d.activeKcal ?? 0, kcal > 20_000 ? kcal / 1000 : kcal);
      }
      const dist = num(pick(o, ["distance", "totalDistance", "distanceMeters"]));
      if (dist != null && dist > 0) d._dist += dist;
      const sleepMin = num(pick(o, ["sleepMinutes", "totalSleepTime", "sleepDuration"]));
      if (sleepMin != null && sleepMin > 0) d.sleepHours = Math.min(24, sleepMin > 30 ? sleepMin / 60 : sleepMin);
      const hr = num(pick(o, ["avgHeartRate", "averageHeartRate", "heartRate", "avgHr"]));
      if (hr != null && hr >= 20 && hr <= 250) d.avgHr = hr;
      const weight = num(pick(o, ["weight", "weightKg", "bodyWeight"]));
      if (weight != null && weight >= 10 && weight <= 500) d.weightKg = weight;
    }
    for (const x of Object.values(o)) walk(x, depth + 1);
  };
  walk(input, 0);
  return [...byDay.values()]
    .map(({ _workout, _kcal, _dist, ...d }) => ({
      ...d,
      workoutMinutes: _workout > 0 ? Math.round(_workout) : d.workoutMinutes,
      activeKcal: d.activeKcal ?? (_kcal > 0 ? Math.round(_kcal) : undefined),
      distanceM: _dist > 0 ? Math.round(_dist) : d.distanceM,
    }))
    .filter((d) => Object.keys(d).length > 1)
    .sort((a, b) => a.day.localeCompare(b.day));
}
