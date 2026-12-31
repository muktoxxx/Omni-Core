import { useQuery } from "@tanstack/react-query";
import { ArrowRightLeft, Bell, Briefcase, CalendarDays, ChevronDown, ChevronRight, Copy, Download, ExternalLink, FileSpreadsheet, FileText, Flame, FolderOpen, HelpCircle, Lightbulb, ListChecks, MapPin, MessageCircle, Mic, MoonStar, NotebookPen, Phone, Share2, Users, Paperclip, Pencil, Pin, PinOff, Plus, Search, Settings as SettingsIcon, Sun, Target, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { api, errorText, refreshAll } from "../lib/api";
import { coordsLabel, isPoorAccuracy, mapsUrlFor, sampleCurrentLocation, telegramGeo, type LocationFix } from "../lib/currentLocation";
import type { FollowUp, Prefs, Project, ProjectArea, ProjectDetail, ProjectIdea, ProjectPerson, ProjectUpdate, ProjectVisit, ProjectWorkInfo, TaskCard, TopicLabel } from "../lib/types";
import { cleanTemplateTopics, formatCost, STANDARD_TOPICS, TOPIC_LABELS, TOPIC_LABEL_WORD, topicCostTotal, topicLabelCounts, topicLabelOf, topicMetaParts, topicOf, topicTimeline } from "../lib/topic";
import { contactOf, contactText, copyText, shareText, shareVcf } from "../lib/contact";
import { openQuote, parseQuoteNos, QUOTE_NO_HINT } from "../lib/quotation";
import { projectMatches, sortProjectMatches } from "../lib/projectSearch";
import { DASHBOARD_FILTER_LABEL, filterDashboardProjects, visibleQuoteNos, type DashboardFilter } from "../lib/dashboardFilter";
import { ageDays, currentArea, followUpLabel, heldCount, isFollowUpDue, isStale, nextWindowOpen, SNOOZE_OPTIONS, taskArea, visibleInWindow, workWindowOf, type WindowView } from "../lib/windows";
import { dayLabel } from "../lib/format";
import { haptic } from "../tg/telegram";
import { AddSheet } from "./AddSheet";
import { useBack, usePlatform, usePrimary, useTo } from "./platform";
import { Button, Card, Confirm, DateField, DraggableList, Empty, Group, hint, PageTitle, Ring, Sheet, TaskRow, useToast } from "./ui";

const longDay = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });


// ------------------------------------------------- work window + follow-up
const chipBtn = "rounded-full px-2.5 py-1.5 text-[12.5px] font-semibold";
const chipStyle = { background: "var(--tg-chip)", color: "var(--tg-fg)" } as const;

/** Work | Personal | All peek toggle. Default is auto (the current window);
 *  tapping the other side peeks, tapping the auto side again returns to auto.
 *  The held count badges the side currently hidden. */
export function WindowToggle({ view, setView, prefs, cards, heldOverride }: {
  view: WindowView; setView: (v: WindowView) => void;
  prefs: Prefs | null | undefined; cards: TaskCard[];
  /** Habits reuse the toggle with their own held counts. */
  heldOverride?: Record<ProjectArea, number>;
}) {
  const now = new Date();
  const auto = currentArea(prefs, now);
  const selected: ProjectArea | "all" = view === "auto" ? (auto ?? "all") : view;
  const heldFor = (a: ProjectArea) => heldOverride ? heldOverride[a] : cards.filter((c) =>
    c.status !== "done" && c.status !== "cancelled" && taskArea(c) === a && !visibleInWindow(c, view, prefs, now)).length;
  const tap = (v: ProjectArea | "all") => setView(view !== "auto" && v === auto ? "auto" : v);
  return (
    <div className="flex flex-col gap-1 px-4">
      <div role="radiogroup" aria-label="Work or personal window" className="flex rounded-[16px] p-1" style={{ background: "var(--tg-secondary)" }}>
        {(["work", "personal", "all"] as const).map((v) => {
          const held = v !== "all" && selected !== v && selected !== "all" ? heldFor(v) : 0;
          return (
            <button key={v} type="button" role="radio" aria-checked={selected === v} onClick={() => tap(v)}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-[12px] px-2 py-2 text-[14px] font-semibold"
              style={selected === v ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : { color: "var(--tg-fg)" }}>
              {v === "work" ? <Briefcase size={14} aria-hidden /> : v === "personal" ? <Sun size={14} aria-hidden /> : null}
              {v === "all" ? "All" : AREA_LABEL[v]}
              {held > 0 && <span className="rounded-full px-1.5 py-0.5 text-[11px] font-bold" style={{ background: "var(--tg-note-bg)", color: "var(--tg-note-fg)" }} aria-label={`${held} held`}>{held}</span>}
            </button>
          );
        })}
      </div>
      <span className="px-1 text-[12.5px]" style={hint}>
        {!workWindowOf(prefs).enabled
          ? "Work window is off (Settings) — showing everything; tap Work or Personal to peek at one side."
          : view === "auto"
            ? `Auto · ${auto === "work" ? "work" : "personal"} window (${workWindowOf(prefs).start}–${workWindowOf(prefs).end}). Urgent and pinned always show.`
            : <>Peeking at {selected === "all" ? "everything" : AREA_LABEL[selected as ProjectArea]}. <button type="button" className="font-semibold underline" onClick={() => setView("auto")}>Back to auto</button></>}
      </span>
    </div>
  );
}

/** Next prayer, always — whichever window is showing. */
function PrayerStrip() {
  const navigate = useNavigate();
  const to = useTo();
  const q = useQuery({ queryKey: ["habits"], queryFn: api.habits, staleTime: 60_000 });
  const prayer = q.data?.habits.find((h) => h.template === "prayer" && h.prayer?.nextPrayer);
  if (!prayer?.prayer?.nextPrayer) return null;
  const next = prayer.prayer.nextPrayer;
  const unmarked = prayer.prayer.unmarked.length;
  return (
    <div className="px-4">
      <button type="button" onClick={() => navigate(to("/habits"))}
        className="flex w-full items-center gap-3 rounded-[18px] px-4 py-3 text-left"
        style={{ background: "var(--tg-accent-soft)", boxShadow: "var(--tg-ring)" }}>
        <MoonStar size={19} style={{ color: "var(--tg-accent)" }} aria-hidden />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-[15px] font-semibold">Next prayer: {next.label} · {next.time}</span>
          {unmarked > 0 && <span className="text-[13px]" style={hint}>{unmarked} unmarked today — tap to mark</span>}
        </span>
        <ChevronRight size={16} style={hint} aria-hidden />
      </button>
    </div>
  );
}

/** Follow-up chips: weekly / pick a date / snooze / clear. Used for a topic
 *  (in its sheet), a whole project (in Summary) and on the task screen. */
export function FollowUpControls({ followUp, onSet, onClear, onSnooze }: {
  followUp: FollowUp | null | undefined;
  onSet: (body: { intervalDays?: number | null; date?: string | null }) => Promise<void>;
  onClear: () => Promise<void>;
  onSnooze: (days: number) => Promise<void>;
}) {
  const [picking, setPicking] = useState(false);
  const [custom, setCustom] = useState("");
  const label = followUpLabel(followUp);
  const due = isFollowUpDue(followUp);
  return (
    <div className="flex flex-col gap-2">
      <span className="text-[13.5px] font-semibold" style={{ color: due ? "var(--tg-danger)" : "var(--tg-fg)" }}>
        {label ?? "No follow-up set"}
        {followUp?.lastUpdateAt && <span className="font-normal" style={hint}> · last update {new Date(followUp.lastUpdateAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</span>}
      </span>
      <span className="text-[12.5px] leading-snug" style={hint}>
        Adding an update resets an interval follow-up's clock, so a weekly follow-up only chases you when a week passes with no update. A date follow-up stays on its date.
      </span>
      <div className="flex flex-wrap gap-1.5">
        <button type="button" className={chipBtn} style={followUp?.intervalDays === 7 ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : chipStyle}
          onClick={() => void onSet({ intervalDays: 7, date: null })}>Weekly</button>
        <span className="flex items-center gap-1">
          <input inputMode="numeric" value={custom} onChange={(e) => setCustom(e.target.value.replace(/[^\d]/g, ""))}
            placeholder="Days" aria-label="Follow up every N days" className="w-16 rounded-full px-2.5 py-1.5 text-[12.5px] outline-none"
            style={{ background: "var(--tg-secondary)", color: "var(--tg-fg)" }} />
          <button type="button" className={chipBtn} style={chipStyle} disabled={!custom || Number(custom) < 1}
            onClick={() => void onSet({ intervalDays: Number(custom), date: null })}>Every N days</button>
        </span>
        <button type="button" className={chipBtn} style={chipStyle} aria-expanded={picking} onClick={() => setPicking((v) => !v)}>On a date</button>
        {followUp && SNOOZE_OPTIONS.map((o) => (
          <button key={o.days} type="button" className={chipBtn} style={chipStyle} onClick={() => void onSnooze(o.days)}>
            Snooze: {o.label.toLowerCase()}
          </button>
        ))}
        {followUp && <button type="button" className={chipBtn} style={{ background: "var(--tg-block-bg)", color: "var(--tg-danger)" }} onClick={() => void onClear()}>Clear</button>}
      </div>
      {picking && (
        <DateField ariaLabel="Follow-up date" value={followUp?.date ?? ""}
          onChange={(v) => { if (v) { setPicking(false); void onSet({ date: v, intervalDays: null }); } }} />
      )}
    </div>
  );
}

// ------------------------------------------------- topic meta (v0.9.26)
const TOPIC_CHIP_STYLE: Record<TopicLabel, { background: string; color: string }> = {
  not_started: { background: "var(--tg-chip)", color: "var(--tg-fg)" },
  in_progress: { background: "var(--tg-accent-soft)", color: "var(--tg-link)" },
  waiting_client: { background: "var(--tg-note-bg)", color: "var(--tg-note-fg)" },
  waiting_material: { background: "var(--tg-note-bg)", color: "var(--tg-note-fg)" },
  blocked: { background: "var(--tg-block-bg)", color: "var(--tg-danger)" },
  done: { background: "var(--tg-secondary)", color: "var(--tg-hint)" },
};

export function TopicLabelChip({ label }: { label: TopicLabel }) {
  return (
    <span className="rounded-full px-2 py-0.5 align-middle text-[11.5px] font-bold" style={TOPIC_CHIP_STYLE[label]}>
      {TOPIC_LABEL_WORD[label]}
    </span>
  );
}

/** Label chip + cost/material/supplier/depends-on, as one wrapping line.
 *  Renders nothing when the topic carries no meta. */
export function TopicMetaLine({ t, siblings }: { t: TaskCard; siblings: TaskCard[] }) {
  const label = topicLabelOf(t);
  const rest = topicMetaParts(topicOf(t), siblings).slice(label ? 1 : 0);
  if (!label && rest.length === 0) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]" style={hint}>
      {label && <TopicLabelChip label={label} />}
      {rest.map((part) => <span key={part}>{part}</span>)}
    </span>
  );
}

const topicField = "rounded-[16px] px-3 py-2.5 text-[15px] outline-none";
const topicFieldStyle = { background: "var(--tg-secondary)", color: "var(--tg-fg)" } as const;

/** Edit a topic's label/cost/material/supplier/depends-on. Used from the
 *  project Summary and from the task screen; siblings are the project's
 *  topics (the depends-on choices), excluding the topic itself. */
