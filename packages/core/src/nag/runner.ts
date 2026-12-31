import { and, inArray, isNotNull, lte, or, sql } from "drizzle-orm";
import type { DB } from "../db/client.js";
import { notes, projects, remindersLog, tasks, type Remark, type Task } from "../db/schema.js";
import { uuid } from "../util/hash.js";
import { todayInTz } from "../util/time.js";
import { followUpDueAt, parseFollowUp, type FollowUp } from "../tasks/followup.js";
import { areaVisible } from "../tasks/windows.js";
import { evaluateNag, inQuietHours, intervalFor, type NagConfig, type NagDecision, type NagState, type SubtaskStats } from "./engine.js";

export interface ReminderPayload {
  task: Task;
  state: NagState;
  decision: NagDecision;
  subtasks: SubtaskStats;
  lastRemark?: Remark;
  notePath?: string;
  projectTitle?: string;
  /** How many reminders have already gone out for this task since it became due. */
  reminderCount: number;
  /** The tick's evaluation time (use this, not the wall clock, for "late by"). */
  now: Date;
  /** Set when this nag is (also) a due follow-up; `kind` says which clock fired. */
  followUp?: FollowUp;
  kind?: "due" | "followup";
}

export interface SentRef {
  chatId: string;
  messageId: number;
  /** Defaults to the notifier's channel; composite notifiers set it per ref. */
  channel?: string;
}

export interface Notifier {
  readonly channel: string;
  sendReminder(p: ReminderPayload): Promise<SentRef[]>;
  /**
   * Plain HTML text (already escaped), when the channel supports it.
   * Used for project follow-ups (no task to attach buttons/log to) and
   * the work-window switch digest. Absent = those stay in the
   * notification schedule / digest only.
   */
  sendText?(html: string): Promise<void>;
}

