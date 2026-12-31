/**
 * Notifications beyond Telegram: an in-app center (due / overdue / upcoming + history),
 * a schedule the Android app turns into local notifications, and optional Web Push for
 * browsers/PWA. Telegram nagging stays the aggressive channel; these are the polite ones
 * and share the same quiet-hours + pause settings, so they never fight each other.
 */
import { addDays, areaVisible, followUpDueAt, listTasks, localTimeHHMM, nextWindowOpen, parseFollowUp, todayInTz, zonedToInstant, type Notifier, type ReminderPayload, type SentRef } from "@omnicore/core";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as webpush from "web-push";
import type { Config } from "./config.js";
import type { AppContext } from "./context.js";
import type { DuePrompt } from "./antipro.js";
import { prayerScheduleEntries } from "./habits.js";
import { dueFollowUps, projectAreas, taskArea, taskVisible } from "./windows.js";

/**
 * VAPID keys: .env wins when both are set; otherwise a pair is generated once
 * and kept next to the database (data/vapid.json, 0600), like the API token.
 * Nobody has to run a generator or edit .env to enable browser notifications.
 */
export function ensureVapidKeys(config: Config): { publicKey: string; created: boolean } {
  if (config.VAPID_PUBLIC_KEY && config.VAPID_PRIVATE_KEY) return { publicKey: config.VAPID_PUBLIC_KEY, created: false };
  const path = join(dirname(config.DATABASE_PATH), "vapid.json");
  if (existsSync(path)) {
    try {
      const saved = JSON.parse(readFileSync(path, "utf8")) as { publicKey?: string; privateKey?: string };
      if (saved.publicKey && saved.privateKey) {
        config.VAPID_PUBLIC_KEY = saved.publicKey;
        config.VAPID_PRIVATE_KEY = saved.privateKey;
        return { publicKey: saved.publicKey, created: false };
      }
    } catch { /* corrupt file: regenerate below */ }
  }
  const keys = webpush.generateVAPIDKeys();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(keys) + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
  config.VAPID_PUBLIC_KEY = keys.publicKey;
  config.VAPID_PRIVATE_KEY = keys.privateKey;
  return { publicKey: keys.publicKey, created: true };
}

/** Browser alerts honour the channel setting, pause, and quiet hours. */
export function browserAlertsEnabled(ctx: AppContext, now = new Date()): boolean {
  const channels = ctx.settings.get("notifyChannels");
  if (channels !== "all" && channels !== "browser") return false;
  if (ctx.settings.pausedUntil()) return false;
  return !inQuietHours(ctx.settings.get("quietHours"), ctx.config.TIMEZONE, now);
}

export function phoneAlertsEnabled(ctx: AppContext): boolean {
  const channels = ctx.settings.get("notifyChannels");
  return (channels === "all" || channels === "phone") && !ctx.settings.pausedUntil();
}

export interface NotifyPrefs {
  leadMinutes: number;
  quietHours: string;
  pausedUntil: string | null;
  webPushConfigured: boolean;
  subscriptions: number;
  notifyChannels: string;
}

export function notifyPrefs(ctx: AppContext): NotifyPrefs {
  ensureVapidKeys(ctx.config);
  const subs = ctx.db.$client.prepare("SELECT count(*) AS n FROM push_subscriptions").get() as { n: number };
  return {
    leadMinutes: Number(ctx.settings.get("notifyLead")) || 15,
    quietHours: ctx.settings.get("quietHours"),
    pausedUntil: ctx.settings.pausedUntil(),
    webPushConfigured: !!(ctx.config.VAPID_PUBLIC_KEY && ctx.config.VAPID_PRIVATE_KEY),
    subscriptions: subs.n,
    notifyChannels: ctx.settings.get("notifyChannels"),
  };
}

