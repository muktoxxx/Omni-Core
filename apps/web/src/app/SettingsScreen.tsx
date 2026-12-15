import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Database, FileUp, FolderOpen, RefreshCw, Settings as SettingsIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, ApiError, refreshAll, type PlanImportResult, type PlanPreview } from "../lib/api";
import type { SettingItem, SettingsPage } from "../lib/types";
import { haptic } from "../tg/telegram";
import { useBack, useTo } from "./platform";
import { downloadNativeUpdate, exportNativeConnection, importNativeConnection, installNativeUpdate, isNative, prepareNativeReinstall, uninstallNativeSelf, type DownloadedUpdate } from "./native";
import { Button, Card, Confirm, Explain, hint, PageTitle, Select, useToast } from "./ui";
import { clearVaultFolder, onVaultSyncStatus, pickVaultFolder, refreshVaultFolder, syncVaultNow, type VaultSyncStatus } from "./vaultSync";
import { howRemindersWork } from "./words";

const DAYS: [string, string][] = [["sat", "Sat"], ["sun", "Sun"], ["mon", "Mon"], ["tue", "Tue"], ["wed", "Wed"], ["thu", "Thu"], ["fri", "Fri"]];
const MINUTES = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 360];
const field = "h-10 rounded-[10px] px-2.5 text-[15px] outline-none";
const fieldStyle = { background: "var(--tg-secondary)", color: "var(--tg-fg)" };

/** The real reason a settings save failed, in plain words (never a vague shrug). */
export function saveErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    const body = typeof e.body === "object" && e.body ? (e.body as { message?: string; error?: string }) : null;
    if (body?.message) return `Couldn't save: ${body.message}`;
    if (e.status === 401) return "Couldn't save: you're signed out. Sign in again, then retry.";
    if (e.status === 403) return "Couldn't save: the server refused the request (403). Reload the app and retry.";
    if (e.status === 404) return "Couldn't save: your server is older than this app (404). Update the server, then retry.";
    if (e.status >= 500) return `Couldn't save: the server hit an error (${e.status}). Check the server logs, then retry.`;
    return `Couldn't save (server said ${e.status}${body?.error ? ` ${body.error}` : ""}).`;
  }
  return "Couldn't save: no connection to your server. Check it's running, then retry — your text is still here.";
}

export function SettingsScreen() {
  const navigate = useNavigate();
  const to = useTo();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const sys = useQuery({ queryKey: ["system"], queryFn: api.system });
  const prefs = useQuery({ queryKey: ["prefs"], queryFn: api.prefs });
  const [restarting, setRestarting] = useState(false);
  useBack(() => navigate(to("/more")));

  const save = async (key: string, value: string | null): Promise<boolean> => {
    try {
      const r = await api.saveSettings({ [key]: value });
      qc.setQueryData<SettingsPage>(["settings"], (old) => (old ? { ...old, groups: r.groups } : old));
      await qc.invalidateQueries({ queryKey: ["prefs"] });
      haptic.ok();
      toast.show({
        text: r.unknown?.length
          ? "Saved, but your server is older than this app — update the server for this setting to take effect."
          : r.restart.length ? "Saved. Tap “Apply now” at the top to use it." : value === null ? "Back to the default" : "Saved",
      });
      return true;
    } catch (e) {
      haptic.err();
      toast.show({ text: saveErrorText(e) });
      return false;
    }
  };

  if (!q.data) return <p className="px-6 py-10 text-center" style={hint}>Loading…</p>;
  const all = q.data.groups.flatMap((g) => g.items);
  const v = (k: string) => all.find((i) => i.key === k)?.value ?? "";
  const pending = all.filter((i) => i.pending);

  const applyNow = async () => {
    setRestarting(true);
    try {
      await api.restart();
      // Wait for the app to come back, then reload everything.
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        try {
          const s = await api.settings();
          if (!s.groups.flatMap((g) => g.items).some((x) => x.pending)) break;
        } catch {
          /* still restarting */
        }
      }
      await refreshAll();
      await qc.invalidateQueries();
      toast.show({ text: "Applied" });
    } catch (e) {
      toast.show({ text: e instanceof ApiError && e.status === 409 ? "Restart the app yourself to apply these (it isn't running in Docker)." : "Couldn't restart. Try again." });
    } finally {
      setRestarting(false);
    }
  };

  return (
    <div className="flex flex-col gap-6 pb-24 pt-2">
      <PageTitle icon={<SettingsIcon size={26} style={{ color: "var(--tg-accent)" }} aria-hidden />} title="Settings" sub="Changes save as you make them." />

      {pending.length > 0 && (
        <div className="mx-4 flex flex-col gap-2 rounded-[16px] px-4 py-3.5" style={{ background: "var(--tg-note-bg)", boxShadow: "0 0 0 1px var(--tg-note-line)", color: "var(--tg-note-fg)" }}>
          <span className="text-[14.5px]"><b>{pending.map((p) => p.label.replace(/:.*/, "")).join(", ")}</b> {pending.length > 1 ? "take" : "takes"} effect after a quick restart (about 5 seconds; nothing is lost).</span>
          {q.data.canRestart ? (
            <Button tone="accent" disabled={restarting} onClick={() => void applyNow()}>{restarting ? <><RefreshCw size={16} className="animate-spin" aria-hidden />Restarting…</> : "Apply now"}</Button>
          ) : (
            <span className="text-[13.5px]">Restart the app to apply them.</span>
          )}
        </div>
      )}

      <div className="grid items-start gap-x-6 gap-y-7 px-4 lg:grid-cols-2">
      {q.data.groups.map((g) => (
        <section key={g.id} aria-label={g.title} className="flex min-w-0 flex-col gap-2">
          <h2 className="m-0 px-1 text-[12px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--tg-hint)" }}>{g.title}</h2>
          {g.id === "reminders" && <PauseCard pausedUntil={prefs.data?.pausedUntil ?? null} />}
          <Card>
            {g.items.map((item) => (
              <Row key={item.key} item={item} onSave={save} timezones={q.data.timezones} />
            ))}
          </Card>
          {g.id === "reminders" && (
            <details className="rounded-[14px] px-4 py-3 text-[14px]" style={{ background: "var(--tg-secondary)" }}>
              <summary className="cursor-pointer font-semibold">How reminders work</summary>
              <ol className="mb-0 mt-2 flex flex-col gap-1.5 pl-5 leading-snug" style={{ color: "var(--tg-fg-2)" }}>
                {howRemindersWork({ overdue: v("everyOverdue"), partial: v("everyPartial"), update: v("everyUpdate"), quiet: v("quietHours"), defaultTime: v("defaultTime") }).map((l) => <li key={l}>{l}</li>)}
              </ol>
            </details>
          )}
        </section>
      ))}

      <VaultSyncSection />
      <SystemSection />
      <PlanImportSection />
      </div>
    </div>
  );
}

