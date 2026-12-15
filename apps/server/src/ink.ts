import { randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { sha256 } from "@omnicore/core";
import { z } from "zod";
import type { AppContext } from "./context.js";

/**
 * Stylus ink notes (original implementation; no third-party ink code).
 *
 * One ink drawing = two files in the vault, so it stays the user's data and
 * Obsidian can show the picture:
 *   assets/ink/<inkId>.png   rendered page, embedded in the note as ![[…]]
 *   assets/ink/<inkId>.json  stroke document (points, pressure, tilt) so the
 *                            drawing can be reopened and edited, not just seen
 * There is no general upload endpoint; this is the only writer, and it only
 * accepts a PNG plus a bounded stroke document for an existing note.
 */

export const INK_DIR = "assets/ink";
export const MAX_PNG_BYTES = 8 * 1024 * 1024;
const MAX_STROKES = 5_000;
const MAX_POINTS_PER_STROKE = 20_000;
const MAX_POINTS_TOTAL = 300_000;

export class InkError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const Point = z.object({
  x: z.number().finite().min(-100).max(10_000),
  y: z.number().finite().min(-100).max(10_000),
  /** Pen pressure 0..1 (0.5 for mouse / unknown). */
  p: z.number().finite().min(0).max(1),
  /** Pen tilt in degrees, -90..90 (0 when the device does not report it). */
  tx: z.number().finite().min(-90).max(90),
  ty: z.number().finite().min(-90).max(90),
  /** Milliseconds since the stroke started. */
  t: z.number().finite().min(0).max(3_600_000),
});

export const InkDoc = z.object({
  version: z.literal(1),
  width: z.number().int().min(16).max(4096),
  height: z.number().int().min(16).max(4096),
  strokes: z
    .array(
      z.object({
        tool: z.enum(["pen", "highlighter", "eraser"]),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
        size: z.number().finite().min(0.5).max(64),
        points: z.array(Point).min(1).max(MAX_POINTS_PER_STROKE),
      }),
    )
    .max(MAX_STROKES),
});
export type InkDoc = z.infer<typeof InkDoc>;

const InkId = z.string().regex(/^ink-[a-z0-9][a-z0-9-]{7,63}$/);

export const SaveInkBody = z.object({
  /** Omit for a new drawing; pass the existing id to re-save (edit) it. */
  inkId: InkId.optional(),
  pngBase64: z.string().min(1).max(Math.ceil(MAX_PNG_BYTES / 3) * 4 + 1024),
  doc: InkDoc,
});

export const inkPngPath = (inkId: string) => `${INK_DIR}/${inkId}.png`;
export const inkJsonPath = (inkId: string) => `${INK_DIR}/${inkId}.json`;
export const inkEmbed = (inkId: string) => `![[${inkPngPath(inkId)}]]`;

/** Decode + verify the PNG: size limit, signature, and IHDR dimensions. */
export function decodePng(pngBase64: string): Buffer {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(pngBase64)) throw new InkError(400, "invalid_png", "PNG data is not valid base64.");
  const buf = Buffer.from(pngBase64, "base64");
  if (buf.length === 0 || buf.length > MAX_PNG_BYTES) {
    throw new InkError(413, "png_too_large", `Ink image must be at most ${MAX_PNG_BYTES / (1024 * 1024)} MB.`);
  }
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (
    buf.length < 45 ||
    signature.some((b, i) => buf[i] !== b) ||
    buf.toString("ascii", 12, 16) !== "IHDR" ||
    buf.toString("ascii", buf.length - 8, buf.length - 4) !== "IEND"
  ) {
    throw new InkError(400, "invalid_png", "That is not a PNG image.");
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width < 1 || height < 1 || width > 4096 || height > 4096) {
    throw new InkError(400, "invalid_png", "Ink image dimensions are out of range (max 4096×4096).");
  }
  return buf;
}

function checkPointBudget(doc: InkDoc): void {
  let total = 0;
  for (const s of doc.strokes) total += s.points.length;
  if (total > MAX_POINTS_TOTAL) throw new InkError(413, "too_many_points", "This drawing has too many points to save.");
}

/**
 * Save (or re-save) an ink drawing for a note. Writes the PNG + stroke JSON
 * under vault/assets/ink/, then embeds the PNG in the note if it is not
 * already there. The note write goes through TaskService.writeNote with the
 * current checksum, so a concurrent Obsidian edit surfaces as a conflict
 * instead of being overwritten.
 */
export async function saveInk(ctx: AppContext, notePath: string, body: z.infer<typeof SaveInkBody>, opts: { afterAnchor?: string | null } = {}) {
  checkPointBudget(body.doc);
  const png = decodePng(body.pngBase64);
  const inkId = body.inkId ?? `ink-${randomUUID()}`;
  if (body.inkId && !(await ctx.vault.exists(inkJsonPath(inkId)))) {
    throw new InkError(404, "ink_not_found", "That ink drawing no longer exists.");
  }
  await ctx.vault.writeBinaryAtomic(inkPngPath(inkId), png);
  await ctx.vault.writeAtomic(inkJsonPath(inkId), `${JSON.stringify(body.doc)}\n`);

  const content = await ctx.vault.read(notePath);
  let embedded = content.includes(inkPngPath(inkId));
  if (!embedded) {
    // Task ink goes directly under the task line (found by its block anchor),
    // so the drawing belongs to that task in Obsidian too, not the note end.
    const lines = content.split("\n");
    const at = opts.afterAnchor ? lines.findIndex((l) => l.includes(`^${opts.afterAnchor}`)) : -1;
    let next: string;
    if (at >= 0) {
      lines.splice(at + 1, 0, "", inkEmbed(inkId));
      next = lines.join("\n");
    } else {
      next = `${content.replace(/\s+$/, "")}\n\n${inkEmbed(inkId)}\n`;
    }
    await ctx.tasks.writeNote(notePath, next, sha256(content));
    embedded = true;
  }
  return { inkId, pngPath: inkPngPath(inkId), jsonPath: inkJsonPath(inkId), embedded };
}

/** The note must actually embed this drawing; ink is not enumerable by id alone. */
async function requireEmbedded(ctx: AppContext, notePath: string, inkId: string): Promise<void> {
  if (!InkId.safeParse(inkId).success) throw new InkError(404, "ink_not_found", "Ink drawing not found.");
  const content = await ctx.vault.read(notePath).catch(() => "");
  if (!content.includes(inkPngPath(inkId))) throw new InkError(404, "ink_not_found", "Ink drawing not found in this note.");
}

export async function loadInkDoc(ctx: AppContext, notePath: string, inkId: string): Promise<InkDoc> {
  await requireEmbedded(ctx, notePath, inkId);
  let raw: string;
  try {
    raw = await ctx.vault.read(inkJsonPath(inkId));
  } catch {
    throw new InkError(404, "ink_not_found", "The editable strokes for this drawing are missing (only the picture is in the vault).");
  }
  const parsed = InkDoc.safeParse(JSON.parse(raw) as unknown);
  if (!parsed.success) throw new InkError(422, "ink_corrupt", "The saved strokes for this drawing could not be read.");
  return parsed.data;
}

export async function loadInkPng(ctx: AppContext, notePath: string, inkId: string): Promise<Buffer> {
  await requireEmbedded(ctx, notePath, inkId);
  // Resolve symlinks and keep the read inside the real vault root.
  const root = await realpath(ctx.vault.root);
  const file = await realpath(join(root, INK_DIR, `${inkId}.png`)).catch(() => null);
  if (!file || !file.startsWith(root + sep)) throw new InkError(404, "ink_not_found", "Ink image not found.");
  return readFile(file);
}
