/**
 * Anti-procrastination pack — the "later killer" + phone-shield accounting.
 *
 * Sabbir's two causes: phone distraction and "I will do it later". Concepts are
 * cherry-picked (tiny first steps, if-then triggers, booked starts with a
 * witness check-in, friction before distracting apps, earned scroll time);
 * the implementation is original and local-first. App state only (migration
 * 0006) — tasks themselves stay in the Markdown vault.
 */
import { addDays, listTasks, todayInTz, ValidationError } from "@omnicore/core";
import type { AppContext } from "./context.js";
import { inQuietHours } from "./notify.js";

export const SESSION_LENGTHS = [5, 10, 25, 50] as const;
export type LaterChoice = "reschedule" | "shrink" | "park" | "drop";

export interface TaskPlan {
  taskId: string;
  startAt: string | null;
  sessionMinutes: number;
  triggerText: string | null;
  firstStep: string | null;
  stopNote: string | null;
  snoozeCount: number;
  parkedUntil: string | null;
  parkReason: string | null;
  updatedAt: string;
  /** True once snooze debt reaches the configured threshold. */
  decisionDue: boolean;
}

const uid = (p: string) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const nowIso = () => new Date().toISOString();

export function packSettings(ctx: AppContext) {
  const get = (k: string, d: string) => {
    try { return ctx.settings.get(k); } catch { return d; }
  };
  return {
    enabled: get("antiProcrastination", "on") !== "off",
    shieldEnabled: get("focusShield", "on") !== "off",
    defaultSessionMinutes: SESSION_LENGTHS.includes(Number(get("defaultSessionMinutes", "25")) as never)
      ? Number(get("defaultSessionMinutes", "25")) : 25,
    snoozeThreshold: Math.min(10, Math.max(1, Number(get("snoozeThreshold", "3")) || 3)),
    escalationMinutes: Math.min(240, Math.max(5, Number(get("startEscalationMinutes", "15")) || 15)),
    /** Scroll minutes earned per completed focus minute (e.g. 0.2 = 5 focus → 1 scroll). */
    earnRate: Math.min(2, Math.max(0, Number(get("scrollEarnRate", "0.2")) || 0)),
    hardMode: get("shieldHardMode", "off") === "on",
  };
}

function planRow(ctx: AppContext, taskId: string): TaskPlan | null {
  const r = ctx.db.$client.prepare(
    `SELECT task_id AS taskId, start_at AS startAt, session_minutes AS sessionMinutes,
            trigger_text AS triggerText, first_step AS firstStep, stop_note AS stopNote,
            snooze_count AS snoozeCount, parked_until AS parkedUntil, park_reason AS parkReason,
            updated_at AS updatedAt FROM task_plans WHERE task_id = ?`,
  ).get(taskId) as Omit<TaskPlan, "decisionDue"> | undefined;
  if (!r) return null;
  return { ...r, decisionDue: r.snoozeCount >= packSettings(ctx).snoozeThreshold };
}

export function getPlan(ctx: AppContext, taskId: string): TaskPlan {
  return planRow(ctx, taskId) ?? {
    taskId, startAt: null, sessionMinutes: packSettings(ctx).defaultSessionMinutes,
    triggerText: null, firstStep: null, stopNote: null, snoozeCount: 0,
    parkedUntil: null, parkReason: null, updatedAt: nowIso(), decisionDue: false,
  };
}

function upsertPlan(ctx: AppContext, taskId: string, patch: Partial<Omit<TaskPlan, "taskId" | "decisionDue" | "updatedAt">>) {
  const cur = getPlan(ctx, taskId);
  const next = { ...cur, ...patch };
  ctx.db.$client.prepare(
    `INSERT INTO task_plans(task_id, start_at, session_minutes, trigger_text, first_step, stop_note,
                            snooze_count, parked_until, park_reason, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(task_id) DO UPDATE SET start_at=excluded.start_at, session_minutes=excluded.session_minutes,
       trigger_text=excluded.trigger_text, first_step=excluded.first_step, stop_note=excluded.stop_note,
       snooze_count=excluded.snooze_count, parked_until=excluded.parked_until,
       park_reason=excluded.park_reason, updated_at=excluded.updated_at`,
  ).run(taskId, next.startAt, next.sessionMinutes, next.triggerText, next.firstStep, next.stopNote,
    next.snoozeCount, next.parkedUntil, next.parkReason, nowIso());
  return getPlan(ctx, taskId);
}