function Row({ item, onSave, timezones }: { item: SettingItem; onSave: (k: string, v: string | null) => Promise<boolean>; timezones: string[] }) {
  const [text, setText] = useState(item.value);
  const [textState, setTextState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const dirty = useRef(false);
  const latest = useRef({ text, value: item.value, key: item.key });
  latest.current = { text, value: item.value, key: item.key };
  // External change (reset, another device) wins only when not mid-edit.
  useEffect(() => { if (!dirty.current) setText(item.value); }, [item.value]);

  const saveText = async () => {
    const { text: t, value, key } = latest.current;
    if (t === value) { dirty.current = false; return; }
    setTextState("saving");
    const ok = await onSave(key, t);
    // Only clear dirty if nothing newer was typed while saving.
    if (latest.current.text === t) dirty.current = !ok;
    setTextState(ok ? "saved" : "error");
  };
  const saveTextRef = useRef(saveText);
  saveTextRef.current = saveText;
  // Debounce: typing saves by itself. Blur-only saving lost the name when the
  // user tapped straight to another screen (Android WebView may not blur a
  // focused input before it unmounts).
  useEffect(() => {
    if (!dirty.current || text === item.value) return;
    const t = setTimeout(() => void saveTextRef.current(), 800);
    return () => clearTimeout(t);
  }, [text, item.value]);
  // Leaving the screen mid-edit still sends the save.
  useEffect(() => () => { if (dirty.current) void saveTextRef.current(); }, []);

  const id = `set-${item.key}`;
  let control: React.ReactNode = null;
  switch (item.type) {
    case "text":
      control = (
        <span className="flex flex-col gap-1">
          <input id={id} value={text} autoComplete="name" maxLength={60}
            onChange={(e) => { dirty.current = true; setTextState("idle"); setText(e.target.value); }}
            onBlur={() => void saveText()}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            placeholder="Your name" className={`${field} w-full`} style={fieldStyle}
            aria-describedby={`${id}-state`} />
          <span id={`${id}-state`} role="status" className="text-[12.5px]" style={{ color: textState === "error" ? "var(--tg-danger)" : "var(--tg-hint)" }}>
            {textState === "saving" ? "Saving…" : textState === "saved" ? "Saved" : textState === "error" ? "Not saved — see the message above; your text is still here, tap out to retry." : "Saves as you type."}
          </span>
        </span>
      );
      break;
    case "time":
      control = <input id={id} type="time" value={item.value} onChange={(e) => e.target.value && onSave(item.key, e.target.value)} className={field} style={fieldStyle} />;
      break;
    case "optional-time": {
      const on = item.value !== "";
      control = (
        <div className="flex items-center gap-2">
          <Toggle label={item.label} on={on} onChange={(x) => onSave(item.key, x ? "08:00" : "")} />
          {on && <input id={id} type="time" value={item.value} onChange={(e) => e.target.value && onSave(item.key, e.target.value)} className={field} style={fieldStyle} aria-label={`${item.label} time`} />}
        </div>
      );
      break;
    }
    case "timezone":
      control = (
        <Select id={id} ariaLabel={item.label} searchable value={item.value} onChange={(v) => void onSave(item.key, v)} className="w-full"
          options={timezones.map((z) => ({ value: z, label: z.replace(/_/g, " ") }))} />
      );
      break;
    case "select":
      control = (
        <div role="radiogroup" aria-label={item.label} className="flex flex-wrap gap-1.5">
          {item.options!.map((o) => (
            <button key={o.value} type="button" role="radio" aria-checked={item.value === o.value} onClick={() => item.value !== o.value && onSave(item.key, o.value)} className="h-10 rounded-[10px] px-3 text-[14px] font-medium" style={item.value === o.value ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : { background: "var(--tg-chip)" }}>
              {item.key === "accent" && <span className="mr-1.5 inline-block h-3 w-3 rounded-full align-[-1px]" style={{ background: { blue: "#2f6feb", teal: "#0f766e", violet: "#7c3aed", pink: "#db2777" }[o.value] }} aria-hidden />}
              {o.label}
            </button>
          ))}
        </div>
      );
      break;
    case "minutes": {
      const opts = [...new Set([...MINUTES, Number(item.value)])].sort((a, b) => a - b);
      control = (
        <Select id={id} ariaLabel={item.label} value={item.value} onChange={(v) => void onSave(item.key, v)}
          options={opts.map((m) => ({ value: String(m), label: m < 60 ? `${m} minutes` : `${m / 60} hour${m === 60 ? "" : "s"}` }))} />
      );
      break;
    }
    case "quiet-hours": {
      const on = item.value !== "";
      const [a, b] = on ? item.value.split("-") : ["23:00", "07:00"];
      control = (
        <div className="flex flex-wrap items-center gap-2">
          <Toggle label={item.label} on={on} onChange={(x) => onSave(item.key, x ? "23:00-07:00" : "")} />
          {on && (
            <>
              <input type="time" aria-label="Quiet from" value={a} onChange={(e) => e.target.value && onSave(item.key, `${e.target.value}-${b}`)} className={field} style={fieldStyle} />
              <span style={hint}>to</span>
              <input type="time" aria-label="Quiet until" value={b} onChange={(e) => e.target.value && onSave(item.key, `${a}-${e.target.value}`)} className={field} style={fieldStyle} />
            </>
          )}
        </div>
      );
      break;
    }
    case "weekdays": {
      const set = new Set(item.value.split(",").filter(Boolean));
      control = (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={item.label}>
          {DAYS.map(([d, l]) => {
            const on = set.has(d);
            return (
              <button key={d} type="button" aria-pressed={on} onClick={() => { const n = new Set(set); if (on) n.delete(d); else n.add(d); onSave(item.key, [...n].join(",")); }} className="h-10 w-12 rounded-[10px] text-[14px] font-medium" style={on ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : { background: "var(--tg-chip)" }}>
                {l}
              </button>
            );
          })}
        </div>
      );
      break;
    }
  }
  return (
    <div className="flex flex-col gap-2 px-4 py-3">
      <div className="flex items-start justify-between gap-3">
        <label htmlFor={id} className="flex flex-col gap-0.5">
          <span className="text-[14.5px] font-semibold">{item.label}</span>
          <span className="text-[13.5px] leading-snug" style={hint}>{item.help}</span>
        </label>
        {item.source === "app" && (
          <button type="button" className="flex-none text-[13px]" style={{ color: "var(--tg-link)" }} onClick={() => void onSave(item.key, null)} title="Use the value from .env (or the default)">Reset</button>
        )}
      </div>
      {control}
      {item.pending && <span className="text-[12.5px]" style={{ color: "var(--tg-warn)" }}>Waiting for a restart to take effect</span>}
    </div>
  );
}

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={`${label}: ${on ? "on" : "off"}`} onClick={() => onChange(!on)} className="relative h-7 w-12 flex-none rounded-full transition-colors" style={{ background: on ? "var(--tg-accent)" : "var(--tg-check)" }}>
      <span className="absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all" style={{ left: on ? 22 : 2 }} />
    </button>
  );
}