export function TopicEditSheet({ t, siblings, onClose }: { t: TaskCard; siblings: TaskCard[]; onClose: () => void }) {
  const toast = useToast();
  const meta = topicOf(t);
  const [label, setLabel] = useState<TopicLabel | "">(topicLabelOf(t) ?? "");
  const [cost, setCost] = useState(meta?.cost === null || meta?.cost === undefined ? "" : String(meta.cost));
  const [material, setMaterial] = useState(meta?.material ?? "");
  const [supplier, setSupplier] = useState(meta?.supplier ?? "");
  const [dependsOnId, setDependsOnId] = useState(meta?.dependsOnId ?? "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const choices = siblings.filter((s) => s.id !== t.id);
  const save = async (clear = false) => {
    const parsedCost = cost.trim() === "" ? null : Number(cost.replace(/,/g, ""));
    if (!clear && parsedCost !== null && (!Number.isFinite(parsedCost) || parsedCost < 0)) {
      setError("Cost must be a number, 0 or more — or leave it empty.");
      return;
    }
    setSaving(true); setError("");
    try {
      // Clear-all is {label:null} ALONE — that is the server (and
      // standalone engine) signal to drop the whole topic meta.
      await api.setTopic(t.id, clear
        ? { label: null }
        : {
            label: label || null,
            cost: parsedCost,
            material: material.trim() || null,
            supplier: supplier.trim() || null,
            dependsOnId: dependsOnId || null,
          });
      await refreshAll();
      toast.show({ text: clear ? `Topic details cleared: ${t.title}` : `Topic saved: ${t.title}` });
      onClose();
    } catch (e) {
      setSaving(false);
      setError(errorText(e, "Couldn't save the topic. Try again."));
    }
  };
  return (
    <Sheet title={`Topic: ${t.title}`} onClose={onClose}>
      <span className="flex flex-col gap-1">
        <label htmlFor="topic-label" className="text-[13px] font-semibold" style={hint}>Status label</label>
        <select id="topic-label" value={label} onChange={(e) => setLabel(e.target.value as TopicLabel | "")}
          className={topicField} style={topicFieldStyle}>
          <option value="">No label</option>
          {TOPIC_LABELS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
        </select>
      </span>
      <div className="grid grid-cols-2 gap-2">
        <span className="flex flex-col gap-1">
          <label htmlFor="topic-cost" className="text-[13px] font-semibold" style={hint}>Cost</label>
          <input id="topic-cost" inputMode="decimal" value={cost} maxLength={20}
            onChange={(e) => setCost(e.target.value.replace(/[^\d.,]/g, ""))} placeholder="e.g. 1250"
            className={topicField} style={topicFieldStyle} />
        </span>
        <span className="flex flex-col gap-1">
          <label htmlFor="topic-material" className="text-[13px] font-semibold" style={hint}>Material</label>
          <input id="topic-material" value={material} maxLength={200} onChange={(e) => setMaterial(e.target.value)}
            placeholder="e.g. Cat6 cable" className={topicField} style={topicFieldStyle} />
        </span>
      </div>
      <span className="flex flex-col gap-1">
        <label htmlFor="topic-supplier" className="text-[13px] font-semibold" style={hint}>Supplier</label>
        <input id="topic-supplier" value={supplier} maxLength={200} onChange={(e) => setSupplier(e.target.value)}
          placeholder="Who it comes from" className={topicField} style={topicFieldStyle} />
      </span>
      <span className="flex flex-col gap-1">
        <label htmlFor="topic-depends" className="text-[13px] font-semibold" style={hint}>Depends on</label>
        <select id="topic-depends" value={dependsOnId} onChange={(e) => setDependsOnId(e.target.value)}
          className={topicField} style={topicFieldStyle} disabled={choices.length === 0}>
          <option value="">Nothing</option>
          {choices.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
        </select>
        {choices.length === 0 && <span className="text-[12.5px]" style={hint}>No other topics in this project to depend on yet.</span>}
      </span>
      <p className="m-0 rounded-[14px] px-3 py-2.5 text-[13px] leading-snug" style={{ background: "var(--tg-accent-soft)", color: "var(--tg-fg)" }}>
        Automations: <strong>Waiting client</strong> sets a follow-up in 3 days automatically.
        Setting <strong>Done</strong> adds a log entry automatically.
      </p>
      {error && <p className="m-0 text-[13.5px]" style={{ color: "var(--tg-danger)" }}>{error}</p>}
      <Button tone="accent" disabled={saving} onClick={() => void save()}>{saving ? "Saving…" : "Save topic"}</Button>
      {meta && (
        <Button tone="danger" disabled={saving} onClick={() => void save(true)}>Clear topic details</Button>
      )}
    </Sheet>
  );
}

interface TemplateRow { name: string; included: boolean }

/** Editable standard-topics checklist: rename, untick, remove or add rows,
 *  then apply. Topics already in the project start unticked. */
export function ProjectTemplateSheet({ slug, existingTitles, onClose }: {
  slug: string; existingTitles: string[]; onClose: () => void;
}) {
  const toast = useToast();
  const existing = new Set(existingTitles.map((x) => x.trim().toLowerCase()));
  const [rows, setRows] = useState<TemplateRow[]>(() =>
    STANDARD_TOPICS.map((name) => ({ name, included: !existing.has(name.toLowerCase()) })));
  const [error, setError] = useState("");
  const [applying, setApplying] = useState(false);
  const chosen = cleanTemplateTopics(rows.filter((r) => r.included).map((r) => r.name));
  const patchRow = (i: number, patch: Partial<TemplateRow>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const apply = async () => {
    if (!chosen.length) return;
    setApplying(true); setError("");
    try {
      const r = await api.applyProjectTemplate(slug, chosen);
      await refreshAll();
      const added = Array.isArray(r.created) ? r.created.length : chosen.length;
      const skipped = r.skipped?.length ? ` · ${r.skipped.length} already there` : "";
      toast.show({ text: `Added ${added} topic${added === 1 ? "" : "s"}${skipped}` });
      onClose();
    } catch (e) {
      setApplying(false);
      setError(errorText(e, "Couldn't add those topics. Try again."));
    }
  };
  return (
    <Sheet title="Standard topics" onClose={onClose}>
      <p className="m-0 text-[13.5px] leading-snug" style={hint}>
        Tick the topics this job needs, rename any of them, remove rows or add your own — then apply.
        Ones already in the project start unticked.
      </p>
      <div className="flex flex-col gap-1.5">
        {rows.map((row, i) => (
          <div key={i} className="flex items-center gap-2">
            <input type="checkbox" checked={row.included} aria-label={`Include ${row.name || "topic"}`}
              onChange={(e) => patchRow(i, { included: e.target.checked })} className="h-5 w-5 flex-none" />
            <label htmlFor={`template-row-${i}`} className="sr-only">Topic name</label>
            <input id={`template-row-${i}`} value={row.name} maxLength={120}
              onChange={(e) => patchRow(i, { name: e.target.value })}
              className={`${topicField} min-w-0 flex-1 py-2`} style={{ ...topicFieldStyle, opacity: row.included ? 1 : 0.55 }} />
            {existing.has(row.name.trim().toLowerCase()) && (
              <span className="flex-none text-[12px] font-semibold" style={hint}>already in</span>
            )}
            <button type="button" aria-label={`Remove ${row.name || "row"}`}
              onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
              className="flex-none rounded-full p-2" style={hint}><Trash2 size={16} aria-hidden /></button>
          </div>
        ))}
      </div>
      <button type="button" className={`${chipBtn} self-start`} style={chipStyle}
        onClick={() => setRows((rs) => [...rs, { name: "", included: true }])}>
        <Plus size={13} className="mr-1 inline" aria-hidden />Add a topic
      </button>
      {error && <p className="m-0 text-[13.5px]" style={{ color: "var(--tg-danger)" }}>{error}</p>}
      <Button tone="accent" disabled={applying || chosen.length === 0} onClick={() => void apply()}>
        {applying ? "Adding…" : `Apply ${chosen.length} topic${chosen.length === 1 ? "" : "s"}`}
      </Button>
    </Sheet>
  );
}

/** Gantt-lite: one row per dated topic over the next 30 days (a week of
 *  overdue run-up on the left). Bars run today→date, overdue in red. */
function TopicTimeline({ topics, now }: { topics: TaskCard[]; now: Date }) {
  const navigate = useNavigate();
  const to = useTo();
  const { items, todayPct, beyond, end } = topicTimeline(topics, now);
  const day = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return (
    <div className="flex flex-col gap-1.5 px-4 py-3" aria-label="Timeline, next 30 days">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[12px] font-semibold uppercase tracking-[0.08em]" style={hint}>Timeline · next 30 days</span>
        <span className="text-[12px]" style={hint}>to {day(end)}{beyond > 0 ? ` · ${beyond} later` : ""}</span>
      </div>
      {items.length === 0 ? (
        <p className="m-0 text-[13.5px]" style={hint}>No due or follow-up dates in the next 30 days. Give a topic a date or a follow-up and it shows here.</p>
      ) : (
        <>
          <div className="relative ml-[38%] h-4 text-[11px] font-semibold" style={hint} aria-hidden>
            <span className="absolute -translate-x-1/2" style={{ left: `${todayPct}%`, color: "var(--tg-danger)" }}>Today</span>
            <span className="absolute right-0">+30d</span>
          </div>
          {items.map(({ task, date, kind, overdue, dotPct, barLeftPct, barWidthPct }) => (
            <div key={task.id} className="flex items-center gap-2">
              <button type="button" onClick={() => navigate(to(`/task/${task.id}`))}
                className="w-[38%] flex-none truncate text-left text-[13px] font-medium"
                title={`${task.title} — ${kind} ${day(date)}${overdue ? " (overdue)" : ""}`}>
                {task.title}
                <span className="block truncate text-[11.5px] font-normal" style={{ color: overdue ? "var(--tg-danger)" : "var(--tg-hint)" }}>
                  {kind} {day(date)}{overdue ? " · overdue" : ""}
                </span>
              </button>
              <div className="relative h-5 min-w-0 flex-1 rounded-full" style={{ background: "var(--tg-secondary)" }} aria-hidden>
                <span className="absolute inset-y-0 w-px" style={{ left: `${todayPct}%`, background: "var(--tg-danger)", opacity: 0.65 }} />
                <span className="absolute top-1/2 h-2 -translate-y-1/2 rounded-full"
                  style={{
                    left: `${barLeftPct}%`, width: `${Math.max(barWidthPct, 1.5)}%`,
                    background: overdue ? "var(--tg-danger)" : "var(--tg-accent)", opacity: overdue ? 0.85 : 0.55,
                  }} />
                <span className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full"
                  style={{ left: `${dotPct}%`, background: overdue ? "var(--tg-danger)" : "var(--tg-accent)", boxShadow: "0 0 0 2px var(--tg-section)" }} />
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Today
export function TodayScreen() {
  const toast = useToast();
  const q = useQuery({ queryKey: ["today"], queryFn: api.today });
  const prefs = useQuery({ queryKey: ["prefs"], queryFn: api.prefs, staleTime: 60_000 });
  const [adding, setAdding] = useState(false);
  const [view, setView] = useState<WindowView>("auto");
  const navigate = useNavigate();
  const to = useTo();
  usePrimary(adding ? null : { label: "New task", onClick: () => setAdding(true) }, [adding]);
  const d = q.data;
  if (!d) return <p className="px-6 py-10 text-center" style={hint}>{q.isError ? errorText(q.error, "Couldn't load Today.") : "Loading…"}</p>;
  const total = d.counts.open + d.counts.done;
  const now = new Date();
  const vis = (cards: TaskCard[]) => cards.filter((c) => visibleInWindow(c, view, prefs.data, now));
  const pinned = vis(d.pinned), attention = vis(d.attention), later = vis(d.later), done = vis(d.done);
  const allCards = [...new Map([...d.pinned, ...d.attention, ...d.later, ...d.done].map((c) => [c.id, c])).values()];
  const held = heldCount(allCards, view, prefs.data, now);
  const followUpsDue = attention.filter((c) => isFollowUpDue(c.followUp, now));
  const nextOpen = workWindowOf(prefs.data).enabled ? nextWindowOpen(prefs.data, now) : null;
  // Dragging a filtered list must not drop the held tasks from the saved order.
  const mergeOrder = (full: TaskCard[], visibleOrder: string[]) => {
    const visibleIds = new Set(visibleOrder);
    let i = 0;
    return full.map((c) => (visibleIds.has(c.id) ? visibleOrder[i++]! : c.id));
  };
  const snoozeToNextWindow = async (c: TaskCard) => {
    const at = nextWindowOpen(prefs.data, new Date(), taskArea(c));
    if (!at) return;
    try {
      await api.patch(c.id, { snoozedUntil: at.toISOString() });
      await refreshAll();
      toast.show({ text: `Snoozed “${c.title}” until the ${AREA_LABEL[taskArea(c)]} window opens (${at.toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })})` });
    } catch (e) { toast.show({ text: errorText(e, "Couldn't snooze that task. Try again.") }); }
  };
  const name = prefs.data?.name;
  const hour = new Date().getHours();
  const hello = `${hour < 5 ? "Good night" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"}${name ? `, ${name}` : ""}`;
  return (
    <div className="screen-flow flex flex-col gap-5 pb-6">
      <PageTitle icon={<Sun size={28} style={{ color: "var(--tg-accent)" }} aria-hidden />} title="Today" sub={`${longDay(d.date)} · ${total ? `${d.counts.done} of ${total} done` : hello}`} />
      {prefs.data?.pausedUntil && (
        <div className="mx-4 rounded-[18px] px-4 py-3 text-[14px]" style={{ background: "var(--tg-note-bg)", color: "var(--tg-note-fg)", boxShadow: "0 0 0 1px var(--tg-note-line)" }}>
          Reminders are paused until {new Date(prefs.data.pausedUntil).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })}.{" "}
          <button type="button" className="font-semibold underline" onClick={async () => { try { await api.pause(0); await refreshAll(); } catch (e) { toast.show({ text: errorText(e, "Couldn't resume reminders. Try again.") }); } }}>Resume now</button>
        </div>
      )}
      <div className="px-4">
        <div className="flex items-center gap-3 rounded-[18px] px-4 py-3.5" style={{ background: "var(--tg-section)", boxShadow: "var(--tg-ring)" }}>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-[15.5px] font-semibold">{attention.length} need you · {later.length} later · {done.length} done</span>
            <span className="truncate text-[13.5px]" style={hint}>{attention[0] ? `Next: ${attention[0].title}` : later[0] ? `Next: ${later[0].title}` : held ? "All clear on this side." : "All clear — say something to capture it."}</span>
            {held > 0 && <span className="text-[13px] font-medium" style={{ color: "var(--tg-warn)" }}>{held} held by the {view === "auto" ? `${currentArea(prefs.data, now) === "work" ? "personal" : "work"} window` : "other side"} — tap {currentArea(prefs.data, now) === "work" ? "Personal" : "Work"} or All to peek.</span>}
            {followUpsDue.length > 0 && <span className="text-[13px] font-semibold" style={{ color: "var(--tg-danger)" }}>{followUpsDue.length} follow-up{followUpsDue.length === 1 ? "" : "s"} due: {followUpsDue.map((c) => c.title).join(", ")}</span>}
          </span>
          <button type="button" onClick={() => navigate(to("/capture"))} className="flex flex-none items-center gap-1.5 rounded-[16px] px-3.5 py-2.5 text-[14.5px] font-semibold" style={{ background: "var(--tg-accent)", color: "var(--tg-accent-fg)" }}>
            <Mic size={16} aria-hidden />Voice
          </button>
          <button type="button" onClick={() => navigate(to("/inquiry"))} className="flex-none rounded-[16px] px-3 py-2.5 text-[14px] font-semibold" style={{ background: "var(--tg-chip)" }}>Inquiry</button>
        </div>
      </div>
      <WindowToggle view={view} setView={setView} prefs={prefs.data} cards={allCards} />
      <PrayerStrip />
      {(() => { const next = later.find((t) => t.dueTime); return next ? (
        <div className="px-4">
          <button type="button" onClick={() => navigate(to(`/task/${next.id}`))} className="flex w-full items-center gap-3 rounded-[18px] px-4 py-3.5 text-left" style={{ background: "var(--tg-accent-soft)", boxShadow: "var(--tg-ring)" }}>
            <Target size={20} style={{ color: "var(--tg-accent)" }} aria-hidden />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-[12px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--tg-accent)" }}>Next up · {next.dueTime}</span>
              <span className="truncate text-[16px] font-semibold">{next.title}</span>
            </span>
            <ChevronRight size={16} style={hint} aria-hidden />
          </button>
        </div>) : null; })()}
      {pinned.length > 0 && (
        <Group title="Pinned">
          <Card><DraggableList items={pinned} onSave={(order) => api.reorderList("today:pinned", mergeOrder(d.pinned, order))} renderItem={(t) => <TaskRow t={t} chevron />} /></Card>
        </Group>
      )}
      {attention.length > 0 && (
        <Group title="Needs you now" warn help="Tasks whose time has come (or passed), ones you marked as partly done or waiting, and follow-ups that are due. I keep reminding you about these until you act.">
          <Card><DraggableList items={attention} onSave={(order) => api.reorderList("today:attention", mergeOrder(d.attention, order))} renderItem={(t) => (
            <div>
              <TaskRow t={t} chevron />
              {(isFollowUpDue(t.followUp, now) || nextOpen) && (
                <div className="flex flex-wrap items-center gap-1.5 px-4 pb-3 pl-[60px]">
                  {isFollowUpDue(t.followUp, now) && <span className="rounded-full px-2 py-0.5 text-[11.5px] font-bold" style={{ background: "var(--tg-block-bg)", color: "var(--tg-danger)" }}>Follow-up due</span>}
                  {nextOpen && <button type="button" className={chipBtn} style={chipStyle} onClick={() => void snoozeToNextWindow(t)}>Snooze to next {AREA_LABEL[taskArea(t)]} window</button>}
                </div>
              )}
            </div>
          )} /></Card>
        </Group>
      )}
      {(later.length > 0 || done.length > 0) && (
        <Group title="Later today">
          <DraggableList items={later} onSave={(order) => api.reorderList("today:later", mergeOrder(d.later, order))} renderItem={(t) => <TaskRow t={t} />} />{done.map((t) => <TaskRow key={t.id} t={t} />)}
        </Group>
      )}
      {total > 0 && pinned.length + attention.length + later.length + done.length === 0 && (
        <Empty title="Nothing on this side" text={`${held} task${held === 1 ? " is" : "s are"} held by the other window. Tap All above to see everything.`} />
      )}
      {total === 0 && (
        <Empty title="Nothing for today" text="Add something you want to get done. Give it a time and I'll remind you until it's finished.">
        </Empty>
      )}
      <div className="px-4">
        <button type="button" onClick={() => navigate(to("/notes/daily"))} className="flex w-full items-center gap-3 rounded-[18px] px-4 py-3.5 text-left" style={{ background: "var(--tg-section)", boxShadow: "var(--tg-ring)" }}>
          <NotebookPen size={20} style={{ color: "var(--tg-accent)" }} aria-hidden />
          <span className="flex flex-1 flex-col">
            <span className="text-[15.5px] font-semibold">Today's note</span>
            <span className="text-[13.5px]" style={hint}>What you sent me today, and the morning / evening summary</span>
          </span>
          <ChevronRight size={16} style={hint} aria-hidden />
        </button>
      </div>
      {adding && <AddSheet onClose={() => setAdding(false)} />}
    </div>
  );
}

// ---------------------------------------------------------------- Upcoming
export function UpcomingScreen() {
  const [days, setDays] = useState(14);
  const q = useQuery({ queryKey: ["upcoming", days], queryFn: () => api.upcoming(days) });
  const inbox = useQuery({ queryKey: ["inbox"], queryFn: api.inbox });
  const today = useQuery({ queryKey: ["today"], queryFn: api.today });
  const [adding, setAdding] = useState(false);
  usePrimary(adding ? null : { label: "New task", onClick: () => setAdding(true) }, [adding]);
  const undated = inbox.data?.tasks ?? [];
  return (
    <div className="screen-flow flex flex-col gap-5 pb-6 pt-2">
      <PageTitle icon={<CalendarDays size={26} style={{ color: "var(--tg-accent)" }} aria-hidden />} title="Upcoming" sub={days === 14 ? "The next two weeks" : "The next two months"} />
      <div className="flex gap-2 px-4">
        {[14, 60].map((d) => (
          <button key={d} type="button" onClick={() => setDays(d)} aria-pressed={days === d} className="rounded-full px-3.5 py-2 text-[13.5px] font-semibold" style={{ background: days === d ? "var(--tg-accent)" : "var(--tg-chip)", color: days === d ? "var(--tg-accent-fg)" : "var(--tg-fg)" }}>{d === 14 ? "14 days" : "60 days"}</button>
        ))}
      </div>
      {q.data?.length === 0 && <Empty title="Nothing planned" text="Tasks with a date in the next two weeks show up here." />}
      {q.data?.map((g) => (
        <Group key={g.date} title={today.data ? `${dayLabel(g.date, today.data.date)}${dayLabel(g.date, today.data.date).includes(" ") ? "" : ` · ${longDay(g.date)}`}` : g.date}>
          <Card><DraggableList items={g.tasks} onSave={(order) => api.reorderList(`upcoming:${g.date}`, order)} renderItem={(t) => <TaskRow t={t} chevron />} /></Card>
        </Group>
      ))}
      {undated.length > 0 && (
        <Group title="No date yet" help="Tasks without a date never remind you. Open one and pick a day when you're ready.">
          <Card><DraggableList items={undated} onSave={(order) => api.reorderList("inbox", order)} renderItem={(t) => <TaskRow t={t} chevron />} /></Card>
        </Group>
      )}
      {adding && <AddSheet onClose={() => setAdding(false)} />}
    </div>
  );
}

// ---------------------------------------------------------------- Projects
export const AREA_LABEL: Record<ProjectArea, string> = { work: "Work", personal: "Personal" };

export function AreaToggle({ value, onChange, label }: { value: ProjectArea; onChange: (a: ProjectArea) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex rounded-[16px] p-1" style={{ background: "var(--tg-secondary)" }}>
      {(["work", "personal"] as ProjectArea[]).map((a) => (
        <button key={a} type="button" role="radio" aria-checked={value === a} onClick={() => onChange(a)}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-[12px] px-3 py-2 text-[14.5px] font-semibold"
          style={value === a ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : { color: "var(--tg-fg)" }}>
          {a === "work" ? <Briefcase size={15} aria-hidden /> : <Sun size={15} aria-hidden />}{AREA_LABEL[a]}
        </button>
      ))}
    </div>
  );
}

const collapseKey = (a: ProjectArea) => `oc-projects-collapsed-${a}`;
const loadCollapsed = (a: ProjectArea) => { try { return localStorage.getItem(collapseKey(a)) === "1"; } catch { return false; } };

/** Quote chips with overflow collapse: first 3, then "+N more" / "Show
 *  less", so a quote range never floods the row (v0.9.29). */
function QuoteChips({ quoteNos, opening, onTap, labelFor, align = "end" }: {
  quoteNos: string[];
  opening: string | null;
  onTap: (quoteNo: string) => void;
  labelFor: (quoteNo: string) => string;
  align?: "end" | "start";
}) {
  const [expanded, setExpanded] = useState(false);
  const { shown, hidden } = visibleQuoteNos(quoteNos, expanded);
  return (
    <span className={`flex flex-wrap gap-1.5 ${align === "end" ? "justify-end" : ""}`}>
      {shown.map((qn) => (
        <button key={qn} type="button" disabled={opening !== null} onClick={() => onTap(qn)}
          aria-label={labelFor(qn)}
          className="flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[12.5px] font-semibold disabled:opacity-50"
          style={{ background: "var(--tg-accent-soft)", color: "var(--tg-link)" }}>
          <span>{opening === qn ? "Opening…" : qn}</span>
          <ExternalLink size={12} className="flex-none" aria-hidden />
        </button>
      ))}
      {(hidden > 0 || expanded) && quoteNos.length > 3 && (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}
          className="rounded-full px-2.5 py-1.5 text-[12.5px] font-semibold" style={chipStyle}>
          {expanded ? "Show less" : `+${hidden} more`}
        </button>
      )}
    </span>
  );
}

/** Work dashboard on its OWN screen (v0.9.29) — not a panel inside
 *  Projects. The summary numbers are controls: tapping one filters the
 *  project list below to that state; tapping it again (or All) clears. */
export function WorkDashboardScreen() {
  const navigate = useNavigate();
  const to = useTo();
  const toast = useToast();
  const [filter, setFilter] = useState<DashboardFilter>("all");
  const [openingQuote, setOpeningQuote] = useState<string | null>(null);
  const tapQuote = async (slug: string, quoteNo: string) => {
    if (openingQuote) return;
    setOpeningQuote(`${slug}:${quoteNo}`);
    try { await openQuote(quoteNo, toast); } finally { setOpeningQuote(null); }
  };
  const q = useQuery({ queryKey: ["work-dashboard"], queryFn: api.workDashboard, staleTime: 60_000 });
  const d = q.data;
  const shown = d ? filterDashboardProjects(d.projects, filter) : [];
  const stat = (key: DashboardFilter, value: string | number, danger = false) => {
    const active = filter === key;
    return (
      <button key={key} type="button" aria-pressed={active}
        aria-label={`Show projects: ${DASHBOARD_FILTER_LABEL[key]}`}
        onClick={() => setFilter(active ? "all" : key)}
        className="flex flex-col rounded-[14px] px-3 py-2 text-left"
        style={active ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : { background: "var(--tg-secondary)" }}>
        <strong className="text-[17px] leading-tight" style={!active && danger ? { color: "var(--tg-danger)" } : undefined}>{value}</strong>
        <span className="text-[11.5px] font-semibold uppercase tracking-[0.06em]" style={active ? undefined : hint}>{DASHBOARD_FILTER_LABEL[key]}</span>
      </button>
    );
  };
  const badge = (text: string, danger = false) => (
    <span key={text} className="rounded-full px-2 py-0.5 text-[11.5px] font-bold"
      style={danger ? { background: "var(--tg-block-bg)", color: "var(--tg-danger)" } : { background: "var(--tg-note-bg)", color: "var(--tg-note-fg)" }}>
      {text}
    </span>
  );
  return (
    <div className="flex flex-col gap-4 pb-6 pt-2">
      <PageTitle icon={<Briefcase size={26} style={{ color: "var(--tg-accent)" }} aria-hidden />} title="Work dashboard"
        sub={d ? `${d.totals.projects} work project${d.totals.projects === 1 ? "" : "s"}. Tap a number to filter the list.` : "Tap a number to filter the list."} />
      <section aria-label="Work dashboard" className="flex flex-col gap-2 px-4">
      <Card>
        {!d ? (
          <p className="m-0 px-4 py-3.5 text-[14px]" style={hint}>
            {q.isError ? errorText(q.error, "Work dashboard unavailable right now.") : "Loading work dashboard…"}
          </p>
        ) : (
          <>
            <div className="flex flex-wrap gap-2 px-4 py-3.5" role="group" aria-label="Filter projects by state">
              {stat("remaining", d.totals.open)}
              {stat("waiting", d.totals.waiting)}
              {stat("blocked", d.totals.blocked, d.totals.blocked > 0)}
              {stat("stale", d.totals.stale, d.totals.stale > 0)}
              {stat("overdue", d.totals.overdue, d.totals.overdue > 0)}
              {stat("followups", d.totals.followupsDue, d.totals.followupsDue > 0)}
              {stat("cost", formatCost(d.totals.costTotal) ?? "0")}
            </div>
            {(d.totals.waitingClient > 0 || d.totals.waitingMaterial > 0) && (
              <p className="m-0 px-4 pb-2 text-[13px]" style={hint}>
                Waiting: {d.totals.waitingClient} on client · {d.totals.waitingMaterial} on material
              </p>
            )}
            <p className="m-0 px-4 pb-2 text-[13px]" style={hint} role="status">
              {filter === "all"
                ? `Showing all ${shown.length} work project${shown.length === 1 ? "" : "s"}.`
                : <>Showing {shown.length} project{shown.length === 1 ? "" : "s"} — {DASHBOARD_FILTER_LABEL[filter]}.{" "}
                    <button type="button" className="font-semibold underline" onClick={() => setFilter("all")}>Show all</button></>}
            </p>
            {d.projects.length === 0 && (
              <p className="m-0 px-4 pb-3.5 text-[14px]" style={hint}>No work projects yet — they will show here with waiting, stale, overdue and cost totals.</p>
            )}
            {d.projects.length > 0 && shown.length === 0 && (
              <p className="m-0 px-4 pb-3.5 text-[14px]" style={hint}>No projects are {DASHBOARD_FILTER_LABEL[filter].toLowerCase()} right now. Tap the number again to show all.</p>
            )}
            {shown.map((proj) => {
              const labelLine = TOPIC_LABELS
                .filter((l) => proj.labels[l.value] > 0)
                .map((l) => `${TOPIC_LABEL_WORD[l.value]} ${proj.labels[l.value]}`)
                .join(" · ");
              const quoteNos = proj.quoteNos ?? parseQuoteNos(proj.quoteNo);
              return (
              <div key={proj.slug} className="flex w-full items-center gap-2 px-4 py-3">
              <button type="button" onClick={() => navigate(to(`/project/${encodeURIComponent(proj.slug)}`))}
                className="flex min-w-0 flex-1 items-center gap-3 text-left">
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate text-[15.5px] font-semibold">{proj.title}</span>
                  <span className="truncate text-[13px]" style={hint}>
                    {[proj.workType,
                      `${proj.open} remaining · ${proj.done} of ${proj.total} done`,
                      proj.costTotal ? `Cost ${formatCost(proj.costTotal)}` : null,
                      proj.lastActivity ? `last ${shortDate(proj.lastActivity)}` : null,
                    ].filter(Boolean).join(" · ")}
                  </span>
                  {labelLine && <span className="truncate text-[12.5px]" style={hint}>{labelLine}</span>}
                  {(proj.waiting > 0 || proj.blocked > 0 || proj.stale || proj.overdue > 0 || proj.followupsDue > 0) && (
                    <span className="mt-0.5 flex flex-wrap gap-1.5">
                      {proj.overdue > 0 && badge(`${proj.overdue} overdue`, true)}
                      {proj.followupsDue > 0 && badge(`${proj.followupsDue} follow-up due`, true)}
                      {proj.blocked > 0 && badge(`${proj.blocked} blocked`, true)}
                      {proj.waitingClient > 0 && badge(`${proj.waitingClient} waiting client`)}
                      {proj.waitingMaterial > 0 && badge(`${proj.waitingMaterial} waiting material`)}
                      {proj.waiting > 0 && proj.waitingClient + proj.waitingMaterial === 0 && badge(`${proj.waiting} waiting`)}
                      {proj.stale && badge("stale")}
                    </span>
                  )}
                </span>
              </button>
              {quoteNos.length > 0 && (
                <span className="max-w-[46%] flex-none">
                  <QuoteChips quoteNos={quoteNos} labelFor={(qn) => `Open quote ${qn} for ${proj.title}`}
                    opening={openingQuote?.startsWith(`${proj.slug}:`) ? openingQuote.slice(proj.slug.length + 1) : null}
                    onTap={(qn) => void tapQuote(proj.slug, qn)} />
                </span>
              )}
              <ChevronRight size={16} className="flex-none" style={hint} aria-hidden />
              </div>
              );
            })}
          </>
        )}
      </Card>
      </section>
    </div>
  );
}

export function ProjectsScreen() {
  const q = useQuery({ queryKey: ["projects"], queryFn: api.projects });
  const navigate = useNavigate();
  const to = useTo();
  const toast = useToast();
  const [creating, setCreating] = useState<ProjectArea | null>(null);
  const [moving, setMoving] = useState<Project | null>(null);
  const [projectSearch, setProjectSearch] = useState("");
  const searching = projectSearch.trim().length > 0;
  const [collapsed, setCollapsed] = useState<Record<ProjectArea, boolean>>(() => ({ work: loadCollapsed("work"), personal: loadCollapsed("personal") }));
  usePrimary(creating || moving ? null : { label: "New project", onClick: () => setCreating("work") }, [creating, moving]);
  const toggle = (a: ProjectArea) => setCollapsed((c) => {
    const next = { ...c, [a]: !c[a] };
    try { localStorage.setItem(collapseKey(a), next[a] ? "1" : "0"); } catch { /* private mode */ }
    return next;
  });
  const move = async (proj: Project, area: ProjectArea) => {
    try {
      await api.setProjectArea(proj.slug, area);
      haptic.ok(); setMoving(null); await refreshAll();
      toast.show({ text: `${proj.title} moved to ${AREA_LABEL[area]}` });
    } catch (e) { haptic.err(); toast.show({ text: errorText(e, "Couldn't move that project. Try again.") }); }
  };
  const row = (proj: Project) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => { timer = setTimeout(() => { haptic.ok(); setMoving(proj); }, 550); };
    const stop = () => { if (timer) clearTimeout(timer); };
    return (
      <div className="flex w-full items-center">
        <button type="button" onClick={() => navigate(to(`/project/${encodeURIComponent(proj.slug)}`))}
          onPointerDown={start} onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop}
          onContextMenu={(e) => { e.preventDefault(); setMoving(proj); }}
          className="flex min-w-0 flex-1 items-center gap-3.5 px-4 py-3.5 text-left">
          <Ring percent={proj.percent} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[16px] font-semibold">{proj.title}</span>
            <span className="truncate text-[13.5px]" style={{ color: proj.overdue || proj.blocked ? "var(--tg-warn)" : "var(--tg-hint)" }}>
              {[searching ? proj.workType : null, searching && proj.quoteNo ? `Quote ${(proj.quoteNos ?? parseQuoteNos(proj.quoteNo)).join(", ") || proj.quoteNo}` : null,
                searching ? (proj.people ?? []).map((x) => x.role ? `${x.name} · ${x.role}` : x.name).join(", ") || null : null,
                proj.total ? [`${proj.done} of ${proj.total} done`, proj.overdue ? `${proj.overdue} late` : "", proj.blocked ? `${proj.blocked} waiting` : "", proj.dueToday ? `${proj.dueToday} today` : "", proj.inquiryCount ? `${proj.inquiryCount} inquiry` : ""].filter(Boolean).join(" · ") : proj.inquiryCount ? `${proj.inquiryCount} inquiry to check` : "No tasks yet",
              ].filter(Boolean).join(" · ")}
            </span>
          </span>
          <ChevronRight size={16} style={hint} aria-hidden />
        </button>
        <button type="button" aria-label={`Move ${proj.title} to ${proj.area === "work" ? "Personal" : "Work"}`}
          onClick={() => setMoving(proj)} className="flex-none rounded-full p-2.5" style={hint}>
          <ArrowRightLeft size={16} aria-hidden />
        </button>
      </div>
    );
  };
  return (
    <div className="flex flex-col gap-4 pb-6 pt-2">
      <PageTitle icon={<FolderOpen size={26} style={{ color: "var(--tg-accent)" }} aria-hidden />} title="Projects" sub="Work and personal, kept apart. Each project is a note in your vault." />
      <div className="px-4">
        <div className="flex items-center gap-2 rounded-[16px] px-3.5 py-3" style={{ background: "var(--tg-secondary)", boxShadow: "var(--tg-ring)" }}>
          <Search size={17} style={hint} aria-hidden />
          <label htmlFor="project-search" className="sr-only">Search projects by name, work type, quote number or person</label>
          <input id="project-search" value={projectSearch} onChange={(e) => setProjectSearch(e.target.value)}
            placeholder="Search projects — name, work type, quote no, person…"
            className="min-w-0 flex-1 bg-transparent text-[15px] outline-none" />
          {searching && (
            <button type="button" onClick={() => setProjectSearch("")} className="flex-none rounded-full px-2 py-1 text-[13px] font-semibold" style={{ background: "var(--tg-chip)" }}>Clear</button>
          )}
        </div>
        {searching && (
          <p className="m-0 px-1 pt-2 text-[13px]" style={hint} role="status">
            {(q.data ?? []).filter((x) => projectMatches(x, projectSearch)).length} matching project{(q.data ?? []).filter((x) => projectMatches(x, projectSearch)).length === 1 ? "" : "s"} in Work and Personal.
          </p>
        )}
      </div>
      <div className="flex flex-col gap-5 px-4">
        {(["work", "personal"] as ProjectArea[]).map((area) => {
          const items = sortProjectMatches((q.data ?? []).filter((x) => (x.area ?? "work") === area && projectMatches(x, projectSearch)), projectSearch);
          return (
            <section key={area} aria-label={`${AREA_LABEL[area]} projects`} className="flex flex-col gap-2">
              <div className="flex items-center gap-2 px-1">
                <button type="button" aria-expanded={!collapsed[area]} onClick={() => toggle(area)}
                  className="flex flex-1 items-center gap-2 text-left">
                  {area === "work" ? <Briefcase size={17} style={{ color: "var(--tg-accent)" }} aria-hidden /> : <Sun size={17} style={{ color: "var(--tg-accent)" }} aria-hidden />}
                  <span className="font-display text-[17px] font-extrabold">{AREA_LABEL[area]}</span>
                  <span className="text-[13px]" style={hint}>{items.length} project{items.length === 1 ? "" : "s"}</span>
                  <ChevronDown size={16} style={{ ...hint, transform: collapsed[area] ? "rotate(-90deg)" : undefined }} aria-hidden />
                </button>
                <button type="button" aria-label={`New ${AREA_LABEL[area]} project`} onClick={() => setCreating(area)}
                  className="flex items-center gap-1 rounded-full px-3 py-1.5 text-[13px] font-semibold" style={{ background: "var(--tg-chip)" }}>
                  <Plus size={14} aria-hidden />New
                </button>
              </div>
              {(searching || !collapsed[area]) && (items.length > 0 ? (
                <Card>
                  {searching
                    ? items.map((proj) => <div key={proj.id}>{row(proj)}</div>)
                    : <DraggableList items={items} onSave={(order) => api.reorderProjects(order, area)} renderItem={row} />}
                </Card>
              ) : (
                <p className="m-0 px-2 py-1 text-[13.5px]" style={hint}>
                  {searching ? `No ${AREA_LABEL[area].toLowerCase()} projects match that search.` : `No ${AREA_LABEL[area].toLowerCase()} projects yet. Tap New, or move one here with the ⇄ button.`}
                </p>
              ))}
            </section>
          );
        })}
        {q.data?.length === 0 && <Empty title="No projects yet" text="A project groups tasks that belong together, like “Home lab” or a client site. Work projects and personal projects stay in their own sections." />}
      </div>
      {creating && <NewProjectSheet initialArea={creating} onClose={() => setCreating(null)} />}
      {moving && (
        <Sheet title={`Move “${moving.title}”`} onClose={() => setMoving(null)}>
          <p className="m-0 text-[14px]" style={hint}>It is in {AREA_LABEL[moving.area ?? "work"]} now. Moving keeps its tasks, people, location and order in the new section.</p>
          <AreaToggle label={`Section for ${moving.title}`} value={moving.area ?? "work"}
            onChange={(a) => { if (a !== (moving.area ?? "work")) void move(moving, a); }} />
          <Button onClick={() => setMoving(null)}>Cancel</Button>
        </Sheet>
      )}
    </div>
  );
}

export function ProjectScreen() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const to = useTo();
  const toast = useToast();
  const q = useQuery({ queryKey: ["project", slug], queryFn: () => api.project(slug!), enabled: !!slug });
  const [adding, setAdding] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [keepTasks, setKeepTasks] = useState(true);
  const p = q.data;
  useBack(() => navigate(to("/projects")));
  usePrimary(!adding && !deleting && p ? { label: `Add to ${p.title}`, onClick: () => setAdding(true) } : null, [adding, deleting, p?.title]);
  if (q.isError) return <Empty title="Couldn't load that project" text={errorText(q.error, "That project doesn't exist any more.")} />;
  if (!p) return <p className="px-6 py-10 text-center" style={hint}>Loading…</p>;
  return (
    <div className="flex flex-col gap-5 pb-6 pt-4">
      <div className="flex items-center gap-3.5 px-6">
        <Ring percent={p.percent} size={40} />
        <div className="flex min-w-0 flex-1 flex-col">
          <h1 className="m-0 truncate font-display text-[26px] font-extrabold tracking-tight">{p.title}</h1>
          <span className="text-[14px]" style={hint}>{[`Remaining ${p.openTasks.length + (p.inquiries?.length ?? 0)} · Done ${p.doneTasks.length}`, p.overdue ? `${p.overdue} late` : "", p.blocked ? `${p.blocked} waiting` : ""].filter(Boolean).join(" · ")}</span>
        </div>
        <button type="button" onClick={() => setDeleting(true)} aria-label={`Delete project ${p.title}`} className="rounded-full p-2" style={hint}><Trash2 size={18} /></button>
      </div>
      {/* Order (owner-approved 2026-12-29): Remaining → Updates → Done →
          Ideas → Visit reports. Project info (work/location/people) stays
          below those five. Nothing is deleted by ticking: a done topic
          moves to Done with its date, unticking moves it back. */}
      <ProjectSummary p={p} onShowDone={() => setShowDone(true)} />
      <div id="project-remaining"><Group title={`Remaining ${p.openTasks.length + (p.inquiries?.length ?? 0)}`} help="Open topics and tasks for this project. Tick one done and it moves to Done below with its date — ticking deletes nothing. Drag the grip handle to put tasks in the order you want to finish them.">
        {p.openTasks.length > 0 || p.inquiries?.length ? (
          <Card>
            {p.openTasks.length > 0 && <DraggableList items={p.openTasks} onSave={(order) => api.reorderProject(p.slug, order)} renderItem={(t) => <TaskRow t={t} chevron inProject />} />}
            {!!p.inquiries?.length && (
              <>
                <p className="m-0 px-4 pb-1 pt-3 text-[12px] font-semibold uppercase tracking-[0.08em]" style={hint}>Inquiry — to check</p>
                {p.inquiries.map((t) => <TaskRow key={t.id} t={t} chevron inProject />)}
              </>
            )}
          </Card>
        ) : (
          <Card><p className="m-0 px-4 py-3.5 text-[14.5px]" style={hint}>{p.total ? "All done here. Add the next thing when it comes up." : "No tasks yet. Add the first one with the button below."}</p></Card>
        )}
      </Group></div>
      <div id="project-updates"><UpdatesSection slug={p.slug} /></div>
      <section id="project-done" className="flex flex-col gap-2 px-4" aria-label="Done">
        <button type="button" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}
          className="flex items-center gap-2 px-1 text-left">
          <span className="text-[12px] font-semibold uppercase tracking-[0.08em]" style={hint}>Done {p.doneTasks.length}</span>
          <ChevronDown size={15} style={{ ...hint, transform: showDone ? undefined : "rotate(-90deg)" }} aria-hidden />
          <span className="text-[13px]" style={hint}>{showDone ? "Hide" : "Show"}</span>
        </button>
        {showDone && (p.doneTasks.length > 0 ? (
          <Card>{p.doneTasks.map((t) => <TaskRow key={t.id} t={t} inProject />)}</Card>
        ) : (
          <Card><p className="m-0 px-4 py-3.5 text-[14.5px]" style={hint}>Nothing done yet. Tick a topic in Remaining and it lands here with its date.</p></Card>
        ))}
      </section>
      <IdeasSection slug={p.slug} />
      <VisitsSection slug={p.slug} />
      {(p.area ?? "work") === "work" && <WorkInfoSection slug={p.slug} initial={p.workInfo} />}
      <div id="project-location"><LocationSection slug={p.slug} /></div>
      <div id="project-people"><PeopleSection slug={p.slug} projectTitle={p.title} /></div>
      {adding && <AddSheet project={{ slug: p.slug, title: p.title }} onClose={() => setAdding(false)} />}
      {deleting && (
        <Confirm
          title={`Delete “${p.title}”?`}
          text={<>The project's note goes to the vault's trash folder (<code>.trash</code>), so you can still find it in Obsidian.</>}
          confirm="Delete project"
          onClose={() => setDeleting(false)}
          onConfirm={async () => {
            let r;
            try { r = await api.deleteProject(p.slug, keepTasks); }
            catch (e) { toast.show({ text: errorText(e, "Couldn't delete that project. Try again.") }); return; }
            haptic.ok();
            setDeleting(false);
            await refreshAll();
            toast.show({ text: `Deleted ${r.title}${r.tasksKept ? ` · kept ${r.tasksKept} task${r.tasksKept > 1 ? "s" : ""}` : r.tasksDeleted ? ` and ${r.tasksDeleted} task${r.tasksDeleted > 1 ? "s" : ""}` : ""}` });
            navigate(to("/projects"));
          }}
        >
          {p.total > 0 && (
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="mb-1 text-[14px] font-semibold">Its {p.total} task{p.total > 1 ? "s" : ""}:</legend>
              {[[true, "Keep them (they stay in your lists, just not in a project)"], [false, "Delete them too"]].map(([v, label]) => (
                <label key={String(v)} className="flex items-center gap-3 rounded-[16px] px-3 py-2.5 text-[15px]" style={{ background: keepTasks === v ? "var(--tg-accent-soft)" : "var(--tg-secondary)" }}>
                  <input type="radio" name="keep" checked={keepTasks === v} onChange={() => setKeepTasks(v as boolean)} />
                  {label as string}
                </label>
              ))}
            </fieldset>
          )}
        </Confirm>
      )}
    </div>
  );
}


const STATUS_WORD: Record<string, string> = {
  backlog: "Someday", ready: "To do", in_progress: "Doing", blocked: "Waiting", done: "Done", cancelled: "Cancelled",
};
const shortDate = (iso: string | null | undefined) => iso
  ? new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" })
  : null;

/** Project Summary at the top: counts, one line per open topic (status, last
 *  update, follow-up), stale highlight, last activity, next follow-up,
 *  people/location shortcuts, share, and follow-up controls per topic and
 *  for the whole project. */
function ProjectSummary({ p, onShowDone }: { p: ProjectDetail; onShowDone: () => void }) {
  const toast = useToast();
  const navigate = useNavigate();
  const to = useTo();
  const updatesQ = useQuery({ queryKey: ["project-updates", p.slug], queryFn: () => api.projectUpdates(p.slug) });
  const updates = updatesQ.data?.updates ?? [];
  const peopleQ = useQuery({ queryKey: ["people", p.slug], queryFn: () => api.people(p.slug) });
  const locationQ = useQuery({ queryKey: ["project-location", p.slug], queryFn: () => api.projectLocation(p.slug) });
  const people = peopleQ.data?.people ?? p.people ?? [];
  const location = locationQ.data ?? p.location;
  const [updating, setUpdating] = useState<TaskCard | null>(null);
  const [updateText, setUpdateText] = useState("");
  const [followFor, setFollowFor] = useState<TaskCard | null>(null);
  const [topicFor, setTopicFor] = useState<TaskCard | null>(null);
  const [templating, setTemplating] = useState(false);
  const [labelFilter, setLabelFilter] = useState<TopicLabel | "all">("all");
  const now = new Date();
  const topics = [...p.openTasks, ...(p.inquiries ?? [])];
  const siblings = [...topics, ...p.doneTasks];
  const labelCounts = topicLabelCounts(topics);
  const filtered = labelFilter === "all" ? topics : topics.filter((t) => topicLabelOf(t) === labelFilter);
  const costTotal = topicCostTotal(topics);
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); await refreshAll(); if (ok) toast.show({ text: ok }); }
    catch (e) { toast.show({ text: errorText(e, "That didn't work. Try again.") }); }
  };
  const activity = [
    ...topics.map((t) => t.lastRemark?.at), ...p.doneTasks.map((t) => t.completedAt),
    ...updates.map((u) => u.updatedAt ?? u.date), p.followUp?.lastUpdateAt, p.followUp?.updatedAt,
  ].filter(Boolean).sort() as string[];
  const lastActivity = activity[activity.length - 1] ?? null;
  const nextFollow = [p.followUp, ...topics.map((t) => t.followUp)]
    .filter((f) => f?.nextAt).sort((a, b) => a!.nextAt!.localeCompare(b!.nextAt!))[0] ?? null;
  const topicLine = (t: TaskCard) => {
    const last = t.lastRemark?.at ?? t.followUp?.lastUpdateAt ?? null;
    const stale = isStale(last, now);
    const age = ageDays(last, now);
    return { last, stale, age };
  };
  const summaryText = () => [
    `${p.title} — ${AREA_LABEL[p.area ?? "work"]}${p.workInfo?.workType ? ` · ${p.workInfo.workType}` : ""}${p.workInfo?.quoteNo ? ` · Quote ${(p.workInfo.quoteNos ?? parseQuoteNos(p.workInfo.quoteNo)).join(", ") || p.workInfo.quoteNo}` : ""}`,
    `Remaining ${topics.length} · Done ${p.doneTasks.length} · Inquiries ${p.inquiries?.length ?? 0} · Updates ${updates.length}`,
    ...(location?.label || location?.url ? [`Location: ${location.label ?? location.url}`] : []),
    ...(people.length ? [`People: ${people.map((x) => [x.name, x.role, x.phone].filter(Boolean).join(" · ")).join("; ")}`] : []),
    "",
    ...topics.map((t) => {
      const { last, stale } = topicLine(t);
      const meta = topicMetaParts(topicOf(t), siblings);
      return `- ${t.title} [${STATUS_WORD[t.status] ?? t.status}]${meta.length ? ` (${meta.join(" · ")})` : ""}${t.lastRemark ? ` — ${shortDate(t.lastRemark.at)}: ${t.lastRemark.text}` : " — no update yet"}${followUpLabel(t.followUp, now) ? ` · ${followUpLabel(t.followUp, now)}` : ""}${stale ? " · STALE" : ""}${last && !t.lastRemark ? ` (last ${shortDate(last)})` : ""}`;
    }),
    ...(costTotal > 0 ? [`Topic cost total: ${formatCost(costTotal)}`] : []),
    ...(followUpLabel(p.followUp, now) ? ["", `Project follow-up: ${followUpLabel(p.followUp, now)}`] : []),
    ...(lastActivity ? [`Last activity: ${shortDate(lastActivity)}`] : []),
  ].join("\n");
  const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  return (
    <Group title="Summary" help="The whole project on one card: counts, each open topic with its last update and follow-up, and anything stale (no update in 7+ days). Share sends this as plain text.">
      <Card>
        <div className="flex flex-col gap-2.5 px-4 py-3.5">
          <span className="text-[12px] font-semibold uppercase tracking-[0.08em]" style={hint}>At a glance — tap a number to jump there</span>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Project counts">
            {([
              [`${topics.length}`, "Remaining", () => { setLabelFilter("all"); scrollTo("project-remaining"); }],
              [`${p.doneTasks.length}`, "Done", () => { onShowDone(); scrollTo("project-done"); }],
              [`${p.inquiries?.length ?? 0}`, "Inquiries", () => scrollTo("project-remaining")],
              [`${updates.length}`, "Updates", () => scrollTo("project-updates")],
              ...(costTotal > 0 ? [[formatCost(costTotal) ?? "0", "Cost", () => setLabelFilter("all")] as [string, string, () => void]] : []),
            ] as [string, string, () => void][]).map(([value, label, go]) => (
              <button key={label} type="button" onClick={go} aria-label={`Go to ${label.toLowerCase()}`}
                className="flex flex-col rounded-[14px] px-3 py-2 text-left" style={{ background: "var(--tg-secondary)" }}>
                <strong className="text-[17px] leading-tight">{value}</strong>
                <span className="text-[11.5px] font-semibold uppercase tracking-[0.06em]" style={hint}>{label}</span>
              </button>
            ))}
            {isFollowUpDue(p.followUp, now) && <span className="self-center rounded-full px-2 py-0.5 text-[11.5px] font-bold" style={{ background: "var(--tg-block-bg)", color: "var(--tg-danger)" }}>Project follow-up due</span>}
          </div>
          <span className="text-[12px] font-semibold uppercase tracking-[0.08em]" style={hint}>Filter topics by status</span>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter topics by status label">
            {(["all", ...TOPIC_LABELS.map((l) => l.value)] as (TopicLabel | "all")[]).map((value) => {
              const count = value === "all" ? topics.length : labelCounts[value];
              const active = labelFilter === value;
              return (
                <button key={value} type="button" aria-pressed={active} onClick={() => setLabelFilter(value)}
                  className={chipBtn}
                  style={active ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : { ...chipStyle, opacity: count === 0 && value !== "all" ? 0.55 : 1 }}>
                  {value === "all" ? "All" : TOPIC_LABEL_WORD[value]} {count}
                </button>
              );
            })}
          </div>
          <span className="text-[13px]" style={hint}>
            {lastActivity ? `Last activity ${shortDate(lastActivity)}` : "No activity yet"}
            {nextFollow?.nextAt ? ` · next follow-up ${shortDate(nextFollow.nextAt)}${isFollowUpDue(nextFollow, now) ? " (due)" : ""}` : ""}
          </span>
          <span className="text-[12px] font-semibold uppercase tracking-[0.08em]" style={hint}>Actions</span>
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className={chipBtn} style={chipStyle} onClick={() => scrollTo("project-people")}>
              <Users size={13} className="mr-1 inline" aria-hidden />People{people.length ? ` (${people.length})` : ""}
            </button>
            <button type="button" className={chipBtn} style={chipStyle} onClick={() => scrollTo("project-location")}>
              <MapPin size={13} className="mr-1 inline" aria-hidden />{location?.label ?? "Location"}
            </button>
            <button type="button" className={chipBtn} style={{ background: "var(--tg-accent)", color: "var(--tg-accent-fg)" }}
              onClick={() => void (async () => {
                const r = await shareText(summaryText(), p.title);
                if (r === "copied") toast.show({ text: "Summary copied — paste it anywhere" });
                else if (r === "failed") toast.show({ text: "Couldn't share or copy the summary on this device." });
              })()}>
              <Share2 size={13} className="mr-1 inline" aria-hidden />Share summary
            </button>
            <button type="button" className={chipBtn} style={chipStyle}
              onClick={() => void copyText(summaryText()).then((ok) => toast.show({ text: ok ? "Summary copied" : "Couldn't copy on this device." }))}>
              <Copy size={13} className="mr-1 inline" aria-hidden />Copy
            </button>
            <button type="button" className={chipBtn} style={chipStyle} onClick={() => setTemplating(true)}>
              <ListChecks size={13} className="mr-1 inline" aria-hidden />Standard topics
            </button>
          </div>
          <div className="rounded-[14px] px-3 py-2.5" style={{ background: "var(--tg-secondary)" }}>
            <span className="mb-1 block text-[12px] font-semibold uppercase tracking-[0.08em]" style={hint}>Edit — project follow-up</span>
            <FollowUpControls followUp={p.followUp}
              onSet={(body) => run(() => api.setProjectFollowUp(p.slug, body), "Project follow-up set")}
              onClear={() => run(() => api.clearProjectFollowUp(p.slug), "Project follow-up cleared")}
              onSnooze={(days) => run(() => api.snoozeProjectFollowUp(p.slug, days), "Project follow-up snoozed")} />
          </div>
        </div>
        <TopicTimeline topics={filtered} now={now} />
        {filtered.map((t) => {
          const { last, stale, age } = topicLine(t);
          return (
            <div key={t.id} className="flex flex-col gap-1 px-4 py-2.5"
              style={stale ? { background: "var(--tg-note-bg)", boxShadow: "inset 3px 0 0 var(--tg-warn)" } : undefined}>
              <button type="button" onClick={() => navigate(to(`/task/${t.id}`))} className="text-left text-[14.5px] leading-snug">
                <strong>{t.title}</strong>{" "}
                <span style={hint}>[{STATUS_WORD[t.status] ?? t.status}]</span>{" "}
                {t.lastRemark
                  ? <span style={hint}>{shortDate(t.lastRemark.at)}: {t.lastRemark.text}</span>
                  : <span style={hint}>no update yet{last ? ` · last ${shortDate(last)}` : ""}</span>}
                {followUpLabel(t.followUp, now) && (
                  <span className="font-semibold" style={{ color: isFollowUpDue(t.followUp, now) ? "var(--tg-danger)" : "var(--tg-link)" }}>
                    {" "}· {followUpLabel(t.followUp, now)}
                  </span>
                )}
                {stale && <span className="font-semibold" style={{ color: "var(--tg-warn)" }}> · stale {age}d</span>}
              </button>
              <TopicMetaLine t={t} siblings={siblings} />
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className={chipBtn} style={chipStyle} onClick={() => setTopicFor(t)}>Topic</button>
                <button type="button" className={chipBtn} style={chipStyle} onClick={() => { setUpdating(t); setUpdateText(""); }}>Add update</button>
                <button type="button" className={chipBtn} style={chipStyle} onClick={() => setFollowFor(t)}>Follow-up</button>
                {t.followUp && <button type="button" className={chipBtn} style={chipStyle}
                  onClick={() => void run(() => api.snoozeTaskFollowUp(t.id, 7), "Follow-up snoozed a week")}>Snooze 1w</button>}
                <button type="button" className={chipBtn} style={chipStyle}
                  onClick={() => void run(() => api.action(t.id, "done"), `Done: ${t.title}`)}>Done</button>
              </div>
            </div>
          );
        })}
        {topics.length === 0 && <p className="m-0 px-4 py-3 text-[14px]" style={hint}>Nothing remaining. Add a topic below when the next thing comes up, or apply the standard topics above.</p>}
        {topics.length > 0 && filtered.length === 0 && (
          <p className="m-0 px-4 py-3 text-[14px]" style={hint}>
            No topics labelled {labelFilter !== "all" ? TOPIC_LABEL_WORD[labelFilter] : ""} yet. Tap Topic on a topic to set its label, or tap All.
          </p>
        )}
      </Card>
      {topicFor && <TopicEditSheet t={topicFor} siblings={siblings} onClose={() => setTopicFor(null)} />}
      {templating && (
        <ProjectTemplateSheet slug={p.slug} existingTitles={siblings.map((s) => s.title)} onClose={() => setTemplating(false)} />
      )}
      {updating && (
        <Sheet title={`Update: ${updating.title}`} onClose={() => setUpdating(null)}>
          <label htmlFor="topic-update" className="sr-only">Update</label>
          <textarea id="topic-update" autoFocus value={updateText} maxLength={2000} rows={3}
            onChange={(e) => setUpdateText(e.target.value)} placeholder="What's happening? e.g. waiting for parts"
            className="rounded-[16px] px-3 py-2.5 text-[15px] outline-none"
            style={{ background: "var(--tg-secondary)", color: "var(--tg-fg)" }} />
          <span className="text-[12.5px]" style={hint}>Saving an update resets this topic's interval follow-up clock (a date follow-up stays on its date).</span>
          <Button tone="accent" disabled={!updateText.trim()} onClick={() => {
            const t = updating; setUpdating(null);
            void run(() => api.remark(t.id, updateText.trim()), "Update saved");
          }}>Save update</Button>
        </Sheet>
      )}
      {followFor && (
        <Sheet title={`Follow-up: ${followFor.title}`} onClose={() => setFollowFor(null)}>
          <FollowUpControls followUp={followFor.followUp}
            onSet={async (body) => { await run(() => api.setTaskFollowUp(followFor.id, body), "Follow-up set"); setFollowFor(null); }}
            onClear={async () => { await run(() => api.clearTaskFollowUp(followFor.id), "Follow-up cleared"); setFollowFor(null); }}
            onSnooze={async (days) => { await run(() => api.snoozeTaskFollowUp(followFor.id, days), "Follow-up snoozed"); setFollowFor(null); }} />
        </Sheet>
      )}
    </Group>
  );
}


function WorkInfoSection({ slug, initial }: { slug: string; initial?: ProjectWorkInfo }) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [openingQuote, setOpeningQuote] = useState<string | null>(null);
  const [workType, setWorkType] = useState("");
  const [quoteNo, setQuoteNo] = useState("");
  const q = useQuery({ queryKey: ["project-work-info", slug], queryFn: () => api.projectWorkInfo(slug), initialData: initial });
  const info = q.data;
  const open = () => { setWorkType(info?.workType ?? ""); setQuoteNo(info?.quoteNo ?? ""); setEditing(true); };
  const save = async () => {
    try {
      await api.setProjectWorkInfo(slug, { workType: workType.trim() || null, quoteNo: quoteNo.trim() || null });
      setEditing(false); await refreshAll(); toast.show({ text: "Work info saved" });
    } catch (e) { toast.show({ text: errorText(e, "Couldn't save work info. Try again.") }); }
  };
  const tapQuote = async (qn: string) => {
    if (openingQuote) return;
    setOpeningQuote(qn);
    try { await openQuote(qn, toast); } finally { setOpeningQuote(null); }
  };
  const inputStyle = { background: "var(--tg-secondary)", color: "var(--tg-fg)" } as const;
  const row = (label: string, value?: string | null) => (
    <div className="flex items-start gap-3 px-4 py-3">
      <span className="w-24 flex-none text-[13px] font-semibold" style={hint}>{label}</span>
      <span className="min-w-0 flex-1 text-[15px] font-semibold leading-snug">{value || <span className="font-normal" style={hint}>Not set</span>}</span>
    </div>
  );
  return (
    <Group title="Project info — work" help="Work type and Quote No for this job. Saved as work_type: and quote_no: in the project note, so they sync with the vault. Existing Systems / References sections show here until you save.">
      <Card>
        {row("Work type", info?.workType)}
        {info?.quoteNo ? (
          <div className="flex items-start gap-3 px-4 py-3">
            <span className="w-24 flex-none pt-1.5 text-[13px] font-semibold" style={hint}>Quote No</span>
            <span className="min-w-0 flex-1">
              {(info.quoteNos ?? parseQuoteNos(info.quoteNo)).length
                ? <QuoteChips quoteNos={info.quoteNos ?? parseQuoteNos(info.quoteNo)} align="start"
                    opening={openingQuote} onTap={(qn) => void tapQuote(qn)} labelFor={(qn) => `Open quote ${qn}`} />
                : <span className="text-[15px] font-semibold" style={{ color: "var(--tg-danger)" }}>{info.quoteNo} — not recognised, edit it</span>}
            </span>
          </div>
        ) : row("Quote No", info?.quoteNo)}
        {q.isError && <p className="m-0 px-4 pb-3 text-[14px]" style={hint}>{errorText(q.error, "Couldn't load work info.")}</p>}
        <div className="px-4 py-3"><Button tone="accent" onClick={open}><Pencil size={16} aria-hidden />Edit work info</Button></div>
      </Card>
      {editing && (
        <Sheet title="Work info" onClose={() => setEditing(false)}>
          <span className="flex flex-col gap-1">
            <label htmlFor="project-work-type" className="text-[13px] font-semibold" style={hint}>Work type</label>
            <input id="project-work-type" value={workType} maxLength={500} onChange={(e) => setWorkType(e.target.value)} placeholder="CCTV · Network · Alarm" className="rounded-[16px] px-3 py-2.5 text-[15px] outline-none" style={inputStyle} />
          </span>
          <span className="flex flex-col gap-1">
            <label htmlFor="project-quote-no" className="text-[13px] font-semibold" style={hint}>Quote No</label>
            <input id="project-quote-no" value={quoteNo} maxLength={500} onChange={(e) => setQuoteNo(e.target.value)} placeholder="AJ-57276, AJ-57277 or AJ-57117 to AJ-57121" className="rounded-[16px] px-3 py-2.5 text-[15px] outline-none" style={inputStyle} />
            <span className="text-[12.5px] leading-snug" style={hint}>{QUOTE_NO_HINT} Once saved, tap the Quote No to open the quote (sign-in in Settings → Quotation).</span>
          </span>
          <Button tone="accent" onClick={() => void save()}>Save work info</Button>
        </Sheet>
      )}
    </Group>
  );
}

