/**
 * Notifications beyond Telegram: an in-app center (due / overdue / upcoming + history),
 * a schedule the Android app turns into local notifications, and optional Web Push for
 * browsers/PWA. Telegram nagging stays the aggressive channel; these are the polite ones
 * and share the same quiet-hours + pause settings, so they never fight each other.
 */
import { addDays, listTasks, localTimeHHMM, todayInTz, zonedToInstant } from "@omnicore/core";
import * as webpush from "web-push";
import type { AppContext } from "./context.js";

export interface NotifyPrefs {
  leadMinutes: number;
  quietHours: string;
  pausedUntil: string | null;
  webPushConfigured: boolean;
  subscriptions: number;
}

export function notifyPrefs(ctx: AppContext): NotifyPrefs {
  const subs = ctx.db.$client.prepare("SELECT count(*) AS n FROM push_subscriptions").get() as { n: number };
  return {
    leadMinutes: Number(ctx.settings.get("notifyLead")) || 15,
    quietHours: ctx.settings.get("quietHours"),
    pausedUntil: ctx.settings.pausedUntil(),
    webPushConfigured: !!(ctx.config.VAPID_PUBLIC_KEY && ctx.config.VAPID_PRIVATE_KEY),
    subscriptions: subs.n,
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
  const rows = openDated(ctx);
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
  const today = todayInTz(ctx.config.TIMEZONE);
  const horizon = addDays(today, 14);
  const out: { id: number; taskId: string; title: string; body: string; at: string; url: string }[] = [];
  const idFor = (taskId: string, slot: number) => {
    let h = 0;
    for (const c of taskId) h = (h * 31 + c.charCodeAt(0)) % 1_000_000_000;
    return h * 2 + slot;
  };
  for (const t of openDated(ctx)) {
    if (t.dueDate! > horizon) continue;
    const due = zonedToInstant(t.dueDate!, t.dueTime ?? ctx.config.NAG_DEFAULT_DUE_TIME, ctx.config.TIMEZONE);
    const lead = new Date(due.getTime() - prefs.leadMinutes * 60_000);
    if (lead.getTime() > Date.now()) {
      out.push({ id: idFor(t.id, 0), taskId: t.id, title: `In ${prefs.leadMinutes} min: ${t.title}`, body: `Due ${t.dueDate}${t.dueTime ? ` ${t.dueTime}` : ""}`, at: lead.toISOString(), url: `/task/${t.id}` });
    }
    if (due.getTime() > Date.now()) {
      out.push({ id: idFor(t.id, 1), taskId: t.id, title: `Due now: ${t.title}`, body: "Tap to open, snooze, or mark done.", at: due.toISOString(), url: `/task/${t.id}` });
    }
  }
  return { prefs, schedule: out.sort((a, b) => a.at.localeCompare(b.at)).slice(0, 200) };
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

/** Send a Web Push to every subscribed browser. Returns how many accepted it. */
export async function sendWebPush(ctx: AppContext, title: string, body: string, url = "/"): Promise<{ sent: number; configured: boolean }> {
  const { VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: priv, VAPID_SUBJECT: subject } = ctx.config;
  if (!pub || !priv) return { sent: 0, configured: false };
  webpush.setVapidDetails(subject, pub, priv);
  const rows = ctx.db.$client.prepare("SELECT endpoint, keys FROM push_subscriptions").all() as { endpoint: string; keys: string }[];
  let sent = 0;
  for (const row of rows) {
    try {
      await webpush.sendNotification(
        { endpoint: row.endpoint, keys: JSON.parse(row.keys) as { p256dh: string; auth: string } },
        JSON.stringify({ title, body, url }),
        { TTL: 3600 },
      );
      sent++;
      ctx.db.$client.prepare("UPDATE push_subscriptions SET last_ok_at = ? WHERE endpoint = ?").run(new Date().toISOString(), row.endpoint);
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) removeSubscription(ctx, row.endpoint); // browser unsubscribed
    }
  }
  log(ctx, "web-push", title, body, sent > 0);
  return { sent, configured: true };
}

export async function testNotification(ctx: AppContext) {
  const prefs = notifyPrefs(ctx);
  const push = await sendWebPush(ctx, "OmniCore test", "Notifications are working on this device.", "/notifications");
  log(ctx, "test", "OmniCore test", push.configured ? `Web Push sent to ${push.sent} browser(s)` : "Web Push not configured (VAPID keys)", true);
  return {
    ok: true,
    webPush: push,
    android: "The Android app schedules local notifications on sync — use “Send test” in the app, or wait for the next due task.",
    telegram: ctx.config.TELEGRAM_BOT_TOKEN ? "Telegram reminders are on and unchanged." : "Telegram is off.",
    prefs,
    setup: push.configured ? null : "Generate VAPID keys with `npx web-push generate-vapid-keys`, put VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY in .env, restart, then enable browser notifications in Settings.",
  };
}
