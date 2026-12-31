import type { TaskStatus } from "../db/schema.js";
import { singleLine } from "../markdown/tasks.js";

/**
 * Topic meta (0.9.26): the work-topic layer on a task — where a topic
 * stands (label), what it costs, material/supplier, and which other
 * topic in the same project it waits on (dependsOnId). Stored as JSON
 * in tasks.topic_meta (migration 0022) — DB-only state like remarks
 * and follow_up, preserved across re-index. NULL = no topic meta.
 *
 * The label and the task status are two views of one state and are
 * kept in sync by TaskService (file-first where the status changes):
 *   done            -> status done
 *   blocked,
 *   waiting_client,
 *   waiting_material -> status blocked
 *   in_progress     -> status in_progress
 *   not_started     -> status ready (backlog stays backlog)
 */
export const TOPIC_LABELS = [
  "not_started",
  "in_progress",
  "waiting_client",
  "waiting_material",
  "blocked",
  "done",
] as const;
export type TopicLabel = (typeof TOPIC_LABELS)[number];

export interface TopicMeta {
  label: TopicLabel;
  /** Topic cost (plain number, currency is the user's); null = not priced. */
  cost: number | null;
  material: string | null;
  supplier: string | null;
  /** Task id in the same project this topic waits on; null = no dependency. */
  dependsOnId: string | null;
  updatedAt: string;
}

/** Partial update: omitted fields keep their current value, null clears a field. */
export interface TopicMetaInput {
  label?: TopicLabel | null;
  cost?: number | null;
  material?: string | null;
  supplier?: string | null;
  dependsOnId?: string | null;
}

export const isTopicLabel = (v: unknown): v is TopicLabel =>
  typeof v === "string" && (TOPIC_LABELS as readonly string[]).includes(v);

const cleanText = (v: string | null | undefined, max: number, what: string): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw new Error(`${what} must be text.`);
  const t = singleLine(v).replace(/\s+/g, " ").trim();
  if (t.length > max) throw new Error(`${what} is too long — shorten it to ${max} characters or less.`);
  return t || null;
};

const cleanCost = (v: number | null | undefined): number | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1e12)
    throw new Error("Cost must be a number, 0 or more.");
  return v;
};

/**
 * Merge a partial input over the current meta (or the not_started
 * defaults when there is none). Throws Error with a user-facing
 * message on bad input; the service maps that to ValidationError.
 * Dependency existence/project/cycle checks need the DB and live in
 * TaskService.setTopicMeta.
 */
export function makeTopicMeta(
  input: TopicMetaInput,
  existing: TopicMeta | null,
  now = new Date(),
): TopicMeta {
  const base: TopicMeta = existing ?? {
    label: "not_started",
    cost: null,
    material: null,
    supplier: null,
    dependsOnId: null,
    updatedAt: now.toISOString(),
  };
  if (input.label !== undefined && input.label !== null && !isTopicLabel(input.label))
    throw new Error(`Label must be one of: ${TOPIC_LABELS.join(", ")}.`);
  const dependsOnId =
    input.dependsOnId === undefined ? base.dependsOnId : cleanText(input.dependsOnId, 128, "Dependency");
  return {
    label: input.label ?? base.label,
    cost: input.cost === undefined ? base.cost : cleanCost(input.cost),
    material: input.material === undefined ? base.material : cleanText(input.material, 500, "Material"),
    supplier: input.supplier === undefined ? base.supplier : cleanText(input.supplier, 500, "Supplier"),
    dependsOnId,
    updatedAt: now.toISOString(),
  };
}

/** Defensive parse of a stored JSON value (object or string); junk → null. */
export function parseTopicMeta(raw: unknown): TopicMeta | null {
  let v: unknown = raw;
  if (typeof v === "string") {
    if (!v.trim()) return null;
    try { v = JSON.parse(v); } catch { return null; }
  }
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (!isTopicLabel(o.label)) return null;
  const text = (x: unknown): string | null =>
    typeof x === "string" && x.trim() ? x : null;
  const updatedAt =
    typeof o.updatedAt === "string" && !Number.isNaN(Date.parse(o.updatedAt))
      ? new Date(o.updatedAt).toISOString()
      : new Date(0).toISOString();
  return {
    label: o.label,
    cost: typeof o.cost === "number" && Number.isFinite(o.cost) && o.cost >= 0 ? o.cost : null,
    material: text(o.material),
    supplier: text(o.supplier),
    dependsOnId: text(o.dependsOnId),
    updatedAt,
  };
}

/** Status a label implies. not_started keeps a backlog task in backlog. */
export function statusForTopicLabel(label: TopicLabel, current: TaskStatus): TaskStatus {
  switch (label) {
    case "done": return "done";
    case "blocked":
    case "waiting_client":
    case "waiting_material": return "blocked";
    case "in_progress": return "in_progress";
    case "not_started": return current === "backlog" ? "backlog" : "ready";
  }
}

/**
 * Label a status change implies, or null to leave the label alone.
 * Blocked is ambiguous (plain blocked vs waiting on client/material),
 * so a waiting_* label survives a move to blocked; cancelled keeps
 * whatever label it had.
 */
export function labelForTaskStatus(status: TaskStatus, current: TopicLabel): TopicLabel | null {
  switch (status) {
    case "done": return "done";
    case "in_progress": return "in_progress";
    case "blocked":
      return current === "waiting_client" || current === "waiting_material" ? null : "blocked";
    case "ready":
    case "backlog": return "not_started";
    case "cancelled": return null;
  }
}
