import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, GripVertical, HelpCircle, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { api, errorText, refreshAll } from "../lib/api";
import { nagLine, progressOf } from "../lib/nag";
import type { TaskCard } from "../lib/types";
import { haptic } from "../tg/telegram";
import { mergeDraggableItems } from "./draggable";
import { useTo } from "./platform";
import { PRIORITY } from "./words";

/* Paper building blocks shared by every screen (web and Telegram). */

/** O4 Check O brand mark: ivory ring, brass tick, navy tile. Same geometry as /icon.svg. */
export function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" role="img" aria-label="OmniCore" className="flex-none">
      <rect width="512" height="512" rx="112" fill="#16233F" />
      <circle cx="256" cy="256" r="143.4" fill="none" stroke="#F2EAD8" strokeWidth="51.2" />
      <path d="M197.1 266.2 L243.2 314.9 L337.9 202.2" fill="none" stroke="#C6A15B" strokeWidth="49.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export const hint = { color: "var(--tg-hint)" } as const;

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`overflow-hidden rounded-[18px] [&>*+*]:border-t [&>*+*]:border-[var(--tg-sep)] ${className}`} style={{ background: "var(--tg-section)", boxShadow: "var(--tg-ring)" }}>
      {children}
    </div>
  );
}

export function Ring({ percent, size = 28 }: { percent: number; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden className="flex-none">
      <circle cx="10" cy="10" r="8" fill="none" stroke="var(--tg-chip)" strokeWidth="3" />
      {percent > 0 && <circle cx="10" cy="10" r="8" fill="none" stroke="var(--tg-accent)" strokeWidth="3" strokeDasharray={`${(percent / 100) * 50.3} 60`} transform="rotate(-90 10 10)" strokeLinecap="round" />}
    </svg>
  );
}

export function PageTitle({ icon, title, sub }: { icon?: ReactNode; title: string; sub?: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 px-6 pt-2">
      <div className="flex items-center gap-2.5">
        {icon}
        <h1 className="m-0 font-display text-[28px] font-extrabold leading-tight tracking-tight">{title}</h1>
      </div>
      {sub && <div className={`text-[14px] ${icon ? "pl-[38px]" : ""}`} style={hint}>{sub}</div>}
    </div>
  );
}

export function Group({ title, children, warn, help }: { title: string; children: ReactNode; warn?: boolean; help?: string }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2 px-4">
      <h2 className="m-0 flex items-center gap-2 px-1 text-[12px] font-semibold uppercase tracking-[0.08em]" style={{ color: warn ? "var(--tg-warn)" : "var(--tg-hint)" }}>
        {warn && <span className="h-2 w-2 rounded-full" style={{ background: "var(--tg-warn-dot)" }} />}
        {title}
        {help && <Explain text={help} />}
      </h2>
      {children}
    </section>
  );
}

/** A small (?) that explains something in a sentence, on tap. The note is
 * clamped inside the viewport (a trigger near the right/bottom edge used to
 * push it off-screen) and closes on outside tap, Escape or resize — Escape
 * is captured so it closes the note, not a Sheet underneath it. */
export function Explain({ text, label = "What's this?" }: { text: string; label?: string }) {
  const [open, setOpen] = useState(false);
  const [shift, setShift] = useState(0);
  const [above, setAbove] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLSpanElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    if (!open) return;
    const root = rootRef.current, pop = popRef.current;
    if (!root || !pop) return;
    const r = root.getBoundingClientRect();
    const left = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - pop.offsetWidth - 8));
    setShift(left - r.left);
    setAbove(r.bottom + 6 + pop.offsetHeight > window.innerHeight - 8 && r.top > pop.offsetHeight + 14);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      btnRef.current?.focus({ preventScroll: true });
    };
    const onResize = () => setOpen(false);
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);
  return (
    <span ref={rootRef} className="relative inline-flex">
      <button ref={btnRef} type="button" aria-label={label} aria-expanded={open} aria-controls={open ? id : undefined} onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }} className="-my-3 inline-flex h-11 w-8 items-center justify-center" style={hint}>
        <HelpCircle size={15} aria-hidden />
      </button>
      {open && (
        <span ref={popRef} id={id} role="note" className={`anim-in absolute z-30 max-h-[60dvh] w-64 max-w-[calc(100vw-16px)] overflow-y-auto break-words rounded-[16px] px-3 py-2.5 text-[13px] font-normal leading-snug shadow-lg ${above ? "bottom-6" : "top-6"}`} style={{ left: shift, background: "var(--tg-fg)", color: "var(--tg-bg)" }} onClick={() => setOpen(false)}>
          {text}
        </span>
      )}
    </span>
  );
}

