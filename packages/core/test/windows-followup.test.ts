import { describe, expect, it } from "vitest";
import {
  areaVisible,
  currentArea,
  followUpDue,
  makeFollowUp,
  nextWindowOpen,
  snoozeFollowUp,
  todayBoard,
  touchFollowUp,
  DEFAULT_NAG_CONFIG,
  type WorkWindow,
} from "../src/index.js";
import { setup } from "./helpers.js";

const TZ = "Asia/Riyadh"; // UTC+3, no DST
const win: WorkWindow = {
  enabled: true,
  start: "08:00",
  end: "17:00",
  days: ["sat", "sun", "mon", "tue", "wed", "thu"],
  todayOff: false,
};
// 2026-12-31 is a Thursday; 2027-01-01 Friday, 2027-01-02 Saturday.
const at = (iso: string) => new Date(iso);

describe("work window", () => {
  it("is work inside the window on a work day, personal outside and on Friday", () => {
    expect(currentArea(win, at("2026-12-31T06:00:00Z"), TZ)).toBe("work"); // Thu 09:00 local
    expect(currentArea(win, at("2026-12-31T04:59:00Z"), TZ)).toBe("personal"); // 07:59
    expect(currentArea(win, at("2026-12-31T14:00:00Z"), TZ)).toBe("personal"); // 17:00 sharp = over
    expect(currentArea(win, at("2027-01-01T06:00:00Z"), TZ)).toBe("personal"); // Fri 09:00
    expect(currentArea(win, at("2027-01-02T06:00:00Z"), TZ)).toBe("work"); // Sat 09:00
  });

  it("todayOff makes the whole day personal; disabled means no holding", () => {
    expect(currentArea({ ...win, todayOff: true }, at("2026-12-31T06:00:00Z"), TZ)).toBe("personal");
    expect(currentArea({ ...win, enabled: false }, at("2026-12-31T06:00:00Z"), TZ)).toBeNull();
    expect(areaVisible({ ...win, enabled: false }, "work", at("2027-01-01T06:00:00Z"), TZ)).toBe(true);
    // Overnight window + day off: the early-morning spill is personal too.
    const night = { ...win, start: "22:00", end: "06:00", todayOff: true, todayOffDate: "2027-01-01" };
    expect(currentArea(night, at("2027-01-01T00:00:00Z"), TZ)).toBe("personal"); // Fri 03:00 local
    expect(currentArea({ ...night, todayOff: false }, at("2026-12-31T20:00:00Z"), TZ)).toBe("work"); // Thu 23:00
  });

  it("areaVisible holds the other area unless priority 1 or pinned", () => {
    const fri = at("2027-01-01T06:00:00Z");
    expect(areaVisible(win, "work", fri, TZ)).toBe(false);
    expect(areaVisible(win, "personal", fri, TZ)).toBe(true);
    expect(areaVisible(win, "work", fri, TZ, { priority: 1 })).toBe(true);
    expect(areaVisible(win, "work", fri, TZ, { pinned: true })).toBe(true);
    expect(areaVisible(win, null, fri, TZ)).toBe(true); // no project = personal
  });

  it("nextWindowOpen finds the next opening for each area", () => {
    // Friday 09:00 local: work next opens Saturday 08:00 local = 05:00Z.
    expect(nextWindowOpen(win, "work", at("2027-01-01T06:00:00Z"), TZ)?.toISOString()).toBe("2027-01-02T05:00:00.000Z");
    // Thursday 09:00 local (work): personal opens 17:00 local = 14:00Z.
    expect(nextWindowOpen(win, "personal", at("2026-12-31T06:00:00Z"), TZ)?.toISOString()).toBe("2026-12-31T14:00:00.000Z");
    // Already in the area: opens now.
    expect(nextWindowOpen(win, "work", at("2026-12-31T06:00:00Z"), TZ)?.toISOString()).toBe("2026-12-31T06:00:00.000Z");
    // todayOff only suppresses its own date, not tomorrow's window.
    const off = { ...win, todayOff: true, todayOffDate: "2026-12-31" };
    expect(nextWindowOpen(off, "work", at("2026-12-31T06:00:00Z"), TZ)?.toISOString()).toBe("2027-01-02T05:00:00.000Z");
    expect(nextWindowOpen({ ...win, enabled: false }, "work", at("2026-12-31T06:00:00Z"), TZ)).toBeNull();
  });
});

