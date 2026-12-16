import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { todayInTz } from "@omnicore/core";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { createHabit, listHabits, logHabit } from "../src/habits.js";
import { healthSummary, parseHuaweiExport, syncHealth } from "../src/health.js";
import { buildHttp } from "../src/http.js";

const TODAY = todayInTz("Asia/Riyadh");
const TOKEN = "test-token-0123456789";
const H = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "omnicore-health-"));
  const config = loadConfig({ VAULT_PATH: join(dir, "vault"), DATABASE_PATH: join(dir, "app.db"), API_TOKEN: TOKEN, AI_PROVIDER: "none", TIMEZONE: "Asia/Riyadh" });
  mkdirSync(join(dir, "vault"), { recursive: true });
  const ctx = createContext(config);
  await ctx.indexer.fullScan();
  const app = await buildHttp(ctx, { logger: false });
  return Object.assign(app, { testCtx: ctx });
}

describe("health sync", () => {
  it("stores days and auto-logs exercise/sleep/water, never lowering manual", async () => {
    const app = await setup();
    const ctx = app.testCtx;
    createHabit(ctx, { template: "exercise" });
    createHabit(ctx, { template: "sleep" });
    createHabit(ctx, { template: "water" });
    const r = syncHealth(ctx, "health-connect", [
      { day: TODAY, steps: 8432, activeKcal: 412, workoutMinutes: 45, sleepHours: 7.5, avgHr: 72, weightKg: 80.2, waterLiters: 1.5, distanceM: 6100 },
    ]);
    expect(r.stored).toBe(1);
    expect(r.applied).toHaveLength(3);
    const habits = listHabits(ctx);
    expect(habits.find((h) => h.template === "exercise")!.last7.at(-1)!.value).toBe(45);
    expect(habits.find((h) => h.template === "sleep")!.last7.at(-1)!.value).toBe(7.5);
    expect(habits.find((h) => h.template === "water")!.last7.at(-1)!.value).toBe(6); // 1.5L / 250ml
    // Manual higher value survives a later lower sync; nulls never erase.
    const ex = habits.find((h) => h.template === "exercise")!;
    logHabit(ctx, ex.id, 90, "set", TODAY);
    syncHealth(ctx, "health-connect", [{ day: TODAY, steps: 9000 }]);
    expect(listHabits(ctx).find((h) => h.template === "exercise")!.last7.at(-1)!.value).toBe(90);
    const summary = healthSummary(ctx);
    expect(summary.days[0].steps).toBe(9000);
    expect(summary.days[0].activeKcal).toBe(412);
    await app.close();
  });

  it("exercise habit in steps/kcal units uses those metrics", async () => {
    const app = await setup();
    const ctx = app.testCtx;
    createHabit(ctx, { template: "exercise", name: "Steps", config: { unit: "steps", dailyTarget: 8000 } });
    syncHealth(ctx, "health-connect", [{ day: TODAY, steps: 8432, workoutMinutes: 45 }]);
    expect(listHabits(ctx)[0].last7.at(-1)!.value).toBe(8432);
    await app.close();
  });

  it("API: sync, summary, huawei import, empty import is a clear 422", async () => {
    const app = await setup();
    const sync = await app.inject({ method: "POST", url: "/api/health/sync", headers: H,
      payload: { source: "health-connect", days: [{ day: TODAY, steps: 100 }] } });
    expect(sync.statusCode).toBe(200);
    const get = await app.inject({ method: "GET", url: "/api/health", headers: H });
    expect(get.json().health.days[0].steps).toBe(100);
    const bad = await app.inject({ method: "POST", url: "/api/health/import-huawei", headers: H, payload: { nope: true } });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().message).toContain("Huawei");
    await app.close();
  });
});

describe("Huawei export parser", () => {
  it("motion-path style workouts accumulate minutes/kcal/distance per day", () => {
    const days = parseHuaweiExport([
      { startTime: Date.parse("2026-12-15T06:00:00Z"), endTime: Date.parse("2026-12-15T06:40:00Z"), calories: 320, distance: 5000 },
      { startTime: Date.parse("2026-12-15T18:00:00Z"), endTime: Date.parse("2026-12-15T18:20:00Z"), calories: 150, distance: 2000 },
    ]);
    expect(days).toHaveLength(1);
    expect(days[0].workoutMinutes).toBe(60);
    expect(days[0].activeKcal).toBe(470);
    expect(days[0].distanceM).toBe(7000);
  });

  it("daily summary shapes: steps, sleep, heart rate, weight; junk ignored", () => {
    const days = parseHuaweiExport({ data: [
      { date: TODAY, steps: 8432, totalSleepTime: 450, avgHeartRate: 72, weight: 80.2 },
      { unrelated: [1, 2, 3] },
    ] });
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ day: TODAY, steps: 8432, sleepHours: 7.5, avgHr: 72, weightKg: 80.2 });
    expect(parseHuaweiExport(null)).toEqual([]);
    expect(parseHuaweiExport("nope")).toEqual([]);
  });
});
