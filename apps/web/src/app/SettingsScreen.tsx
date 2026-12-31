import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Database, FileUp, FolderOpen, RefreshCw, Settings as SettingsIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, ApiError, errorText, refreshAll, saveBlob, type AccountInfo, type BackupStatus, type DriveBackupFile, type DriveBackupStatus, type PlanImportResult, type PlanPreview } from "../lib/api";
import { backupStamp } from "../lib/format";
import type { Prefs, SettingItem, SettingsPage } from "../lib/types";
import { DAY_KEYS, localDateKey, workWindowOf } from "../lib/windows";
import { DEFAULT_QUOTATION_URL, normalizeQuotationUrl, openQuote, quoteNoError } from "../lib/quotation";
import { standaloneMode } from "../lib/local/engine";
import { haptic } from "../tg/telegram";
import { useBack, useTo } from "./platform";
import { downloadNativeUpdate, nativeAppVersion, exportNativeConnection, importNativeConnection, installNativeUpdate, isNative, prepareNativeReinstall, uninstallNativeSelf, healthConnectStatus, requestHealthConnect, syncHealthConnect, type DownloadedUpdate } from "./native";
import { StandaloneSection } from "./StandaloneSection";
import { Button, Card, Confirm, Explain, hint, PageTitle, Select, TimeField, useToast } from "./ui";
import { clearVaultFolder, onVaultSyncStatus, pickVaultFolder, refreshVaultFolder, syncVaultNow, type VaultSyncStatus } from "./vaultSync";
import { howRemindersWork } from "./words";
import { appUpdateButton, appUpdateStatus, cleanChangelog, serverUpdateButton, type AppPhase } from "./updateState";

const DAYS: [string, string][] = [["sat", "Sat"], ["sun", "Sun"], ["mon", "Mon"], ["tue", "Tue"], ["wed", "Wed"], ["thu", "Thu"], ["fri", "Fri"]];
const MINUTES = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 360];
const field = "h-10 rounded-[10px] px-2.5 text-[15px] outline-none";
const fieldStyle = { background: "var(--tg-secondary)", color: "var(--tg-fg)" };

/** Settings save failures, via the central mapper (validation ≠ connection). */
export function saveErrorText(e: unknown): string {
  if (e instanceof ApiError && e.status === 0 && !(e.body as { queued?: boolean } | null)?.queued)
    return "Couldn't save: the save didn't reach your server. If the app otherwise loads, update the server (Settings → Updates & system) and retry; if nothing loads, check the server is running. Your text is still here.";
  const text = errorText(e, "Couldn't save that setting. Try again.");
  return text.startsWith("Couldn't") || text.startsWith("You're") ? text : `Couldn't save: ${text}`;
}

export function SettingsScreen() {
  const navigate = useNavigate();
  const to = useTo();
  const qc = useQueryClient();
  const toast = useToast();
  // Settings (incl. the static timezone list) change only via save, which
  // updates this cache directly — no polling needed.
  const q = useQuery({ queryKey: ["settings"], queryFn: api.settings, staleTime: 5 * 60_000, refetchInterval: false });
  const sys = useQuery({ queryKey: ["system"], queryFn: api.system, staleTime: 30_000 });
  const prefs = useQuery({ queryKey: ["prefs"], queryFn: api.prefs, staleTime: 60_000 });
  const [restarting, setRestarting] = useState(false);
  const [tab, setTab] = useState("profile");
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

  if (!q.data) return <p className="px-6 py-10 text-center" style={hint}>{q.isError ? errorText(q.error, "Couldn't load Settings.") : "Loading…"}</p>;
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
      toast.show({ text: e instanceof ApiError && e.status === 409 ? "Restart the app yourself to apply these (it isn't running in Docker)." : errorText(e, "Couldn't restart the server. Try again.") });
    } finally {
      setRestarting(false);
    }
  };

  return (
    <div className="flex flex-col gap-6 pb-6 pt-2">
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

      <nav aria-label="Settings sections" className="flex gap-1.5 overflow-x-auto px-4 pb-1">
        {[...q.data.groups.map((g) => [g.id, g.title] as const), ["work-window", "Work window"] as const, ["quotation", "Quotation"] as const, ["account", "Account"] as const, ["notes-sync", "Notes & sync"] as const, ["standalone", "Standalone"] as const, ["health", "Health"] as const, ["updates", "Updates & system"] as const].map(([id, title]) => (
          <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}
            className="min-h-11 flex-none rounded-full px-4 text-[14px] font-medium"
            style={tab === id ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : { background: "var(--tg-chip)", color: "var(--tg-fg-2)" }}>
            {title}
          </button>
        ))}
      </nav>

      <div className="mx-auto flex w-full max-w-[760px] flex-col gap-7 px-4">
      {q.data.groups.filter((g) => g.id === tab).map((g) => (
        <section key={g.id} aria-label={g.title} className="flex min-w-0 flex-col gap-2">
          <h2 className="m-0 px-1 text-[12px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--tg-hint)" }}>{g.title}</h2>
          {g.id === "reminders" && <PauseCard pausedUntil={prefs.data?.pausedUntil ?? null} />}
          <Card>
            {g.items.map((item) => (
              <Row key={item.key} item={item} onSave={save} timezones={q.data.timezones} />
            ))}
          </Card>
          {g.id === "reminders" && (
            <details className="rounded-[18px] px-4 py-3 text-[14px]" style={{ background: "var(--tg-secondary)" }}>
              <summary className="cursor-pointer font-semibold">How reminders work</summary>
              <ol className="mb-0 mt-2 flex flex-col gap-1.5 pl-5 leading-snug" style={{ color: "var(--tg-fg-2)" }}>
                {howRemindersWork({ overdue: v("everyOverdue"), partial: v("everyPartial"), update: v("everyUpdate"), quiet: v("quietHours"), defaultTime: v("defaultTime") }).map((l) => <li key={l}>{l}</li>)}
              </ol>
            </details>
          )}
        </section>
      ))}

      {tab === "work-window" && <WorkWindowCard prefs={prefs.data} save={save} />}
      {tab === "quotation" && <QuotationCard />}
      {tab === "account" && <AccountSection />}
      {tab === "notes-sync" && (<><VaultSyncSection /><PlanImportSection /><OpenQuranImportSection /></>)}
      {tab === "standalone" && <StandaloneSection />}
      {tab === "health" && <HealthSection />}
      {tab === "updates" && <SystemSection />}
      </div>
    </div>
  );
}

/** Settings → Work window: when work tasks/habits show on Today and Habits.
 *  Saved through the normal settings keys (workWindowEnabled, workStart,
 *  workEnd, workDays, workTodayOff) so server, standalone and sync agree. */
function WorkWindowCard({ prefs, save }: {
  prefs: Prefs | undefined;
  save: (key: string, value: string | null) => Promise<boolean>;
}) {
  const w = workWindowOf(prefs);
  const [local, setLocal] = useState(w);
  useEffect(() => { setLocal(w); }, [w.enabled, w.start, w.end, w.days.join(","), w.todayOff]); // eslint-disable-line react-hooks/exhaustive-deps
  const put = async (patch: Partial<typeof local>, key: string, value: string) => {
    const prev = local;
    setLocal({ ...local, ...patch });
    if (!await save(key, value)) setLocal(prev);
  };
  const toggleDay = (day: string) => {
    const days = DAY_KEYS.filter((d) => d === day ? !local.days.includes(d) : local.days.includes(d));
    void put({ days: [...days] }, "workDays", days.join(","));
  };
  const switchBtn = (on: boolean, label: string, onClick: () => void) => (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={onClick}
      className="flex h-8 w-14 flex-none items-center rounded-full px-1 transition-colors"
      style={{ background: on ? "var(--tg-accent)" : "var(--tg-chip)" }}>
      <span className="h-6 w-6 rounded-full shadow transition-transform"
        style={{ background: "var(--tg-section)", transform: on ? "translateX(24px)" : "translateX(0)" }} />
    </button>
  );
  return (
    <section aria-label="Work window" className="flex min-w-0 flex-col gap-2">
      <h2 className="m-0 px-1 text-[12px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--tg-hint)" }}>Work window</h2>
      <Card>
        <div className="flex flex-col gap-3 px-4 py-3.5">
          <div className="flex items-center gap-3">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-[15.5px] font-semibold">Show work only in work hours</span>
              <span className="text-[13.5px] leading-snug" style={hint}>
                On Today and Habits, work items show inside the window and personal items outside it.
                Urgent (priority 1), pinned tasks and prayer always show. You can peek at the other side any time.
              </span>
            </span>
            {switchBtn(local.enabled, "Work window on or off",
              () => void put({ enabled: !local.enabled }, "workWindowEnabled", local.enabled ? "off" : "on"))}
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <span className="flex flex-col gap-1">
              <label htmlFor="work-start" className="text-[13px] font-semibold" style={hint}>Work starts</label>
              <TimeField id="work-start" ariaLabel="Work starts" value={local.start} clearable={false}
                onChange={(v) => v && void put({ start: v }, "workStart", v)} />
            </span>
            <span className="flex flex-col gap-1">
              <label htmlFor="work-end" className="text-[13px] font-semibold" style={hint}>Work ends</label>
              <TimeField id="work-end" ariaLabel="Work ends" value={local.end} clearable={false}
                onChange={(v) => v && void put({ end: v }, "workEnd", v)} />
            </span>
            <span className="pb-2 text-[13px]" style={hint}>Tap a time to set it. An end before the start means an overnight shift.</span>
          </div>
          <span className="flex flex-col gap-1.5">
            <span className="text-[13px] font-semibold" style={hint}>Work days</span>
            <span className="flex flex-wrap gap-1.5" role="group" aria-label="Work days">
              {DAY_KEYS.map((d) => {
                const on = local.days.includes(d);
                return (
                  <button key={d} type="button" aria-pressed={on} onClick={() => toggleDay(d)}
                    className="min-h-11 rounded-full px-3.5 text-[14px] font-semibold capitalize"
                    style={on ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : { background: "var(--tg-chip)", color: "var(--tg-fg)" }}>
                    {d}
                  </button>
                );
              })}
            </span>
            {local.days.length === 0 && <span className="text-[13px]" style={{ color: "var(--tg-warn)" }}>No work days picked — work items will stay held (urgent and pinned still show).</span>}
          </span>
          <div className="flex items-center gap-3">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-[15.5px] font-semibold">Today is a day off</span>
              <span className="text-[13.5px]" style={hint}>Personal window all day today ({localDateKey(new Date())}), back to normal tomorrow.</span>
            </span>
            {switchBtn(local.todayOff, "Today is a day off",
              () => void put({ todayOff: !local.todayOff }, "workTodayOff", local.todayOff ? "" : localDateKey(new Date())))}
          </div>
        </div>
      </Card>
    </section>
  );
}


