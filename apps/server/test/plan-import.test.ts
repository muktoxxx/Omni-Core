import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { buildHttp } from "../src/http.js";
import { parsePlanFile, previewPlan } from "../src/plan-import.js";

const TOKEN = "test-token-0123456789";
const H = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "omnicore-plan-"));
  const config = loadConfig({ VAULT_PATH: join(dir, "vault"), DATABASE_PATH: join(dir, "app.db"), API_TOKEN: TOKEN, AI_PROVIDER: "none", TIMEZONE: "Asia/Riyadh" });
  mkdirSync(join(dir, "vault"), { recursive: true });
  const ctx = createContext(config);
  await ctx.indexer.fullScan();
  const app = await buildHttp(ctx, { logger: false });
  return Object.assign(app, { testCtx: ctx });
}

const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const samplePlan = () => ({
  kind: "omnicore-plan",
  version: 1,
  name: "Sample plan",
  timezone: "Asia/Riyadh",
  project: { name: "Sample Project" },
  weeklyGoal: { label: "Lessons finished", target: 12, unit: "lessons/week" },
  habit: { name: "Study / Anki" },
  tasks: [
    {
      title: "Lesson one + lab", dueDate: future(7), dueTime: "22:00", priority: 2, tags: ["lesson"],
      bookedStart: { date: future(7), time: "19:00", timezone: "Asia/Riyadh", sessionMinutes: 50, trigger: "After dinner", firstStep: "Open the video" },
      note: "Learned: / Got stuck on:",
    },
    { title: "Lesson two + lab", dueDate: future(7), priority: 2, tags: ["lesson"] },
  ],
  notes: [{ title: "Sample plan — how this works", content: "# How\nTwo a day." }],
});

describe("plan import", () => {
  it("rejects bad files with a readable error", () => {
    expect(() => parsePlanFile({ kind: "nope" })).toThrow(/Not a valid plan file/);
    const badTitle = samplePlan();
    badTitle.tasks[0]!.title = "Lesson #ccna !p1";
    expect(() => parsePlanFile(badTitle)).toThrow(/title must not contain/);
    const dup = samplePlan();
    dup.tasks[1]!.title = dup.tasks[0]!.title;
    expect(() => parsePlanFile(dup)).toThrow(/two tasks titled/);
    const badMinutes = samplePlan();
    (badMinutes.tasks[0]!.bookedStart as { sessionMinutes: number }).sessionMinutes = 45;
    expect(() => parsePlanFile(badMinutes)).toThrow(/sessionMinutes/);
  });

  it("preview writes nothing; import applies; re-import skips duplicates", async () => {
    const app = await setup();
    const plan = samplePlan();

    let r = await app.inject({ method: "POST", url: "/api/plan/preview", headers: H, payload: plan });
    expect(r.statusCode).toBe(200);
    expect(r.json().preview.tasks).toMatchObject({ total: 2, new: 2, duplicates: 0, bookedStarts: 1 });
    expect(r.json().preview.projectExists).toBe(false);
    r = await app.inject({ method: "GET", url: "/api/projects", headers: H });
    expect(JSON.stringify(r.json())).not.toContain("Sample Project");

    r = await app.inject({ method: "POST", url: "/api/plan/import", headers: H, payload: plan });
    expect(r.statusCode).toBe(200);
    expect(r.json().result).toMatchObject({
      projectCreated: true, tasksCreated: 2, tasksSkippedDuplicates: 0,
      bookedStartsSet: 1, bookedStartsSkippedPast: 0, habitCreated: true, notesCreated: 1,
    });

    // Booked start stored as the right instant: 19:00 Asia/Riyadh = 16:00 UTC.
    const row = app.testCtx.db.$client.prepare("SELECT start_at AS s, session_minutes AS m FROM task_plans").get() as { s: string; m: number };
    expect(row.s).toBe(`${future(7)}T16:00:00.000Z`);
    expect(row.m).toBe(50);
    const goal = app.testCtx.db.$client.prepare("SELECT value FROM settings WHERE key = 'planWeeklyGoal:sample-project'").get() as { value: string };
    expect(JSON.parse(goal.value).target).toBe(12);

    // Preview now sees everything as existing; re-import creates nothing.
    const preview = previewPlan(app.testCtx, parsePlanFile(plan));
    expect(preview.tasks).toMatchObject({ new: 0, duplicates: 2 });
    expect(preview.habit?.exists).toBe(true);
    expect(preview.notes[0]?.exists).toBe(true);
    r = await app.inject({ method: "POST", url: "/api/plan/import", headers: H, payload: plan });
    expect(r.json().result).toMatchObject({ tasksCreated: 0, tasksSkippedDuplicates: 2, habitCreated: false, notesCreated: 0, notesSkippedExisting: 1 });

    const unauth = await app.inject({ method: "POST", url: "/api/plan/import", payload: plan });
    expect(unauth.statusCode).toBe(401);
    await app.close();
  });

  it("past booked starts are skipped, tasks still added", async () => {
    const app = await setup();
    const plan = samplePlan();
    plan.tasks[0]!.bookedStart = { date: "2020-01-01", time: "19:00", timezone: "Asia/Riyadh", sessionMinutes: 50, trigger: "x", firstStep: "y" };
    const r = await app.inject({ method: "POST", url: "/api/plan/import", headers: H, payload: plan });
    expect(r.json().result).toMatchObject({ tasksCreated: 2, bookedStartsSet: 0, bookedStartsSkippedPast: 1 });
    await app.close();
  });

  it("the bundled CCNA example validates and matches the promised schedule", () => {
    const path = fileURLToPath(new URL("../../../docs/examples/ccna-plan.json", import.meta.url));
    const plan = parsePlanFile(JSON.parse(readFileSync(path, "utf8")));
    const lessons = plan.tasks.filter((t) => t.tags?.includes("lesson"));
    expect(lessons).toHaveLength(63);
    expect(lessons[0]).toMatchObject({ dueDate: "2026-12-16" });
    expect(lessons[0]!.bookedStart).toMatchObject({ time: "19:00", timezone: "Asia/Riyadh", sessionMinutes: 50 });
    expect(lessons[62]).toMatchObject({ dueDate: "2027-01-21" });
    // Two lessons per study day, never on a Friday, every lesson has a lab in its note.
    const perDay = new Map<string, number>();
    for (const t of lessons) {
      perDay.set(t.dueDate!, (perDay.get(t.dueDate!) ?? 0) + 1);
      expect(new Date(`${t.dueDate}T12:00:00Z`).getUTCDay()).not.toBe(5);
      expect(t.note).toContain("Lab:");
      expect(t.bookedStart?.sessionMinutes).toBe(50);
    }
    expect(perDay.size).toBe(32);
    expect(Math.max(...perDay.values())).toBe(2);
    expect(plan.tasks.filter((t) => t.tags?.includes("linkedin"))).toHaveLength(12);
    expect(plan.tasks.filter((t) => t.tags?.includes("review"))).toHaveLength(6);
    expect(plan.weeklyGoal?.target).toBe(12);
    expect(plan.habit?.name).toContain("Anki");
  });
});