/** Is `now` inside the quiet-hours window (which may wrap midnight)? */
export function inQuietHours(quiet: string, tz: string, now = new Date()): boolean {
  const m = quiet.match(/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/);
  if (!m) return false;
  const [from, to] = quiet.split("-") as [string, string];
  const cur = localTimeHHMM(tz, now);
  return from < to ? cur >= from && cur < to : cur >= from || cur < to;
}

function openDated(ctx: AppContext) {
  return listTasks(ctx.db, { limit: 2000 })
    .filter((t) => t.dueDate && t.status !== "done" && t.status !== "cancelled" && !t.parentTaskId)
    .sort((a, b) => `${a.dueDate} ${a.dueTime ?? "99:99"}`.localeCompare(`${b.dueDate} ${b.dueTime ?? "99:99"}`));
}

/** In-app notification center: what needs attention now, what's next, what was sent. */
export function notificationCenter(ctx: AppContext) {
  const today = todayInTz(ctx.config.TIMEZONE);
  const soon = addDays(today, 7);
  const now = new Date();
  const areas = projectAreas(ctx);
  const win = ctx.settings.workWindow(now);
  // Held-area tasks wait for their window (p1/pinned break through).
  const rows = openDated(ctx).filter((t) => taskVisible(ctx, t, areas, now, win));
  const card = (t: (typeof rows)[number]) => ({
    id: t.id, title: t.title, dueDate: t.dueDate, dueTime: t.dueTime, priority: t.priority,
    tags: t.tags, rolloverCount: t.rolloverCount,
  });
  const history = ctx.db.$client
    .prepare("SELECT id, task_id AS taskId, channel, title, body, sent_at AS sentAt, ok FROM notification_log ORDER BY sent_at DESC LIMIT 30")
    .all();
  const telegram = ctx.db.$client
    .prepare("SELECT id, task_id AS taskId, channel, state_sent AS title, sent_at AS sentAt FROM reminders_log ORDER BY sent_at DESC LIMIT 10")
    .all();
  return {
    prefs: notifyPrefs(ctx),
    quietNow: inQuietHours(ctx.settings.get("quietHours"), ctx.config.TIMEZONE),
    followUps: (() => {
      const due = dueFollowUps(ctx, now);
      return [
        ...due.tasks.map(({ task, projectTitle, followUp }) => ({ kind: "task" as const, id: task.id, title: task.title, projectTitle, followUp })),
        ...due.projects.map((p) => ({ kind: "project" as const, id: p.slug, title: p.title, projectTitle: null, followUp: p.followUp })),
      ];
    })(),
    overdue: rows.filter((t) => t.dueDate! < today).map(card),
    dueToday: rows.filter((t) => t.dueDate === today).map(card),
    upcoming: rows.filter((t) => t.dueDate! > today && t.dueDate! <= soon).slice(0, 30).map(card),
    history,
    telegramHistory: telegram,
  };
}

/**
 * What the Android app schedules as local notifications on each sync: one at
 * (due − lead time) and one at the due time, for the next 14 days. Ids are stable
 * per task+slot so re-syncing replaces rather than duplicates.
 */