function PauseCard({ pausedUntil }: { pausedUntil: string | null }) {
  const qc = useQueryClient();
  const toast = useToast();
  const pause = async (minutes: number, msg: string) => {
    await api.pause(minutes);
    await qc.invalidateQueries({ queryKey: ["prefs"] });
    toast.show({ text: msg });
  };
  const untilMorning = () => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(8, 0, 0, 0);
    return Math.round((d.getTime() - Date.now()) / 60_000);
  };
  return (
    <div className="flex flex-col gap-2 rounded-[18px] px-4 py-3.5" style={pausedUntil ? { background: "var(--tg-note-bg)", boxShadow: "0 0 0 1px var(--tg-note-line)" } : { background: "var(--tg-section)", boxShadow: "var(--tg-ring)" }}>
      <span className="flex items-center gap-2 text-[15.5px] font-semibold">
        {pausedUntil ? `🔕 Paused until ${new Date(pausedUntil).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })}` : "Pause all reminders"}
        <Explain text="Stops every reminder for a while (a meeting, a day off, a holiday). Tasks stay on your lists; reminders start again by themselves." />
      </span>
      <div className="flex flex-wrap gap-1.5">
        {pausedUntil ? (
          <Button tone="accent" onClick={() => void pause(0, "Reminders are back on")}>Resume now</Button>
        ) : (
          <>
            <Button onClick={() => void pause(60, "Paused for an hour")}>1 hour</Button>
            <Button onClick={() => void pause(untilMorning(), "Paused until tomorrow morning")}>Until tomorrow</Button>
            <Button onClick={() => void pause(7 * 24 * 60, "Paused for a week")}>A week</Button>
          </>
        )}
      </div>
    </div>
  );
}

