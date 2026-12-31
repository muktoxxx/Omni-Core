import { and, desc, eq, gte, inArray, isNull, like, lte, or, sql } from "drizzle-orm";
import type { DB } from "../db/client.js";
import { noteLinks, notes, projectPeople, projects, remindersLog, tasks, type Remark, type Task, type TaskStatus } from "../db/schema.js";
import { evaluateNag, intervalFor, nagStateOf, type NagConfig, type NagState } from "../nag/engine.js";
import { parseQuickAdd, splitTaskList, type KnownProject } from "../markdown/tasks.js";
import { addDays, todayInTz, zonedToInstant } from "../util/time.js";
import { applyTaskOrder } from "./orders.js";
import { followUpDue, parseFollowUp } from "./followup.js";
import { mergeLocationValues } from "./people.js";
import { parseTopicMeta, TOPIC_LABELS, type TopicLabel } from "./topic.js";
import { parseProjectUpdates } from "./updates.js";
import { parseQuoteNos } from "./workinfo.js";

/**
 * Read models for the web app and Mini App. Everything the UI shows about a task is computed
 * here so both clients (and the bot) stay consistent.
 */

const OPEN: TaskStatus[] = ["backlog", "ready", "in_progress", "blocked"];

export interface NagInfo {
  state: NagState;
  /** Instant the task became due (date + time, or the default due time). */
  dueAt: string;
  /** When the next reminder goes out (null when silent, e.g. snoozed beyond today). */
  nextAt: string | null;
  intervalMin: number;
  /** Reminders sent since the task became due. */
  sent: number;
  snoozedUntil: string | null;
}

export interface TaskCard extends Task {
  inquiryLocationUrl?: string | null;
  projectTitle: string | null;
  projectSlug: string | null;
  projectArea: "work" | "personal" | null;
  notePath: string | null;
  sub: { done: number; total: number };
  lastRemark: Remark | null;
  nag: NagInfo | null;
}

/** Enrich tasks with project, note, subtask, remark and nag info, in a handful of queries. */
export function toCards(db: DB, rows: Task[], cfg: NagConfig, now = new Date()): TaskCard[] {
  if (!rows.length) return [];
  const ids = rows.map((t) => t.id);
  const projectIds = [...new Set(rows.map((t) => t.projectId).filter(Boolean))] as string[];
  const noteIds = [...new Set(rows.map((t) => t.noteId).filter(Boolean))] as string[];
  const projectMap = new Map(
    (projectIds.length ? db.select().from(projects).where(inArray(projects.id, projectIds)).all() : []).map((p) => [p.id, p]),
  );
  const noteMap = new Map(
    (noteIds.length ? db.select({ id: notes.id, path: notes.path }).from(notes).where(inArray(notes.id, noteIds)).all() : []).map((n) => [n.id, n.path]),
  );
  const subs = new Map(
    db
      .select({
        parent: tasks.parentTaskId,
        done: sql<number>`sum(case when ${tasks.status} = 'done' then 1 else 0 end)`,
        total: sql<number>`count(*)`,
      })
      .from(tasks)
      .where(inArray(tasks.parentTaskId, ids))
      .groupBy(tasks.parentTaskId)
      .all()
      .map((r) => [r.parent!, { done: Number(r.done), total: Number(r.total) }]),
  );
  const personIds = [...new Set(rows.map((t) => t.inquiryPersonId).filter(Boolean))] as string[];
  const personMap = new Map(
    (personIds.length ? db.select().from(projectPeople).where(inArray(projectPeople.id, personIds)).all() : []).map((x) => [x.id, x]),
  );
  const logs = new Map<string, Date[]>();
  for (const r of db.select({ taskId: remindersLog.taskId, sentAt: remindersLog.sentAt }).from(remindersLog).where(inArray(remindersLog.taskId, ids)).all()) {
    const arr = logs.get(r.taskId) ?? [];
    arr.push(new Date(r.sentAt));
    logs.set(r.taskId, arr);
  }

  return rows.map((t) => {
    const sub = subs.get(t.id) ?? { done: 0, total: 0 };
    const sent = logs.get(t.id) ?? [];
    const last = sent.reduce<Date | null>((a, b) => (!a || b > a ? b : a), null);
    const p = t.projectId ? projectMap.get(t.projectId) : undefined;
    const person = t.inquiryPersonId ? personMap.get(t.inquiryPersonId) : undefined;
    return {
      ...t,
      followUp: parseFollowUp(t.followUp),
      topicMeta: parseTopicMeta(t.topicMeta),
      // Contact details come from project info (## People), resolved here;
      // legacy per-inquiry fields only show until migrated.
      ...(person ? { inquiryContact: person.name, inquiryRole: person.role, inquiryPhone: person.phone } : {}),
      // Location belongs to the project, resolved here for inquiry cards.
      // Promote on read: a URL merged into the label (SQL 0017 multi-value)
      // shows as Open in Maps on cards even before any reindex/project read.
      ...(() => { const loc = p ? mergeLocationValues({ label: p.locationLabel, url: p.locationUrl }, []) : null;
        return loc && (loc.label || loc.url) ? { inquiryLocation: loc.label, inquiryLocationUrl: loc.url } : { inquiryLocationUrl: null }; })(),
      projectTitle: p?.title ?? null,
      projectSlug: p?.slug ?? null,
      projectArea: p?.area ?? null,
      notePath: t.noteId ? (noteMap.get(t.noteId) ?? null) : null,
      sub,
      lastRemark: t.remarks.at(-1) ?? null,
      nag: nagInfo(t, sub, last, sent, cfg, now),
    };
  });
}