function LocationSection({ slug }: { slug: string }) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [locating, setLocating] = useState<number | null>(null);
  const [pendingFix, setPendingFix] = useState<LocationFix | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const q = useQuery({ queryKey: ["project-location", slug], queryFn: () => api.projectLocation(slug) });
  const loc = q.data;
  const open = () => { setLabel(loc?.label ?? ""); setUrl(loc?.url ?? ""); setEditing(true); };
  const saveFix = async (fix: LocationFix) => {
    try {
      await api.setProjectLocation(slug, {
        label: label.trim() || coordsLabel(fix),
        url: mapsUrlFor(fix),
      });
      setPendingFix(null); setEditing(false); await refreshAll();
      toast.show({ text: Number.isFinite(fix.accuracy) ? `Current location saved (±${Math.round(fix.accuracy)} m)` : "Current location saved (accuracy unknown)" });
    } catch (e) {
      // Keep the captured pin in the fields so Save location retries without re-sampling GPS.
      setLabel(label.trim() || coordsLabel(fix)); setUrl(mapsUrlFor(fix)); setPendingFix(null); setEditing(true);
      toast.show({ text: errorText(e, "Couldn't save that location. The pin is in the fields — tap Save location to retry.") });
    }
  };
  const useCurrent = async () => {
    if (locating !== null) return; // double-tap guard (button also disabled)
    // Telegram Mini App: navigator.geolocation is not the supported path;
    // Bot API 8.0+ LocationManager is. Adapt it to the same sampler.
    const tgLoc = window.Telegram?.WebApp?.LocationManager;
    // In Telegram without LocationManager (pre-Bot-API-8.0 client) there is no
    // supported path — do not fall through to webview geolocation.
    const inTelegram = !!window.Telegram?.WebApp;
    const geo = tgLoc ? telegramGeo(tgLoc) : (!inTelegram && "geolocation" in navigator ? navigator.geolocation : null);
    if (!geo) {
      toast.show({ text: inTelegram
        ? "Location isn't available in this Telegram version. Update Telegram, or paste a maps link instead. Nothing was saved."
        : "This device has no location access. Paste a maps link instead. Nothing was saved." });
      return;
    }
    const ctl = new AbortController(); abortRef.current = ctl;
    setLocating(-1);
    try {
      const fix = await sampleCurrentLocation(geo, {
        signal: ctl.signal,
        onUpdate: (best) => setLocating(Number.isFinite(best.accuracy) ? Math.round(best.accuracy) : -1),
      });
      // Poor accuracy or replacing an existing location needs a confirm first.
      if (isPoorAccuracy(fix) || (loc?.url && loc.url !== mapsUrlFor(fix))) setPendingFix(fix);
      else await saveFix(fix);
    } catch (e) {
      toast.show({ text: errorText(e, "Couldn't get your current location. Nothing was saved.") });
    } finally { abortRef.current = null; setLocating(null); }
  };
  const save = async () => {
    try {
      // Omit unchanged fields (omitted = preserve): an unchanged merged
      // label of any size never has to travel or pass a length bound
      // when only the maps link is being fixed, and vice versa.
      const nextLabel = label.trim() || null, nextUrl = url.trim() || null;
      await api.setProjectLocation(slug, {
        ...(nextLabel !== (loc?.label ?? null) ? { label: nextLabel } : {}),
        ...(nextUrl !== (loc?.url ?? null) ? { url: nextUrl } : {}),
      });
      setEditing(false); await refreshAll(); toast.show({ text: "Project location saved" });
    } catch (e) { toast.show({ text: errorText(e, "Couldn't save that location. Paste the full maps link.") }); }
  };
  const inputStyle = { background: "var(--tg-secondary)", color: "var(--tg-fg)" } as const;
  return (
    <Group title="Project info — location" help="Where this project is. Paste the maps share link once, then tap Open in Maps whenever you need to go there. It lives under ## Location in the project note.">
      <Card>
        <div className="flex items-center gap-2 px-4 py-3">
          <MapPin size={17} className="flex-none" style={{ color: "var(--tg-accent)" }} aria-hidden />
          <span className="min-w-0 flex-1 text-[15px] font-semibold leading-snug">
            {loc?.label || (loc?.url ? "Project location" : <span className="font-normal" style={hint}>No location yet — paste the maps link for this project.</span>)}
          </span>
          {loc?.url && (
            <a href={loc.url} target="_blank" rel="noreferrer" className="flex-none rounded-[14px] px-3 py-2 text-[14px] font-semibold" style={{ background: "var(--tg-accent)", color: "var(--tg-accent-fg)" }}>Open in Maps</a>
          )}
          <button type="button" aria-label="Edit project location" className="rounded-full p-1.5" style={hint} onClick={open}><Pencil size={16} /></button>
        </div>
        {q.isError && <p className="m-0 px-4 pb-3 text-[14px]" style={hint}>{errorText(q.error, "Couldn't load the project location.")}</p>}
      </Card>
      {editing && (
        <Sheet title="Project location" onClose={() => { abortRef.current?.abort(); setEditing(false); }}>
          <span className="flex flex-col gap-1">
            <label htmlFor="project-location-label" className="text-[13px] font-semibold" style={hint}>Name (optional)</label>
            <input id="project-location-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Site / building / gate" className="rounded-[16px] px-3 py-2.5 text-[15px] outline-none" style={inputStyle} />
          </span>
          <span className="flex flex-col gap-1">
            <label htmlFor="project-location-url" className="text-[13px] font-semibold" style={hint}>Maps link</label>
            <input id="project-location-url" value={url} maxLength={500} inputMode="url" autoComplete="off" onChange={(e) => setUrl(e.target.value)} placeholder="Paste Google Maps link…" className="rounded-[16px] px-3 py-2.5 text-[15px] outline-none" style={inputStyle} />
          </span>
          <Button tone="accent" onClick={() => void save()}>Save location</Button>
          <Button onClick={() => void useCurrent()} disabled={locating !== null}>
            {locating === null ? "Use current location"
              : locating < 0 ? "Getting your location…"
              : `Getting your location… ±${locating} m`}
          </Button>
          <p className="m-0 text-[13px]" style={hint}>
            Waits up to 15 seconds for the most accurate GPS fix, then saves an exact pin in this project's note — anyone who can see the project or its synced vault can open it.
          </p>
        </Sheet>
      )}
      {pendingFix && (
        <Confirm
          title={isPoorAccuracy(pendingFix) ? "Accuracy is poor" : "Replace saved location?"}
          text={isPoorAccuracy(pendingFix)
            ? (Number.isFinite(pendingFix.accuracy)
              ? `Best fix is only ±${Math.round(pendingFix.accuracy)} m — the pin could be well off, especially indoors. Save it anyway?`
              : "Your device didn't report how accurate this fix is — the pin could be well off, especially indoors. Save it anyway?")
            : `This project already has a saved location. Replace it with your current location${Number.isFinite(pendingFix.accuracy) ? ` (±${Math.round(pendingFix.accuracy)} m)` : " (accuracy unknown)"}?`}
          confirm={isPoorAccuracy(pendingFix) ? "Save anyway" : "Replace"}
          tone="accent"
          onConfirm={() => void saveFix(pendingFix)}
          onClose={() => setPendingFix(null)}
        />
      )}
    </Group>
  );
}