/** Android: download the release APK in-app (no browser), then hand it to the system installer. */
function ApkUpdate({ apkUrl, apkName }: { apkUrl: string; apkName: string | null }) {
  const toast = useToast();
  const [state, setState] = useState<"idle" | "downloading" | "ready" | "mismatch" | "prepared">("idle");
  const [percent, setPercent] = useState(0);
  const [dl, setDl] = useState<DownloadedUpdate | null>(null);
  const [confirmReinstall, setConfirmReinstall] = useState(false);
  if (!isNative())
    return <Button tone="accent" onClick={() => window.open(apkUrl, "_blank", "noopener")}>Download Android APK</Button>;
  const download = async () => {
    setState("downloading"); setPercent(0);
    try {
      const r = await downloadNativeUpdate(apkUrl, apkName ?? "omnicore-update.apk", setPercent);
      setDl(r);
      setState(r.signatureMatch ? "ready" : "mismatch");
    } catch (e) {
      setState("idle");
      toast.show({ text: e instanceof Error ? e.message : "Download failed. Try again." });
    }
  };
  const install = async () => {
    if (!dl) return;
    try {
      const r = await installNativeUpdate(dl.path);
      if (r.needsPermission) toast.show({ text: "Allow OmniCore to install apps, then tap Install again." });
    } catch { toast.show({ text: "Could not open the installer. Download again." }); setState("idle"); }
  };
  const prepare = async () => {
    if (!dl) return;
    try {
      const r = await prepareNativeReinstall(dl.path);
      setState("prepared");
      toast.show({ text: `Saved ${r.apkName} and your login file to Downloads.` });
    } catch { toast.show({ text: "Could not copy to Downloads." }); }
  };
  return (
    <span className="flex w-full flex-col gap-2">
      {state === "idle" && <Button tone="accent" onClick={() => void download()}>Download update in app</Button>}
      {state === "downloading" && (
        <span role="status" className="flex flex-col gap-1.5">
          <span className="text-[13.5px]" style={hint}>Downloading update{percent >= 0 ? ` — ${percent}%` : "…"}</span>
          <span className="h-1.5 overflow-hidden rounded-full" style={{ background: "var(--tg-secondary)" }} role="progressbar" aria-valuenow={Math.max(0, percent)} aria-valuemin={0} aria-valuemax={100}>
            <span className="block h-full rounded-full transition-[width]" style={{ width: `${Math.max(0, percent)}%`, background: "var(--tg-accent)" }} />
          </span>
        </span>
      )}
      {state === "ready" && <Button tone="accent" onClick={() => void install()}>Install update{dl?.version ? ` ${dl.version}` : ""}</Button>}
      {(state === "mismatch" || state === "prepared") && (
        <span className="flex flex-col gap-2">
          <span className="text-[13.5px] leading-snug" style={{ color: "var(--tg-warn)" }}>
            This update is signed with a different key than the installed app, so Android won't install it over the top.
            {state === "mismatch"
              ? " Back up your login and the APK to Downloads, uninstall OmniCore, then tap the APK in Downloads to install. Your server, tasks and notes are untouched."
              : " Now uninstall OmniCore, then tap the APK in Downloads. After installing, use “Restore login from Downloads” below if it asks you to sign in."}
          </span>
          {state === "mismatch" && <Button tone="accent" onClick={() => void prepare()}>Back up login + APK to Downloads</Button>}
          {state === "prepared" && <Button tone="accent" onClick={() => setConfirmReinstall(true)}>Uninstall OmniCore now</Button>}
        </span>
      )}
      <span className="flex flex-wrap gap-2">
        <Button onClick={async () => { try { const r = await exportNativeConnection(); toast.show({ text: `Login file saved to ${r.where}. It contains your password — keep it private.` }); } catch { toast.show({ text: "Could not save the login file." }); } }}>Back up login to Downloads</Button>
        <Button onClick={async () => { try { await importNativeConnection(); toast.show({ text: "Login restored. Reloading…" }); setTimeout(() => location.reload(), 800); } catch { toast.show({ text: "No login file found in Downloads." }); } }}>Restore login from Downloads</Button>
      </span>
      {confirmReinstall && (
        <Confirm
          title="Uninstall OmniCore?"
          text="The new APK and your login file are in Downloads. After uninstalling, tap the APK in Downloads to install, then restore your login if asked. Your server data is not touched."
          confirm="Uninstall"
          onClose={() => setConfirmReinstall(false)}
          onConfirm={() => { setConfirmReinstall(false); void uninstallNativeSelf().catch(() => undefined); }}
        />
      )}
    </span>
  );
}