export function notificationSchedule(ctx: AppContext) {
  const prefs = notifyPrefs(ctx);
  if (!phoneAlertsEnabled(ctx)) return { prefs, schedule: [] };
  const today = todayInTz(ctx.config.TIMEZONE);
  const horizon = addDays(today, 14);
  const out: {
    id: number; kind: "task" | "prayer" | "unmarked" | "followup"; taskId?: string; habitId?: string;
    prayer?: string; date?: string; projectSlug?: string; title: string; body: string; at: string; url: string; silent?: boolean;
  }[] = [];
  const areas = projectAreas(ctx);
  const win = ctx.settings.workWindow();
  /** Held-area alert → shift to when its window opens (null = never; drop it). */
  const shift = (at: Date, area: "work" | "personal", bypass: { priority?: number; pinned?: boolean }): Date | null =>
    areaVisible(win, area, at, ctx.config.TIMEZONE, bypass) ? at : nextWindowOpen(win, area, at, ctx.config.TIMEZONE);
  const idFor = (taskId: string, slot: number) => {
    let h = 0;
    for (const c of taskId) h = (h * 31 + c.charCodeAt(0)) % 1_000_000_000;
    return h * 2 + slot;
  };
  for (const t of openDated(ctx)) {
    if (t.dueDate! > horizon) continue;
    const due = zonedToInstant(t.dueDate!, t.dueTime ?? ctx.config.NAG_DEFAULT_DUE_TIME, ctx.config.TIMEZONE);
    const lead = new Date(due.getTime() - prefs.leadMinutes * 60_000);
    const area = taskArea(t, areas);
    const bypass = { priority: t.priority, pinned: t.pinned };
    const dueAt = shift(due, area, bypass);
    const leadAt = shift(lead, area, bypass);
    // A lead alert shifted to/after the due alert would double-fire; keep the due one.
    if (leadAt && leadAt.getTime() > Date.now() && (!dueAt || leadAt.getTime() < dueAt.getTime())) {
      out.push({ id: idFor(t.id, 0), kind: "task", taskId: t.id, title: `In ${prefs.leadMinutes} min: ${t.title}`, body: `Due ${t.dueDate}${t.dueTime ? ` ${t.dueTime}` : ""}`, at: leadAt.toISOString(), url: `/task/${t.id}` });
    }
    if (dueAt && dueAt.getTime() > Date.now()) {
      out.push({ id: idFor(t.id, 1), kind: "task", taskId: t.id, title: `Due now: ${t.title}`, body: "Tap to open, snooze, or mark done.", at: dueAt.toISOString(), url: `/task/${t.id}` });
    }
  }
  // Follow-up alerts (task + project): at the due instant, shifted out of
  // the held area; already-due ones fire shortly after the next sync.
  const horizonAt = zonedToInstant(horizon, "23:59", ctx.config.TIMEZONE).getTime();
  const followUpAt = (dueAt: Date, area: "work" | "personal", bypass: { priority?: number; pinned?: boolean }): Date | null => {
    const base = dueAt.getTime() > Date.now() ? dueAt : new Date(Date.now() + 60_000);
    if (base.getTime() > horizonAt) return null;
    return shift(base, area, bypass);
  };
  for (const t of listTasks(ctx.db, { limit: 2000 })) {
    const f = parseFollowUp(t.followUp);
    if (!f || t.parentTaskId || !["backlog", "ready", "in_progress", "blocked"].includes(t.status)) continue;
    const dueAt = followUpDueAt(f, t.remarks.at(-1)?.at);
    if (!dueAt) continue;
    const at = followUpAt(dueAt, taskArea(t, areas), { priority: t.priority, pinned: t.pinned });
    if (at) out.push({ id: idFor(t.id, 4), kind: "followup", taskId: t.id, title: `Follow-up: ${t.title}`, body: "No update for a while — check in, snooze, or clear the follow-up.", at: at.toISOString(), url: `/task/${t.id}` });
  }
  for (const p of areas.values()) {
    const f = parseFollowUp(p.followUp);
    if (!f) continue;
    const dueAt = followUpDueAt(f, null);
    if (!dueAt) continue;
    const at = followUpAt(dueAt, p.area, {});
    if (at) out.push({ id: idFor(`project:${p.slug}`, 5), kind: "followup", projectSlug: p.slug, title: `Follow-up: ${p.title}`, body: "No project update for a while — add one, snooze, or clear the follow-up.", at: at.toISOString(), url: `/projects/${p.slug}` });
  }
  // Prayer reminders (per-prayer toggles honoured in habits.ts) ride the same
  // schedule; silent ones are flagged so the phone can post them quietly.
  for (const e of prayerScheduleEntries(ctx)) {
    out.push({
      id: idFor(`${e.habitId}:${e.prayer}:${e.date}`, e.kind === "unmarked" ? 3 : 2),
      kind: e.kind, habitId: e.habitId, prayer: e.prayer, date: e.date,
      title: e.kind === "unmarked" ? "Any unmarked prayers today?" : `${e.label} time`,
      body: e.kind === "unmarked" ? "Tap to mark today's prayers — missed ones become qada." : `It's time for ${e.label}. Tap to mark it prayed.`,
      at: e.at, url: "/habits",
      ...(e.silent ? { silent: true } : {}),
    });
  }
  return { prefs, schedule: out.sort((a, b) => a.at.localeCompare(b.at)).slice(0, 300) };
}

