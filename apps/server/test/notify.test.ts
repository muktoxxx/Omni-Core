import { mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { browserAlertsEnabled, CompositeNotifier, ensureVapidKeys, notifyPrefs, webPushOptions } from "../src/notify.js";

function setup(extra: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "omnicore-notify-"));
  const vault = join(dir, "vault");
  mkdirSync(vault, { recursive: true });
  const config = loadConfig({
    VAULT_PATH: vault, DATABASE_PATH: join(dir, "data", "app.db"), TIMEZONE: "Asia/Riyadh",
    API_TOKEN: "notify-test-token-123456", UPDATE_CHECK_REPO: "", ...extra,
  });
  return { dir, config, ctx: createContext(config) };
}

describe("browser notifications (v0.8.14)", () => {
  it("auto-generates VAPID keys once, stored 0600, and reuses them", () => {
    const { dir, config } = setup();
    const first = ensureVapidKeys(config);
    expect(first.created).toBe(true);
    expect(first.publicKey.length).toBeGreaterThan(40);
    expect(statSync(join(dir, "data", "vapid.json")).mode & 0o777).toBe(0o600);
    const again = loadConfig({ VAULT_PATH: join(dir, "vault"), DATABASE_PATH: join(dir, "data", "app.db"), API_TOKEN: "notify-test-token-123456" });
    expect(ensureVapidKeys(again)).toEqual({ publicKey: first.publicKey, created: false });
  });

  it("env VAPID keys win and nothing is generated", () => {
    const { config } = setup({ VAPID_PUBLIC_KEY: "pub", VAPID_PRIVATE_KEY: "priv" });
    expect(ensureVapidKeys(config)).toEqual({ publicKey: "pub", created: false });
  });

  it("browser alerts respect channels, pause and quiet hours", () => {
    const { ctx } = setup();
    const noon = new Date("2026-12-16T09:00:00Z"); // 12:00 Riyadh
    expect(browserAlertsEnabled(ctx, noon)).toBe(true);
    ctx.settings.set({ notifyChannels: "phone" });
    expect(browserAlertsEnabled(ctx, noon)).toBe(false);
    ctx.settings.set({ notifyChannels: "browser" });
    expect(browserAlertsEnabled(ctx, noon)).toBe(true);
    ctx.settings.pause(new Date(Date.now() + 60_000));
    expect(browserAlertsEnabled(ctx, noon)).toBe(false);
    ctx.settings.pause(null);
    const night = new Date("2026-12-16T21:30:00Z"); // 00:30 Riyadh, quiet 23:00-07:00 default
    expect(browserAlertsEnabled(ctx, night)).toBe(false);
  });

  it("composite routes nags, booked starts and check-ins to browser + telegram", async () => {
    const { ctx } = setup();
    ctx.settings.set({ quietHours: "" });
    const pushed: string[] = [];
    const telegramCalls: string[] = [];
    const telegram = {
      channel: "telegram",
      sendReminder: async () => { telegramCalls.push("nag"); return [{ chatId: "1", messageId: 7 }]; },
      sendStartPrompt: async () => { telegramCalls.push("start"); },
      sendCheckin: async () => { telegramCalls.push("checkin"); },
    };
    const push = async (_c: unknown, title: string) => { pushed.push(title); return { sent: 1, configured: true }; };
    const n = new CompositeNotifier(ctx, telegram as never, push as never);
    const refs = await n.sendReminder({ task: { id: "t1", title: "CCNA Day 1", dueDate: "2026-12-16", dueTime: "19:00" } } as never);
    expect(refs).toEqual([{ chatId: "1", messageId: 7 }, { chatId: "web-push", messageId: 0, channel: "web-push" }]);
    expect(await n.sendStartPrompt({ promptId: "p1", taskId: "t1", title: "CCNA Day 1", scheduledFor: "", promptCount: 0, triggerText: null, firstStep: "Open Packet Tracer", sessionMinutes: 50 })).toBe(true);
    expect(await n.sendCheckin({ id: "s1", title: "CCNA Day 1", minutes: 50 })).toBe(true);
    expect(telegramCalls).toEqual(["nag", "start", "checkin"]);
    expect(pushed).toHaveLength(3);
    // Channel off: browser silent, telegram still nags.
    ctx.settings.set({ notifyChannels: "off" });
    await n.sendReminder({ task: { id: "t1", title: "CCNA Day 1" } } as never);
    expect(pushed).toHaveLength(3);
    expect(telegramCalls).toHaveLength(4);
  });

  it("browser-only (no telegram) still delivers and reports undelivered honestly", async () => {
    const { ctx } = setup();
    ctx.settings.set({ quietHours: "" });
    const none = new CompositeNotifier(ctx, undefined, (async () => ({ sent: 0, configured: true })) as never);
    expect(await none.sendStartPrompt({ promptId: "p", taskId: "t", title: "X", scheduledFor: "", promptCount: 0, triggerText: null, firstStep: "go", sessionMinutes: 25 })).toBe(false);
    const one = new CompositeNotifier(ctx, undefined, (async () => ({ sent: 2, configured: true })) as never);
    expect(await one.sendCheckin({ id: "s", title: "X", minutes: 25 })).toBe(true);
  });
  it("prefs expose channel setting so UI can warn when browsers are excluded (v0.8.17)", () => {
    const { ctx } = setup();
    expect(notifyPrefs(ctx).notifyChannels).toBe("all");
    ctx.settings.set({ notifyChannels: "phone" });
    expect(notifyPrefs(ctx).notifyChannels).toBe("phone");
    expect(notifyPrefs(ctx).subscriptions).toBe(0);
  });
});

describe("web push persistence (v0.8.19)", () => {
  it("high urgency, 24h TTL, per-task topic", () => {
    expect(webPushOptions("30be4603-4509-4b2b-915e-fe52e1a0e939")).toEqual({ TTL: 86_400, urgency: "high", topic: "oc-30be4603-4509-4b2b-915e-fe52e" });
    expect(webPushOptions()).toEqual({ TTL: 86_400, urgency: "high" });
  });
});