function PeopleSection({ slug, projectTitle }: { slug: string; projectTitle?: string }) {
  const toast = useToast();
  const [editing, setEditing] = useState<ProjectPerson | "new" | null>(null);
  const [form, setForm] = useState({ name: "", role: "", phone: "" });
  const q = useQuery({ queryKey: ["people", slug], queryFn: () => api.people(slug) });
  const people = q.data?.people ?? [];
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); await refreshAll(); if (ok) toast.show({ text: ok }); }
    catch (e) { toast.show({ text: errorText(e, "That didn't work. Try again.") }); }
  };
  const open = (person: ProjectPerson | "new") => {
    setEditing(person);
    setForm(person === "new" ? { name: "", role: "", phone: "" }
      : { name: person.name, role: person.role ?? "", phone: person.phone ?? "" });
  };
  const save = () => {
    if (!form.name.trim() || !editing) return;
    const body = { name: form.name.trim(), role: form.role.trim() || null, phone: form.phone.trim() || null };
    const target = editing;
    setEditing(null);
    void run(() => target === "new" ? api.addPerson(slug, body) : api.updatePerson(slug, target.id, body),
      target === "new" ? "Person added to project info" : "Project info updated");
  };
  const inputStyle = { background: "var(--tg-secondary)", color: "var(--tg-fg)" } as const;
  const field = (label: string, key: keyof typeof form, props: Record<string, string> = {}) => (
    <span className="flex min-w-0 flex-1 flex-col gap-1">
      <label htmlFor={`person-${key}`} className="text-[13px] font-semibold" style={hint}>{label}</label>
      <input id={`person-${key}`} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        className="rounded-[16px] px-3 py-2.5 text-[15px] outline-none" style={inputStyle} {...props} />
    </span>
  );
  return (
    <Group title="Project info — people" help="Contact details live here, in the project info (## People in the project note), not inside each inquiry. An inquiry just picks a person; editing them here fixes every inquiry at once.">
      <Card>
        {people.map((person) => {
          const digits = (person.phone ?? "").replace(/[^\d+]/g, "");
          const contact = contactOf(person, projectTitle);
          const copyFull = () => void copyText(contactText(contact))
            .then((ok) => toast.show({ text: ok ? `Copied ${person.name}` : "Couldn't copy on this device." }));
          let pressTimer: ReturnType<typeof setTimeout> | undefined;
          return (
            <div key={person.id} className="flex flex-col gap-1.5 px-4 py-3"
              onPointerDown={() => { pressTimer = setTimeout(copyFull, 550); }}
              onPointerUp={() => pressTimer && clearTimeout(pressTimer)}
              onPointerLeave={() => pressTimer && clearTimeout(pressTimer)}
              onPointerCancel={() => pressTimer && clearTimeout(pressTimer)}
              onContextMenu={(e) => { e.preventDefault(); copyFull(); }}>
              <div className="flex items-start gap-2">
                <Users size={17} className="mt-0.5 flex-none" style={{ color: "var(--tg-accent)" }} aria-hidden />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-[15px] font-semibold leading-snug">{person.name}{person.role ? <span className="font-normal" style={hint}> · {person.role}</span> : null}</span>
                  {person.phone && <span className="text-[13.5px]" style={hint}>{person.phone}</span>}
                </span>
                {digits && <>
                  <a href={`tel:${digits}`} aria-label={`Call ${person.name}`} className="rounded-full p-1.5" style={{ color: "var(--tg-link)" }}><Phone size={16} aria-hidden /></a>
                  <a href={`https://wa.me/${digits.replace(/^\+/, "")}`} target="_blank" rel="noreferrer" aria-label={`WhatsApp ${person.name}`} className="rounded-full p-1.5" style={{ color: "var(--tg-link)" }}><MessageCircle size={16} aria-hidden /></a>
                </>}
                <button type="button" aria-label={`Edit ${person.name}`} className="rounded-full p-1.5" style={hint} onClick={() => open(person)}><Pencil size={16} /></button>
                <button type="button" aria-label={`Delete ${person.name}`} className="rounded-full p-1.5" style={hint}
                  onClick={() => void run(() => api.deletePerson(slug, person.id), "Person removed from project info")}><Trash2 size={16} /></button>
              </div>
              <div className="flex flex-wrap gap-1.5 pl-[25px]">
                {person.phone && <button type="button" className={chipBtn} style={chipStyle}
                  onClick={() => void copyText(person.phone!).then((ok) => toast.show({ text: ok ? "Phone copied" : "Couldn't copy on this device." }))}>Copy phone</button>}
                <button type="button" className={chipBtn} style={chipStyle} onClick={copyFull}>Copy full</button>
                <button type="button" className={chipBtn} style={chipStyle}
                  onClick={() => void shareText(contactText(contact), person.name).then((r) => {
                    if (r === "copied") toast.show({ text: "Contact copied — paste it anywhere" });
                    else if (r === "failed") toast.show({ text: "Couldn't share or copy on this device." });
                  })}>Share</button>
                <button type="button" className={chipBtn} style={chipStyle}
                  onClick={() => void shareVcf(contact).then((r) => {
                    if (r === "downloaded") toast.show({ text: "Contact file (.vcf) downloaded" });
                  }).catch((e) => toast.show({ text: errorText(e, "Couldn't make the contact file. Try Copy full instead.") }))}>Share .vcf</button>
                <span className="self-center text-[11.5px]" style={hint}>long-press copies full</span>
              </div>
            </div>
          );
        })}
        {q.isError && <p className="m-0 px-4 py-3 text-[14px]" style={hint}>{errorText(q.error, "Couldn't load people.")}</p>}
        {!q.isError && people.length === 0 && (
          <p className="m-0 px-4 py-3 text-[14px]" style={hint}>No people yet. Add the technician, engineer or vendor for this project — inquiries pick from here.</p>
        )}
        <div className="px-4 py-3">
          <Button tone="accent" onClick={() => open("new")}><Plus size={16} aria-hidden />Add person</Button>
        </div>
      </Card>
      {editing && (
        <Sheet title={editing === "new" ? "Add person" : "Edit person"} onClose={() => setEditing(null)}>
          <div className="flex gap-2">
            {field("Name or company", "name", { placeholder: "Name or company", maxLength: "120" })}
            <span className="flex w-[38%] flex-col gap-1">
              <label htmlFor="person-role" className="text-[13px] font-semibold" style={hint}>Role</label>
              <input id="person-role" value={form.role} maxLength={60} list="person-roles" placeholder="Technician"
                onChange={(e) => setForm({ ...form, role: e.target.value })}
                className="rounded-[16px] px-3 py-2.5 text-[15px] outline-none" style={inputStyle} />
              <datalist id="person-roles"><option value="Technician" /><option value="Engineer" /><option value="Supervisor" /><option value="Vendor" /><option value="Client" /></datalist>
            </span>
          </div>
          {field("Phone / WhatsApp", "phone", { placeholder: "+966…", maxLength: "40", inputMode: "tel", autoComplete: "tel" })}
          <Button tone="accent" disabled={!form.name.trim()} onClick={save}>{editing === "new" ? "Add to project info" : "Save"}</Button>
        </Sheet>
      )}
    </Group>
  );
}

