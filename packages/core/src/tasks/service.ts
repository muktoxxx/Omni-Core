import { eq, or, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import type { DB } from "../db/client.js";
import { notes, projectPeople, projects, tasks, type Remark, type Task, type TaskKind, type TaskStatus } from "../db/schema.js";
import { detectEol, splitLines } from "../markdown/parse.js";
import {
  appendAnchor,
  charFromStatus,
  parseQuickAdd,
  splitTaskList,
  parseTaskText,
  removeAnchor,
  removeDoneToken,
  renderTaskLine,
  setDoneToken,
  setLineCheckbox,
  singleLine,
  TASK_LINE_RE,
} from "../markdown/tasks.js";
import { anchorId, sha256, slugify } from "../util/hash.js";
import { isRealDate, isRealTime, localTimeHHMM, todayInTz } from "../util/time.js";
import type { VaultIndexer } from "../vault/indexer.js";
import { nextOccurrence, parseRecurrence } from "./recurrence.js";
import { cleanIdeaText, cleanIdeaTopic, ideaLines, parseIdeas, renderIdeaLine, type ProjectIdea } from "./ideas.js";
import { cleanProjectUpdateText, parseProjectUpdates, projectUpdateLines, renderProjectUpdateLine, type ProjectUpdate } from "./updates.js";
import { cleanVisitLine, cleanVisitText, parseVisits, renderVisitBlock, visitBlocks, type ProjectVisit } from "./visits.js";
import { inferProjectArea, parseProjectArea, setNoteArea, type ProjectArea } from "./area.js";
import { cleanWorkInfoField, parseProjectWorkInfo, setNoteWorkInfo, type ProjectWorkInfo } from "./workinfo.js";
import { followUpDueAt, makeFollowUp, parseFollowUp, snoozeFollowUp, touchFollowUp, type FollowUp, type FollowUpInput } from "./followup.js";
import { labelForTaskStatus, makeTopicMeta, parseTopicMeta, statusForTopicLabel, type TopicMetaInput } from "./topic.js";
import { cleanLocationLabel, cleanLocationUrl, cleanPersonField, hasLocationSection, legacyPersonLocations, LOCATION_HEADING_RE, mergeLocationValues, parsePeople, parseProjectLocation, personLines, renderLocationLine, renderPersonLine, type ProjectLocation, type ProjectPerson } from "./people.js";

export type { ProjectIdea } from "./ideas.js";
export type { ProjectUpdate } from "./updates.js";
export type { ProjectVisit } from "./visits.js";
export type { ProjectLocation, ProjectPerson } from "./people.js";
export type { ProjectWorkInfo } from "./workinfo.js";
export { parseQuoteNos, MAX_QUOTE_NOS } from "./workinfo.js";

export class TaskNotFoundError extends Error {}
/** Bad user input (empty title, impossible date…): the API maps this to 400, not 500. */
export class ValidationError extends Error {}
/** A note was changed on disk since the client loaded it (optimistic concurrency). */
export class NoteConflictError extends Error {
  constructor(readonly currentChecksum: string) {
    super("Note changed on disk since it was loaded");
  }
}
/** The task's line could not be located in its file (file was edited externally). */
export class UndoExpiredError extends Error {}

export class TaskLineConflictError extends Error {}

export interface InquiryFields {
  kind?: TaskKind;
  /** Person from the project's ## People (project info) to ask. */
  inquiryPersonId?: string | null;
  inquiryContact?: string | null;
  inquiryRole?: string | null;
  inquiryPhone?: string | null;
  inquiryLocation?: string | null;
  inquiryAnswer?: string | null;
}
export interface TaskPatch extends InquiryFields {
  status?: TaskStatus;
  title?: string;
  priority?: number;
  dueDate?: string | null;
  dueTime?: string | null;
  pinned?: boolean;
  rolloverCount?: number;
  progress?: number;
  snoozedUntil?: string | null;
  lastActionAt?: string | null;
}

export interface CreateTaskInput {
  /** Quick-add text, e.g. "Replace UPS battery !p1 @today #homelab". */
  text: string;
  /** Vault-relative note path. Defaults to today's daily note. */
  notePath?: string;
  projectSlug?: string;
  status?: TaskStatus;
  kind?: TaskKind;
  inquiryPersonId?: string | null;
  /** Legacy contact fields (old clients): converted into a project person. */
  inquiryContact?: string | null;
  inquiryRole?: string | null;
  inquiryPhone?: string | null;
  inquiryLocation?: string | null;
}

export interface TaskServiceOptions {
  timeZone: string;
  /** Write Obsidian-Tasks `✅ YYYY-MM-DD` when a task is completed. Default true. */
  writeDoneDate?: boolean;
  /** Weekday indices (0=Sun) treated as weekend by "every weekday". Default Fri+Sat. */
  weekendDays?: number[];
}

/** Fields that live in the markdown line; changing any of them rewrites the line text. */
const LINE_FIELDS = ["title", "priority", "dueDate", "dueTime"] as const;

/**
 * The nag runner stamps a project follow-up's updatedAt when it nags and
 * uses it as the last-nag time. A follow-up set already-due (seeded from
 * an old update) would look "just nagged", so backdate updatedAt to the
 * due instant and the first nag fires on the next tick.
 */
function backdateIfDue(f: FollowUp | null): FollowUp | null {
  if (!f) return f;
  const dueAt = followUpDueAt(f, f.lastUpdateAt);
  return dueAt && dueAt.getTime() <= Date.now() && Date.parse(f.updatedAt) > dueAt.getTime()
    ? { ...f, updatedAt: dueAt.toISOString() }
    : f;
}

export class TaskService {
  readonly timeZone: string;
  private writeDoneDate: boolean;
  private weekendDays: number[];

  constructor(
    private db: DB,
    readonly indexer: VaultIndexer,
    opts: TaskServiceOptions | string,
  ) {
    const o = typeof opts === "string" ? { timeZone: opts } : opts;
    this.timeZone = o.timeZone;
    this.writeDoneDate = o.writeDoneDate ?? true;
    this.weekendDays = o.weekendDays ?? [5, 6];
  }

  get(id: string): Task {
    const t = this.db.select().from(tasks).where(eq(tasks.id, id)).get();
    if (!t) throw new TaskNotFoundError(id);
    return t;
  }

  children(id: string): Task[] {
    return this.db.select().from(tasks).where(eq(tasks.parentTaskId, id)).all();
  }

  /**
   * Update a task (file-first, see updateInner), then run the topic
   * automation a status change implies: the topic label follows the
   * status, and a move into done logs "Done: <title>" to the project
   * Updates once and unblocks dependents (see onTaskDone).
   */
  async update(id: string, patch: TaskPatch): Promise<Task> {
    const before = this.get(id);
    const after = await this.updateInner(id, patch);
    return this.afterStatusChange(before, after, patch);
  }

  /** Label sync + done automation after any status change (patch, action, topic label). */
  private async afterStatusChange(before: Task, after: Task, patch: TaskPatch): Promise<Task> {
    if (patch.status === undefined) return after;
    let cur = after;
    const meta = parseTopicMeta(cur.topicMeta);
    if (meta) {
      const label = labelForTaskStatus(cur.status, meta.label);
      if (label && label !== meta.label) {
        this.db.update(tasks)
          .set({ topicMeta: { ...meta, label, updatedAt: new Date().toISOString() } })
          .where(eq(tasks.id, cur.id)).run();
        cur = this.get(cur.id);
      }
    }
    if (before.status !== "done" && cur.status === "done") {
      await this.onTaskDone(cur, !!meta);
      cur = this.get(cur.id);
    }
    return cur;
  }

  /**
   * A task just became done (transition only, so the log line lands
   * once per completion): topic tasks log "Done: <title>" to the
   * project Updates, and every open dependent is unblocked — system
   * remark, a follow-up dated today when it has none (so it lands in
   * Today's attention), and a blocked label back to not_started.
   */
  private async onTaskDone(task: Task, hadTopicMeta: boolean): Promise<void> {
    if (hadTopicMeta && task.projectId) {
      const p = this.db.select().from(projects).where(eq(projects.id, task.projectId)).get();
      if (p) await this.addProjectUpdate(p.slug, { text: `Done: ${task.title}` });
    }
    const dependents = this.db.select().from(tasks)
      .where(sql`json_extract(${tasks.topicMeta}, '$.dependsOnId') = ${task.id}`)
      .all()
      .filter((t) => t.status !== "done" && t.status !== "cancelled");
    for (const dep of dependents) {
      const meta = parseTopicMeta(dep.topicMeta);
      if (meta?.label === "blocked") {
        this.db.update(tasks)
          .set({ topicMeta: { ...meta, label: "not_started" as const, updatedAt: new Date().toISOString() } })
          .where(eq(tasks.id, dep.id)).run();
        if (dep.status === "blocked") await this.update(dep.id, { status: "ready" });
      }
      const fresh = this.get(dep.id);
      if (!parseFollowUp(fresh.followUp)) {
        const now = new Date();
        const f = makeFollowUp({ date: todayInTz(this.timeZone, now) }, now, this.timeZone);
        // Dated today but due now: an unblocked topic needs attention
        // today, not only after the 09:00 date-mode fire time.
        if (f.nextAt && Date.parse(f.nextAt) > now.getTime()) f.nextAt = now.toISOString();
        this.db.update(tasks).set({ followUp: f }).where(eq(tasks.id, dep.id)).run();
      }
      this.addRemark(dep.id, `Unblocked: ${task.title} done`, "system");
    }
  }

  /**
   * Update a task and mirror the change onto its exact markdown line.
   * Status-only changes flip the checkbox (and the ✅ date); metadata changes re-render the text.
   * Completing a recurring task inserts the next occurrence above it, like Obsidian Tasks.
   */
  private async updateInner(id: string, patch: TaskPatch): Promise<Task> {
    if (patch.title !== undefined) {
      patch = { ...patch, title: singleLine(patch.title) };
      if (!patch.title) throw new ValidationError("Add a task title — tags like #project/personal, dates and priorities only set details, they are not a task by themselves.");
    }
    if (patch.dueDate && !isRealDate(patch.dueDate)) throw new ValidationError(`"${patch.dueDate}" is not a real calendar date`);
    if (patch.dueTime && !isRealTime(patch.dueTime)) throw new ValidationError(`"${patch.dueTime}" is not a real time (use HH:mm)`);
    const task = this.get(id);
    if (patch.inquiryPersonId !== undefined) this.checkInquiryPerson(patch.inquiryPersonId, task.projectId);
    const legacy = { contact: patch.inquiryContact, role: patch.inquiryRole, phone: patch.inquiryPhone, location: patch.inquiryLocation };
    if (Object.values(legacy).some((v) => v !== undefined) && task.projectId) {
      const { inquiryContact: _c, inquiryRole: _r, inquiryPhone: _p, inquiryLocation: _l, ...rest } = patch;
      const out = Object.keys(rest).length ? await this.updateInner(id, rest) : task;
      await this.legacyToPerson(this.get(id), legacy);
      return this.get(out.id);
    }
    const note = task.noteId ? this.db.select().from(notes).where(eq(notes.id, task.noteId)).get() : undefined;
    const nowIso = new Date().toISOString();
    const statusChanged = patch.status !== undefined && patch.status !== task.status;

    const clean = (v: string | null | undefined, max: number) => v === undefined ? undefined : v === null ? null : singleLine(v).slice(0, max) || null;
    const inquiry = {
      ...(patch.kind !== undefined && { kind: patch.kind }),
      ...(patch.inquiryPersonId !== undefined && { inquiryPersonId: patch.inquiryPersonId }),
      ...(patch.inquiryContact !== undefined && { inquiryContact: clean(patch.inquiryContact, 120) }),
      ...(patch.inquiryRole !== undefined && { inquiryRole: clean(patch.inquiryRole, 60) }),
      ...(patch.inquiryPhone !== undefined && { inquiryPhone: clean(patch.inquiryPhone, 40) }),
      ...(patch.inquiryLocation !== undefined && { inquiryLocation: clean(patch.inquiryLocation, 200) }),
      ...(patch.inquiryAnswer !== undefined && { inquiryAnswer: patch.inquiryAnswer?.trim().slice(0, 4000) || null }),
    };
    const dbOnly = {
      ...inquiry,
      ...(patch.pinned !== undefined && { pinned: patch.pinned }),
      ...(patch.rolloverCount !== undefined && { rolloverCount: patch.rolloverCount }),
      ...(patch.progress !== undefined && { progress: Math.max(0, Math.min(100, Math.round(patch.progress))) }),
      ...(patch.snoozedUntil !== undefined && { snoozedUntil: patch.snoozedUntil }),
      ...(patch.lastActionAt !== undefined && { lastActionAt: patch.lastActionAt }),
      ...(patch.status !== undefined && {
        status: patch.status,
        completedAt: patch.status === "done" ? (task.completedAt ?? nowIso) : null,
      }),
      ...(patch.dueDate !== undefined && { snoozedUntil: patch.snoozedUntil ?? null }), // rescheduling clears snooze
    };

    if (!note) {
      this.db.update(tasks).set({ ...patch, ...dbOnly, updatedAt: nowIso }).where(eq(tasks.id, id)).run();
      return this.get(id);
    }

    const touchesLine = patch.status !== undefined || (patch.kind !== undefined && patch.kind !== task.kind) || LINE_FIELDS.some((f) => patch[f] !== undefined);
    if (!touchesLine) {
      this.db.update(tasks).set({ ...dbOnly, updatedAt: nowIso }).where(eq(tasks.id, id)).run();
      return this.get(id);
    }

    return this.indexer.lock.run(note.path, async () => {
      const raw = await this.indexer.vault.read(note.path);
      const lines = splitLines(raw);
      const idx = locateLine(lines, task);
      if (idx < 0) {
        // File drifted; bring DB in line with disk and let the caller retry.
        await this.indexer.indexFileUnlocked(note.path);
        throw new TaskLineConflictError(`Could not locate line for task ${id} in ${note.path}`);
      }
      const original = lines[idx]!;
      let line = original;
      const m = line.match(TASK_LINE_RE)!;
      const current = parseTaskText(m[4]!);

      if (LINE_FIELDS.some((f) => patch[f] !== undefined) || (patch.kind !== undefined && patch.kind !== task.kind)) {
        const kind = patch.kind ?? task.kind;
        const tags = kind === "inquiry"
          ? [...new Set([...current.tags, "inquiry"])]
          : current.tags.filter((t) => t !== "inquiry");
        line = `${m[1]}${m[2]} [${m[3]}] ${renderTaskLine({
          title: patch.title ?? current.title,
          priority: patch.priority ?? current.priority,
          dueDate: patch.dueDate === undefined ? current.dueDate : patch.dueDate,
          dueTime: patch.dueTime === undefined ? current.dueTime : patch.dueTime,
          recurrence: current.recurrence,
          doneDate: current.doneDate,
          tags,
          anchor: current.anchor ?? task.anchor,
        }).replace(/^- \[.\] /, "")}`;
      }

      let nextOccurrenceLine: string | undefined;
      if (patch.status !== undefined) {
        line = setLineCheckbox(line, charFromStatus(patch.status));
        const today = todayInTz(this.timeZone);
        if (patch.status === "done" && statusChanged) {
          if (this.writeDoneDate) line = setDoneToken(line, today);
          const rule = current.recurrence ? parseRecurrence(current.recurrence) : null;
          if (rule) {
            const nextDue = nextOccurrence(rule, current.dueDate ?? null, today, this.weekendDays);
            nextOccurrenceLine = `${m[1]}${m[2]} [ ] ${renderTaskLine({
              title: current.title,
              priority: current.priority,
              recurrence: current.recurrence,
              dueDate: nextDue,
              dueTime: current.dueTime,
              tags: current.tags,
              anchor: anchorId(),
            }).replace(/^- \[.\] /, "")}`;
          }
        } else if (patch.status !== "done") {
          line = removeDoneToken(line);
        }
      }
      lines[idx] = line;
      if (nextOccurrenceLine) lines.splice(idx, 0, nextOccurrenceLine);

      await this.indexer.vault.writeAtomic(note.path, lines.join(detectEol(raw)));
      // DB-only fields first so the reindex's status reconciliation sees the new fine-grained status.
      this.db.update(tasks).set({ ...dbOnly, updatedAt: nowIso }).where(eq(tasks.id, id)).run();
      await this.indexer.indexFileUnlocked(note.path);
      return this.get(id);
    });
  }

  /**
   * Write subtasks as indented checkboxes right under the task's line (after any existing
   * children), so Obsidian shows them nested and the indexer links them as children.
   */
  async addSubtasks(id: string, titles: string[]): Promise<Task[]> {
    const clean = titles.map((t) => singleLine(t)).filter(Boolean).slice(0, 20);
    if (!clean.length) throw new ValidationError("Add at least one step first.");
    const task = this.get(id);
    const note = task.noteId ? this.db.select().from(notes).where(eq(notes.id, task.noteId)).get() : undefined;
    if (!note) throw new Error("This task isn't in a note, so it can't have subtasks");
    const anchors = clean.map(() => anchorId());
    await this.indexer.lock.run(note.path, async () => {
      const raw = await this.indexer.vault.read(note.path);
      const lines = splitLines(raw);
      const idx = locateLine(lines, task);
      if (idx < 0) {
        await this.indexer.indexFileUnlocked(note.path);
        throw new TaskLineConflictError(`Could not locate line for task ${id} in ${note.path}`);
      }
      const m = lines[idx]!.match(TASK_LINE_RE)!;
      const indentOf = (l: string) => l.match(/^[ \t]*/)![0].replace(/\t/g, "    ").length;
      const base = indentOf(lines[idx]!);
      let end = idx + 1;
      let childIndent: string | undefined;
      while (end < lines.length) {
        const l = lines[end]!;
        if (l.trim() && indentOf(l) <= base) break;
        if (!childIndent && l.trim() && TASK_LINE_RE.test(l)) childIndent = l.match(/^[ \t]*/)![0];
        end++;
      }
      while (end > idx + 1 && !lines[end - 1]!.trim()) end--; // keep blank lines after the block
      const indent = childIndent ?? `${m[1]}${m[1]!.includes("\t") ? "\t" : "    "}`;
      const newLines = clean.map((title, i) => renderTaskLine({ title, anchor: anchors[i], indent }).replace(/^(\s*)- /, `$1${/\d/.test(m[2]!) ? "-" : m[2]} `));
      lines.splice(end, 0, ...newLines);
      await this.indexer.vault.writeAtomic(note.path, lines.join(detectEol(raw)));
      await this.indexer.indexFileUnlocked(note.path);
    });
    return anchors.map((a) => this.db.select().from(tasks).where(eq(tasks.anchor, a)).get()).filter((t): t is Task => !!t);
  }

  /** Mark an inquiry answered: status done, answer + time kept as the record. Reopen clears neither. */
  async answerInquiry(id: string, answer: string): Promise<Task> {
    const task = this.get(id);
    if (task.kind !== "inquiry") throw new ValidationError("That isn't an inquiry — tick Inquiry on it first.");
    const text = answer.trim().slice(0, 4000);
    if (!text) throw new ValidationError("Write what you found first, then mark it answered.");
    const nowIso = new Date().toISOString();
    this.db.update(tasks).set({ inquiryAnswer: text, inquiryAnsweredAt: nowIso }).where(eq(tasks.id, id)).run();
    return this.update(id, { status: "done" });
  }

  /** Answered (or open) inquiry becomes a normal task; the finding stays as an update on it. */
  async convertInquiryToTask(id: string): Promise<Task> {
    const task = this.get(id);
    if (task.kind !== "inquiry") throw new ValidationError("That isn't an inquiry.");
    const out = await this.update(id, { kind: "task", status: "ready" });
    if (task.inquiryAnswer) this.addRemark(id, `Inquiry answer: ${task.inquiryAnswer}`, "system");
    return this.get(out.id);
  }

  /** Keep the inquiry record and also save question + finding as a note. Returns the note path. */
  async convertInquiryToNote(id: string): Promise<{ task: Task; path: string }> {
    const task = this.get(id);
    if (task.kind !== "inquiry") throw new ValidationError("That isn't an inquiry.");
    const project = task.projectId ? this.db.select().from(projects).where(eq(projects.id, task.projectId)).get() : undefined;
    const person = task.inquiryPersonId ? this.db.select().from(projectPeople).where(eq(projectPeople.id, task.inquiryPersonId)).get() : undefined;
    const contact = person?.name ?? task.inquiryContact, role = person?.role ?? task.inquiryRole;
    const phone = person?.phone ?? task.inquiryPhone;
    const projLoc = project ? mergeLocationValues({ label: project.locationLabel, url: project.locationUrl }, []) : null;
    const location = projLoc?.url ? `${projLoc.label ?? "Open in Maps"} (${projLoc.url})` : projLoc?.label ?? task.inquiryLocation;
    const who = [contact, role ? `(${role})` : "", phone ?? ""].filter(Boolean).join(" ");
    const body = [
      project ? `Project: ${project.title}` : "",
      who ? `Ask: ${who}` : "",
      location ? `Location: ${location}` : "",
      task.dueDate ? `When: ${task.dueDate}${task.dueTime ? ` ${task.dueTime}` : ""}` : "",
      "",
      "## Question", task.title, "",
      "## Finding", task.inquiryAnswer ?? "(not answered yet)",
    ].filter((l, i, a) => l || a[i - 1]).join("\n");
    const path = await this.captureNote(`Inquiry: ${task.title}`, body);
    return { task: this.get(id), path };
  }

  addRemark(id: string, text: string, source: Remark["source"]): Task {
    if (!text.trim()) throw new ValidationError("Write the update first, then save.");
    const task = this.get(id);
    const nowIso = new Date().toISOString();
    const remarks = [...task.remarks, { at: nowIso, text, source }];
    // An update resets an interval follow-up (date mode keeps its date).
    const followUp = task.followUp ? touchFollowUp(parseFollowUp(task.followUp) ?? task.followUp, nowIso) : task.followUp;
    this.db.update(tasks).set({ remarks, followUp, lastActionAt: nowIso, updatedAt: nowIso }).where(eq(tasks.id, id)).run();
    return this.get(id);
  }

  // ---------- follow-up (tasks.follow_up / projects.follow_up, DB-only) ----------

  /** Set/replace a task's follow-up from input, or clear it with null. Returns the task. */
  setTaskFollowUp(id: string, input: FollowUpInput | FollowUp | null): Task {
    const task = this.get(id);
    let followUp: FollowUp | null = null;
    if (input !== null) {
      try {
        followUp = "updatedAt" in input && input.updatedAt
          ? (parseFollowUp(input) ?? (() => { throw new Error("That follow-up isn't valid."); })())
          : makeFollowUp(
              { ...input, lastUpdateAt: input.lastUpdateAt ?? task.remarks.at(-1)?.at ?? null },
              new Date(),
              this.timeZone,
            );
      } catch (e) {
        throw new ValidationError((e as Error).message);
      }
    }
    followUp = backdateIfDue(followUp);
    this.db.update(tasks).set({ followUp, updatedAt: new Date().toISOString() }).where(eq(tasks.id, id)).run();
    return this.get(id);
  }

  snoozeTaskFollowUp(id: string, days: number): Task {
    const task = this.get(id);
    const f = parseFollowUp(task.followUp);
    if (!f) throw new ValidationError("This task has no follow-up to snooze.");
    let followUp: FollowUp;
    try { followUp = snoozeFollowUp(f, days); } catch (e) { throw new ValidationError((e as Error).message); }
    this.db.update(tasks).set({ followUp, updatedAt: new Date().toISOString() }).where(eq(tasks.id, id)).run();
    return this.get(id);
  }

  /** Set/replace a project's follow-up from input, or clear it with null. Returns the follow-up. */
  setProjectFollowUp(slug: string, input: FollowUpInput | FollowUp | null): { slug: string; followUp: FollowUp | null } {
    const p = this.projectBySlug(slug);
    let followUp: FollowUp | null = null;
    if (input !== null) {
      try {
        followUp = "updatedAt" in input && input.updatedAt
          ? (parseFollowUp(input) ?? (() => { throw new Error("That follow-up isn't valid."); })())
          : makeFollowUp(input, new Date(), this.timeZone);
      } catch (e) {
        throw new ValidationError((e as Error).message);
      }
    }
    followUp = backdateIfDue(followUp);
    this.db.update(projects).set({ followUp }).where(eq(projects.id, p.id)).run();
    return { slug: p.slug, followUp };
  }

  snoozeProjectFollowUp(slug: string, days: number): { slug: string; followUp: FollowUp } {
    const p = this.projectBySlug(slug);
    const f = parseFollowUp(p.followUp);
    if (!f) throw new ValidationError("This project has no follow-up to snooze.");
    let followUp: FollowUp;
    try { followUp = snoozeFollowUp(f, days); } catch (e) { throw new ValidationError((e as Error).message); }
    this.db.update(projects).set({ followUp }).where(eq(projects.id, p.id)).run();
    return { slug: p.slug, followUp };
  }

  // ---------- topic meta (tasks.topic_meta, DB-only; label syncs status) ----------

  /**
   * Set/replace fields of a task's topic meta from a partial input
   * (omitted = keep, null = clear that field), or clear the whole
   * meta with null. The label syncs the status file-first through
   * update(), so label done also logs/unblocks like any completion.
   * Label waiting_client starts a 3-day follow-up, but only when the
   * task has no follow-up at all — an existing one is never replaced.
   */
  async setTopicMeta(id: string, input: TopicMetaInput | null): Promise<Task> {
    const task = this.get(id);
    if (input === null) {
      this.db.update(tasks).set({ topicMeta: null, updatedAt: new Date().toISOString() }).where(eq(tasks.id, id)).run();
      return this.get(id);
    }
    if (input.dependsOnId) this.checkTopicDependency(task, input.dependsOnId);
    let meta;
    try {
      meta = makeTopicMeta(input, parseTopicMeta(task.topicMeta));
    } catch (e) {
      throw new ValidationError((e as Error).message);
    }
    this.db.update(tasks).set({ topicMeta: meta, updatedAt: meta.updatedAt }).where(eq(tasks.id, id)).run();
    const target = statusForTopicLabel(meta.label, task.status);
    if (target !== task.status) await this.update(id, { status: target });
    if (input.label === "waiting_client" && !parseFollowUp(this.get(id).followUp)) {
      this.setTaskFollowUp(id, { intervalDays: 3, lastUpdateAt: new Date().toISOString() });
    }
    return this.get(id);
  }

  /** Dependency must be another task in the same project, and acyclic. */
  private checkTopicDependency(task: Task, dependsOnId: string): void {
    if (dependsOnId === task.id)
      throw new ValidationError("A topic can't depend on itself — pick a different topic.");
    const dep = this.db.select().from(tasks).where(eq(tasks.id, dependsOnId)).get();
    if (!dep) throw new ValidationError("That dependency topic doesn't exist any more — pick another one.");
    if (!task.projectId || dep.projectId !== task.projectId)
      throw new ValidationError("A topic can only depend on another topic in the same project.");
    const seen = new Set<string>([task.id]);
    let cur: Task | undefined = dep;
    while (cur) {
      if (seen.has(cur.id))
        throw new ValidationError("That would make the topics wait on each other in a circle — pick a different dependency.");
      seen.add(cur.id);
      const nextId: string | null | undefined = parseTopicMeta(cur.topicMeta)?.dependsOnId;
      cur = nextId ? this.db.select().from(tasks).where(eq(tasks.id, nextId)).get() : undefined;
    }
  }

  /**
   * Apply a topic template to a project: create the topics that are
   * missing (existing top-level task titles match case-insensitively,
   * duplicates inside the template itself are skipped too) as
   * not_started topics in the project note. Returns what was created
   * (full task rows) and the skipped titles.
   */
  async applyProjectTemplate(slug: string, topics: string[]): Promise<{ created: Task[]; skipped: string[] }> {
    const p = this.projectBySlug(slug);
    if (!Array.isArray(topics) || !topics.length)
      throw new ValidationError("Add at least one topic to the template first.");
    if (topics.length > 100)
      throw new ValidationError("That template has too many topics — keep it to 100 or fewer.");
    await this.projectNotePath(slug); // topics land in the project note, not today's
    const existing = new Set(
      this.db.select().from(tasks).where(eq(tasks.projectId, p.id)).all()
        .filter((t) => t.kind === "task" && !t.parentTaskId && t.status !== "cancelled")
        .map((t) => t.title.trim().toLowerCase()),
    );
    const created: Task[] = [];
    const skipped: string[] = [];
    for (const raw of topics) {
      const title = typeof raw === "string" ? singleLine(raw).replace(/\s+/g, " ").trim() : "";
      if (!title || title.length > 500 || existing.has(title.toLowerCase())) {
        skipped.push(title);
        continue;
      }
      const task = await this.create({ text: title, projectSlug: slug });
      const meta = makeTopicMeta({ label: "not_started" }, null);
      this.db.update(tasks).set({ topicMeta: meta }).where(eq(tasks.id, task.id)).run();
      existing.add(title.toLowerCase());
      existing.add(task.title.trim().toLowerCase());
      created.push(this.get(task.id));
    }
    return { created, skipped };
  }

  /** Create a task by writing it into a note, then indexing — the file stays the source of truth. */
  async create(input: CreateTaskInput): Promise<Task> {
    const knownProjects = this.db.select({ slug: projects.slug, title: projects.title }).from(projects).all();
    const meta = parseQuickAdd(input.text, this.timeZone, new Date(), knownProjects);
    if (!meta.title) throw new ValidationError("Add a task title — tags like #project/personal, dates and priorities only set details, they are not a task by themselves.");
    if (meta.dueDate && !isRealDate(meta.dueDate)) throw new ValidationError(`"${meta.dueDate}" is not a real calendar date`);
    if (meta.dueTime && !isRealTime(meta.dueTime)) throw new ValidationError(`"${meta.dueTime}" is not a real time (use HH:mm)`);
    // A quoted new spaced name (#project/"harbor view") creates the project
    // with its full name, so it is never silently truncated to one word.
    if (meta.projectSlug && meta.projectTitle && !knownProjects.some((p) => p.slug === meta.projectSlug)) {
      await this.createProject(meta.projectTitle);
    }
    const today = todayInTz(this.timeZone);
    if (input.inquiryPersonId) {
      const slug = input.projectSlug ?? meta.tags.find((t) => t.startsWith("project/"))?.slice("project/".length);
      const proj = slug ? this.db.select().from(projects).where(eq(projects.slug, slugify(slug))).get() : undefined;
      this.checkInquiryPerson(input.inquiryPersonId, proj?.id ?? null);
    }
    // A project with its own note (projects/<slug>.md) gets the task there; otherwise today's note + tag.
    const projectNote = input.projectSlug && !input.notePath ? `projects/${slugify(input.projectSlug)}.md` : undefined;
    const intoProjectNote = !!projectNote && (await this.indexer.vault.exists(projectNote));
    const path = input.notePath ?? (intoProjectNote ? projectNote! : `daily/${today}.md`);
    const anchor = anchorId();
    const tags = [...meta.tags];
    if (input.kind === "inquiry" && !tags.includes("inquiry")) tags.push("inquiry");
    if (input.projectSlug && !intoProjectNote && !tags.some((t) => t.startsWith("project/"))) tags.push(`project/${slugify(input.projectSlug)}`);
    const line = renderTaskLine({ ...meta, tags, anchor, status: input.status });

    await this.withNote(path, today, (raw) => insertUnderHeading(raw, "Tasks", line));

    const created = this.db.select().from(tasks).where(eq(tasks.anchor, anchor)).get();
    if (!created) throw new Error("Task was written but not indexed");
    const extra: Record<string, unknown> = {};
    if (input.status && input.status !== created.status) extra.status = input.status;
    if (input.kind) extra.kind = input.kind;
    const clean = (v: string | null | undefined, max: number) => v ? singleLine(v).slice(0, max) || null : null;
    if (input.inquiryPersonId !== undefined) extra.inquiryPersonId = input.inquiryPersonId;
    const legacy = { contact: clean(input.inquiryContact, 120), role: clean(input.inquiryRole, 60), phone: clean(input.inquiryPhone, 40), location: clean(input.inquiryLocation, 200) };
    const hasLegacy = Object.values(legacy).some(Boolean);
    if (!hasLegacy || !created.projectId) {
      if (legacy.contact) extra.inquiryContact = legacy.contact;
      if (legacy.role) extra.inquiryRole = legacy.role;
      if (legacy.phone) extra.inquiryPhone = legacy.phone;
      if (legacy.location) extra.inquiryLocation = legacy.location;
    }
    if (Object.keys(extra).length) this.db.update(tasks).set(extra).where(eq(tasks.id, created.id)).run();
    if (hasLegacy && created.projectId && !input.inquiryPersonId) await this.legacyToPerson(this.get(created.id), legacy);
    else if (legacy.location && created.projectId) {
      const proj = this.db.select().from(projects).where(eq(projects.id, created.projectId)).get();
      if (proj) await this.absorbLegacyLocation(proj.slug, [legacy.location]);
    }
    return this.get(created.id);
  }

  /** Like create(), but a typed or pasted list ("1. a 2. b", one item per line) becomes one task per item. */
  async createMany(input: CreateTaskInput): Promise<Task[]> {
    const items = splitTaskList(input.text);
    if (!items.length) throw new ValidationError("Add a task title — tags like #project/personal, dates and priorities only set details, they are not a task by themselves.");
    const out: Task[] = [];
    for (const text of items) out.push(await this.create({ ...input, text }));
    return out;
  }

  /** Journal-style capture (Telejournal / Telegram Vault Bot idea): `- HH:mm text` under ## Log. */
  async appendLog(text: string, now = new Date()): Promise<string> {
    const today = todayInTz(this.timeZone, now);
    const path = `daily/${today}.md`;
    const body = singleLine(text.trim().replace(/\r?\n/g, " ↩ "));
    if (!body) throw new ValidationError("Write the log entry first, then add it.");
    await this.withNote(path, today, (raw) => insertUnderHeading(raw, "Log", `- ${localTimeHHMM(this.timeZone, now)} ${body}`));
    return path;
  }

  /** Replace (or add) a `## Heading` section of a note, e.g. the daily Standup / Retro. */
  async writeSection(path: string, heading: string, body: string, now = new Date()): Promise<void> {
    const today = todayInTz(this.timeZone, now);
    await this.withNote(path, today, (raw) => replaceSection(raw, heading, body));
  }



  // ---------- project people (## People in the project note = project info) ----------

  private projectBySlug(slug: string) {
    const p = this.db.select().from(projects).where(eq(projects.slug, slug)).get();
    if (!p) throw new TaskNotFoundError(`No project ${slug}`);
    return p;
  }

  /** Move legacy per-inquiry contact fields into ## People, link, clear. Idempotent. */
  async migrateLegacyInquiryContacts(slug?: string): Promise<number> {
    const rows = this.db.select().from(tasks).where(eq(tasks.kind, "inquiry")).all()
      .filter((t) => t.projectId && (t.inquiryLocation || (!t.inquiryPersonId && (t.inquiryContact || t.inquiryRole || t.inquiryPhone))))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    let moved = 0;
    for (const t of rows) {
      const project = this.db.select().from(projects).where(eq(projects.id, t.projectId!)).get();
      if (!project || (slug && project.slug !== slug)) continue;
      const fields = {
        name: t.inquiryContact ?? t.inquiryRole ?? t.inquiryPhone ?? "Project contact",
        role: t.inquiryRole, phone: t.inquiryPhone,
      };
      if (t.inquiryLocation) await this.absorbLegacyLocation(project.slug, [t.inquiryLocation]);
      if (t.inquiryPersonId) {
        this.db.update(tasks).set({ inquiryLocation: null }).where(eq(tasks.id, t.id)).run();
        moved++; continue;
      }
      const existing = (await this.listPeople(project.slug, true)).find((x) =>
        [x.name, x.role ?? "", x.phone ?? ""].join("|").toLowerCase() ===
        [fields.name, fields.role ?? "", fields.phone ?? ""].join("|").toLowerCase());
      const person = existing ?? await this.addPerson(project.slug, fields);
      this.db.update(tasks).set({ inquiryPersonId: person.id, inquiryContact: null, inquiryRole: null, inquiryPhone: null, inquiryLocation: null })
        .where(eq(tasks.id, t.id)).run();
      moved++;
    }
    return moved;
  }

  async listPeople(slug: string, skipMigrate = false): Promise<ProjectPerson[]> {
    if (!skipMigrate) { await this.migrateLegacyInquiryContacts(slug); await this.migratePersonLocations(slug); }
    const path = await this.projectNotePath(slug);
    return parsePeople(await this.indexer.vault.read(path));
  }

  async addPerson(slug: string, input: { name: string; role?: string | null; phone?: string | null; location?: string | null }): Promise<ProjectPerson> {
    const name = cleanPersonField(input.name, 120);
    if (!name) throw new ValidationError("Add the person's name first.");
    const path = await this.projectNotePath(slug);
    const person: ProjectPerson = {
      id: `person-${randomBytes(5).toString("hex")}`, name,
      role: cleanPersonField(input.role, 60), phone: cleanPersonField(input.phone, 40),
    };
    await this.withNote(path, todayInTz(this.timeZone), (raw) => insertUnderHeading(raw, "People", renderPersonLine(person)));
    if (input.location) await this.absorbLegacyLocation(slug, [input.location]); // old client: converted, not dropped
    return person;
  }

  async updatePerson(slug: string, id: string, patch: { name?: string; role?: string | null; phone?: string | null; location?: string | null }): Promise<ProjectPerson> {
    const path = await this.projectNotePath(slug);
    let updated: ProjectPerson | null = null;
    await this.indexer.lock.run(path, async () => {
      const raw = await this.indexer.vault.read(path);
      const lines = splitLines(raw);
      const hit = personLines(lines).find((x) => x.person.id === id);
      if (!hit) throw new TaskNotFoundError(`No person ${id} in ${slug}`);
      const name = patch.name !== undefined ? cleanPersonField(patch.name, 120) : hit.person.name;
      if (!name) throw new ValidationError("A person needs a name — delete them instead.");
      updated = {
        ...hit.person, name,
        role: patch.role !== undefined ? cleanPersonField(patch.role, 60) : hit.person.role,
        phone: patch.phone !== undefined ? cleanPersonField(patch.phone, 40) : hit.person.phone,
      };
      lines[hit.index] = renderPersonLine(updated);
      await this.indexer.vault.writeAtomic(path, lines.join(detectEol(raw)));
      await this.indexer.indexFileUnlocked(path);
    });
    if (patch.location) await this.absorbLegacyLocation(slug, [patch.location]); // old client: converted, not dropped
    return updated!;
  }

  async deletePerson(slug: string, id: string): Promise<{ name: string }> {
    const path = await this.projectNotePath(slug);
    let removed: ProjectPerson | null = null;
    await this.indexer.lock.run(path, async () => {
      const raw = await this.indexer.vault.read(path);
      const lines = splitLines(raw);
      const hit = personLines(lines).find((x) => x.person.id === id);
      if (!hit) throw new TaskNotFoundError(`No person ${id} in ${slug}`);
      removed = hit.person;
      lines.splice(hit.index, 1);
      await this.indexer.vault.writeAtomic(path, lines.join(detectEol(raw)));
      await this.indexer.indexFileUnlocked(path);
    });
    // Inquiries that pointed at them just become unassigned.
    this.db.update(tasks).set({ inquiryPersonId: null }).where(eq(tasks.inquiryPersonId, id)).run();
    return { name: removed!.name };
  }

  /** The picked person must belong to the inquiry's project. */
  private checkInquiryPerson(personId: string | null | undefined, projectId: string | null) {
    if (!personId) return;
    const person = this.db.select().from(projectPeople).where(eq(projectPeople.id, personId)).get();
    if (!person) throw new ValidationError("That person isn't in the project info any more — pick someone else.");
    if (!projectId) throw new ValidationError("Pick the project first — people live in the project info.");
    if (person.projectId !== projectId) throw new ValidationError("That person belongs to a different project. Pick someone from this project's info.");
  }

  /** Legacy contact fields from an old client become a project person. */
  private async legacyToPerson(task: Task, fields: { contact?: string | null; role?: string | null; phone?: string | null; location?: string | null }) {
    if (!task.projectId) return; // no project to hold them; fields stay until one is picked
    const project = this.db.select().from(projects).where(eq(projects.id, task.projectId)).get();
    if (!project) return;
    const current = task.inquiryPersonId ? this.db.select().from(projectPeople).where(eq(projectPeople.id, task.inquiryPersonId)).get() : undefined;
    const merged = {
      name: fields.contact ?? current?.name ?? task.inquiryContact ?? fields.role ?? task.inquiryRole ?? fields.phone ?? task.inquiryPhone ?? "Project contact",
      role: fields.role !== undefined ? fields.role : current?.role ?? task.inquiryRole,
      phone: fields.phone !== undefined ? fields.phone : current?.phone ?? task.inquiryPhone,
    };
    const legacyLoc = fields.location !== undefined ? fields.location : task.inquiryLocation;
    if (legacyLoc) await this.absorbLegacyLocation(project.slug, [legacyLoc]);
    const person = current
      ? await this.updatePerson(project.slug, current.id, merged)
      : await this.addPerson(project.slug, merged);
    this.db.update(tasks).set({ inquiryPersonId: person.id, inquiryContact: null, inquiryRole: null, inquiryPhone: null, inquiryLocation: null })
      .where(eq(tasks.id, task.id)).run();
  }


  // ---------- project location (## Location in the project note) ----------

  async getProjectLocation(slug: string): Promise<ProjectLocation> {
    await this.migrateLegacyInquiryContacts(slug);
    await this.migratePersonLocations(slug);
    const path = await this.projectNotePath(slug);
    const loc = parseProjectLocation(await this.indexer.vault.read(path));
    const p = this.projectBySlug(slug);
    // Merge note + indexed DB values (SQL-migrated label may hold a bare
    // URL or values the note section doesn't have yet); nothing dropped.
    return mergeLocationValues(loc, [p.locationLabel ?? "", p.locationUrl ?? ""].filter(Boolean));
  }

  async setProjectLocation(slug: string, input: { label?: string | null; url?: string | null }): Promise<ProjectLocation> {
    // Migrate legacy person/inquiry locations first, so an explicit
    // clear (or replace) is final: nothing legacy is left to resurrect
    // the cleared value on the next read. Omitted field = preserve
    // existing (label-only save keeps the maps URL; standalone parity).
    // Explicit null = clear that field: the note section is rewritten
    // without it and the DB columns are set after the reindex, so a
    // later reindex merges empty note + cleared DB and stays cleared.
    const current = await this.getProjectLocation(slug);
    let url: string | null;
    try { url = input.url === undefined ? current.url : cleanLocationUrl(input.url); }
    catch (e) { throw new ValidationError((e as Error).message); }
    const label = input.label === undefined ? current.label : cleanLocationLabel(input.label);
    // A merged legacy label can exceed the 10000 edit cap. Re-saving it
    // unchanged (e.g. to fix only the maps URL) or shrinking it must
    // work; only growth beyond max(10000, current length) is rejected,
    // with the existing value kept, never sliced.
    if (label && label.length > Math.max(10000, current.label?.length ?? 0))
      throw new ValidationError("That location name is too long — shorten it to 10000 characters or less.");
    // A bare URL component in the label promotes to the maps URL.
    const loc = mergeLocationValues({ label, url }, []);
    const path = await this.projectNotePath(slug);
    await this.withNote(path, todayInTz(this.timeZone), (raw) =>
      replaceLocationSection(raw, loc.label || loc.url ? renderLocationLine(loc) : ""));
    const p = this.projectBySlug(slug);
    this.db.update(projects).set({ locationLabel: loc.label, locationUrl: loc.url }).where(eq(projects.id, p.id)).run();
    return loc;
  }

  /** Legacy locations become the project location; every distinct value kept. Atomic under the note lock. */
  private async absorbLegacyLocation(slug: string, values: string[]): Promise<void> {
    if (!values.some((v) => v?.trim())) return;
    const path = await this.projectNotePath(slug);
    await this.indexer.lock.run(path, async () => {
      const raw = await this.indexer.vault.read(path);
      const p = this.projectBySlug(slug);
      const current = mergeLocationValues(parseProjectLocation(raw),
        [p.locationLabel ?? "", p.locationUrl ?? ""].filter(Boolean));
      const merged = mergeLocationValues(current, values);
      if (merged.label === current.label && merged.url === current.url && hasLocationSection(raw)) return;
      const next = replaceLocationSection(raw, renderLocationLine(merged));
      await this.indexer.vault.writeAtomic(path, next);
      await this.indexer.indexFileUnlocked(path);
      this.db.update(projects).set({ locationLabel: merged.label, locationUrl: merged.url }).where(eq(projects.id, p.id)).run();
    });
  }

  /** Strip legacy location segments from person lines once, moving text to ## Location in the same write. Idempotent. */
  async migratePersonLocations(slug: string): Promise<number> {
    const path = await this.projectNotePath(slug);
    return this.indexer.lock.run(path, async () => {
      const raw = await this.indexer.vault.read(path);
      const legacy = legacyPersonLocations(raw);
      if (!legacy.length) return 0;
      const p = this.projectBySlug(slug);
      const current = mergeLocationValues(parseProjectLocation(raw),
        [p.locationLabel ?? "", p.locationUrl ?? ""].filter(Boolean));
      const merged = mergeLocationValues(current, legacy);
      let next = replaceLocationSection(raw, renderLocationLine(merged));
      const lines = splitLines(next);
      for (const hit of personLines(lines)) lines[hit.index] = renderPersonLine(hit.person);
      next = lines.join(detectEol(next));
      await this.indexer.vault.writeAtomic(path, next);
      await this.indexer.indexFileUnlocked(path);
      this.db.update(projects).set({ locationLabel: merged.label, locationUrl: merged.url }).where(eq(projects.id, p.id)).run();
      return legacy.length;
    });
  }

  // ---------- project work info (Work type + Quote No) ----------
  async getProjectWorkInfo(slug: string): Promise<ProjectWorkInfo> {
    const path = await this.projectNotePath(slug);
    this.projectBySlug(slug); // unknown slug -> TaskNotFoundError
    return parseProjectWorkInfo(await this.indexer.vault.read(path));
  }
  async setProjectWorkInfo(slug: string, input: { workType?: string | null; quoteNo?: string | null }): Promise<ProjectWorkInfo> {
    const p = this.projectBySlug(slug);
    if (p.area !== "work") throw new ValidationError("Work type and Quote No are for Work projects — move this project to Work first.");
    const current = await this.getProjectWorkInfo(slug);
    let info: ProjectWorkInfo;
    try { info = {
      workType: input.workType === undefined ? current.workType : cleanWorkInfoField(input.workType, 500),
      quoteNo: input.quoteNo === undefined ? current.quoteNo : cleanWorkInfoField(input.quoteNo, 500),
    }; } catch (e) { throw new ValidationError((e as Error).message); }
    const path = await this.projectNotePath(slug);
    await this.withNote(path, todayInTz(this.timeZone), (raw) => setNoteWorkInfo(raw, info, p.title));
    this.db.update(projects).set({ workType: info.workType, quoteNo: info.quoteNo, workInfoUpdatedAt: new Date().toISOString() }).where(eq(projects.id, p.id)).run();
    return info;
  }

  // ---------- project ideas (## Ideas in the project note) ----------

  private async projectNotePath(slug: string): Promise<string> {
    const p = this.db.select().from(projects).where(eq(projects.slug, slug)).get();
    if (!p) throw new TaskNotFoundError(`No project ${slug}`);
    const path = `projects/${slug}.md`;
    if (!(await this.indexer.vault.exists(path))) await this.createProject(p.title);
    return path;
  }

  async listIdeas(slug: string, query = ""): Promise<ProjectIdea[]> {
    const path = await this.projectNotePath(slug);
    const ideas = parseIdeas(await this.indexer.vault.read(path));
    const q = query.trim().toLowerCase();
    return q ? ideas.filter((i) => `${i.topic ?? ""} ${i.text}`.toLowerCase().includes(q)) : ideas;
  }

  async addIdea(slug: string, input: { text: string; topic?: string | null; pinned?: boolean }): Promise<ProjectIdea> {
    const text = cleanIdeaText(input.text);
    if (!text) throw new ValidationError("Write the idea first, then add it.");
    const path = await this.projectNotePath(slug);
    const idea: ProjectIdea = {
      id: `idea-${randomBytes(5).toString("hex")}`,
      text: text.slice(0, 2000),
      topic: cleanIdeaTopic(input.topic),
      pinned: !!input.pinned,
      created: todayInTz(this.timeZone),
    };
    await this.withNote(path, idea.created!, (raw) => insertUnderHeading(raw, "Ideas", renderIdeaLine(idea)));
    return idea;
  }

  async updateIdea(slug: string, id: string, patch: { text?: string; topic?: string | null; pinned?: boolean }): Promise<ProjectIdea> {
    const path = await this.projectNotePath(slug);
    let updated: ProjectIdea | null = null;
    await this.indexer.lock.run(path, async () => {
      const raw = await this.indexer.vault.read(path);
      const lines = splitLines(raw);
      const hit = ideaLines(lines).find((x) => x.idea.id === id);
      if (!hit) throw new TaskNotFoundError(`No idea ${id} in ${slug}`);
      const text = patch.text !== undefined ? cleanIdeaText(patch.text) : hit.idea.text;
      if (!text) throw new ValidationError("An idea can't be empty — delete it instead.");
      updated = {
        ...hit.idea,
        text: text.slice(0, 2000),
        topic: patch.topic !== undefined ? cleanIdeaTopic(patch.topic) : hit.idea.topic,
        pinned: patch.pinned !== undefined ? patch.pinned : hit.idea.pinned,
      };
      lines[hit.index] = renderIdeaLine(updated);
      await this.indexer.vault.writeAtomic(path, lines.join(detectEol(raw)));
      await this.indexer.indexFileUnlocked(path);
    });
    return updated!;
  }

  async deleteIdea(slug: string, id: string): Promise<{ text: string }> {
    const path = await this.projectNotePath(slug);
    let removed: ProjectIdea | null = null;
    await this.indexer.lock.run(path, async () => {
      const raw = await this.indexer.vault.read(path);
      const lines = splitLines(raw);
      const hit = ideaLines(lines).find((x) => x.idea.id === id);
      if (!hit) throw new TaskNotFoundError(`No idea ${id} in ${slug}`);
      removed = hit.idea;
      lines.splice(hit.index, 1);
      await this.indexer.vault.writeAtomic(path, lines.join(detectEol(raw)));
      await this.indexer.indexFileUnlocked(path);
    });
    return { text: removed!.text };
  }

  /** Turn an idea into a task in the same project; the idea leaves the list. */
  async convertIdea(slug: string, id: string): Promise<{ idea: ProjectIdea; task: Task }> {
    const idea = (await this.listIdeas(slug)).find((i) => i.id === id);
    if (!idea) throw new TaskNotFoundError(`No idea ${id} in ${slug}`);
    const task = await this.create({ text: idea.topic ? `${idea.topic}: ${idea.text}` : idea.text, projectSlug: slug });
    await this.deleteIdea(slug, id);
    return { idea, task };
  }


  // ---------- project updates (## Updates in the project note) ----------

  async listProjectUpdates(slug: string): Promise<ProjectUpdate[]> {
    const path = await this.projectNotePath(slug);
    return parseProjectUpdates(await this.indexer.vault.read(path));
  }

  async addProjectUpdate(slug: string, input: { text: string }): Promise<ProjectUpdate> {
    const text = cleanProjectUpdateText(input.text);
    if (!text) throw new ValidationError("Write the update first, then add it.");
    const path = await this.projectNotePath(slug);
    const update: ProjectUpdate = {
      id: `update-${randomBytes(5).toString("hex")}`,
      text: text.slice(0, 2000),
      date: todayInTz(this.timeZone),
      updatedAt: new Date().toISOString(),
    };
    await this.withNote(path, update.date!, (raw) => insertUnderHeading(raw, "Updates", renderProjectUpdateLine(update)));
    // An update resets an interval follow-up (date mode keeps its date).
    const p = this.db.select().from(projects).where(eq(projects.slug, slug)).get();
    const f = p ? parseFollowUp(p.followUp) : null;
    if (p && f) this.db.update(projects).set({ followUp: touchFollowUp(f, update.updatedAt!) }).where(eq(projects.id, p.id)).run();
    return update;
  }

  async updateProjectUpdate(slug: string, id: string, patch: { text: string }): Promise<ProjectUpdate> {
    const path = await this.projectNotePath(slug);
    let updated: ProjectUpdate | null = null;
    await this.indexer.lock.run(path, async () => {
      const raw = await this.indexer.vault.read(path);
      const lines = splitLines(raw);
      const hit = projectUpdateLines(lines).find((x) => x.update.id === id);
      if (!hit) throw new TaskNotFoundError(`No update ${id} in ${slug}`);
      const text = cleanProjectUpdateText(patch.text);
      if (!text) throw new ValidationError("An update can't be empty — delete it instead.");
      // Editing keeps the original date; the stamp moves so snapshot
      // merge can tell this edit is newer than a stale copy.
      updated = { ...hit.update, text: text.slice(0, 2000), updatedAt: new Date().toISOString() };
      lines[hit.index] = renderProjectUpdateLine(updated);
      await this.indexer.vault.writeAtomic(path, lines.join(detectEol(raw)));
      await this.indexer.indexFileUnlocked(path);
    });
    return updated!;
  }

  async deleteProjectUpdate(slug: string, id: string): Promise<{ text: string }> {
    const path = await this.projectNotePath(slug);
    let removed: ProjectUpdate | null = null;
    await this.indexer.lock.run(path, async () => {
      const raw = await this.indexer.vault.read(path);
      const lines = splitLines(raw);
      const hit = projectUpdateLines(lines).find((x) => x.update.id === id);
      if (!hit) throw new TaskNotFoundError(`No update ${id} in ${slug}`);
      removed = hit.update;
      lines.splice(hit.index, 1);
      await this.indexer.vault.writeAtomic(path, lines.join(detectEol(raw)));
      await this.indexer.indexFileUnlocked(path);
    });
    return { text: removed!.text };
  }

  // ---------- project visit reports (## Visit reports in the project note) ----------

  /** Visit + whether its follow-up task is still open (null = no follow-up task). */
  private enrichVisit(v: ProjectVisit): ProjectVisit & { followUpOpen: boolean | null; followUpTaskId: string | null } {
    const t = v.followUpTaskAnchor
      ? this.db.select().from(tasks).where(eq(tasks.anchor, v.followUpTaskAnchor)).get()
      : undefined;
    return { ...v, followUpOpen: v.followUp ? (t ? t.status !== "done" && t.status !== "cancelled" : true) : null, followUpTaskId: t?.id ?? null };
  }

  async listVisits(slug: string, filter: { site?: string } = {}) {
    const path = await this.projectNotePath(slug);
    let visits = parseVisits(await this.indexer.vault.read(path)).map((v) => this.enrichVisit(v));
    if (filter.site) {
      const q = filter.site.trim().toLowerCase();
      visits = visits.filter((v) => v.site.toLowerCase().includes(q));
    }
    const sites = [...new Set(visits.map((v) => v.site))].sort();
    return {
      visits,
      summary: {
        total: visits.length,
        sites,
        openFollowUps: visits.filter((v) => v.followUpOpen).length,
        lastVisit: visits[0]?.date ?? null,
      },
    };
  }

  async addVisit(slug: string, input: {
    date?: string; site: string; who?: string | null; purpose?: string | null;
    comments?: string | null; followUp?: string | null; followUpDue?: string | null;
  }) {
    const site = cleanVisitLine(input.site);
    if (!site) throw new ValidationError("Which site did you visit? Add the site name first.");
    const date = input.date?.trim() || todayInTz(this.timeZone);
    if (!isRealDate(date)) throw new ValidationError(`"${date}" is not a real calendar date`);
    const followUp = cleanVisitLine(input.followUp, 500);
    const followUpDue = followUp ? (input.followUpDue?.trim() || null) : null;
    if (followUpDue && !isRealDate(followUpDue)) throw new ValidationError(`"${followUpDue}" is not a real calendar date`);
    const visit: ProjectVisit = {
      id: `visit-${randomBytes(5).toString("hex")}`,
      date, site,
      who: cleanVisitLine(input.who), purpose: cleanVisitLine(input.purpose, 500),
      comments: cleanVisitText(input.comments),
      followUp, followUpDue, followUpTaskAnchor: null, attachments: [],
    };
    // Follow-up becomes a real task in the project (due date included) so the
    // nag engine chases it; the visit block keeps its anchor.
    if (followUp) {
      const task = await this.create({
        text: `Follow-up (${site}): ${followUp}${followUpDue ? ` 📅 ${followUpDue}` : ""}`,
        projectSlug: slug,
      });
      visit.followUpTaskAnchor = task.anchor ?? null;
    }
    const path = await this.projectNotePath(slug);
    await this.withNote(path, date, (raw) => insertUnderHeading(raw, "Visit reports", `\n${renderVisitBlock(visit)}\n`));
    return this.enrichVisit(visit);
  }

  async updateVisit(slug: string, id: string, patch: Partial<{
    date: string; site: string; who: string | null; purpose: string | null;
    comments: string | null; followUp: string | null; followUpDue: string | null;
  }>) {
    const path = await this.projectNotePath(slug);
    let updated: ProjectVisit | null = null;
    await this.indexer.lock.run(path, async () => {
      const raw = await this.indexer.vault.read(path);
      const lines = splitLines(raw);
      const hit = visitBlocks(lines).find((b) => b.visit.id === id);
      if (!hit) throw new TaskNotFoundError(`No visit ${id} in ${slug}`);
      const next: ProjectVisit = { ...hit.visit };
      if (patch.date !== undefined) {
        if (!isRealDate(patch.date)) throw new ValidationError(`"${patch.date}" is not a real calendar date`);
        next.date = patch.date;
      }
      if (patch.site !== undefined) {
        const site = cleanVisitLine(patch.site);
        if (!site) throw new ValidationError("Which site did you visit? Add the site name first.");
        next.site = site;
      }
      if (patch.who !== undefined) next.who = cleanVisitLine(patch.who);
      if (patch.purpose !== undefined) next.purpose = cleanVisitLine(patch.purpose, 500);
      if (patch.comments !== undefined) next.comments = cleanVisitText(patch.comments);
      if (patch.followUp !== undefined) next.followUp = cleanVisitLine(patch.followUp, 500);
      if (patch.followUpDue !== undefined) {
        if (patch.followUpDue && !isRealDate(patch.followUpDue)) throw new ValidationError(`"${patch.followUpDue}" is not a real calendar date`);
        next.followUpDue = next.followUp ? patch.followUpDue : null;
      }
      if (!next.followUp) next.followUpDue = null;
      updated = next;
      lines.splice(hit.start, hit.end - hit.start, ...renderVisitBlock(next).split("\n"));
      await this.indexer.vault.writeAtomic(path, lines.join(detectEol(raw)));
      await this.indexer.indexFileUnlocked(path);
    });
    // A newly added follow-up (none before) gets its task now.
    if (updated!.followUp && !updated!.followUpTaskAnchor) {
      const task = await this.create({
        text: `Follow-up (${updated!.site}): ${updated!.followUp}${updated!.followUpDue ? ` 📅 ${updated!.followUpDue}` : ""}`,
        projectSlug: slug,
      });
      if (task.anchor) updated = await this.attachVisitMeta(slug, id, task.anchor);
    }
    return this.enrichVisit(updated!);
  }

  private async attachVisitMeta(slug: string, id: string, taskAnchor: string): Promise<ProjectVisit> {
    const path = await this.projectNotePath(slug);
    let out: ProjectVisit | null = null;
    await this.indexer.lock.run(path, async () => {
      const raw = await this.indexer.vault.read(path);
      const lines = splitLines(raw);
      const hit = visitBlocks(lines).find((b) => b.visit.id === id);
      if (!hit) throw new TaskNotFoundError(`No visit ${id} in ${slug}`);
      out = { ...hit.visit, followUpTaskAnchor: taskAnchor };
      lines.splice(hit.start, hit.end - hit.start, ...renderVisitBlock(out).split("\n"));
      await this.indexer.vault.writeAtomic(path, lines.join(detectEol(raw)));
      await this.indexer.indexFileUnlocked(path);
    });
    return out!;
  }

  async addVisitAttachment(slug: string, id: string, vaultPath: string) {
    const path = await this.projectNotePath(slug);
    let out: ProjectVisit | null = null;
    await this.indexer.lock.run(path, async () => {
      const raw = await this.indexer.vault.read(path);
      const lines = splitLines(raw);
      const hit = visitBlocks(lines).find((b) => b.visit.id === id);
      if (!hit) throw new TaskNotFoundError(`No visit ${id} in ${slug}`);
      out = { ...hit.visit, attachments: [...new Set([...hit.visit.attachments, vaultPath])] };
      lines.splice(hit.start, hit.end - hit.start, ...renderVisitBlock(out).split("\n"));
      await this.indexer.vault.writeAtomic(path, lines.join(detectEol(raw)));
      await this.indexer.indexFileUnlocked(path);
    });
    return this.enrichVisit(out!);
  }

  async deleteVisit(slug: string, id: string): Promise<{ site: string; date: string }> {
    const path = await this.projectNotePath(slug);
    let removed: ProjectVisit | null = null;
    await this.indexer.lock.run(path, async () => {
      const raw = await this.indexer.vault.read(path);
      const lines = splitLines(raw);
      const hit = visitBlocks(lines).find((b) => b.visit.id === id);
      if (!hit) throw new TaskNotFoundError(`No visit ${id} in ${slug}`);
      removed = hit.visit;
      lines.splice(hit.start, hit.end - hit.start);
      await this.indexer.vault.writeAtomic(path, lines.join(detectEol(raw)));
      await this.indexer.indexFileUnlocked(path);
    });
    return { site: removed!.site, date: removed!.date };
  }

  // ---------- delete & undo ----------

  /** Deleted things, kept for Undo (in memory, 15 minutes). */
  private readonly undo = new Map<string, { at: number; kind: "task"; path: string; index: number; lines: string[] } | { at: number; kind: "file"; path: string; trash: string }>();
  private keepForUndo(entry: Parameters<typeof this.undo.set>[1]): string {
    const now = Date.now();
    for (const [k, v] of this.undo) if (now - v.at > 15 * 60_000) this.undo.delete(k);
    const token = randomBytes(9).toString("base64url");
    this.undo.set(token, entry);
    return token;
  }

  /**
   * Delete a task: its line and everything indented under it (subtasks, notes) leave the file.
   * Returns an undo token; `restore(token)` puts the lines back where they were (same id, remarks kept).
   */
  async delete(id: string): Promise<{ title: string; removed: number; undo: string | null }> {
    const task = this.get(id);
    const note = task.noteId ? this.db.select().from(notes).where(eq(notes.id, task.noteId)).get() : undefined;
    if (!note) {
      this.db.delete(tasks).where(or(eq(tasks.id, id), eq(tasks.parentTaskId, id))).run();
      return { title: task.title, removed: 1, undo: null };
    }
    return this.indexer.lock.run(note.path, async () => {
      const raw = await this.indexer.vault.read(note.path);
      const lines = splitLines(raw);
      const idx = locateLine(lines, task);
      if (idx < 0) {
        await this.indexer.indexFileUnlocked(note.path);
        throw new TaskLineConflictError(`Could not locate line for task ${id} in ${note.path}`);
      }
      const indent = (l: string) => l.match(/^[ \t]*/)![0].replace(/\t/g, "    ").length;
      const base = indent(lines[idx]!);
      let end = idx + 1;
      while (end < lines.length && lines[end]!.trim() !== "" && indent(lines[end]!) > base) end++;
      const removed = lines.splice(idx, end - idx);
      await this.indexer.vault.writeAtomic(note.path, lines.join(detectEol(raw)));
      await this.indexer.indexFileUnlocked(note.path);
      return { title: task.title, removed: removed.filter((l) => TASK_LINE_RE.test(l)).length, undo: this.keepForUndo({ at: Date.now(), kind: "task", path: note.path, index: idx, lines: removed }) };
    });
  }

  /** Undo a delete (task, note or project). Returns what came back. */
  async restore(token: string): Promise<{ kind: "task" | "file"; path: string }> {
    const e = this.undo.get(token);
    if (!e) throw new UndoExpiredError("Nothing to undo (it's been more than 15 minutes, or the server restarted)");
    this.undo.delete(token);
    if (e.kind === "file") {
      await this.indexer.lock.run(e.path, async () => {
        await this.indexer.vault.restoreFromTrash(e.trash, e.path);
        await this.indexer.indexFileUnlocked(e.path);
      });
      return { kind: "file", path: e.path };
    }
    await this.indexer.lock.run(e.path, async () => {
      const raw = (await this.indexer.vault.exists(e.path)) ? await this.indexer.vault.read(e.path) : "";
      const lines = raw ? splitLines(raw) : [];
      lines.splice(Math.min(e.index, lines.length), 0, ...e.lines);
      await this.indexer.vault.writeAtomic(e.path, lines.join(raw ? detectEol(raw) : "\n"));
      await this.indexer.indexFileUnlocked(e.path);
    });
    return { kind: "task", path: e.path };
  }

  /** Delete a note: the file moves to `.trash/` (Obsidian's trash), its tasks leave the index. */
  async deleteNote(path: string): Promise<{ trash: string; undo: string }> {
    return this.indexer.lock.run(path, async () => {
      const trash = await this.indexer.vault.moveToTrash(path);
      await this.indexer.removeFileUnlockedPublic(path);
      return { trash, undo: this.keepForUndo({ at: Date.now(), kind: "file", path, trash }) };
    });
  }

  /**
   * Drag-reorder a project's open tasks. `orderedIds` must be exactly the
   * project's current open top-level tasks (a stale list is refused, never
   * silently merged). Persists as tasks.sort_order (survives re-index) and,
   * when the open tasks form one contiguous block in the project note, the
   * note lines move too so Obsidian shows the same order.
   */
  async reorderProjectTasks(slug: string, orderedIds: string[]): Promise<{ order: string[] }> {
    const p = this.db.select().from(projects).where(eq(projects.slug, slug)).get();
    if (!p) throw new TaskNotFoundError(`No project ${slug}`);
    const open = this.db.select().from(tasks).where(eq(tasks.projectId, p.id)).all()
      .filter((t) => !t.parentTaskId && t.kind === "task" && t.status !== "done" && t.status !== "cancelled");
    const openIds = new Set(open.map((t) => t.id));
    if (orderedIds.length !== open.length || new Set(orderedIds).size !== orderedIds.length || orderedIds.some((id) => !openIds.has(id)))
      throw new ValidationError("That list changed while you were dragging — refresh and try again.");
    const byId = new Map(open.map((t) => [t.id, t]));
    // Move the note lines first (file first); DB order is written after.
    const notePath = `projects/${slug}.md`;
    const projectNote = this.db.select().from(notes).where(eq(notes.path, notePath)).get();
    if (projectNote && orderedIds.every((id) => byId.get(id)!.noteId === projectNote.id)) {
      await this.indexer.lock.run(notePath, async () => {
        const raw = await this.indexer.vault.read(notePath);
        const lines = splitLines(raw);
        const indentOf = (l: string) => l.match(/^[ \t]*/)![0].replace(/\t/g, "    ").length;
        const blocks = new Map<string, string[]>();
        let regionStart = Infinity, regionEnd = -1, contiguous = true;
        for (const id of orderedIds) {
          const idx = locateLine(lines, byId.get(id)!);
          if (idx < 0) { contiguous = false; break; }
          const base = indentOf(lines[idx]!);
          let end = idx + 1;
          while (end < lines.length && (!lines[end]!.trim() || indentOf(lines[end]!) > base)) end++;
          while (end > idx + 1 && !lines[end - 1]!.trim()) end--;
          blocks.set(id, lines.slice(idx, end));
          regionStart = Math.min(regionStart, idx);
          regionEnd = Math.max(regionEnd, end);
        }
        if (contiguous) {
          // Only rewrite when the region is exactly those blocks + blanks:
          // a done task or other content interleaved stays untouched.
          const blockLines = [...blocks.values()].reduce((n, b) => n + b.length, 0);
          const blanks = lines.slice(regionStart, regionEnd).filter((l) => !l.trim()).length;
          if (regionEnd - regionStart === blockLines + blanks) {
            const moved = orderedIds.flatMap((id) => blocks.get(id)!);
            lines.splice(regionStart, regionEnd - regionStart, ...moved);
            await this.indexer.vault.writeAtomic(notePath, lines.join(detectEol(raw)));
            await this.indexer.indexFileUnlocked(notePath);
          }
        }
      });
    }
    orderedIds.forEach((id, i) => this.db.update(tasks).set({ sortOrder: i }).where(eq(tasks.id, id)).run());
    return { order: orderedIds };
  }


  /**
   * Drag-reorder the projects list itself. Exact current set or refused.
   * With `area`, only that section is reordered: its projects keep the
   * global slots they already held, in the new order, so the other
   * section's order is untouched.
   */
  async reorderProjects(orderedIds: string[], area?: ProjectArea): Promise<{ order: string[] }> {
    const all = this.db.select().from(projects).all()
      .sort((a, b) => (a.sortOrder ?? Number.MAX_SAFE_INTEGER) - (b.sortOrder ?? Number.MAX_SAFE_INTEGER) || a.title.localeCompare(b.title));
    const scoped = area ? all.filter((p) => p.area === area) : all;
    const ids = new Set(scoped.map((p) => p.id));
    if (orderedIds.length !== scoped.length || new Set(orderedIds).size !== orderedIds.length || orderedIds.some((id) => !ids.has(id)))
      throw new ValidationError("That list changed while you were dragging — refresh and try again.");
    if (!area) {
      orderedIds.forEach((id, i) => this.db.update(projects).set({ sortOrder: i }).where(eq(projects.id, id)).run());
    } else {
      const slots = scoped.map((p) => all.indexOf(p));
      const next = [...all];
      orderedIds.forEach((id, i) => { next[slots[i]!] = all.find((p) => p.id === id)!; });
      next.forEach((p, i) => this.db.update(projects).set({ sortOrder: i }).where(eq(projects.id, p.id)).run());
    }
    return { order: orderedIds };
  }

  /** Move a project between Personal and Work. Frontmatter is the truth. */
  async setProjectArea(slug: string, area: ProjectArea): Promise<{ slug: string; area: ProjectArea }> {
    const parsed = parseProjectArea(area);
    if (!parsed) throw new ValidationError("Pick Personal or Work for this project.");
    const p = this.projectBySlug(slug);
    const path = await this.projectNotePath(slug);
    await this.withNote(path, todayInTz(this.timeZone), (raw) => setNoteArea(raw, parsed, p.title));
    const at = new Date().toISOString();
    this.db.update(projects).set({ area: parsed, areaUpdatedAt: at }).where(eq(projects.id, p.id)).run();
    return { slug, area: parsed };
  }

  /** Drag-reorder a project's ideas: rewrites the ## Ideas lines in place. */
  async reorderIdeas(slug: string, orderedIds: string[]): Promise<{ order: string[] }> {
    const path = await this.projectNotePath(slug);
    await this.indexer.lock.run(path, async () => {
      const raw = await this.indexer.vault.read(path);
      const lines = splitLines(raw);
      const hits = ideaLines(lines);
      const ids = new Set(hits.map((h) => h.idea.id));
      if (orderedIds.length !== hits.length || new Set(orderedIds).size !== orderedIds.length || orderedIds.some((id) => !ids.has(id)))
        throw new ValidationError("That list changed while you were dragging — refresh and try again.");
      const lineById = new Map(hits.map((h) => [h.idea.id, lines[h.index]!]));
      hits.forEach((h, i) => { lines[h.index] = lineById.get(orderedIds[i]!)!; });
      await this.indexer.vault.writeAtomic(path, lines.join(detectEol(raw)));
      await this.indexer.indexFileUnlocked(path);
    });
    return { order: orderedIds };
  }

  /** Drag-reorder a task's steps: rewrites the indented lines under it. */
  async reorderSubtasks(parentId: string, orderedIds: string[]): Promise<{ order: string[] }> {
    const parent = this.get(parentId);
    const children = this.db.select().from(tasks).where(eq(tasks.parentTaskId, parentId)).all();
    const ids = new Set(children.map((c) => c.id));
    if (orderedIds.length !== children.length || new Set(orderedIds).size !== orderedIds.length || orderedIds.some((id) => !ids.has(id)))
      throw new ValidationError("That list changed while you were dragging — refresh and try again.");
    const note = parent.noteId ? this.db.select().from(notes).where(eq(notes.id, parent.noteId)).get() : undefined;
    if (!note) throw new Error("This task isn't in a note, so its steps can't be reordered");
    const byId = new Map(children.map((c) => [c.id, c]));
    await this.indexer.lock.run(note.path, async () => {
      const raw = await this.indexer.vault.read(note.path);
      const lines = splitLines(raw);
      const slots = children.map((c) => locateLine(lines, c)).sort((a, b) => a - b);
      if (slots.some((i) => i < 0)) throw new TaskLineConflictError(`Could not locate a step line in ${note.path}`);
      const lineById = new Map(children.map((c) => [c.id, lines[locateLine(lines, c)]!]));
      slots.forEach((slot, i) => { lines[slot] = lineById.get(orderedIds[i]!)!; });
      await this.indexer.vault.writeAtomic(note.path, lines.join(detectEol(raw)));
      await this.indexer.indexFileUnlocked(note.path);
    });
    void byId;
    return { order: orderedIds };
  }

  /**
   * Delete a project. Its note (projects/<slug>.md) goes to the trash. Its tasks elsewhere either
   * stay (the #project/<slug> tag is removed) or are deleted too. With keepTasks, open tasks that
   * lived inside the project note are moved to today's note first, so nothing open is lost.
   */
  async deleteProject(slug: string, opts: { keepTasks: boolean }): Promise<{ title: string; tasksDeleted: number; tasksKept: number }> {
    const p = this.db.select().from(projects).where(eq(projects.slug, slug)).get();
    if (!p) throw new TaskNotFoundError(`No project ${slug}`);
    const tagged = this.db.select().from(tasks).where(eq(tasks.projectId, p.id)).all().filter((t) => !t.parentTaskId);
    const notePath = `projects/${slug}.md`;
    const projectNote = this.db.select().from(notes).where(eq(notes.path, notePath)).get();
    let deleted = 0;
    let kept = 0;
    for (const t of tagged) {
      const inProjectNote = projectNote && t.noteId === projectNote.id;
      if (!opts.keepTasks) {
        if (!inProjectNote) await this.delete(t.id);
        deleted++;
        continue;
      }
      kept++;
      if (inProjectNote) {
        if (t.status === "done" || t.status === "cancelled") continue;
        const fresh = this.get(t.id);
        await this.create({ text: [fresh.title, fresh.priority < 4 ? `!p${fresh.priority}` : "", fresh.dueDate ? `📅 ${fresh.dueDate}` : "", fresh.dueTime ?? "", ...fresh.tags.filter((x) => x !== `project/${slug}`).map((x) => `#${x}`)].filter(Boolean).join(" ") });
      } else if (t.tags.includes(`project/${slug}`)) {
        await this.untag(t.id, `project/${slug}`);
      }
    }
    if (projectNote) await this.deleteNote(notePath);
    this.db.delete(projects).where(eq(projects.id, p.id)).run();
    return { title: p.title, tasksDeleted: deleted, tasksKept: kept };
  }

  /** Remove one #tag from a task's line. */
  private async untag(id: string, tag: string): Promise<void> {
    const task = this.get(id);
    const note = task.noteId ? this.db.select().from(notes).where(eq(notes.id, task.noteId)).get() : undefined;
    if (!note) return;
    await this.indexer.lock.run(note.path, async () => {
      const raw = await this.indexer.vault.read(note.path);
      const lines = splitLines(raw);
      const idx = locateLine(lines, task);
      if (idx < 0) return;
      const esc = tag.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
      lines[idx] = lines[idx]!.replace(new RegExp(`\\s#${esc}(?=\\s|$)`, "g"), "");
      await this.indexer.vault.writeAtomic(note.path, lines.join(detectEol(raw)));
      await this.indexer.indexFileUnlocked(note.path);
    });
  }

  /**
   * New project → `projects/<slug>.md` with `project:` frontmatter (that's what makes it a project
   * in the index) and an empty `## Tasks` section. Returns the existing file if there is one.
   */
  async createProject(rawName: string, now = new Date(), opts: { area?: ProjectArea } = {}): Promise<{ slug: string; path: string; created: boolean; area: ProjectArea }> {
    const name = singleLine(rawName).replace(/^#?project\//i, "").trim();
    if (!name) throw new ValidationError("Give the project a name first.");
    const slug = slugify(name) || `project-${sha256(name).slice(0, 8)}`;
    const path = `projects/${slug}.md`;
    const today = todayInTz(this.timeZone, now);
    // Explicit choice wins; otherwise a brand-new project auto-sorts by
    // name (CCNA/cyber/personal/Omni/OpenQuran → Personal, else Work).
    // Quick-add tag creation never reaches here, so it stays Work.
    const area = parseProjectArea(opts.area) ?? inferProjectArea(name, slug);
    let created = false;
    await this.indexer.lock.run(path, async () => {
      const vault = this.indexer.vault;
      if (!(await vault.exists(path))) {
        await vault.writeAtomic(path, `---\nproject: ${JSON.stringify(name)}\ntitle: ${JSON.stringify(name)}\ncreated: ${today}\narea: ${area}\ntags: [project]\n---\n\n# ${name}\n\n## Tasks\n\n## Updates\n\n## Location\n\n## People\n\n## Ideas\n\n## Visit reports\n`);
        created = true;
      }
      await this.indexer.indexFileUnlocked(path);
    });
    // Re-creating an existing name with an explicit section moves it there:
    // the user just told us where it belongs.
    const existing = this.db.select().from(projects).where(eq(projects.slug, slug)).get();
    if (!created && opts.area && existing && existing.area !== area) await this.setProjectArea(slug, area);
    const finalArea = this.db.select().from(projects).where(eq(projects.slug, slug)).get()?.area ?? area;
    return { slug, path, created, area: finalArea };
  }

  /** `/note Title\ncontent` → inbox/<slug>.md (append with a timestamp if it already exists). */
  async captureNote(rawTitle: string, content: string, now = new Date()): Promise<string> {
    const title = singleLine(rawTitle);
    if (!title) throw new ValidationError("Give the note a title first.");
    const today = todayInTz(this.timeZone, now);
    const path = `inbox/${slugify(title) || `note-${Date.now()}`}.md`;
    await this.indexer.lock.run(path, async () => {
      const vault = this.indexer.vault;
      let raw: string;
      if (await vault.exists(path)) {
        const existing = await vault.read(path);
        const eol = detectEol(existing);
        raw = `${existing.replace(/\s+$/, "")}${eol}${eol}### ${today} ${localTimeHHMM(this.timeZone, now)}${eol}${content.trim()}${eol}`;
      } else {
        raw = `---\ntitle: ${JSON.stringify(title)}\ncreated: ${today}\ntags: [inbox]\n---\n\n# ${title}\n\n${content.trim()}\n`;
      }
      await vault.writeAtomic(path, raw);
      await this.indexer.indexFileUnlocked(path);
    });
    return path;
  }

  /**
   * Replace a note's whole content (web editor). Refuses with NoteConflictError when the file
   * on disk no longer matches `expectedChecksum`, so an Obsidian edit is never overwritten.
   */
  async writeNote(path: string, content: string, expectedChecksum: string): Promise<void> {
    await this.indexer.lock.run(path, async () => {
      const vault = this.indexer.vault;
      const current = await vault.read(path);
      const sum = sha256(current);
      if (sum !== expectedChecksum) throw new NoteConflictError(sum);
      // Keep the file's line-ending style.
      const eol = detectEol(current);
      const normalised = eol === "\r\n" ? content.replace(/\r?\n/g, "\r\n") : content.replace(/\r\n/g, "\n");
      await vault.writeAtomic(path, normalised);
      await this.indexer.indexFileUnlocked(path);
    });
  }

  private async withNote(path: string, today: string, edit: (raw: string) => string): Promise<void> {
    await this.indexer.lock.run(path, async () => {
      const vault = this.indexer.vault;
      const raw = (await vault.exists(path)) ? await vault.read(path) : newNoteTemplate(path, today);
      await vault.writeAtomic(path, edit(raw));
      await this.indexer.indexFileUnlocked(path);
    });
  }
}

/** Find a task's current line: anchor first, then the last-known line, then an exact text match. */
export function locateLine(lines: string[], task: Pick<Task, "anchor" | "lineNumber" | "rawLine">): number {
  if (task.anchor) {
    const re = new RegExp(`\\s\\^${escapeRe(task.anchor)}\\s*$`);
    const i = lines.findIndex((l) => TASK_LINE_RE.test(l) && re.test(l));
    if (i >= 0) return i;
  }
  if (task.lineNumber != null && task.rawLine != null && lines[task.lineNumber] === task.rawLine) {
    return task.lineNumber;
  }
  if (task.rawLine != null) {
    const hits = lines.flatMap((l, i) => (l === task.rawLine ? [i] : []));
    if (hits.length === 1) return hits[0]!;
  }
  return -1;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function newNoteTemplate(path: string, today: string): string {
  const isDaily = path.startsWith("daily/");
  const fm = isDaily ? `---\ncreated: ${today}\ntags: [daily]\n---\n` : `---\ncreated: ${today}\n---\n`;
  return isDaily ? `${fm}\n## Tasks\n\n## Log\n` : `${fm}\n## Tasks\n`;
}

/**
 * Insert `line` at the end of the section under `## <heading>` (after its last non-blank line),
 * creating the heading at the end of the file if it doesn't exist.
 */
export function insertUnderHeading(raw: string, heading: string, line: string): string {
  const eol = detectEol(raw);
  const lines = splitLines(raw);
  const re = new RegExp(`^#{1,6}\\s+${escapeRe(heading)}\\s*$`, "i");
  const h = lines.findIndex((l) => re.test(l));
  if (h < 0) {
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    lines.push("", `## ${heading}`, line, "");
    return lines.join(eol);
  }
  let insertAt = h + 1;
  for (let i = h + 1; i < lines.length; i++) {
    if (/^#{1,6}\s/.test(lines[i]!)) break;
    if (lines[i]!.trim() !== "") insertAt = i + 1;
  }
  lines.splice(insertAt, 0, line);
  // Keep a blank line before the next heading for readability.
  if (lines[insertAt + 1] !== undefined && /^#{1,6}\s/.test(lines[insertAt + 1]!)) lines.splice(insertAt + 1, 0, "");
  if (lines[lines.length - 1] !== "") lines.push("");
  return lines.join(eol);
}

/** @deprecated use insertUnderHeading(raw, "Tasks", line) */
/** Replace the body of `## heading` (up to the next level-1/2 heading), or append the section. */
/** Replace ## Location, first normalising a near-miss hand-edited heading
 * (### Location / ## Locations:) so no orphan section is left behind. */
export function replaceLocationSection(raw: string, body: string): string {
  let done = false;
  const lines = splitLines(raw).map((l) => {
    if (!done && LOCATION_HEADING_RE.test(l)) { done = true; return "## Location"; }
    return l;
  });
  return replaceSection(lines.join(detectEol(raw)), "Location", body);
}

export function replaceSection(raw: string, heading: string, body: string): string {
  const eol = detectEol(raw);
  const lines = splitLines(raw);
  const esc = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^##\\s+${esc}\\s*$`, "i");
  const bodyLines = body.replace(/\r/g, "").split("\n");
  const start = lines.findIndex((l) => re.test(l));
  if (start < 0) {
    while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
    lines.push("", `## ${heading}`, ...bodyLines, "");
  } else {
    let end = start + 1;
    while (end < lines.length && !/^#{1,2}\s/.test(lines[end]!)) end++;
    lines.splice(start + 1, end - start - 1, ...bodyLines, "");
  }
  return lines.join(eol);
}

export const insertUnderTasksHeading = (raw: string, line: string) => insertUnderHeading(raw, "Tasks", line);

export { appendAnchor, removeAnchor };