/** Book (or clear) a planned start: exact time + session length + if-then trigger. */
export function setPlan(ctx: AppContext, taskId: string, input: {
  startAt?: string | null; sessionMinutes?: number; triggerText?: string | null; firstStep?: string | null;
}) {
  const task = ctx.tasks.get(taskId); // throws if missing
  void task;
  if (input.sessionMinutes !== undefined && !SESSION_LENGTHS.includes(input.sessionMinutes as never)) {
    throw new ValidationError(`Session length must be one of ${SESSION_LENGTHS.join(", ")} minutes`);
  }
  if (input.startAt && Number.isNaN(Date.parse(input.startAt))) throw new ValidationError("Start time is not a valid date/time");
  if (input.startAt && Date.parse(input.startAt) <= Date.now() - 60_000) {
    throw new ValidationError("That start time is already past. Pick a real one.");
  }
  const plan = upsertPlan(ctx, taskId, {
    ...(input.startAt !== undefined && { startAt: input.startAt }),
    ...(input.sessionMinutes !== undefined && { sessionMinutes: input.sessionMinutes }),
    ...(input.triggerText !== undefined && { triggerText: input.triggerText?.slice(0, 120) || null }),
    ...(input.firstStep !== undefined && { firstStep: input.firstStep?.slice(0, 200) || null }),
    // Booking a start un-parks; editing session length/trigger alone must not
    // silently drop the review date.
    ...(input.startAt ? { parkedUntil: null, parkReason: null } : {}),
  });
  // (Re)arm the booked-start prompt for the new time; cancel stale pending ones.
  ctx.db.$client.prepare("UPDATE start_prompts SET state='rescheduled' WHERE task_id=? AND state IN ('pending','prompted')").run(taskId);
  if (plan.startAt) {
    ctx.db.$client.prepare(
      `INSERT INTO start_prompts(id, task_id, scheduled_for, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(task_id, scheduled_for) DO UPDATE SET state='pending', prompt_count=0, last_prompt_at=NULL`,
    ).run(uid("sp"), taskId, plan.startAt, nowIso());
  }
  return plan;
}

/**
 * Deterministic <2-minute first step (works with no AI/keys). AI breakdown can
 * refine it in the UI, but starting never waits on a model.
 */
export function firstStepFor(title: string): string {
  const t = title.trim().replace(/\s+/g, " ");
  const lower = t.toLowerCase();
  const rules: [RegExp, string][] = [
    [/\b(email|mail|message|reply|write to|send)\b/, "Open the message thread and write the first line — a bad draft counts."],
    [/\b(call|phone|ring)\b/, "Open the contact and put your finger on the call button. That's the whole step."],
    [/\b(fix|bug|debug|error|broken)\b/, "Reproduce it once and write down exactly what happens. Nothing more."],
    [/\b(build|make|create|add|implement|code)\b/, "Open the project and create the empty file / branch for it."],
    [/\b(read|study|learn|review)\b/, "Open it and read only the first page / first five minutes."],
    [/\b(clean|tidy|organise|organize|sort)\b/, "Set a 2-minute timer and clear one small surface."],
    [/\b(pay|bill|invoice|transfer)\b/, "Open the banking/payment app and find the amount. Don't pay yet."],
    [/\b(book|schedule|appointment|reserve)\b/, "Open the booking page and check the first available slot."],
    [/\b(buy|order|shop)\b/, "Open the store page and put the item in the cart. Decide after."],
    [/\b(write|draft|document|report|post)\b/, "Open a blank doc and write one bad sentence."],
    [/\b(exercise|workout|run|walk|gym)\b/, "Put your shoes on and step outside. You can stop after that."],
    [/\b(pray|quran|read quran)\b/, "Open the app/book to the page and read one ayah."],
  ];
  for (const [re, step] of rules) if (re.test(lower)) return step;
  return `Open whatever "${t.slice(0, 60)}" needs and do the smallest visible piece for 2 minutes.`;
}

