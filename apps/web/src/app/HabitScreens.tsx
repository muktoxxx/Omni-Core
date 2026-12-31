import { useQuery } from "@tanstack/react-query";
import {
  BedDouble, Bell, BellOff, BookOpen, Check, Code, Droplets, Dumbbell, Flame,
  Languages, MapPin, Minus, MoonStar, Plus, Volume2, VolumeX,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, errorText, refreshAll } from "../lib/api";
import type { Habit, HabitConfig, HabitTemplate, PrayerKey, ProjectArea } from "../lib/types";
import { currentArea, habitArea, visibleHabitInWindow, type WindowView } from "../lib/windows";
import { AreaToggle, WindowToggle } from "./screens";
import { useBack, usePrimary, useTo } from "./platform";
import { Button, Card, DraggableList, Empty, Group, hint, PageTitle, Select, Sheet, TimeField, useToast } from "./ui";

const field = "min-w-0 flex-1 rounded-[10px] px-3 py-2.5 text-[15px]";
const fieldStyle = { background: "var(--tg-secondary)", color: "var(--tg-fg)" };
const chip = { background: "var(--tg-chip)", color: "var(--tg-fg)" };

export const TEMPLATES: { id: HabitTemplate; label: string; blurb: string; icon: React.ReactNode }[] = [
  { id: "prayer", label: "Prayer", blurb: "Five daily prayers, times, qada", icon: <MoonStar size={22} aria-hidden /> },
  { id: "reading", label: "Reading", blurb: "Book, pages a day, progress", icon: <BookOpen size={22} aria-hidden /> },
  { id: "exercise", label: "Exercise", blurb: "Minutes or sets a day", icon: <Dumbbell size={22} aria-hidden /> },
  { id: "language", label: "Language", blurb: "Minutes of practice a day", icon: <Languages size={22} aria-hidden /> },
  { id: "quran", label: "Quran", blurb: "Pages or ayahs a day", icon: <BookOpen size={22} aria-hidden /> },
  { id: "water", label: "Water", blurb: "Glasses a day, tap +/−", icon: <Droplets size={22} aria-hidden /> },
  { id: "sleep", label: "Sleep", blurb: "Target hours and bedtime", icon: <BedDouble size={22} aria-hidden /> },
  { id: "coding", label: "Coding / study", blurb: "Minutes a day", icon: <Code size={22} aria-hidden /> },
];

const METHODS = [
  { value: "umm-al-qura", label: "Umm al-Qura (Makkah)" },
  { value: "mwl", label: "Muslim World League" },
  { value: "isna", label: "ISNA (North America)" },
  { value: "egypt", label: "Egyptian General Authority" },
  { value: "karachi", label: "Karachi" },
];

/**
 * Adhan tone: a generated WebAudio chime (no recorded adhan, nothing
 * copyrighted). A slow rising phrase, labelled as a tone in the UI.
 */
export function playAdhanTone() {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const notes = [392, 440, 523.25, 587.33, 523.25, 440, 392];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const t = ctx.currentTime + i * 0.55;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.18, t + 0.08);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.9);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 1);
    });
    window.setTimeout(() => void ctx.close().catch(() => undefined), notes.length * 550 + 1200);
  } catch { /* audio blocked until the user interacts; notification still shows */ }
}

/** While the app is open: at prayer time, adhan tone + browser notification. */
function usePrayerAlerts(habits: Habit[] | undefined) {
  const fired = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!habits?.some((h) => h.template === "prayer" && h.prayer && !h.prayer.needsLocation)) return;
    const check = () => {
      const now = Date.now();
      for (const h of habits) {
        if (h.template !== "prayer" || !h.prayer) continue;
        for (const t of h.prayer.times) {
          if (!t.at || !t.reminder || t.prayed) continue;
          const key = `${h.id}:${h.prayer.date}:${t.key}`;
          const diff = now - Date.parse(t.at);
          if (diff >= 0 && diff < 60_000 && !fired.current.has(key)) {
            fired.current.add(key);
            if (!t.silent && h.config?.adhanTone !== false) playAdhanTone();
            if ("Notification" in window && Notification.permission === "granted") {
              try { new Notification(`${t.label} time`, { body: `It's time for ${t.label}. Tap to mark it prayed.`, silent: t.silent, tag: key }); } catch { /* SW push covers it */ }
            }
          }
        }
      }
    };
    check();
    const timer = window.setInterval(check, 20_000);
    return () => window.clearInterval(timer);
  }, [habits]);
}

