import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { clearQada, createHabit, duePrayerReminders, listHabits, logHabit, markPrayer, prayerScheduleEntries } from "../src/habits.js";
import { buildHttp } from "../src/http.js";
import { notificationSchedule } from "../src/notify.js";
import { parsePlanFile, planAiPrompt, planFormatExample, planFormatSchema, PlanFileSchema } from "../src/plan-import.js";
import { prayerTimes } from "../src/prayer.js";

const TOKEN = "test-token-0123456789";
const H = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };

async function setup(tz = "Asia/Riyadh") {
  const dir = mkdtempSync(join(tmpdir(), "omnicore-habits-"));
  const config = loadConfig({ VAULT_PATH: join(dir, "vault"), DATABASE_PATH: join(dir, "app.db"), API_TOKEN: TOKEN, AI_PROVIDER: "none", TIMEZONE: tz });
  mkdirSync(join(dir, "vault"), { recursive: true });
  const ctx = createContext(config);
  await ctx.indexer.fullScan();
  const app = await buildHttp(ctx, { logger: false });
  return Object.assign(app, { testCtx: ctx });
}
const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

describe("prayer calculation (in code, no API)", () => {
  it("Makkah mid-December, Umm al-Qura: sane ordered times, Isha = Maghrib + 90", () => {
    const t = prayerTimes("2026-12-16", 21.4225, 39.8262, 3);
    // Published Makkah tables for mid-Dec: Fajr ~05:30, sunrise ~06:52,
    // Dhuhr ~12:16, Maghrib ~17:41. Allow a few minutes either way.
    expect(mins(t.fajr)).toBeGreaterThanOrEqual(mins("05:24"));
    expect(mins(t.fajr)).toBeLessThanOrEqual(mins("05:40"));
    expect(mins(t.sunrise)).toBeGreaterThanOrEqual(mins("06:47"));
    expect(mins(t.sunrise)).toBeLessThanOrEqual(mins("06:57"));
    expect(mins(t.dhuhr)).toBeGreaterThanOrEqual(mins("12:12"));
    expect(mins(t.dhuhr)).toBeLessThanOrEqual(mins("12:21"));
    expect(mins(t.maghrib)).toBeGreaterThanOrEqual(mins("17:37"));
    expect(mins(t.maghrib)).toBeLessThanOrEqual(mins("17:46"));
    expect(mins(t.isha) - mins(t.maghrib)).toBe(90);
    expect(mins(t.fajr)).toBeLessThan(mins(t.sunrise));
    expect(mins(t.dhuhr)).toBeLessThan(mins(t.asr));
    expect(mins(t.asr)).toBeLessThan(mins(t.maghrib));
    expect(t.isFriday).toBe(false); // 2026-12-16 is a Wednesday
  });

  it("methods and Asr school move the right prayers", () => {
    const uq = prayerTimes("2026-12-16", 21.4225, 39.8262, 3, "umm-al-qura", "shafii");
    const isna = prayerTimes("2026-12-16", 21.4225, 39.8262, 3, "isna", "shafii");
    const hanafi = prayerTimes("2026-12-16", 21.4225, 39.8262, 3, "umm-al-qura", "hanafi");
    const egypt = prayerTimes("2026-12-16", 30.0444, 31.2357, 2, "egypt", "shafii");
    expect(mins(isna.fajr)).toBeGreaterThan(mins(uq.fajr)); // 15° is later than 18.5°
    expect(mins(isna.isha)).toBeLessThan(mins(uq.isha)); // angle Isha beats Maghrib+90 here
    expect(mins(hanafi.asr)).toBeGreaterThan(mins(uq.asr) + 30);
    expect(mins(egypt.fajr)).toBeLessThan(mins(egypt.sunrise));
    for (const m of ["umm-al-qura", "mwl", "isna", "egypt", "karachi"] as const) {
      const t = prayerTimes("2026-03-20", 24.7136, 46.6753, 3, m);
      expect(mins(t.fajr)).toBeLessThan(mins(t.dhuhr));
      expect(mins(t.isha)).toBeGreaterThan(mins(t.maghrib));
    }
  });

  it("Friday is flagged (Jumuah replaces Dhuhr)", () => {
    expect(prayerTimes("2026-12-18", 21.4225, 39.8262, 3).isFriday).toBe(true);
  });
});