/** Start-now: first step + a booked focus session starting immediately. */
export function startNow(ctx: AppContext, taskId: string, minutes?: number) {
  const task = ctx.tasks.get(taskId);
  const plan = getPlan(ctx, taskId);
  const firstStep = plan.firstStep || firstStepFor(task.title);
  const session = startSession(ctx, taskId, minutes ?? plan.sessionMinutes);
  upsertPlan(ctx, taskId, { firstStep });
  return { firstStep, stopNote: plan.stopNote, session, plan: getPlan(ctx, taskId) };
}

/** Begin a focus session (active row; check-in closes it and earns scroll time). */
export function startSession(ctx: AppContext, taskId: string, minutes: number) {
  const task = ctx.tasks.get(taskId);
  if (task.status === "done" || task.status === "cancelled") throw new ValidationError("That task is already finished — reopen it before starting a session.");
  if (!SESSION_LENGTHS.includes(minutes as never)) throw new ValidationError(`Session length must be one of ${SESSION_LENGTHS.join(", ")} minutes`);
  // One active session per task: a second Start supersedes the first instead
  // of stacking check-ins (and earned minutes) for the same work.
  ctx.db.$client.prepare(
    "UPDATE focus_sessions SET state='superseded', ended_at=? WHERE task_id=? AND state='active'",
  ).run(nowIso(), taskId);
  const now = new Date();
  const id = uid("foc");
  ctx.db.$client.prepare(
    `INSERT INTO focus_sessions(id, task_id, title, minutes, started_at, ended_at, completed, state)
     VALUES (?, ?, ?, ?, ?, ?, 0, 'active')`,
  ).run(id, taskId, task.title.slice(0, 200), minutes, now.toISOString(),
    new Date(now.getTime() + minutes * 60_000).toISOString());
  ctx.db.$client.prepare(
    "UPDATE start_prompts SET state='started' WHERE task_id=? AND state IN ('pending','prompted')",
  ).run(taskId);
  return {
    id, taskId, title: task.title, minutes,
    startedAt: now.toISOString(), endsAt: new Date(now.getTime() + minutes * 60_000).toISOString(),
    earnedMinutesAvailable: scrollBalance(ctx),
    hardMode: packSettings(ctx).hardMode,
  };
}

/** End-of-session check-in: done / partial / stuck + stop note. Earns scroll minutes. */
export function checkIn(ctx: AppContext, sessionId: string, outcome: "done" | "partial" | "stuck", stopNote?: string) {
  const s = ctx.db.$client.prepare(
    "SELECT id, task_id AS taskId, title, minutes, state, started_at AS startedAt FROM focus_sessions WHERE id = ?",
  ).get(sessionId) as { id: string; taskId: string | null; title: string; minutes: number; state: string; startedAt: string } | undefined;
  if (!s) throw new ValidationError("Focus session not found");
  if (s.state !== "active") throw new ValidationError("That session was already checked in");
  // Earn on time actually spent (capped at the booked length): checking in
  // after one second must not mint the full session's scroll minutes.
  const elapsedMinutes = Math.min(s.minutes, Math.max(0, (Date.now() - Date.parse(s.startedAt)) / 60_000));
  const earned = outcome === "stuck" ? Math.floor(elapsedMinutes * packSettings(ctx).earnRate / 2)
    : Math.floor(elapsedMinutes * packSettings(ctx).earnRate);
  ctx.db.$client.prepare(
    "UPDATE focus_sessions SET state='done', completed=?, outcome=?, stop_note=?, earned_minutes=?, ended_at=? WHERE id=?",
  ).run(outcome === "done" ? 1 : 0, outcome, stopNote?.slice(0, 300) || null, earned, nowIso(), sessionId);
  if (earned > 0) addScroll(ctx, earned, "focus", s.taskId ?? undefined);
  if (s.taskId && stopNote) upsertPlan(ctx, s.taskId, { stopNote: stopNote.slice(0, 300) });
  return { sessionId, outcome, earnedMinutes: earned, scrollBalance: scrollBalance(ctx) };
}