/** Round check box: empty, partly filled (progress), "!" (waiting), or ticked. Tap = done / not done. */
export function TaskCheck({ t, size = 24 }: { t: TaskCard; size?: number }) {
  const done = t.status === "done";
  const pct = progressOf(t);
  const toast = useToast();
  const toggle = async (e: React.MouseEvent) => {
    e.stopPropagation();
    haptic.tap();
    try {
      await api.action(t.id, done ? "reopen" : "done");
      if (!done) {
        haptic.ok();
        toast.show({ text: `Done: ${t.title}`, undo: () => api.action(t.id, "reopen") });
      }
      await refreshAll();
    } catch (e) {
      haptic.err();
      toast.show({ text: errorText(e, "Couldn't update that task. Try again.") });
    }
  };
  // 44px hit area around the small visual box: a miss must not open the task.
  const hit = Math.max(44, size);
  const common = { width: hit, height: hit, margin: -(hit - size) / 2, flex: "none" as const };
  if (done)
    return (
      <button type="button" aria-label={`Mark “${t.title}” not done`} onClick={toggle} style={common} className="flex items-center justify-center">
        <span className="flex items-center justify-center" style={{ width: size, height: size, borderRadius: 8, background: "var(--tg-accent)", color: "var(--tg-accent-fg)" }}>
          <Check size={Math.round(size * 0.58)} strokeWidth={3.5} />
        </span>
      </button>
    );
  if (t.status === "blocked")
    return (
      <button type="button" aria-label={`Mark “${t.title}” done (it's waiting on something)`} onClick={toggle} style={common} className="flex items-center justify-center">
        <span className="flex items-center justify-center text-[12px] font-extrabold" style={{ width: size, height: size, borderRadius: 8, border: "2px solid var(--tg-block-line)", background: "var(--tg-block-bg)", color: "var(--tg-danger)" }}>!</span>
      </button>
    );
  return (
    <button
      type="button"
      aria-label={`Mark “${t.title}” done`}
      onClick={toggle}
      style={common}
      className="flex items-center justify-center"
    >
      <span style={{ width: size, height: size, borderRadius: 8, border: pct ? `2px solid var(--tg-accent)` : "2px solid var(--tg-check)", background: pct ? `linear-gradient(to top, var(--tg-accent) ${pct}%, transparent ${pct}%)` : "var(--tg-section)", boxShadow: pct ? undefined : "var(--neo-raised-sm)" }} />
    </button>
  );
}

const shortDay = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/** The grey line under a task title, in plain words ("Reminded 3 times", "Moved from yesterday twice"). */
export function taskLine(t: TaskCard, inProject = false): { text: string; warn: boolean } | null {
  if (t.kind === "inquiry") {
    const who = [t.inquiryContact, t.inquiryRole ? `(${t.inquiryRole})` : ""].filter(Boolean).join(" ");
    const bits = [who, t.inquiryLocation, t.dueDate ? `${t.dueTime ? `${t.dueTime} · ` : ""}${shortDay(t.dueDate)}` : "", inProject ? "" : t.projectTitle].filter(Boolean);
    if (t.status === "done") return t.inquiryAnswer ? { text: t.inquiryAnswer, warn: false } : null;
    return bits.length ? { text: bits.join(" · "), warn: false } : null;
  }
  if (t.status === "done") {
    // Done topics keep their done date visible (project Done section);
    // unticking moves the topic back to Remaining.
    const day = t.completedAt?.slice(0, 10);
    return day ? { text: `Done ${shortDay(day)} · ${day}`, warn: false } : { text: "Done", warn: false };
  }
  const n = nagLine(t);
  const parts: string[] = [];
  const pct = progressOf(t);
  if (t.sub.total) parts.push(`${t.sub.done} of ${t.sub.total} steps`);
  else if (pct) parts.push(pct >= 50 && pct < 75 ? "Halfway" : `${pct}% done`);
  if (t.nag && t.nag.sent > 0) parts.push(`reminded ${t.nag.sent === 1 ? "once" : `${t.nag.sent} times`}`);
  else if (t.rolloverCount > 0) parts.push(`moved from yesterday${t.rolloverCount > 1 ? ` ${t.rolloverCount === 2 ? "twice" : `${t.rolloverCount} times`}` : ""}`);
  else if (n && n.text.startsWith("Overdue")) parts.push(n.text.split(" · ")[0]!.replace("Overdue", "late by").toLowerCase());
  if (!parts.length) {
    const when = t.dueDate ? `${t.dueTime ? `${t.dueTime} · ` : ""}${shortDay(t.dueDate)}` : "";
    if (inProject) return when ? { text: when, warn: false } : null;
    return t.projectTitle ? { text: t.projectTitle, warn: false } : null;
  }
  const s = parts.join(" · ");
  return { text: s[0]!.toUpperCase() + s.slice(1), warn: !!(t.nag?.sent || t.rolloverCount || n) };
}

