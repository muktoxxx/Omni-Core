import { Eraser, Highlighter, Pen, Save, Trash2, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Confirm } from "../app/ui";
import { api, ApiError } from "../lib/api";
import {
  acceptsPointer,
  emptyInkDoc,
  HIGHLIGHTER_COLORS,
  INK_COLORS,
  inkPngBase64,
  renderInk,
  type InkDoc,
  type InkPoint,
  type InkStroke,
  type InkTool,
} from "../lib/ink";

const SIZES = [
  { label: "S", value: 2.5 },
  { label: "M", value: 4.5 },
  { label: "L", value: 8 },
] as const;

const TOOLS: { id: InkTool; label: string; Icon: typeof Pen }[] = [
  { id: "pen", label: "Pen", Icon: Pen },
  { id: "highlighter", label: "Highlighter", Icon: Highlighter },
  { id: "eraser", label: "Eraser", Icon: Eraser },
];

/**
 * Full-screen ink page for one note. Pointer Events carry the stylus data:
 * pointerType "pen" with pressure and tiltX/tiltY. Palm rejection: touch is
 * ignored while the pen is down/hovering, and always in pen-only mode.
 */
export function InkEditor({
  noteId,
  taskId,
  inkId,
  initialDoc,
  onClose,
  onSaved,
}: {
  noteId?: string;
  /** When set, ink embeds under this task's line instead of the note end. */
  taskId?: string;
  inkId?: string;
  initialDoc?: InkDoc;
  onClose: () => void;
  onSaved: (inkId: string) => void;
}) {
  const [doc, setDoc] = useState<InkDoc>(() => initialDoc ?? emptyInkDoc());
  const [tool, setTool] = useState<InkTool>("pen");
  const [color, setColor] = useState<string>(INK_COLORS[0]);
  const [size, setSize] = useState<number>(SIZES[1].value);
  const [penOnly, setPenOnly] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<"clear" | "discard" | null>(null);
  const [inputInfo, setInputInfo] = useState("Draw with the pen. Touch is ignored while pen-only is on.");
  const [display, setDisplay] = useState({ w: 0, h: 0 });

  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const docRef = useRef(doc);
  docRef.current = doc;
  const liveRef = useRef<InkStroke | null>(null);
  const historyRef = useRef<InkStroke[][]>([]);
  const activePointerRef = useRef<number | null>(null);
  const penActiveRef = useRef(false);
  const penNearAtRef = useRef(0);
  const strokeStartRef = useRef(0);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || canvas.width === 0) return;
    const d = docRef.current;
    ctx.setTransform(canvas.width / d.width, 0, 0, canvas.height / d.height, 0, 0);
    renderInk(ctx, d, liveRef.current);
  }, []);

  // Fit the 3:4 page into the available space (phone, tablet, desktop).
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const fit = () => {
      const r = wrap.getBoundingClientRect();
      const ratio = docRef.current.width / docRef.current.height;
      const w = Math.max(0, Math.min(r.width, r.height * ratio));
      setDisplay({ w, h: w / ratio });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || display.w === 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(display.w * dpr);
    canvas.height = Math.round(display.h * dpr);
    draw();
  }, [display, doc, draw]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) {
        if (dirty) setConfirm("discard");
        else onClose();
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, saving, onClose]);

  const pointFrom = (e: React.PointerEvent): InkPoint => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const d = docRef.current;
    const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
    return {
      x: round(((e.clientX - rect.left) / rect.width) * d.width, 1),
      y: round(((e.clientY - rect.top) / rect.height) * d.height, 1),
      p: round(e.pointerType === "pen" ? Math.max(0.02, e.pressure) : e.pressure || 0.5, 3),
      tx: Math.round(e.tiltX ?? 0),
      ty: Math.round(e.tiltY ?? 0),
      t: Math.round(performance.now() - strokeStartRef.current),
    };
  };

  const describeInput = (e: React.PointerEvent) => {
    if (e.pointerType === "pen") {
      setInputInfo(`pen · pressure ${e.pressure.toFixed(2)} · tilt ${Math.round(e.tiltX ?? 0)}°/${Math.round(e.tiltY ?? 0)}°`);
    } else if (e.pointerType === "touch") {
      setInputInfo(penOnly || penActiveRef.current ? "touch ignored (palm rejection)" : "touch drawing");
    }
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === "pen") {
      penActiveRef.current = true;
      penNearAtRef.current = performance.now();
    }
    describeInput(e);
    if (activePointerRef.current !== null) return;
    if (!acceptsPointer(e.pointerType, { penOnly, penActive: penActiveRef.current && e.pointerType !== "pen", penNearAt: penNearAtRef.current, now: performance.now() })) return;
    e.preventDefault();
    canvasRef.current?.setPointerCapture(e.pointerId);
    activePointerRef.current = e.pointerId;
    strokeStartRef.current = performance.now();
    // The eraser end / barrel button reports as button 5 (buttons bit 32).
    const strokeTool: InkTool = e.button === 5 || (e.buttons & 32) !== 0 ? "eraser" : tool;
    liveRef.current = {
      tool: strokeTool,
      color: strokeTool === "highlighter" && !(HIGHLIGHTER_COLORS as readonly string[]).includes(color) ? HIGHLIGHTER_COLORS[0] : color,
      size,
      points: [pointFrom(e)],
    };
    draw();
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === "pen" && e.buttons === 0) penNearAtRef.current = performance.now(); // hovering pen = palm likely
    if (activePointerRef.current !== e.pointerId || !liveRef.current) return;
    e.preventDefault();
    const events = typeof e.nativeEvent.getCoalescedEvents === "function" ? e.nativeEvent.getCoalescedEvents() : [e.nativeEvent];
    for (const ev of events) {
      const pt = pointFrom(ev as unknown as React.PointerEvent);
      const last = liveRef.current.points[liveRef.current.points.length - 1]!;
      if (Math.hypot(pt.x - last.x, pt.y - last.y) >= 1.5) liveRef.current.points.push(pt);
    }
    describeInput(e);
    draw();
  };

  const endStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === "pen") {
      penActiveRef.current = false;
      penNearAtRef.current = performance.now();
    }
    if (activePointerRef.current !== e.pointerId) return;
    activePointerRef.current = null;
    const live = liveRef.current;
    liveRef.current = null;
    if (live && live.points.length) {
      historyRef.current = [...historyRef.current.slice(-49), docRef.current.strokes];
      setDoc((d) => ({ ...d, strokes: [...d.strokes, live] }));
      setDirty(true);
    } else draw();
  };

  const undo = () => {
    const prev = historyRef.current[historyRef.current.length - 1];
    if (!prev) return;
    historyRef.current = historyRef.current.slice(0, -1);
    setDoc((d) => ({ ...d, strokes: prev }));
    setDirty(true);
  };

  const clear = () => {
    if (!doc.strokes.length) return;
    historyRef.current = [...historyRef.current.slice(-49), doc.strokes];
    setDoc((d) => ({ ...d, strokes: [] }));
    setDirty(true);
  };

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      const pngBase64 = await inkPngBase64(docRef.current);
      const body = { ...(inkId ? { inkId } : {}), pngBase64, doc: docRef.current };
      const r = taskId ? await api.saveTaskInk(taskId, body) : await api.saveInk(noteId!, body);
      setDirty(false);
      onSaved(r.inkId);
    } catch (err) {
      const body = err instanceof ApiError ? (err.body as { message?: string } | null) : null;
      setError(body?.message ?? "Couldn't save the drawing. Check the connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  const swatches = tool === "highlighter" ? HIGHLIGHTER_COLORS : INK_COLORS;
  const btn = "inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium text-fg-2 hover:bg-[var(--tg-chip)] disabled:opacity-40";
  const btnOn = "bg-[var(--tg-chip)] text-fg shadow-[inset_0_0_0_1px_var(--tg-check)]";

  return (
    <div role="dialog" aria-modal="true" aria-label={inkId ? "Edit ink drawing" : "New ink drawing"} className="fixed inset-0 z-50 flex flex-col" style={{ background: "var(--tg-bg)" }}>
      <div className="flex flex-wrap items-center gap-1 border-b border-line px-3 py-2" style={{ background: "var(--tg-section)" }}>
        <div role="group" aria-label="Tool" className="flex gap-1">
          {TOOLS.map(({ id, label, Icon }) => (
            <button key={id} type="button" aria-pressed={tool === id} onClick={() => setTool(id)} className={`${btn} ${tool === id ? btnOn : ""}`}>
              <Icon size={16} aria-hidden />{label}
            </button>
          ))}
        </div>
        <span aria-hidden className="mx-1 hidden h-6 w-px bg-[var(--tg-sep)] sm:block" />
        <div role="group" aria-label="Colour" className="flex items-center gap-1">
          {swatches.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Colour ${c}`}
              aria-pressed={color === c}
              onClick={() => setColor(c)}
              className="h-8 w-8 rounded-full"
              style={{ background: c, boxShadow: color === c ? "0 0 0 2px var(--tg-section), 0 0 0 4px var(--tg-accent)" : "inset 0 0 0 1px var(--tg-check)" }}
            />
          ))}
        </div>
        <div role="group" aria-label="Stroke size" className="flex gap-1">
          {SIZES.map((s) => (
            <button key={s.label} type="button" aria-pressed={size === s.value} onClick={() => setSize(s.value)} className={`${btn} px-2.5 ${size === s.value ? btnOn : ""}`}>
              {s.label}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        <button type="button" aria-pressed={penOnly} onClick={() => setPenOnly((v) => !v)} className={`${btn} ${penOnly ? btnOn : ""}`} title="Ignore touch so your palm does not draw">
          Pen only
        </button>
        <button type="button" onClick={undo} disabled={!doc.strokes.length && !historyRef.current.length} className={btn}>
          <Undo2 size={16} aria-hidden />Undo
        </button>
        <button type="button" onClick={() => doc.strokes.length && setConfirm("clear")} disabled={!doc.strokes.length} className={btn}>
          <Trash2 size={16} aria-hidden />Clear
        </button>
        <button type="button" onClick={() => void save()} disabled={saving} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-accent px-4 text-[13px] font-semibold text-[var(--tg-accent-fg)] disabled:opacity-50">
          <Save size={15} aria-hidden />{saving ? "Saving…" : "Save"}
        </button>
        <button type="button" aria-label="Close ink editor" onClick={() => (dirty ? setConfirm("discard") : onClose())} className={btn}>
          <X size={17} aria-hidden />
        </button>
      </div>

      {error && <p role="alert" className="m-0 border-b border-[var(--tg-block-line)] bg-[var(--tg-block-bg)] px-4 py-2 text-sm text-danger">{error}</p>}

      <div ref={wrapRef} className="flex min-h-0 flex-1 items-center justify-center p-3">
        <canvas
          ref={canvasRef}
          aria-label="Ink canvas. Draw with a stylus, mouse, or touch when pen-only is off."
          style={{ width: display.w, height: display.h, touchAction: "none", background: "#ffffff", boxShadow: "var(--tg-ring)" }}
          className="rounded-md"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endStroke}
          onPointerCancel={endStroke}
          onContextMenu={(e) => e.preventDefault()}
        />
      </div>
      <p aria-live="polite" className="m-0 px-4 pb-3 text-center font-mono text-xs text-muted">{inputInfo}</p>

      {confirm === "clear" && (
        <Confirm title="Clear this drawing?" text="Every stroke is removed. Undo can bring them back until you save." confirm="Clear" onClose={() => setConfirm(null)} onConfirm={() => { setConfirm(null); clear(); }} />
      )}
      {confirm === "discard" && (
        <Confirm title="Discard unsaved ink?" text="This drawing has changes that are not saved to the note yet." confirm="Discard" onClose={() => setConfirm(null)} onConfirm={() => { setConfirm(null); onClose(); }} />
      )}
    </div>
  );
}
