/**
 * Fresh server objects must replace cached row objects even when the id
 * order is unchanged (e.g. a prayer marked prayed, a habit ticked, a task
 * completed). The old DraggableList only synced when ids changed, so rows
 * kept stale state and taps looked like they did nothing.
 *
 * Same id set: keep the local (possibly just-dragged) order, swap in the
 * fresh objects. Different set (add/remove): adopt the incoming list.
 */
export function mergeDraggableItems<T extends { id: string }>(prev: T[], items: T[]): T[] {
  if (prev.length !== items.length) return items;
  const fresh = new Map(items.map((t) => [t.id, t]));
  if (prev.some((t) => !fresh.has(t.id))) return items;
  return prev.map((t) => fresh.get(t.id)!);
}