function log(ctx: AppContext, channel: string, title: string, body: string, ok: boolean, taskId?: string) {
  ctx.db.$client
    .prepare("INSERT INTO notification_log(id, task_id, channel, title, body, sent_at, ok) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(`ntf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, taskId ?? null, channel, title, body, new Date().toISOString(), ok ? 1 : 0);
}

export function saveSubscription(ctx: AppContext, sub: { endpoint: string; keys: { p256dh: string; auth: string } }, label?: string) {
  ctx.db.$client
    .prepare("INSERT INTO push_subscriptions(endpoint, keys, label, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET keys = excluded.keys, label = excluded.label")
    .run(sub.endpoint, JSON.stringify(sub.keys), label ?? null, new Date().toISOString());
  return { ok: true, subscriptions: notifyPrefs(ctx).subscriptions };
}

export function removeSubscription(ctx: AppContext, endpoint: string) {
  ctx.db.$client.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(endpoint);
  return { ok: true };
}

/**
 * Delivery options that make browser alerts actually land and stay:
 * high urgency (normal urgency may be batched/delayed by push services,
 * notably Edge/WNS), a 24h TTL (a browser closed for an hour must not lose
 * the nag forever — Telegram persists, push must too), and a per-task topic
 * so a newer nag replaces the queued older one instead of stacking.
 */
export function webPushOptions(taskId?: string): { TTL: number; urgency: "high"; topic?: string } {
  const topic = taskId ? `oc-${taskId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 29)}` : undefined;
  return { TTL: 86_400, urgency: "high", ...(topic ? { topic } : {}) };
}

/** Send a Web Push to every subscribed browser. Returns how many accepted it. */
export async function sendWebPush(ctx: AppContext, title: string, body: string, url = "/", taskId?: string, opts: { silent?: boolean } = {}): Promise<{ sent: number; configured: boolean }> {
  ensureVapidKeys(ctx.config);
  const { VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: priv, VAPID_SUBJECT: subject } = ctx.config;
  if (!pub || !priv) return { sent: 0, configured: false };
  webpush.setVapidDetails(subject, pub, priv);
  const rows = ctx.db.$client.prepare("SELECT endpoint, keys FROM push_subscriptions").all() as { endpoint: string; keys: string }[];
  let sent = 0;
  for (const row of rows) {
    try {
      await webpush.sendNotification(
        { endpoint: row.endpoint, keys: JSON.parse(row.keys) as { p256dh: string; auth: string } },
        JSON.stringify({ title, body, url, tag: taskId ? `omnicore-${taskId}` : "omnicore", ...(opts.silent ? { silent: true } : {}) }),
        webPushOptions(taskId),
      );
      sent++;
      ctx.db.$client.prepare("UPDATE push_subscriptions SET last_ok_at = ? WHERE endpoint = ?").run(new Date().toISOString(), row.endpoint);
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410 || status === 401 || status === 403) removeSubscription(ctx, row.endpoint); // unsubscribed, or made under an old VAPID key
    }
  }
  log(ctx, "web-push", title, body, sent > 0, taskId);
  return { sent, configured: true };
}

