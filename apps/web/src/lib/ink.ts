/**
 * Stylus ink model + rendering (original implementation).
 *
 * A drawing is a fixed-size page (logical units, not device pixels) of
 * strokes. Each point keeps pen pressure and tilt so line weight can be
 * rebuilt exactly when the drawing is reopened — the PNG in the vault is
 * only the rendered picture for Obsidian / reading mode.
 */
export type InkTool = "pen" | "highlighter" | "eraser";

export interface InkPoint {
  x: number;
  y: number;
  /** Pressure 0..1 (0.5 when the device does not report it). */
  p: number;
  /** Tilt in degrees. */
  tx: number;
  ty: number;
  /** Milliseconds since the stroke started. */
  t: number;
}

export interface InkStroke {
  tool: InkTool;
  color: string;
  size: number;
  points: InkPoint[];
}

export interface InkDoc {
  version: 1;
  width: number;
  height: number;
  strokes: InkStroke[];
}

/** Page size for new drawings: portrait, tablet-friendly, PNG-friendly. */
export const INK_PAGE = { width: 1200, height: 1600 } as const;

export const emptyInkDoc = (): InkDoc => ({ version: 1, width: INK_PAGE.width, height: INK_PAGE.height, strokes: [] });

/** Ink colours are drawing content (they end up in the PNG), not UI chrome. */
export const INK_COLORS = ["#1c1d21", "#1f5fd6", "#b91c1c", "#15803d", "#7c3aed", "#c2410c"] as const;
export const HIGHLIGHTER_COLORS = ["#facc15", "#4ade80", "#f472b6", "#38bdf8"] as const;

/** Ink ids embedded in a note, in order, de-duplicated. */
export function inkIdsInNote(content: string): string[] {
  const ids: string[] = [];
  for (const m of content.matchAll(/!\[\[assets\/ink\/(ink-[a-z0-9][a-z0-9-]{7,63})\.png\]\]/g)) {
    if (!ids.includes(m[1]!)) ids.push(m[1]!);
  }
  return ids;
}

/**
 * Palm rejection. Touch is ignored while the pen is down or hovering nearby
 * (a resting palm usually lands just before/with the pen), and always when
 * pen-only mode is on. Mouse is never rejected, so desktop testing works.
 */
export function acceptsPointer(
  pointerType: string,
  opts: { penOnly: boolean; penActive: boolean; penNearAt: number; now: number },
): boolean {
  if (pointerType !== "touch") return true;
  if (opts.penOnly || opts.penActive) return false;
  return opts.now - opts.penNearAt > 1000;
}

/** Line width for one segment: base size shaped by pressure and tilt. */
export function segmentWidth(stroke: InkStroke, point: InkPoint): number {
  if (stroke.tool === "eraser") return stroke.size * 6;
  if (stroke.tool === "highlighter") return stroke.size * 5;
  const pressure = Math.max(0.05, Math.min(1, point.p || 0.5));
  const tilt = Math.min(1, Math.hypot(point.tx, point.ty) / 90);
  return stroke.size * (0.35 + pressure * 0.9 + tilt * 0.35);
}

function drawStroke(ctx: CanvasRenderingContext2D, stroke: InkStroke): void {
  const pts = stroke.points;
  if (!pts.length) return;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (stroke.tool === "eraser") {
    ctx.globalCompositeOperation = "destination-out";
    ctx.strokeStyle = "rgba(0,0,0,1)";
  } else if (stroke.tool === "highlighter") {
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = stroke.color;
  } else {
    ctx.strokeStyle = stroke.color;
  }
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0]!.x, pts[0]!.y, segmentWidth(stroke, pts[0]!) / 2, 0, Math.PI * 2);
    ctx.fillStyle = ctx.strokeStyle;
    ctx.fill();
    ctx.restore();
    return;
  }
  // Segment by segment so width can follow pressure along the stroke.
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    ctx.beginPath();
    ctx.lineWidth = segmentWidth(stroke, b);
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.restore();
}

/** Draw the whole page. Caller scales the context to the display size. */
export function renderInk(ctx: CanvasRenderingContext2D, doc: InkDoc, live?: InkStroke | null): void {
  ctx.clearRect(0, 0, doc.width, doc.height);
  for (const s of doc.strokes) drawStroke(ctx, s);
  if (live) drawStroke(ctx, live);
}

/** Render the page to a PNG blob on a plain paper background. */
export async function inkPngBase64(doc: InkDoc): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = doc.width;
  canvas.height = doc.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available in this browser.");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, doc.width, doc.height);
  // Eraser strokes punch through with destination-out; composite the ink on
  // its own layer first so erasing reveals paper, not transparency.
  const layer = document.createElement("canvas");
  layer.width = doc.width;
  layer.height = doc.height;
  const lctx = layer.getContext("2d");
  if (!lctx) throw new Error("Canvas is not available in this browser.");
  renderInk(lctx, doc);
  ctx.drawImage(layer, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Could not render the ink image.");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