function nagInfo(t: Task, sub: { done: number; total: number }, last: Date | null, sent: Date[], cfg: NagConfig, now: Date): NagInfo | null {
  if (!t.dueDate || !["ready", "in_progress", "blocked"].includes(t.status)) return null;
  const dueAt = zonedToInstant(t.dueDate, t.dueTime ?? cfg.defaultDueTime, cfg.timeZone);
  const state = nagStateOf(t, sub);
  const d = evaluateNag(t, sub, last, now, cfg);
  return {
    state,
    dueAt: dueAt.toISOString(),
    nextAt: d ? d.nextAt.toISOString() : dueAt > now ? dueAt.toISOString() : null,
    intervalMin: intervalFor(t, state, cfg),
    sent: sent.filter((s) => s >= dueAt).length,
    snoozedUntil: t.snoozedUntil,
  };
}

export interface TodayBoard {
  date: string;
  dailyNotePath: string;
  /** Overdue, blocked, partially done past due, or rolled over: what the nag engine is chasing. */
  attention: TaskCard[];
  /** Due later today. */
  later: TaskCard[];
  pinned: TaskCard[];
  done: TaskCard[];
  counts: { open: number; done: number };
}

export function todayBoard(db: DB, cfg: NagConfig, now = new Date()): TodayBoard {
  const today = todayInTz(cfg.timeZone, now);
  const open = db
    .select()
    .from(tasks)
    .where(and(inArray(tasks.status, OPEN), or(lte(tasks.dueDate, today), eq(tasks.pinned, true), sql`${tasks.followUp} is not null`)))
    .all()
    // Follow-up rows only join the board once actually due (or dated/pinned as before).
    .filter((t) =>
      (t.dueDate !== null && t.dueDate <= today) || t.pinned ||
      followUpDue(parseFollowUp(t.followUp), t.remarks.at(-1)?.at, now));
  const doneRows = db
    .select()
    .from(tasks)
    .where(and(eq(tasks.kind, "task"), eq(tasks.status, "done"), sql`substr(${tasks.completedAt}, 1, 10) >= ${addDays(today, -1)}`))
    .all()
    .filter((t) => !t.parentTaskId && t.completedAt && todayInTz(cfg.timeZone, new Date(t.completedAt)) === today);
  const cards = toCards(db, open, cfg, now);
  const urgency = (c: TaskCard) =>
    (c.priority - 1) * 10 - Math.min(c.rolloverCount, 5) * 3 - (c.nag?.sent ?? 0) + (c.status === "blocked" ? 2 : 0);
  const attention: TaskCard[] = [];
  const later: TaskCard[] = [];
  const pinned: TaskCard[] = [];
  for (const c of cards) {
    // A due follow-up needs attention even with no due date (or a future one).
    if (followUpDue(c.followUp, c.lastRemark?.at, now)) { attention.push(c); continue; }
    const dueToday = c.dueDate && c.dueDate <= today;
    if (!dueToday) pinned.push(c);
    else if (c.status === "blocked" || c.rolloverCount > 0 || (c.nag && new Date(c.nag.dueAt) <= now)) attention.push(c);
    else later.push(c);
  }
  attention.sort((a, b) => urgency(a) - urgency(b));
  later.sort((a, b) => (a.nag?.dueAt ?? "").localeCompare(b.nag?.dueAt ?? "") || a.priority - b.priority);
  const orderedAttention = applyTaskOrder(db, "today:attention", attention);
  const orderedLater = applyTaskOrder(db, "today:later", later);
  const orderedPinned = applyTaskOrder(db, "today:pinned", pinned);
  const done = toCards(db, doneRows, cfg, now).sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""));
  return {
    date: today,
    dailyNotePath: `daily/${today}.md`,
    attention: orderedAttention,
    later: orderedLater,
    pinned: orderedPinned,
    done,
    counts: { open: attention.length + later.length + pinned.length, done: done.length },
  };
}

