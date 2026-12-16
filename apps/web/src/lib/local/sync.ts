/**
 * Standalone sync: Google Drive (appDataFolder snapshot) + Omni server
 * (vault-sync Markdown files) + one-time migration import from a server.
 * Both are optional; the app is fully usable with neither.
 *
 * Conflict rule (both transports): last-writer-wins per file/record, and the
 * losing version is kept as a visible conflict copy — never silently dropped.
 */
import { checksum, importVaultFiles, load, replaceState, save, snapshot, vaultFiles, type LocalState } from "./engine";

const b64encode = (s: string) => btoa(unescape(encodeURIComponent(s)));
const b64decode = (s: string) => decodeURIComponent(escape(atob(s)));

/* ---------- snapshot merge (Drive / file import) ---------- */
export function mergeSnapshot(remote: LocalState): { conflicts: string[] } {
  const local = load(); const conflicts: string[] = [];
  const byId = <T extends { id: string; updatedAt?: string }>(mine: T[], theirs: T[], label: (x: T) => string) => {
    for (const r of theirs) {
      const m = mine.find((x) => x.id === r.id);
      if (!m) mine.push(r);
      else if (JSON.stringify(m) !== JSON.stringify(r)) {
        conflicts.push(label(r));
        if ((r.updatedAt ?? "") > (m.updatedAt ?? "")) Object.assign(m, r);
      }
    }
  };
  byId(local.tasks, remote.tasks ?? [], (t) => `task: ${t.title}`);
  byId(local.notes, remote.notes ?? [], (n) => `note: ${n.path}`);
  for (const rp of remote.projects ?? []) {
    const mp = local.projects.find((p) => p.slug === rp.slug);
    if (!mp) local.projects.push(rp);
    else { for (const i of rp.ideas) if (!mp.ideas.some((x) => x.id === i.id)) mp.ideas.push(i);
           for (const v of rp.visits) if (!mp.visits.some((x) => x.id === v.id)) mp.visits.push(v); }
  }
  for (const rh of remote.habits ?? []) {
    const mh = local.habits.find((h) => h.id === rh.id || h.name === rh.name);
    if (!mh) local.habits.push(rh);
    else { for (const [d, v] of Object.entries(rh.days)) mh.days[d] = Math.max(mh.days[d] ?? 0, v);
           for (const [d, p] of Object.entries(rh.prayers)) mh.prayers[d] = { ...p, ...(mh.prayers[d] ?? {}) }; }
  }
  save(); return { conflicts };
}
export const exportSnapshotJson = () => JSON.stringify({ format: "omnicore-standalone", version: 1, exportedAt: new Date().toISOString(), state: snapshot() }, null, 2);
export function importSnapshotJson(text: string): { conflicts: string[] } {
  const parsed = JSON.parse(text) as { format?: string; state?: LocalState };
  if (parsed.format !== "omnicore-standalone" || !parsed.state) throw new Error("That file isn't an OmniCore standalone snapshot.");
  return mergeSnapshot(parsed.state);
}

