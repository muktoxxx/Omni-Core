/**
 * OpenQuran -> OmniCore import.
 *
 * OpenQuran queues reading sessions offline and posts them here (or exports
 * the same JSON for Settings -> Notes & sync -> OpenQuran import). Format
 * (docs/API.md): a single event, `{ events: [...] }`, or a bare array.
 * Each event: { id, date, minutes?, ayahs?, pages?, ...extra ignored }.
 * `id` is the idempotency key — re-sending the same queue never
 * double-logs. Amount logged follows the Quran habit's unit
 * (pages | ayahs | minutes); an event missing that unit's amount is
 * reported skipped, not guessed from another unit.
 */
import { isRealDate, todayInTz } from "@omnicore/core";
import { z } from "zod";
import type { AppContext } from "./context.js";
import { createHabit, listHabits, logHabit } from "./habits.js";

const Amount = z.number().finite().min(0).max(100_000);
export const OpenQuranEventSchema = z.object({
  id: z.string().trim().min(1).max(128),
  date: z.string().refine(isRealDate, "date must be a real YYYY-MM-DD date"),
  minutes: Amount.optional(),
  /** Sub-minute remainder from OpenQuran (one event per day): minutes + seconds/60. */
  seconds: Amount.max(3600).optional(),
  ayahs: Amount.optional(),
  pages: Amount.optional(),
  /** OpenQuran's field name for pages. */
  page_count: Amount.optional(),
  surah_range: z.string().trim().max(120).optional(),
  // Tolerated queue extras (source app, timestamps…): kept out of the
  // habit log, never required.
}).passthrough().transform((e) => ({
  ...e,
  minutes: e.minutes === undefined && e.seconds === undefined ? undefined : (e.minutes ?? 0) + (e.seconds ?? 0) / 60,
  pages: e.pages ?? e.page_count,
}));
export type OpenQuranEvent = z.infer<typeof OpenQuranEventSchema>;

/** Single event | {events:[...]} | [...] -> event list. Throws ZodError. */
export function parseOpenQuranPayload(body: unknown): OpenQuranEvent[] {
  const list = Array.isArray(body)
    ? body
    : body && typeof body === "object" && Array.isArray((body as { events?: unknown }).events)
      ? (body as { events: unknown[] }).events
      : [body];
  return z.array(OpenQuranEventSchema).min(1).max(1000).parse(list);
}

export interface OpenQuranImportResult {
  /** Ids the sender may clear from its queue (imported + already-seen duplicates). */
  accepted_ids: string[];
  acked_ids: string[];
  habitId: string;
  unit: string;
  imported: number;
  duplicates: number;
  skipped: { id: string; reason: string }[];
  habits: ReturnType<typeof listHabits>;
}

/** The Quran habit events log to; created (pages, target 2) when absent. */
function quranHabit(ctx: AppContext) {
  const existing = listHabits(ctx).find((h) => h.template === "quran");
  if (existing) return existing;
  return createHabit(ctx, { template: "quran" }).find((h) => h.template === "quran")!;
}

export function importOpenQuranEvents(ctx: AppContext, events: OpenQuranEvent[]): OpenQuranImportResult {
  const habit = quranHabit(ctx);
  const unit = habit.config.quranUnit ?? habit.unit ?? "pages";
  const today = todayInTz(ctx.config.TIMEZONE);
  let imported = 0;
  let duplicates = 0;
  const skipped: { id: string; reason: string }[] = [];
  const acked: string[] = [];
  const insert = ctx.db.$client.prepare(
    `INSERT OR IGNORE INTO integration_events(id, source, habit_id, day, minutes, ayahs, pages, amount, unit, created_at)
     VALUES (?, 'openquran', ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  // One transaction: an event row and its habit log land together or not at
  // all, so a crash mid-queue cannot mark an event seen without logging it.
  ctx.db.$client.exec("BEGIN");
  try {
    for (const ev of events) {
      if (ev.date > today) { skipped.push({ id: ev.id, reason: `date ${ev.date} is in the future` }); continue; }
      const amount = unit === "minutes" ? ev.minutes : unit === "ayahs" ? ev.ayahs : ev.pages;
      if (!amount) { skipped.push({ id: ev.id, reason: `no ${unit} amount (habit counts in ${unit})` }); continue; }
      const r = insert.run(ev.id, habit.id, ev.date, ev.minutes ?? null, ev.ayahs ?? null, ev.pages ?? null,
        amount, unit, new Date().toISOString()) as unknown as { changes: number };
      if (!r.changes) { duplicates++; acked.push(ev.id); continue; }
      logHabit(ctx, habit.id, amount, "add", ev.date);
      imported++; acked.push(ev.id);
    }
    ctx.db.$client.exec("COMMIT");
  } catch (e) {
    ctx.db.$client.exec("ROLLBACK");
    throw e;
  }
  return { accepted_ids: acked, acked_ids: acked, habitId: habit.id, unit, imported, duplicates, skipped, habits: listHabits(ctx) };
}