export function TaskRow({ t, chevron, inProject, showDay }: { t: TaskCard; chevron?: boolean; inProject?: boolean; showDay?: boolean }) {
  const navigate = useNavigate();
  const to = useTo();
  const line = taskLine(t, inProject);
  const mark = PRIORITY[t.priority]?.mark;
  const open = () => navigate(to(`/task/${t.id}`));
  return (
    <div role="link" tabIndex={0} aria-label={`Open “${t.title}”`} onClick={open} onKeyDown={(e) => e.key === "Enter" && open()} className="flex cursor-pointer gap-3.5 px-4 py-3.5 transition-colors hover:bg-[color-mix(in_oklab,var(--tg-chip)_45%,transparent)]">
      <TaskCheck t={t} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className={`text-[16px] font-medium leading-snug [overflow-wrap:anywhere] ${t.status === "done" ? "line-through" : ""}`} style={t.status === "done" ? hint : undefined}>
          {t.title}
          {t.kind === "inquiry" && <span className="ml-1.5 rounded-full px-2 py-0.5 align-middle text-[11px] font-bold" style={{ background: "var(--tg-accent-soft)", color: "var(--tg-link)" }}>Inquiry</span>}
          {mark && <span className="ml-1.5 text-[12px] font-bold" style={{ color: t.priority === 1 ? "var(--tg-danger)" : "var(--tg-warn)" }} title={PRIORITY[t.priority]!.word}>{mark}</span>}
        </span>
        {t.status === "blocked" && t.lastRemark ? (
          <span className="rounded-[10px] px-2.5 py-2 text-[13.5px]" style={{ background: "var(--tg-bg)", color: "var(--tg-fg-2)" }}>{t.lastRemark.text}</span>
        ) : (
          line && <span className="text-[13.5px]" style={{ color: line.warn ? "var(--tg-warn)" : "var(--tg-hint)" }}>{line.text}</span>
        )}
      </span>
      {showDay && t.dueDate && t.status !== "done" ? (
        <span className="self-center whitespace-nowrap text-[13.5px]" style={hint}>{t.dueTime ?? ""}</span>
      ) : (
        t.dueTime && t.status !== "done" && !chevron && <span className="self-center text-[13.5px]" style={hint}>{t.dueTime}</span>
      )}
      {chevron && <ChevronRight size={16} className="self-center" style={hint} aria-hidden />}
    </div>
  );
}

/** Drag-to-reorder list used by every manual-order list (tasks, projects,
 * habits, ideas, steps). Drag the grip (touch or mouse) or focus it and use
 * Arrow Up/Down. onSave receives the new id order; a failure puts it back. */