export interface NagTickResult {
  evaluated: number;
  due: number;
  sent: number;
  errors: number;
  /** Reminders that would have sent but the work window held (tasks + projects). */
  held: number;
  /** Project follow-ups sent via sendText this tick. */
  projectSent: number;
  /** Project follow-ups due but not sent (held, or no sendText channel). */
  projectDue: number;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Follow-up nag decision for one task: state "remark", cadence = the
 * remark interval. Fires at the follow-up due instant, then every
 * remark interval after the last send / last user action since due.
 * Task snooze (mute) and quiet hours suppress, like a due nag.
 */
function followUpDecision(
  task: Task,
  f: FollowUp,
  lastSentAt: Date | null,
  now: Date,
  cfg: NagConfig,
): NagDecision | null {
  const dueAt = followUpDueAt(f, task.remarks.at(-1)?.at);
  if (!dueAt || now < dueAt) return null;
  const intervalMin = intervalFor(task, "remark", cfg);
  const snoozed = task.snoozedUntil ? new Date(task.snoozedUntil) : null;
  const lastAction = task.lastActionAt ? new Date(task.lastActionAt) : null;
  const anchors = [
    lastSentAt && lastSentAt >= dueAt ? lastSentAt.getTime() : null,
    lastAction && lastAction >= dueAt ? lastAction.getTime() : null,
  ].filter((x): x is number => x !== null);
  let nextAt = anchors.length ? new Date(Math.max(...anchors) + intervalMin * 60_000) : dueAt;
  if (snoozed && snoozed > dueAt && (!anchors.length || snoozed.getTime() > Math.max(...anchors))) nextAt = snoozed;
  const send = now >= nextAt && !(snoozed && snoozed > now) && !inQuietHours(now, cfg);
  return { state: "remark", dueAt, nextAt, intervalMin, send };
}

/** One tick of the nag engine: evaluate all due-ish tasks, send what's due, log it. */
export async function runNagTick(db: DB, notifier: Notifier, cfg: NagConfig, now = new Date()): Promise<NagTickResult> {
  const today = todayInTz(cfg.timeZone, now);
  const candidates = db
    .select()
    .from(tasks)
    .where(and(
      inArray(tasks.status, ["ready", "in_progress", "blocked"]),
      or(and(isNotNull(tasks.dueDate), lte(tasks.dueDate, today)), isNotNull(tasks.followUp)),
    ))
    .all();
  const result: NagTickResult = { evaluated: candidates.length, due: 0, sent: 0, errors: 0, held: 0, projectSent: 0, projectDue: 0 };
  const ids = candidates.map((t) => t.id);

  const projectMap = new Map(db.select().from(projects).all().map((p) => [p.id, p]));
  const subs = new Map<string, SubtaskStats>();
  const logsByTask = new Map<string, Date[]>();
  if (ids.length) {
    for (const r of db
      .select({
        parent: tasks.parentTaskId,
        done: sql<number>`sum(case when ${tasks.status} = 'done' then 1 else 0 end)`,
        total: sql<number>`count(*)`,
      })
      .from(tasks)
      .where(inArray(tasks.parentTaskId, ids))
      .groupBy(tasks.parentTaskId)
      .all()) subs.set(r.parent!, { done: Number(r.done), total: Number(r.total) });
    for (const r of db
      .select({ taskId: remindersLog.taskId, sentAt: remindersLog.sentAt })
      .from(remindersLog)
      .where(inArray(remindersLog.taskId, ids))
      .all()) {
      const arr = logsByTask.get(r.taskId) ?? [];
      arr.push(new Date(r.sentAt));
      logsByTask.set(r.taskId, arr);
    }
  }

  const due: { task: Task; decision: NagDecision; sub: SubtaskStats; sentSinceDue: number; followUp?: FollowUp; kind: "due" | "followup" }[] = [];
  for (const task of candidates) {
    const sub = subs.get(task.id) ?? { done: 0, total: 0 };
    const sent = logsByTask.get(task.id) ?? [];
    const last = sent.reduce<Date | null>((a, b) => (!a || b > a ? b : a), null);
    const f = parseFollowUp(task.followUp);
    const dueDecision = evaluateNag(task, sub, last, now, cfg);
    const fuDecision = f ? followUpDecision(task, f, last, now, cfg) : null;
    // One reminder per task per tick: a due nag covers a due follow-up
    // (its log row anchors the follow-up cadence), and vice versa.
    const decision = dueDecision?.send ? dueDecision : fuDecision?.send ? fuDecision : null;
    if (!decision) continue;
    const area = task.projectId ? projectMap.get(task.projectId)?.area ?? null : null;
    if (!areaVisible(cfg.workWindow, area, now, cfg.timeZone, { priority: task.priority, pinned: task.pinned })) {
      result.held++;
      continue;
    }
    due.push({
      task,
      decision,
      sub,
      sentSinceDue: sent.filter((d) => d >= decision.dueAt).length,
      followUp: f ?? undefined,
      kind: decision === fuDecision ? "followup" : "due",
    });
  }
  result.due = due.length;

  // Most urgent first: priority, then how many times it has slipped, then how late it is.
  due.sort(
    (a, b) =>
      a.task.priority - b.task.priority ||
      b.task.rolloverCount - a.task.rolloverCount ||
      a.decision.dueAt.getTime() - b.decision.dueAt.getTime(),
  );

  for (const d of due.slice(0, cfg.maxPerTick)) {
    const note = d.task.noteId ? db.select({ path: notes.path }).from(notes).where(sql`${notes.id} = ${d.task.noteId}`).get() : undefined;
    const project = d.task.projectId ? projectMap.get(d.task.projectId) : undefined;
    try {
      const refs = await notifier.sendReminder({
        task: d.task,
        state: d.decision.state,
        decision: d.decision,
        subtasks: d.sub,
        lastRemark: d.task.remarks.at(-1),
        notePath: note?.path,
        projectTitle: project?.title,
        reminderCount: d.sentSinceDue,
        now,
        followUp: d.followUp,
        kind: d.kind,
      });
      const sentAt = now.toISOString();
      for (const ref of refs.length ? refs : [{ chatId: null, messageId: null, channel: undefined }]) {
        db.insert(remindersLog)
          .values({
            id: uuid(),
            taskId: d.task.id,
            channel: ref.channel ?? notifier.channel,
            stateSent: d.decision.state,
            sentAt,
            chatId: ref.chatId,
            messageId: ref.messageId,
          })
          .run();
      }
      result.sent++;
    } catch (err) {
      result.errors++;
      console.error(`[nag] failed to send reminder for ${d.task.id}`, err);
    }
  }

  // Project follow-ups: no task to log against, so they go out as plain
  // text and the follow-up's updatedAt stamps the last nag (cadence =
  // remark interval). Held by the work window like task reminders.
  if (!inQuietHours(now, cfg)) {
    for (const p of projectMap.values()) {
      const f = parseFollowUp(p.followUp);
      if (!f) continue;
      const dueAt = followUpDueAt(f, null);
      if (!dueAt || now < dueAt) continue;
      const intervalMs = cfg.intervalsMin.remark * 60_000;
      const lastNag = Date.parse(f.updatedAt);
      if (lastNag > dueAt.getTime() && now.getTime() - lastNag < intervalMs) continue; // nagged recently
      if (!areaVisible(cfg.workWindow, p.area, now, cfg.timeZone)) {
        result.held++;
        result.projectDue++;
        continue;
      }
      if (!notifier.sendText) {
        result.projectDue++;
        continue;
      }
      try {
        const when = f.intervalDays !== null
          ? `no update for ${f.intervalDays} day${f.intervalDays === 1 ? "" : "s"}`
          : `follow-up date ${f.date}`;
        await notifier.sendText(
          `🔁 <b>Follow-up</b> — ${esc(p.title)}\n<i>${esc(when)}. Add a project update, snooze it, or clear the follow-up in the app.</i>`,
        );
        db.update(projects).set({ followUp: { ...f, updatedAt: now.toISOString() } }).where(sql`${projects.id} = ${p.id}`).run();
        result.projectSent++;
      } catch (err) {
        result.errors++;
        result.projectDue++;
        console.error(`[nag] failed to send project follow-up for ${p.slug}`, err);
      }
    }
  }

  return result;
}

/** Mark the reminder message the user responded to as acknowledged. */
export function acknowledgeReminder(db: DB, chatId: string, messageId: number, at = new Date()): void {
  db.update(remindersLog)
    .set({ ackAt: at.toISOString() })
    .where(and(sql`${remindersLog.chatId} = ${chatId}`, sql`${remindersLog.messageId} = ${messageId}`))
    .run();
}