export function upcoming(db: DB, cfg: NagConfig, days = 14, now = new Date()) {
  const today = todayInTz(cfg.timeZone, now);
  const rows = db
    .select()
    .from(tasks)
    .where(and(inArray(tasks.status, OPEN), sql`${tasks.dueDate} > ${today}`, lte(tasks.dueDate, addDays(today, days))))
    .all();
  const cards = toCards(db, rows, cfg, now);
  const byDate = new Map<string, TaskCard[]>();
  for (const c of cards) {
    const arr = byDate.get(c.dueDate!) ?? [];
    arr.push(c);
    byDate.set(c.dueDate!, arr);
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, list]) => ({ date, tasks: applyTaskOrder(db, `upcoming:${date}`, list.sort((a, b) => (a.dueTime ?? "99").localeCompare(b.dueTime ?? "99") || a.priority - b.priority)) }));
}

/** Open tasks with no date, plus notes in inbox/. */
export function inbox(db: DB, cfg: NagConfig, now = new Date()) {
  const rows = db
    .select()
    .from(tasks)
    .where(and(inArray(tasks.status, ["backlog", "ready", "in_progress", "blocked"]), isNull(tasks.dueDate), isNull(tasks.parentTaskId), eq(tasks.kind, "task")))
    .orderBy(tasks.priority)
    .limit(300)
    .all();
  const inboxNotes = db
    .select({ id: notes.id, title: notes.title, path: notes.path, updatedAt: notes.updatedAt })
    .from(notes)
    .where(like(notes.path, "inbox/%"))
    .orderBy(desc(notes.updatedAt))
    .all();
  return { tasks: applyTaskOrder(db, "inbox", toCards(db, rows, cfg, now)), notes: inboxNotes };
}

