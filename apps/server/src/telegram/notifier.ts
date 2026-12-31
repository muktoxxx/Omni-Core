import { nagFlavor, todayView, type AiDeps, type DB, type Notifier, type ReminderPayload, type SentRef, type Task } from "@omnicore/core";
import type { Bot } from "grammy";
import { checkinKeyboard, esc, formatReminder, formatToday, reminderKeyboard, startPromptKeyboard } from "./format.js";
import type { DuePrompt } from "../antipro.js";

/** Sends nag reminders to every allow-listed user's private chat. */
export class TelegramNotifier implements Notifier {
  readonly channel = "telegram";
  constructor(
    private bot: Bot,
    private chatIds: number[],
    /** Set when AI_NAG_VARIATION is on: adds a varied one-line nudge from the local model. */
    private flavor?: AiDeps,
  ) {}

  async sendReminder(p: ReminderPayload): Promise<SentRef[]> {
    const line = this.flavor ? await nagFlavor(this.flavor, p.task, p.state, p.reminderCount) : null;
    const text = `${formatReminder(p)}${line ? `\n\n<i>${esc(line)}</i>` : ""}`;
    const refs: SentRef[] = [];
    for (const chatId of this.chatIds) {
      const m = await this.bot.api.sendMessage(chatId, text, {
        parse_mode: "HTML",
        reply_markup: reminderKeyboard(p.task.id),
      });
      refs.push({ chatId: String(chatId), messageId: m.message_id });
    }
    return refs;
  }

  /** Morning message: the standup (when there is one) above the interactive Today list. */
  async sendDigest(
    db: DB,
    timeZone: string,
    standup?: string,
    opts: { filter?: (t: Task) => boolean; followUpLines?: string[] } = {},
  ): Promise<void> {
    const raw = todayView(db, timeZone);
    const f = opts.filter ?? (() => true);
    const v = { ...raw, overdue: raw.overdue.filter(f), dueToday: raw.dueToday.filter(f), pinned: raw.pinned.filter(f) };
    const followUpLines = opts.followUpLines ?? [];
    if (!v.overdue.length && !v.dueToday.length && !v.pinned.length && !standup && !followUpLines.length) return;
    const { text, keyboard } = formatToday(v, followUpLines);
    const intro = standup ? `<i>${esc(standup)}</i>\n\n` : "";
    for (const chatId of this.chatIds) {
      await this.bot.api.sendMessage(chatId, `🌅 Good morning!\n\n${intro}${text}`, { parse_mode: "HTML", reply_markup: keyboard });
    }
  }

  /** Booked start fired: "Starting now?" with Start / Shrink / Reschedule. */
  async sendStartPrompt(p: DuePrompt): Promise<void> {
    const text = [
      `⏰ <b>Starting now?</b>${p.promptCount ? ` (prompt #${p.promptCount + 1})` : ""}`,
      `<b>${esc(p.title)}</b>`,
      p.triggerText ? `🔁 Trigger: <i>${esc(p.triggerText)}</i>` : "",
      `First step: ${esc(p.firstStep ?? "")}`,
      `⏱ Booked: ${p.sessionMinutes} minutes.`,
    ].filter(Boolean).join("\n");
    // One blocked chat must not make the others get re-prompted every minute.
    await Promise.allSettled(this.chatIds.map((chatId) =>
      this.bot.api.sendMessage(chatId, text, { parse_mode: "HTML", reply_markup: startPromptKeyboard(p.taskId) })));
  }

  /** Focus session time is up: done / partial / stuck check-in. */
  async sendCheckin(s: { id: string; title: string; minutes: number }): Promise<void> {
    const text = `⏱ <b>Time up: ${esc(s.title)}</b> (${s.minutes} min)\nHow did it go?`;
    await Promise.allSettled(this.chatIds.map((chatId) =>
      this.bot.api.sendMessage(chatId, text, { parse_mode: "HTML", reply_markup: checkinKeyboard(s.id) })));
  }

  /** Plain HTML message to every allowed chat (already-escaped HTML). */
  async sendText(html: string): Promise<void> {
    for (const chatId of this.chatIds) await this.bot.api.sendMessage(chatId, html, { parse_mode: "HTML" });
  }

  async sendRetro(text: string): Promise<void> {
    for (const chatId of this.chatIds) {
      await this.bot.api.sendMessage(chatId, `🌙 <b>Today in review</b>\n\n${esc(text)}`, { parse_mode: "HTML" });
    }
  }
}
