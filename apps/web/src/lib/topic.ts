import type { TaskCard, TopicLabel, TopicMeta, WorkDashboard, WorkDashboardProject } from "./types";

/** Pure topic-meta logic (labels, costs, template names, Gantt-lite maths).
 *  No I/O; every date function takes `now` so it stays unit-testable. */

export const TOPIC_LABELS: { value: TopicLabel; label: string }[] = [
  { value: "not_started", label: "Not started" },
  { value: "in_progress", label: "In progress" },
  { value: "waiting_client", label: "Waiting client" },
  { value: "waiting_material", label: "Waiting material" },
  { value: "blocked", label: "Blocked" },
  { value: "done", label: "Done" },
];

export const TOPIC_LABEL_WORD: Record<TopicLabel, string> = Object.fromEntries(
  TOPIC_LABELS.map((l) => [l.value, l.label]),
) as Record<TopicLabel, string>;

export const isTopicLabel = (v: unknown): v is TopicLabel =>
  TOPIC_LABELS.some((l) => l.value === v);

/** A card's topic meta: `topicMeta` is the server field; `topic` is the
 *  standalone alias for the same meta. */
export const topicOf = (t: Pick<TaskCard, "topic" | "topicMeta">): TopicMeta | null =>
  t.topicMeta ?? t.topic ?? null;

/** Standalone labels predate the contract set; fold aliases onto it. */
const LABEL_ALIASES: Record<string, TopicLabel> = {
  todo: "not_started", ready: "not_started", pending: "not_started", backlog: "not_started",
  doing: "in_progress",
};

/** A card's topic label, tolerating a missing topic (older/standalone data). */
export function topicLabelOf(t: Pick<TaskCard, "topic" | "topicMeta">): TopicLabel | null {
  const raw = topicOf(t)?.label as string | null | undefined;
  if (isTopicLabel(raw)) return raw;
  return raw ? LABEL_ALIASES[raw] ?? null : null;
}

/** Counts per label over a topic list, for the Summary filter chips. */
export function topicLabelCounts(topics: Pick<TaskCard, "topic" | "topicMeta">[]): Record<TopicLabel, number> {
  const counts = Object.fromEntries(TOPIC_LABELS.map((l) => [l.value, 0])) as Record<TopicLabel, number>;
  for (const t of topics) {
    const label = topicLabelOf(t);
    if (label) counts[label]++;
  }
  return counts;
}

/** Plain grouped number — the contract carries no currency, so none is invented. */
export const formatCost = (cost: number | null | undefined): string | null =>
  cost === null || cost === undefined || !Number.isFinite(cost)
    ? null
    : cost.toLocaleString("en-GB", { maximumFractionDigits: 2 });

export const topicCostTotal = (topics: Pick<TaskCard, "topic" | "topicMeta">[]): number =>
  topics.reduce((sum, t) => sum + (Number.isFinite(topicOf(t)?.cost) ? (topicOf(t)!.cost as number) : 0), 0);

/** Title of the topic this one depends on, looked up in the same project. */
export function dependsOnTitle(
  t: Pick<TaskCard, "topic" | "topicMeta">,
  siblings: Pick<TaskCard, "id" | "title">[],
): string | null {
  const id = topicOf(t)?.dependsOnId;
  if (!id) return null;
  return siblings.find((s) => s.id === id)?.title ?? null;
}

/** One-line topic details: "Waiting material · Cost 1,250 · Material: cable ·
 *  Supplier: X · Depends on: Survey". Empty when the topic has no meta. */
export function topicMetaParts(
  topic: TopicMeta | null | undefined,
  siblings: Pick<TaskCard, "id" | "title">[] = [],
): string[] {
  if (!topic) return [];
  const parts: string[] = [];
  const rawLabel = topic.label as string | null;
  const label = isTopicLabel(rawLabel) ? rawLabel : rawLabel ? LABEL_ALIASES[rawLabel] : undefined;
  if (label) parts.push(TOPIC_LABEL_WORD[label]);
  const cost = formatCost(topic.cost);
  if (cost) parts.push(`Cost ${cost}`);
  if (topic.material?.trim()) parts.push(`Material: ${topic.material.trim()}`);
  if (topic.supplier?.trim()) parts.push(`Supplier: ${topic.supplier.trim()}`);
  if (topic.dependsOnId) {
    const title = siblings.find((s) => s.id === topic.dependsOnId)?.title;
    parts.push(`Depends on: ${title ?? "a topic no longer in this project"}`);
  }
  return parts;
}

export const STANDARD_TOPICS = ["Survey", "Quote", "Material", "Installation", "Testing", "Handover"] as const;

/** Clean template rows for applying: trimmed, blanks dropped, duplicates
 *  (case-insensitive, first spelling wins) removed. */