export function HabitsScreen() {
  const navigate = useNavigate();
  const to = useTo();
  useBack(() => navigate(to("/more")));
  const q = useQuery({ queryKey: ["habits"], queryFn: api.habits });
  const prefs = useQuery({ queryKey: ["prefs"], queryFn: api.prefs, staleTime: 60_000 });
  const [view, setView] = useState<WindowView>("auto");
  const [customArea, setCustomArea] = useState<ProjectArea>("personal");
  const toast = useToast();
  const [name, setName] = useState("");
  const [setup, setSetup] = useState<HabitTemplate | null>(null);
  const [adding, setAdding] = useState(false);
  usePrimary(adding ? null : { label: "Add habit", onClick: () => setAdding(true) }, [adding]);
  usePrayerAlerts(q.data?.habits);
  const run = async (fn: () => Promise<unknown>, fail: string): Promise<boolean> => {
    try { await fn(); await refreshAll(); return true; }
    catch (e) { toast.show({ text: errorText(e, fail) }); return false; }
  };
  const cities = q.data?.cities ?? [];
  const now = new Date();
  const allHabits = q.data?.habits ?? [];
  const habits = allHabits.filter((h) => visibleHabitInWindow(h, view, prefs.data, now));
  const heldHabits = allHabits.filter((h) => !visibleHabitInWindow(h, view, prefs.data, now));
  const heldOverride: Record<ProjectArea, number> = {
    work: heldHabits.filter((h) => habitArea(h) === "work").length,
    personal: heldHabits.filter((h) => habitArea(h) === "personal").length,
  };
  // Dragging the filtered list must not drop held habits from the saved order.
  const mergeHabitOrder = (visibleOrder: string[]) => {
    const visibleIds = new Set(visibleOrder);
    let i = 0;
    return allHabits.map((h) => (visibleIds.has(h.id) ? visibleOrder[i++]! : h.id));
  };

  return (
    <div className="flex flex-col gap-4 pb-10 pt-2">
      <PageTitle icon={<Flame size={24} aria-hidden style={{ color: "var(--tg-accent)" }} />} title="Habits"
        sub="Log today's amount; streaks count days you hit the target." />

      <WindowToggle view={view} setView={setView} prefs={prefs.data} cards={[]} heldOverride={heldOverride} />
      {heldHabits.length > 0 && (
        <p className="m-0 px-5 text-[13.5px]" style={{ color: "var(--tg-warn)" }}>
          {heldHabits.length} habit{heldHabits.length === 1 ? "" : "s"} held by the {view === "auto" ? `${currentArea(prefs.data, now) === "work" ? "personal" : "work"} window` : "other side"} — prayer always shows. Tap the other side or All to peek.
        </p>
      )}
      <Group title="Your habits">
        <div className="flex flex-col gap-3">
          <DraggableList listClassName="flex flex-col gap-3" items={habits} onSave={(order) => api.reorderHabits(mergeHabitOrder(order))} renderItem={(h) => (
            <Card>
              {h.template === "prayer" && h.prayer
                ? <PrayerHabit h={h} cities={cities} run={run} />
                : <ProgressHabit h={h} run={run} />}
            </Card>
          )} />
          {q.data && !q.data.habits.length && (
            <Empty title="No habits yet" text="Use Add habit below to start from a template, or make a custom one." />
          )}
          {q.data && q.data.habits.length > 0 && habits.length === 0 && (
            <Empty title="Nothing on this side" text={`${heldHabits.length} habit${heldHabits.length === 1 ? " is" : "s are"} held by the other window. Tap All above to see everything.`} />
          )}
          {!q.data && <Card><div className="px-4 py-3.5 text-[14.5px]" style={hint}>{q.isError ? "Couldn't load your habits. Pull to retry or reopen the app." : "Loading your habits…"}</div></Card>}
        </div>
      </Group>

      {adding && (
        <Sheet title="Add habit" onClose={() => { setAdding(false); setSetup(null); }}>
          <div className="grid grid-cols-2 gap-2">
            {TEMPLATES.map((t) => (
              <button key={t.id} type="button" aria-pressed={setup === t.id}
                onClick={() => setSetup(setup === t.id ? null : t.id)}
                className="flex min-h-24 flex-col items-start gap-1.5 rounded-[18px] p-3.5 text-left"
                style={setup === t.id
                  ? { background: "var(--tg-accent-soft)", boxShadow: "0 0 0 2px var(--tg-accent)" }
                  : { background: "var(--tg-secondary)", boxShadow: "var(--tg-ring)" }}>
                <span style={{ color: "var(--tg-accent)" }}>{t.icon}</span>
                <span className="text-[15px] font-semibold">{t.label}</span>
                <span className="text-[12.5px] leading-snug" style={hint}>{t.blurb}</span>
              </button>
            ))}
          </div>
          {setup && (
            <TemplateSetup key={setup} template={setup} cities={cities}
              onDone={() => setSetup(null)}
              onCreate={async (input) => { await run(() => api.createHabit(input), "Couldn't add that habit. Try again."); setSetup(null); setAdding(false); }} />
          )}
          <div className="flex flex-col gap-2">
            <span className="text-[12px] font-semibold uppercase tracking-[0.08em]" style={hint}>Custom habit</span>
            <AreaToggle label="Habit area" value={customArea} onChange={setCustomArea} />
            <span className="text-[12.5px]" style={hint}>Work habits show in the work window, personal habits outside it. Prayer always shows.</span>
            <div className="flex gap-2">
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. No sugar, Call family"
                className={field} style={fieldStyle} aria-label="Habit name" />
              <button type="button" disabled={!name.trim()}
                onClick={() => void run(async () => { await api.createHabit({ name: name.trim(), config: { area: customArea } }); setName(""); setAdding(false); }, "Couldn't add that habit. Try again.")}
                className="min-h-11 flex-none rounded-[10px] px-4 text-[14.5px] font-semibold disabled:opacity-50"
                style={{ background: "var(--tg-accent)", color: "var(--tg-accent-fg)" }}>Add</button>
            </div>
          </div>
        </Sheet>
      )}
    </div>
  );
}

