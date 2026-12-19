import type { DB } from "../db/client.js";

/** Scopes a client may reorder. Dates are the list's day (YYYY-MM-DD). */
export const ORDER_SCOPE_RE = /^(board:(backlog|ready|in_progress|blocked|done)|today:(pinned|attention|later)|upcoming:\d{4}-\d{2}-\d{2}|agenda:(overdue|\d{4}-\d{2}-\d{2})|focus|inbox)$/;

/** Sort rows by saved manual position for `scope`; unlisted rows keep their
 * incoming order after the listed ones (stable). */
export function applyTaskOrder<T extends { id: string }>(db: DB, scope: string, rows: T[]): T[] {
  const saved = db.$client.prepare("SELECT task_id AS id, position FROM task_orders WHERE scope = ?").all(scope) as { id: string; position: number }[];
  if (!saved.length) return rows;
  const pos = new Map(saved.map((r) => [r.id, r.position]));
  return rows
    .map((r, i) => ({ r, i, p: pos.get(r.id) }))
    .sort((a, b) => (a.p === undefined ? 1 : 0) - (b.p === undefined ? 1 : 0) || (a.p ?? 0) - (b.p ?? 0) || a.i - b.i)
    .map((x) => x.r);
}

export function saveTaskOrder(db: DB, scope: string, orderedIds: string[]): void {
  const tx = db.$client.transaction(() => {
    db.$client.prepare("DELETE FROM task_orders WHERE scope = ?").run(scope);
    const ins = db.$client.prepare("INSERT INTO task_orders(scope, task_id, position) VALUES (?, ?, ?)");
    orderedIds.forEach((id, i) => ins.run(scope, id, i));
  });
  tx();
}
