/**
 * Standalone migration export: everything the Android app needs to move from
 * server mode to standalone mode in one authenticated read — full habit
 * history (days, prayer marks, qada made-up), all health days, effective
 * settings/prefs/notification prefs, and non-secret AI/Drive configuration.
 * Secrets never leave: no API keys, tokens, passwords or OAuth secrets.
 */
import type { AppContext } from "./context.js";
import { notifyPrefs } from "./notify.js";

const stripUrlSecrets = (raw: string | undefined): string => {
  if (!raw) return "";
  try {
    const u = new URL(raw);
    u.username = ""; u.password = ""; u.search = ""; u.hash = "";
    return u.toString().replace(/\/+$/, "");
  } catch { return ""; }
};

export function migrationExport(ctx: AppContext) {
  const db = ctx.db.$client;
  const habits = (db.prepare(
    "SELECT id, name, created_at AS createdAt, template, config FROM habits WHERE archived = 0 ORDER BY created_at",
  ).all() as { id: string; name: string; createdAt: string; template: string | null; config: string }[]).map((h) => {
    let config: Record<string, unknown> = {};
    try { config = JSON.parse(h.config) as Record<string, unknown>; } catch { /* keep empty */ }
    const days: Record<string, number> = {};
    for (const r of db.prepare("SELECT day, value FROM habit_days WHERE habit_id = ? ORDER BY day").all(h.id) as { day: string; value: number }[])
      days[r.day] = r.value;
    const prayers: Record<string, Record<string, boolean>> = {};
    for (const r of db.prepare("SELECT day, prayer, prayed FROM prayer_days WHERE habit_id = ? ORDER BY day").all(h.id) as { day: string; prayer: string; prayed: number }[])
      (prayers[r.day] ??= {})[r.prayer] = !!r.prayed;
    const qadaCleared: Record<string, number> = {};
    for (const r of db.prepare("SELECT prayer, made_up AS n FROM prayer_qada WHERE habit_id = ?").all(h.id) as { prayer: string; n: number }[])
      qadaCleared[r.prayer] = r.n;
    return { id: h.id, name: h.name, template: h.template, config, createdAt: h.createdAt, days, prayers, qadaCleared };
  });
  const health = db.prepare(
    `SELECT day, source, steps, active_kcal AS activeKcal, total_kcal AS totalKcal,
            workout_minutes AS workoutMinutes, sleep_hours AS sleepHours, avg_hr AS avgHr,
            weight_kg AS weightKg, water_liters AS waterLiters, distance_m AS distanceM,
            updated_at AS updatedAt
     FROM health_days ORDER BY day, updated_at`,
  ).all();
  const settings: Record<string, string> = {};
  for (const g of ctx.settings.describe(ctx.appliedSettings))
    for (const item of g.items) settings[item.key] = item.value;
  const cfg = ctx.config;
  return {
    format: "omnicore-migration", version: 1, exportedAt: new Date().toISOString(),
    habits, health,
    prefs: ctx.settings.prefs(),
    settings,
    notifications: notifyPrefs(ctx),
    // Non-secret configuration only. Keys/secrets stay on the server; the
    // user re-enters them on the device if their endpoint needs one.
    ai: {
      provider: cfg.AI_PROVIDER,
      baseUrl: stripUrlSecrets(cfg.AI_PROVIDER === "openai" ? cfg.AI_BASE_URL : cfg.OLLAMA_BASE_URL),
      model: cfg.AI_PROVIDER === "none" ? "" : cfg.AI_CHAT_MODEL,
    },
    drive: { clientId: cfg.GOOGLE_DRIVE_CLIENT_ID ?? "" },
  };
}
export type MigrationExport = ReturnType<typeof migrationExport>;