export function cleanTemplateTopics(rows: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const row of rows) {
    const name = row.trim().replace(/\s+/g, " ");
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

// ------------------------------------------------------------ Gantt-lite
/** The window the timeline draws: a week of overdue run-up, then the next
 *  30 days. Older overdue items clamp to the left edge (still red). */
export const TIMELINE_PAST_DAYS = 7;
export const TIMELINE_FUTURE_DAYS = 30;
const DAY_MS = 86_400_000;

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** A topic's timeline date: the earlier of its due date and its next
 *  follow-up (the most urgent claim on attention), or null when undated. */
export function topicTimelineDate(
  t: Pick<TaskCard, "dueDate" | "followUp">,
): { date: Date; kind: "due" | "follow-up" } | null {
  const candidates: { date: Date; kind: "due" | "follow-up" }[] = [];
  if (t.dueDate) {
    const d = new Date(`${t.dueDate}T12:00:00`);
    if (Number.isFinite(d.getTime())) candidates.push({ date: startOfDay(d), kind: "due" });
  }
  const next = t.followUp?.snoozedUntil && t.followUp.nextAt && t.followUp.snoozedUntil > t.followUp.nextAt
    ? t.followUp.snoozedUntil
    : t.followUp?.nextAt;
  if (next) {
    const d = new Date(next);
    if (Number.isFinite(d.getTime())) candidates.push({ date: startOfDay(d), kind: "follow-up" });
  }
  candidates.sort((a, b) => a.date.getTime() - b.date.getTime());
  return candidates[0] ?? null;
}

export interface TimelineItem<T> {
  task: T;
  date: Date;
  kind: "due" | "follow-up";
  overdue: boolean;
  /** Dot position and bar span, as % of the track width. */
  dotPct: number;
  barLeftPct: number;
  barWidthPct: number;
}

export interface Timeline<T> {
  items: TimelineItem<T>[];
  /** Where "today" sits on the track, as %. */
  todayPct: number;
  /** Dated topics beyond the 30-day window (not drawn). */
  beyond: number;
  start: Date;
  end: Date;
}

/** Bars run from today to the date (future) or from the date to today
 *  (overdue); the dot sits on the date itself. Sorted by date. */
export function topicTimeline<T extends Pick<TaskCard, "dueDate" | "followUp">>(
  topics: T[],
  now: Date = new Date(),
): Timeline<T> {
  const today = startOfDay(now);
  const start = new Date(today.getTime() - TIMELINE_PAST_DAYS * DAY_MS);
  const end = new Date(today.getTime() + TIMELINE_FUTURE_DAYS * DAY_MS);
  const span = end.getTime() - start.getTime();
  const pct = (d: Date) => Math.min(100, Math.max(0, ((d.getTime() - start.getTime()) / span) * 100));
  const todayPct = pct(today);
  const items: TimelineItem<T>[] = [];
  let beyond = 0;
  for (const task of topics) {
    const hit = topicTimelineDate(task);
    if (!hit) continue;
    if (hit.date.getTime() > end.getTime()) { beyond++; continue; }
    const dotPct = pct(hit.date);
    items.push({
      task,
      date: hit.date,
      kind: hit.kind,
      overdue: hit.date.getTime() < today.getTime(),
      dotPct,
      barLeftPct: Math.min(dotPct, todayPct),
      barWidthPct: Math.abs(dotPct - todayPct),
    });
  }
  items.sort((a, b) => a.date.getTime() - b.date.getTime());
  return { items, todayPct, beyond, start, end };
}

// ------------------------------------------------------------ work dashboard
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** Normalize a /dashboard/work payload to the server shape. The standalone
 *  engine's older aggregate (remaining/stale-count/followUpsDue, no label
 *  split) maps onto it so the dashboard renders the same in both modes. */
export function normalizeWorkDashboard(raw: unknown): WorkDashboard {
  const d = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rawProjects = Array.isArray(d.projects) ? d.projects : [];
  const projects: WorkDashboardProject[] = rawProjects.map((entry) => {
    const p = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const open = num(p.open ?? p.remaining);
    const done = num(p.done);
    const waitingClient = num(p.waitingClient);
    const waitingMaterial = num(p.waitingMaterial);
    const labels = Object.fromEntries(TOPIC_LABELS.map((l) => [l.value, 0])) as Record<TopicLabel, number>;
    if (p.labels && typeof p.labels === "object") {
      for (const l of TOPIC_LABELS) labels[l.value] = num((p.labels as Record<string, unknown>)[l.value]);
    }
    return {
      id: str(p.id) ?? str(p.slug) ?? "",
      title: str(p.title) ?? "",
      slug: str(p.slug) ?? "",
      workType: str(p.workType),
      quoteNo: str(p.quoteNo),
      total: num(p.total ?? open + done),
      open,
      done,
      overdue: num(p.overdue),
      waitingClient,
      waitingMaterial,
      waiting: num(p.waiting ?? waitingClient + waitingMaterial),
      blocked: num(p.blocked),
      labels,
      stale: typeof p.stale === "boolean" ? p.stale : num(p.stale) > 0,
      lastActivity: str(p.lastActivity),
      followupsDue: num(p.followupsDue ?? p.followUpsDue),
      costTotal: num(p.costTotal),
    };
  });
  const t = (d.totals && typeof d.totals === "object" ? d.totals : {}) as Record<string, unknown>;
  const sum = (f: (p: WorkDashboardProject) => number) => projects.reduce((n, p) => n + f(p), 0);
  return {
    date: str(d.date) ?? "",
    generatedAt: str(d.generatedAt) ?? undefined,
    projects,
    totals: {
      projects: num(t.projects ?? projects.length),
      open: num(t.open ?? t.remaining ?? sum((p) => p.open)),
      done: num(t.done ?? sum((p) => p.done)),
      overdue: num(t.overdue ?? sum((p) => p.overdue)),
      waitingClient: num(t.waitingClient ?? sum((p) => p.waitingClient)),
      waitingMaterial: num(t.waitingMaterial ?? sum((p) => p.waitingMaterial)),
      waiting: num(t.waiting ?? sum((p) => p.waiting)),
      blocked: num(t.blocked ?? sum((p) => p.blocked)),
      stale: num(t.stale ?? projects.filter((p) => p.stale).length),
      followupsDue: num(t.followupsDue ?? t.followUpsDue ?? sum((p) => p.followupsDue)),
      costTotal: num(t.costTotal ?? sum((p) => p.costTotal)),
    },
  };
}
