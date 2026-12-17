import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { createHabit, logHabit, markPrayer } from "../src/habits.js";
import { syncHealth } from "../src/health.js";
import { buildHttp } from "../src/http.js";

const TOKEN = "test-token-0123456789";

describe("standalone migration export", () => {
  it("exports full habits/health/settings without secrets; auth required", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omnicore-migration-"));
    mkdirSync(join(dir, "vault"), { recursive: true });
    const config = loadConfig({ VAULT_PATH: join(dir, "vault"), DATABASE_PATH: join(dir, "app.db"),
      API_TOKEN: TOKEN, AI_PROVIDER: "openai", AI_BASE_URL: "https://user:pass@ai.example.com/v1?key=x",
      AI_API_KEY: "top-secret-key", AI_CHAT_MODEL: "qwen3:4b-instruct",
      GOOGLE_DRIVE_CLIENT_ID: "abc.apps.googleusercontent.com", GOOGLE_DRIVE_CLIENT_SECRET: "drive-secret" });
    const ctx = createContext(config);
    await ctx.indexer.fullScan();
    createHabit(ctx, { template: "prayer", config: { lat: 21.4, lng: 39.8, method: "umm-al-qura" } });
    const prayer = ctx.db.$client.prepare("SELECT id FROM habits").get() as { id: string };
    markPrayer(ctx, prayer.id, "fajr", true);
    ctx.db.$client.prepare("INSERT INTO prayer_qada(habit_id, prayer, made_up) VALUES (?, ?, 1)").run(prayer.id, "fajr");
    createHabit(ctx, { template: "water" });
    const water = ctx.db.$client.prepare("SELECT id FROM habits WHERE template='water'").get() as { id: string };
    logHabit(ctx, water.id, 8, "set", "2026-12-10");
    syncHealth(ctx, "health-connect", [{ day: "2026-12-10", steps: 9000, sleepHours: 7 }]);
    ctx.settings.set({ name: "Sabbir", quietHours: "22:00-06:00" });
    const app = await buildHttp(ctx, { logger: false });

    const denied = await app.inject({ method: "GET", url: "/api/migration/export", headers: { "x-omnicore": "1" } });
    expect(denied.statusCode).toBe(401);

    const res = await app.inject({ method: "GET", url: "/api/migration/export",
      headers: { "x-omnicore": "1", authorization: `Bearer ${TOKEN}` } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.format).toBe("omnicore-migration");
    const p = body.habits.find((h: { template: string }) => h.template === "prayer");
    expect(p.config.lat).toBe(21.4);
    expect(Object.values(p.prayers).some((m: object) => (m as { fajr?: boolean }).fajr)).toBe(true);
    expect(p.qadaCleared.fajr).toBe(1);
    expect(body.habits.find((h: { template: string }) => h.template === "water").days["2026-12-10"]).toBe(8);
    expect(body.health.find((d: { day: string }) => d.day === "2026-12-10").steps).toBe(9000);
    expect(body.settings.name).toBe("Sabbir");
    expect(body.settings.quietHours).toBe("22:00-06:00");
    expect(body.prefs.name).toBe("Sabbir");
    expect(body.ai.model).toBe("qwen3:4b-instruct");
    expect(body.drive.clientId).toContain("googleusercontent.com");
    const raw = res.body;
    expect(raw).not.toContain("top-secret-key");
    expect(raw).not.toContain("drive-secret");
    expect(raw).not.toContain("user:pass");
    await app.close();
  });
});