describe("follow-up", () => {
  const now = at("2026-12-31T06:00:00Z");

  it("interval mode: nextAt is last update + interval; an update resets/skips it", () => {
    const f = makeFollowUp({ intervalDays: 7 }, now, TZ);
    expect(f).toMatchObject({ intervalDays: 7, date: null, lastUpdateAt: now.toISOString() });
    expect(f.nextAt).toBe("2027-01-07T06:00:00.000Z");
    expect(followUpDue(f, null, at("2027-01-07T05:59:00Z"))).toBe(false);
    expect(followUpDue(f, null, at("2027-01-07T06:00:00Z"))).toBe(true);
    // A remark on day 6 pushes the due date out a full interval.
    expect(followUpDue(f, "2027-01-06T06:00:00.000Z", at("2027-01-07T06:00:00Z"))).toBe(false);
    expect(followUpDue(f, "2027-01-06T06:00:00.000Z", at("2027-01-13T06:00:00Z"))).toBe(true);
    const touched = touchFollowUp(f, "2027-01-06T06:00:00.000Z");
    expect(touched.lastUpdateAt).toBe("2027-01-06T06:00:00.000Z");
    expect(touched.nextAt).toBe("2027-01-13T06:00:00.000Z");
  });

  it("date mode fires on the date regardless of updates", () => {
    const f = makeFollowUp({ date: "2027-01-05" }, now, TZ);
    expect(f).toMatchObject({ intervalDays: null, date: "2027-01-05" });
    expect(followUpDue(f, null, at("2027-01-05T05:59:00Z"))).toBe(false); // before 09:00 local
    expect(followUpDue(f, "2027-01-04T06:00:00.000Z", at("2027-01-05T06:00:00Z"))).toBe(true);
    const touched = touchFollowUp(f, "2027-01-04T06:00:00.000Z");
    expect(touched.nextAt).toBe(f.nextAt); // update does not move a date follow-up
    expect(touched.lastUpdateAt).toBe("2027-01-04T06:00:00.000Z");
  });

  it("snooze overrides until it ends, then it is due", () => {
    const f = makeFollowUp({ intervalDays: 7 }, now, TZ);
    const s = snoozeFollowUp(f, 3, at("2027-01-07T06:00:00Z"));
    expect(s.snoozedUntil).toBe("2027-01-10T06:00:00.000Z");
    expect(followUpDue(s, null, at("2027-01-09T06:00:00Z"))).toBe(false);
    expect(followUpDue(s, null, at("2027-01-10T06:00:00Z"))).toBe(true);
  });

  it("rejects empty/both/invalid input", () => {
    expect(() => makeFollowUp({}, now, TZ)).toThrow();
    expect(() => makeFollowUp({ intervalDays: 7, date: "2027-01-05" }, now, TZ)).toThrow();
    expect(() => makeFollowUp({ intervalDays: 0 }, now, TZ)).toThrow();
    expect(() => makeFollowUp({ date: "2027-02-30" }, now, TZ)).toThrow();
  });

  it("todayBoard puts an open follow-up-due task in attention even with no due date", async () => {
    const s = setup();
    const t = await s.service.create({ text: "Chase the vendor" });
    const f = makeFollowUp({ intervalDays: 7, lastUpdateAt: "2026-12-20T06:00:00.000Z" }, now, TZ);
    s.service.setTaskFollowUp(t.id, f);
    const board = todayBoard(s.db, { ...DEFAULT_NAG_CONFIG, timeZone: TZ }, now);
    expect(board.attention.map((c) => c.id)).toContain(t.id);
    expect(board.attention.find((c) => c.id === t.id)?.followUp).toMatchObject({ intervalDays: 7 });
    // A remark resets it out of attention.
    s.service.addRemark(t.id, "Vendor replied", "web");
    const after = todayBoard(s.db, { ...DEFAULT_NAG_CONFIG, timeZone: TZ }, new Date());
    expect(after.attention.map((c) => c.id)).not.toContain(t.id);
    expect(s.service.get(t.id).followUp?.lastUpdateAt).toBeTruthy();
  });
});

describe("nag runner with window + follow-up", () => {
  it("holds the other area, lets p1 through, nags follow-up-due, texts project follow-ups", async () => {
    const { runNagTick } = await import("../src/index.js");
    const s = setup();
    // Work project task due Thu, evaluated Fri 09:00 local (personal time).
    await s.service.createProject("Site work");
    const work = await s.service.create({ text: "Fix panel 📅 2026-12-31 09:00", projectSlug: "site-work" });
    const urgent = await s.service.create({ text: "Urgent panel !p1 📅 2026-12-31 09:00", projectSlug: "site-work" });
    const chase = await s.service.create({ text: "Chase vendor" });
    s.service.setTaskFollowUp(chase.id, { intervalDays: 7, lastUpdateAt: "2026-12-20T06:00:00.000Z" });
    s.service.setProjectFollowUp("site-work", { intervalDays: 7, lastUpdateAt: "2026-12-20T06:00:00.000Z" });
    const sent: string[] = [];
    const texts: string[] = [];
    const notifier = {
      channel: "test",
      sendReminder: async (p: { task: { id: string } }) => { sent.push(p.task.id); return [{ chatId: "1", messageId: sent.length }]; },
      sendText: async (html: string) => { texts.push(html); },
    };
    const fri = at("2027-01-01T06:00:00Z");
    const r = await runNagTick(s.db, notifier as never, { ...DEFAULT_NAG_CONFIG, timeZone: TZ, workWindow: win }, fri);
    expect(sent).toContain(urgent.id); // p1 breaks through
    expect(sent).not.toContain(work.id); // work held in personal time
    expect(sent).toContain(chase.id); // follow-up due, no due date, personal (no project)
    expect(r.held).toBeGreaterThanOrEqual(2); // work task + work project follow-up
    expect(texts).toHaveLength(0); // project follow-up held too
    // Saturday 09:00 local: work window open, held items fire.
    const r2 = await runNagTick(s.db, notifier as never, { ...DEFAULT_NAG_CONFIG, timeZone: TZ, workWindow: win }, at("2027-01-02T06:00:00Z"));
    expect(sent).toContain(work.id);
    expect(texts.join(" ")).toContain("Site work");
    expect(r2.projectSent).toBe(1);
    // Same tick again: project follow-up cadence (remark interval) suppresses a repeat.
    const r3 = await runNagTick(s.db, notifier as never, { ...DEFAULT_NAG_CONFIG, timeZone: TZ, workWindow: win }, at("2027-01-02T06:30:00Z"));
    expect(r3.projectSent).toBe(0);
  });
});