/** Settings → Quotation: the quotation site sign-in used when a Quote No
 *  is tapped. The password is write-only — sent on save, never shown
 *  back (`hasPassword` is all the server returns), stored encrypted on
 *  the server and never included in exports. */
function QuotationCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const standalone = standaloneMode();
  const q = useQuery({
    queryKey: ["quotation-settings"], queryFn: api.quotationSettings,
    staleTime: 60_000, retry: false,
  });
  const st = q.data;
  const [url, setUrl] = useState(DEFAULT_QUOTATION_URL);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [testQuoteNo, setTestQuoteNo] = useState("");
  const [busy, setBusy] = useState<"save" | "clear" | "test" | null>(null);
  const [error, setError] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const seeded = useRef(false);
  // Seed the fields once from the server; later refetches must not
  // overwrite what is being typed (save/clear reseed explicitly).
  useEffect(() => {
    if (!st || seeded.current) return;
    seeded.current = true;
    setUrl(st.url || DEFAULT_QUOTATION_URL);
    setUsername(st.username ?? "");
  }, [st]);

  const apply = (next: typeof st) => {
    if (!next) return;
    qc.setQueryData(["quotation-settings"], next);
    setUrl(next.url || DEFAULT_QUOTATION_URL);
    setUsername(next.username ?? "");
    setPassword("");
  };

  const save = async () => {
    const cleanUrl = normalizeQuotationUrl(url);
    if (!cleanUrl) {
      setError("That site address doesn't look right. Use https://your-quotation-site, with no username or password in the address itself.");
      return;
    }
    if (!username.trim()) {
      setError("Add the quotation username first — without it, tapping a Quote No can't sign in.");
      return;
    }
    if (!password && !st?.hasPassword) {
      setError("Add the quotation password first — it is stored encrypted (server or this device in standalone) and never shown again.");
      return;
    }
    setBusy("save"); setError("");
    try {
      // Password only travels when a new one was typed; blank = keep saved.
      const next = await api.saveQuotationSettings({
        url: cleanUrl,
        username: username.trim(),
        ...(password ? { password } : {}),
      });
      apply(next);
      haptic.ok();
      toast.show({ text: "Quotation sign-in saved" });
    } catch (e) {
      haptic.err();
      setError(errorText(e, "Couldn't save the quotation sign-in. Your text is still here — try again."));
    } finally { setBusy(null); }
  };

  const clear = async () => {
    setConfirmClear(false);
    setBusy("clear"); setError("");
    try {
      apply(await api.clearQuotationSettings());
      setTestQuoteNo("");
      haptic.ok();
      toast.show({ text: "Quotation sign-in cleared" });
    } catch (e) {
      haptic.err();
      setError(errorText(e, "Couldn't clear the quotation sign-in. Try again."));
    } finally { setBusy(null); }
  };

  const test = async () => {
    const invalid = quoteNoError(testQuoteNo);
    if (invalid) { setError(invalid); return; }
    setBusy("test"); setError("");
    try { await openQuote(testQuoteNo, toast); } finally { setBusy(null); }
  };

  const inputCls = "h-11 w-full rounded-[12px] px-3 text-[15px] outline-none";
  return (
    <section aria-label="Quotation" className="flex min-w-0 flex-col gap-2">
      <h2 className="m-0 px-1 text-[12px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--tg-hint)" }}>Quotation</h2>
      <Card>
        <div className="flex flex-col gap-3 px-4 py-3.5">
          <span className="flex flex-col gap-0.5">
            <span className="text-[15.5px] font-semibold">Open a quote from its Quote No</span>
            <span className="text-[13.5px] leading-snug" style={hint}>
              Save the quotation site sign-in once, then tapping a Quote No in Project info — work
              or on the work dashboard opens that quote, signed in when the server can.
            </span>
          </span>
          {q.isError ? (
            <p role="alert" className="m-0 text-[13.5px] leading-snug" style={{ color: "var(--tg-danger)" }}>
              {errorText(q.error, "Couldn't load the quotation settings. Is the server updated?")}
            </p>
          ) : !st ? (
            <p className="m-0 text-[13.5px]" style={hint}>Loading quotation settings…</p>
          ) : (
            <>
              <span role="status" className="text-[13.5px] leading-snug" style={hint}>
                {st.configured
                  ? `Configured${st.username ? ` as ${st.username}` : ""}${st.hasPassword ? " · password saved" : ""}. Tapping a Quote No opens the quote.`
                  : "Not configured yet — add the username and password, then Save."}
              </span>
              <span className="flex flex-col gap-1">
                <label htmlFor="quotation-url" className="text-[13px] font-semibold" style={hint}>Quotation site</label>
                <input id="quotation-url" value={url} inputMode="url" autoComplete="off" maxLength={500}
                  onChange={(e) => setUrl(e.target.value)} placeholder={DEFAULT_QUOTATION_URL}
                  className={inputCls} style={fieldStyle} />
              </span>
              <span className="flex flex-col gap-1">
                <label htmlFor="quotation-username" className="text-[13px] font-semibold" style={hint}>Username</label>
                <input id="quotation-username" value={username} autoComplete="off" maxLength={200}
                  onChange={(e) => setUsername(e.target.value)} placeholder="Quotation username"
                  className={inputCls} style={fieldStyle} />
              </span>
              <span className="flex flex-col gap-1">
                <label htmlFor="quotation-password" className="text-[13px] font-semibold" style={hint}>
                  Password{st.hasPassword ? " (saved — leave blank to keep it)" : ""}
                </label>
                <input id="quotation-password" type="password" value={password} autoComplete="off" maxLength={500}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={st.hasPassword ? "Saved — leave blank to keep it" : "Quotation password"}
                  className={inputCls} style={fieldStyle} />
                <span className="text-[12.5px] leading-snug" style={hint}>
                  Stored encrypted on your server, never shown back here, and never included in exports.
                  Type a new one only to replace the saved password.
                </span>
              </span>
              {error && <p role="alert" className="m-0 text-[13.5px] leading-snug" style={{ color: "var(--tg-danger)" }}>{error}</p>}
              <div className="flex flex-wrap gap-2">
                <Button tone="accent" disabled={busy !== null} onClick={() => void save()}>
                  {busy === "save" ? "Saving…" : "Save"}
                </Button>
                {(st.configured || st.hasPassword || st.username) && (
                  <Button tone="danger" disabled={busy !== null} onClick={() => setConfirmClear(true)}>
                    {busy === "clear" ? "Clearing…" : "Clear"}
                  </Button>
                )}
              </div>
              <span className="flex flex-col gap-1">
                <label htmlFor="quotation-test" className="text-[13px] font-semibold" style={hint}>Test / open a quote</label>
                <span className="flex gap-2">
                  <input id="quotation-test" value={testQuoteNo} autoComplete="off" maxLength={64}
                    onChange={(e) => setTestQuoteNo(e.target.value)} placeholder="AJ-00000"
                    onKeyDown={(e) => e.key === "Enter" && void test()}
                    className={inputCls} style={fieldStyle} />
                  <Button disabled={busy !== null || !testQuoteNo.trim()} onClick={() => void test()}>
                    {busy === "test" ? "Opening…" : "Open quote"}
                  </Button>
                </span>
                <span className="text-[12.5px] leading-snug" style={hint}>
                  Opens that quote the same way tapping a Quote No does. Save first if you just changed the sign-in.
                </span>
              </span>
            </>
          )}
        </div>
      </Card>
      {confirmClear && (
        <Confirm title="Clear the quotation sign-in?"
          text="The saved site, username and password are removed from your server. Tapping a Quote No will open the quote without signing in until you save the sign-in again."
          confirm="Clear" onConfirm={() => void clear()} onClose={() => setConfirmClear(false)} />
      )}
    </section>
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
      control = <TimeField id={id} value={item.value} onChange={(v) => v && onSave(item.key, v)} ariaLabel={item.label} clearable={false} />;
      break;
    case "optional-time": {
      const on = item.value !== "";
      control = (
        <div className="flex items-center gap-2">
          <Toggle label={item.label} on={on} onChange={(x) => onSave(item.key, x ? "08:00" : "")} />
          {on && <TimeField id={id} value={item.value} onChange={(v) => v && onSave(item.key, v)} ariaLabel={`${item.label} time`} clearable={false} />}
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
              {item.key === "accent" && <span className="mr-1.5 inline-block h-3 w-3 rounded-full align-[-1px]" style={{ background: { blue: "#2f6feb", teal: "#0f766e", violet: "#16233F", pink: "#db2777" }[o.value] }} aria-hidden />}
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
      const [a = "23:00", b = "07:00"] = on ? item.value.split("-") : ["23:00", "07:00"];
      control = (
        <div className="flex flex-wrap items-center gap-2">
          <Toggle label={item.label} on={on} onChange={(x) => onSave(item.key, x ? "23:00-07:00" : "")} />
          {on && (
            <>
              <TimeField ariaLabel="Quiet from" value={a} onChange={(v) => v && onSave(item.key, `${v}-${b}`)} clearable={false} />
              <span style={hint}>to</span>
              <TimeField ariaLabel="Quiet until" value={b} onChange={(v) => v && onSave(item.key, `${a}-${v}`)} clearable={false} />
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
    try {
      await api.pause(minutes);
      await qc.invalidateQueries({ queryKey: ["prefs"] });
      toast.show({ text: msg });
    } catch (e) { toast.show({ text: errorText(e, "Couldn't change the reminder pause. Try again.") }); }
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

function StatusRow({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1">
      <span className="text-[13.5px]" style={hint}>{label}</span>
      <span className="text-right text-[14px] font-medium" style={tone ? { color: tone } : undefined}>{value}</span>
    </div>
  );
}

function SectionCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card>
      <div className="flex flex-col gap-2 px-4 py-3.5">
        <h3 className="m-0 text-[15.5px] font-semibold">{title}</h3>
        {children}
      </div>
    </Card>
  );
}

/** Android app update: one dynamic button (check, download, install, guided reinstall). */
function AppUpdateSection({ version, latest, updateAvailable, checkedAt, checkError, onCheck }: {
  version: string;
  latest: { version: string; apkUrl?: string | null; apkName?: string | null } | null;
  updateAvailable: boolean;
  checkedAt: string | null;
  checkError: string | null;
  onCheck: () => Promise<void>;
}) {
  const toast = useToast();
  const [phase, setPhase] = useState<AppPhase>("idle");
  const [percent, setPercent] = useState(0);
  const [dl, setDl] = useState<DownloadedUpdate | null>(null);
  const [confirmReinstall, setConfirmReinstall] = useState(false);
  const native = isNative();
  const [installed, setInstalled] = useState<string | null>(null);
  useEffect(() => { void nativeAppVersion().then(setInstalled); }, []);
  const status = appUpdateStatus({ installedVersion: installed, latestVersion: latest?.version ?? null, phase, downloadedVersion: dl?.version ?? null });
  // App update availability is installed-APK vs latest, not server vs latest.
  const appUpdateAvailable = installed ? status.updateAvailable : updateAvailable;
  const btn = appUpdateButton({
    phase: status.status === "mismatch" || status.status === "downloaded" ? phase : phase === "mismatch" || phase === "prepared" || phase === "ready" ? "idle" : phase,
    percent, hasLatest: !!latest, updateAvailable: appUpdateAvailable,
    apkAvailable: !!latest?.apkUrl, latestVersion: latest?.version ?? null, native,
  });
  const run = async () => {
    if (btn.action === "check") {
      setPhase("checking");
      try { await onCheck(); } finally { setPhase("idle"); }
    } else if (btn.action === "download" && latest?.apkUrl) {
      if (!native) { window.open(latest.apkUrl, "_blank", "noopener"); return; }
      setPhase("downloading"); setPercent(0);
      try {
        const r = await downloadNativeUpdate(latest.apkUrl, latest.apkName ?? "omnicore-update.apk", setPercent);
        setDl(r);
        setPhase(r.signatureMatch ? "ready" : "mismatch");
      } catch (e) {
        setPhase("error");
        toast.show({ text: errorText(e, "Download failed. Check your connection and try again.") });
      }
    } else if (btn.action === "install" && dl) {
      try {
        const r = await installNativeUpdate(dl.path);
        if (r.needsPermission) toast.show({ text: "Allow OmniCore to install apps, then tap Install again." });
      } catch (e) { toast.show({ text: errorText(e, "Could not open the installer. Download the update again.") }); setPhase("error"); }
    } else if (btn.action === "prepare" && dl) {
      try {
        const r = await prepareNativeReinstall(dl.path);
        setPhase("prepared");
        toast.show({ text: `Saved ${r.apkName} and your login file to Downloads.` });
      } catch (e) { toast.show({ text: errorText(e, "Could not copy the update and login file to Downloads. Check storage permission, then try again.") }); }
    } else if (btn.action === "uninstall") {
      setConfirmReinstall(true);
    }
  };
  return (
    <SectionCard title="Android app">
      <div>
        <StatusRow label="Installed app version" value={installed ?? (native ? "Unknown (update the app once to show it)" : "Web version " + version)} />
        <StatusRow
          label="Latest available"
          value={latest ? latest.version : "Not checked yet"}
          tone={appUpdateAvailable ? "var(--tg-warn)" : undefined}
        />
        <StatusRow label="Status" value={status.label} tone={status.status === "up-to-date" ? "var(--tg-ok)" : status.status === "update-available" || status.status === "mismatch" ? "var(--tg-warn)" : undefined} />
        {checkedAt && <StatusRow label="Last checked" value={checkedAt} />}
      </div>
      {checkError && <span role="status" className="text-[13.5px] leading-snug" style={{ color: "var(--tg-danger)" }}>Last check failed: {checkError}</span>}
      {phase === "downloading" && (
        <span className="h-1.5 overflow-hidden rounded-full" style={{ background: "var(--tg-secondary)" }} role="progressbar" aria-valuenow={Math.max(0, percent)} aria-valuemin={0} aria-valuemax={100} aria-label="Download progress">
          <span className="block h-full rounded-full transition-[width]" style={{ width: `${Math.max(0, percent)}%`, background: "var(--tg-accent)" }} />
        </span>
      )}
      {status.status === "mismatch" && (
        <span role="status" className="text-[13.5px] leading-snug" style={{ color: "var(--tg-warn)" }}>
          This update is signed with a different key than the installed app, so Android won't install it over the top.
          {phase === "mismatch"
            ? " Use the button below, then follow the steps. Your server, tasks and notes are untouched."
            : " Follow the steps below."}
          <ol className="m-0 mt-1.5 flex list-decimal flex-col gap-0.5 pl-5">
            <li>Back up login + APK to Downloads (button below).</li>
            <li>Uninstall OmniCore (button below after backup).</li>
            <li>Tap the APK in Downloads to install the new version.</li>
            <li>Open OmniCore. On the login screen, tap Restore connection from Downloads.</li>
          </ol>
        </span>
      )}
      <Button tone="accent" disabled={btn.disabled} onClick={() => void run()}>
        {btn.busy && <RefreshCw size={14} className="mr-1.5 inline animate-spin" aria-hidden />}
        {btn.label}
      </Button>
      {btn.action === "none" && phase === "idle" && latest && !appUpdateAvailable && (
        <button type="button" className="self-start text-[13px] font-medium" style={{ color: "var(--tg-link)" }} onClick={() => { setPhase("checking"); void onCheck().finally(() => setPhase("idle")); }}>
          Check again
        </button>
      )}
      {native && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
          <button type="button" className="text-[13px] font-medium" style={{ color: "var(--tg-link)" }} onClick={async () => { try { const r = await exportNativeConnection(); toast.show({ text: `Login file saved to ${r.where}. It contains your password. Keep it private.` }); } catch (e) { toast.show({ text: errorText(e, "Could not save the login file to Downloads.") }); } }}>Back up login</button>
          <button type="button" className="text-[13px] font-medium" style={{ color: "var(--tg-link)" }} onClick={async () => { try { await importNativeConnection(); toast.show({ text: "Login restored. Reloading…" }); setTimeout(() => location.reload(), 800); } catch (e) { toast.show({ text: errorText(e, "No login file found in Downloads — back up login first, then restore.") }); } }}>Restore login</button>
        </div>
      )}
      {confirmReinstall && (
        <Confirm
          title="Uninstall OmniCore?"
          text="The new APK and your login file are in Downloads. After uninstalling, tap the APK in Downloads to install, then restore your login if asked. Your server data is not touched."
          confirm="Uninstall"
          onClose={() => setConfirmReinstall(false)}
          onConfirm={() => { setConfirmReinstall(false); void uninstallNativeSelf().then((r) => { if (r.opened === "settings") toast.show({ text: "Android would not open the uninstaller, so I opened app settings: tap Uninstall there." }); }).catch(() => toast.show({ text: "Could not open the uninstaller. Long-press the OmniCore icon and tap Uninstall." })); }}
        />
      )}
    </SectionCard>
  );
}

function SystemSection() {
  const [busyPoll, setBusyPoll] = useState(false);
  const sys = useQuery({ queryKey: ["system"], queryFn: api.system, refetchInterval: busyPoll ? 2000 : false, retry: busyPoll ? true : 3, retryDelay: 2000 });
  const qc = useQueryClient();
  const toast = useToast();
  const [confirmUpdate, setConfirmUpdate] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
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
      setTimeout(() => location.reload(), 1500);
    } else if (up.state === "uptodate") toast.show({ text: "Server is on the latest version" });
    else if (up.state === "available") toast.show({ text: "A newer server version is available" });
    else if (up.state === "failed") toast.show({ text: up.kind === "update" ? "Update didn't work, nothing changed" : "Couldn't check for updates" });
  }, [s, up, toast]);
  if (!s || !up) return null;
  const v = s.version;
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
      toast.show({ text: errorText(e, "Couldn't reach the update helper. Check the updater container is running, then try again.") });
    }
  };
  const checkGithub = async () => {
    let r;
    try { r = await api.checkVersion(); }
    catch (e) { toast.show({ text: errorText(e, "Couldn't check GitHub for a newer version.") }); return; }
    await qc.invalidateQueries({ queryKey: ["system"] });
    toast.show({ text: r.updateAvailable ? `Version ${r.latest?.version} is available` : r.checkError ? `Check failed: ${r.checkError}` : "You're on the latest version" });
  };
  const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : null);
  const restarting = up.busy && up.kind === "update" && sys.isError;
  const serverBtn = serverUpdateButton({
    busy: up.busy, kind: up.kind, state: up.state, restarting,
    updateAvailable: v.updateAvailable, latestVersion: v.latest?.version ?? null, runningVersion: v.version,
  });
  const lastResult: [string, string] | null = up.busy
    ? [restarting ? "Restarting. This page reconnects by itself." : up.kind === "update" ? "Backing up, downloading and rebuilding. A few minutes; the server restarts by itself." : "Checking GitHub for a newer release.", "var(--tg-link)"]
    : up.state === "failed" ? [`${up.kind === "update" ? "The last update didn't work. The server was put back as it was, and your data is untouched." : "Couldn't check for updates."}${up.error ? ` (${up.error})` : ""}`, "var(--tg-danger)"]
    : up.state === "updated" ? [`Updated ${when(up.finishedAt) ?? ""}.`.trim(), "var(--tg-ok)"]
    : up.state === "available" ? [v.updateAvailable && v.latest ? `Version ${v.latest.version} is ready to install.` : "An update is ready to install.", "var(--tg-warn)"]
    : null;
  const dot = (ok: boolean) => <span className="inline-block h-2 w-2 rounded-full" style={{ background: ok ? "var(--tg-ok)" : "var(--tg-check)" }} aria-hidden />;
  return (
    <section aria-label="Updates" className="flex min-w-0 flex-col gap-2">
      <h2 className="m-0 px-1 text-[12px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--tg-hint)" }}>Updates</h2>

      <AppUpdateSection
        version={v.version}
        latest={v.latest}
        updateAvailable={v.updateAvailable}
        checkedAt={when(v.checkedAt)}
        checkError={v.checkError ?? null}
        onCheck={checkGithub}
      />

      <SectionCard title="Server">
        <div>
          <StatusRow label="Running version" value={v.sha ? `${v.version} · ${v.sha.slice(0, 7)}` : v.version} />
          <StatusRow
            label="Latest version"
            value={v.latest ? v.latest.version : "Not checked yet"}
            tone={v.updateAvailable ? "var(--tg-warn)" : undefined}
          />
          {up.finishedAt && !up.busy && <StatusRow label="Last update check" value={when(up.finishedAt) ?? ""} />}
        </div>
        {lastResult && (
          <span role="status" className="text-[13.5px] leading-snug" style={{ color: lastResult[1] }}>{lastResult[0]}</span>
        )}
        {up.available ? (
          <>
            <Button
              tone="accent"
              disabled={serverBtn.disabled}
              onClick={() => (serverBtn.action === "update" ? setConfirmUpdate(true) : void ask("check"))}
            >
              {serverBtn.busy && <RefreshCw size={14} className="mr-1.5 inline animate-spin" aria-hidden />}
              {serverBtn.label}
            </Button>
            {serverBtn.action === "none" && !up.busy && (
              <button type="button" className="self-start text-[13px] font-medium" style={{ color: "var(--tg-link)" }} onClick={() => void ask("check")}>
                Check again
              </button>
            )}
            <span className="text-[13px] leading-snug" style={hint}>Updating backs up your data first and puts everything back by itself if the new version doesn't start.</span>
            {up.log.length > 0 && (
              <button type="button" className="self-start text-[13px] font-medium" style={{ color: "var(--tg-link)" }} onClick={() => setShowLog((x) => !x)} aria-expanded={showLog}>
                {showLog ? "Hide update log" : "Show update log"}
              </button>
            )}
            {showLog && up.log.length > 0 && (
              <pre className="m-0 max-h-56 overflow-auto whitespace-pre-wrap rounded-[10px] px-3 py-2 font-mono text-[11.5px] leading-snug" style={{ background: "var(--tg-secondary)", color: "var(--tg-fg-2)" }}>{up.log.slice(-40).join("\n")}</pre>
            )}
          </>
        ) : (
          <>
            <span className="text-[13.5px] leading-snug" style={hint}>No update helper is running, so update from the server. It backs up first and rolls back by itself if something goes wrong:</span>
            <button type="button" onClick={() => void copy()} className="flex items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-left font-mono text-[13px]" style={{ background: "var(--tg-secondary)" }}>
              {cmd}<Copy size={14} aria-label="Copy" />
            </button>
            <span className="text-[13px] leading-snug" style={hint}>
              Docker: <code>docker compose pull &amp;&amp; docker compose up -d</code>
              {s.docker ? <> · For an update button here, add <code>updater</code> to <code>COMPOSE_PROFILES</code> in <code>.env</code>, then run <code>docker compose up -d</code> once.</> : null}
            </span>
          </>
        )}
      </SectionCard>

      <SectionCard title="Changelog">
        {v.latest ? (
          <>
            <div>
              <StatusRow label="Latest release" value={v.latest.version} />
              {v.latest.publishedAt && <StatusRow label="Published" value={when(v.latest.publishedAt) ?? ""} />}
            </div>
            {v.latest.notes ? (
              <>
                <button type="button" className="self-start text-[13.5px] font-medium" style={{ color: "var(--tg-link)" }} onClick={() => setShowNotes((x) => !x)} aria-expanded={showNotes}>
                  {showNotes ? `Hide what's new in ${v.latest.version}` : `What's new in ${v.latest.version}`}
                </button>
                {showNotes && (
                  <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-[13.5px] leading-relaxed" style={hint}>{cleanChangelog(v.latest.notes).map((l) => <li key={l}>{l}</li>)}</ul>
                )}
              </>
            ) : (
              <span className="text-[13.5px] leading-snug" style={hint}>No release notes for this version.</span>
            )}
            <button type="button" className="self-start text-[13px] font-medium" style={{ color: "var(--tg-link)" }} onClick={() => window.open(v.latest!.url, "_blank", "noopener")}>
              Full release history on GitHub
            </button>
          </>
        ) : (
          <span className="text-[13.5px] leading-snug" style={hint}>No release info yet. Check for updates above.</span>
        )}
      </SectionCard>

      <SectionCard title="Status">
        <div className="flex flex-col gap-1.5 text-[14.5px]">
          <span className="flex items-center gap-2">{dot(s.telegram.status === "running")}Telegram bot: {s.telegram.status === "running" ? "connected" : s.telegram.status === "disabled" ? "not set up (TELEGRAM_BOT_TOKEN in .env)" : s.telegram.status}</span>
          <span className="flex items-center gap-2">{dot(s.telegram.miniApp)}Telegram Mini App: {s.telegram.miniApp ? "on" : "off (needs PUBLIC_URL or the quick tunnel)"}</span>
          <span className="flex items-center gap-2">{dot(!!s.ai.ask)}AI: {s.ai.ask ? `on (${s.ai.model})` : "off"}</span>
          <span className="pt-1 text-[13.5px]" style={hint}>{`${s.counts.tasks} open tasks · ${s.counts.done} done · ${s.counts.projects} projects · ${s.counts.notes} notes`}</span>
        </div>
      </SectionCard>

      <SectionCard title="Backups">
        <span className="flex items-center gap-2 text-[13.5px] leading-snug" style={hint}>
          <Database size={15} aria-hidden />
          <span>
            The database is backed up before every update. Notes are plain files in the vault folder; copy that folder somewhere safe too.
            {s.backups[0] ? ` Latest: ${when(s.backups[0].at)}.` : " No backups yet."}
          </span>
        </span>
        <Button onClick={async () => { try { const b = await api.backupNow(); await qc.invalidateQueries({ queryKey: ["system"] }); toast.show({ text: `Backed up (${Math.round(b.bytes / 1024)} KB)` }); } catch (e) { toast.show({ text: errorText(e, "Backup failed. Check the server logs, then try again.") }); } }}>Back up now</Button>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <button type="button" className="text-[13px] font-medium" style={{ color: "var(--tg-link)" }} onClick={async () => { try { await api.downloadCalendar(); toast.show({ text: "Calendar file downloaded. Import it into your calendar app." }); } catch (e) { toast.show({ text: errorText(e, "Couldn't download the calendar file.") }); } }}>Calendar (.ics)</button>
          <button type="button" className="text-[13px] font-medium" style={{ color: "var(--tg-link)" }} onClick={async () => { try { await api.downloadExport(); toast.show({ text: "Export downloaded — keep it private: it can contain contacts, phone numbers, exact locations and health (JSON snapshot; your vault files are the full backup)." }); } catch (e) { toast.show({ text: errorText(e, "Couldn't download the export.") }); } }}>Export everything (.json)</button>
        </div>
        <span className="text-[13.5px] leading-snug" style={hint}>“Export everything” is unencrypted and can contain contact phone numbers, exact locations and health — keep the file private and don’t share it as-is.</span>
      </SectionCard>

      <EncryptedBackupSection />
      <DriveBackupSection />

      {confirmUpdate && (
        <Confirm
          title="Update server now?"
          tone="accent"
          confirm="Update"
          onConfirm={() => void ask("update")}
          onClose={() => setConfirmUpdate(false)}
          text="Your data is backed up first. The server restarts during the update (usually 1 to 5 minutes) and reminders pause meanwhile. If the new version doesn't start, the old one comes back by itself."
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

  const errText = (e: unknown) => errorText(e, "That file could not be read as a plan. Check it is the .json plan file and try again.");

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
    <section aria-label="Import and export plans" className="flex min-w-0 flex-col gap-2">
      <h2 className="m-0 px-1 text-[12px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--tg-hint)" }}>Import / Export</h2>
      <Card>
        <div className="flex flex-col gap-2.5 px-4 py-3.5">
          <span className="flex items-center gap-2 text-[15.5px] font-semibold"><FileUp size={16} aria-hidden />Plan file (.json)</span>
          <span className="text-[13.5px] leading-snug" style={hint}>
            A plan adds a project with dated tasks, booked start times, a habit and notes.
            You see exactly what will be added before anything is applied, and importing the
            same file again skips tasks that are already there.
          </span>
          <PlanFormatButtons />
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
            <div className="flex flex-col gap-2 rounded-[16px] px-3.5 py-3" style={{ background: "var(--tg-secondary)" }}>
              <span className="text-[15px] font-semibold">{preview.name}</span>
              <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-[13.5px] leading-snug" style={{ color: "var(--tg-fg-2)" }}>
                <li>Project: {preview.project}{preview.projectExists ? " (already exists)" : " (will be created)"}</li>
                <li>{preview.tasks.new} new tasks{preview.tasks.duplicates ? `, ${preview.tasks.duplicates} already there and skipped` : ""}
                  {preview.tasks.firstDate ? ` · ${preview.tasks.firstDate} to ${preview.tasks.lastDate}` : ""}</li>
                <li>{preview.tasks.bookedStarts} booked start times ({preview.timezone})</li>
                {preview.habit && <li>Habit: {preview.habit.name}{preview.habit.template ? ` (${preview.habit.template} template)` : ""}{preview.habit.exists ? " (already exists)" : ""}</li>}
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
      if (!(e instanceof Error) || !/no folder/i.test(e.message)) toast.show({ text: errorText(e, "Couldn't open that folder. Pick the Obsidian folder again.") });
    }
  };
  const sync = async () => {
    try {
      const r = await syncVaultNow();
      if (r) toast.show({ text: r.errors.length ? "Sync finished with problems. Details below." : "Vault synced" });
    } catch (e) {
      toast.show({ text: errorText(e, "Vault sync failed. Details below.") });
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

/** Settings → Account: username/password, scoped API tokens, main-token rotation. */
function AccountSection() {
  const toast = useToast();
  const q = useQuery({ queryKey: ["account"], queryFn: api.account });
  const [info, setInfo] = useState<AccountInfo | null>(null);
  const data = info ?? q.data;
  const [username, setUsername] = useState("");
  const [newUserPassword, setNewUserPassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [tokenName, setTokenName] = useState("");
  const [tokenScope, setTokenScope] = useState<"read" | "full">("read");
  const [tokenExpiryDays, setTokenExpiryDays] = useState(0); // 0 = never expires
  const [shownToken, setShownToken] = useState<{ label: string; token: string; warning?: string | null } | null>(null);
  const [confirm, setConfirm] = useState<{ title: string; text: string; action: string; run: () => Promise<void> } | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>, failText: string) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.show({ text: errorText(e, failText) });
    } finally {
      setBusy(false);
    }
  };

  if (!data)
    return (
      <SectionCard title="Account">
        <p className="m-0 px-4 py-3 text-[14px]" style={hint}>
          {q.isError ? errorText(q.error, "Couldn't load account settings. API tokens can't manage accounts — sign in as yourself.") : "Loading…"}
        </p>
      </SectionCard>
    );

  const copyToken = async () => {
    if (!shownToken) return;
    try {
      await navigator.clipboard.writeText(shownToken.token);
      toast.show({ text: "Token copied. Store it somewhere safe — it won't be shown again." });
    } catch {
      toast.show({ text: "Copy didn't work here — select the token text and copy it by hand." });
    }
  };

  return (
    <>
      <SectionCard title="Account">
        <div className="flex flex-col gap-3 px-4 py-3">
          {data.hasUser ? (
            <>
              <p className="m-0 text-[15px]">Signed in account: <b>{data.username ?? "—"}</b></p>
              <label className="text-[14px] font-semibold" htmlFor="current-password">Current password</label>
              <input id="current-password" type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} className={field} style={fieldStyle} />
              <label className="text-[14px] font-semibold" htmlFor="new-password">New password (10+ characters)</label>
              <input id="new-password" type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className={field} style={fieldStyle} />
              <Button
                tone="accent"
                disabled={busy || !currentPassword || newPassword.length < 10}
                onClick={() =>
                  void run(async () => {
                    await api.changePassword(currentPassword, newPassword, data.username ?? undefined);
                    setCurrentPassword("");
                    setNewPassword("");
                    toast.show({ text: "Password changed. Other devices were signed out; this one stays signed in." });
                  }, "Couldn't change the password. Check the current password and try again.")
                }
              >
                Change password
              </Button>
            </>
          ) : (
            <>
              <p className="m-0 text-[14.5px] leading-snug" style={{ color: "var(--tg-fg-2)" }}>
                No account yet — you sign in with the API token. Create your username and password for everyday sign-in; the token stays for scripts and sharing read-only access.
              </p>
              <label className="text-[14px] font-semibold" htmlFor="new-username">Username</label>
              <input id="new-username" type="text" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} className={field} style={fieldStyle} />
              <label className="text-[14px] font-semibold" htmlFor="new-user-password">Password (10+ characters)</label>
              <input id="new-user-password" type="password" autoComplete="new-password" value={newUserPassword} onChange={(e) => setNewUserPassword(e.target.value)} className={field} style={fieldStyle} />
              <Button
                tone="accent"
                disabled={busy || !username.trim() || newUserPassword.length < 10}
                onClick={() =>
                  void run(async () => {
                    setInfo(await api.createAccountUser(username.trim(), newUserPassword));
                    setNewUserPassword("");
                    toast.show({ text: "Account created. Next time, sign in with your username and password." });
                  }, "Couldn't create the account. Check the username and password and try again.")
                }
              >
                Create account
              </Button>
            </>
          )}
        </div>
      </SectionCard>

      <SectionCard title="API tokens">
        <div className="flex flex-col gap-3 px-4 py-3">
          <p className="m-0 text-[14.5px] leading-snug" style={{ color: "var(--tg-fg-2)" }}>
            Give a named token to a script or another person/agent. <b>Read-only</b> can read tasks, notes and projects but never change anything, and cannot see phone numbers, exact location pins, health or habit data, exports or vault files. <b>Full</b> can read and write everything except account/token and backup settings. Tokens are shown once and stored hashed — revoke any time.
          </p>
          {data.tokens.length === 0 && <p className="m-0 text-[14px]" style={hint}>No tokens yet.</p>}
          {data.tokens.map((t) => (
            <div key={t.id} className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[15px] font-medium">
                  {t.name} <span style={hint}>· {t.scope === "read" ? "read-only" : "full"}{t.revokedAt ? " · revoked" : ""}</span>
                </div>
                <div className="text-[13px]" style={hint}>
                  Created {t.createdAt.slice(0, 10)} · {t.lastUsedAt ? `last used ${t.lastUsedAt.slice(0, 16).replace("T", " ")}` : "never used"}{t.expiresAt ? ` · expires ${t.expiresAt.slice(0, 10)}` : " · never expires"}
                </div>
              </div>
              {!t.revokedAt && (
                <Button
                  tone="danger"
                  disabled={busy}
                  onClick={() =>
                    setConfirm({
                      title: "Revoke token?",
                      text: `"${t.name}" stops working immediately. Anything using it will get signed-out errors.`,
                      action: "Revoke",
                      run: async () => {
                        setInfo(await api.revokeApiToken(t.id));
                        toast.show({ text: `Token "${t.name}" revoked.` });
                      },
                    })
                  }
                >
                  Revoke
                </Button>
              )}
            </div>
          ))}
          <label className="text-[14px] font-semibold" htmlFor="token-name">New token name</label>
          <input id="token-name" type="text" placeholder="e.g. Iggy read-only" value={tokenName} onChange={(e) => setTokenName(e.target.value)} className={field} style={fieldStyle} />
          <div className="flex gap-2" role="group" aria-label="Token scope">
            {(["read", "full"] as const).map((scope) => (
              <button
                key={scope}
                type="button"
                aria-pressed={tokenScope === scope}
                onClick={() => setTokenScope(scope)}
                className="min-h-11 flex-1 rounded-[16px] px-3 text-[14px] font-medium"
                style={tokenScope === scope ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : { background: "var(--tg-chip)", color: "var(--tg-fg-2)" }}
              >
                {scope === "read" ? "Read-only" : "Full access"}
              </button>
            ))}
          </div>
          <label className="text-[14px] font-semibold" htmlFor="token-expiry">Token expires</label>
          <select id="token-expiry" value={tokenExpiryDays} onChange={(e) => setTokenExpiryDays(Number(e.target.value))} className={field} style={fieldStyle}>
            <option value={0}>Never</option>
            <option value={30}>In 30 days</option>
            <option value={90}>In 90 days</option>
            <option value={365}>In 1 year</option>
          </select>
          <Button
            tone="accent"
            disabled={busy || !tokenName.trim()}
            onClick={() =>
              void run(async () => {
                const r = await api.createApiToken(tokenName.trim(), tokenScope, tokenExpiryDays || undefined);
                setInfo(r);
                setShownToken({ label: `Token "${tokenName.trim()}" (${tokenScope === "read" ? "read-only" : "full"}) — copy it now, it won't be shown again`, token: r.token });
                setTokenName("");
              }, "Couldn't create the token. Try again.")
            }
          >
            Create token
          </Button>

          <div className="flex flex-col gap-2 pt-2" style={{ borderTop: "1px solid var(--tg-sep)" }}>
            <p className="m-0 text-[14.5px] leading-snug" style={{ color: "var(--tg-fg-2)" }}>
              Main API token: {data.mainTokenSource === "env" ? "set in .env (API_TOKEN)" : data.mainTokenSource === "file" ? "saved in data/api-token on the server" : "none set"}. Rotating replaces it immediately — the old token and all signed-in sessions stop working (this device stays signed in).
              {data.mainTokenSource === "env" && " Because .env sets it, remove API_TOKEN from .env after rotating or the old value returns on restart."}
            </p>
            <Button
              disabled={busy}
              onClick={() =>
                setConfirm({
                  title: "Rotate main API token?",
                  text: "The current main token stops working immediately, and every signed-in session ends (this device is signed back in). Scripts and saved logins using the old token must be updated." + (data.mainTokenSource === "env" ? " API_TOKEN is set in .env: remove it there, or it will win again on restart." : ""),
                  action: "Rotate token",
                  run: async () => {
                    const r = await api.rotateMainToken();
                    setInfo(r);
                    setShownToken({ label: "New main API token — copy it now, it won't be shown again", token: r.token, warning: r.warning });
                  },
                })
              }
            >
              Rotate main token
            </Button>
          </div>
        </div>
      </SectionCard>

      {shownToken && (
        <Confirm title="Copy this token now" text={shownToken.label} confirm="" onConfirm={() => {}} onClose={() => setShownToken(null)}>
          <code className="block break-all rounded-[16px] px-3.5 py-3 font-mono text-[13.5px]" style={{ background: "var(--tg-secondary)", color: "var(--tg-fg)" }}>{shownToken.token}</code>
          {shownToken.warning && <p className="m-0 text-[14px] leading-snug" style={{ color: "var(--tg-danger)" }}>{shownToken.warning}</p>}
          <Button tone="accent" onClick={() => void copyToken()}>
            <Copy size={16} aria-hidden /> Copy token
          </Button>
        </Confirm>
      )}
      {confirm && (
        <Confirm
          title={confirm.title}
          text={confirm.text}
          confirm={confirm.action}
          onClose={() => setConfirm(null)}
          onConfirm={() => {
            const c = confirm;
            setConfirm(null);
            void run(c.run, "That didn't work. Try again.");
          }}
        />
      )}
    </>
  );
}

