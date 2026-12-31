import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { buildHttp } from "../src/http.js";
import { inQuietHours } from "../src/notify.js";

const TOKEN = "capture-test-token-123456";

async function setup(extra: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "omnicore-capture-"));
  const vault = join(dir, "vault");
  const webDist = join(dir, "web");
  mkdirSync(vault, { recursive: true });
  mkdirSync(webDist, { recursive: true });
  writeFileSync(join(webDist, "index.html"), "<!doctype html><title>OmniCore</title>");
  const config = loadConfig({
    VAULT_PATH: vault, DATABASE_PATH: join(dir, "app.db"), TIMEZONE: "Asia/Riyadh",
    API_TOKEN: TOKEN, AI_PROVIDER: "none", WEB_DIST: webDist, NAG_QUIET_HOURS: "23:00-07:00",
    UPDATE_CHECK_REPO: "", ...extra,
  });
  const ctx = createContext(config);
  // Not about the work window; keep notification assertions time-of-day independent.
  ctx.settings.set({ workWindowEnabled: "off" });
  ctx.nag.workWindow = ctx.settings.workWindow();
  await ctx.indexer.fullScan();
  const app = await buildHttp(ctx, { logger: false });
  const call = async (method: string, url: string, payload?: unknown) => {
    const r = await app.inject({ method: method as never, url, headers: { authorization: `Bearer ${TOKEN}` }, payload: payload as never });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
  return { app, ctx, vault, call };
}

describe("capture: understand → preview → apply (AI off, no keys)", () => {
  it("parses a voice transcript into actions and applies only after preview", async () => {
    const { app, call } = await setup();
    const u = await call("POST", "/api/capture/understand", {
      transcript: "Tomorrow 9am call the ISP. Remind me to pay the bill. Create a project called Garden. Note: gate code is 1234.",
      source: "voice",
    });
    expect(u.status).toBe(200);
    expect(u.body.understoodBy).toBe("rules");
    expect(u.body.actions.map((a: { kind: string }) => a.kind)).toEqual(["task", "reminder", "project", "note"]);
    // Nothing exists yet — preview only.
    expect((await call("GET", "/api/tasks")).body).toHaveLength(0);

    const applied = await call("POST", "/api/capture/apply", { captureId: u.body.id, actions: u.body.actions });
    expect(applied.status).toBe(200);
    expect(applied.body.applied).toHaveLength(4);
    expect(applied.body.notePath).toContain("inbox/");
    const tasks = (await call("GET", "/api/tasks")).body;
    expect(tasks).toHaveLength(2);
    expect(tasks.some((t: { title: string }) => t.title.toLowerCase().includes("call the isp"))).toBe(true);
    // Applying twice is refused.
    expect((await call("POST", "/api/capture/apply", { captureId: u.body.id, actions: u.body.actions })).status).toBe(409);
    await app.close();
  });

  it("saves audio but explains clearly when no transcriber is configured", async () => {
    const { app, vault, call } = await setup();
    const r = await call("POST", "/api/capture/understand", {
      audioBase64: Buffer.from("fake-audio").toString("base64"), audioMime: "audio/webm",
    });
    expect(r.status).toBe(503);
    expect(r.body.error).toBe("no_transcriber");
    expect(r.body.message).toContain("STT_BASE_URL");
    expect(existsSync(join(vault, "attachments/voice"))).toBe(true);
    await app.close();
  });

  it("accepts audio + client transcript with no keys at all", async () => {
    const { app, call } = await setup();
    const r = await call("POST", "/api/capture/understand", {
      audioBase64: Buffer.from("fake-audio").toString("base64"), audioMime: "audio/webm",
      transcript: "Buy milk tomorrow",
    });
    expect(r.status).toBe(200);
    expect(r.body.transcribedBy).toBe("client");
    expect(r.body.audioPath).toContain("attachments/voice/");
    await app.close();
  });
});

describe("notifications + daily use", () => {
  it("center, schedule, test, agenda, focus, triage, habits, export", async () => {
    const { app, call } = await setup();
    await call("POST", "/api/tasks", { text: "Overdue thing 📅 2020-01-01" });
    // Tomorrow in the app timezone (Asia/Riyadh), not UTC: between local
    // midnight and 03:00 the UTC date is still yesterday, so UTC+1 is
    // actually today and the "future" task lands in triage/review.
    const todayRiyadh = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const tomorrowDate = new Date(`${todayRiyadh}T12:00:00Z`);
    tomorrowDate.setUTCDate(tomorrowDate.getUTCDate() + 1);
    const tomorrow = tomorrowDate.toISOString().slice(0, 10);
    await call("POST", "/api/tasks", { text: `Future thing 📅 ${tomorrow} 10:00` });

    const center = await call("GET", "/api/notifications");
    expect(center.body.overdue).toHaveLength(1);
    expect(center.body.prefs.webPushConfigured).toBe(true); // VAPID auto-generated (v0.8.14)

    const schedule = await call("GET", "/api/notifications/schedule");
    expect(schedule.body.schedule.length).toBeGreaterThanOrEqual(1);
    expect(schedule.body.schedule[0].at).toBeTruthy();

    const test = await call("POST", "/api/notifications/test");
    expect(test.body.ok).toBe(true);
    expect(test.body.setup).toContain("Enable browser notifications");

    expect((await call("GET", "/api/agenda?days=7")).body.days).toHaveLength(7);
    expect((await call("GET", "/api/focus")).body.top.length).toBeGreaterThan(0);
    expect((await call("GET", "/api/triage")).body.total).toBe(1);
    expect((await call("GET", "/api/review")).body.stillOpen.length).toBe(1);

    const habit = await call("POST", "/api/habits", { name: "Read Quran" });
    const id = habit.body.habits[0].id;
    const ticked = await call("POST", `/api/habits/${id}/tick`);
    expect(ticked.body.habits[0]).toMatchObject({ doneToday: true, streak: 1 });

    const exp = await app.inject({ url: "/api/export.json", headers: { authorization: `Bearer ${TOKEN}` } });
    expect(exp.statusCode).toBe(200);
    expect(JSON.parse(exp.body).tasks).toHaveLength(2);
    await app.close();
  });

  it("quiet hours wrap midnight", () => {
    // 2026-12-12T21:30Z = 00:30 Riyadh → inside 23:00-07:00. 09:00Z = 12:00 → outside.
    expect(inQuietHours("23:00-07:00", "Asia/Riyadh", new Date("2026-12-12T21:30:00Z"))).toBe(true);
    expect(inQuietHours("23:00-07:00", "Asia/Riyadh", new Date("2026-12-12T09:00:00Z"))).toBe(false);
    expect(inQuietHours("", "Asia/Riyadh")).toBe(false);
  });
});

describe("voice capture errors are specific (v0.8.15)", () => {
  it("audio with no transcript and no transcriber says exactly that, not silence", async () => {
    const { app, call } = await setup();
    const audioBase64 = Buffer.from("fake-webm-audio").toString("base64");
    const r = await call("POST", "/api/capture/understand", { audioBase64, audioMime: "audio/webm", source: "voice" });
    expect(r.status).toBe(503);
    expect(r.body.error).toBe("no_transcriber");
    expect(r.body.message).toContain("no transcriber is configured");
    const empty = await call("POST", "/api/capture/understand", { source: "voice" });
    expect(empty.status).toBe(400);
    expect(empty.body.message).toContain("Nothing to understand");
    await app.close();
  });
});