export async function testNotification(ctx: AppContext) {
  const prefs = notifyPrefs(ctx);
  const push = await sendWebPush(ctx, "OmniCore test", "Notifications are working on this device.", "/notifications");
  log(ctx, "test", "OmniCore test", push.configured ? `Web Push sent to ${push.sent} browser(s)` : "Web Push sent to 0 browsers", true);
  return {
    ok: true,
    webPush: push,
    android: "The Android app schedules local notifications on sync — use “Send test” in the app, or wait for the next due task.",
    telegram: ctx.config.TELEGRAM_BOT_TOKEN ? "Telegram reminders are on and unchanged." : "Telegram is off.",
    prefs,
    setup: push.sent ? null : "Tap Enable browser notifications on this device and allow permission, then send the test again.",
  };
}


type PushSender = typeof sendWebPush;
interface TelegramLike extends Notifier {
  sendStartPrompt(p: DuePrompt): Promise<void>;
  sendCheckin(s: { id: string; title: string; minutes: number }): Promise<void>;
  sendText?(html: string): Promise<void>;
}

/**
 * One notifier for every channel: Telegram keeps nagging as before, and the
 * same nags, booked starts and check-ins also go to subscribed browsers
 * (respecting notifyChannels / pause / quiet hours). Works with no Telegram
 * at all, so browser-only installs still get reminders.
 */
export class CompositeNotifier implements Notifier {
  readonly channel = "telegram";
  constructor(
    private ctx: AppContext,
    private telegram?: TelegramLike,
    private push: PushSender = sendWebPush,
  ) {}

  private async browser(title: string, body: string, url: string, taskId?: string): Promise<number> {
    if (!browserAlertsEnabled(this.ctx)) return 0;
    try {
      return (await this.push(this.ctx, title, body, url, taskId)).sent;
    } catch {
      return 0; // a dead push service must not block Telegram or the tick
    }
  }

  async sendReminder(p: ReminderPayload): Promise<SentRef[]> {
    const refs: SentRef[] = this.telegram ? await this.telegram.sendReminder(p) : [];
    const due = p.kind === "followup"
      ? "Follow-up due — no update for a while. Tap to open."
      : p.task.dueDate ? `Due ${p.task.dueDate}${p.task.dueTime ? ` ${p.task.dueTime}` : ""}. Tap to open.` : "Tap to open.";
    const sent = await this.browser(`${p.kind === "followup" ? "Follow-up" : "Reminder"}: ${p.task.title}`, due, `/task/${p.task.id}`, p.task.id);
    if (sent > 0) refs.push({ chatId: "web-push", messageId: 0, channel: "web-push" });
    return refs;
  }

  /** Plain text (project follow-ups, window-switch digest): Telegram + browser. */
  async sendText(html: string): Promise<void> {
    let delivered = false;
    if (this.telegram?.sendText) { await this.telegram.sendText(html); delivered = true; }
    const plain = html.replace(/<[^>]+>/g, "");
    const sent = await this.browser("OmniCore", plain, "/");
    if (!delivered && sent === 0) throw new Error("no channel delivered the message");
  }

  /** Returns true when at least one channel delivered (caller marks prompted). */
  async sendStartPrompt(p: DuePrompt): Promise<boolean> {
    let delivered = false;
    if (this.telegram) { await this.telegram.sendStartPrompt(p); delivered = true; }
    const sent = await this.browser(
      `Starting now? ${p.title}`,
      `First step: ${p.firstStep ?? ""} Booked ${p.sessionMinutes} minutes.`,
      `/task/${p.taskId}`, p.taskId,
    );
    return delivered || sent > 0;
  }

  async sendCheckin(s: { id: string; title: string; minutes: number }): Promise<boolean> {
    let delivered = false;
    if (this.telegram) { await this.telegram.sendCheckin(s); delivered = true; }
    const sent = await this.browser(`Time up: ${s.title}`, `${s.minutes} min done. How did it go? Tap to check in.`, "/focus");
    return delivered || sent > 0;
  }
}