/**
 * Plan-format downloads + AI prompt. All three are generated by the server
 * from the plan schema, so they always match what import accepts.
 */
function PlanFormatButtons() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const download = async (path: string, filename: string, label: string) => {
    try { await api.downloadFile(path, filename); toast.show({ text: `${label} downloaded.` }); }
    catch (e) { toast.show({ text: errorText(e, `Couldn't download the ${label.toLowerCase()}. Try again.`) }); }
  };
  const copyPrompt = async () => {
    setBusy(true);
    try {
      const { prompt } = await api.planFormat();
      await navigator.clipboard.writeText(prompt);
      toast.show({ text: "AI prompt copied — paste it into any AI chat, add your goal at the end, and import the JSON it returns." });
    } catch (e) {
      toast.show({ text: errorText(e, "Couldn't copy the AI prompt. Your browser may block clipboard access here.") });
    } finally { setBusy(false); }
  };
  return (
    <div className="flex flex-col gap-2 rounded-[16px] px-3.5 py-3" style={{ background: "var(--tg-secondary)" }}>
      <span className="text-[14.5px] font-semibold">Make a plan file</span>
      <span className="text-[13px] leading-snug" style={hint}>
        The example, schema and AI prompt are generated from the current plan format, so they
        always include the newest fields (habit templates included).
      </span>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void download("/plan/example.json", "omnicore-plan-example.json", "Example plan")}>Download example (.json)</Button>
        <Button onClick={() => void download("/plan/schema.json", "omnicore-plan-schema.json", "Plan schema")}>Download schema (.json)</Button>
        <Button tone="accent" disabled={busy} onClick={() => void copyPrompt()}>
          <Copy size={15} aria-hidden /> {busy ? "Copying…" : "Copy AI prompt"}
        </Button>
      </div>
    </div>
  );
}