type Run = (fn: () => Promise<unknown>, fail: string) => Promise<boolean>;

function TemplateSetup({ template, cities, onCreate, onDone }: {
  template: HabitTemplate;
  cities: { name: string; lat: number; lng: number }[];
  onCreate: (input: { name?: string; template: HabitTemplate; config: HabitConfig }) => Promise<void>;
  onDone: () => void;
}) {
  const [f, setF] = useState<Record<string, string>>({});
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((s) => ({ ...s, [k]: e.target.value }));
  const num = (k: string) => (f[k] ? Number(f[k]) : undefined);
  const toast = useToast();
  const gps = () => {
    if (!("geolocation" in navigator)) { toast.show({ text: "This device has no location access — pick a city or type coordinates." }); return; }
    navigator.geolocation.getCurrentPosition(
      (pos) => setF((s) => ({ ...s, lat: pos.coords.latitude.toFixed(4), lng: pos.coords.longitude.toFixed(4), locationLabel: "My location (GPS)" })),
      () => toast.show({ text: "Location was denied — pick a city or type coordinates instead." }),
      { timeout: 10_000 },
    );
  };
  const submit = () => {
    const config: HabitConfig = {};
    if (template === "reading") Object.assign(config, { bookName: f.bookName || undefined, totalPages: num("totalPages"), dailyTarget: num("dailyTarget") ?? 10 });
    if (template === "exercise") Object.assign(config, { exerciseType: f.exerciseType || undefined, unit: f.unit || "minutes", dailyTarget: num("dailyTarget") ?? 30 });
    if (template === "language") Object.assign(config, { language: f.language || undefined, dailyTarget: num("dailyTarget") ?? 15 });
    if (template === "quran") Object.assign(config, { quranUnit: (f.quranUnit as "pages" | "ayahs" | "minutes") || "pages", dailyTarget: num("dailyTarget") ?? 2 });
    if (template === "water") Object.assign(config, { dailyTarget: num("dailyTarget") ?? 8 });
    if (template === "sleep") Object.assign(config, { dailyTarget: num("dailyTarget") ?? 8, bedtime: f.bedtime || "23:00" });
    if (template === "coding") Object.assign(config, { dailyTarget: num("dailyTarget") ?? 60 });
    if (template === "prayer") Object.assign(config, {
      lat: num("lat"), lng: num("lng"), locationLabel: f.locationLabel || undefined,
      method: f.method || "umm-al-qura", asrSchool: (f.asrSchool as "shafii" | "hanafi") || "shafii",
    });
    void onCreate({ name: f.name || undefined, template, config });
  };
  const targetField = (label: string, placeholder: string) => (
    <label className="flex flex-1 flex-col gap-1 text-[13px] font-medium">{label}
      <input inputMode="decimal" value={f.dailyTarget ?? ""} onChange={set("dailyTarget")} placeholder={placeholder} className={field} style={fieldStyle} /></label>
  );
  return (
    <div className="flex flex-col gap-3 px-4 py-3.5">
      <span className="text-[15.5px] font-semibold">New {TEMPLATES.find((t) => t.id === template)?.label} habit</span>
      <label className="flex flex-col gap-1 text-[13px] font-medium">Name (optional)
        <input value={f.name ?? ""} onChange={set("name")} placeholder={TEMPLATES.find((t) => t.id === template)?.label} className={field} style={fieldStyle} /></label>
      {template === "reading" && (<>
        <label className="flex flex-col gap-1 text-[13px] font-medium">Book name
          <input value={f.bookName ?? ""} onChange={set("bookName")} placeholder="e.g. Atomic Habits" className={field} style={fieldStyle} /></label>
        <div className="flex gap-2">
          <label className="flex flex-1 flex-col gap-1 text-[13px] font-medium">Total pages
            <input inputMode="numeric" value={f.totalPages ?? ""} onChange={set("totalPages")} placeholder="320" className={field} style={fieldStyle} /></label>
          {targetField("Pages a day", "10")}
        </div>
      </>)}
      {template === "exercise" && (<>
        <label className="flex flex-col gap-1 text-[13px] font-medium">Type
          <input value={f.exerciseType ?? ""} onChange={set("exerciseType")} placeholder="e.g. Gym, Running, Push-ups" className={field} style={fieldStyle} /></label>
        <div className="flex gap-2">
          <label className="flex flex-1 flex-col gap-1 text-[13px] font-medium">Count in
            <Select ariaLabel="Exercise unit" value={f.unit || "minutes"} onChange={(v) => setF((s) => ({ ...s, unit: v }))}
              options={[{ value: "minutes", label: "Minutes" }, { value: "sets", label: "Sets" }, { value: "reps", label: "Reps" }, { value: "km", label: "Kilometres" }]} /></label>
          {targetField("Daily target", "30")}
        </div>
      </>)}
      {template === "language" && (<div className="flex gap-2">
        <label className="flex flex-1 flex-col gap-1 text-[13px] font-medium">Language
          <input value={f.language ?? ""} onChange={set("language")} placeholder="e.g. Arabic" className={field} style={fieldStyle} /></label>
        {targetField("Minutes a day", "15")}
      </div>)}
      {template === "quran" && (<div className="flex gap-2">
        <label className="flex flex-1 flex-col gap-1 text-[13px] font-medium">Count in
          <Select ariaLabel="Quran unit" value={f.quranUnit || "pages"} onChange={(v) => setF((s) => ({ ...s, quranUnit: v }))}
            options={[{ value: "pages", label: "Pages" }, { value: "ayahs", label: "Ayahs" }, { value: "minutes", label: "Minutes" }]} /></label>
        {targetField("Daily target", "2")}
      </div>)}
      {template === "water" && targetField("Glasses a day", "8")}
      {template === "sleep" && (<div className="flex gap-2">
        {targetField("Target hours", "8")}
        <label className="flex flex-1 flex-col gap-1 text-[13px] font-medium">Bedtime
          <TimeField value={f.bedtime || "23:00"} onChange={(v) => setF((s) => ({ ...s, bedtime: v }))} ariaLabel="Bedtime" clearable={false} /></label>
      </div>)}
      {template === "coding" && targetField("Minutes a day", "60")}
      {template === "prayer" && (<>
        <span className="text-[13.5px] leading-snug" style={hint}>
          Prayer times are calculated on your server from the location — no external service.
          Jumuah replaces Dhuhr on Fridays.
        </span>
        <div className="flex flex-wrap gap-2">
          <Button onClick={gps}><MapPin size={15} aria-hidden /> Use my location (GPS)</Button>
          <Select ariaLabel="Preset city" value="" searchable
            onChange={(v) => { const c = cities.find((x) => x.name === v); if (c) setF((s) => ({ ...s, lat: String(c.lat), lng: String(c.lng), locationLabel: c.name })); }}
            options={[{ value: "", label: "Pick a city…" }, ...cities.map((c) => ({ value: c.name, label: c.name }))]} />
        </div>
        <div className="flex gap-2">
          <label className="flex flex-1 flex-col gap-1 text-[13px] font-medium">Latitude
            <input inputMode="decimal" value={f.lat ?? ""} onChange={set("lat")} placeholder="21.4225" className={field} style={fieldStyle} /></label>
          <label className="flex flex-1 flex-col gap-1 text-[13px] font-medium">Longitude
            <input inputMode="decimal" value={f.lng ?? ""} onChange={set("lng")} placeholder="39.8262" className={field} style={fieldStyle} /></label>
        </div>
        {f.locationLabel && <span className="text-[13px]" style={hint}>Location: {f.locationLabel} ({f.lat}, {f.lng})</span>}
        <div className="flex gap-2">
          <label className="flex flex-1 flex-col gap-1 text-[13px] font-medium">Calculation method
            <Select ariaLabel="Calculation method" value={f.method || "umm-al-qura"} onChange={(v) => setF((s) => ({ ...s, method: v }))} options={METHODS} /></label>
          <label className="flex flex-1 flex-col gap-1 text-[13px] font-medium">Asr
            <Select ariaLabel="Asr school" value={f.asrSchool || "shafii"} onChange={(v) => setF((s) => ({ ...s, asrSchool: v }))}
              options={[{ value: "shafii", label: "Shafi'i" }, { value: "hanafi", label: "Hanafi" }]} /></label>
        </div>
      </>)}
      <div className="flex gap-2">
        <Button tone="accent" onClick={submit}>Create habit</Button>
        <Button onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}

function HabitHeader({ h, run, sub }: { h: Habit; run: Run; sub?: string }) {
  const toast = useToast();
  return (
    <div className="flex items-start gap-3">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[16px] font-semibold">{h.name}</span>
        <span className="flex flex-wrap items-center gap-1 text-[13px]" style={hint}>
          <Flame size={13} aria-hidden />{h.streak} day streak · {h.totalDays} days done{sub ? ` · ${sub}` : ""}
        </span>
        <span className="mt-1.5 flex gap-1" aria-hidden>
          {h.last7.map((d) => <span key={d.date} className="h-2 w-2 rounded-full" style={{ background: d.done ? "var(--tg-accent)" : "var(--tg-chip)" }} />)}
        </span>
      </div>
      <span className="flex flex-none flex-col items-end gap-1">
        {h.template !== "prayer" && (
          <button type="button" aria-label={`${h.name} is a ${habitArea(h)} habit — tap to move to ${habitArea(h) === "work" ? "personal" : "work"}`}
            className="rounded-full px-2.5 py-1 text-[12px] font-semibold"
            style={{ background: "var(--tg-chip)", color: "var(--tg-fg)" }}
            onClick={() => void run(() => api.updateHabit(h.id, { config: { area: habitArea(h) === "work" ? "personal" : "work" } }),
              "Couldn't move that habit. Try again.")}>
            {habitArea(h) === "work" ? "Work ⇄" : "Personal ⇄"}
          </button>
        )}
        <button type="button" className="text-[13px] font-medium" style={hint}
          onClick={() => void run(async () => { await api.deleteHabit(h.id); toast.show({ text: `Removed ${h.name}` }); }, "Couldn't remove that habit. Try again.")}>
          Remove
        </button>
      </span>
    </div>
  );
}

function ProgressBar({ value, target }: { value: number; target: number }) {
  const pct = Math.min(100, target > 0 ? (value / target) * 100 : 0);
  return (
    <div className="h-2.5 w-full overflow-hidden rounded-full" style={{ background: "var(--tg-chip)" }} role="progressbar"
      aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full rounded-full" style={{ width: `${pct}%`, background: "var(--tg-accent)" }} />
    </div>
  );
}

/** Generic amount logging for templated (and tick) habits. */
function ProgressHabit({ h, run }: { h: Habit; run: Run }) {
  const [amount, setAmount] = useState("");
  const target = h.dailyTarget ?? 1;
  const today = h.todayValue ?? (h.doneToday ? 1 : 0);
  const unit = h.unit ?? "";
  const sub = h.template === "reading" && h.config?.bookName ? h.config.bookName
    : h.template === "exercise" && h.config?.exerciseType ? h.config.exerciseType
    : h.template === "language" && h.config?.language ? h.config.language
    : h.template === "sleep" && h.config?.bedtime ? `bedtime ${h.config.bedtime}` : undefined;
  if (!h.template) {
    return (
      <div className="flex items-center gap-3 px-4 py-3.5">
        <button type="button" aria-pressed={h.doneToday} aria-label={`${h.name} today`}
          onClick={() => void run(() => api.tickHabit(h.id), "Couldn't update that habit. Try again.")}
          className="flex h-9 w-9 flex-none items-center justify-center rounded-full"
          style={h.doneToday ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : { border: "2px solid var(--tg-check)", color: "transparent" }}>
          <Check size={17} aria-hidden />
        </button>
        <div className="min-w-0 flex-1"><HabitHeader h={h} run={run} /></div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2.5 px-4 py-3.5">
      <HabitHeader h={h} run={run} sub={sub} />
      <div className="flex items-baseline gap-2">
        <span className="text-[20px] font-bold tabular-nums">{today}</span>
        <span className="text-[13.5px]" style={hint}>/ {target} {unit} today{h.doneToday ? " — done" : ""}</span>
      </div>
      <ProgressBar value={today} target={target} />
      {h.config?.totalPages ? (
        <div className="flex flex-col gap-1">
          <span className="text-[13px]" style={hint}>
            Book progress: {h.totalValue ?? 0} / {h.config.totalPages} pages · {h.progressPct ?? 0}%
          </span>
          <ProgressBar value={h.totalValue ?? 0} target={h.config.totalPages} />
        </div>
      ) : null}
      <div className="flex items-center gap-2">
        <button type="button" aria-label={`Log one less ${unit}`} disabled={today <= 0}
          onClick={() => void run(() => api.logHabit(h.id, -1), "Couldn't update that habit. Try again.")}
          className="flex h-11 w-11 flex-none items-center justify-center rounded-[10px] disabled:opacity-40" style={chip}><Minus size={17} aria-hidden /></button>
        <button type="button" aria-label={`Log one more ${unit}`}
          onClick={() => void run(() => api.logHabit(h.id, 1), "Couldn't update that habit. Try again.")}
          className="flex h-11 flex-1 items-center justify-center gap-1 rounded-[10px] text-[14.5px] font-semibold"
          style={{ background: "var(--tg-accent)", color: "var(--tg-accent-fg)" }}><Plus size={16} aria-hidden />1 {unit.replace(/s$/, "")}</button>
        <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)}
          placeholder="Amount" aria-label={`Amount of ${unit} to log`} className="w-24 rounded-[10px] px-3 py-2.5 text-[15px]" style={fieldStyle} />
        <button type="button" disabled={!amount || Number.isNaN(Number(amount))}
          onClick={() => void run(async () => { await api.logHabit(h.id, Number(amount)); setAmount(""); }, "Couldn't log that amount. Try again.")}
          className="h-11 flex-none rounded-[10px] px-3.5 text-[14.5px] font-semibold disabled:opacity-40" style={chip}>Log</button>
      </div>
    </div>
  );
}