/** All inquiries across projects, grouped by project (no-project last). Open first, then answered records. */
export function inquiries(db: DB, cfg: NagConfig, now = new Date()) {
  const rows = db.select().from(tasks)
    .where(and(eq(tasks.kind, "inquiry"), isNull(tasks.parentTaskId)))
    .limit(1000).all();
  const cards = toCards(db, rows, cfg, now);
  const open = cards.filter((c) => c.status !== "done" && c.status !== "cancelled")
    .sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.priority - b.priority || a.title.localeCompare(b.title));
  const answered = cards.filter((c) => c.status === "done")
    .sort((a, b) => (b.inquiryAnsweredAt ?? b.completedAt ?? "").localeCompare(a.inquiryAnsweredAt ?? a.completedAt ?? ""));
  const groups = new Map<string, { projectTitle: string | null; projectSlug: string | null; projectArea: "work" | "personal" | null; open: TaskCard[]; answered: TaskCard[] }>();
  const put = (c: TaskCard, key: "open" | "answered") => {
    const k = c.projectSlug ?? "";
    if (!groups.has(k)) groups.set(k, { projectTitle: c.projectTitle, projectSlug: c.projectSlug, projectArea: c.projectArea, open: [], answered: [] });
    groups.get(k)![key].push(c);
  };
  open.forEach((c) => put(c, "open"));
  answered.forEach((c) => put(c, "answered"));
  return {
    // Work projects first, then Personal, no-project last; title inside each.
    groups: [...groups.values()].sort((a, b) =>
      (a.projectArea === "work" ? 0 : a.projectArea === "personal" ? 1 : 2) - (b.projectArea === "work" ? 0 : b.projectArea === "personal" ? 1 : 2)
      || (a.projectTitle ?? "\uffff").localeCompare(b.projectTitle ?? "\uffff")),
    counts: { open: open.length, answered: answered.length },
  };
}

export function board(db: DB, cfg: NagConfig, now = new Date()) {
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const rows = db
    .select()
    .from(tasks)
    .where(and(isNull(tasks.parentTaskId), eq(tasks.kind, "task"), or(inArray(tasks.status, OPEN), and(eq(tasks.status, "done"), gte(tasks.completedAt, weekAgo)))))
    .limit(1000)
    .all();
  const cards = toCards(db, rows, cfg, now);
  const cols: Record<"backlog" | "ready" | "in_progress" | "blocked" | "done", TaskCard[]> = {
    backlog: [],
    ready: [],
    in_progress: [],
    blocked: [],
    done: [],
  };
  for (const c of cards) if (c.status in cols) cols[c.status as keyof typeof cols].push(c);
  for (const [status, list] of Object.entries(cols)) {
    list.sort((a, b) => a.priority - b.priority || (a.dueDate ?? "9").localeCompare(b.dueDate ?? "9"));
    cols[status as keyof typeof cols] = applyTaskOrder(db, `board:${status}`, list);
  }
  return cols;
}

export function taskDetail(db: DB, id: string, cfg: NagConfig, now = new Date()) {
  const t = db.select().from(tasks).where(eq(tasks.id, id)).get();
  if (!t) return null;
  const [card] = toCards(db, [t], cfg, now);
  const children = toCards(db, db.select().from(tasks).where(eq(tasks.parentTaskId, id)).orderBy(tasks.ordinal).all(), cfg, now);
  const reminders = db
    .select({ sentAt: remindersLog.sentAt, state: remindersLog.stateSent, ackAt: remindersLog.ackAt, channel: remindersLog.channel })
    .from(remindersLog)
    .where(eq(remindersLog.taskId, id))
    .orderBy(desc(remindersLog.sentAt))
    .limit(50)
    .all();
  // collapse multi-chat sends of the same tick into one entry
  const seen = new Set<string>();
  const history = reminders.filter((r) => (seen.has(r.sentAt) ? false : (seen.add(r.sentAt), true)));
  const parent = t.parentTaskId ? db.select({ id: tasks.id, title: tasks.title }).from(tasks).where(eq(tasks.id, t.parentTaskId)).get() : null;
  return { ...card!, children, reminders: history, parent: parent ?? null, sourceLine: t.lineNumber != null ? t.lineNumber + 1 : null, rawLine: t.rawLine };
}

