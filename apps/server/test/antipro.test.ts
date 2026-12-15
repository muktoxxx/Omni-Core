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
  return buildHttp(ctx, { logger: false });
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
});