/**
 * Health: Android Health Connect sync (steps, calories, workouts, sleep,
 * heart rate, weight, water, distance) auto-logged into Exercise / Sleep /
 * Water habits, plus Huawei Health data-copy JSON import. A Huawei band
 * reaches Health Connect via Huawei Health's data sharing where available
 * (Me → Privacy management → Data sharing), otherwise the Health Sync
 * bridge app (Huawei Health → Health Connect).
 */
function HealthSection() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ["health"], queryFn: api.health, staleTime: 60_000 });
  const [status, setStatus] = useState<{ available: boolean; granted: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { void healthConnectStatus().then(setStatus); }, []);
  const today = q.data?.health.days[0];

  const connect = async () => {
    setBusy(true); setError("");
    try {
      const r = await requestHealthConnect();
      setStatus(r);
      if (!r.available) setError("Health Connect needs Android 14 or newer in this app.");
      else if (!r.granted) setError("Permission not granted. Allow the health types you want OmniCore to read, then try again.");
      else await sync();
    } catch (e) { setError(errorText(e, "Couldn't open Health Connect permissions.")); }
    finally { setBusy(false); }
  };
  const sync = async () => {
    setBusy(true); setError("");
    try {
      const r = await syncHealthConnect();
      await qc.invalidateQueries({ queryKey: ["health"] });
      await qc.invalidateQueries({ queryKey: ["habits"] });
      toast.show({ text: r.days ? `Health synced: ${r.days} days, ${r.applied} habit days updated` : "Health Connect has no data yet. Check Huawei Health / Health Sync is writing steps and workouts there." });
    } catch (e) { setError(errorText(e, "Couldn't sync Health Connect.")); }
    finally { setBusy(false); }
  };
  const importHuawei = async (file?: File) => {
    if (!file) return;
    setBusy(true); setError("");
    try {
      const data = JSON.parse(await file.text()) as unknown;
      const r = await api.importHuaweiHealth(data);
      await qc.invalidateQueries({ queryKey: ["health"] });
      await qc.invalidateQueries({ queryKey: ["habits"] });
      toast.show({ text: `Huawei import: ${r.stored} days, ${r.applied.length} habit days updated` });
    } catch (e) {
      setError(e instanceof SyntaxError ? "That file is not JSON. Unzip the Huawei data copy first, then pick a .json file inside it." : errorText(e, "Couldn't import that Huawei file."));
    } finally { setBusy(false); }
  };

  return (
    <section aria-label="Health" className="flex min-w-0 flex-col gap-2">
      <h2 className="m-0 px-1 text-[12px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--tg-hint)" }}>Health</h2>
      <Card>
        <div className="flex flex-col gap-2.5 px-4 py-3.5">
          <span className="text-[15.5px] font-semibold">Huawei band / Health Connect</span>
          <span className="text-[13.5px] leading-snug" style={hint}>
            Steps, calories, workouts, sleep, heart rate, weight, water and distance sync from
            Android Health Connect and fill your Exercise, Sleep and Water habits automatically —
            no manual input. Huawei Health does not always write to Health Connect directly:
            check Huawei Health → Me → Privacy management → Data sharing for Health Connect,
            or use the Health Sync app (source Huawei Health, destination Health Connect).
          </span>
          {today && (
            <span className="text-[14px] leading-snug">
              Latest ({today.day}): {[
                today.steps != null ? `${today.steps.toLocaleString()} steps` : null,
                today.activeKcal != null ? `${Math.round(today.activeKcal)} kcal` : null,
                today.workoutMinutes != null ? `${Math.round(today.workoutMinutes)} min workout` : null,
                today.sleepHours != null ? `${today.sleepHours} h sleep` : null,
                today.avgHr != null ? `${Math.round(today.avgHr)} bpm` : null,
                today.weightKg != null ? `${today.weightKg} kg` : null,
              ].filter(Boolean).join(" · ") || "no metrics"}
            </span>
          )}
          {!isNative() && <span className="text-[13.5px]" style={hint}>Health Connect sync runs in the Android app. Huawei JSON import below works here too.</span>}
          {isNative() && status && !status.available && <span className="text-[13.5px]" style={hint}>This phone/Android version has no Health Connect for OmniCore (needs Android 14+). Huawei JSON import below still works.</span>}
          {isNative() && (
            <div className="flex flex-wrap gap-2">
              {status?.granted
                ? <Button tone="accent" disabled={busy} onClick={() => void sync()}>{busy ? "Syncing…" : "Sync health now"}</Button>
                : <Button tone="accent" disabled={busy} onClick={() => void connect()}>{busy ? "Working…" : "Connect Health Connect"}</Button>}
            </div>
          )}
          <label htmlFor="huawei-file" className="text-[14px] font-semibold">Import Huawei Health export (.json)</label>
          <span className="text-[13px] leading-snug" style={hint}>
            Huawei Health → Me → Privacy Centre → Request Your Data → Health. Huawei emails a
            password ZIP; unzip it and pick a JSON file (motion path detail / daily summary).
          </span>
          <input id="huawei-file" type="file" accept=".json,application/json" disabled={busy}
            onChange={(e) => void importHuawei(e.target.files?.[0])}
            className="min-h-11 w-full text-[14px]" style={{ color: "var(--tg-fg)" }} />
          {error && <span role="alert" className="text-[13.5px] leading-snug" style={{ color: "var(--tg-danger)" }}>{error}</span>}
        </div>
      </Card>
    </section>
  );
}

