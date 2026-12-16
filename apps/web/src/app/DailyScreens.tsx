import { useQuery } from "@tanstack/react-query";
import { Bell, CalendarDays, Check, Flame, ListChecks, MoonStar, Play, Square, Target } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, errorText, refreshAll } from "../lib/api";
import type { MiniTask } from "../lib/types";
import { disableWebPush, enableWebPush, isNative, syncNativeNotifications, syncWebPushSubscription, type WebPushState } from "./native";
import { useBack, usePrimary, useTo } from "./platform";
import { Card, Group, hint, PageTitle, useToast } from "./ui";
import { ShieldCard } from "./AntiPro";
import { startShieldSession, stopShieldSession } from "./shieldNative";

function useScreenBack() {
  const navigate = useNavigate();
  const to = useTo();
  useBack(() => navigate(to("/more")));
  usePrimary(null, []);
  return { navigate, to };
}

function TaskLine({ t, sub, rank }: { t: MiniTask; sub?: string; rank?: number }) {
  const { navigate, to } = useScreenBack();
  const toast = useToast();
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      {rank !== undefined ? (
        // Focus list: the circle is a rank number, not a done checkbox.
        // Tapping it used to complete the task and make it vanish from Top 3.
        <span aria-hidden className="flex h-7 w-7 flex-none items-center justify-center rounded-full text-[13px] font-bold"
          style={{ background: "var(--tg-chip)", color: "var(--tg-fg-2)" }}>{rank}</span>
      ) : (
        <button type="button" aria-label={`Mark done: ${t.title}`}
          onClick={async () => {
            try {
              await api.action(t.id, "done"); await refreshAll();
              toast.show({ text: `Done: ${t.title}`, undo: () => api.action(t.id, "reopen") });
            } catch (e) { toast.show({ text: errorText(e, "Couldn't mark that done. Try again.") }); }
          }}
          className="flex h-11 w-11 flex-none items-center justify-center rounded-full" style={{ color: "transparent" }}>
          <span className="flex h-6 w-6 items-center justify-center rounded-full" style={{ border: "2px solid var(--tg-check)" }}>
            <Check size={14} aria-hidden />
          </span>
        </button>
      )}
      <button type="button" onClick={() => navigate(to(`/task/${t.id}`))} className="flex min-w-0 flex-1 flex-col text-left">
        <span className="truncate text-[15.5px] font-medium">{t.title}</span>
        <span className="text-[13px]" style={hint}>{sub ?? [t.dueDate, t.dueTime].filter(Boolean).join(" ")}</span>
      </button>
      {t.priority === 1 && <span className="text-[12.5px] font-bold" style={{ color: "var(--tg-danger)" }}>URGENT</span>}
    </div>
  );
}

const Empty = ({ text }: { text: string }) => <div className="px-4 py-3.5 text-[14.5px]" style={hint}>{text}</div>;

