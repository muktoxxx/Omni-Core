import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { todayInTz } from "@omnicore/core";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { buildHttp } from "../src/http.js";
import { validate } from "../src/settings.js";
import { createHabit, listHabits } from "../src/habits.js";
import { notificationCenter, notificationSchedule } from "../src/notify.js";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "omnicore-window-"));
  const vault = join(dir, "vault");
  mkdirSync(vault, { recursive: true });
  const config = loadConfig({
    VAULT_PATH: vault, DATABASE_PATH: join(dir, "data", "app.db"), TIMEZONE: "Asia/Riyadh",
    AI_PROVIDER: "none",
  });
  return createContext(config);
}

describe("work window settings + prefs", () => {
  it("defaults, validation (workDays up to 7, workTodayOff date), prefs shape", () => {
    const ctx = setup();
    expect(ctx.settings.prefs().workWindow).toEqual({
      enabled: true, start: "08:00", end: "17:00",
      days: ["sat", "sun", "mon", "tue", "wed", "thu"], todayOff: false,
    });
    expect(validate("workDays", "fri,sat,sun,mon,tue,wed,thu")).toBe("sat,sun,mon,tue,wed,thu,fri");
    expect(() => validate("workDays", "noday")).toThrow(/day names/);
    expect(validate("workTodayOff", "")).toBe("");
    expect(() => validate("workTodayOff", "2027-02-30")).toThrow(/date like/);
    const today = todayInTz("Asia/Riyadh");
    ctx.settings.set({ workTodayOff: today });
    expect(ctx.settings.prefs().workWindow.todayOff).toBe(true);
    ctx.settings.set({ workWindowEnabled: "off" });
    expect(ctx.settings.prefs().workWindow.enabled).toBe(false);
    // Internal switch state is not a user setting.
    expect(() => ctx.settings.set({ lastWindowArea: "work" })).toThrow(/not a setting/);
  });
});

describe("follow-up API", () => {
  it("task + project PUT/DELETE/snooze, remark and project update reset interval", async () => {
    const ctx = setup();
    const http = await buildHttp(ctx);
    const task = await ctx.tasks.create({ text: "Chase vendor" });
    await ctx.tasks.createProject("Site work");

    let r = await http.inject({ method: "PUT", url: `/api/tasks/${task.id}/follow-up`, payload: { intervalDays: 7 } });
    expect(r.statusCode).toBe(200);
    expect(r.json().followUp).toMatchObject({ intervalDays: 7, date: null });
    expect(r.json().followUp.nextAt).toBeTruthy();

    r = await http.inject({ method: "PUT", url: `/api/tasks/${task.id}/follow-up`, payload: { intervalDays: 7, date: "2027-01-05" } });
    expect(r.statusCode).toBe(400);

    r = await http.inject({ method: "POST", url: `/api/tasks/${task.id}/follow-up/snooze`, payload: { days: 3 } });
    expect(r.statusCode).toBe(200);
    expect(r.json().followUp.snoozedUntil).toBeTruthy();

    // Remark resets lastUpdateAt/nextAt.
    const before = r.json().followUp;
    const remarked = ctx.tasks.addRemark(task.id, "Vendor replied", "web");
    expect(remarked.followUp!.lastUpdateAt! >= before.lastUpdateAt).toBe(true);
    expect(Date.parse(remarked.followUp!.nextAt!)).toBeGreaterThan(Date.parse(before.nextAt));

    r = await http.inject({ method: "DELETE", url: `/api/tasks/${task.id}/follow-up` });
    expect(r.json().followUp).toBeNull();
    r = await http.inject({ method: "POST", url: `/api/tasks/${task.id}/follow-up/snooze`, payload: { days: 3 } });
    expect(r.statusCode).toBe(400); // nothing to snooze

    r = await http.inject({ method: "PUT", url: "/api/projects/site-work/follow-up", payload: { date: "2027-01-05" } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ slug: "site-work", followUp: { date: "2027-01-05", intervalDays: null } });
    const detail = (await http.inject({ method: "GET", url: "/api/projects/site-work" })).json();
    expect(detail.followUp).toMatchObject({ date: "2027-01-05" });

    // Project update touches lastUpdateAt but keeps the date.
    await ctx.tasks.addProjectUpdate("site-work", { text: "Cables pulled" });
    const after = (await http.inject({ method: "GET", url: "/api/projects/site-work" })).json();
    expect(after.followUp.date).toBe("2027-01-05");
    expect(after.followUp.lastUpdateAt).toBeTruthy();

    r = await http.inject({ method: "POST", url: "/api/projects/site-work/follow-up/snooze", payload: { days: 2 } });
    expect(r.json().followUp.snoozedUntil).toBeTruthy();
    r = await http.inject({ method: "DELETE", url: "/api/projects/site-work/follow-up" });
    expect(r.json().followUp).toBeNull();
    await http.close();
  });
});

