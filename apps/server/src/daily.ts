/**
 * Daily-use helpers built on the existing task store: agenda (day/week), a focus plan,
 * overdue triage, an evening review, habit streaks and a one-tap export. Read-mostly;
 * the only writes are habit ticks and focus sessions (app state, migration 0005).
 */
import { addDays, listTasks, todayInTz } from "@omnicore/core";
import type { AppContext } from "./context.js";

function open(ctx: AppContext) {
  return listTasks(ctx.db, { limit: 2000 }).filter((t) => t.status !== "done" && t.status !== "cancelled" && !t.parentTaskId);
}
const card = (t: ReturnType<typeof open>[number]) => ({
  id: t.id, title: t.title, status: t.status, priority: t.priority, dueDate: t.dueDate,
  dueTime: t.dueTime, tags: t.tags, pinned: t.pinned, rolloverCount: t.rolloverCount,
});

/** Calendar agenda: the next `days` days, each with its timed and untimed tasks. */
export function agenda(ctx: AppContext, days = 7) {
  const today = todayInTz(ctx.config.TIMEZONE);
  const rows = open(ctx).filter((t) => t.dueDate);
  return {
    today,
    overdue: rows.filter((t) => t.dueDate! < today).sort(byWhen).map(card),
    days: Array.from({ length: days }, (_, i) => {
      const date = addDays(today, i);
      const day = rows.filter((t) => t.dueDate === date).sort(byWhen);
      return { date, timed: day.filter((t) => t.dueTime).map(card), untimed: day.filter((t) => !t.dueTime).map(card) };
    }),
  };
}
const byWhen = (a: { dueDate: string | null; dueTime: string | null; priority: number }, b: typeof a) =>
  `${a.dueDate} ${a.dueTime ?? "99:99"} ${a.priority}`.localeCompare(`${b.dueDate} ${b.dueTime ?? "99:99"} ${b.priority}`);

/** Focus mode / today plan: the few things that matter, in order, with a suggested block. */
export function focusPlan(ctx: AppContext) {
  const today = todayInTz(ctx.config.TIMEZONE);
  const rows = open(ctx);
  const score = (t: (typeof rows)[number]) =>
    (t.pinned ? 100 : 0) + (t.dueDate && t.dueDate < today ? 50 : 0) + (t.dueDate === today ? 40 : 0) +
    (4 - t.priority) * 10 + Math.min(20, t.rolloverCount * 2) + (t.status === "in_progress" ? 15 : 0);
  const ranked = [...rows].sort((a, b) => score(b) - score(a));
  const sessions = ctx.db.$client
    .prepare("SELECT id, task_id AS taskId, title, minutes, started_at AS startedAt, ended_at AS endedAt, completed FROM focus_sessions ORDER BY started_at DESC LIMIT 10")
    .all();
  const todayMinutes = ctx.db.$client
    .prepare("SELECT coalesce(sum(minutes),0) AS n FROM focus_sessions WHERE completed = 1 AND substr(started_at,1,10) = ?")
    .get(today) as { n: number };
  return {
    today,
    top: ranked.slice(0, 3).map((t) => ({ ...card(t), why: why(t, today) })),
    next: ranked.slice(3, 10).map(card),
    focusMinutesToday: todayMinutes.n,
    sessions,
  };
}
function why(t: ReturnType<typeof open>[number], today: string): string {
  if (t.pinned) return "pinned";
  if (t.dueDate && t.dueDate < today) return `overdue since ${t.dueDate}`;
  if (t.dueDate === today) return t.dueTime ? `due today ${t.dueTime}` : "due today";
  if (t.status === "in_progress") return "already started";
  if (t.priority === 1) return "urgent";
  return "highest priority open";
}

export function recordFocus(ctx: AppContext, input: { taskId?: string; title: string; minutes: number; completed: boolean }) {
  const now = new Date();
  const id = `foc-${now.getTime().toString(36)}`;
  ctx.db.$client
    .prepare("INSERT INTO focus_sessions(id, task_id, title, minutes, started_at, ended_at, completed) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(id, input.taskId ?? null, input.title.slice(0, 200), input.minutes,
      new Date(now.getTime() - input.minutes * 60_000).toISOString(), now.toISOString(), input.completed ? 1 : 0);
  return { id, ...focusPlan(ctx) };
}

/** Overdue triage: grouped so a backlog can be cleared in a few taps. */
export function triage(ctx: AppContext) {
  const today = todayInTz(ctx.config.TIMEZONE);
  const rows = open(ctx).filter((t) => t.dueDate && t.dueDate < today).sort(byWhen);
  const age = (t: (typeof rows)[number]) => Math.round((Date.parse(today) - Date.parse(t.dueDate!)) / 86_400_000);
  return {
    today,
    total: rows.length,
    stale: rows.filter((t) => age(t) >= 14).map((t) => ({ ...card(t), ageDays: age(t) })),
    thisWeek: rows.filter((t) => age(t) >= 1 && age(t) < 7).map((t) => ({ ...card(t), ageDays: age(t) })),
    older: rows.filter((t) => age(t) >= 7 && age(t) < 14).map((t) => ({ ...card(t), ageDays: age(t) })),
    suggestions: rows.length
      ? ["Move stale items to Someday or cancel them — a list you trust beats a long one.", "Reschedule this week's items to a real day, not 'tomorrow' again."]
      : ["Nothing overdue. Clean slate."],
  };
}

