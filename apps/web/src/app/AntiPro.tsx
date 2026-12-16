import { useQuery } from "@tanstack/react-query";
import { Play, Shield, Timer } from "lucide-react";
import { useState } from "react";
import { api, errorText, refreshAll } from "../lib/api";
import { clock } from "../lib/format";
import type { TaskPlan } from "../lib/types";
import { Button, Card, Confirm, Explain, hint, useToast } from "./ui";
import { clearShieldAttempts, getShieldAttempts, getShieldStatus, getShieldedApps, listLaunchableApps, openShieldPermission, setShieldedApps, startShieldSession } from "./shieldNative";

/**
 * Anti-procrastination pack UI: booked starts, if-then triggers, no naked
 * "later", snooze debt, start-now first step, earned scroll bank, shield log.
 * Plain words, Paper tokens only — same screen on web and in Telegram.
 */

const REASONS = ["Busy with something else", "No energy right now", "Waiting on someone", "Feels too big", "Not clear where to start"];
const TRIGGERS = ["After Fajr", "After coffee", "When I sit at my desk", "After lunch", "When I get home"];
const LENGTHS = [5, 10, 25, 50];

function localInputValue(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Booked-start card on the task screen. */
export function PlanCard({ taskId }: { taskId: string }) {
  const toast = useToast();
  const q = useQuery({ queryKey: ["plan", taskId], queryFn: () => api.plan(taskId) });
  const [startAt, setStartAt] = useState<string | null>(null);
  const [trigger, setTrigger] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!q.data) return null;
  const plan: TaskPlan = q.data.plan;
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    setBusy(true);
    try { await fn(); await refreshAll(); await q.refetch(); toast.show({ text: msg }); }
    catch (e) { toast.show({ text: errorText(e, "That didn't work. Try again.") }); }
    finally { setBusy(false); }
  };
  return (
    <section aria-label="Booked start" className="flex flex-col gap-2">
      <h2 className="m-0 flex items-center gap-2 px-1.5 font-display text-[14.5px] font-bold" style={{ color: "var(--tg-fg-2)" }}>
        <Timer size={15} aria-hidden /> Booked start
        <Explain text="A due date is when it must be finished. A booked start is when you will begin, for a set number of minutes, tied to a trigger like “After Fajr”. I'll ask “Starting now?” at that time." />
        {plan.snoozeCount > 0 && (
          <span className="rounded-full px-2 py-0.5 text-[12px] font-semibold" style={{ background: "var(--tg-note-bg)", color: "var(--tg-note-fg)" }}>
            deferred {plan.snoozeCount}×
          </span>
        )}
      </h2>
      <Card>
        <div className="flex flex-col gap-3 px-4 py-3.5">
          {plan.decisionDue && (
            <p className="m-0 rounded-[12px] px-3 py-2.5 text-[14px]" style={{ background: "var(--tg-note-bg)", color: "var(--tg-note-fg)" }}>
              Deferred {plan.snoozeCount} times. Real decision time: split it into steps below, book a start, park it with a review date, or drop it via Later.
            </p>
          )}
          {plan.startAt && (
            <p className="m-0 text-[14.5px]">
              ▶️ Starting <b>{new Date(plan.startAt).toLocaleString()}</b> for {plan.sessionMinutes} min
              {plan.triggerText ? <> · trigger: <i>{plan.triggerText}</i></> : null}
            </p>
          )}
          {plan.parkedUntil && <p className="m-0 text-[14.5px]">📦 Parked until {plan.parkedUntil}{plan.parkReason ? ` — ${plan.parkReason}` : ""}</p>}
          {plan.firstStep && <p className="m-0 text-[14.5px]">✂️ First step: {plan.firstStep}</p>}
          {plan.stopNote && <p className="m-0 text-[14.5px]">📌 Stop note: {plan.stopNote}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="plan-start">Start at</label>
            <input id="plan-start" type="datetime-local" value={startAt ?? localInputValue(plan.startAt)}
              onChange={(e) => setStartAt(e.target.value)}
              className="h-10 rounded-[10px] px-2.5 text-[15px]" style={{ background: "var(--tg-secondary)", color: "var(--tg-fg)" }} />
            <div role="radiogroup" aria-label="Session length" className="flex gap-1.5">
              {LENGTHS.map((m) => (
                <button key={m} type="button" role="radio" aria-checked={plan.sessionMinutes === m} disabled={busy}
                  onClick={() => void run(() => api.setPlan(taskId, { sessionMinutes: m }), `${m}-minute sessions`)}
                  className="h-10 rounded-[10px] px-2.5 text-[14px] font-medium"
                  style={plan.sessionMinutes === m ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : { background: "var(--tg-chip)", color: "var(--tg-fg)" }}>
                  {m}m
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5" aria-label="Trigger">
            {TRIGGERS.map((tr) => (
              <button key={tr} type="button" aria-pressed={(trigger ?? plan.triggerText) === tr}
                onClick={() => setTrigger(tr)}
                className="h-9 rounded-full px-3 text-[13.5px]"
                style={(trigger ?? plan.triggerText) === tr ? { background: "var(--tg-accent-soft)", color: "var(--tg-link)" } : { background: "var(--tg-chip)", color: "var(--tg-fg)" }}>
                {tr}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button tone="accent" disabled={busy || !(startAt ?? plan.startAt)}
              onClick={() => void run(() => api.setPlan(taskId, {
                startAt: new Date(startAt ?? plan.startAt!).toISOString(),
                triggerText: trigger ?? plan.triggerText,
              }), "Start booked. I'll ask “Starting now?” then.")}>
              Book this start
            </Button>
            <Button disabled={busy} onClick={() => void run(async () => {
              const r = await api.startNow(taskId);
              // Arm the phone shield for this session (no-op on web; permission
              // problems are surfaced in the Shield card, not as a start failure).
              const bank = await api.shieldStatus().catch(() => null);
              await startShieldSession({ taskTitle: r.session.title, minutes: r.session.minutes, hardMode: bank?.hardMode, earnedMinutes: bank?.scrollBalance ?? 0 }).catch(() => undefined);
              toast.show({ text: `Started. First step: ${r.firstStep}` });
            }, "Session started")}>
              <Play size={15} aria-hidden /> Start now
            </Button>
            {plan.startAt && (
              <Button disabled={busy} onClick={() => void run(() => api.setPlan(taskId, { startAt: null }), "Booked start cleared")}>Clear</Button>
            )}
          </div>
          {q.data.history.length > 0 && (
            <div className="flex flex-col gap-1 text-[13px]" style={hint}>
              {q.data.history.slice(0, 4).map((h, i) => (
                <span key={i}>{clock(h.createdAt)} · {h.choice} — {h.reason}</span>
              ))}
            </div>
          )}
        </div>
      </Card>
    </section>
  );
}

/** No naked later: reason first, then an exact choice. */
export function LaterSheet({ taskId, onClose }: { taskId: string; onClose: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [custom, setCustom] = useState("");
  const [when, setWhen] = useState("");
  const [busy, setBusy] = useState(false);
  const finalReason = custom.trim() || reason;
  const go = async (choice: "reschedule" | "shrink" | "park" | "drop", extra: Record<string, unknown> = {}) => {
    if (!finalReason) { toast.show({ text: "Pick a reason first — vague later is how tasks rot." }); return; }
    setBusy(true);
    try {
      const r = await api.later(taskId, { choice, reason: finalReason, ...extra });
      await refreshAll();
      toast.show({ text: r.message ?? (choice === "shrink" ? `First step: ${r.firstStep ?? ""}` : "Done — decided, not deferred.") });
      onClose();
    } catch (e) {
      toast.show({ text: errorText(e, "That didn't work. Try again.") });
    } finally { setBusy(false); }
  };
  const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const tomorrow8 = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0); return d.toISOString(); };
  const reviewDate = () => { const d = new Date(); d.setDate(d.getDate() + 3); return d.toISOString().slice(0, 10); };
  return (
    <Confirm title="Later — but exactly when?" text="“Later” with no time and no reason is how tasks rot. Pick why, then pick what happens instead."
      confirm="" onClose={onClose} onConfirm={onClose}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-1.5" aria-label="Reason">
          {REASONS.map((r) => (
            <button key={r} type="button" aria-pressed={reason === r && !custom} onClick={() => { setReason(r); setCustom(""); }}
              className="h-9 rounded-full px-3 text-[13.5px]"
              style={reason === r && !custom ? { background: "var(--tg-accent-soft)", color: "var(--tg-link)" } : { background: "var(--tg-chip)", color: "var(--tg-fg)" }}>
              {r}
            </button>
          ))}
        </div>
        <label className="sr-only" htmlFor="later-reason">Your reason</label>
        <input id="later-reason" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Or write your own reason"
          className="h-10 rounded-[10px] px-3 text-[15px]" style={{ background: "var(--tg-secondary)", color: "var(--tg-fg)" }} />
        <div className="flex flex-col gap-2">
          <Button disabled={busy} onClick={() => void go("reschedule", { newStartAt: inHours(1) })}>🕐 Start in 1 hour</Button>
          <Button disabled={busy} onClick={() => void go("reschedule", { newStartAt: tomorrow8() })}>🌅 Start tomorrow 08:00</Button>
          <div className="flex items-center gap-2">
            <label className="sr-only" htmlFor="later-when">Exact start</label>
            <input id="later-when" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)}
              className="h-10 flex-1 rounded-[10px] px-2.5 text-[15px]" style={{ background: "var(--tg-secondary)", color: "var(--tg-fg)" }} />
            <Button disabled={busy || !when} onClick={() => void go("reschedule", { newStartAt: new Date(when).toISOString() })}>Book it</Button>
          </div>
          <Button disabled={busy} onClick={() => void go("shrink")}>✂️ Shrink it — 2-minute first step, start now</Button>
          <Button disabled={busy} onClick={() => void go("park", { reviewDate: reviewDate() })}>📦 Park it — review in 3 days</Button>
          <Button disabled={busy} onClick={() => void go("drop")}>🗑 Drop it — a clear no</Button>
        </div>
      </div>
    </Confirm>
  );
}

/** Earned scroll bank + shield attempts + on-phone setup (Focus screen). */
export function ShieldCard() {
  const toast = useToast();
  const q = useQuery({ queryKey: ["shield"], queryFn: api.shieldStatus });
  const native = useQuery({ queryKey: ["shield-native"], queryFn: getShieldStatus });
  const [apps, setApps] = useState<{ packageName: string; label: string }[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  if (!q.data) return null;
  const s = q.data;
  const n = native.data;
  const syncAttempts = async () => {
    const attempts = await getShieldAttempts();
    if (!attempts.length) { toast.show({ text: "No on-phone attempts to sync." }); return; }
    try {
      // Server accepts at most 200 per request and caps label/title lengths;
      // sending everything at once wedged sync permanently past 200 attempts.
      for (let i = 0; i < attempts.length; i += 200) {
        await api.syncShieldAttempts(attempts.slice(i, i + 200).map((a) => ({
          ...a,
          label: a.label?.slice(0, 100),
          taskTitle: a.taskTitle?.slice(0, 200),
          at: new Date(a.at).toISOString(),
        })));
      }
    } catch (e) {
      toast.show({ text: `${errorText(e, "Sync didn't finish.")} Attempts are kept on the phone.` });
      return;
    }
    await clearShieldAttempts();
    await q.refetch();
    toast.show({ text: `Synced ${attempts.length} shield attempts.` });
  };
  return (
    <section aria-label="Focus Shield" className="flex flex-col gap-2">
      <h2 className="m-0 flex items-center gap-2 px-1.5 font-display text-[14.5px] font-bold" style={{ color: "var(--tg-fg-2)" }}>
        <Shield size={15} aria-hidden /> Phone Focus Shield
        <Explain text="On the Android app, opening a distracting app during a focus session shows a pause screen first. Finishing focus sessions earns scroll minutes you can spend guilt-free. Attempts are logged here — package names only, nothing about what you did in the app." />
      </h2>
      <Card>
        <div className="flex flex-col gap-2 px-4 py-3.5 text-[14.5px]">
          <p className="m-0">🎁 Scroll bank: <b>{s.scrollBalance} min</b>{s.hardMode ? " · hard mode on" : ""}</p>
          <p className="m-0" style={hint}>
            {s.attemptsToday === 0
              ? "No shield attempts today. Either focused, or the shield isn't set up on the phone yet (Settings → Focus, and docs/FOCUS_SHIELD.md)."
              : `${s.attemptsToday} reach${s.attemptsToday === 1 ? "" : "es"} for a shielded app today.`}
          </p>
          {n?.available && (
            <div className="flex flex-col gap-2">
              <p className="m-0" style={hint}>
                On this phone: usage access {n.usageAccess ? "✓" : "✗"} · display over apps {n.overlay ? "✓" : "✗"} · {n.shieldedCount} app{n.shieldedCount === 1 ? "" : "s"} shielded{n.running ? ` · guarding “${n.taskTitle}” now` : ""}
              </p>
              <p className="m-0 text-[13px]" style={hint}>
                Privacy: the shield only sees which app opened (package name), never what you do inside it. Calls, messages, Settings and OmniCore are never blocked.
              </p>
              <div className="flex flex-wrap gap-2">
                {!n.usageAccess && <Button onClick={() => void openShieldPermission("usage")}>Grant usage access</Button>}
                {!n.overlay && <Button onClick={() => void openShieldPermission("overlay")}>Grant display over apps</Button>}
                <Button onClick={() => void openShieldPermission("battery")}>Battery settings</Button>
                <Button onClick={async () => { setApps(await listLaunchableApps()); setPicked(await getShieldedApps()); }}>Pick distracting apps</Button>
                <Button onClick={() => void syncAttempts()}>Sync attempts</Button>
              </div>
              {apps && (
                <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
                  {apps.map((a) => (
                    <label key={a.packageName} className="flex items-center gap-2.5 py-1 text-[14.5px]">
                      <input type="checkbox" checked={picked.includes(a.packageName)}
                        onChange={(e) => setPicked(e.target.checked ? [...picked, a.packageName] : picked.filter((x) => x !== a.packageName))} />
                      {a.label}
                    </label>
                  ))}
                  <Button tone="accent" onClick={async () => {
                    const stored = await setShieldedApps(picked);
                    setPicked(stored); setApps(null); await native.refetch();
                    toast.show({ text: `${stored.length} apps shielded during focus.` });
                  }}>Save shielded apps</Button>
                </div>
              )}
            </div>
          )}
          {s.byApp.map((a) => (
            <p key={a.packageName} className="m-0 flex justify-between">
              <span>{a.label}</span>
              <span style={hint}>{a.attempts} attempts · opened {a.opened}×</span>
            </p>
          ))}
        </div>
      </Card>
    </section>
  );
}