export function projectStats(db: DB, cfg: NagConfig, now = new Date()) {
  const today = todayInTz(cfg.timeZone, now);
  const rows = db
    .select({
      id: projects.id,
      title: projects.title,
      slug: projects.slug,
      status: projects.status,
      area: projects.area,
      locationLabel: projects.locationLabel,
      workType: projects.workType,
      quoteNo: projects.quoteNo,
      followUp: projects.followUp,
      locationUrl: projects.locationUrl,
      total: sql<number>`count(${tasks.id}) filter (where ${tasks.kind} = 'task' and ${tasks.status} != 'cancelled')`,
      done: sql<number>`count(${tasks.id}) filter (where ${tasks.kind} = 'task' and ${tasks.status} = 'done')`,
      blocked: sql<number>`count(${tasks.id}) filter (where ${tasks.kind} = 'task' and ${tasks.status} = 'blocked')`,
      overdue: sql<number>`count(${tasks.id}) filter (where ${tasks.kind} = 'task' and ${tasks.status} in ('backlog','ready','in_progress','blocked') and ${tasks.dueDate} < ${today})`,
      dueToday: sql<number>`count(${tasks.id}) filter (where ${tasks.kind} = 'task' and ${tasks.status} in ('backlog','ready','in_progress','blocked') and ${tasks.dueDate} = ${today})`,
      inquiries: sql<number>`count(${tasks.id}) filter (where ${tasks.kind} = 'inquiry' and ${tasks.status} in ('backlog','ready','in_progress','blocked'))`,
    })
    .from(projects)
    .leftJoin(tasks, eq(tasks.projectId, projects.id))
    .groupBy(projects.id)
    .orderBy(sql`${projects.sortOrder} is null`, projects.sortOrder, projects.title)
    .all();
  const peopleByProject = new Map<string, { name: string; role: string | null }[]>();
  for (const person of db.select({ projectId: projectPeople.projectId, name: projectPeople.name, role: projectPeople.role }).from(projectPeople).all()) {
    const arr = peopleByProject.get(person.projectId) ?? [];
    arr.push({ name: person.name, role: person.role });
    peopleByProject.set(person.projectId, arr);
  }
  return rows.map((r) => {
    const total = Number(r.total), done = Number(r.done);
    const loc = mergeLocationValues({ label: r.locationLabel, url: r.locationUrl }, []); // promote merged-label URL on read
    return { ...r, quoteNos: parseQuoteNos(r.quoteNo), followUp: parseFollowUp(r.followUp), locationLabel: loc.label, locationUrl: loc.url, total, done, blocked: Number(r.blocked), overdue: Number(r.overdue), dueToday: Number(r.dueToday), inquiryCount: Number(r.inquiries), people: peopleByProject.get(r.id) ?? [], percent: total ? Math.round((done / total) * 100) : 0 };
  });
}

export interface WorkDashboardProject {
  id: string;
  title: string;
  slug: string;
  workType: string | null;
  quoteNo: string | null;
  /** Every quote in the field (list/range expanded) — one link each. */
  quoteNos: string[];
  total: number;
  open: number;
  done: number;
  overdue: number;
  /** Open topics by label (done topics are in `labels`, not here). */
  waitingClient: number;
  waitingMaterial: number;
  waiting: number;
  blocked: number;
  /** Label counts over all non-cancelled topics, done included. */
  labels: Record<TopicLabel, number>;
  /** Open work with no remark/update (or topic/creation activity) for 7+ days. */
  stale: boolean;
  lastActivity: string | null;
  /** Task follow-ups due now, plus the project follow-up when due. */
  followupsDue: number;
  /** Sum of topic costs (non-cancelled topics). */
  costTotal: number;
}

