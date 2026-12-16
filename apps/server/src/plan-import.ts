/**
 * Plan import: a portable JSON plan (project + dated tasks + booked starts +
 * habit + weekly goal + notes) that can be previewed, then applied.
 * See docs/PLAN_IMPORT.md for the format. Re-importing the same file is
 * idempotent-ish: tasks are skipped when a task with the same title already
 * exists in the same project, existing habits/notes are left alone, and
 * nothing the user edited afterwards is overwritten.
 */
import { isRealDate, isRealTime, listTasks, slugify, ValidationError, zonedToInstant } from "@omnicore/core";
import { z } from "zod";
import { setPlan, SESSION_LENGTHS } from "./antipro.js";
import type { AppContext } from "./context.js";
import { createHabit, HabitConfigSchema, HABIT_TEMPLATES, listHabits } from "./habits.js";
import { PRAYER_METHODS } from "./prayer.js";

const DateStr = z.string().refine(isRealDate, "not a real calendar date (YYYY-MM-DD)");
const TimeStr = z.string().refine(isRealTime, "not a real time (HH:mm)");
const Timezone = z.string().min(1).max(64).refine((tz) => {
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; }
}, "not an IANA timezone (e.g. Asia/Riyadh)");
// Titles become markdown task lines, so inline-metadata tokens would be eaten
// by the parser instead of staying in the title. Reject them up front.
const Title = z.string().trim().min(1).max(200).refine(
  (t) => !/(^|\s)(#[^\s#]+|!p[1-4](?=\s|$)|📅|✅|🔁)/.test(t) && !/\s\^[A-Za-z0-9-]+\s*$/.test(t),
  "title must not contain #tags, !p1-!p4, 📅/✅/🔁 or a trailing ^anchor — use the tags/priority/date fields",
);

export const PlanTaskSchema = z.object({
  title: Title,
  /** Project name override; defaults to the plan's project. */
  project: z.string().trim().min(1).max(80).optional(),
  dueDate: DateStr.optional(),
  dueTime: TimeStr.optional(),
  priority: z.number().int().min(1).max(4).optional(),
  tags: z.array(z.string().regex(/^[\p{L}\p{N}_/-]+$/u, "tag: letters, numbers, _ / - only")).max(10).optional(),
  bookedStart: z.object({
    date: DateStr,
    time: TimeStr,
    /** Defaults to the plan timezone, then the server timezone. */
    timezone: Timezone.optional(),
    sessionMinutes: z.number().int().refine((n) => (SESSION_LENGTHS as readonly number[]).includes(n),
      `sessionMinutes must be one of ${SESSION_LENGTHS.join(", ")}`).optional(),
    trigger: z.string().trim().max(120).optional(),
    firstStep: z.string().trim().max(200).optional(),
  }).optional(),
  /** Stored as the task's first update (remark), e.g. a note template. */
  note: z.string().trim().max(4000).optional(),
}).strict();

export const PlanFileSchema = z.object({
  kind: z.literal("omnicore-plan"),
  version: z.literal(1),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).optional(),
  timezone: Timezone.optional(),
  project: z.object({ name: z.string().trim().min(1).max(80) }).strict(),
  weeklyGoal: z.object({
    label: z.string().trim().min(1).max(120),
    target: z.number().positive().max(100000),
    unit: z.string().trim().max(40).optional(),
  }).strict().optional(),
  habit: z.object({
    name: z.string().trim().min(1).max(80),
    /** Habit template to create (prayer, reading, …); omit for a plain tick habit. */
    template: z.enum(HABIT_TEMPLATES).optional(),
    /** Template settings (daily target, book, prayer location/method, …). */
    config: HabitConfigSchema.optional(),
  }).strict().optional(),
  tasks: z.array(PlanTaskSchema).min(1).max(500),
  notes: z.array(z.object({
    title: z.string().trim().min(1).max(200),
    content: z.string().max(100_000),
  }).strict()).max(50).optional(),
}).strict();

export type PlanFile = z.infer<typeof PlanFileSchema>;
export type PlanTask = z.infer<typeof PlanTaskSchema>;

