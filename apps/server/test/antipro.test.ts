import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { buildHttp } from "../src/http.js";
import { firstStepFor, validateLater } from "../src/antipro.js";

const TOKEN = "test-token-0123456789";
async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "omnicore-antipro-"));
  const config = loadConfig({ VAULT_PATH: join(dir, "vault"), DATABASE_PATH: join(dir, "app.db"), API_TOKEN: TOKEN, AI_PROVIDER: "none" });
  mkdirSync(join(dir, "vault"), { recursive: true });
  const ctx = createContext(config);
  await ctx.indexer.fullScan();
  const app = await buildHttp(ctx, { logger: false });
  return Object.assign(app, { testCtx: ctx });
}
const H = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
async function makeTask(app: Awaited<ReturnType<typeof setup>>, text = "Fix the server backup") {
  const r = await app.inject({ method: "POST", url: "/api/tasks", headers: H, payload: { text } });
  expect(r.statusCode).toBe(201);
  return r.json().id as string;
}

describe("anti-procrastination pack", () => {
  it("first steps are deterministic and tiny, no AI needed", () => {
    expect(firstStepFor("Email the landlord")).toContain("first line");
    expect(firstStepFor("Fix the bug")).toContain("Reproduce");
    expect(firstStepFor("Something vague")).toContain("smallest visible piece");
  });

  it("no naked later: reason and exact choice are required", () => {
    expect(() => validateLater({ choice: "reschedule", reason: "" })).toThrow(/reason/);
    expect(() => validateLater({ choice: "reschedule", reason: "busy" })).toThrow(/exact/);
    expect(() => validateLater({ choice: "park", reason: "busy" })).toThrow(/review date/);
    expect(() => validateLater({ choice: "reschedule", reason: "busy", newStartAt: "2020-01-01T00:00:00Z" })).toThrow(/past/);
    expect(() => validateLater({ choice: "shrink", reason: "too big" })).not.toThrow();
  });

  it("plan, later debt, threshold decision, start-now, check-in earns scroll", async () => {
    const app = await setup();
    const id = await makeTask(app);
    const future = new Date(Date.now() + 3_600_000).toISOString();

    let r = await app.inject({ method: "POST", url: `/api/tasks/${id}/plan`, headers: H,
      payload: { startAt: future, sessionMinutes: 25, triggerText: "After coffee" } });
    expect(r.statusCode).toBe(200);
    expect(r.json().plan.triggerText).toBe("After coffee");

    // Vague later is rejected at the API too.
    r = await app.inject({ method: "POST", url: `/api/tasks/${id}/later`, headers: H,
      payload: { choice: "reschedule", reason: "busy" } });
    expect(r.statusCode).toBe(400);

    for (let i = 0; i < 3; i++) {
      r = await app.inject({ method: "POST", url: `/api/tasks/${id}/later`, headers: H,
        payload: { choice: "reschedule", reason: "busy", newStartAt: new Date(Date.now() + (i + 2) * 3_600_000).toISOString() } });
      expect(r.statusCode).toBe(200);
    }
    expect(r.json().plan.snoozeCount).toBe(3);
    expect(r.json().decisionDue).toBe(true);
    expect(r.json().message).toContain("deferrals");

    r = await app.inject({ method: "POST", url: `/api/tasks/${id}/start-now`, headers: H, payload: { minutes: 25 } });
    expect(r.statusCode).toBe(200);
    expect(r.json().firstStep).toContain("Reproduce");
    const sessionId = r.json().session.id;
    // Simulate the session actually running its 25 minutes (earn is pro-rata).
    app.testCtx.db.$client.prepare("UPDATE focus_sessions SET started_at=? WHERE id=?")
      .run(new Date(Date.now() - 25 * 60_000).toISOString(), sessionId);

    r = await app.inject({ method: "POST", url: `/api/focus/session/${sessionId}/checkin`, headers: H,
      payload: { outcome: "partial", stopNote: "Stopped at logs; next: check disk" } });
    expect(r.statusCode).toBe(200);
    expect(r.json().earnedMinutes).toBe(5); // 25 * 0.2
    expect(r.json().scrollBalance).toBe(5);

    // Double check-in is an error, not double-earn.
    r = await app.inject({ method: "POST", url: `/api/focus/session/${sessionId}/checkin`, headers: H,
      payload: { outcome: "done" } });
    expect(r.statusCode).toBe(400);

    r = await app.inject({ method: "GET", url: "/api/tomorrow", headers: H });
    expect(r.json().snoozeDebt[0].snoozeCount).toBe(3);
    expect(r.json().scrollBalance).toBe(5);
    await app.close();
  });

  it("shrink starts a 5-minute session; park needs and stores a review date", async () => {
    const app = await setup();
    const id = await makeTask(app, "Write the report");
    let r = await app.inject({ method: "POST", url: `/api/tasks/${id}/later`, headers: H,
      payload: { choice: "shrink", reason: "Feels too big" } });
    expect(r.statusCode).toBe(200);
    expect(r.json().session.minutes).toBe(5);
    expect(r.json().firstStep).toContain("bad sentence");

    const id2 = await makeTask(app, "Paint the fence");
    r = await app.inject({ method: "POST", url: `/api/tasks/${id2}/later`, headers: H,
      payload: { choice: "park", reason: "Waiting on weather", reviewDate: "2026-12-20" } });
    expect(r.statusCode).toBe(200);
    expect(r.json().plan.parkedUntil).toBe("2026-12-20");
    await app.close();
  });

  it("shield attempts aggregate and spending never goes negative", async () => {
    const app = await setup();
    const id = await makeTask(app);
    let r = await app.inject({ method: "POST", url: `/api/tasks/${id}/start-now`, headers: H, payload: { minutes: 50 } });
    const sessionId = r.json().session.id;
    app.testCtx.db.$client.prepare("UPDATE focus_sessions SET started_at=? WHERE id=?")
      .run(new Date(Date.now() - 50 * 60_000).toISOString(), sessionId);
    await app.inject({ method: "POST", url: `/api/focus/session/${sessionId}/checkin`, headers: H, payload: { outcome: "done" } });

    r = await app.inject({ method: "POST", url: "/api/shield/attempts", headers: H, payload: { attempts: [
      { packageName: "com.example.social", appLabel: "Social", action: "back-to-task", taskTitle: "Fix" },
      { packageName: "com.example.social", appLabel: "Social", action: "opened-anyway", earnedSpent: 5 },
      { packageName: "com.example.video", appLabel: "Video", action: "hard-blocked" },
      { packageName: "com.example.bad", action: "nonsense" },
    ] } });
    expect(r.statusCode).toBe(200);
    expect(r.json().attemptsToday).toBe(3);
    expect(r.json().scrollBalance).toBe(5); // earned 10, spent 5
    expect(r.json().byApp[0].attempts).toBe(2);

    r = await app.inject({ method: "POST", url: "/api/shield/spend", headers: H, payload: { minutes: 600 } });
    expect(r.json().spent).toBe(5);
    expect(r.json().scrollBalance).toBe(0);
    await app.close();
  });

  it("re-booking the same start re-arms the prompt; invalid later adds no debt; instant check-in earns 0", async () => {
    const app = await setup();
    const id = await makeTask(app, "Book the dentist");
    const startAt = new Date(Date.now() + 3_600_000).toISOString();
    let r = await app.inject({ method: "POST", url: `/api/tasks/${id}/plan`, headers: H, payload: { startAt, sessionMinutes: 25 } });
    expect(r.statusCode).toBe(200);
    // Clear, then re-book the identical time: prompt must be pending again.
    r = await app.inject({ method: "POST", url: `/api/tasks/${id}/plan`, headers: H, payload: { startAt: null } });
    expect(r.statusCode).toBe(200);
    r = await app.inject({ method: "POST", url: `/api/tasks/${id}/plan`, headers: H, payload: { startAt, sessionMinutes: 25 } });
    expect(r.statusCode).toBe(200);
    const pending = app.testCtx.db.$client.prepare(
      "SELECT count(*) AS n FROM start_prompts WHERE task_id=? AND state='pending'").get(id) as { n: number };
    expect(pending.n).toBe(1);
    // Past start is rejected.
    r = await app.inject({ method: "POST", url: `/api/tasks/${id}/plan`, headers: H,
      payload: { startAt: new Date(Date.now() - 3_600_000).toISOString() } });
    expect(r.statusCode).toBe(400);
    // Invalid session length in later: rejected and no snooze debt recorded.
    r = await app.inject({ method: "POST", url: `/api/tasks/${id}/later`, headers: H,
      payload: { choice: "reschedule", reason: "busy", newStartAt: new Date(Date.now() + 7_200_000).toISOString(), sessionMinutes: 7 } });
    expect(r.statusCode).toBe(400);
    r = await app.inject({ method: "GET", url: `/api/tasks/${id}/plan`, headers: H });
    expect(r.json().plan.snoozeCount).toBe(0);
    // Park, then edit session length only: review date must survive.
    r = await app.inject({ method: "POST", url: `/api/tasks/${id}/later`, headers: H,
      payload: { choice: "park", reason: "waiting", reviewDate: "2027-01-10" } });
    expect(r.statusCode).toBe(200);
    r = await app.inject({ method: "POST", url: `/api/tasks/${id}/plan`, headers: H, payload: { sessionMinutes: 10 } });
    expect(r.json().plan.parkedUntil).toBe("2027-01-10");
    // Instant check-in earns nothing.
    const id2 = await makeTask(app, "Water the plants");
    r = await app.inject({ method: "POST", url: `/api/tasks/${id2}/start-now`, headers: H, payload: { minutes: 25 } });
    const sid = r.json().session.id;
    r = await app.inject({ method: "POST", url: `/api/focus/session/${sid}/checkin`, headers: H, payload: { outcome: "done" } });
    expect(r.json().earnedMinutes).toBe(0);
    await app.close();
  });
});