describe("habit templates + progress", () => {
  it("reading: book, daily target, log pages, progress %", async () => {
    const app = await setup();
    let habits = createHabit(app.testCtx, {
      template: "reading", config: { bookName: "Atomic Habits", totalPages: 320, dailyTarget: 10 },
    });
    const h = habits.find((x) => x.template === "reading")!;
    expect(h).toMatchObject({ name: "Reading", unit: "pages", dailyTarget: 10, todayValue: 0, doneToday: false, progressPct: 0 });
    habits = logHabit(app.testCtx, h.id, 6);
    expect(habits[0]).toMatchObject({ todayValue: 6, doneToday: false });
    habits = logHabit(app.testCtx, h.id, 6); // adds, crosses the target
    expect(habits[0]).toMatchObject({ todayValue: 12, doneToday: true, streak: 1, progressPct: 4 });
    habits = logHabit(app.testCtx, h.id, -2); // water-style +/- works generically
    expect(habits[0]!.todayValue).toBe(10);
    await app.close();
  });

  it("every template creates with its defaults; custom habits still tick", async () => {
    const app = await setup();
    for (const template of ["exercise", "language", "quran", "water", "sleep", "coding"] as const) {
      createHabit(app.testCtx, { template });
    }
    const habits = listHabits(app.testCtx);
    expect(habits.map((h) => h.template)).toEqual(["exercise", "language", "quran", "water", "sleep", "coding"]);
    expect(habits.find((h) => h.template === "water")).toMatchObject({ unit: "glasses", dailyTarget: 8 });
    expect(habits.find((h) => h.template === "sleep")!.config.bedtime).toBe("23:00");
    const custom = createHabit(app.testCtx, "No sugar").find((h) => h.name === "No sugar")!;
    expect(custom.template).toBeNull();
    const ticked = logHabit(app.testCtx, custom.id, 1, "set");
    expect(ticked.find((h) => h.id === custom.id)!.doneToday).toBe(true);
    await app.close();
  });

  it("API: create template, log, update config, bad config is 400", async () => {
    const app = await setup();
    let r = await app.inject({ method: "POST", url: "/api/habits", headers: H, payload: { template: "water", config: { dailyTarget: 6 } } });
    expect(r.statusCode).toBe(201);
    const id = r.json().habits[0].id;
    r = await app.inject({ method: "POST", url: `/api/habits/${id}/log`, headers: H, payload: { amount: 1 } });
    expect(r.json().habits[0].todayValue).toBe(1);
    r = await app.inject({ method: "PUT", url: `/api/habits/${id}`, headers: H, payload: { config: { dailyTarget: 4 } } });
    expect(r.json().habits[0].dailyTarget).toBe(4);
    r = await app.inject({ method: "POST", url: "/api/habits", headers: H, payload: { template: "water", config: { lat: 999 } } });
    expect(r.statusCode).toBe(400);
    r = await app.inject({ method: "GET", url: "/api/habits", headers: H });
    expect(r.json().cities.some((c: { name: string }) => c.name === "Makkah")).toBe(true);
    await app.close();
  });
});