/** Evening review: done today, still open, tomorrow's first things, habit + focus totals. */
export function dailyReview(ctx: AppContext) {
  const today = todayInTz(ctx.config.TIMEZONE);
  const all = listTasks(ctx.db, { limit: 2000 }).filter((t) => !t.parentTaskId);
  const doneToday = all.filter((t) => t.status === "done" && (t.completedAt ?? "").slice(0, 10) === today);
  const tomorrow = addDays(today, 1);
  return {
    date: today,
    doneToday: doneToday.map(card),
    stillOpen: open(ctx).filter((t) => t.dueDate && t.dueDate <= today).sort(byWhen).map(card),
    tomorrow: open(ctx).filter((t) => t.dueDate === tomorrow).sort(byWhen).map(card),
    habits: listHabits(ctx),
    focusMinutesToday: focusPlan(ctx).focusMinutesToday,
    prompt: doneToday.length
      ? `You finished ${doneToday.length} thing${doneToday.length > 1 ? "s" : ""} today. Anything to log before tomorrow?`
      : "Nothing marked done today — log what actually happened, it still counts.",
  };
}

// ---------------------------------------------------------------- habits
export function listHabits(ctx: AppContext) {
  const today = todayInTz(ctx.config.TIMEZONE);
  const habits = ctx.db.$client.prepare("SELECT id, name, created_at AS createdAt FROM habits WHERE archived = 0 ORDER BY created_at").all() as
    { id: string; name: string; createdAt: string }[];
  return habits.map((h) => {
    const days = (ctx.db.$client.prepare("SELECT day FROM habit_days WHERE habit_id = ? ORDER BY day DESC").all(h.id) as { day: string }[]).map((r) => r.day);
    const set = new Set(days);
    let streak = 0;
    let cursor = set.has(today) ? today : addDays(today, -1);
    while (set.has(cursor)) { streak++; cursor = addDays(cursor, -1); }
    return {
      ...h,
      doneToday: set.has(today),
      streak,
      totalDays: days.length,
      last7: Array.from({ length: 7 }, (_, i) => { const d = addDays(today, i - 6); return { date: d, done: set.has(d) }; }),
    };
  });
}
export function createHabit(ctx: AppContext, name: string) {
  const id = `hab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  ctx.db.$client.prepare("INSERT INTO habits(id, name, created_at) VALUES (?, ?, ?)").run(id, name.slice(0, 80), new Date().toISOString());
  return listHabits(ctx);
}
export function tickHabit(ctx: AppContext, id: string, day?: string) {
  const date = day ?? todayInTz(ctx.config.TIMEZONE);
  const existing = ctx.db.$client.prepare("SELECT day FROM habit_days WHERE habit_id = ? AND day = ?").get(id, date);
  if (existing) ctx.db.$client.prepare("DELETE FROM habit_days WHERE habit_id = ? AND day = ?").run(id, date);
  else ctx.db.$client.prepare("INSERT OR IGNORE INTO habit_days(habit_id, day) VALUES (?, ?)").run(id, date);
  return listHabits(ctx);
}
export function deleteHabit(ctx: AppContext, id: string) {
  ctx.db.$client.prepare("UPDATE habits SET archived = 1 WHERE id = ?").run(id);
  return listHabits(ctx);
}

/** One-tap export: everything as JSON (the vault itself is already plain Markdown files). */
export function exportAll(ctx: AppContext) {
  const q = (sql: string) => ctx.db.$client.prepare(sql).all();
  return {
    exportedAt: new Date().toISOString(),
    timezone: ctx.config.TIMEZONE,
    projects: q("SELECT slug, title, status FROM projects ORDER BY title"),
    tasks: listTasks(ctx.db, { limit: 2000 }).map((t) => ({
      id: t.id, title: t.title, status: t.status, priority: t.priority, dueDate: t.dueDate,
      dueTime: t.dueTime, tags: t.tags, recurrence: t.recurrence, completedAt: t.completedAt,
    })),
    notes: q("SELECT title, path, updated_at AS updatedAt FROM notes ORDER BY path"),
    habits: listHabits(ctx),
    captures: q("SELECT source, transcript, status, created_at AS createdAt FROM captures ORDER BY created_at DESC LIMIT 200"),
    note: "Your notes and tasks themselves are Markdown files in the vault — copy that folder for a full backup. This JSON is a portable snapshot of the index.",
  };
}