// ---------------------------------------------------------------- agenda
export function AgendaScreen() {
  useScreenBack();
  const q = useQuery({ queryKey: ["agenda"], queryFn: () => api.agenda(7) });
  const fmt = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short" });
  return (
    <div className="flex flex-col gap-4 pb-10 pt-2">
      <PageTitle icon={<CalendarDays size={24} aria-hidden style={{ color: "var(--tg-accent)" }} />} title="Agenda" sub="Your week at a glance. Export it any time from Settings → calendar (.ics)." />
      {q.data && q.data.overdue.length > 0 && (
        <Group title={`Overdue (${q.data.overdue.length})`} warn><Card>{q.data.overdue.map((t) => <TaskLine key={t.id} t={t} />)}</Card></Group>
      )}
      {q.data?.days.map((d) => (
        <Group key={d.date} title={d.date === q.data!.today ? `Today · ${fmt(d.date)}` : fmt(d.date)}>
          <Card>
            {d.timed.map((t) => <TaskLine key={t.id} t={t} sub={t.dueTime ?? undefined} />)}
            {d.untimed.map((t) => <TaskLine key={t.id} t={t} sub="Any time" />)}
            {!d.timed.length && !d.untimed.length && <Empty text="Nothing scheduled." />}
          </Card>
        </Group>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- focus
export function FocusScreen() {
  useScreenBack();
  const toast = useToast();
  const q = useQuery({ queryKey: ["focus"], queryFn: api.focus });
  const [minutes, setMinutes] = useState(25);
  const [left, setLeft] = useState<number | null>(null);
  const [current, setCurrent] = useState<{ id?: string; title: string } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const currentRef = useRef(current);
  currentRef.current = current;
  const minutesRef = useRef(minutes);
  minutesRef.current = minutes;

  useEffect(() => () => window.clearInterval(timer.current), []);
  function start(title: string, id?: string) {
    setCurrent({ id, title });
    // Arm the phone shield for this session too (no-op on web).
    void api.shieldStatus().then((bank) =>
      startShieldSession({ taskTitle: title, minutes, hardMode: bank.hardMode, earnedMinutes: bank.scrollBalance }),
    ).catch(() => undefined);
    setLeft(minutes * 60);
    window.clearInterval(timer.current);
    timer.current = window.setInterval(() => setLeft((s) => {
      if (s === null) return null;
      if (s <= 1) { window.clearInterval(timer.current); void finish(true); return 0; }
      return s - 1;
    }), 1000);
  }
  async function finish(completed: boolean) {
    window.clearInterval(timer.current);
    const cur = currentRef.current; // interval closure would see the pre-start render
    void stopShieldSession(); // ending the session must free the phone guard
    if (cur) {
      try {
        await api.focusSession(cur.title, minutesRef.current, completed, cur.id);
        await refreshAll();
        toast.show({ text: completed ? `Focus done: ${cur.title}` : "Focus session stopped — logged anyway." });
      } catch (e) {
        toast.show({ text: errorText(e, "Focus session ended, but it couldn't be logged.") });
      }
    }
    setCurrent(null);
    setLeft(null);
  }
  const mmss = left === null ? "" : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;

  return (
    <div className="flex flex-col gap-4 pb-10 pt-2">
      <PageTitle icon={<Target size={24} aria-hidden style={{ color: "var(--tg-accent)" }} />} title="Focus" sub={`Today's plan, in order. ${q.data ? `${q.data.focusMinutesToday} focused minutes so far today.` : ""}`} />
      <Group title="Session length">
        <Card><div className="flex gap-2 px-4 py-3.5">
          {[15, 25, 45, 60].map((m) => (
            <button key={m} type="button" onClick={() => setMinutes(m)} aria-pressed={minutes === m}
              className="flex-1 rounded-[10px] py-2 text-[14.5px] font-semibold"
              style={minutes === m ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : { background: "var(--tg-chip)", color: "var(--tg-fg)" }}>
              {m} min
            </button>
          ))}
        </div></Card>
      </Group>
      {current && (
        <Group title="Focusing now">
          <Card><div className="flex flex-col items-center gap-2 px-4 py-5">
            <span className="font-display text-[44px] font-extrabold tabular-nums">{mmss}</span>
            <span className="text-[15px] font-medium">{current.title}</span>
            <button type="button" onClick={() => void finish(false)} className="mt-1 flex items-center gap-2 rounded-[10px] px-4 py-2 text-[14.5px] font-semibold" style={{ background: "var(--tg-chip)" }}>
              <Square size={14} aria-hidden />Stop
            </button>
          </div></Card>
        </Group>
      )}
      <Group title="Top 3 — start here">
        <Card>
          {q.data?.top.map((t, i) => {
            const active = current?.id === t.id;
            return (
            <div key={t.id} className="flex items-center gap-2 pr-3" style={active ? { background: "var(--tg-accent-soft)" } : undefined}>
              <div className="min-w-0 flex-1"><TaskLine t={t} sub={active ? "Focusing now" : t.why} rank={i + 1} /></div>
              <button type="button" aria-label={active ? `Focusing on ${t.title}` : `Start focusing on ${t.title}`}
                aria-pressed={active} disabled={active} onClick={() => start(t.title, t.id)}
                className="flex min-h-11 flex-none items-center gap-1.5 rounded-full px-3.5 text-[13.5px] font-semibold disabled:opacity-70"
                style={active
                  ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" }
                  : { background: "var(--tg-accent-soft)", color: "var(--tg-link)" }}>
                <Play size={15} aria-hidden />{active ? "Focusing" : `Start ${minutes}m`}
              </button>
            </div>
            );
          })}
          {q.data && !q.data.top.length && <Empty text="Nothing open. Enjoy it — or capture something by voice." />}
        </Card>
      </Group>
      {q.data && q.data.next.length > 0 && (
        <Group title="Then"><Card>{q.data.next.map((t, i) => <TaskLine key={t.id} t={t} rank={i + 4} />)}</Card></Group>
      )}
      <div className="px-4"><ShieldCard /></div>
    </div>
  );
}

// ---------------------------------------------------------------- triage + review
export function TriageScreen() {
  useScreenBack();
  const toast = useToast();
  const q = useQuery({ queryKey: ["triage"], queryFn: api.triage });
  const act = async (t: MiniTask, action: "tomorrow" | "done") => {
    try {
      await api.action(t.id, action);
      await refreshAll();
      toast.show({ text: action === "done" ? `Done: ${t.title}` : `Moved to tomorrow: ${t.title}` });
    } catch (e) { toast.show({ text: errorText(e, "Couldn't update that task. Try again.") }); }
  };
  const section = (title: string, rows: (MiniTask & { ageDays: number })[] | undefined) => rows && rows.length > 0 && (
    <Group title={`${title} (${rows.length})`}>
      <Card>{rows.map((t) => (
        <div key={t.id} className="flex items-center gap-2 pr-3">
          <div className="min-w-0 flex-1"><TaskLine t={t} sub={`${t.ageDays} day${t.ageDays === 1 ? "" : "s"} overdue`} /></div>
          <button type="button" onClick={() => void act(t, "tomorrow")} className="flex-none rounded-[8px] px-2.5 py-1.5 text-[13px] font-semibold" style={{ background: "var(--tg-chip)" }}>Tomorrow</button>
          <button type="button" onClick={() => void act(t, "done")} className="flex-none rounded-[8px] px-2.5 py-1.5 text-[13px] font-semibold" style={{ background: "var(--tg-accent-soft)", color: "var(--tg-link)" }}>Done</button>
        </div>
      ))}</Card>
    </Group>
  );
  return (
    <div className="flex flex-col gap-4 pb-10 pt-2">
      <PageTitle icon={<ListChecks size={24} aria-hidden style={{ color: "var(--tg-accent)" }} />} title="Overdue triage" sub="Clear the backlog in a few taps: do it, move it to a real day, or let it go." />
      {q.data && q.data.total === 0 && <Group title="All clear"><Card><Empty text="Nothing overdue. Clean slate." /></Card></Group>}
      {section("Stale — 2+ weeks", q.data?.stale)}
      {section("Older — 1–2 weeks", q.data?.older)}
      {section("This week", q.data?.thisWeek)}
      {q.data?.suggestions.map((s) => <p key={s} className="m-0 px-6 text-[13.5px]" style={hint}>{s}</p>)}
    </div>
  );
}

export function ReviewScreen() {
  const { navigate, to } = useScreenBack();
  const q = useQuery({ queryKey: ["review"], queryFn: api.review });
  const tm = useQuery({ queryKey: ["tomorrow"], queryFn: api.tomorrow });
  const [log, setLog] = useState("");
  const toast = useToast();
  return (
    <div className="flex flex-col gap-4 pb-10 pt-2">
      <PageTitle icon={<MoonStar size={24} aria-hidden style={{ color: "var(--tg-accent)" }} />} title="Daily review" sub={q.data?.prompt} />
      <Group title={`Done today (${q.data?.doneToday.length ?? 0})`}>
        <Card>{q.data?.doneToday.map((t) => <div key={t.id} className="px-4 py-3 text-[15px]"><Check size={15} className="mr-2 inline" aria-hidden style={{ color: "var(--tg-ok)" }} />{t.title}</div>)}
          {q.data && !q.data.doneToday.length && <Empty text="Nothing marked done yet." />}</Card>
      </Group>
      <Group title="Still open"><Card>{q.data?.stillOpen.map((t) => <TaskLine key={t.id} t={t} />)}
        {q.data && !q.data.stillOpen.length && <Empty text="All clear for today." />}</Card></Group>
      <Group title="Tomorrow, first things"><Card>{q.data?.tomorrow.map((t) => <TaskLine key={t.id} t={t} />)}
        {q.data && !q.data.tomorrow.length && <Empty text="Nothing scheduled tomorrow yet." />}</Card></Group>
      <Group title="What tomorrow inherits">
        <Card>
          {tm.data?.bookedStarts.map((b) => (
            <button key={b.taskId} type="button" onClick={() => navigate(to(`/task/${b.taskId}`))} className="flex w-full flex-col px-4 py-3 text-left">
              <span className="text-[15.5px] font-medium">▶️ {b.title}</span>
              <span className="text-[13px]" style={hint}>Booked start {new Date(b.startAt).toLocaleString()} · {b.sessionMinutes} min{b.triggerText ? ` · ${b.triggerText}` : ""}</span>
            </button>
          ))}
          {tm.data?.snoozeDebt.map((d) => (
            <button key={d.taskId} type="button" onClick={() => navigate(to(`/task/${d.taskId}`))} className="flex w-full flex-col px-4 py-3 text-left">
              <span className="text-[15.5px] font-medium">{d.decisionDue ? "⚠️" : "🕐"} {d.title}</span>
              <span className="text-[13px]" style={hint}>Deferred {d.snoozeCount}×{d.decisionDue ? " — decision due: split, book, park, or drop" : ""}</span>
            </button>
          ))}
          {tm.data?.parkedDue.map((d) => (
            <button key={d.taskId} type="button" onClick={() => navigate(to(`/task/${d.taskId}`))} className="flex w-full flex-col px-4 py-3 text-left">
              <span className="text-[15.5px] font-medium">📦 {d.title}</span>
              <span className="text-[13px]" style={hint}>Parked — review due {d.parkedUntil}</span>
            </button>
          ))}
          {tm.data && !tm.data.bookedStarts.length && !tm.data.snoozeDebt.length && !tm.data.parkedDue.length &&
            <Empty text="No booked starts, no deferral debt. Tomorrow starts clean." />}
          {tm.data && <div className="px-4 py-3 text-[13.5px]" style={hint}>🎁 Scroll bank: {tm.data.scrollBalance} min · shield attempts today: {tm.data.shield.attemptsToday}</div>}
        </Card>
      </Group>
      <Group title="Log one line about today">
        <Card><div className="flex flex-col gap-2 px-4 py-3.5">
          <input value={log} onChange={(e) => setLog(e.target.value)} placeholder="e.g. Fixed the rack, called ISP, gym done"
            className="w-full rounded-[10px] px-3 py-2.5 text-[15px]" style={{ background: "var(--tg-secondary)", color: "var(--tg-fg)" }} aria-label="Log entry" />
          <button type="button" disabled={!log.trim()} onClick={async () => { try { await api.log(log.trim()); setLog(""); toast.show({ text: "Logged in today's note." }); } catch (e) { toast.show({ text: errorText(e, "Couldn't add that log entry. Your text is still here.") }); } }}
            className="h-10 rounded-[10px] text-[14.5px] font-semibold disabled:opacity-50" style={{ background: "var(--tg-chip)" }}>Add to today's log</button>
          <span className="text-[13px]" style={hint}>{q.data ? `${q.data.focusMinutesToday} focused minutes today.` : ""}</span>
        </div></Card>
      </Group>
    </div>
  );
}

// ---------------------------------------------------------------- habits
export function HabitsScreen() {
  useScreenBack();
  const q = useQuery({ queryKey: ["habits"], queryFn: api.habits });
  const [name, setName] = useState("");
  const toast = useToast();
  return (
    <div className="flex flex-col gap-4 pb-10 pt-2">
      <PageTitle icon={<Flame size={24} aria-hidden style={{ color: "var(--tg-accent)" }} />} title="Habits" sub="Tap today when it's done. Streaks count consecutive days." />
      <Group title="Your habits">
        <Card>
          {q.data?.habits.map((h) => (
            <div key={h.id} className="flex items-center gap-3 px-4 py-3.5">
              <button type="button" aria-pressed={h.doneToday} aria-label={`${h.name} today`}
                onClick={async () => { try { await api.tickHabit(h.id); await refreshAll(); } catch (e) { toast.show({ text: errorText(e, "Couldn't update that habit. Try again.") }); } }}
                className="flex h-9 w-9 flex-none items-center justify-center rounded-full"
                style={h.doneToday ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : { border: "2px solid var(--tg-check)", color: "transparent" }}>
                <Check size={17} aria-hidden />
              </button>
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[15.5px] font-semibold">{h.name}</span>
                <span className="flex items-center gap-1 text-[13px]" style={hint}>
                  <Flame size={13} aria-hidden />{h.streak} day streak · {h.totalDays} days total
                </span>
                <span className="mt-1 flex gap-1" aria-hidden>
                  {h.last7.map((d) => <span key={d.date} className="h-2 w-2 rounded-full" style={{ background: d.done ? "var(--tg-accent)" : "var(--tg-chip)" }} />)}
                </span>
              </div>
              <button type="button" onClick={async () => { try { await api.deleteHabit(h.id); await refreshAll(); toast.show({ text: `Removed ${h.name}` }); } catch (e) { toast.show({ text: errorText(e, "Couldn't remove that habit. Try again.") }); } }}
                className="text-[13px] font-medium" style={hint}>Remove</button>
            </div>
          ))}
          {q.data && !q.data.habits.length && <Empty text="No habits yet — add your first below." />}
        </Card>
      </Group>
      <Group title="New habit">
        <Card><div className="flex gap-2 px-4 py-3.5">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Read Quran, Gym, No sugar"
            className="min-w-0 flex-1 rounded-[10px] px-3 py-2.5 text-[15px]" style={{ background: "var(--tg-secondary)", color: "var(--tg-fg)" }} aria-label="Habit name" />
          <button type="button" disabled={!name.trim()} onClick={async () => { try { await api.createHabit(name.trim()); setName(""); await refreshAll(); } catch (e) { toast.show({ text: errorText(e, "Couldn't add that habit. Try again.") }); } }}
            className="flex-none rounded-[10px] px-4 text-[14.5px] font-semibold disabled:opacity-50" style={{ background: "var(--tg-accent)", color: "var(--tg-accent-fg)" }}>Add</button>
        </div></Card>
      </Group>
    </div>
  );
}

// ---------------------------------------------------------------- notifications
export function NotificationsScreen() {
  useScreenBack();
  const q = useQuery({ queryKey: ["notifications"], queryFn: api.notifications });
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [push, setPush] = useState<WebPushState | null>(null);
  const d = q.data;
  // Detect THIS device's real state (permission + live subscription), heal
  // server drift, and re-check when returning to the tab (permission may
  // have been changed in browser settings, subscription may have rotated).
  useEffect(() => {
    if (isNative()) return;
    let live = true;
    const check = () => { void syncWebPushSubscription().then((st) => { if (live) setPush(st); }); };
    check();
    const onVis = () => { if (document.visibilityState === "visible") check(); };
    const onSw = (e: MessageEvent) => { if (e.data === "omnicore-push-changed") check(); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", check);
    navigator.serviceWorker?.addEventListener("message", onSw);
    return () => { live = false; document.removeEventListener("visibilitychange", onVis); window.removeEventListener("focus", check); navigator.serviceWorker?.removeEventListener("message", onSw); };
  }, []);
  const pushOn = !!push?.supported && push.permission === "granted" && push.subscribed;
  const channelBlocks = !!d?.prefs.notifyChannels && d.prefs.notifyChannels !== "all" && d.prefs.notifyChannels !== "browser";
  return (
    <div className="flex flex-col gap-4 pb-10 pt-2">
      <PageTitle icon={<Bell size={24} aria-hidden style={{ color: "var(--tg-accent)" }} />} title="Notifications"
        sub={d ? `Alerts ${d.prefs.leadMinutes} min before due, quiet ${d.prefs.quietHours || "off"}${d.quietNow ? " (quiet right now)" : ""}. Telegram nagging is separate; browser alerts follow the channel, quiet-hours and pause settings.` : undefined} />
      <Group title="This device">
        <Card><div className="flex flex-col gap-2 px-4 py-3.5">
          {isNative() ? (
            <button type="button" disabled={busy} onClick={async () => { setBusy(true); const r = await syncNativeNotifications().catch((e: unknown) => { toast.show({ text: errorText(e, "Couldn't sync phone notifications.") }); return "error"; }); setBusy(false); if (r === "error") return; toast.show({ text: r.startsWith("scheduled") ? `Phone notifications synced (${r.split(":")[1]} scheduled).` : r === "denied" ? "Notification permission denied — enable it in Android settings." : "Couldn't sync phone notifications." }); }}
              className="h-11 rounded-[12px] text-[15px] font-semibold disabled:opacity-50" style={{ background: "var(--tg-accent)", color: "var(--tg-accent-fg)" }}>
              Sync phone notifications
            </button>
          ) : (
            <>
              {push === null ? (
                <button type="button" disabled className="h-11 rounded-[12px] text-[15px] font-semibold opacity-50" style={{ background: "var(--tg-chip)" }}>
                  Checking this device…
                </button>
              ) : !push.supported ? (
                <span className="text-[13.5px] leading-snug" style={hint}>This browser doesn't support push notifications. Telegram and the Android app still alert you.</span>
              ) : pushOn ? (
                <>
                  <button type="button" disabled aria-pressed="true" className="flex h-11 items-center justify-center gap-2 rounded-[12px] text-[15px] font-semibold" style={{ background: "var(--tg-accent)", color: "var(--tg-accent-fg)" }}>
                    <Check size={17} aria-hidden /> Browser notifications on
                  </button>
                  <button type="button" disabled={busy} onClick={async () => { setBusy(true); try { toast.show({ text: await disableWebPush() }); setPush(await syncWebPushSubscription()); await refreshAll(); } catch (e) { toast.show({ text: errorText(e, "Couldn't turn browser notifications off.") }); } finally { setBusy(false); } }}
                    className="h-10 rounded-[12px] text-[14.5px] font-semibold disabled:opacity-50" style={{ background: "var(--tg-chip)" }}>Turn off on this device</button>
                </>
              ) : (
                <button type="button" disabled={busy} onClick={async () => { setBusy(true); try { toast.show({ text: await enableWebPush() }); setPush(await syncWebPushSubscription()); await refreshAll(); } catch (e) { toast.show({ text: errorText(e, "Couldn't enable browser notifications.") }); } finally { setBusy(false); } }}
                  className="h-11 rounded-[12px] text-[15px] font-semibold disabled:opacity-50" style={{ background: "var(--tg-accent)", color: "var(--tg-accent-fg)" }}>
                  Enable browser notifications
                </button>
              )}
              <span className="text-[13px] leading-snug" style={hint}>
                {push?.permission === "denied"
                  ? "Notifications are blocked for this site in the browser. Allow them in site settings, then come back — this page re-checks automatically."
                  : pushOn
                    ? `This device is subscribed${d ? ` (${d.prefs.subscriptions} browser(s) total)` : ""}. Nags, booked starts and check-ins arrive here${channelBlocks ? " — but the channel setting currently excludes browsers, change it in Settings → Reminders" : ""}${d?.prefs.pausedUntil ? "; reminders are paused right now" : ""}${d?.quietNow ? "; quiet hours are active right now" : ""}.`
                    : d?.prefs.subscriptions
                      ? `${d.prefs.subscriptions} other browser(s) subscribed; this device is not. Tap Enable and allow permission to get nags here too.`
                      : "No browser subscribed yet. Tap Enable above and allow permission; nags, booked starts and check-ins then arrive here too."}
              </span>
            </>
          )}
          <button type="button" disabled={busy} onClick={async () => { let r; try { r = await api.testNotification(); } catch (e) { toast.show({ text: errorText(e, "Couldn't send a test notification.") }); return; } toast.show({ text: r.webPush.configured ? `Test sent to ${r.webPush.sent} browser(s).` : "Test sent to 0 browsers. Enable browser notifications above first." }); await refreshAll(); }}
            className="h-10 rounded-[12px] text-[14.5px] font-semibold" style={{ background: "var(--tg-chip)" }}>Send test notification</button>
        </div></Card>
      </Group>
      {d && d.overdue.length > 0 && <Group title={`Overdue (${d.overdue.length})`} warn><Card>{d.overdue.map((t) => <TaskLine key={t.id} t={t} />)}</Card></Group>}
      <Group title="Due today"><Card>{d?.dueToday.map((t) => <TaskLine key={t.id} t={t} />)}
        {d && !d.dueToday.length && <Empty text="Nothing due today." />}</Card></Group>
      <Group title="Coming up"><Card>{d?.upcoming.map((t) => <TaskLine key={t.id} t={t} />)}
        {d && !d.upcoming.length && <Empty text="Nothing in the next 7 days." />}</Card></Group>
      <Group title="Recently sent">
        <Card>
          {d?.history.map((h) => <div key={h.id} className="px-4 py-2.5 text-[14px]">{h.title}<span style={hint}> · {h.channel} · {new Date(h.sentAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span></div>)}
          {d?.telegramHistory.map((h) => <div key={h.id} className="px-4 py-2.5 text-[14px]">Telegram reminder<span style={hint}> · {new Date(h.sentAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span></div>)}
          {d && !d.history.length && !d.telegramHistory.length && <Empty text="No notifications sent yet." />}
        </Card>
      </Group>
    </div>
  );
}