function SystemSection() {
  const [busyPoll, setBusyPoll] = useState(false);
  const sys = useQuery({ queryKey: ["system"], queryFn: api.system, refetchInterval: busyPoll ? 2000 : false, retry: busyPoll ? true : 3, retryDelay: 2000 });
  const qc = useQueryClient();
  const toast = useToast();
  const [confirmUpdate, setConfirmUpdate] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const s = sys.data;
  const up = s?.updater;
  const wasBusy = useRef(false);
  useEffect(() => {
    if (!s || !up) return;
    setBusyPoll(up.busy);
    if (up.busy) {
      wasBusy.current = true;
      return;
    }
    if (!wasBusy.current) return;
    wasBusy.current = false;
    if (up.state === "updated") {
      toast.show({ text: `Updated to version ${s.version.version}. Reloading…` });
      // New code means new screens: load them.
      setTimeout(() => location.reload(), 1500);
    } else if (up.state === "uptodate") toast.show({ text: "You're on the latest version" });
    else if (up.state === "available") toast.show({ text: "A newer version is available" });
    else if (up.state === "failed") toast.show({ text: up.kind === "update" ? "Update didn't work, nothing changed" : "Couldn't check for updates" });
  }, [s, up, toast]);
  if (!s || !up) return null;
  const v = s.version;
  const update = v.updateAvailable && v.latest ? v.latest : null;
  const cmd = "cd ~/app && scripts/update.sh";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(cmd);
      toast.show({ text: "Copied" });
    } catch {
      toast.show({ text: cmd });
    }
  };
  const ask = async (kind: "check" | "update") => {
    setConfirmUpdate(false);
    try {
      await api.requestUpdate(kind);
      haptic.tap();
      wasBusy.current = true;
      setBusyPoll(true);
      await qc.invalidateQueries({ queryKey: ["system"] });
    } catch (e) {
      haptic.err();
      const msg = e instanceof ApiError ? (e.body as { message?: string } | null)?.message : null;
      toast.show({ text: msg ?? "Couldn't reach the update helper" });
    }
  };
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
  const restarting = up.busy && up.kind === "update" && sys.isError;
  const stateLine: [string, string] | null = up.busy
    ? [up.kind === "update" ? (restarting ? "Restarting the app… this page reconnects by itself." : "Updating… backing up, downloading and rebuilding. This takes a few minutes; the app restarts by itself.") : "Checking for updates…", "var(--tg-link)"]
    : up.state === "uptodate" ? [`You're on the latest version.${up.finishedAt ? ` Checked ${when(up.finishedAt)}.` : ""}`, "var(--tg-ok)"]
    : up.state === "available" ? ["A newer version is available. Tap Update now.", "var(--tg-warn)"]
    : up.state === "updated" ? [`Updated ${when(up.finishedAt)}.`, "var(--tg-ok)"]
    : up.state === "failed" ? [`${up.kind === "update" ? "The last update didn't work. The app was put back as it was, and your data is untouched." : "Couldn't check for updates."}${up.error ? ` (${up.error})` : ""}`, "var(--tg-danger)"]
    : null;
  const dot = (ok: boolean) => <span className="inline-block h-2 w-2 rounded-full" style={{ background: ok ? "var(--tg-ok)" : "var(--tg-check)" }} aria-hidden />;
  return (
    <section aria-label="System" className="flex min-w-0 flex-col gap-2">
      <h2 className="m-0 px-1 text-[12px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--tg-hint)" }}>App & updates</h2>
      <Card>
        <div className="flex flex-col gap-2 px-4 py-3.5">
          <span className="text-[15.5px] font-semibold">Version {v.version}{v.sha ? <span className="font-normal" style={hint}>{` · ${v.sha.slice(0, 7)}`}</span> : null}</span>
          {update && <span className="text-[14px]" style={{ color: "var(--tg-warn)" }}>Version {update.version} is available.</span>}
          <span className="text-[13.5px] leading-snug" style={hint}>
            {v.latest ? `Latest on GitHub: ${v.latest.version}${v.checkedAt ? ` · checked ${when(v.checkedAt)}` : ""}` : "No release info yet."}
            {v.checkError ? ` Last check failed: ${v.checkError}` : ""}
          </span>
          <div className="flex flex-wrap gap-2">
            <Button onClick={async () => { const r = await api.checkVersion(); await qc.invalidateQueries({ queryKey: ["system"] }); toast.show({ text: r.updateAvailable ? `Version ${r.latest?.version} is available` : r.checkError ? `Check failed: ${r.checkError}` : "You're on the latest version" }); }}>Check GitHub now</Button>
            {v.latest?.url && <Button onClick={() => window.open(v.latest!.url, "_blank", "noopener")}>Release notes</Button>}
            {v.latest?.apkUrl && <ApkUpdate apkUrl={v.latest.apkUrl} apkName={v.latest.apkName ?? null} />}
          </div>
          {v.latest?.notes && <span className="whitespace-pre-wrap text-[13px] leading-snug" style={hint}>{v.latest.notes.slice(0, 600)}</span>}
          <span className="text-[13px] leading-snug" style={hint}>Docker update: <code>docker compose pull &amp;&amp; docker compose up -d</code> — or use the update button below when the helper is enabled. The Android app downloads the APK in the app and Android asks you before installing.</span>
          {up.available ? (
            <>
              {stateLine && <span role="status" className="text-[13.5px] leading-snug" style={{ color: stateLine[1] }}>{up.busy && <RefreshCw size={13} className="mr-1 inline animate-spin" aria-hidden />}{stateLine[0]}</span>}
              <span className="text-[13.5px] leading-snug" style={hint}>Updating backs up your data first and puts everything back by itself if the new version doesn't start.</span>
              <div className="flex gap-2">
                <Button className="flex-1" disabled={up.busy} onClick={() => void ask("check")}>Check for updates</Button>
                <Button className="flex-1" tone="accent" disabled={up.busy} onClick={() => setConfirmUpdate(true)}>Update now</Button>
              </div>
              {up.log.length > 0 && (
                <button type="button" className="self-start text-[13px] font-medium" style={{ color: "var(--tg-link)" }} onClick={() => setShowLog((x) => !x)} aria-expanded={showLog}>
                  {showLog ? "Hide details" : "Show details"}
                </button>
              )}
              {showLog && up.log.length > 0 && (
                <pre className="m-0 max-h-56 overflow-auto whitespace-pre-wrap rounded-[10px] px-3 py-2 font-mono text-[11.5px] leading-snug" style={{ background: "var(--tg-secondary)", color: "var(--tg-fg-2)" }}>{up.log.join("\n")}</pre>
              )}
            </>
          ) : (
            <>
              <span className="text-[13.5px] leading-snug" style={hint}>To update, run this on your server. It backs up first and rolls back by itself if something goes wrong:</span>
              <button type="button" onClick={() => void copy()} className="flex items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-left font-mono text-[13px]" style={{ background: "var(--tg-secondary)" }}>
                {cmd}<Copy size={14} aria-label="Copy" />
              </button>
              {s.docker && (
                <span className="text-[13px] leading-snug" style={hint}>
                  Want an <b>Update now</b> button here instead? Add <code>updater</code> to <code>COMPOSE_PROFILES</code> in <code>.env</code>, then run <code>docker compose up -d</code> once.
                </span>
              )}
            </>
          )}
        </div>
        <div className="flex flex-col gap-1.5 px-4 py-3.5 text-[14.5px]">
          <span className="flex items-center gap-2">{dot(s.telegram.status === "running")}Telegram bot: {s.telegram.status === "running" ? "connected" : s.telegram.status === "disabled" ? "not set up (TELEGRAM_BOT_TOKEN in .env)" : s.telegram.status}</span>
          <span className="flex items-center gap-2">{dot(s.telegram.miniApp)}Telegram Mini App: {s.telegram.miniApp ? "on" : "off (needs PUBLIC_URL or the quick tunnel)"}</span>
          <span className="flex items-center gap-2">{dot(!!s.ai.ask)}AI: {s.ai.ask ? `on (${s.ai.model})` : "off"}</span>
          <span className="pt-1 text-[13.5px]" style={hint}>{`${s.counts.tasks} open tasks · ${s.counts.done} done · ${s.counts.projects} projects · ${s.counts.notes} notes`}</span>
        </div>
        <div className="flex flex-col gap-2 px-4 py-3.5">
          <span className="flex items-center gap-2 text-[15.5px] font-semibold"><Database size={16} aria-hidden />Backups</span>
          <span className="text-[13.5px] leading-snug" style={hint}>
            The app's database is backed up before every update. Your notes are plain files in the vault folder; copy that folder somewhere safe too.
            {s.backups[0] ? ` Latest: ${new Date(s.backups[0].at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}.` : " No backups yet."}
          </span>
          <Button onClick={async () => { await api.downloadCalendar(); toast.show({ text: "Calendar file downloaded — import it into your calendar app" }); }}>Download calendar (.ics)</Button>
          <Button onClick={async () => { await api.downloadExport(); toast.show({ text: "Export downloaded (JSON snapshot; your vault files are the full backup)" }); }}>Export everything (.json)</Button>
          <Button onClick={async () => { const b = await api.backupNow(); await qc.invalidateQueries({ queryKey: ["system"] }); toast.show({ text: `Backed up (${Math.round(b.bytes / 1024)} KB)` }); }}>Back up now</Button>
        </div>
      </Card>
      {confirmUpdate && (
        <Confirm
          title="Update now?"
          tone="accent"
          confirm="Update"
          onConfirm={() => void ask("update")}
          onClose={() => setConfirmUpdate(false)}
          text="Your data is backed up first. The app restarts during the update (usually 1 to 5 minutes) and reminders pause meanwhile. If the new version doesn't start, the old one comes back by itself."
        />
      )}
    </section>
  );
}

