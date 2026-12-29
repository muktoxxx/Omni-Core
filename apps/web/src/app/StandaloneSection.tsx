import { useState } from "react";
import { refreshAll, saveBlob } from "../lib/api";
import { load, save, setStandaloneMode, standaloneMode } from "../lib/local/engine";
import { connectDrive, exportSnapshotJson, importFromServer, importSnapshotJson, syncDrive, syncServer } from "../lib/local/sync";
import { useToast } from "./ui";
import { Button, Card } from "./ui";

const input = "min-h-11 w-full rounded-[16px] border border-line bg-raised px-3 py-2 text-[16px] text-fg outline-none focus:border-accent";
const noMangle = { autoComplete: "off", autoCapitalize: "none", autoCorrect: "off", spellCheck: false } as const;
const label = "text-[14px] font-semibold";
const hint = "m-0 text-[13.5px] leading-snug text-muted";
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "never");

/** Standalone (local-first) mode: sync, migration, AI endpoint, model info. */
export function StandaloneSection() {
  const toast = useToast();
  const st = load();
  const [busy, setBusy] = useState("");
  const [serverUrl, setServerUrl] = useState(() => localStorage.getItem("oc-sync-server") ?? "");
  const [serverToken, setServerToken] = useState("");
  const [driveClientId, setDriveClientId] = useState(() => localStorage.getItem("oc-drive-client") ?? "");
  const [aiUrl, setAiUrl] = useState(st.ai.baseUrl);
  const [aiModel, setAiModel] = useState(st.ai.model);
  const [aiKey, setAiKey] = useState(st.ai.apiKey);
  const standalone = standaloneMode();

  const run = async (name: string, fn: () => Promise<string>) => {
    setBusy(name);
    try { toast.show({ text: await fn() }); await refreshAll(); }
    catch (e) { toast.show({ text: e instanceof Error ? e.message : "That didn't work." }); }
    finally { setBusy(""); }
  };
  const cfg = () => { localStorage.setItem("oc-sync-server", serverUrl); return { url: serverUrl.trim(), token: serverToken.trim() }; };

  return (
    <section aria-label="Standalone" className="flex min-w-0 flex-col gap-2">
      <h2 className="m-0 px-1 text-[12px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--tg-hint)" }}>Standalone (on this device)</h2>
      <Card>
        <div className="flex flex-col gap-3 px-4 py-4">
          <p className={hint}>
            {standalone
              ? "Standalone is ON: tasks, notes, habits, reminders and health live on this device and work fully offline. A server is only needed for Telegram control and optional sync."
              : "Standalone keeps everything on this device, fully offline. Turn it on to use OmniCore without a server; you can import your server vault below and keep syncing both ways."}
          </p>
          <Button tone={standalone ? "plain" : "accent"} onClick={() => { setStandaloneMode(!standalone); toast.show({ text: standalone ? "Standalone off — back to server sign-in." : "Standalone on. Reloading…" }); setTimeout(() => location.reload(), 600); }}>
            {standalone ? "Turn standalone off (use server)" : "Turn standalone on"}
          </Button>

          <h3 className={label}>Import / sync with your Omni server</h3>
          <p className={hint}>Migration pulls your server vault (projects, tasks, notes) plus habits, health and settings onto this device, including doing/blocked/cancelled tasks, inquiries and contact details. Keys and secrets never migrate — re-enter them here if needed. Use a <strong>full</strong> API token (or the main token) here: a read-only token cannot export the vault, habits or health, so migration/sync with one will be refused. Sync is two-way Markdown; if both sides changed the same file, the server copy is kept as a visible conflict copy instead of being overwritten. Check the import counts below after migrating — they are your proof of what arrived. Last server sync: {when(st.sync.server.lastSyncAt)}{st.sync.server.lastError ? ` · last error: ${st.sync.server.lastError}` : ""}</p>
          <label className={label} htmlFor="sync-server">Server address</label>
          <input id="sync-server" name="sync-server" type="text" inputMode="url" {...noMangle} className={input} placeholder="https://workspace.example.org" value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} />
          <label className={label} htmlFor="sync-token">API token</label>
          <input id="sync-token" name="sync-token" className={input} type="password" {...noMangle} placeholder="Token from your server" value={serverToken} onChange={(e) => setServerToken(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button disabled={!!busy || !serverUrl || !serverToken} onClick={() => void run("import", async () => {
              const r = await importFromServer(cfg());
              return `Imported from server: ${r.tasks} tasks, ${r.notes} notes, ${r.projects} projects, ${r.habits} habits (${r.habitDays} habit days), ${r.healthDays} health days, ${r.settings} settings${r.conflicts.length ? ` (${r.conflicts.length} conflicts kept newest)` : ""}.`;
            })}>{busy === "import" ? "Importing…" : "Import from server"}</Button>
            <Button disabled={!!busy || !serverUrl || !serverToken} onClick={() => void run("server-sync", async () => {
              const r = await syncServer(cfg());
              return `Server sync done: ${r.pushed} pushed, ${r.pulled} pulled${r.conflicts.length ? `, conflicts kept as copies: ${r.conflicts.join(", ")}` : ""}.`;
            })}>{busy === "server-sync" ? "Syncing…" : "Sync with server now"}</Button>
          </div>

          <h3 className={label}>Google Drive sync (snapshot)</h3>
          <p className={hint}>Stores one snapshot in Drive's private app folder (only OmniCore can see it) and merges it on each sync — newest wins per item, conflicts are reported. This snapshot is <strong>not encrypted</strong> and includes contact phone numbers, exact locations and health — it is not the encrypted Drive backup in Settings. Needs your Google OAuth web client ID (the one from your Drive backup setup). Last Drive sync: {when(st.sync.drive.lastSyncAt)}{st.sync.drive.lastError ? ` · last error: ${st.sync.drive.lastError}` : ""}</p>
          <label className={label} htmlFor="drive-client">Google OAuth web client ID</label>
          <input id="drive-client" name="drive-client" type="text" {...noMangle} className={input} placeholder="…apps.googleusercontent.com" value={driveClientId} onChange={(e) => setDriveClientId(e.target.value)} />
          <Button disabled={!!busy || !driveClientId} onClick={() => void run("drive", async () => {
            localStorage.setItem("oc-drive-client", driveClientId.trim());
            await connectDrive(driveClientId.trim());
            const r = await syncDrive();
            return `Drive sync ${r.direction}${r.conflicts.length ? `; conflicts kept as conflict copies under notes/conflicts (your version stays live where neither side was newer): ${r.conflicts.join(", ")}` : ""}.`;
          })}>{busy === "drive" ? "Syncing Drive…" : "Connect & sync Drive"}</Button>

          <h3 className={label}>Snapshot file</h3>
          <p className={hint}>The snapshot is <strong>not encrypted</strong> and contains tasks, notes, contact phone numbers, exact locations and health. Keep it private — anyone with the file can read all of it.</p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void run("export", async () => { await saveBlob(new Blob([exportSnapshotJson()], { type: "application/json" }), "omnicore-standalone.json"); return "Snapshot saved. Keep it private — it contains tasks, notes, contact phone numbers, exact locations and health, unencrypted."; })}>Export snapshot</Button>
            <label className="inline-flex min-h-11 cursor-pointer items-center rounded-[18px] px-4 text-[15px] font-medium" style={{ background: "var(--tg-chip)" }}>
              Import snapshot
              <input type="file" accept="application/json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (!f) return;
                void run("snap-import", async () => { const r = importSnapshotJson(await f.text()); return `Snapshot merged${r.conflicts.length ? `; conflicts kept as conflict copies under notes/conflicts (your version stays live where neither side was newer): ${r.conflicts.join(", ")}` : ""}.`; }); }} />
            </label>
          </div>

          <h3 className={label}>AI (optional)</h3>
          <p className={hint}>Point this at any Ollama-compatible endpoint — Ollama, LM Studio or llama.cpp server on your home network or server (they all speak the same /v1 API). Quick-add parsing works without AI. On-device model: a native llama.cpp build with a downloadable Qwen2.5-1.5B model (~1.1 GB, Apache-2.0) is the planned next phase; it will be slower and hotter than a server model and is not bundled yet — no model download is faked here.</p>
          <label className={label} htmlFor="ai-url">Endpoint address</label>
          <input id="ai-url" name="ai-url" type="text" inputMode="url" {...noMangle} className={input} placeholder="http://192.168.1.10:11434" value={aiUrl} onChange={(e) => setAiUrl(e.target.value)} />
          <label className={label} htmlFor="ai-model">Model</label>
          <input id="ai-model" name="ai-model" type="text" {...noMangle} className={input} placeholder="llama3.2:3b" value={aiModel} onChange={(e) => setAiModel(e.target.value)} />
          <label className={label} htmlFor="ai-key">API key (only if your endpoint needs one)</label>
          <input id="ai-key" name="ai-key" className={input} type="password" {...noMangle} value={aiKey} onChange={(e) => setAiKey(e.target.value)} />
          <Button onClick={() => { const s = load(); s.ai = { baseUrl: aiUrl.trim(), model: aiModel.trim(), apiKey: aiKey.trim() }; save(); toast.show({ text: aiUrl && aiModel ? "AI endpoint saved on this device." : "AI endpoint cleared. Built-in parser still works." }); void refreshAll(); }}>Save AI endpoint</Button>
        </div>
      </Card>
    </section>
  );
}