// ---------------------------------------------------------------- scroll bank
export function scrollBalance(ctx: AppContext): number {
  const r = ctx.db.$client.prepare("SELECT coalesce(sum(delta),0) AS n FROM scroll_ledger").get() as { n: number };
  return Math.max(0, r.n);
}
export function addScroll(ctx: AppContext, delta: number, reason: string, taskId?: string) {
  ctx.db.$client.prepare("INSERT INTO scroll_ledger(id, delta, reason, task_id, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(uid("scr"), Math.trunc(delta), reason, taskId ?? null, nowIso());
  return scrollBalance(ctx);
}
/** Spend earned minutes (shield pass). Never goes negative. */
export function spendScroll(ctx: AppContext, minutes: number, reason = "shield-pass") {
  const spend = Math.min(Math.max(0, Math.trunc(minutes)), scrollBalance(ctx));
  if (spend > 0) addScroll(ctx, -spend, reason);
  return { spent: spend, scrollBalance: scrollBalance(ctx) };
}

// ---------------------------------------------------------------- no naked later
export interface LaterInput {
  choice: LaterChoice;
  reason: string;
  /** Required for reschedule: exact new start (ISO). */
  newStartAt?: string;
  /** Required for park: review date YYYY-MM-DD. */
  reviewDate?: string;
  sessionMinutes?: number;
}

/** Validate a "later" decision. Vague deferral is the thing being killed. */
export function validateLater(input: LaterInput): void {
  if (!input.reason?.trim()) throw new ValidationError("Say why — a reason is required. 'Later' with no reason is how tasks rot.");
  if (input.choice === "reschedule") {
    if (!input.newStartAt || Number.isNaN(Date.parse(input.newStartAt))) {
      throw new ValidationError("Pick an exact new start time — 'later' is not a time.");
    }
    if (Date.parse(input.newStartAt) <= Date.now() - 60_000) throw new ValidationError("That start time is already past. Pick a real one.");
  }
  if (input.sessionMinutes !== undefined && !SESSION_LENGTHS.includes(input.sessionMinutes as never)) {
    throw new ValidationError(`Session length must be one of ${SESSION_LENGTHS.join(", ")} minutes`);
  }
  if (input.choice === "park") {
    if (!input.reviewDate || !/^\d{4}-\d{2}-\d{2}$/.test(input.reviewDate) ||
        new Date(`${input.reviewDate}T00:00:00Z`).toISOString().slice(0, 10) !== input.reviewDate) {
      throw new ValidationError("Parking needs a real review date — when will you look at it again?");
    }
  }
}

/**
 * The only sanctioned "later": reschedule to an exact start, shrink to a
 * 2-minute first step (and start it), park with a review date, or drop it.
 * Every choice is recorded as snooze debt with its reason.
 */
export async function later(ctx: AppContext, taskId: string, input: LaterInput) {
  validateLater(input);
  const task = ctx.tasks.get(taskId);
  const plan = getPlan(ctx, taskId);
  const snoozeCount = plan.snoozeCount + 1;
  // Debt is recorded only after the choice actually applies (below), so a
  // rejected/failed later never counts.

  let session: ReturnType<typeof startSession> | undefined;
  let firstStep: string | undefined;
  if (input.choice === "reschedule") {
    upsertPlan(ctx, taskId, { snoozeCount });
    setPlan(ctx, taskId, { startAt: input.newStartAt!, sessionMinutes: input.sessionMinutes });
  } else if (input.choice === "shrink") {
    firstStep = plan.firstStep || firstStepFor(task.title);
    upsertPlan(ctx, taskId, { snoozeCount, firstStep });
    session = startSession(ctx, taskId, 5);
  } else if (input.choice === "park") {
    upsertPlan(ctx, taskId, { snoozeCount, parkedUntil: input.reviewDate!, parkReason: input.reason.trim().slice(0, 300), startAt: null });
    ctx.db.$client.prepare("UPDATE start_prompts SET state='rescheduled' WHERE task_id=? AND state IN ('pending','prompted')").run(taskId);
    await ctx.tasks.update(taskId, { status: "backlog" });
  } else {
    upsertPlan(ctx, taskId, { snoozeCount, startAt: null });
    ctx.db.$client.prepare("UPDATE start_prompts SET state='rescheduled' WHERE task_id=? AND state IN ('pending','prompted')").run(taskId);
    await ctx.tasks.update(taskId, { status: "cancelled" });
  }
  ctx.db.$client.prepare(
    "INSERT INTO snooze_events(id, task_id, reason, choice, new_start_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(uid("snz"), taskId, input.reason.trim().slice(0, 300), input.choice, input.newStartAt ?? null, nowIso());
  const next = getPlan(ctx, taskId);
  return {
    plan: next, firstStep, session,
    decisionDue: next.decisionDue,
    message: next.decisionDue
      ? `That's ${next.snoozeCount} deferrals on this one. Time for a real decision: split it, book a start, park it with a date, or drop it.`
      : undefined,
  };
}

/** Snooze history for a task (debt detail). */
export function snoozeHistory(ctx: AppContext, taskId: string) {
  return ctx.db.$client.prepare(
    "SELECT reason, choice, new_start_at AS newStartAt, created_at AS createdAt FROM snooze_events WHERE task_id=? ORDER BY created_at DESC LIMIT 20",
  ).all(taskId);
}

// ---------------------------------------------------------------- booked starts
export interface DuePrompt { promptId: string; taskId: string; title: string; scheduledFor: string; promptCount: number; triggerText: string | null; firstStep: string | null; sessionMinutes: number }

/**
 * Booked starts that should prompt now, plus ignored prompts due an escalation
 * re-prompt. Respects quiet hours and the pack on/off setting. Caller sends
 * the message, then calls markPrompted().
 */
export function dueStartPrompts(ctx: AppContext, now = new Date()): DuePrompt[] {
  const cfg = packSettings(ctx);
  if (!cfg.enabled) return [];
  if (inQuietHours(ctx.settings.get("quietHours"), ctx.config.TIMEZONE, now)) return [];
  const rows = ctx.db.$client.prepare(
    `SELECT sp.id AS promptId, sp.task_id AS taskId, sp.scheduled_for AS scheduledFor,
            sp.prompt_count AS promptCount, sp.last_prompt_at AS lastPromptAt, sp.state
     FROM start_prompts sp WHERE sp.state IN ('pending','prompted') AND sp.scheduled_for <= ?
     ORDER BY sp.scheduled_for LIMIT 20`,
  ).all(now.toISOString()) as unknown as { promptId: string; taskId: string; scheduledFor: string; promptCount: number; lastPromptAt: string | null; state: string }[];
  const out: DuePrompt[] = [];
  for (const r of rows) {
    if (r.state === "prompted" && r.lastPromptAt &&
        now.getTime() - Date.parse(r.lastPromptAt) < cfg.escalationMinutes * 60_000) continue;
    // Give up after 4 prompts: mark missed so it surfaces in review instead of nagging forever.
    if (r.promptCount >= 4) {
      ctx.db.$client.prepare("UPDATE start_prompts SET state='missed' WHERE id=?").run(r.promptId);
      continue;
    }
    let task;
    try { task = ctx.tasks.get(r.taskId); } catch { continue; }
    if (task.status === "done" || task.status === "cancelled") {
      ctx.db.$client.prepare("UPDATE start_prompts SET state='missed' WHERE id=?").run(r.promptId);
      continue;
    }
    const plan = getPlan(ctx, r.taskId);
    out.push({
      promptId: r.promptId, taskId: r.taskId, title: task.title, scheduledFor: r.scheduledFor,
      promptCount: r.promptCount, triggerText: plan.triggerText,
      firstStep: plan.firstStep || firstStepFor(task.title), sessionMinutes: plan.sessionMinutes,
    });
  }
  return out;
}

export function markPrompted(ctx: AppContext, promptId: string) {
  ctx.db.$client.prepare(
    "UPDATE start_prompts SET state='prompted', prompt_count=prompt_count+1, last_prompt_at=? WHERE id=?",
  ).run(nowIso(), promptId);
}

/** Active sessions whose time is up and that still need a check-in prompt. */
export function dueCheckins(ctx: AppContext, now = new Date()) {
  if (!packSettings(ctx).enabled) return [];
  if (inQuietHours(ctx.settings.get("quietHours"), ctx.config.TIMEZONE, now)) return [];
  return ctx.db.$client.prepare(
    `SELECT id, task_id AS taskId, title, minutes, ended_at AS endsAt FROM focus_sessions
     WHERE state='active' AND ended_at <= ? AND checkin_prompted_at IS NULL ORDER BY ended_at LIMIT 10`,
  ).all(now.toISOString()) as { id: string; taskId: string | null; title: string; minutes: number; endsAt: string }[];
}
export function markCheckinPrompted(ctx: AppContext, sessionId: string) {
  ctx.db.$client.prepare("UPDATE focus_sessions SET checkin_prompted_at=? WHERE id=?").run(nowIso(), sessionId);
}

// ---------------------------------------------------------------- shield log
export interface ShieldAttemptInput { packageName: string; appLabel?: string; label?: string; action: string; taskTitle?: string; earnedSpent?: number; attemptedAt?: string; at?: string }
// Native shield action names (ShieldStore.java) + hyphenated aliases.
const SHIELD_ACTIONS = new Set(["paused", "back_to_task", "opened_earned", "opened_intention", "hard_blocked", "emergency_exit",
  "back-to-task", "opened-anyway", "hard-blocked", "emergency-exit"]);

export function recordShieldAttempts(ctx: AppContext, attempts: ShieldAttemptInput[]) {
  let spent = 0;
  for (const a of attempts.slice(0, 200)) {
    if (!a.packageName || !SHIELD_ACTIONS.has(a.action)) continue;
    ctx.db.$client.prepare(
      `INSERT OR IGNORE INTO shield_attempts(id, package_name, app_label, action, task_title, earned_spent, attempted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(uid("att"), a.packageName.slice(0, 200), (a.appLabel ?? a.label)?.slice(0, 100) ?? null, a.action,
      a.taskTitle?.slice(0, 200) ?? null, Math.max(0, Math.trunc(a.earnedSpent ?? 0)),
      (a.attemptedAt ?? a.at) && !Number.isNaN(Date.parse((a.attemptedAt ?? a.at)!)) ? (a.attemptedAt ?? a.at)! : nowIso());
    spent += Math.max(0, Math.trunc(a.earnedSpent ?? 0));
  }
  // The phone already deducted locally; reconcile the server bank (never negative).
  if (spent > 0) spendScroll(ctx, spent);
  return shieldStatus(ctx);
}

export function shieldStatus(ctx: AppContext) {
  const today = todayInTz(ctx.config.TIMEZONE);
  // attempted_at is a UTC instant; "today" is the owner's local day, so count
  // in JS with the timezone conversion instead of slicing the UTC date.
  const todays = (ctx.db.$client.prepare(
    "SELECT package_name AS packageName, app_label AS label, action, attempted_at AS attemptedAt FROM shield_attempts ORDER BY attempted_at DESC LIMIT 500",
  ).all() as { packageName: string; label: string | null; action: string; attemptedAt: string }[])
    .filter((a) => todayInTz(ctx.config.TIMEZONE, new Date(a.attemptedAt)) === today);
  const attemptsToday = { n: todays.length };
  const byAppMap = new Map<string, { packageName: string; label: string; attempts: number; opened: number }>();
  for (const a of todays) {
    const row = byAppMap.get(a.packageName) ?? { packageName: a.packageName, label: a.label ?? a.packageName, attempts: 0, opened: 0 };
    row.attempts++;
    if (["opened-anyway", "opened_earned", "opened_intention"].includes(a.action)) row.opened++;
    byAppMap.set(a.packageName, row);
  }
  const byApp = [...byAppMap.values()].sort((x, y) => y.attempts - x.attempts).slice(0, 10);
  const recent = ctx.db.$client.prepare(
    `SELECT package_name AS packageName, app_label AS label, action, task_title AS taskTitle,
            earned_spent AS earnedSpent, attempted_at AS attemptedAt
     FROM shield_attempts ORDER BY attempted_at DESC LIMIT 20`,
  ).all();
  const cfg = packSettings(ctx);
  return {
    enabled: cfg.enabled && cfg.shieldEnabled, hardMode: cfg.hardMode,
    scrollBalance: scrollBalance(ctx), attemptsToday: attemptsToday.n, byApp, recent,
  };
}

// ---------------------------------------------------------------- tomorrow preview
/** What tomorrow inherits: booked starts, snooze debt, overdue, shield attempts. */
export function tomorrowPreview(ctx: AppContext) {
  const today = todayInTz(ctx.config.TIMEZONE);
  const tomorrow = addDays(today, 1);
  const open = listTasks(ctx.db, { limit: 2000 })
    .filter((t) => t.status !== "done" && t.status !== "cancelled" && !t.parentTaskId);
  const byId = new Map(open.map((t) => [t.id, t]));
  const plans = ctx.db.$client.prepare(
    "SELECT task_id AS taskId, start_at AS startAt, session_minutes AS sessionMinutes, trigger_text AS triggerText, snooze_count AS snoozeCount, parked_until AS parkedUntil FROM task_plans",
  ).all() as { taskId: string; startAt: string | null; sessionMinutes: number; triggerText: string | null; snoozeCount: number; parkedUntil: string | null }[];
  const threshold = packSettings(ctx).snoozeThreshold;
  const bookedStarts = plans
    .filter((p) => {
      if (!p.startAt || !byId.has(p.taskId)) return false;
      const day = todayInTz(ctx.config.TIMEZONE, new Date(p.startAt));
      return day >= today && day <= tomorrow;
    })
    .sort((a, b) => a.startAt!.localeCompare(b.startAt!))
    .map((p) => ({ taskId: p.taskId, title: byId.get(p.taskId)!.title, startAt: p.startAt, sessionMinutes: p.sessionMinutes, triggerText: p.triggerText }));
  const snoozeDebt = plans
    .filter((p) => p.snoozeCount > 0 && byId.has(p.taskId))
    .sort((a, b) => b.snoozeCount - a.snoozeCount)
    .map((p) => ({ taskId: p.taskId, title: byId.get(p.taskId)!.title, snoozeCount: p.snoozeCount, decisionDue: p.snoozeCount >= threshold }));
  const parkedDue = plans
    .filter((p) => p.parkedUntil && p.parkedUntil <= tomorrow && byId.has(p.taskId))
    .map((p) => ({ taskId: p.taskId, title: byId.get(p.taskId)!.title, parkedUntil: p.parkedUntil }));
  return {
    today, tomorrow, bookedStarts, snoozeDebt, parkedDue,
    overdue: open.filter((t) => t.dueDate && t.dueDate < today)
      .map((t) => ({ id: t.id, title: t.title, dueDate: t.dueDate })),
    dueTomorrow: open.filter((t) => t.dueDate === tomorrow)
      .map((t) => ({ id: t.id, title: t.title, dueTime: t.dueTime })),
    shield: shieldStatus(ctx),
    scrollBalance: scrollBalance(ctx),
  };
}

/** Pack overview for the Focus screen: plans, debt, balance, active session. */
export function packOverview(ctx: AppContext) {
  const preview = tomorrowPreview(ctx);
  const active = ctx.db.$client.prepare(
    "SELECT id, task_id AS taskId, title, minutes, started_at AS startedAt, ended_at AS endsAt FROM focus_sessions WHERE state='active' ORDER BY started_at DESC LIMIT 1",
  ).get() ?? null;
  return { settings: packSettings(ctx), ...preview, activeSession: active };
}
