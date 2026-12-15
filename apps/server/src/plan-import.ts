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
import { createHabit, listHabits } from "./daily.js";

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
  habit: z.object({ name: z.string().trim().min(1).max(80) }).strict().optional(),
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
  habit: { name: string; exists: boolean } | null;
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
      ? { name: plan.habit.name, exists: listHabits(ctx).some((h) => norm(h.name) === norm(plan.habit!.name)) }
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
    createHabit(ctx, plan.habit.name);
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