function UpdatesSection({ slug }: { slug: string }) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [editing, setEditing] = useState<ProjectUpdate | null>(null);
  const [editText, setEditText] = useState("");
  const [deleting, setDeleting] = useState<ProjectUpdate | null>(null);
  const q = useQuery({ queryKey: ["project-updates", slug], queryFn: () => api.projectUpdates(slug) });
  const updates = q.data?.updates ?? [];
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); await refreshAll(); if (ok) toast.show({ text: ok }); }
    catch (e) { toast.show({ text: errorText(e, "That didn't work. Try again.") }); }
  };
  const add = () => {
    if (!text.trim()) return;
    const t = text.trim();
    setText("");
    void run(() => api.addProjectUpdate(slug, t), "Update added");
  };
  const inputStyle = { background: "var(--tg-secondary)", color: "var(--tg-fg)" } as const;
  return (
    <Group title="Updates" help="A running log for the whole project — what changed, what arrived, what someone said. Newest first. They live under ## Updates in the project note, so they sync and export with the vault. Updates on a single topic still live on that topic.">
      <Card>
        <div className="flex gap-2 px-4 py-3.5">
          <label htmlFor="project-update-text" className="sr-only">New project update</label>
          <input id="project-update-text" value={text} maxLength={2000} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && add()} placeholder="Add an update…"
            className="min-w-0 flex-1 rounded-[16px] px-3 py-2.5 text-[15px] outline-none" style={inputStyle} />
          <Button tone="accent" disabled={!text.trim()} onClick={add}><Plus size={16} aria-hidden />Add</Button>
        </div>
        {updates.map((u) => (
          <div key={u.id} className="flex items-start gap-2 px-4 py-3">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-[15px] leading-snug">{u.text}</span>
              {u.date && <span className="text-[12.5px]" style={hint}>{longDay(u.date)} · {u.date}</span>}
            </span>
            <button type="button" aria-label="Edit update" className="rounded-full p-1.5" style={hint}
              onClick={() => { setEditing(u); setEditText(u.text); }}><Pencil size={16} /></button>
            <button type="button" aria-label="Delete update" className="rounded-full p-1.5" style={hint}
              onClick={() => setDeleting(u)}><Trash2 size={16} /></button>
          </div>
        ))}
        {q.isError && <p className="m-0 px-4 py-3 text-[14px]" style={hint}>{errorText(q.error, "Couldn't load updates.")}</p>}
        {!q.isError && updates.length === 0 && (
          <p className="m-0 px-4 py-3 text-[14px]" style={hint}>No updates yet. Add the first one above — it stays dated, newest first.</p>
        )}
      </Card>
      {editing && (
        <Sheet title="Edit update" onClose={() => setEditing(null)}>
          <label htmlFor="project-update-edit" className="sr-only">Update</label>
          <input id="project-update-edit" autoFocus value={editText} maxLength={2000} onChange={(e) => setEditText(e.target.value)}
            className="rounded-[18px] px-3.5 py-3 text-[16px] outline-none" style={inputStyle} />
          {editing.date && <p className="m-0 text-[13px]" style={hint}>Added {editing.date} — editing keeps that date.</p>}
          <Button tone="accent" disabled={!editText.trim()} onClick={() => { const id = editing.id; setEditing(null); void run(() => api.updateProjectUpdate(slug, id, editText.trim()), "Update saved"); }}>Save update</Button>
        </Sheet>
      )}
      {deleting && (
        <Confirm title="Delete this update?" text={deleting.text} confirm="Delete update"
          onClose={() => setDeleting(null)}
          onConfirm={async () => { const id = deleting.id; setDeleting(null); await run(() => api.deleteProjectUpdate(slug, id), "Update deleted"); }} />
      )}
    </Group>
  );
}