/** Parse + validate an uploaded plan. Throws ValidationError with a readable message. */
export function parsePlanFile(raw: unknown): PlanFile {
  const r = PlanFileSchema.safeParse(raw);
  if (!r.success) {
    const first = r.error.issues.slice(0, 5)
      .map((i) => `${i.path.join(".") || "plan"}: ${i.message}`).join("; ");
    throw new ValidationError(`Not a valid plan file — ${first}`);
  }
  const seen = new Set<string>();
  for (const t of r.data.tasks) {
    const key = taskKey(t.title, t.project ?? r.data.project.name);
    if (seen.has(key)) throw new ValidationError(`Plan has two tasks titled "${t.title}" in the same project`);
    seen.add(key);
  }
  return r.data;
}

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
const taskKey = (title: string, projectName: string) => `${slugify(projectName)}::${norm(title)}`;

function existingTaskKeys(ctx: AppContext): Set<string> {
  const slugs = new Map(
    (ctx.db.$client.prepare("SELECT id, slug FROM projects").all() as { id: string; slug: string }[])
      .map((p) => [p.id, p.slug]),
  );
  const keys = new Set<string>();
  for (const t of listTasks(ctx.db, { limit: 2000 })) {
    const slug = t.projectId ? slugs.get(t.projectId) : undefined;
    // Tasks created before their project note existed carry a #project/<slug> tag instead.
    const tagSlug = t.tags.find((x) => x.startsWith("project/"))?.slice("project/".length);
    const s = slug ?? tagSlug;
    if (s) keys.add(`${s}::${norm(t.title)}`);
  }
  return keys;
}

function notePathFor(title: string): string {
  return `inbox/${slugify(title) || "note"}.md`;
}
function noteExists(ctx: AppContext, title: string): boolean {
  const row = ctx.db.$client.prepare("SELECT id FROM notes WHERE path = ?").get(notePathFor(title));
  return !!row;
}

export interface PlanPreview {
  name: string;
  project: string;
  projectExists: boolean;
  timezone: string;
  tasks: { total: number; new: number; duplicates: number; duplicateTitles: string[]; firstDate: string | null; lastDate: string | null; bookedStarts: number };
  habit: { name: string; template: string | null; exists: boolean } | null;
  weeklyGoal: { label: string; target: number; unit?: string } | null;
  notes: { title: string; exists: boolean }[];
}

/** What applying this plan would do, without writing anything. */
export function previewPlan(ctx: AppContext, plan: PlanFile): PlanPreview {
  const existing = existingTaskKeys(ctx);
  const dupes = plan.tasks.filter((t) => existing.has(taskKey(t.title, t.project ?? plan.project.name)));
  const dates = plan.tasks.map((t) => t.dueDate).filter((d): d is string => !!d).sort();
  const projectRow = ctx.db.$client.prepare("SELECT id FROM projects WHERE slug = ?").get(slugify(plan.project.name));
  return {
    name: plan.name,
    project: plan.project.name,
    projectExists: !!projectRow,
    timezone: plan.timezone ?? ctx.config.TIMEZONE,
    tasks: {
      total: plan.tasks.length,
      new: plan.tasks.length - dupes.length,
      duplicates: dupes.length,
      duplicateTitles: dupes.slice(0, 10).map((t) => t.title),
      firstDate: dates[0] ?? null,
      lastDate: dates[dates.length - 1] ?? null,
      bookedStarts: plan.tasks.filter((t) => t.bookedStart).length,
    },
    habit: plan.habit
      ? { name: plan.habit.name, template: plan.habit.template ?? null, exists: listHabits(ctx).some((h) => norm(h.name) === norm(plan.habit!.name)) }
      : null,
    weeklyGoal: plan.weeklyGoal ?? null,
    notes: (plan.notes ?? []).map((n) => ({ title: n.title, exists: noteExists(ctx, n.title) })),
  };
}

export interface PlanImportResult {
  project: string;
  projectCreated: boolean;
  tasksCreated: number;
  tasksSkippedDuplicates: number;
  bookedStartsSet: number;
  /** Booked starts already in the past at import time: task kept, start skipped. */
  bookedStartsSkippedPast: number;
  habitCreated: boolean;
  weeklyGoal: { label: string; target: number; unit?: string } | null;
  notesCreated: number;
  notesSkippedExisting: number;
}