export interface WorkDashboard {
  date: string;
  generatedAt: string;
  projects: WorkDashboardProject[];
  totals: {
    projects: number;
    open: number;
    done: number;
    overdue: number;
    waitingClient: number;
    waitingMaterial: number;
    waiting: number;
    blocked: number;
    stale: number;
    followupsDue: number;
    costTotal: number;
  };
}

/**
 * Work dashboard: one aggregate row per Work project — stale (open,
 * nothing said for 7 days), waiting/blocked topic labels, overdue,
 * follow-ups due, topic cost total, quote/work-type, last activity —
 * plus totals. Attention order: stale first, then follow-ups due,
 * overdue, waiting, oldest activity.
 */
export function workDashboard(db: DB, cfg: NagConfig, now = new Date()): WorkDashboard {
  const today = todayInTz(cfg.timeZone, now);
  const staleBefore = now.getTime() - 7 * 86_400_000;
  const work = db.select().from(projects).where(eq(projects.area, "work"))
    .orderBy(sql`${projects.sortOrder} is null`, projects.sortOrder, projects.title).all();
  const ids = work.map((p) => p.id);
  const rows = ids.length ? db.select().from(tasks).where(inArray(tasks.projectId, ids)).all() : [];
  const byProject = new Map<string, Task[]>();
  for (const t of rows) {
    const arr = byProject.get(t.projectId!) ?? [];
    arr.push(t);
    byProject.set(t.projectId!, arr);
  }
  // Project Updates live in the project note; the indexed note content is in DB.
  const noteByPath = new Map(
    (work.length
      ? db.select({ path: notes.path, content: notes.content }).from(notes)
          .where(inArray(notes.path, work.map((p) => `projects/${p.slug}.md`))).all()
      : []).map((n) => [n.path, n.content]),
  );
  const round2 = (n: number) => Math.round(n * 100) / 100;

  const list: WorkDashboardProject[] = work.map((p) => {
    const mine = (byProject.get(p.id) ?? []).filter((t) => t.kind === "task" && !t.parentTaskId);
    const live = mine.filter((t) => t.status !== "cancelled");
    const open = live.filter((t) => OPEN.includes(t.status));
    const labels = Object.fromEntries(TOPIC_LABELS.map((l) => [l, 0])) as Record<TopicLabel, number>;
    let waitingClient = 0, waitingMaterial = 0, blocked = 0, costTotal = 0;
    const activity: string[] = [p.createdAt];
    for (const t of live) {
      const meta = parseTopicMeta(t.topicMeta);
      if (meta) {
        labels[meta.label]++;
        if (meta.cost !== null) costTotal += meta.cost;
        activity.push(meta.updatedAt);
        if (OPEN.includes(t.status)) {
          if (meta.label === "waiting_client") waitingClient++;
          else if (meta.label === "waiting_material") waitingMaterial++;
          else if (meta.label === "blocked") blocked++;
        }
      }
      activity.push(t.createdAt);
      if (t.completedAt) activity.push(t.completedAt);
      for (const r of t.remarks) activity.push(r.at);
    }
    const updates = parseProjectUpdates(noteByPath.get(`projects/${p.slug}.md`) ?? "");
    let lastUpdateAt: string | null = null;
    for (const u of updates) {
      const at = u.updatedAt ?? (u.date ? `${u.date}T12:00:00.000Z` : null);
      if (at) { activity.push(at); if (!lastUpdateAt || at > lastUpdateAt) lastUpdateAt = at; }
    }
    const lastActivity = activity.filter((a) => a && !Number.isNaN(Date.parse(a))).sort().at(-1) ?? null;
    const followupsDue =
      open.filter((t) => followUpDue(parseFollowUp(t.followUp), t.remarks.at(-1)?.at, now)).length +
      (followUpDue(parseFollowUp(p.followUp), lastUpdateAt, now) ? 1 : 0);
    return {
      id: p.id,
      title: p.title,
      slug: p.slug,
      workType: p.workType,
      quoteNo: p.quoteNo,
      quoteNos: parseQuoteNos(p.quoteNo),
      total: live.length,
      open: open.length,
      done: live.filter((t) => t.status === "done").length,
      overdue: open.filter((t) => t.dueDate !== null && t.dueDate < today).length,
      waitingClient,
      waitingMaterial,
      waiting: waitingClient + waitingMaterial,
      blocked,
      labels,
      stale: open.length > 0 && (lastActivity === null || Date.parse(lastActivity) < staleBefore),
      lastActivity,
      followupsDue,
      costTotal: round2(costTotal),
    };
  });
  list.sort((a, b) =>
    Number(b.stale) - Number(a.stale) ||
    b.followupsDue - a.followupsDue ||
    b.overdue - a.overdue ||
    b.waiting - a.waiting ||
    (a.lastActivity ?? "").localeCompare(b.lastActivity ?? "") ||
    a.title.localeCompare(b.title));
  const sum = (f: (p: WorkDashboardProject) => number) => list.reduce((n, p) => n + f(p), 0);
  return {
    date: today,
    generatedAt: now.toISOString(),
    projects: list,
    totals: {
      projects: list.length,
      open: sum((p) => p.open),
      done: sum((p) => p.done),
      overdue: sum((p) => p.overdue),
      waitingClient: sum((p) => p.waitingClient),
      waitingMaterial: sum((p) => p.waitingMaterial),
      waiting: sum((p) => p.waiting),
      blocked: sum((p) => p.blocked),
      stale: list.filter((p) => p.stale).length,
      followupsDue: sum((p) => p.followupsDue),
      costTotal: round2(sum((p) => p.costTotal)),
    },
  };
}