function IdeasSection({ slug }: { slug: string }) {
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [text, setText] = useState("");
  const [topic, setTopic] = useState("");
  const [editing, setEditing] = useState<ProjectIdea | null>(null);
  const [editText, setEditText] = useState("");
  const [editTopic, setEditTopic] = useState("");
  const q = useQuery({ queryKey: ["ideas", slug, search], queryFn: () => api.ideas(slug, search) });
  const ideas = q.data?.ideas ?? [];
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); await refreshAll(); if (ok) toast.show({ text: ok }); }
    catch (e) { toast.show({ text: errorText(e, "That didn't work. Try again.") }); }
  };
  const add = () => {
    if (!text.trim()) return;
    const t = text.trim(), tp = topic.trim();
    setText(""); setTopic("");
    void run(() => api.addIdea(slug, t, tp || undefined), "Idea saved");
  };
  const inputStyle = { background: "var(--tg-secondary)", color: "var(--tg-fg)" } as const;
  return (
    <Group title="Ideas" help="Ideas about this project or its topics. They live under ## Ideas in the project note, so Obsidian sees them too. Convert one to a task when you're ready to do it.">
      <Card>
        <div className="flex flex-col gap-2 px-4 py-3.5">
          <div className="flex gap-2">
            <label htmlFor="idea-text" className="sr-only">New idea</label>
            <input id="idea-text" value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} placeholder="Add an idea…" className="min-w-0 flex-1 rounded-[16px] px-3 py-2.5 text-[15px] outline-none" style={inputStyle} />
            <Button tone="accent" disabled={!text.trim()} onClick={add}><Lightbulb size={16} aria-hidden />Add</Button>
          </div>
          <label htmlFor="idea-topic" className="sr-only">Topic (optional)</label>
          <input id="idea-topic" value={topic} maxLength={60} onChange={(e) => setTopic(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} placeholder="Topic (optional) — e.g. Networking" className="rounded-[16px] px-3 py-2.5 text-[14px] outline-none" style={inputStyle} />
          <div className="flex items-center gap-2 rounded-[16px] px-3 py-2" style={inputStyle}>
            <Search size={15} style={hint} aria-hidden />
            <label htmlFor="idea-search" className="sr-only">Search ideas</label>
            <input id="idea-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search ideas" className="min-w-0 flex-1 bg-transparent text-[14px] outline-none" />
          </div>
        </div>
        <DraggableList items={ideas} onSave={(order) => search ? Promise.reject(new Error("Clear the search to reorder ideas.")) : api.reorderIdeas(slug, order)} renderItem={(idea) => (
          <div className="flex items-start gap-2 px-4 py-3">
            <Lightbulb size={17} className="mt-0.5 flex-none" style={{ color: idea.pinned ? "var(--tg-accent)" : "var(--tg-hint)" }} aria-hidden />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-[15px] leading-snug">{idea.topic && <strong>{idea.topic}: </strong>}{idea.text}</span>
              {idea.created && <span className="text-[12px]" style={hint}>{idea.created}{idea.pinned ? " · pinned" : ""}</span>}
            </span>
            <button type="button" aria-label={idea.pinned ? "Unpin idea" : "Pin idea"} className="rounded-full p-1.5" style={hint} onClick={() => void run(() => api.updateIdea(slug, idea.id, { pinned: !idea.pinned }))}>
              {idea.pinned ? <PinOff size={16} /> : <Pin size={16} />}
            </button>
            <button type="button" aria-label="Edit idea" className="rounded-full p-1.5" style={hint} onClick={() => { setEditing(idea); setEditText(idea.text); setEditTopic(idea.topic ?? ""); }}>
              <Pencil size={16} />
            </button>
            <button type="button" aria-label="Convert idea to task" title="Convert to task" className="rounded-full p-1.5" style={{ color: "var(--tg-link)" }} onClick={() => void run(() => api.convertIdea(slug, idea.id), "Task created from idea")}>
              <ListChecks size={17} />
            </button>
            <button type="button" aria-label="Delete idea" className="rounded-full p-1.5" style={hint} onClick={() => void run(() => api.deleteIdea(slug, idea.id), "Idea deleted")}>
              <Trash2 size={16} />
            </button>
          </div>
        )} />
        {q.isError && <p className="m-0 px-4 py-3 text-[14px]" style={hint}>{errorText(q.error, "Couldn't load ideas.")}</p>}
        {!q.isError && ideas.length === 0 && (
          <p className="m-0 px-4 py-3 text-[14px]" style={hint}>{search ? "No ideas match that search." : "No ideas yet. Capture one above — about the project, or a topic in it."}</p>
        )}
      </Card>
      {editing && (
        <Sheet title="Edit idea" onClose={() => setEditing(null)}>
          <label htmlFor="idea-edit-text" className="sr-only">Idea</label>
          <input id="idea-edit-text" autoFocus value={editText} maxLength={2000} onChange={(e) => setEditText(e.target.value)} className="rounded-[18px] px-3.5 py-3 text-[16px] outline-none" style={inputStyle} />
          <label htmlFor="idea-edit-topic" className="sr-only">Topic (optional)</label>
          <input id="idea-edit-topic" value={editTopic} maxLength={60} onChange={(e) => setEditTopic(e.target.value)} placeholder="Topic (optional)" className="rounded-[18px] px-3.5 py-3 text-[15px] outline-none" style={inputStyle} />
          <Button tone="accent" disabled={!editText.trim()} onClick={() => { const id = editing.id; setEditing(null); void run(() => api.updateIdea(slug, id, { text: editText.trim(), topic: editTopic.trim() || null }), "Idea updated"); }}>Save idea</Button>
        </Sheet>
      )}
    </Group>
  );
}