describe("prayer habit: marking, Jumuah label, qada, reminders", () => {
  it("marks prayers, counts toward the day, qada accrues from missed past days and clears", async () => {
    const app = await setup();
    const ctx = app.testCtx;
    let habits = createHabit(ctx, { template: "prayer", config: { lat: 21.4225, lng: 39.8262, locationLabel: "Makkah" } });
    const h = habits[0]!;
    expect(h.prayer!.needsLocation).toBe(false);
    expect(h.prayer!.times.map((t) => t.key)).toEqual(["fajr", "dhuhr", "asr", "maghrib", "isha"]);
    expect(h.prayer!.qadaTotal).toBe(0); // created today: nothing owed yet

    habits = markPrayer(ctx, h.id, "fajr", true);
    expect(habits[0]).toMatchObject({ todayValue: 1, doneToday: false });
    expect(habits[0]!.prayer!.times[0]!.prayed).toBe(true);

    // Pretend the habit started 3 days ago and only Fajr was prayed yesterday:
    // owed = 3 days x 5 - 1 prayed = 14, per-prayer counts visible.
    const today = habits[0]!.prayer!.date;
    const past = (n: number) => new Date(Date.parse(today) - n * 86_400_000).toISOString().slice(0, 10);
    ctx.db.$client.prepare("UPDATE habits SET created_at = ? WHERE id = ?")
      .run(new Date(Date.parse(today) - 3 * 86_400_000).toISOString(), h.id);
    markPrayer(ctx, h.id, "fajr", true, past(1));
    habits = listHabits(ctx);
    expect(habits[0]!.prayer!.qadaTotal).toBe(14);
    expect(habits[0]!.prayer!.qada.find((q) => q.key === "fajr")!.count).toBe(2);
    expect(habits[0]!.prayer!.qada.find((q) => q.key === "isha")!.count).toBe(3);

    habits = clearQada(ctx, h.id, "isha");
    expect(habits[0]!.prayer!.qada.find((q) => q.key === "isha")!.count).toBe(2);
    expect(habits[0]!.prayer!.qadaTotal).toBe(13);
    // Clearing more than owed never goes negative.
    for (let i = 0; i < 5; i++) habits = clearQada(ctx, h.id, "isha");
    expect(habits[0]!.prayer!.qada.find((q) => q.key === "isha")!.count).toBe(0);
    await app.close();
  });

  it("Jumuah label on Friday, unmarked-after-Isha prompt, schedule + due reminders", async () => {
    const app = await setup();
    const ctx = app.testCtx;
    createHabit(ctx, { template: "prayer", config: { lat: 21.4225, lng: 39.8262, locationLabel: "Makkah", reminders: { fajr: false }, silent: { isha: true } } });
    // Friday 2026-12-18, 21:00 Riyadh = 18:00 UTC: past Isha (19:12) + 60m.
    const fridayNight = new Date("2026-12-18T18:30:00Z");
    const h = listHabits(ctx, fridayNight)[0]!;
    expect(h.prayer!.isFriday).toBe(true);
    expect(h.prayer!.times.find((t) => t.key === "dhuhr")!.label).toBe("Jumuah");
    expect(h.prayer!.unmarkedAfterIsha).toBe(true);
    expect(h.prayer!.unmarked).toHaveLength(5);

    // Due-reminder window: exactly at Maghrib, and at Isha+60 unmarked.
    const maghribAt = Date.parse(h.prayer!.times.find((t) => t.key === "maghrib")!.at!);
    const due = duePrayerReminders(ctx, new Date(maghribAt + 30_000));
    expect(due.map((d) => d.prayer)).toContain("maghrib");
    const ishaAt = Date.parse(h.prayer!.times.find((t) => t.key === "isha")!.at!);
    const prompt = duePrayerReminders(ctx, new Date(ishaAt + 60 * 60_000 + 30_000));
    expect(prompt.some((d) => d.kind === "unmarked")).toBe(true);

    // Android schedule: fajr reminder off, isha silent, unmarked prompt present.
    const entries = prayerScheduleEntries(ctx);
    expect(entries.some((e) => e.prayer === "fajr" && e.kind === "prayer")).toBe(false);
    expect(entries.some((e) => e.prayer === "isha" && e.silent)).toBe(true);
    expect(entries.some((e) => e.kind === "unmarked")).toBe(true);
    const schedule = notificationSchedule(ctx).schedule;
    expect(schedule.some((s) => s.title.includes("time") && s.url === "/habits")).toBe(true);
    // v0.9.10: explicit kind, habit/prayer/date on prayer entries, and the
    // habit id never rides in taskId again.
    const prayerEntries = schedule.filter((s) => s.kind === "prayer");
    expect(prayerEntries.length).toBeGreaterThan(0);
    for (const e of prayerEntries) {
      expect(e.habitId).toBeTruthy();
      expect(e.prayer).toBeTruthy();
      expect(e.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(e.taskId).toBeUndefined();
    }
    expect(schedule.some((s) => s.kind === "unmarked" && s.taskId === undefined)).toBe(true);
    // Late tap after midnight: marking with the notification's date lands
    // on that date, and repeating it is idempotent (upsert, count stays).
    const habitId = prayerEntries[0]!.habitId!;
    markPrayer(ctx, habitId, "isha", true, "2026-12-17");
    markPrayer(ctx, habitId, "isha", true, "2026-12-17");
    const row = ctx.db.$client.prepare("SELECT value FROM habit_days WHERE habit_id = ? AND day = '2026-12-17'").get(habitId) as { value: number };
    expect(row.value).toBe(1);
    await app.close();
  });
});

describe("generated plan format (single source)", () => {
  it("example validates against the schema and covers every top-level field", () => {
    const example = planFormatExample();
    expect(() => parsePlanFile(example)).not.toThrow();
    for (const field of Object.keys(PlanFileSchema.shape)) {
      expect(example, `example missing ${field}`).toHaveProperty(field);
    }
    expect(example.habit?.template).toBe("prayer");
  });

  it("AI prompt contains every top-level field, templates and methods", () => {
    const prompt = planAiPrompt();
    for (const field of Object.keys(PlanFileSchema.shape)) expect(prompt).toContain(field);
    for (const t of ["prayer", "reading", "exercise", "language", "quran", "water", "sleep", "coding"]) {
      expect(prompt).toContain(t);
    }
    expect(prompt).toContain("umm-al-qura");
    expect(prompt).toContain("omnicore-plan");
  });

  it("schema is generated from zod and mentions habit template/config", () => {
    const schema = JSON.stringify(planFormatSchema());
    expect(schema).toContain("template");
    expect(schema).toContain("dailyTarget");
    expect(schema).toContain("bookedStart");
  });

  it("plan import creates a templated habit; format endpoints serve downloads", async () => {
    const app = await setup();
    const plan = { ...planFormatExample(), name: "Imported example" };
    let r = await app.inject({ method: "POST", url: "/api/plan/import", headers: H, payload: plan });
    expect(r.statusCode).toBe(200);
    expect(r.json().result.habitCreated).toBe(true);
    const prayer = listHabits(app.testCtx).find((h) => h.template === "prayer")!;
    expect(prayer.config).toMatchObject({ method: "umm-al-qura", locationLabel: "Makkah" });
    expect(prayer.prayer!.times[0]!.time).toMatch(/^\d{2}:\d{2}$/);

    r = await app.inject({ method: "GET", url: "/api/plan/format", headers: H });
    expect(r.json().prompt).toContain("Top-level fields");
    expect(r.json().example.kind).toBe("omnicore-plan");
    r = await app.inject({ method: "GET", url: "/api/plan/example.json", headers: H });
    expect(r.headers["content-disposition"]).toContain("omnicore-plan-example.json");
    expect(() => parsePlanFile(JSON.parse(r.body))).not.toThrow();
    r = await app.inject({ method: "GET", url: "/api/plan/schema.json", headers: H });
    expect(r.headers["content-disposition"]).toContain("omnicore-plan-schema.json");
    await app.close();
  });
});