/** Import a JSON plan file (docs/PLAN_IMPORT.md): pick a file, preview, then apply. */
function PlanImportSection() {
  const qc = useQueryClient();
  const toast = useToast();
  const [plan, setPlan] = useState<unknown>(null);
  const [preview, setPreview] = useState<PlanPreview | null>(null);
  const [result, setResult] = useState<PlanImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fileKey, setFileKey] = useState(0);

  const errText = (e: unknown) =>
    e instanceof ApiError && typeof e.body === "object" && e.body && "message" in e.body
      ? String((e.body as { message: string }).message)
      : "That file could not be read as a plan. Check it is the .json plan file and try again.";

  const pick = async (file: File | undefined) => {
    setError(null); setResult(null); setPreview(null); setPlan(null);
    if (!file) return;
    setBusy(true);
    try {
      const parsed: unknown = JSON.parse(await file.text());
      const r = await api.previewPlan(parsed);
      setPlan(parsed);
      setPreview(r.preview);
    } catch (e) {
      setError(e instanceof SyntaxError ? "That file is not valid JSON." : errText(e));
    } finally { setBusy(false); }
  };

  const apply = async () => {
    if (!plan) return;
    setBusy(true); setError(null);
    try {
      const r = await api.importPlan(plan);
      setResult(r.result);
      setPreview(null); setPlan(null); setFileKey((k) => k + 1);
      await refreshAll();
      await qc.invalidateQueries();
      toast.show({ text: `Plan imported: ${r.result.tasksCreated} new tasks` });
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };

  return (
    <section aria-label="Import a plan" className="flex min-w-0 flex-col gap-2">
      <h2 className="m-0 px-1 text-[12px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--tg-hint)" }}>Import a plan</h2>
      <Card>
        <div className="flex flex-col gap-2.5 px-4 py-3.5">
          <span className="flex items-center gap-2 text-[15.5px] font-semibold"><FileUp size={16} aria-hidden />Plan file (.json)</span>
          <span className="text-[13.5px] leading-snug" style={hint}>
            A plan adds a project with dated tasks, booked start times, a habit and notes.
            You see exactly what will be added before anything is applied, and importing the
            same file again skips tasks that are already there.
          </span>
          <label htmlFor="plan-file" className="text-[14px] font-semibold">Choose plan file</label>
          <input
            key={fileKey}
            id="plan-file"
            type="file"
            accept=".json,application/json"
            disabled={busy}
            onChange={(e) => void pick(e.target.files?.[0])}
            className="min-h-11 w-full text-[14px]"
            style={{ color: "var(--tg-fg)" }}
          />
          {busy && <span role="status" className="text-[13.5px]" style={hint}>Working…</span>}
          {error && <span role="alert" className="text-[13.5px] leading-snug" style={{ color: "var(--tg-danger)" }}>{error}</span>}
          {preview && (
            <div className="flex flex-col gap-2 rounded-[12px] px-3.5 py-3" style={{ background: "var(--tg-secondary)" }}>
              <span className="text-[15px] font-semibold">{preview.name}</span>
              <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-[13.5px] leading-snug" style={{ color: "var(--tg-fg-2)" }}>
                <li>Project: {preview.project}{preview.projectExists ? " (already exists)" : " (will be created)"}</li>
                <li>{preview.tasks.new} new tasks{preview.tasks.duplicates ? `, ${preview.tasks.duplicates} already there and skipped` : ""}
                  {preview.tasks.firstDate ? ` · ${preview.tasks.firstDate} to ${preview.tasks.lastDate}` : ""}</li>
                <li>{preview.tasks.bookedStarts} booked start times ({preview.timezone})</li>
                {preview.habit && <li>Habit: {preview.habit.name}{preview.habit.exists ? " (already exists)" : ""}</li>}
                {preview.weeklyGoal && <li>Weekly goal: {preview.weeklyGoal.target}{preview.weeklyGoal.unit ? ` ${preview.weeklyGoal.unit}` : ""} — {preview.weeklyGoal.label}</li>}
                {preview.notes.map((n) => <li key={n.title}>Note: {n.title}{n.exists ? " (already exists, skipped)" : ""}</li>)}
              </ul>
              <div className="flex flex-wrap gap-2">
                <Button tone="accent" disabled={busy || preview.tasks.new === 0} onClick={() => void apply()}>
                  {preview.tasks.new === 0 ? "Nothing new to add" : `Add ${preview.tasks.new} tasks`}
                </Button>
                <Button disabled={busy} onClick={() => { setPreview(null); setPlan(null); setFileKey((k) => k + 1); }}>Cancel</Button>
              </div>
            </div>
          )}
          {result && (
            <span role="status" className="text-[13.5px] leading-snug" style={{ color: "var(--tg-fg-2)" }}>
              Done: {result.tasksCreated} tasks added to {result.project}
              {result.tasksSkippedDuplicates ? `, ${result.tasksSkippedDuplicates} duplicates skipped` : ""}
              {`, ${result.bookedStartsSet} booked starts set`}
              {result.bookedStartsSkippedPast ? ` (${result.bookedStartsSkippedPast} start times were already past, so only the tasks were added)` : ""}
              {result.habitCreated ? ", habit created" : ""}
              {result.notesCreated ? `, ${result.notesCreated} notes added` : ""}.
            </span>
          )}
        </div>
      </Card>
    </section>
  );
}