function VisitsSection({ slug }: { slug: string }) {
  const toast = useToast();
  const [siteFilter, setSiteFilter] = useState("");
  const [editing, setEditing] = useState<ProjectVisit | "new" | null>(null);
  const q = useQuery({ queryKey: ["visits", slug, siteFilter], queryFn: () => api.visits(slug, siteFilter) });
  const visits = q.data?.visits ?? [];
  const summary = q.data?.summary;
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); await refreshAll(); if (ok) toast.show({ text: ok }); }
    catch (e) { toast.show({ text: errorText(e, "That didn't work. Try again.") }); }
  };
  const exportAs = (format: "xlsx" | "pdf", audience: "boss" | "internal") =>
    void run(async () => {
      const how = await api.visitExport(slug, format, audience, siteFilter);
      toast.show({ text: how === "shared" ? "Report shared." : `Report downloaded (${audience} ${format.toUpperCase()}).` });
    });
  return (
    <Group title="Visit reports" help="Site visits for this project: date, site, who went, purpose, comments and follow-ups. They live under ## Visit reports in the project note. A follow-up becomes a task so it gets chased. Export an Excel sheet or PDF for your boss, or the internal version with status and attachments.">
      <Card>
        <div className="flex flex-col gap-2.5 px-4 py-3.5">
          <div className="flex flex-wrap items-center gap-2 text-[13.5px]" style={hint}>
            <span><strong style={{ color: "var(--tg-fg)" }}>{summary?.total ?? 0}</strong> visit{(summary?.total ?? 0) === 1 ? "" : "s"}</span>
            <span aria-hidden>·</span>
            <span><strong style={{ color: summary?.openFollowUps ? "var(--tg-danger)" : "var(--tg-fg)" }}>{summary?.openFollowUps ?? 0}</strong> open follow-up{(summary?.openFollowUps ?? 0) === 1 ? "" : "s"}</span>
            {summary?.lastVisit && <><span aria-hidden>·</span><span>last {summary.lastVisit}</span></>}
            <span className="flex-1" />
            <Button tone="accent" onClick={() => setEditing("new")}><Plus size={16} aria-hidden />Add visit</Button>
          </div>
          {!!summary?.sites.length && (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by site">
              {["", ...summary.sites].map((site) => (
                <button key={site || "all"} type="button" onClick={() => setSiteFilter(site)}
                  className="rounded-full px-3 py-1.5 text-[13px] font-semibold"
                  style={siteFilter === site
                    ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" }
                    : { background: "var(--tg-chip)", color: "var(--tg-fg)" }}>
                  {site || "All sites"}
                </button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-1.5">
            <Button onClick={() => exportAs("xlsx", "boss")}><FileSpreadsheet size={15} aria-hidden />Excel for boss</Button>
            <Button onClick={() => exportAs("pdf", "boss")}><FileText size={15} aria-hidden />PDF for boss</Button>
            <Button onClick={() => exportAs("xlsx", "internal")}><Download size={15} aria-hidden />Excel internal</Button>
            <Button onClick={() => exportAs("pdf", "internal")}><Download size={15} aria-hidden />PDF internal</Button>
          </div>
        </div>
        {visits.map((v) => (
          <div key={v.id} className="flex items-start gap-2 px-4 py-3">
            <MapPin size={17} className="mt-0.5 flex-none" style={{ color: "var(--tg-accent)" }} aria-hidden />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-[15px] font-semibold leading-snug">{v.date} · {v.site}</span>
              {(v.who || v.purpose) && <span className="text-[13.5px]" style={hint}>{[v.who, v.purpose].filter(Boolean).join(" · ")}</span>}
              {v.comments && <span className="whitespace-pre-line text-[14px] leading-snug">{v.comments}</span>}
              {v.followUp && (
                <span className="text-[13.5px] font-semibold" style={{ color: v.followUpOpen ? "var(--tg-danger)" : "var(--tg-hint)" }}>
                  Follow-up: {v.followUp}{v.followUpDue ? ` (due ${v.followUpDue})` : ""} — {v.followUpOpen ? "open" : "done"}
                </span>
              )}
              {v.attachments.map((a) => (
                <button key={a} type="button" className="flex items-center gap-1.5 self-start text-[13px] font-medium" style={{ color: "var(--tg-link)" }}
                  onClick={() => void run(() => api.downloadFile(`/projects/${encodeURIComponent(slug)}/visits/${encodeURIComponent(v.id)}/attachment?path=${encodeURIComponent(a)}`, a.split("/").pop() ?? "attachment"))}>
                  <Paperclip size={13} aria-hidden />{a.split("/").pop()}
                </button>
              ))}
            </span>
            <label className="cursor-pointer rounded-full p-1.5" style={hint} title="Attach photo or file">
              <Paperclip size={16} aria-hidden />
              <span className="sr-only">Attach photo or file to visit {v.date} {v.site}</span>
              <input type="file" className="hidden" accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.txt,.csv"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  if (file.size > 10 * 1024 * 1024) { toast.show({ text: "Attachments must be at most 10 MB." }); return; }
                  void run(async () => {
                    const buf = new Uint8Array(await file.arrayBuffer());
                    let bin = "";
                    for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.subarray(i, i + 8192));
                    await api.addVisitAttachment(slug, v.id, file.name, btoa(bin));
                  }, "Attachment saved");
                }} />
            </label>
            <button type="button" aria-label="Edit visit" className="rounded-full p-1.5" style={hint} onClick={() => setEditing(v)}>
              <Pencil size={16} />
            </button>
            <button type="button" aria-label="Delete visit" className="rounded-full p-1.5" style={hint}
              onClick={() => void run(() => api.deleteVisit(slug, v.id), "Visit deleted")}>
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        {q.isError && <p className="m-0 px-4 py-3 text-[14px]" style={hint}>{errorText(q.error, "Couldn't load visit reports.")}</p>}
        {!q.isError && visits.length === 0 && (
          <p className="m-0 px-4 py-3 text-[14px]" style={hint}>{siteFilter ? "No visits to that site yet." : "No visits yet. Add the first site visit above."}</p>
        )}
      </Card>
      {editing && <VisitSheet slug={slug} visit={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </Group>
  );
}

function VisitSheet({ slug, visit, onClose }: { slug: string; visit: ProjectVisit | null; onClose: () => void }) {
  const toast = useToast();
  const today = new Date().toLocaleDateString("en-CA");
  const [date, setDate] = useState(visit?.date ?? today);
  const [site, setSite] = useState(visit?.site ?? "");
  const [who, setWho] = useState(visit?.who ?? "");
  const [purpose, setPurpose] = useState(visit?.purpose ?? "");
  const [comments, setComments] = useState(visit?.comments ?? "");
  const [followUp, setFollowUp] = useState(visit?.followUp ?? "");
  const [followUpDue, setFollowUpDue] = useState(visit?.followUpDue ?? "");
  const [listening, setListening] = useState(false);
  const inputStyle = { background: "var(--tg-secondary)", color: "var(--tg-fg)" } as const;
  const field = "w-full rounded-[16px] px-3.5 py-2.5 text-[15px] outline-none";
  const label = "text-[13px] font-semibold";
  const save = async () => {
    if (!site.trim()) return;
    const body = {
      date, site: site.trim(), who: who.trim() || null, purpose: purpose.trim() || null,
      comments: comments.trim() || null, followUp: followUp.trim() || null,
      followUpDue: followUp.trim() ? followUpDue || null : null,
    };
    try {
      if (visit) await api.updateVisit(slug, visit.id, body);
      else await api.addVisit(slug, body);
      await refreshAll();
      toast.show({ text: visit ? "Visit updated" : followUp.trim() ? "Visit saved — follow-up task created" : "Visit saved" });
      onClose();
    } catch (e) {
      toast.show({ text: errorText(e, "Couldn't save that visit. Try again.") });
    }
  };
  const dictate = () => {
    const SR = (window as unknown as { SpeechRecognition?: never; webkitSpeechRecognition?: never }).SpeechRecognition
      ?? (window as unknown as { webkitSpeechRecognition?: never }).webkitSpeechRecognition;
    if (!SR) { toast.show({ text: "Voice typing isn't available in this browser. Type the comments instead." }); return; }
    const r = new (SR as new () => {
      lang: string; interimResults: boolean;
      onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
      onerror: ((e: { error?: string }) => void) | null;
      onend: (() => void) | null; start: () => void; stop: () => void;
    })();
    r.lang = navigator.language || "en-US";
    r.interimResults = false;
    r.onresult = (e) => {
      const heard = [...Array.from(e.results)].map((res) => res[0]?.transcript ?? "").join(" ").trim();
      if (heard) setComments((c) => (c ? `${c}\n${heard}` : heard));
    };
    r.onerror = (e) => {
      setListening(false);
      toast.show({ text: e.error === "not-allowed" ? "Microphone permission was not granted — allow it, or type instead." : "Voice typing stopped. Type the comments instead." });
    };
    r.onend = () => setListening(false);
    setListening(true);
    try { r.start(); } catch { setListening(false); }
  };
  return (
    <Sheet title={visit ? "Edit visit" : "Add visit"} onClose={onClose}>
      <div className="flex gap-2">
        <span className="flex flex-col gap-1">
          <label htmlFor="visit-date" className={label} style={hint}>Date</label>
          <DateField id="visit-date" ariaLabel="Date" value={date} onChange={setDate} clearable={false} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <label htmlFor="visit-site" className={label} style={hint}>Site</label>
          <input id="visit-site" autoFocus={!visit} value={site} maxLength={200} onChange={(e) => setSite(e.target.value)} placeholder="e.g. Riyadh DC" className={field} style={inputStyle} />
        </span>
      </div>
      <span className="flex flex-col gap-1">
        <label htmlFor="visit-who" className={label} style={hint}>Who visited</label>
        <input id="visit-who" value={who} maxLength={200} onChange={(e) => setWho(e.target.value)} placeholder="e.g. Sabbir" className={field} style={inputStyle} />
      </span>
      <span className="flex flex-col gap-1">
        <label htmlFor="visit-purpose" className={label} style={hint}>Purpose</label>
        <input id="visit-purpose" value={purpose} maxLength={500} onChange={(e) => setPurpose(e.target.value)} placeholder="e.g. UPS inspection" className={field} style={inputStyle} />
      </span>
      <span className="flex flex-col gap-1">
        <span className="flex items-center justify-between">
          <label htmlFor="visit-comments" className={label} style={hint}>Comments</label>
          <button type="button" onClick={dictate} disabled={listening} className="flex items-center gap-1 text-[13px] font-semibold" style={{ color: "var(--tg-link)" }}>
            <Mic size={14} aria-hidden />{listening ? "Listening…" : "Voice"}
          </button>
        </span>
        <textarea id="visit-comments" value={comments} maxLength={4000} rows={4} onChange={(e) => setComments(e.target.value)} placeholder="What you found, what was said…" className={field} style={inputStyle} />
      </span>
      <div className="flex gap-2">
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <label htmlFor="visit-followup" className={label} style={hint}>Follow-up (becomes a task)</label>
          <input id="visit-followup" value={followUp} maxLength={500} onChange={(e) => setFollowUp(e.target.value)} placeholder="e.g. Order batteries" className={field} style={inputStyle} />
        </span>
        <span className="flex flex-col gap-1">
          <label htmlFor="visit-followup-due" className={label} style={hint}>Due</label>
          <DateField id="visit-followup-due" ariaLabel="Due" value={followUpDue} onChange={setFollowUpDue} />
        </span>
      </div>
      <Button tone="accent" disabled={!site.trim() || !date} onClick={() => void save()}>{visit ? "Save visit" : "Add visit"}</Button>
    </Sheet>
  );
}

export function NewProjectSheet({ onClose, initialArea = "work" }: { onClose: () => void; initialArea?: ProjectArea }) {
  const navigate = useNavigate();
  const to = useTo();
  const toast = useToast();
  const [name, setName] = useState("");
  const [area, setArea] = useState<ProjectArea>(initialArea);
  const [withTemplate, setWithTemplate] = useState(true);
  const [error, setError] = useState("");
  const submit = async () => {
    if (!name.trim()) return;
    try {
      const p = await api.createProject(name.trim(), area);
      haptic.ok();
      if (area === "work" && withTemplate) {
        try {
          await api.applyProjectTemplate(p.slug, [...STANDARD_TOPICS]);
        } catch {
          toast.show({ text: "Project created, but the standard topics couldn't be added — add them from the project Summary." });
        }
      }
      await refreshAll();
      onClose();
      navigate(to(`/project/${encodeURIComponent(p.slug)}`));
    } catch (e) {
      haptic.err();
      setError(errorText(e, "Couldn't create that project. Try a different name."));
    }
  };
  usePrimary({ label: "Create project", onClick: () => void submit(), enabled: !!name.trim() }, [name]);
  useBack(onClose);
  const { tg } = usePlatform();
  return (
    <Sheet title="New project" onClose={onClose}>
      <label htmlFor="new-proj" className="sr-only">Project name</label>
      <input id="new-proj" autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void submit()} placeholder="e.g. Home lab" className="rounded-[18px] px-3.5 py-3 text-[16.5px] outline-none" style={{ background: "var(--tg-secondary)", color: "var(--tg-fg)" }} />
      <AreaToggle label="Project section" value={area} onChange={setArea} />
      {area === "work" && (
        <label className="flex items-start gap-3 rounded-[16px] px-3 py-2.5 text-[14.5px]" style={{ background: "var(--tg-secondary)" }}>
          <input type="checkbox" checked={withTemplate} onChange={(e) => setWithTemplate(e.target.checked)} className="mt-0.5 h-5 w-5 flex-none" />
          <span>
            Add standard topics
            <span className="block text-[13px]" style={hint}>{STANDARD_TOPICS.join(" · ")} — rename or remove any of them later, or apply an edited set from the project Summary instead.</span>
          </span>
        </label>
      )}
      <span className="text-[12.5px]" style={hint}>Creates <code>projects/{name.trim() ? name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") : "name"}.md</code> in your notes, in the {AREA_LABEL[area]} section.</span>
      {error && <p className="m-0 text-[13px]" style={{ color: "var(--tg-danger)" }}>{error}</p>}
      {!tg && <Button tone="accent" disabled={!name.trim()} onClick={() => void submit()}>Create project</Button>}
    </Sheet>
  );
}

// ---------------------------------------------------------------- More (phones / Telegram)
/** Every secondary destination, grouped by job. Shared by the More
 * screen and the phone bottom-bar More sheet so nothing is reachable
 * in one and lost in the other. */
export const MORE_GROUPS: [string, [string, string, string, typeof Sun][]][] = [
  ["Check & daily", [
    ["/dashboard", "Work dashboard", "Work projects by waiting, blocked, stale, overdue and cost", Briefcase],
    ["/inquiry", "Inquiry", "Things to check or ask later, grouped by project", HelpCircle],
    ["/habits", "Habits", "Daily streaks and prayer times", Flame],
    ["/focus", "Focus", "Today's top 3 and a focus timer", Target],
  ]],
  ["Find", [
    ["/search", "Search", "Find projects, tasks and notes, or ask a question about them", Search],
    ["/notes/daily", "Today's note", "Everything you sent today, and the daily summaries", NotebookPen],
  ]],
  ["System", [
    ["/notifications", "Notifications", "Due, overdue, upcoming, and this device's alerts", Bell],
    ["/settings", "Settings", "Reminders, daily summaries, time zone, look, updates", SettingsIcon],
    ["/help", "Help & guide", "How it works, in five short steps", HelpCircle],
  ]],
];

export function MoreScreen() {
  const navigate = useNavigate();
  const to = useTo();
  const { tg } = usePlatform();
  return (
    <div className="flex flex-col gap-4 pb-10 pt-2">
      <PageTitle title="More" />
      {MORE_GROUPS.map(([group, items]) => (
        <Group key={group} title={group}>
          <Card>
            {items.filter(([path]) => !(tg && path === "/map")).map(([path, label, sub, Icon]) => (
              <button key={path} type="button" onClick={() => navigate(to(path))} className="flex min-h-14 w-full items-center gap-3.5 px-4 py-3 text-left">
                <span className="flex h-9 w-9 flex-none items-center justify-center rounded-[10px]" style={{ background: "var(--tg-accent-soft)", color: "var(--tg-link)" }}><Icon size={18} aria-hidden /></span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-[16px] font-semibold">{label}</span>
                  <span className="text-[13.5px]" style={hint}>{sub}</span>
                </span>
                <ChevronRight size={16} style={hint} aria-hidden />
              </button>
            ))}
          </Card>
        </Group>
      ))}
    </div>
  );
}
