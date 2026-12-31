import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { ProjectArea } from "../tasks/area.js";
import type { FollowUp } from "../tasks/followup.js";
import type { TopicMeta } from "../tasks/topic.js";

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;

export const TASK_STATUSES = ["backlog", "ready", "in_progress", "blocked", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export type Remark = { at: string; text: string; source: "web" | "telegram" | "markdown" | "system" };
export const TASK_KINDS = ["task", "inquiry"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  slug: text("slug").notNull().unique(),
  status: text("status").notNull().default("active"),
  /** Project location (## Location in the project note): label + maps URL. Not a person field. */
  locationLabel: text("location_label"),
  locationUrl: text("location_url"),
  /** Personal / Work section (`area:` frontmatter in the project note indexes here). */
  area: text("area").$type<ProjectArea>().notNull().default("work"),
  /** When the area last changed; snapshot merge lets the newer move win. */
  areaUpdatedAt: text("area_updated_at"),
  /** Work type + Quote No (work_type:/quote_no: frontmatter indexes here). */
  workType: text("work_type"),
  quoteNo: text("quote_no"),
  workInfoUpdatedAt: text("work_info_updated_at"),
  /** Follow-up JSON (migration 0021); null = none. DB-only, like remarks. */
  followUp: text("follow_up", { mode: "json" }).$type<FollowUp | null>(),
  /** Manual position in the projects list; null = never reordered. */
  sortOrder: integer("sort_order"),
  createdAt: text("created_at").notNull().default(now),
});

/** Index of `## People` in the project note (Markdown is the source of truth). */
export const projectPeople = sqliteTable(
  "project_people",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    role: text("role"),
    phone: text("phone"),
    /** Deprecated pre-0.9.17 person location; migrated to projects.location_label, kept null. */
    location: text("location"),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [index("project_people_project_idx").on(t.projectId)],
);

export const milestones = sqliteTable(
  "milestones",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    targetDate: text("target_date"),
    status: text("status").notNull().default("open"),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [index("milestones_project_idx").on(t.projectId)],
);

export const notes = sqliteTable("notes", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  /** Vault-relative POSIX path, e.g. `daily/2026-11-11.md`. */
  path: text("path").notNull().unique(),
  frontmatter: text("frontmatter", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
  content: text("content").notNull(),
  checksum: text("checksum").notNull(),
  updatedAt: text("updated_at").notNull().default(now),
});

export const tasks = sqliteTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
    milestoneId: text("milestone_id").references(() => milestones.id, { onDelete: "set null" }),
    noteId: text("note_id").references(() => notes.id, { onDelete: "cascade" }),
    parentTaskId: text("parent_task_id"),
    title: text("title").notNull(),
    /** "task" (default) or "inquiry": something to check/ask later, grouped in More → Inquiry.
     *  An inquiry is answered when status is done; the answer record is kept. */
    kind: text("kind").$type<TaskKind>().notNull().default("task"),
    /** Person in the project's ## People (project info); contact details live there, not here. */
    inquiryPersonId: text("inquiry_person_id"),
    /** Legacy pre-0.9.16 per-inquiry contact fields; migrated into ## People, then cleared. */
    inquiryContact: text("inquiry_contact"),
    /** Technician / Engineer / free text role of the person to ask. */
    inquiryRole: text("inquiry_role"),
    inquiryPhone: text("inquiry_phone"),
    inquiryLocation: text("inquiry_location"),
    inquiryAnswer: text("inquiry_answer"),
    inquiryAnsweredAt: text("inquiry_answered_at"),
    status: text("status").$type<TaskStatus>().notNull().default("ready"),
    /** 1 (highest) … 4 (lowest). */
    priority: integer("priority").notNull().default(4),
    /** YYYY-MM-DD, local to the configured TIMEZONE. */
    dueDate: text("due_date"),
    /** HH:mm, optional. */
    dueTime: text("due_time"),
    tags: text("tags", { mode: "json" }).$type<string[]>().notNull().default([]),
    rolloverCount: integer("rollover_cnt").notNull().default(0),
    remarks: text("remarks", { mode: "json" }).$type<Remark[]>().notNull().default([]),
    /** Follow-up JSON (migration 0021); null = none. DB-only, like remarks. */
    followUp: text("follow_up", { mode: "json" }).$type<FollowUp | null>(),
    /** Topic meta JSON (migration 0022); null = none. DB-only, like remarks. */
    topicMeta: text("topic_meta", { mode: "json" }).$type<TopicMeta | null>(),
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    /** 0–100, set via "Partial" actions. Subtask completion is computed separately. */
    progress: integer("progress").notNull().default(0),
    /** Manual position within its project (drag reorder); null = never reordered. */
    sortOrder: integer("sort_order"),
    /** Nagging is suppressed until this instant (ISO). */
    snoozedUntil: text("snoozed_until"),
    /** Last explicit user action (remark, partial, snooze…) — resets the nag timer. */
    lastActionAt: text("last_action_at"),
    /** Obsidian-Tasks style rule, e.g. "every week", "every weekday", "every 2 days when done". */
    recurrence: text("recurrence"),
    // --- markdown sync bookkeeping ---
    /** Obsidian block id (without the ^), stable identity across edits. */
    anchor: text("anchor"),
    /** 0-based line index at last index. A hint only; anchor/rawLine are authoritative. */
    lineNumber: integer("line_number"),
    /** Exact source line at last sync, used to locate the line when no anchor exists. */
    rawLine: text("raw_line"),
    /** Order of this task within its note, used for anchor-less matching. */
    ordinal: integer("ordinal"),
    completedAt: text("completed_at"),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [
    index("tasks_note_idx").on(t.noteId),
    index("tasks_project_idx").on(t.projectId),
    index("tasks_status_due_idx").on(t.status, t.dueDate),
    uniqueIndex("tasks_anchor_uq").on(t.anchor),
  ],
);

export const noteLinks = sqliteTable(
  "note_links",
  {
    id: text("id").primaryKey(),
    sourceNoteId: text("source_note_id").notNull().references(() => notes.id, { onDelete: "cascade" }),
    targetTitle: text("target_title").notNull(),
    heading: text("heading"),
    /** Null when the link is dangling (target note doesn't exist yet). */
    targetNoteId: text("target_note_id").references(() => notes.id, { onDelete: "set null" }),
  },
  (t) => [index("links_source_idx").on(t.sourceNoteId), index("links_target_idx").on(t.targetNoteId)],
);

export const remindersLog = sqliteTable(
  "reminders_log",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id").notNull().references(() => tasks.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    stateSent: text("state_sent").notNull(),
    ackAt: text("ack_at"),
    chatId: text("chat_id"),
    messageId: integer("message_id"),
    sentAt: text("sent_at").notNull().default(now),
  },
  (t) => [index("reminders_task_idx").on(t.taskId)],
);

export type Project = typeof projects.$inferSelect;
export type ProjectPersonRow = typeof projectPeople.$inferSelect;
export type Note = typeof notes.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type NewTask = typeof tasks.$inferInsert;
export type ReminderLog = typeof remindersLog.$inferSelect;