describe("habit area", () => {
  it("defaults personal, config area sticks, prayer bypasses the area filter", () => {
    const ctx = setup();
    createHabit(ctx, { name: "Gym" });
    createHabit(ctx, { name: "Site checks", config: { area: "work" } });
    createHabit(ctx, { template: "prayer" });
    const all = listHabits(ctx);
    expect(all.find((h) => h.name === "Gym")?.area).toBe("personal");
    expect(all.find((h) => h.name === "Site checks")?.area).toBe("work");
    const work = listHabits(ctx, new Date(), "work");
    expect(work.map((h) => h.name)).toContain("Site checks");
    expect(work.map((h) => h.name)).not.toContain("Gym");
    expect(work.some((h) => h.template === "prayer")).toBe(true);
  });
});

describe("notification center + schedule with the window", () => {
  it("center holds the other area; schedule shifts held alerts and adds follow-ups", async () => {
    const ctx = setup();
    // Force personal time all day: today off.
    ctx.settings.set({ workTodayOff: todayInTz("Asia/Riyadh") });
    await ctx.tasks.createProject("Site work");
    const today = todayInTz("Asia/Riyadh");
    const workTask = await ctx.tasks.create({ text: `Panel check 📅 ${today}`, projectSlug: "site-work" });
    const personalTask = await ctx.tasks.create({ text: `Study 📅 ${today}` });
    const urgentWork = await ctx.tasks.create({ text: `Urgent panel !p1 📅 ${today}`, projectSlug: "site-work" });
    ctx.tasks.setTaskFollowUp(personalTask.id, { intervalDays: 7, lastUpdateAt: "2020-01-01T00:00:00.000Z" });
    ctx.tasks.setProjectFollowUp("site-work", { intervalDays: 7, lastUpdateAt: "2020-01-01T00:00:00.000Z" });

    const center = notificationCenter(ctx);
    const centerIds = [...center.overdue, ...center.dueToday, ...center.upcoming].map((t) => t.id);
    expect(centerIds).toContain(personalTask.id);
    expect(centerIds).toContain(urgentWork.id); // p1 breaks through
    expect(centerIds).not.toContain(workTask.id); // held
    expect(center.followUps.map((f) => f.id)).toContain(personalTask.id);
    expect(center.followUps.map((f) => f.id)).not.toContain("site-work"); // project follow-up held

    const { schedule } = notificationSchedule(ctx);
    const fu = schedule.filter((e) => e.kind === "followup");
    expect(fu.some((e) => e.taskId === personalTask.id)).toBe(true);
    // Project follow-up is scheduled but shifted to the next work window
    // (tomorrow 08:00 local unless tomorrow is Friday, then Saturday).
    const projFu = fu.find((e) => e.projectSlug === "site-work");
    expect(projFu).toBeTruthy();
    expect(Date.parse(projFu!.at)).toBeGreaterThan(Date.now());
    // Work task's due alert (today 09:00 default) is shifted, not dropped,
    // unless it already passed before the shift target.
    const workAlerts = schedule.filter((e) => e.taskId === workTask.id);
    for (const a of workAlerts) expect(Date.parse(a.at)).toBeGreaterThan(Date.now());
  });
});
