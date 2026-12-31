/**
 * Work-window helpers for the server surfaces (Telegram, notification
 * center/schedule, digests): which area is in force, whether a task or
 * project is held right now, and which follow-ups are due.
 * Core logic lives in packages/core/src/tasks/windows.ts + followup.ts.
 */
import {
  areaVisible, currentArea, followUpDue, listTasks, parseFollowUp, projects,
  type ProjectArea, type Task, type WorkWindow,
} from "@omnicore/core";
import type { AppContext } from "./context.js";

export interface WindowState {
  win: WorkWindow;
  /** Area in force now; null when the window is disabled. */
  area: ProjectArea | null;
}

export function windowState(ctx: AppContext, now = new Date()): WindowState {
  const win = ctx.settings.workWindow(now);
  return { win, area: currentArea(win, now, ctx.config.TIMEZONE) };
}

/** projectId → area/title/slug for every project (small table, read fresh). */
export function projectAreas(ctx: AppContext) {
  return new Map(ctx.db.select().from(projects).all().map((p) => [p.id, p]));
}

type AreaMap = ReturnType<typeof projectAreas>;

/** A task's area: its project's, or personal when it has no project. */
export const taskArea = (t: Pick<Task, "projectId">, areas: AreaMap): ProjectArea =>
  (t.projectId ? areas.get(t.projectId)?.area : undefined) ?? "personal";

/** May this task show/remind now? Held-area tasks wait, unless p1/pinned. */
export function taskVisible(ctx: AppContext, t: Task, areas: AreaMap, now = new Date(), win?: WorkWindow): boolean {
  return areaVisible(win ?? ctx.settings.workWindow(now), taskArea(t, areas), now, ctx.config.TIMEZONE, {
    priority: t.priority,
    pinned: t.pinned,
  });
}

export const filterVisible = <T extends Task>(ctx: AppContext, rows: T[], now = new Date()): T[] => {
  const areas = projectAreas(ctx);
  const win = ctx.settings.workWindow(now);
  return rows.filter((t) => taskVisible(ctx, t, areas, now, win));
};

/** Filter a todayView's open lists to the current area (p1/pinned break through). */
export function filterTodayView<V extends { overdue: Task[]; dueToday: Task[]; pinned: Task[] }>(
  ctx: AppContext,
  v: V,
  now = new Date(),
): V {
  return {
    ...v,
    overdue: filterVisible(ctx, v.overdue, now),
    dueToday: filterVisible(ctx, v.dueToday, now),
    pinned: filterVisible(ctx, v.pinned, now),
  };
}

export interface DueFollowUps {
  tasks: { task: Task; projectTitle: string | null; area: ProjectArea; followUp: ReturnType<typeof parseFollowUp> }[];
  projects: { slug: string; title: string; area: ProjectArea; followUp: ReturnType<typeof parseFollowUp> }[];
}

/** Follow-ups due now and not held by the work window (for digests/menus). */
export function dueFollowUps(ctx: AppContext, now = new Date()): DueFollowUps {
  const areas = projectAreas(ctx);
  const win = ctx.settings.workWindow(now);
  const tasks = listTasks(ctx.db, { limit: 2000 })
    .filter((t) =>
      !t.parentTaskId &&
      ["backlog", "ready", "in_progress", "blocked"].includes(t.status) &&
      followUpDue(parseFollowUp(t.followUp), t.remarks.at(-1)?.at, now) &&
      taskVisible(ctx, t, areas, now, win))
    .map((t) => ({
      task: t,
      projectTitle: t.projectId ? areas.get(t.projectId)?.title ?? null : null,
      area: taskArea(t, areas),
      followUp: parseFollowUp(t.followUp),
    }));
  const projs = [...areas.values()]
    .filter((p) => followUpDue(parseFollowUp(p.followUp), null, now) && areaVisible(win, p.area, now, ctx.config.TIMEZONE))
    .map((p) => ({ slug: p.slug, title: p.title, area: p.area, followUp: parseFollowUp(p.followUp) }));
  return { tasks, projects: projs };
}

/** Plain-text lines for a digest's follow-up section (empty when none due). */
export function followUpLines(ctx: AppContext, now = new Date()): string[] {
  const due = dueFollowUps(ctx, now);
  return [
    ...due.tasks.map(({ task, projectTitle }) => `🔁 Follow-up: ${task.title}${projectTitle ? ` (${projectTitle})` : ""}`),
    ...due.projects.map((p) => `🔁 Follow-up: ${p.title} (project)`),
  ];
}