/** OpenQuran reading import: same JSON the app posts to /api/integrations/openquran/events. */
function OpenQuranImportSection() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true); setMsg(null); setError(null);
    try {
      const data: unknown = JSON.parse(await file.text());
      const r = await api.importOpenQuran(data);
      await refreshAll();
      const text = `Imported ${r.imported} reading session${r.imported === 1 ? "" : "s"} (${r.unit})` +
        (r.duplicates ? `, ${r.duplicates} already imported and skipped` : "") +
        (r.skipped.length ? `, ${r.skipped.length} skipped (${r.skipped[0]!.reason})` : "") + ".";
      setMsg(text);
      toast.show({ text });
    } catch (e) {
      setError(e instanceof SyntaxError ? "That file is not valid JSON. Export the OpenQuran queue as .json and try again."
        : errorText(e, "Couldn't import that OpenQuran file. Check it has events with id, date and minutes/ayahs/pages."));
    } finally { setBusy(false); }
  };
  return (
    <section aria-label="OpenQuran import" className="flex min-w-0 flex-col gap-2">
      <h2 className="m-0 px-1 text-[12px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--tg-hint)" }}>OpenQuran</h2>
      <Card>
        <div className="flex flex-col gap-2.5 px-4 py-3.5">
          <span className="text-[15.5px] font-semibold">Import reading (.json)</span>
          <span className="text-[13.5px] leading-snug" style={hint}>
            OpenQuran can post reading sessions straight to this server, or export them as a JSON
            file to import here. Sessions log to your Quran habit in its unit (pages, ayahs or
            minutes); importing the same file again never double-counts.
          </span>
          <label htmlFor="openquran-file" className="text-[14px] font-semibold">Choose OpenQuran export</label>
          <input id="openquran-file" type="file" accept=".json,application/json" disabled={busy}
            onChange={(e) => void pick(e.target.files?.[0])} className="min-h-11 w-full text-[14px]" style={{ color: "var(--tg-fg)" }} />
          {busy && <span role="status" className="text-[13.5px]" style={hint}>Importing…</span>}
          {msg && <span role="status" className="text-[13.5px] leading-snug" style={{ color: "var(--tg-fg-2)" }}>{msg}</span>}
          {error && <span role="alert" className="text-[13.5px] leading-snug" style={{ color: "var(--tg-danger)" }}>{error}</span>}
        </div>
      </Card>
    </section>
  );
}