/**
 * Vault sync: this device's Obsidian folder (internal storage or SD card)
 * mirrors the server vault, so the same notes are on every device. The
 * folder choice lives on this device only; the server never sees its path.
 */
function VaultSyncSection() {
  const toast = useToast();
  const [status, setStatus] = useState<VaultSyncStatus | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  useEffect(() => onVaultSyncStatus(setStatus), []);
  useEffect(() => { void refreshVaultFolder(); }, []);
  const report = status?.lastReport;
  const when = status?.lastSyncAt
    ? new Date(status.lastSyncAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    : null;

  const pick = async () => {
    try {
      const s = await pickVaultFolder();
      toast.show({ text: `Vault folder set to ${s.folderName}. Syncing now.` });
      await syncVaultNow();
    } catch (e) {
      if (e instanceof Error && !/no folder/i.test(e.message)) toast.show({ text: e.message });
    }
  };
  const sync = async () => {
    try {
      const r = await syncVaultNow();
      if (r) toast.show({ text: r.errors.length ? "Sync finished with problems. Details below." : "Vault synced" });
    } catch {
      toast.show({ text: "Sync failed. Details below." });
    }
  };

  return (
    <section aria-label="Vault sync" className="flex min-w-0 flex-col gap-2">
      <h2 className="m-0 px-1 text-[12px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--tg-hint)" }}>Vault sync</h2>
      <Card>
        <div className="flex flex-col gap-2.5 px-4 py-3.5">
          <span className="flex items-center gap-2 text-[15.5px] font-semibold">
            <FolderOpen size={16} aria-hidden />Obsidian folder on this device
            <Explain text="Pick the folder Obsidian uses on this phone or tablet (an SD card works). OmniCore keeps it in step with the server vault, and your other devices pick the same notes up from the server. Sync runs when the app opens and comes back to the front, and any time you tap Sync now." />
          </span>
          {!isNative() ? (
            <span className="text-[13.5px] leading-snug" style={hint}>
              Folder sync lives in the Android app, where the Obsidian folder is. This browser
              already reads notes straight from the server, so there is nothing to set up here.
            </span>
          ) : (
            <>
              <span role="status" className="text-[13.5px] leading-snug" style={{ color: "var(--tg-fg-2)" }}>
                {status?.folderName
                  ? status.granted
                    ? <>Folder: <b>{status.folderName}</b>{when ? <>. Last sync {when}{status.lastSummary ? `: ${status.lastSummary}` : ""}.</> : ". Not synced yet."}</>
                    : <>Folder was <b>{status.folderName}</b>, but Android access to it was lost. Choose it again to keep syncing.</>
                  : "No folder chosen yet. Your notes stay on the server until you pick one."}
              </span>
              {status?.syncing && (
                <span role="status" className="flex items-center gap-2 text-[13.5px]" style={hint}>
                  <RefreshCw size={14} className="animate-spin" aria-hidden />Syncing vault folder...
                </span>
              )}
              {status?.error && !status.syncing && (
                <span role="alert" className="text-[13.5px] leading-snug" style={{ color: "var(--tg-danger)" }}>{status.error}</span>
              )}
              {status?.folderName && report && report.conflicts.length > 0 && (
                <span className="text-[13.5px] leading-snug" style={{ color: "var(--tg-warn)" }}>
                  Edited in two places, so both versions were kept. The newer edit kept the
                  original name; the other is saved as {report.conflicts.join(", ")}. Merge them
                  in Obsidian when you are ready, then delete the copy you no longer need.
                </span>
              )}
              {status?.folderName && report && (report.missingOnServer.length > 0 || report.missingOnDevice.length > 0) && (
                <span className="text-[13.5px] leading-snug" style={hint}>
                  Deleted on one side, kept on the other (sync never deletes):
                  {report.missingOnServer.length > 0 && <> gone from the server: {report.missingOnServer.join(", ")}.</>}
                  {report.missingOnDevice.length > 0 && <> gone from this device: {report.missingOnDevice.join(", ")}.</>}
                  {" "}Delete the remaining copy yourself if the deletion was intended.
                </span>
              )}
              {status?.folderName && report && report.skipped.length > 0 && (
                <span className="text-[13.5px] leading-snug" style={hint}>
                  Not synced (over 10 MB, or unreadable): {report.skipped.join(", ")}.
                </span>
              )}
              {status?.folderName && report && report.errors.length > 0 && (
                <span role="alert" className="text-[13.5px] leading-snug" style={{ color: "var(--tg-danger)" }}>
                  {report.errors.map((e) => `${e.path}: ${e.message}`).join(" ")}
                </span>
              )}
              <span className="text-[13.5px] leading-snug" style={hint}>
                Notes and attachments up to 10 MB sync. Hidden folders such as .obsidian stay
                on this device, and sync never deletes a file.
              </span>
              <div className="flex flex-wrap gap-2">
                <Button tone={status?.folderName && status.granted ? "plain" : "accent"} disabled={status?.syncing} onClick={() => void pick()}>
                  {status?.folderName ? "Choose a different folder" : "Choose vault folder"}
                </Button>
                {status?.folderName && status.granted && (
                  <Button tone="accent" disabled={status.syncing} onClick={() => void sync()}>
                    {status.syncing ? "Syncing..." : "Sync now"}
                  </Button>
                )}
                {status?.folderName && (
                  <Button disabled={status.syncing} onClick={() => setConfirmClear(true)}>Disconnect folder</Button>
                )}
              </div>
            </>
          )}
        </div>
      </Card>
      {confirmClear && (
        <Confirm
          title="Disconnect this folder?"
          text="OmniCore stops syncing it and hands the folder access back to Android. Files on this device and on the server stay exactly as they are."
          confirm="Disconnect"
          onClose={() => setConfirmClear(false)}
          onConfirm={() => {
            setConfirmClear(false);
            void clearVaultFolder().then(() => toast.show({ text: "Folder disconnected. Nothing was deleted." }));
          }}
        />
      )}
    </section>
  );
}