/** Apply a validated plan. Safe to re-run: duplicates/existing items are skipped. */
export async function importPlan(ctx: AppContext, plan: PlanFile): Promise<PlanImportResult> {
  const tz = plan.timezone ?? ctx.config.TIMEZONE;
  const existing = existingTaskKeys(ctx);
  const projects = new Map<string, { slug: string; created: boolean }>();
  const ensureProject = async (name: string) => {
    const slug = slugify(name);
    if (!projects.has(slug)) projects.set(slug, await ctx.tasks.createProject(name));
    return projects.get(slug)!;
  };

  const main = await ensureProject(plan.project.name);
  let created = 0, skipped = 0, booked = 0, bookedPast = 0;
  for (const t of plan.tasks) {
    const projectName = t.project ?? plan.project.name;
    if (existing.has(taskKey(t.title, projectName))) { skipped++; continue; }
    const proj = await ensureProject(projectName);
    const text = [
      t.title,
      t.priority && t.priority < 4 ? `!p${t.priority}` : "",
      t.dueDate ? `📅 ${t.dueDate}${t.dueTime ? ` ${t.dueTime}` : ""}` : "",
      ...(t.tags ?? []).map((x) => `#${x}`),
    ].filter(Boolean).join(" ");
    const task = await ctx.tasks.create({ text, projectSlug: proj.slug });
    existing.add(taskKey(t.title, projectName));
    created++;
    if (t.note) ctx.tasks.addRemark(task.id, t.note, "system");
    if (t.bookedStart) {
      const startAt = zonedToInstant(t.bookedStart.date, t.bookedStart.time, t.bookedStart.timezone ?? tz);
      if (startAt.getTime() <= Date.now() - 60_000) {
        bookedPast++;
      } else {
        setPlan(ctx, task.id, {
          startAt: startAt.toISOString(),
          sessionMinutes: t.bookedStart.sessionMinutes ?? 25,
          triggerText: t.bookedStart.trigger ?? null,
          firstStep: t.bookedStart.firstStep ?? null,
        });
        booked++;
      }
    }
  }

  let habitCreated = false;
  if (plan.habit && !listHabits(ctx).some((h) => norm(h.name) === norm(plan.habit!.name))) {
    createHabit(ctx, { name: plan.habit.name, template: plan.habit.template, config: plan.habit.config });
    habitCreated = true;
  }

  // No weekly-goal entity yet: keep it with the plan's project in the settings
  // table (same pattern as pausedUntil) so it survives and can be read back.
  if (plan.weeklyGoal) {
    ctx.db.$client.prepare(
      "INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    ).run(`planWeeklyGoal:${main.slug}`, JSON.stringify(plan.weeklyGoal), new Date().toISOString());
  }

  let notesCreated = 0, notesSkipped = 0;
  for (const n of plan.notes ?? []) {
    if (noteExists(ctx, n.title)) { notesSkipped++; continue; }
    await ctx.tasks.captureNote(n.title, n.content);
    notesCreated++;
  }

  return {
    project: plan.project.name,
    projectCreated: main.created,
    tasksCreated: created,
    tasksSkippedDuplicates: skipped,
    bookedStartsSet: booked,
    bookedStartsSkippedPast: bookedPast,
    habitCreated,
    weeklyGoal: plan.weeklyGoal ?? null,
    notesCreated,
    notesSkippedExisting: notesSkipped,
  };
}

// ------------------------------------------------- generated format docs
// The example, JSON Schema and AI prompt below are GENERATED from
// PlanFileSchema (and the habit-template / prayer-method registries), so a
// new field or template shows up in Settings -> Import/Export automatically.
// Never hand-write a second copy of the format anywhere (see AGENTS.md).

/** JSON Schema for the plan file, generated from the zod schema. */
export function planFormatSchema(): Record<string, unknown> {
  return z.toJSONSchema(PlanFileSchema) as Record<string, unknown>;
}

/** A complete example plan exercising every top-level field. Validated by tests. */
export function planFormatExample(): PlanFile {
  const example = {
    kind: "omnicore-plan",
    version: 1,
    name: "Example plan — delete the parts you don't need",
    description: "Generated from the plan schema in the app; every field shown is optional except kind, version, name, project and tasks.",
    timezone: "Asia/Riyadh",
    project: { name: "Example Project" },
    weeklyGoal: { label: "Lessons finished", target: 12, unit: "lessons/week" },
    habit: {
      name: "Prayer",
      template: "prayer",
      config: {
        dailyTarget: 5, lat: 21.4225, lng: 39.8262, locationLabel: "Makkah",
        method: "umm-al-qura", asrSchool: "shafii", adhanTone: true,
        reminders: { fajr: true, dhuhr: true, asr: true, maghrib: true, isha: true },
        silent: { fajr: false },
      },
    },
    tasks: [
      {
        title: "Day 1: first lesson + lab",
        project: "Example Project",
        dueDate: "2027-01-04",
        dueTime: "21:30",
        priority: 2,
        tags: ["lesson"],
        bookedStart: {
          date: "2027-01-04", time: "19:00", timezone: "Asia/Riyadh",
          sessionMinutes: 50, trigger: "After dinner", firstStep: "Open the Day 1 video",
        },
        note: "Learned: / Got stuck on: / Lab:",
      },
    ],
    notes: [{ title: "Example plan — how this works", content: "# How this works\nTwo lessons a day, Fridays off." }],
  };
  return parsePlanFile(example);
}

/**
 * Copy-paste prompt for any AI chat to generate a plan file. Built from the
 * schema's field lists + the generated JSON Schema, so it cannot go stale
 * when the format grows.
 */
export function planAiPrompt(): string {
  const top = Object.keys(PlanFileSchema.shape);
  const task = Object.keys(PlanTaskSchema.shape);
  const habit = Object.keys((PlanFileSchema.shape.habit as z.ZodOptional<z.ZodObject>).unwrap().shape);
  const config = Object.keys(HabitConfigSchema.shape);
  return [
    "Write an OmniCore plan file: a single JSON object I can import into the OmniCore app (Settings -> Import a plan). Output ONLY the JSON, no explanation.",
    "",
    `Top-level fields: ${top.join(", ")}.`,
    `kind must be "omnicore-plan" and version must be 1. name and project.name are required; tasks must contain at least one task. Unknown fields are rejected, so use only the fields listed here.`,
    `Each task may use: ${task.join(", ")}.`,
    "Task rules: title is plain text with NO #tags, !p1-!p4, emoji date tokens or trailing ^anchor inside it (use the tags/priority/dueDate fields). dueDate is YYYY-MM-DD and must be a real calendar date; dueTime and bookedStart.time are HH:mm (24h). priority is 1 (highest) to 4. tags use letters, numbers, _ / - only. bookedStart.sessionMinutes must be one of 5, 10, 25, 50. bookedStart.timezone and the top-level timezone are IANA names like Asia/Riyadh. No two tasks may share the same title in the same project. Limits: at most 500 tasks and 50 notes.",
    `The optional habit may use: ${habit.join(", ")}. template is one of: ${HABIT_TEMPLATES.join(", ")} (omit template for a plain tick habit). habit.config may use: ${config.join(", ")}.`,
    `For a prayer habit, config.method is one of: ${Object.keys(PRAYER_METHODS).join(", ")}; config.asrSchool is "shafii" or "hanafi"; config.lat/lng are the prayer location coordinates. For reading, set config.bookName, config.totalPages and config.dailyTarget (pages per day). dailyTarget is the amount that counts as done for a day, in config.unit (pages, minutes, glasses, hours...).`,
    "notes[] items have title and content (Markdown). weeklyGoal has label, target and optional unit.",
    "",
    "Example of a valid file:",
    JSON.stringify(planFormatExample(), null, 2),
    "",
    "JSON Schema for the format:",
    JSON.stringify(planFormatSchema()),
    "",
    "My plan: [describe your goal, dates, days off, daily start time and timezone here]",
  ].join("\n");
}