export function DraggableList<T extends { id: string; title?: string; name?: string; text?: string }>({
  items, onSave, renderItem, gripClassName = "", listClassName = "",
}: {
  items: T[];
  onSave: (order: string[]) => Promise<unknown>;
  renderItem: (item: T, index: number) => ReactNode;
  gripClassName?: string;
  listClassName?: string;
}) {
  const toast = useToast();
  const [order, setOrder] = useState<T[]>(items);
  const [dragId, setDragId] = useState<string | null>(null);
  const rows = useRef(new Map<string, HTMLDivElement>());
  const drag = useRef<{ id: string; startOrder: T[] } | null>(null);
  // Sync on every fresh fetch, not only id changes: row content (prayed,
  // ticked, done) must update in place or taps look broken.
  useEffect(() => { if (!drag.current) setOrder((prev) => mergeDraggableItems(prev, items)); }, [items]);
  const save = async (next: T[], before: T[]) => {
    if (next.map((t) => t.id).join(",") === before.map((t) => t.id).join(",")) return;
    try { await onSave(next.map((t) => t.id)); haptic.ok(); await refreshAll(); }
    catch (e) { setOrder(before); toast.show({ text: errorText(e, "Couldn't save that order. Try again.") }); }
  };
  const move = (list: T[], from: number, to: number) => {
    const next = [...list]; const [item] = next.splice(from, 1); next.splice(to, 0, item!); return next;
  };
  const orderRef = useRef(order); orderRef.current = order;
  const endDrag = () => {
    const d = drag.current; drag.current = null; setDragId(null);
    if (d) void save(orderRef.current, d.startOrder);
  };
  // Ending a drag over a fixed bottom bar (or any other element) must still
  // save: listen on the window, not only on the grip.
  useEffect(() => {
    if (!dragId) return;
    const end = () => endDrag();
    // Pointer capture can be lost crossing fixed bars; track moves on the
    // window too so the row follows the pointer to the drop point.
    const onMove = (e: PointerEvent) => {
      const d = drag.current; if (!d) return;
      const cur = orderRef.current;
      const from = cur.findIndex((x) => x.id === d.id); if (from < 0) return;
      let to = from;
      cur.forEach((x, j) => {
        const el = rows.current.get(x.id); if (!el || j === from) return;
        const r = el.getBoundingClientRect(); const mid = r.top + r.height / 2;
        if (j < from && e.clientY < mid) to = Math.min(to, j);
        if (j > from && e.clientY > mid) to = Math.max(to, j);
      });
      if (to !== from) setOrder(move(cur, from, to));
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [dragId]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={listClassName}>
      {order.map((t, i) => (
        <div key={t.id} ref={(el) => { if (el) rows.current.set(t.id, el); else rows.current.delete(t.id); }}
          className="flex items-stretch"
          style={dragId === t.id ? { background: "var(--tg-chip)", boxShadow: "var(--tg-ring)", position: "relative", zIndex: 1 } : undefined}>
          <button type="button" aria-label={`Drag to reorder “${t.title ?? t.name ?? t.text ?? "item"}” (arrow keys also work)`}
            className={`flex w-10 flex-none touch-none items-center justify-center self-stretch ${gripClassName}`}
            style={{ color: "var(--tg-hint)", cursor: dragId === t.id ? "grabbing" : "grab" }}
            onPointerDown={(e) => { e.preventDefault(); (e.target as HTMLElement).setPointerCapture(e.pointerId); drag.current = { id: t.id, startOrder: order }; setDragId(t.id); }}
            onPointerMove={(e) => {
              const d = drag.current; if (!d) return;
              const from = order.findIndex((x) => x.id === d.id); if (from < 0) return;
              let to = from;
              order.forEach((x, j) => {
                const el = rows.current.get(x.id); if (!el || j === from) return;
                const r = el.getBoundingClientRect(); const mid = r.top + r.height / 2;
                if (j < from && e.clientY < mid) to = Math.min(to, j);
                if (j > from && e.clientY > mid) to = Math.max(to, j);
              });
              if (to !== from) setOrder(move(order, from, to));
            }}
            onPointerUp={endDrag} onPointerCancel={endDrag}
            onKeyDown={(e) => {
              const to = e.key === "ArrowUp" ? i - 1 : e.key === "ArrowDown" ? i + 1 : -1;
              if (to < 0 || to >= order.length) return;
              e.preventDefault();
              const next = move(order, i, to); setOrder(next); void save(next, order);
            }}>
            <GripVertical size={18} aria-hidden />
          </button>
          <div className="min-w-0 flex-1">{renderItem(t, i)}</div>
        </div>
      ))}
    </div>
  );
}

export function Empty({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div className="mx-4 flex flex-col items-center gap-1.5 rounded-[18px] px-6 py-8 text-center" style={{ background: "var(--tg-section)", boxShadow: "var(--tg-ring)" }}>
      <span className="font-display text-[16px] font-bold">{title}</span>
      <span className="max-w-[42ch] text-[14px] leading-relaxed" style={hint}>{text}</span>
      {children}
    </div>
  );
}

/** Open Sheets, bottom first. Only the top one answers Escape / traps Tab,
 * so one Escape closes one layer (a Confirm over a form, a picker over
 * AddSheet) instead of every Sheet at once. */
const sheetStack: symbol[] = [];
let overflowBeforeSheets: string | null = null;
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Bottom sheet (phones / Telegram) that becomes a centred dialog on wide screens. */
export function Sheet({ title, onClose, children, side }: { title: string; onClose: () => void; children: ReactNode; side?: ReactNode }) {
  const boxRef = useRef<HTMLDivElement>(null);
  // Callers pass inline onClose arrows; depending on its identity re-ran the
  // mount effect on every render, yanking focus back to the first field
  // while typing. Keep the latest callback in a ref, focus once on mount.
  const closeRef = useRef(onClose);
  useLayoutEffect(() => { closeRef.current = onClose; });
  const [depth] = useState(() => sheetStack.length);
  useEffect(() => {
    const id = Symbol("sheet");
    sheetStack.push(id);
    if (sheetStack.length === 1) {
      overflowBeforeSheets = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    const opener = document.activeElement as HTMLElement | null;
    const box = boxRef.current;
    (box?.querySelector<HTMLElement>("input:not([disabled]):not([type='hidden']), textarea:not([disabled]), select:not([disabled]), button:not([disabled]):not([aria-label='Close'])") ?? box)?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (sheetStack[sheetStack.length - 1] !== id) return; // not the top sheet
      if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current();
      } else if (e.key === "Tab" && box) {
        const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
        if (!items.length) { e.preventDefault(); box.focus({ preventScroll: true }); return; }
        const first = items[0]!, last = items[items.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey && (active === first || !box.contains(active))) { e.preventDefault(); last.focus({ preventScroll: true }); }
        else if (!e.shiftKey && (active === last || !box.contains(active))) { e.preventDefault(); first.focus({ preventScroll: true }); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      const i = sheetStack.indexOf(id);
      if (i >= 0) sheetStack.splice(i, 1);
      if (sheetStack.length === 0 && overflowBeforeSheets !== null) {
        document.body.style.overflow = overflowBeforeSheets;
        overflowBeforeSheets = null;
      }
      // Hand focus back to the opener, unless focus already moved elsewhere
      // on purpose (e.g. a toast Undo) or the opener went away with us.
      const active = document.activeElement as HTMLElement | null;
      if (opener?.isConnected && !box?.contains(opener) && (!active || active === document.body || box?.contains(active)))
        opener.focus?.({ preventScroll: true });
    };
    // Mount/unmount only: see closeRef note above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="fixed inset-0 flex flex-col justify-end md:items-center md:justify-center" style={{ background: "var(--tg-overlay)", zIndex: 40 + Math.min(depth, 9) }} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={boxRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} className="anim-in flex max-h-[92dvh] w-full flex-col gap-3 overflow-y-auto overscroll-contain rounded-t-[24px] px-5 pb-[calc(20px+env(safe-area-inset-bottom,0px))] pt-3 outline-none md:max-w-[520px] md:rounded-[24px] md:pb-5 md:pt-5" style={{ background: "var(--tg-bg)", boxShadow: "var(--neo-raised)" }}>
        <div className="mx-auto h-1 w-10 rounded-full md:hidden" style={{ background: "var(--tg-check)" }} aria-hidden />
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="m-0 min-w-0 flex-1 truncate font-display text-[19px] font-extrabold tracking-tight">{title}</h2>
          {side}
          <button type="button" onClick={onClose} aria-label="Close" className="inline-flex h-11 w-11 flex-none items-center justify-center rounded-full" style={hint}><X size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Button({ children, onClick, tone = "plain", disabled, className = "", type = "button" }: { children: ReactNode; onClick?: () => void; tone?: "accent" | "plain" | "danger" | "ghost"; disabled?: boolean; className?: string; type?: "button" | "submit" }) {
  const style =
    tone === "accent" ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)", boxShadow: "var(--neo-raised-sm)" }
    : tone === "danger" ? { background: "var(--tg-block-bg)", color: "var(--tg-danger)", boxShadow: "var(--neo-raised-sm)" }
    : tone === "ghost" ? { background: "transparent", color: "var(--tg-link)" }
    : { background: "var(--tg-bg)", color: "var(--tg-fg)", boxShadow: "var(--neo-raised-sm)" };
  return (
    <button type={type} disabled={disabled} onClick={onClick} className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-[18px] px-4 text-[15px] font-semibold transition hover:brightness-[1.04] active:brightness-95 disabled:opacity-50 ${className}`} style={style}>
      {children}
    </button>
  );
}

/** "Are you sure?" for anything destructive. */
export function Confirm({ title, text, confirm, onConfirm, onClose, children, tone = "danger" }: { title: string; text: ReactNode; confirm: string; onConfirm: () => void; onClose: () => void; children?: ReactNode; tone?: "danger" | "accent" }) {
  return (
    <Sheet title={title} onClose={onClose}>
      <div className="text-[15px] leading-snug" style={{ color: "var(--tg-fg-2)" }}>{text}</div>
      {children}
      <div className="flex gap-2 pt-1">
        <Button onClick={onClose} tone={confirm ? "plain" : "ghost"} className="flex-1">Cancel</Button>
        {confirm && <Button tone={tone} onClick={onConfirm} className="flex-1">{confirm}</Button>}
      </div>
    </Sheet>
  );
}

// ---------- toasts (with Undo) ----------
interface ToastMsg { text: string; undo?: () => Promise<unknown> }
const ToastCtx = createContext<{ show: (t: ToastMsg) => void }>({ show: () => {} });
export const useToast = () => useContext(ToastCtx);

export function ToastHost({ children }: { children: ReactNode }) {
  const [t, setT] = useState<(ToastMsg & { id: number }) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = useCallback((m: ToastMsg) => {
    clearTimeout(timer.current);
    setT({ ...m, id: Date.now() });
    timer.current = setTimeout(() => setT(null), m.undo ? 8000 : 5000);
  }, []);
  // Safety net: an async handler that forgot its catch must not fail silently.
  useEffect(() => {
    const onReject = (e: PromiseRejectionEvent) => { e.preventDefault(); show({ text: errorText(e.reason) }); };
    window.addEventListener("unhandledrejection", onReject);
    return () => window.removeEventListener("unhandledrejection", onReject);
  }, [show]);
  return (
    <ToastCtx.Provider value={{ show }}>
      {children}
      {t && (
        <div role="status" className="anim-in fixed inset-x-0 z-[70] mx-auto flex w-[min(92vw,460px)] items-center gap-3 rounded-[16px] px-4 py-3 text-[14.5px]" style={{ bottom: "calc(150px + max(env(safe-area-inset-bottom, 0px), var(--tg-safe-area-inset-bottom, 0px)))", background: "var(--tg-fg)", color: "var(--tg-bg)", boxShadow: "0 8px 30px rgba(0,0,0,.2)" }}>
          <span className="line-clamp-3 min-w-0 flex-1">{t.text}</span>
          {t.undo && (
            <button
              type="button"
              className="inline-flex min-h-11 flex-none items-center font-semibold"
              style={{ color: "var(--tg-accent-soft)" }}
              onClick={async () => {
                const u = t.undo!;
                setT(null);
                try {
                  await u();
                  await refreshAll();
                  show({ text: "Undone" });
                } catch (e) {
                  show({ text: errorText(e, "Couldn't undo that — it may be too late.") });
                }
              }}
            >
              Undo
            </button>
          )}
        </div>
      )}
    </ToastCtx.Provider>
  );
}

export interface SelectOption { value: string; label: string }

/**
 * Custom listbox replacing native <select>: Android WebView renders native
 * selects as giant platform ovals that ignore the Paper tokens. Button +
 * portalled popover (Cards clip overflow), full keyboard support
 * (arrows/Home/End/Enter/Escape, typeahead), optional search for long lists
 * like time zones, focus returns to the button on close.
 */
export function Select({ id, value, options, onChange, ariaLabel, className = "", searchable = false }: {
  id?: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  className?: string;
  searchable?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const typeahead = useRef({ text: "", at: 0 });
  const listId = useId();
  const shown = searchable && query
    ? options.filter((o) => o.label.toLowerCase().includes(query.toLowerCase()) || o.value.toLowerCase().includes(query.toLowerCase()))
    : options;
  const selected = options.find((o) => o.value === value);

  const close = (refocus = true) => {
    setOpen(false);
    setQuery("");
    if (refocus) btnRef.current?.focus();
  };
  const openList = () => {
    const r = btnRef.current?.getBoundingClientRect();
    if (r) {
      // Cap the popover: on tablet the trigger can be ~800px wide, and a
      // full-width list stretches rows/checkmarks into giant ovals.
      const width = Math.min(Math.max(r.width, 220), 420, window.innerWidth - 16);
      const below = window.innerHeight - r.bottom - 12;
      const above = r.top - 12;
      const up = below < 240 && above > below;
      const maxHeight = Math.max(160, Math.min(340, up ? above : below));
      setPos({ top: up ? Math.max(8, r.top - maxHeight - 6) : r.bottom + 6, left: Math.min(Math.max(8, r.left), window.innerWidth - width - 8), width, maxHeight });
    }
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const pick = (o: SelectOption | undefined) => {
    if (!o) return;
    close();
    if (o.value !== value) onChange(o.value);
  };

  useEffect(() => {
    if (!open) return;
    (searchable ? searchRef.current : listRef.current)?.focus();
    const onDown = (e: PointerEvent) => {
      if (!popRef.current?.contains(e.target as Node) && !btnRef.current?.contains(e.target as Node)) close(false);
    };
    const onScroll = (e: Event) => { if (!popRef.current?.contains(e.target as Node)) close(false); };
    let lastWidth = window.innerWidth;
    const onResize = () => {
      // Height-only resize = mobile keyboard opening for the search box;
      // closing then makes searchable selects unusable on phones.
      if (window.innerWidth === lastWidth) return;
      lastWidth = window.innerWidth;
      close(false);
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector(`[data-idx="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open, shown.length]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.min(shown.length - 1, Math.max(0, a + (e.key === "ArrowDown" ? 1 : -1))));
    } else if (e.key === "Home") { e.preventDefault(); setActive(0); }
    else if (e.key === "End") { e.preventDefault(); setActive(shown.length - 1); }
    else if (e.key === "Enter" || (!searchable && e.key === " ")) { e.preventDefault(); pick(shown[active]); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === "Tab") close(false);
    else if (!searchable && e.key.length === 1) {
      const now = Date.now();
      typeahead.current = { text: now - typeahead.current.at > 700 ? e.key : typeahead.current.text + e.key, at: now };
      const i = shown.findIndex((o) => o.label.toLowerCase().startsWith(typeahead.current.text.toLowerCase()));
      if (i >= 0) setActive(i);
    }
  };

  return (
    <>
      <button
        ref={btnRef}
        id={id}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={ariaLabel}
        onClick={() => (open ? close() : openList())}
        onKeyDown={(e) => { if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); openList(); } }}
        className={`flex min-h-11 items-center justify-between gap-2 rounded-[10px] px-2.5 py-2 text-left text-[15px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)] ${className}`}
        style={{ background: "var(--tg-bg)", color: "var(--tg-fg)", boxShadow: "var(--neo-inset-sm)" }}
      >
        <span className="min-w-0 truncate">{selected?.label ?? value}</span>
        <ChevronDown size={16} aria-hidden className="flex-none" style={hint} />
      </button>
      {open && pos && createPortal(
        <div
          ref={popRef}
          className="anim-in fixed z-[60] flex flex-col overflow-hidden rounded-[18px] p-1.5"
          style={{ top: pos.top, left: pos.left, width: pos.width, maxHeight: pos.maxHeight, background: "var(--tg-section)", color: "var(--tg-fg)", boxShadow: "var(--neo-raised)" }}
        >
          {searchable && (
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => { setQuery(e.target.value); setActive(0); }}
              onKeyDown={onKey}
              placeholder="Search…"
              aria-label={ariaLabel ? `Search ${ariaLabel}` : "Search options"}
              className="mb-1.5 min-h-11 w-full rounded-[10px] px-2.5 text-[16px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)]"
              style={{ background: "var(--tg-bg)", color: "var(--tg-fg)", boxShadow: "var(--neo-inset-sm)" }}
            />
          )}
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label={ariaLabel}
            aria-activedescendant={shown[active] ? `${listId}-${active}` : undefined}
            tabIndex={searchable ? -1 : 0}
            onKeyDown={searchable ? undefined : onKey}
            className="min-h-0 overflow-y-auto outline-none"
          >
            {shown.length === 0 && <p className="m-0 px-2.5 py-2 text-[14px]" style={hint}>No matches</p>}
            {shown.map((o, i) => (
              <div
                key={o.value}
                id={`${listId}-${i}`}
                data-idx={i}
                role="option"
                aria-selected={o.value === value}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(o)}
                className="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-[10px] px-2.5 py-2 text-left text-[15px]"
                style={{
                  background: i === active ? "var(--tg-chip)" : "transparent",
                  fontWeight: o.value === value ? 600 : 400,
                }}
              >
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
                <span aria-hidden className="flex h-5 w-5 flex-none items-center justify-center">
                  {o.value === value && <Check size={16} style={{ color: "var(--tg-accent)", width: 16, height: 16, flex: "none" }} />}
                </span>
              </div>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

// ---------- custom date / time pickers (no native dialogs) ----------
/**
 * Native <input type="date|time|datetime-local"> dialogs are rendered by
 * Android WebView with the app theme and break badly on tablet (giant
 * stretched logo background, distorted header). These fields open an
 * in-app Sheet instead: a calendar grid for dates, hour/minute columns
 * for times. Values keep the native string shapes: "YYYY-MM-DD",
 * "HH:MM" (24h), "YYYY-MM-DDTHH:MM".
 */
const pad2 = (n: number) => String(n).padStart(2, "0");
const isoDate = (y: number, m: number, d: number) => `${y}-${pad2(m + 1)}-${pad2(d)}`;
function parseDate(v: string): { y: number; m: number; d: number } | null {
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? { y: +m[1]!, m: +m[2]! - 1, d: +m[3]! } : null;
}
const todayParts = () => { const t = new Date(); return { y: t.getFullYear(), m: t.getMonth(), d: t.getDate() }; };
export function fmtDate(v: string): string {
  const p = parseDate(v);
  if (!p) return v;
  return new Date(p.y, p.m, p.d).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

function Calendar({ value, min, onPick }: { value: string; min?: string; onPick: (v: string) => void }) {
  const sel = parseDate(value);
  const [view, setView] = useState(() => { const p = sel ?? todayParts(); return { y: p.y, m: p.m }; });
  const first = new Date(view.y, view.m, 1);
  const lead = (first.getDay() + 6) % 7; // Monday-first
  const days = new Date(view.y, view.m + 1, 0).getDate();
  const t = todayParts();
  const todayIso = isoDate(t.y, t.m, t.d);
  const move = (n: number) => setView((v) => { const d = new Date(v.y, v.m + n, 1); return { y: d.getFullYear(), m: d.getMonth() }; });
  const cells: (number | null)[] = [...Array<null>(lead).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
  return (
    <div className="mx-auto w-full max-w-[360px]">
      <div className="mb-2 flex items-center justify-between">
        <button type="button" aria-label="Previous month" onClick={() => move(-1)} className="flex h-11 w-11 items-center justify-center rounded-full" style={{ background: "var(--tg-bg)", color: "var(--tg-fg)", boxShadow: "var(--neo-raised-sm)" }}><ChevronLeft size={18} /></button>
        <span className="font-display text-[16px] font-bold">{first.toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</span>
        <button type="button" aria-label="Next month" onClick={() => move(1)} className="flex h-11 w-11 items-center justify-center rounded-full" style={{ background: "var(--tg-bg)", color: "var(--tg-fg)", boxShadow: "var(--neo-raised-sm)" }}><ChevronRight size={18} /></button>
      </div>
      <div className="grid grid-cols-7 text-center text-[12px] font-semibold" style={hint} aria-hidden>
        {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => <span key={d} className="py-1">{d}</span>)}
      </div>
      <div className="grid grid-cols-7 gap-1" role="grid" aria-label="Calendar">
        {cells.map((d, i) => {
          if (d === null) return <span key={`x${i}`} />;
          const iso = isoDate(view.y, view.m, d);
          const isSel = iso === value;
          const disabled = !!min && iso < min;
          return (
            <button key={iso} type="button" disabled={disabled} aria-label={fmtDate(iso)} aria-pressed={isSel} onClick={() => onPick(iso)}
              className="flex aspect-square min-h-11 items-center justify-center rounded-full text-[15px] disabled:opacity-30"
              style={isSel
                ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)", fontWeight: 700 }
                : { color: "var(--tg-fg)", boxShadow: iso === todayIso ? "inset 0 0 0 1.5px var(--tg-accent)" : undefined, fontWeight: iso === todayIso ? 700 : 400 }}>
              {d}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function TimeColumn({ label, count, cur, pick }: { label: string; count: number; cur: number; pick: (n: number) => void }) {
  const listRef = useRef<HTMLDivElement>(null);
  // Centre the selected value once, on mount, by scrolling only this column.
  // The old inline ref callback re-ran on every render (new identity each
  // time) and scrollIntoView also scrolled the Sheet/page, so every tap
  // yanked both columns — and the sheet — back to centre.
  useEffect(() => {
    const el = listRef.current;
    const sel = el?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!el || !sel) return;
    const er = el.getBoundingClientRect(), sr = sel.getBoundingClientRect();
    el.scrollTop += sr.top - er.top - (el.clientHeight - sr.height) / 2;
    // Mount only: picking a value must not re-scroll or refocus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <span className="text-center text-[12px] font-semibold uppercase tracking-wide" style={hint}>{label}</span>
      <div ref={listRef} className="h-52 overflow-y-auto overscroll-contain rounded-[18px] p-1.5" style={{ background: "var(--tg-bg)", boxShadow: "var(--neo-inset-sm)" }} role="listbox" aria-label={label}>
        {Array.from({ length: count }, (_, n) => (
          <button key={n} type="button" role="option" aria-selected={n === cur} onClick={() => pick(n)}
            className="flex min-h-11 w-full items-center justify-center rounded-[10px] text-[16px] tabular-nums"
            style={n === cur ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)", fontWeight: 700 } : { color: "var(--tg-fg)" }}>
            {pad2(n)}
          </button>
        ))}
      </div>
    </div>
  );
}

function TimeColumns({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [hh, mm] = (value || "09:00").split(":").map(Number);
  return (
    <div className="mx-auto flex w-full max-w-[320px] gap-3">
      <TimeColumn label="Hour" count={24} cur={hh ?? 9} pick={(n) => onChange(`${pad2(n)}:${pad2(mm ?? 0)}`)} />
      <TimeColumn label="Minute" count={60} cur={mm ?? 0} pick={(n) => onChange(`${pad2(hh ?? 9)}:${pad2(n)}`)} />
    </div>
  );
}

interface FieldProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  ariaLabel?: string;
  className?: string;
  placeholder?: string;
  clearable?: boolean;
}

function PickerField({ id, display, icon, ariaLabel, className = "", onOpen }: { id?: string; display: string; icon: ReactNode; ariaLabel?: string; className?: string; onOpen: () => void }) {
  return (
    <button id={id} type="button" aria-label={ariaLabel} aria-haspopup="dialog" onClick={onOpen}
      className={`flex min-h-11 items-center gap-2 rounded-[10px] px-2.5 py-2 text-left text-[15px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)] ${className}`}
      style={{ background: "var(--tg-bg)", color: "var(--tg-fg)", boxShadow: "var(--neo-inset-sm)" }}>
      <span aria-hidden className="flex h-5 w-5 flex-none items-center justify-center" style={hint}>{icon}</span>
      <span className="min-w-0 flex-1 truncate tabular-nums">{display}</span>
    </button>
  );
}

export function DateField({ id, value, onChange, ariaLabel = "Date", className, placeholder = "Pick a date", clearable = true, min }: FieldProps & { min?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <PickerField id={id} ariaLabel={ariaLabel} className={className} icon={<CalendarDays size={16} style={{ width: 16, height: 16, flex: "none" }} />}
        display={value ? fmtDate(value) : placeholder} onOpen={() => setOpen(true)} />
      {open && (
        <Sheet title={ariaLabel} onClose={() => setOpen(false)}>
          <Calendar value={value} min={min} onPick={(v) => { onChange(v); setOpen(false); }} />
          <div className="flex gap-2">
            {clearable && value && <Button className="flex-1" onClick={() => { onChange(""); setOpen(false); }}>Clear</Button>}
            <Button className="flex-1" onClick={() => { const t = todayParts(); onChange(isoDate(t.y, t.m, t.d)); setOpen(false); }}>Today</Button>
          </div>
        </Sheet>
      )}
    </>
  );
}

/** Controlled calendar dialog for places with no field of their own (AddSheet "@" suggestion). */
export function DatePickerDialog({ value = "", min, onPick, onClose }: { value?: string; min?: string; onPick: (v: string) => void; onClose: () => void }) {
  return (
    <Sheet title="Pick a date" onClose={onClose}>
      <Calendar value={value} min={min} onPick={onPick} />
    </Sheet>
  );
}

export function TimeField({ id, value, onChange, ariaLabel = "Time", className, placeholder = "Pick a time", clearable = true }: FieldProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value || "09:00");
  return (
    <>
      <PickerField id={id} ariaLabel={ariaLabel} className={className} icon={<Clock size={16} style={{ width: 16, height: 16, flex: "none" }} />}
        display={value || placeholder} onOpen={() => { setDraft(value || "09:00"); setOpen(true); }} />
      {open && (
        <Sheet title={ariaLabel} onClose={() => setOpen(false)}>
          <div className="text-center font-display text-[28px] font-bold tabular-nums">{draft}</div>
          <TimeColumns value={draft} onChange={setDraft} />
          <div className="flex gap-2">
            {clearable && value && <Button className="flex-1" onClick={() => { onChange(""); setOpen(false); }}>Clear</Button>}
            <Button tone="accent" className="flex-1" onClick={() => { onChange(draft); setOpen(false); }}>Set time</Button>
          </div>
        </Sheet>
      )}
    </>
  );
}

export function DateTimeField({ id, value, onChange, ariaLabel = "Date and time", className, placeholder = "Pick date & time" }: FieldProps) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"date" | "time">("date");
  const [draft, setDraft] = useState(value);
  const [dPart, tPart] = draft.split("T");
  const display = value ? `${fmtDate(value.split("T")[0]!)} · ${value.split("T")[1] ?? ""}` : placeholder;
  return (
    <>
      <PickerField id={id} ariaLabel={ariaLabel} className={className} icon={<CalendarDays size={16} style={{ width: 16, height: 16, flex: "none" }} />}
        display={display} onOpen={() => { setDraft(value || `${isoDate(todayParts().y, todayParts().m, todayParts().d)}T09:00`); setTab("date"); setOpen(true); }} />
      {open && (
        <Sheet title={ariaLabel} onClose={() => setOpen(false)}>
          <div className="text-center font-display text-[17px] font-bold tabular-nums">{fmtDate(dPart ?? "")} · {tPart ?? ""}</div>
          <div className="mx-auto flex w-full max-w-[320px] gap-1 rounded-full p-1" style={{ background: "var(--tg-bg)", boxShadow: "var(--neo-inset-sm)" }} role="tablist" aria-label="Date or time">
            {(["date", "time"] as const).map((k) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                className="min-h-11 flex-1 rounded-full text-[15px] font-semibold capitalize"
                style={tab === k ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : { color: "var(--tg-fg)" }}>
                {k}
              </button>
            ))}
          </div>
          {tab === "date"
            ? <Calendar value={dPart ?? ""} onPick={(v) => { setDraft(`${v}T${tPart || "09:00"}`); setTab("time"); }} />
            : <TimeColumns value={tPart || "09:00"} onChange={(v) => setDraft(`${dPart}T${v}`)} />}
          <Button tone="accent" onClick={() => { onChange(draft); setOpen(false); }}>Set</Button>
        </Sheet>
      )}
    </>
  );
}
