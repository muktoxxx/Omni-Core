import { beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error web module, plain TS with no DOM deps
import { handleNotificationAction, resetHandledNotificationActions, routeNotificationAction } from "../../web/src/app/notificationActions.ts";

const deps = (over: Record<string, unknown> = {}) => ({
  taskAction: vi.fn(async () => ({})),
  markPrayer: vi.fn(async () => ({})),
  navigate: vi.fn(),
  ...over,
});

describe("shade notification action routing (v0.9.10)", () => {
  beforeEach(() => resetHandledNotificationActions());

  it("prayer Prayed marks that prayer on the notification's date, no navigation", async () => {
    const d = deps();
    const r = await handleNotificationAction(11, "prayed",
      { kind: "prayer", habitId: "hab-1", prayer: "isha", date: "2026-12-18", url: "/habits" }, d);
    expect(r).toBe("acted");
    expect(d.markPrayer).toHaveBeenCalledWith("hab-1", "isha", true, "2026-12-18");
    expect(d.taskAction).not.toHaveBeenCalled();
    expect(d.navigate).not.toHaveBeenCalled();
  });

  it("task Done/Snooze act in place; unmarked and Open only navigate", async () => {
    const d = deps();
    expect(await handleNotificationAction(12, "done", { kind: "task", taskId: "t1", url: "/task/t1" }, d)).toBe("acted");
    expect(await handleNotificationAction(13, "snooze", { kind: "task", taskId: "t1", url: "/task/t1" }, d)).toBe("acted");
    expect(d.taskAction).toHaveBeenCalledWith("t1", "done");
    expect(d.taskAction).toHaveBeenCalledWith("t1", "snooze1h");
    expect(d.navigate).not.toHaveBeenCalled();
    expect(await handleNotificationAction(14, "open", { kind: "unmarked", habitId: "hab-1", url: "/habits" }, d)).toBe("opened");
    expect(d.navigate).toHaveBeenCalledTimes(1);
    expect(d.navigate).toHaveBeenCalledWith("/habits");
  });

  it("a prayer entry can never reach the task API (the original bug)", () => {
    expect(routeNotificationAction("done", { kind: "prayer", habitId: "hab-1", prayer: "fajr", url: "/habits" }))
      .toEqual({ type: "open", url: "/habits" });
    // Legacy entry from an older app: habit id in taskId, url /habits.
    expect(routeNotificationAction("done", { taskId: "hab-1", url: "/habits" }))
      .toEqual({ type: "open", url: "/habits" });
    // Legacy task entry still works.
    expect(routeNotificationAction("done", { taskId: "t1", url: "/task/t1" }))
      .toEqual({ type: "task-done", taskId: "t1", url: "/task/t1" });
  });

  it("double delivery of the same shade event runs once", async () => {
    const d = deps();
    const extra = { kind: "prayer", habitId: "hab-1", prayer: "maghrib", date: "2026-12-18", url: "/habits" };
    expect(await handleNotificationAction(15, "prayed", extra, d)).toBe("acted");
    expect(await handleNotificationAction(15, "prayed", extra, d)).toBe("duplicate");
    expect(d.markPrayer).toHaveBeenCalledTimes(1);
  });

  it("failure navigates exactly once to the right screen, never swallowed", async () => {
    const d = deps({ markPrayer: vi.fn(async () => { throw new Error("offline"); }) });
    const r = await handleNotificationAction(16, "prayed",
      { kind: "prayer", habitId: "hab-1", prayer: "fajr", date: "2026-12-18", url: "/habits" }, d);
    expect(r).toBe("failed-opened");
    expect(d.navigate).toHaveBeenCalledTimes(1);
    expect(d.navigate).toHaveBeenCalledWith("/habits");
  });
});