/* ---------- Google Drive (drive.appdata, snapshot file) ---------- */
const DRIVE_FILE = "omnicore-standalone.json";
let driveToken = "";
declare global { interface Window { google?: { accounts: { oauth2: { initTokenClient(c: Record<string, unknown>): { requestAccessToken(): void } } } } } }
export async function connectDrive(clientId: string): Promise<void> {
  if (!clientId) throw new Error("Add your Google OAuth web client ID first (Settings → Standalone → Google Drive).");
  if (!window.google) await new Promise<void>((resolve, reject) => {
    const s = document.createElement("script"); s.src = "https://accounts.google.com/gsi/client";
    s.onload = () => resolve(); s.onerror = () => reject(new Error("Couldn't load Google sign-in. Check your connection."));
    document.head.appendChild(s);
  });
  driveToken = await new Promise<string>((resolve, reject) => {
    const client = window.google!.accounts.oauth2.initTokenClient({
      client_id: clientId, scope: "https://www.googleapis.com/auth/drive.appdata",
      callback: (r: { access_token?: string; error?: string }) => r.access_token ? resolve(r.access_token) : reject(new Error(r.error ?? "Google sign-in was cancelled.")),
    });
    client.requestAccessToken();
  });
}
const driveFetch = async (url: string, init: RequestInit = {}) => {
  if (!driveToken) throw new Error("Connect Google Drive first.");
  const res = await fetch(url, { ...init, headers: { authorization: `Bearer ${driveToken}`, ...(init.headers ?? {}) } });
  if (!res.ok) throw new Error(`Google Drive answered ${res.status}. ${res.status === 401 ? "Reconnect Drive." : "Try again."}`);
  return res;
};
export async function syncDrive(): Promise<{ conflicts: string[]; direction: string }> {
  const st = load();
  try {
    const list = await (await driveFetch(`https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=name='${DRIVE_FILE}'&fields=files(id,modifiedTime)`)).json() as { files: { id: string; modifiedTime: string }[] };
    const remote = list.files[0];
    let conflicts: string[] = []; let direction = "uploaded";
    if (remote && remote.modifiedTime !== st.sync.drive.remoteUpdatedAt) {
      const text = await (await driveFetch(`https://www.googleapis.com/drive/v3/files/${remote.id}?alt=media`)).text();
      conflicts = importSnapshotJson(text).conflicts; direction = "merged + uploaded";
    }
    const body = exportSnapshotJson();
    if (remote) {
      const meta = await (await driveFetch(`https://www.googleapis.com/upload/drive/v3/files/${remote.id}?uploadType=media&fields=id,modifiedTime`,
        { method: "PATCH", headers: { "content-type": "application/json" }, body })).json() as { modifiedTime: string };
      st.sync.drive.remoteUpdatedAt = meta.modifiedTime; st.sync.drive.fileId = remote.id;
    } else {
      const form = new FormData();
      form.append("metadata", new Blob([JSON.stringify({ name: DRIVE_FILE, parents: ["appDataFolder"] })], { type: "application/json" }));
      form.append("file", new Blob([body], { type: "application/json" }));
      const meta = await (await driveFetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime", { method: "POST", body: form })).json() as { id: string; modifiedTime: string };
      st.sync.drive.remoteUpdatedAt = meta.modifiedTime; st.sync.drive.fileId = meta.id;
    }
    st.sync.drive.lastSyncAt = new Date().toISOString(); st.sync.drive.lastError = null; save();
    return { conflicts, direction };
  } catch (e) { st.sync.drive.lastError = e instanceof Error ? e.message : String(e); save(); throw e; }
}

/* ---------- Omni server sync + migration (vault-sync Markdown) ---------- */
export interface ServerSyncConfig { url: string; token: string }
const serverFetch = async (cfg: ServerSyncConfig, path: string, init: RequestInit = {}) => {
  const res = await fetch(`${cfg.url.replace(/\/+$/, "")}/api${path}`, { ...init,
    headers: { "x-omnicore": "1", authorization: `Bearer ${cfg.token}`, ...(init.body ? { "content-type": "application/json" } : {}) } })
    .catch(() => { throw new Error(`Couldn't reach the Omni server at ${cfg.url}.`); });
  if (!res.ok) throw new Error(`Omni server answered ${res.status}${res.status === 401 ? " — check the token" : ""}.`);
  return res.json() as Promise<never>;
};
/** One-time migration: pull the whole server vault into standalone mode. */
export async function importFromServer(cfg: ServerSyncConfig) {
  const list = await serverFetch(cfg, "/vault-sync/list") as { files: { path: string }[] };
  const files: { path: string; content: string }[] = [];
  for (const f of list.files) {
    const got = await serverFetch(cfg, `/vault-sync/file?path=${encodeURIComponent(f.path)}`) as { contentBase64: string };
    files.push({ path: f.path, content: b64decode(got.contentBase64) });
  }
  const result = importVaultFiles(files);
  const st = load(); st.sync.server.lastSyncAt = new Date().toISOString(); st.sync.server.lastError = null;
  st.sync.server.hashes = Object.fromEntries(vaultFiles().map((f) => [f.path, checksum(f.content)])); save();
  return result;
}
/** Two-way sync with the server vault; diverged files keep a conflict copy. */
export async function syncServer(cfg: ServerSyncConfig): Promise<{ pushed: number; pulled: number; conflicts: string[] }> {
  const st = load();
  try {
    const list = await serverFetch(cfg, "/vault-sync/list") as { files: { path: string; hash: string }[] };
    const remote = new Map(list.files.map((f) => [f.path, f.hash]));
    const localFiles = vaultFiles(); const conflicts: string[] = []; let pushed = 0, pulled = 0;
    const pull: { path: string; content: string }[] = [];
    for (const f of localFiles) {
      const localHash = checksum(f.content); const base = st.sync.server.hashes[f.path];
      const remoteHash = remote.get(f.path);
      const localChanged = base !== localHash; const remoteChanged = remoteHash != null && base !== remoteHash && remoteHash !== localHash;
      if (remoteChanged && localChanged) {
        conflicts.push(f.path);
        const got = await serverFetch(cfg, `/vault-sync/file?path=${encodeURIComponent(f.path)}`) as { contentBase64: string };
        pull.push({ path: f.path.replace(/\.md$/, `.conflict-${st.deviceId.slice(4, 8)}.md`), content: b64decode(got.contentBase64) });
      } else if (remoteChanged) {
        const got = await serverFetch(cfg, `/vault-sync/file?path=${encodeURIComponent(f.path)}`) as { contentBase64: string };
        pull.push({ path: f.path, content: b64decode(got.contentBase64) }); pulled++;
      } else if (localChanged || remoteHash == null) {
        await serverFetch(cfg, "/vault-sync/file", { method: "PUT", body: JSON.stringify({ path: f.path, contentBase64: b64encode(f.content), baseHash: remoteHash ?? null }) });
        pushed++;
      }
      remote.delete(f.path);
    }
    for (const path of remote.keys()) { // new on server only
      const got = await serverFetch(cfg, `/vault-sync/file?path=${encodeURIComponent(path)}`) as { contentBase64: string };
      pull.push({ path, content: b64decode(got.contentBase64) }); pulled++;
    }
    if (pull.length) importVaultFiles(pull);
    st.sync.server.hashes = Object.fromEntries(vaultFiles().map((f) => [f.path, checksum(f.content)]));
    st.sync.server.lastSyncAt = new Date().toISOString(); st.sync.server.lastError = null; save();
    return { pushed, pulled, conflicts };
  } catch (e) { st.sync.server.lastError = e instanceof Error ? e.message : String(e); save(); throw e; }
}
export { replaceState };