function PrayerHabit({ h, cities, run }: {
  h: Habit;
  cities: { name: string; lat: number; lng: number }[];
  run: Run;
}) {
  const p = h.prayer!;
  // Optimistic taps: circle fills instantly, reverts if the save fails.
  const [pendingPrayed, setPendingPrayed] = useState<Record<string, boolean>>({});
  const [pendingQada, setPendingQada] = useState<Record<string, number>>({});
  useEffect(() => {
    setPendingPrayed((s) => Object.fromEntries(Object.entries(s).filter(([k, v]) => p.times.find((t) => t.key === k)?.prayed !== v)));
  }, [p.times]);
  const prayedOf = (t: (typeof p.times)[number]) => pendingPrayed[t.key] ?? t.prayed;
  const togglePrayer = async (t: (typeof p.times)[number]) => {
    const next = !prayedOf(t);
    setPendingPrayed((s) => ({ ...s, [t.key]: next }));
    if (!await run(() => api.markPrayer(h.id, t.key, next), "Couldn't update that prayer. Try again."))
      setPendingPrayed((s) => { const { [t.key]: _drop, ...rest } = s; return rest; });
  };
  const [showSettings, setShowSettings] = useState(p.needsLocation);
  const [lat, setLat] = useState(h.config?.lat !== undefined ? String(h.config.lat) : "");
  const [lng, setLng] = useState(h.config?.lng !== undefined ? String(h.config.lng) : "");
  const toast = useToast();
  const patch = (config: HabitConfig) => run(() => api.updateHabit(h.id, { config }), "Couldn't save prayer settings. Try again.");
  const gps = () => {
    if (!("geolocation" in navigator)) { toast.show({ text: "This device has no location access — pick a city or type coordinates." }); return; }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const la = Number(pos.coords.latitude.toFixed(4));
        const ln = Number(pos.coords.longitude.toFixed(4));
        setLat(String(la)); setLng(String(ln));
        void patch({ lat: la, lng: ln, locationLabel: "My location (GPS)" });
      },
      () => toast.show({ text: "Location was denied — pick a city or type coordinates instead." }),
      { timeout: 10_000 },
    );
  };
  return (
    <div className="flex flex-col gap-3 px-4 py-3.5">
      <HabitHeader h={h} run={run} sub={p.locationLabel ?? undefined} />
      {p.unmarkedAfterIsha && (
        <div role="alert" className="rounded-[16px] px-3.5 py-3 text-[14px] font-medium"
          style={{ background: "var(--tg-note-bg)", color: "var(--tg-note-fg)", boxShadow: "0 0 0 1px var(--tg-note-line)" }}>
          It's past Isha and {p.unmarked.length} prayer{p.unmarked.length === 1 ? " is" : "s are"} still unmarked
          ({p.times.filter((t) => !t.prayed).map((t) => t.label).join(", ")}). Mark them below — anything left becomes qada tomorrow.
        </div>
      )}
      {p.needsLocation ? (
        <span className="text-[14px] leading-snug" style={hint}>
          Set a location below and prayer times appear here, calculated on your server. You can still mark prayers.
        </span>
      ) : (
        <span className="text-[13.5px]" style={hint}>
          {p.isFriday ? "Friday — Jumuah replaces Dhuhr. " : ""}
          {p.nextPrayer ? `Next: ${p.nextPrayer.label} at ${p.nextPrayer.time}. ` : "All of today's prayer times have passed. "}
          {p.sunrise ? `Sunrise ${p.sunrise}.` : ""}
        </span>
      )}
      <div className="flex flex-col">
        {p.times.map((t) => { const prayed = prayedOf(t); return (
          <button key={t.key} type="button" aria-pressed={prayed} aria-label={`Mark ${t.label} ${prayed ? "not prayed" : "prayed"}`}
            onClick={() => void togglePrayer(t)}
            className="flex min-h-12 w-full items-center gap-3 py-1.5 text-left">
            <span className="flex h-10 w-10 flex-none items-center justify-center rounded-full"
              style={prayed ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : { border: "2px solid var(--tg-check)", color: "transparent" }}>
              <Check size={17} aria-hidden />
            </span>
            <span className="flex-1 text-[15.5px] font-medium">{t.label}</span>
            <span className="text-[15px] tabular-nums" style={hint}>{t.time ?? "—"}</span>
          </button>
        ); })}
      </div>
      <ProgressBar value={p.times.filter((t) => prayedOf(t)).length} target={5} />
      {p.qadaTotal > 0 && (
        <div className="flex flex-col gap-1.5 rounded-[16px] px-3.5 py-3" style={{ background: "var(--tg-secondary)" }}>
          <span className="text-[14.5px] font-semibold">Qada owed: {Math.max(0, p.qadaTotal - Object.values(pendingQada).reduce((a, b) => a + b, 0))}</span>
          <span className="text-[12.5px]" style={hint}>Missed prayers stay here until you make them up. Tap “Made up” after praying one.</span>
          {p.qada.filter((q) => q.count - (pendingQada[q.key] ?? 0) > 0).map((q) => (
            <div key={q.key} className="flex items-center gap-2 py-0.5">
              <span className="flex-1 text-[14.5px]">{q.label}</span>
              <span className="text-[14.5px] font-bold tabular-nums" style={{ color: "var(--tg-danger)" }}>{q.count - (pendingQada[q.key] ?? 0)}</span>
              <button type="button" onClick={() => void (async () => {
                setPendingQada((s) => ({ ...s, [q.key]: (s[q.key] ?? 0) + 1 }));
                if (!await run(() => api.clearQada(h.id, q.key as PrayerKey), "Couldn't clear that qada. Try again."))
                  setPendingQada((s) => ({ ...s, [q.key]: Math.max(0, (s[q.key] ?? 1) - 1) }));
                else setPendingQada((s) => ({ ...s, [q.key]: Math.max(0, (s[q.key] ?? 1) - 1) }));
              })()}
                className="min-h-11 rounded-[8px] px-3 py-1.5 text-[13px] font-semibold" style={chip}>Made up</button>
            </div>
          ))}
        </div>
      )}
      <button type="button" aria-expanded={showSettings} onClick={() => setShowSettings(!showSettings)}
        className="self-start text-[13.5px] font-semibold" style={{ color: "var(--tg-link)" }}>
        {showSettings ? "Hide prayer settings" : "Prayer settings (location, method, reminders)"}
      </button>
      {showSettings && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            <Button onClick={gps}><MapPin size={15} aria-hidden /> Use my location (GPS)</Button>
            <Select ariaLabel="Preset city" value="" searchable
              onChange={(v) => { const c = cities.find((x) => x.name === v); if (c) { setLat(String(c.lat)); setLng(String(c.lng)); void patch({ lat: c.lat, lng: c.lng, locationLabel: c.name }); } }}
              options={[{ value: "", label: "Pick a city…" }, ...cities.map((c) => ({ value: c.name, label: c.name }))]} />
          </div>
          <div className="flex gap-2">
            <label className="flex flex-1 flex-col gap-1 text-[13px] font-medium">Latitude
              <input inputMode="decimal" value={lat} onChange={(e) => setLat(e.target.value)} className={field} style={fieldStyle} /></label>
            <label className="flex flex-1 flex-col gap-1 text-[13px] font-medium">Longitude
              <input inputMode="decimal" value={lng} onChange={(e) => setLng(e.target.value)} className={field} style={fieldStyle} /></label>
            <button type="button" disabled={!lat || !lng || Number.isNaN(Number(lat)) || Number.isNaN(Number(lng))}
              onClick={() => void patch({ lat: Number(lat), lng: Number(lng), locationLabel: "Manual coordinates" })}
              className="self-end rounded-[10px] px-3.5 py-2.5 text-[14px] font-semibold disabled:opacity-40" style={chip}>Save</button>
          </div>
          <div className="flex gap-2">
            <label className="flex flex-1 flex-col gap-1 text-[13px] font-medium">Calculation method
              <Select ariaLabel="Calculation method" value={p.method} onChange={(v) => void patch({ method: v })} options={METHODS} /></label>
            <label className="flex flex-1 flex-col gap-1 text-[13px] font-medium">Asr
              <Select ariaLabel="Asr school" value={p.asrSchool} onChange={(v) => void patch({ asrSchool: v as "shafii" | "hanafi" })}
                options={[{ value: "shafii", label: "Shafi'i" }, { value: "hanafi", label: "Hanafi" }]} /></label>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[13px] font-medium">Reminders</span>
            {p.times.map((t) => (
              <div key={t.key} className="flex items-center gap-2 py-0.5">
                <span className="flex-1 text-[14.5px]">{t.label}</span>
                <button type="button" aria-pressed={t.reminder} aria-label={`${t.label} reminder ${t.reminder ? "on" : "off"}`}
                  onClick={() => void patch({ reminders: { ...h.config?.reminders, [t.key]: !t.reminder } })}
                  className="flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[12.5px] font-semibold"
                  style={t.reminder ? { background: "var(--tg-accent-soft)", color: "var(--tg-link)" } : chip}>
                  {t.reminder ? <Bell size={13} aria-hidden /> : <BellOff size={13} aria-hidden />}{t.reminder ? "Remind" : "Off"}
                </button>
                <button type="button" aria-pressed={t.silent} aria-label={`${t.label} silent ${t.silent ? "on" : "off"}`}
                  onClick={() => void patch({ silent: { ...h.config?.silent, [t.key]: !t.silent } })}
                  className="flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[12.5px] font-semibold"
                  style={t.silent ? { background: "var(--tg-accent-soft)", color: "var(--tg-link)" } : chip}>
                  {t.silent ? <VolumeX size={13} aria-hidden /> : <Volume2 size={13} aria-hidden />}{t.silent ? "Silent" : "Sound"}
                </button>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" aria-pressed={h.config?.adhanTone !== false}
              onClick={() => void patch({ adhanTone: h.config?.adhanTone === false })}
              className="rounded-full px-3 py-1.5 text-[13px] font-semibold"
              style={h.config?.adhanTone !== false ? { background: "var(--tg-accent-soft)", color: "var(--tg-link)" } : chip}>
              Adhan tone {h.config?.adhanTone !== false ? "on" : "off"}
            </button>
            <button type="button" onClick={playAdhanTone} className="rounded-full px-3 py-1.5 text-[13px] font-semibold" style={chip}>
              Play adhan tone
            </button>
            <span className="text-[12.5px] leading-snug" style={hint}>
              A generated chime, not a recorded adhan. It plays in the open app; the server also sends a
              browser/phone notification at prayer time.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