export function noteDetail(db: DB, id: string, cfg: NagConfig, now = new Date()) {
  const n = db.select().from(notes).where(eq(notes.id, id)).get();
  if (!n) return null;
  const backlinks = db
    .select({ id: notes.id, title: notes.title, path: notes.path })
    .from(noteLinks)
    .innerJoin(notes, eq(notes.id, noteLinks.sourceNoteId))
    .where(eq(noteLinks.targetNoteId, id))
    .all()
    .filter((b, i, arr) => arr.findIndex((x) => x.id === b.id) === i);
  const outgoing = db
    .select({ title: noteLinks.targetTitle, heading: noteLinks.heading, targetId: noteLinks.targetNoteId })
    .from(noteLinks)
    .where(eq(noteLinks.sourceNoteId, id))
    .all();
  const noteTasks = toCards(db, db.select().from(tasks).where(eq(tasks.noteId, id)).orderBy(tasks.ordinal).all(), cfg, now);
  return { ...n, backlinks, outgoing, tasks: noteTasks };
}

/** Normalise for quote-number matching: "AJ-57323", "aj 57323" and
 *  "aj57323" are the same quote. */
export const normQuote = (v: string | null | undefined) => (v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

export interface ProjectSearchHit {
  id: string; title: string; slug: string; area: "work" | "personal";
  workType: string | null; quoteNo: string | null; quoteNos: string[];
  people: { name: string; role: string | null }[];
  /** Why it matched, for the result subtitle: quote / person / work type. */
  matched: string | null;
}

/** Projects matching a search query: name/slug, work type, quote number
 *  (exact normalised quote ranks first, partial digits still match) and
 *  people name/role. Shared ranking for global search. */
export function searchProjects(db: DB, q: string): ProjectSearchHit[] {
  const clean = q.trim().toLowerCase();
  if (clean.length < 2) return [];
  const nq = normQuote(clean);
  const peopleByProject = new Map<string, { name: string; role: string | null }[]>();
  for (const person of db.select({ projectId: projectPeople.projectId, name: projectPeople.name, role: projectPeople.role }).from(projectPeople).all()) {
    const arr = peopleByProject.get(person.projectId) ?? [];
    arr.push({ name: person.name, role: person.role });
    peopleByProject.set(person.projectId, arr);
  }
  const hits: { hit: ProjectSearchHit; rank: number }[] = [];
  for (const p of db.select().from(projects).all()) {
    const people = peopleByProject.get(p.id) ?? [];
    const quoteNos = parseQuoteNos(p.quoteNo);
    const exactQuote = nq ? quoteNos.find((q) => normQuote(q) === nq) : undefined;
    const partialQuote = nq.length >= 3 ? quoteNos.find((q) => normQuote(q).includes(nq)) : undefined;
    let rank = -1; let matched: string | null = null;
    if (exactQuote) { rank = 0; matched = `Quote ${exactQuote}`; }
    else if (p.title.toLowerCase() === clean) rank = 1;
    else if (p.title.toLowerCase().startsWith(clean)) rank = 2;
    else if (partialQuote) { rank = 3; matched = `Quote ${partialQuote}`; }
    else if (p.title.toLowerCase().includes(clean) || p.slug.includes(clean.replace(/\s+/g, "-"))) rank = 4;
    else if (p.workType?.toLowerCase().includes(clean)) { rank = 5; matched = p.workType; }
    else {
      const person = people.find((x) => x.name.toLowerCase().includes(clean) || x.role?.toLowerCase().includes(clean));
      if (person) { rank = 6; matched = person.role ? `${person.name} · ${person.role}` : person.name; }
    }
    if (rank >= 0) hits.push({ rank, hit: { id: p.id, title: p.title, slug: p.slug, area: p.area, workType: p.workType, quoteNo: p.quoteNo, quoteNos, people, matched } });
  }
  return hits.sort((a, b) => a.rank - b.rank || a.hit.title.localeCompare(b.hit.title)).slice(0, 12).map((x) => x.hit);
}

export function search(db: DB, q: string, cfg: NagConfig, now = new Date()) {
  const clean = q.replace(/[%_\\]/g, "").trim();
  if (clean.length < 2) return { tasks: [], notes: [], projects: [] };
  const pat = `%${clean}%`;
  const taskRows = db.select().from(tasks).where(like(tasks.title, pat)).limit(20).all();
  const noteRows = db
    .select({ id: notes.id, title: notes.title, path: notes.path, content: notes.content })
    .from(notes)
    .where(or(like(notes.title, pat), like(notes.content, pat)))
    .limit(12)
    .all();
  return {
    projects: searchProjects(db, clean),
    tasks: toCards(db, taskRows, cfg, now),
    notes: noteRows.map(({ content, ...n }) => {
      const i = content.toLowerCase().indexOf(clean.toLowerCase());
      const snippet = i >= 0 ? content.slice(Math.max(0, i - 50), i + 80).replace(/\s+/g, " ").replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "") : "";
      return { ...n, snippet };
    }),
  };
}

/** Quick-add preview: what the parser understood (shown as chips while typing). */
export function parsePreview(text: string, timeZone: string, now = new Date(), knownProjects: KnownProject[] = []) {
  const list = splitTaskList(text);
  const m = parseQuickAdd(list.length > 1 ? list[0]! : text, timeZone, now, knownProjects);
  return {
    title: m.title,
    priority: m.priority ?? null,
    dueDate: m.dueDate ?? null,
    dueTime: m.dueTime ?? null,
    recurrence: m.recurrence ?? null,
    project: m.projectSlug ?? null,
    /** Full project name for the preview chip (spaced names stay whole). */
    projectTitle: m.projectTitle ?? knownProjects.find((p) => p.slug === m.projectSlug)?.title ?? null,
    tags: m.tags.filter((t) => !t.startsWith("project/")),
    /** Set when the text is a list: the title of each task that will be added. */
    items: list.length > 1 ? list.map((t) => parseQuickAdd(t, timeZone, now, knownProjects).title) : null,
  };
}