/**
 * Encrypted backup to an S3-compatible endpoint (e.g. your own Sia s3d
 * gateway). Per user: your own target, your own private key — no shared
 * key. The sia.storage app alone has no public S3 API, so this needs an
 * s3d (or other S3) endpoint you run.
 */
function EncryptedBackupSection() {
  const toast = useToast();
  const q = useQuery({ queryKey: ["backup-s3"], queryFn: api.backupS3Status, retry: false });
  const [form, setForm] = useState({ endpoint: "", bucket: "", region: "us-east-1", prefix: "", accessKey: "", secretKey: "" });
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keyFile, setKeyFile] = useState<string | null>(null);
  const [confirmRegen, setConfirmRegen] = useState(false);
  const st: BackupStatus | undefined = q.data;
  useEffect(() => {
    if (st) setForm((f) => ({ ...f, endpoint: st.endpoint, bucket: st.bucket, region: st.region, prefix: st.prefix, accessKey: st.accessKey }));
  }, [st?.endpoint, st?.bucket, st?.region, st?.prefix, st?.accessKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (label: string, fn: () => Promise<string>) => {
    setBusy(label); setMsg(null); setError(null);
    try { const text = await fn(); setMsg(text); toast.show({ text }); await q.refetch(); }
    catch (e) { setError(errorText(e, "That backup step failed. Check the endpoint and keys, then try again.")); }
    finally { setBusy(""); }
  };
  const saveKeyFile = async () => {
    if (!keyFile) return;
    try {
      await saveBlob(new Blob([keyFile], { type: "application/json" }), "omnicore-backup-key.json");
      toast.show({ text: "Key file saved to Downloads. Keep it somewhere safe — it is the only way to decrypt your backups." });
    } catch (e) {
      toast.show({ text: errorText(e, "Couldn't save the key file. Copy the key instead and keep it safe.") });
    }
  };
  const fieldRow = (label: string, key: keyof typeof form, opts: { type?: string; placeholder?: string; autoComplete?: string } = {}) => (
    <label className="flex flex-col gap-1 text-[13px] font-medium">{label}
      <input type={opts.type ?? "text"} value={form[key]} placeholder={opts.placeholder} autoComplete={opts.autoComplete ?? "off"}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} className={field} style={fieldStyle} /></label>
  );
  return (
    <SectionCard title="Encrypted backup (S3 / Sia)">
      <span className="text-[13.5px] leading-snug" style={hint}>
        Backs up your vault + database, encrypted on this server with <b>your own private key</b>
        {st ? <> (signed in as {st.owner})</> : null} before upload — the storage only sees ciphertext.
        Each user has their own key; there is no shared key. For Sia: the sia.storage app alone
        has no public S3 API, so run your own <b>s3d</b> gateway against your Sia account and
        point this at it (usually a LAN address — that is expected, and warned about, not blocked).
        Any other S3-compatible endpoint works too.
      </span>
      {q.isError && <span role="alert" className="text-[13.5px]" style={{ color: "var(--tg-danger)" }}>{errorText(q.error, "Couldn't load backup settings.")}</span>}
      {st?.pendingRestore && (
        <span role="status" className="text-[13.5px] leading-snug" style={{ color: "var(--tg-warn)" }}>
          A restored backup is staged and will apply on the next server restart. Your current
          database is kept as a pre-restore snapshot.
        </span>
      )}
      <div className="flex flex-col gap-2">
        {fieldRow("S3 endpoint", "endpoint", { placeholder: "http://192.168.1.10:8080 (your s3d)" })}
        <div className="flex gap-2">
          <div className="flex-1">{fieldRow("Bucket", "bucket", { placeholder: "omnicore" })}</div>
          <div className="flex-1">{fieldRow("Region", "region")}</div>
        </div>
        {fieldRow("Prefix (optional)", "prefix", { placeholder: "backups" })}
        {fieldRow("Access key", "accessKey", { autoComplete: "username" })}
        {fieldRow(st?.hasSecret ? "Secret key (saved — leave blank to keep)" : "Secret key", "secretKey", { type: "password", autoComplete: "new-password" })}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={!!busy} onClick={() => void run("save", async () => {
          const r = await api.saveBackupS3({ ...form, secretKey: form.secretKey || undefined });
          setForm((f) => ({ ...f, secretKey: "" }));
          return r.privateLan ? "Saved. Note: this endpoint is on your private network — fine for s3d, just make sure only you can reach it." : "Backup target saved.";
        })}>{busy === "save" ? "Saving…" : "Save target"}</Button>
        <Button disabled={!!busy || !st?.configured} onClick={() => void run("test", async () => {
          const r = await api.testBackupS3();
          return r.privateLan ? "Connection works (private-network endpoint, as expected for s3d)." : "Connection works.";
        })}>{busy === "test" ? "Testing…" : "Test connection"}</Button>
      </div>
      <label className="flex flex-col gap-1 text-[13px] font-medium">Your backup passphrase
        <input type="password" value={passphrase} autoComplete="new-password" placeholder="At least 10 characters; unlocks your private key"
          onChange={(e) => setPassphrase(e.target.value)} className={field} style={fieldStyle} /></label>
      <span className="text-[13px] leading-snug" style={hint}>
        {st?.hasKey ? <>Your private key is set (id {st.keyId}). It is stored only wrapped under your passphrase; the raw key was shown once at generation.</>
          : "No private key yet. Generate one, then save the key file somewhere private and offline — without it (or your passphrase) backups cannot be decrypted."}
      </span>
      <div className="flex flex-wrap gap-2">
        <Button disabled={!!busy || passphrase.length < 10} onClick={() => {
          if (st?.hasKey) setConfirmRegen(true);
          else void run("key", async () => { const r = await api.generateBackupKey(passphrase); setKeyFile(r.keyFile); return `Your private key was generated (id ${r.keyId}). Save the key file now — it is shown once.`; });
        }}>{st?.hasKey ? "Replace my key" : "Generate my key"}</Button>
        <label className="flex min-h-11 cursor-pointer items-center text-[14px] font-semibold" style={{ color: "var(--tg-link)" }}>
          Import key file
          <input type="file" accept=".json,application/json" className="hidden" disabled={!!busy || passphrase.length < 10}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void run("import", async () => {
              const r = await api.importBackupKey(await f.text(), passphrase);
              return `Key imported (id ${r.keyId}) and wrapped under your passphrase.`;
            }); }} />
        </label>
      </div>
      {keyFile && (
        <div className="flex flex-col gap-2 rounded-[16px] px-3.5 py-3" style={{ background: "var(--tg-secondary)" }}>
          <span className="text-[13.5px] leading-snug"><b>Save this key file now — it will not be shown again.</b> Anyone with it can decrypt your backups.</span>
          <div className="flex flex-wrap gap-2">
            <Button tone="accent" onClick={saveKeyFile}>Download key file</Button>
            <Button onClick={() => { void navigator.clipboard?.writeText(keyFile); toast.show({ text: "Key file copied. Store it somewhere private." }); }}>Copy</Button>
            <Button onClick={() => setKeyFile(null)}>I saved it</Button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button tone="accent" disabled={!!busy || !st?.configured || !st?.hasKey || passphrase.length < 1}
          onClick={() => void run("run", async () => {
            const r = await api.runBackupS3(passphrase);
            return `Encrypted backup uploaded (${Math.round(r.bytes / 1024)} KB, ${r.files} files) to ${r.object}.`;
          })}>{busy === "run" ? "Backing up…" : "Back up now (encrypted)"}</Button>
        <Button disabled={!!busy || !st?.configured || passphrase.length < 1}
          onClick={() => void run("restore", async () => {
            const r = await api.restoreBackupS3({ passphrase });
            return `Backup downloaded and decrypted (${r.files} files) and staged. Restart the server to apply it; your current database is kept as a pre-restore snapshot.`;
          })}>{busy === "restore" ? "Restoring…" : "Restore latest"}</Button>
      </div>
      {st?.lastBackupAt && <span className="text-[13px]" style={hint}>Last backup: {new Date(st.lastBackupAt).toLocaleString()} · {st.lastBackupObject}</span>}
      {msg && <span role="status" className="text-[13.5px] leading-snug" style={{ color: "var(--tg-fg-2)" }}>{msg}</span>}
      {error && <span role="alert" className="text-[13.5px] leading-snug" style={{ color: "var(--tg-danger)" }}>{error}</span>}
      {confirmRegen && (
        <Confirm title="Replace your private key?" tone="accent" confirm="Replace key"
          text="A new key is generated and shown once. Older backups stay encrypted under the old key — they can only be restored with the old key file. Continue only if you saved it or no longer need those backups."
          onConfirm={() => { setConfirmRegen(false); void run("key", async () => { const r = await api.generateBackupKey(passphrase); setKeyFile(r.keyFile); return `New private key generated (id ${r.keyId}). Save the key file now — shown once.`; }); }}
          onClose={() => setConfirmRegen(false)} />
      )}
    </SectionCard>
  );
}

/**
 * Encrypted backup to Google Drive's hidden app folder (appDataFolder).
 * Same per-user private key + archive as the S3 card above — generate the
 * key there first. Needs the user's OWN Google Cloud OAuth Web client
 * (docs/GOOGLE_DRIVE_BACKUP.md); nothing is pre-configured. Connect opens
 * Google in the browser; on Android that is the system browser, then come
 * back here and refresh.
 */
function DriveBackupSection() {
  const toast = useToast();
  const q = useQuery({ queryKey: ["backup-drive"], queryFn: api.backupDriveStatus, retry: false });
  const [form, setForm] = useState({ clientId: "", clientSecret: "", redirectUri: "" });
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [files, setFiles] = useState<DriveBackupFile[] | null>(null);
  const [interval, setIntervalHours] = useState(24);
  const st: DriveBackupStatus | undefined = q.data;
  useEffect(() => {
    if (st) {
      setForm((f) => ({ ...f, clientId: st.clientId, redirectUri: st.redirectUri || st.suggestedRedirectUri }));
      setIntervalHours(st.autoIntervalHours);
    }
  }, [st?.clientId, st?.redirectUri, st?.suggestedRedirectUri, st?.autoIntervalHours]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("drive") === "connected") setMsg("Google Drive connected. You can back up now.");
    const err = params.get("drive_error");
    if (err) setError(`Google sign-in didn't finish (${err}). Start Connect again; if it keeps failing, check the redirect URI matches Google Cloud exactly.`);
    const onVis = () => { if (document.visibilityState === "visible") void q.refetch(); };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (label: string, fn: () => Promise<string>) => {
    setBusy(label); setMsg(null); setError(null);
    try { const text = await fn(); setMsg(text); toast.show({ text }); await q.refetch(); }
    catch (e) { setError(errorText(e, "That Drive backup step failed. Check the setup below, then try again.")); }
    finally { setBusy(""); }
  };
  const fieldRow = (label: string, key: keyof typeof form, opts: { type?: string; placeholder?: string } = {}) => (
    <label className="flex flex-col gap-1 text-[13px] font-medium">{label}
      <input type={opts.type ?? "text"} value={form[key]} placeholder={opts.placeholder} autoComplete="off"
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} className={field} style={fieldStyle} /></label>
  );
  return (
    <SectionCard title="Encrypted backup (Google Drive)">
      <span className="text-[13.5px] leading-snug" style={hint}>
        Same encrypted archive and <b>your own private key</b> as the S3 card above, uploaded to
        Google Drive's hidden app folder (<b>appDataFolder</b>) — OmniCore can only see its own
        backups there, never your Drive files, and Google only sees ciphertext.
        This needs <b>your own Google Cloud OAuth client</b> (no shared client is built in):
        follow <b>docs/GOOGLE_DRIVE_BACKUP.md</b> in the repo, then enter the Web client ID and
        secret here (or set GOOGLE_DRIVE_CLIENT_ID / GOOGLE_DRIVE_CLIENT_SECRET in .env).
        Generate your backup key in the S3 card first if you haven't.
      </span>
      {q.isError && <span role="alert" className="text-[13.5px]" style={{ color: "var(--tg-danger)" }}>{errorText(q.error, "Couldn't load Drive backup settings. Is the server updated?")}</span>}
      {st && !st.configured && (
        <span role="status" className="text-[13.5px] leading-snug" style={{ color: "var(--tg-warn)" }}>
          Not set up yet: {st.clientId ? "" : "client ID, "}{st.hasClientSecret ? "" : "client secret, "}
          {st.redirectUri ? "" : "redirect URI "}missing. Login only works after your Google Cloud setup.
        </span>
      )}
      {st?.connected && (
        <span role="status" className="text-[13.5px] leading-snug" style={hint}>
          Connected{st.connectedAt ? ` since ${new Date(st.connectedAt).toLocaleString()}` : ""}.
          {st.lastFileName ? ` Latest backup file: ${st.lastFileName}.` : " No Drive backup yet."}
        </span>
      )}
      {st?.lastError && <span role="alert" className="text-[13.5px] leading-snug" style={{ color: "var(--tg-danger)" }}>Last automatic backup failed: {st.lastError}</span>}
      <div className="flex flex-col gap-2">
        {fieldRow("OAuth client ID (Web application)", "clientId", { placeholder: "1234567890-abc….apps.googleusercontent.com" })}
        {fieldRow(st?.hasClientSecret ? "OAuth client secret (saved — leave blank to keep)" : "OAuth client secret", "clientSecret", { type: "password" })}
        {fieldRow("Redirect URI (register this exact URI in Google Cloud)", "redirectUri", { placeholder: "https://your-omnicore.example.com/api/backup/drive/callback" })}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={!!busy} onClick={() => void run("save", async () => {
          await api.saveBackupDrive({ clientId: form.clientId, clientSecret: form.clientSecret || undefined, redirectUri: form.redirectUri || undefined });
          setForm((f) => ({ ...f, clientSecret: "" }));
          return "Google OAuth client saved (secret encrypted on the server, never shown again).";
        })}>{busy === "save" ? "Saving…" : "Save client"}</Button>
        <Button tone="accent" disabled={!!busy || !st?.configured} onClick={() => void run("connect", async () => {
          const r = await api.connectBackupDrive();
          window.open(r.url, "_blank", "noopener");
          return "Google sign-in opened in your browser. Finish there, then come back and tap Refresh status.";
        })}>{busy === "connect" ? "Opening…" : st?.connected ? "Reconnect Google Drive" : "Connect Google Drive"}</Button>
        <Button disabled={!!busy} onClick={() => void q.refetch()}>Refresh status</Button>
        {st?.connected && (
          <>
            <Button disabled={!!busy} onClick={() => void run("disconnect", async () => {
              await api.disconnectBackupDrive(); setFiles(null);
              return "Disconnected. The saved sign-in was revoked and automatic backups are off; backups already in Drive stay there.";
            })}>Disconnect</Button>
            <span role="status" className="flex min-h-11 items-center text-[13px] leading-snug" style={hint}>
              Last backup: {backupStamp(st.lastBackupAt)} · Last restore: {backupStamp(st.lastRestoreAt)}
            </span>
          </>
        )}
      </div>
      <label className="flex flex-col gap-1 text-[13px] font-medium">Your backup passphrase
        <input type="password" value={passphrase} autoComplete="new-password" placeholder="Unlocks your private key (same as the S3 card)"
          onChange={(e) => setPassphrase(e.target.value)} className={field} style={fieldStyle} /></label>
      {!st?.hasKey && <span className="text-[13px] leading-snug" style={hint}>No private key yet — generate one in the Encrypted backup (S3 / Sia) card above; Drive uses the same key.</span>}
      <div className="flex flex-wrap gap-2">
        <Button tone="accent" disabled={!!busy || !st?.connected || !st?.hasKey || passphrase.length < 1}
          onClick={() => void run("run", async () => {
            const r = await api.runBackupDrive(passphrase);
            return `Encrypted backup uploaded to Drive (${Math.round(r.bytes / 1024)} KB, ${r.files} files) as ${r.name}.`;
          })}>{busy === "run" ? "Backing up…" : "Back up now (encrypted)"}</Button>
        <Button disabled={!!busy || !st?.connected}
          onClick={() => void run("list", async () => {
            const r = await api.backupDriveFiles(); setFiles(r.files);
            return r.files.length ? `${r.files.length} Drive backup(s) found.` : "No Drive backups found for your account yet.";
          })}>{busy === "list" ? "Listing…" : "List backups"}</Button>
        <Button disabled={!!busy || !st?.connected || passphrase.length < 1}
          onClick={() => void run("restore", async () => {
            const r = await api.restoreBackupDrive({ passphrase });
            return `Latest Drive backup (${r.name}, ${r.files} files) downloaded, decrypted and staged. Restart the server to apply it; your current database is kept as a pre-restore snapshot.`;
          })}>{busy === "restore" ? "Restoring…" : "Restore latest"}</Button>
      </div>
      {files && files.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {files.map((f) => (
            <div key={f.id} className="flex flex-wrap items-center gap-2 text-[13px]">
              <span className="min-w-0 flex-1 truncate">{f.name} · {Math.round(f.size / 1024)} KB{f.createdTime ? ` · ${new Date(f.createdTime).toLocaleString()}` : ""}</span>
              <Button disabled={!!busy || passphrase.length < 1} onClick={() => void run("restore", async () => {
                const r = await api.restoreBackupDrive({ passphrase, fileId: f.id });
                return `Drive backup ${r.name} (${r.files} files) decrypted and staged. Restart the server to apply it.`;
              })}>Restore this</Button>
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-col gap-2 rounded-[16px] px-3.5 py-3" style={{ background: "var(--tg-secondary)" }}>
        <span className="text-[13.5px] font-semibold">Automatic backups {st?.autoEnabled ? `(on, every ${st.autoIntervalHours}h)` : "(off)"}</span>
        <span className="text-[13px] leading-snug" style={hint}>
          The server backs up on a timer without asking for your passphrase. To do that it keeps
          your backup key re-wrapped under the server's own master secret — so anyone who fully
          compromises this server could decrypt Drive backups. Manual backups never store that.
          Turning this off deletes the stored copy.
        </span>
        <label className="flex flex-col gap-1 text-[13px] font-medium">Every
          <Select value={String(interval)} onChange={(v) => setIntervalHours(Number(v))}
            options={[{ value: "6", label: "6 hours" }, { value: "12", label: "12 hours" }, { value: "24", label: "24 hours" }, { value: "168", label: "7 days" }]} /></label>
        <div className="flex flex-wrap gap-2">
          <Button disabled={!!busy || !st?.connected || passphrase.length < 1}
            onClick={() => void run("auto", async () => {
              await api.setBackupDriveAuto({ enabled: true, intervalHours: interval, passphrase });
              return `Automatic Drive backups on (every ${interval}h). First one runs within the hour if none is recent.`;
            })}>Turn on automatic</Button>
          {st?.autoEnabled && (
            <Button disabled={!!busy} onClick={() => void run("auto-off", async () => {
              await api.setBackupDriveAuto({ enabled: false });
              return "Automatic Drive backups off; the server-stored key copy was deleted.";
            })}>Turn off</Button>
          )}
        </div>
      </div>
      {msg && <span role="status" className="text-[13.5px] leading-snug" style={{ color: "var(--tg-fg-2)" }}>{msg}</span>}
      {error && <span role="alert" className="text-[13.5px] leading-snug" style={{ color: "var(--tg-danger)" }}>{error}</span>}
    </SectionCard>
  );
}
