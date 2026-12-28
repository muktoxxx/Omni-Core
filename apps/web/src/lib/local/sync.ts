/**
 * Standalone sync: Google Drive (appDataFolder snapshot) + Omni server
 * (vault-sync Markdown files) + one-time migration import from a server.
 * Both are optional; the app is fully usable with neither.
 *
 * Conflict rule (both transports): last-writer-wins per file/record, and the
 * losing version is kept as a visible conflict copy note under
 * notes/conflicts/ — never silently dropped, never merged back into a
 * project. Deletions travel as tombstones (snapshot) and, for server sync,
 * a tombstoned file is never pulled back (the server has no delete endpoint,
 * so the server copy stays but this device won't resurrect it).
 * Server base hashes are SHA-256 hex, identical to the server's vault-sync
 * hashes; a legacy/non-SHA base is treated as "unknown" (divergence becomes
 * a conflict copy instead of an overwrite).
 */
import { addConflictNote, checksum, importVaultFiles, inferProjectArea, isSha256, load, parseProjectArea, removeTombstone, replaceState, save, snapshot, tombstoneFor, vaultFiles, type LocalState, type Tombstone } from "./engine";

const b64encode = (s: string) => btoa(unescape(encodeURIComponent(s)));
const b64decode = (s: string) => decodeURIComponent(escape(atob(s)));

/* ---------- snapshot merge (Drive / file import) ---------- */
export function mergeSnapshot(remote: LocalState): { conflicts: string[] } {
  const local = load(); const conflicts: string[] = [];
  if (!remote || typeof remote !== "object") throw new Error("That snapshot isn't a usable OmniCore standalone state.");
  // Tombstones first: union them, then let them delete/block records.
  for (const rt of remote.tombstones ?? []) {
    const mine = local.tombstones.find((x) => x.kind === rt.kind && x.id === rt.id);
    if (!mine) local.tombstones.push(rt);
    else if (rt.deletedAt > mine.deletedAt) Object.assign(mine, rt);
  }
  const dead = (kind: Tombstone["kind"], id: string, updatedAt?: string) => !!tombstoneFor(kind, { id }, updatedAt);
  local.tasks = local.tasks.filter((t) => !dead("task", t.id, t.updatedAt));
  local.notes = local.notes.filter((n) => !dead("note", n.id, n.updatedAt));
  local.habits = local.habits.filter((h) => !dead("habit", h.id));
  local.projects = local.projects.filter((p) => !dead("project", p.id) && !tombstoneFor("project", { slug: p.slug }));
  for (const p of local.projects) {
    p.ideas = p.ideas.filter((i) => !dead("idea", i.id));
    p.visits = p.visits.filter((v) => !dead("visit", v.id));
  }
  const byId = <T extends { id: string; updatedAt?: string }>(mine: T[], theirs: T[], kind: "task" | "note",
      label: (x: T) => string, loserText: (x: T) => string) => {
    for (const r of theirs ?? []) {
      if (dead(kind, r.id, r.updatedAt)) continue; // deleted here (or there) at least as recently
      removeTombstone(kind, r.id); // a strictly newer remote copy resurrects deliberately
      const m = mine.find((x) => x.id === r.id);
      if (!m) mine.push(r);
      else if (JSON.stringify(m) !== JSON.stringify(r)) {
        conflicts.push(label(r));
        const remoteWins = (r.updatedAt ?? "") > (m.updatedAt ?? "");
        addConflictNote(`${kind}-${r.id}.md`, loserText(remoteWins ? m : r), `Conflict copy: ${label(r)}`);
        if (remoteWins) Object.assign(m, r);
      }
    }
  };
  byId(local.tasks, remote.tasks ?? [], "task", (t) => `task: ${t.title}`,
    (t) => `# Conflict copy: ${t.title}\n\nThis version lost a sync merge and was kept here instead of being dropped.\n\n\`\`\`json\n${JSON.stringify(t, null, 2)}\n\`\`\`\n`);
  byId(local.notes, remote.notes ?? [], "note", (n) => `note: ${n.path}`, (n) => n.content);
  for (const rp of remote.projects ?? []) {
    if (dead("project", rp.id) || tombstoneFor("project", { slug: rp.slug })) continue;
    removeTombstone("project", rp.id);
    const mp = local.projects.find((p) => p.slug === rp.slug);
    if (!mp) { if (!parseProjectArea(rp.area)) rp.area = inferProjectArea(rp.title ?? "", rp.slug); local.projects.push(rp); }
    else {
      // Section merge: the newer explicit move wins. A remote snapshot
      // from before areas existed carries no area/timestamp and must not
      // reset a section chosen here; a local legacy project adopts the
      // remote area when only the remote side has one.
      const remoteArea = parseProjectArea(rp.area);
      const localArea = parseProjectArea(mp.area);
      if (remoteArea && (!localArea || (rp.areaUpdatedAt ?? "") > (mp.areaUpdatedAt ?? ""))) {
        mp.area = remoteArea; mp.areaUpdatedAt = rp.areaUpdatedAt ?? mp.areaUpdatedAt ?? null;
      } else if (!localArea) mp.area = inferProjectArea(mp.title ?? "", mp.slug);
      // Work info merge: newer explicit save wins; legacy snapshot with
      // no timestamp/values never resets local Work type / Quote No.
      if ((rp.workInfoUpdatedAt && rp.workInfoUpdatedAt > (mp.workInfoUpdatedAt ?? "")) ||
          (!rp.workInfoUpdatedAt && (rp.workType || rp.quoteNo) && !mp.workType && !mp.quoteNo)) {
        mp.workType = rp.workType ?? null; mp.quoteNo = rp.quoteNo ?? null;
        mp.workInfoUpdatedAt = rp.workInfoUpdatedAt ?? mp.workInfoUpdatedAt ?? null;
      }
      for (const i of rp.ideas ?? []) {
        if (dead("idea", i.id)) continue;
        const mi = mp.ideas.find((x) => x.id === i.id);
        if (!mi) mp.ideas.push(i);
        else if (JSON.stringify(mi) !== JSON.stringify(i)) {
          conflicts.push(`idea: ${i.text}`);
          addConflictNote(`idea-${i.id}.md`, `# Conflict copy: idea\n\n${i.text}${i.topic ? `\n\nTopic: ${i.topic}` : ""}\n`, `Conflict copy: idea ${i.text}`);
        }
      }
      for (const v of rp.visits ?? []) {
        if (dead("visit", v.id)) continue;
        const mv = mp.visits.find((x) => x.id === v.id);
        if (!mv) mp.visits.push(v);
        else if (JSON.stringify(mv) !== JSON.stringify(v)) {
          conflicts.push(`visit: ${v.site} ${v.date}`);
          addConflictNote(`visit-${v.id}.md`, `# Conflict copy: visit ${v.site} ${v.date}\n\n\`\`\`json\n${JSON.stringify(v, null, 2)}\n\`\`\`\n`, `Conflict copy: visit ${v.site}`);
        }
      }
    }
  }
  for (const rh of remote.habits ?? []) {
    if (dead("habit", rh.id)) continue;
    const mh = local.habits.find((h) => h.id === rh.id || h.name === rh.name);
    if (!mh) local.habits.push(rh);
    else { for (const [d, v] of Object.entries(rh.days ?? {})) mh.days[d] = Math.max(mh.days[d] ?? 0, v);
           for (const [d, p] of Object.entries(rh.prayers ?? {})) mh.prayers[d] = { ...p, ...(mh.prayers[d] ?? {}) }; }
  }
  for (const [id, rec] of Object.entries(remote.ink ?? {}))
    if (!local.ink[id] || rec.updatedAt > local.ink[id]!.updatedAt) local.ink[id] = rec;
  for (const [key, rec] of Object.entries(remote.attachments ?? {}))
    if (!local.attachments[key] || rec.updatedAt > local.attachments[key]!.updatedAt) local.attachments[key] = rec;
  for (const [taskId, plan] of Object.entries(remote.plans ?? {}))
    if (!local.plans[taskId] || plan.updatedAt > local.plans[taskId]!.updatedAt) local.plans[taskId] = plan;
  save(); return { conflicts };
}
export const exportSnapshotJson = () => JSON.stringify({ format: "omnicore-standalone", version: 1, exportedAt: new Date().toISOString(), state: snapshot() }, null, 2);
export function importSnapshotJson(text: string): { conflicts: string[] } {
  const parsed = JSON.parse(text) as { format?: string; state?: LocalState };
  if (parsed.format !== "omnicore-standalone" || !parsed.state) throw new Error("That file isn't an OmniCore standalone snapshot.");
  if (parsed.state.ai) parsed.state.ai.apiKey = ""; // snapshots never carry a key; ignore one if present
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

/* ---------- standalone migration merge (habits/health/settings) ---------- */
export interface MigrationData {
  habits?: { id: string; name: string; template: string | null; config?: Record<string, unknown>; createdAt?: string;
    days?: Record<string, number>; prayers?: Record<string, Record<string, boolean>>; qadaCleared?: Record<string, number> }[];
  health?: { day: string; source?: string; updatedAt?: string; [k: string]: unknown }[];
  prefs?: Record<string, unknown>; settings?: Record<string, string>;
  notifications?: Record<string, unknown>;
  ai?: { baseUrl?: string; model?: string; [k: string]: unknown };
  drive?: { clientId?: string; [k: string]: unknown };
}
export interface MigrationCounts { habits: number; habitDays: number; healthDays: number; settings: number }
/**
 * Merge a server migration export into standalone state. Idempotent and
 * anchor-based: habits match by server id (then name+template), days/prayers/
 * qada only ever raise, health fills gaps (newer server row wins per day),
 * settings apply only where the device still holds the default or the last
 * imported value — a local edit after migration is never silently reverted.
 * Secrets are refused even if a server sent them.
 */
export function mergeMigration(data: MigrationData): MigrationCounts {
  const st = load(); const counts: MigrationCounts = { habits: 0, habitDays: 0, healthDays: 0, settings: 0 };
  for (const rh of data.habits ?? []) {
    if (!rh?.id || !rh.name) continue;
    let mh = st.habits.find((h) => h.id === rh.id)
      ?? st.habits.find((h) => h.name === rh.name && (h.template ?? null) === (rh.template ?? null));
    if (!mh) {
      mh = { id: rh.id, name: rh.name, template: (rh.template as never) ?? null,
        config: { ...((rh.config ?? {}) as object) } as never, days: {}, prayers: {}, qadaCleared: {},
        createdAt: rh.createdAt ?? new Date().toISOString() };
      st.habits.push(mh); counts.habits++;
    } else {
      // Fill config gaps only; local config choices win.
      for (const [k, v] of Object.entries(rh.config ?? {}))
        if ((mh.config as Record<string, unknown>)[k] === undefined) (mh.config as Record<string, unknown>)[k] = v;
    }
    for (const [d, v] of Object.entries(rh.days ?? {}))
      if (typeof v === "number" && v > (mh.days[d] ?? 0)) { mh.days[d] = v; counts.habitDays++; }
    for (const [d, marks] of Object.entries(rh.prayers ?? {})) {
      mh.prayers[d] ??= {};
      for (const [k, v] of Object.entries(marks ?? {}))
        if (v && !(mh.prayers[d] as Record<string, boolean>)[k]) {
          (mh.prayers[d] as Record<string, boolean>)[k] = true; counts.habitDays++;
        }
    }
    for (const [k, v] of Object.entries(rh.qadaCleared ?? {}))
      if (typeof v === "number" && v > ((mh.qadaCleared as Record<string, number>)[k] ?? 0))
        (mh.qadaCleared as Record<string, number>)[k] = v;
  }
  for (const rd of data.health ?? []) {
    if (!rd?.day) continue;
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rd)) if (v !== null && v !== undefined) clean[k] = v;
    const mine = st.health.find((x) => x.day === rd.day);
    if (!mine) { st.health.push({ source: "server", updatedAt: new Date().toISOString(), ...clean } as never); counts.healthDays++; }
    else if (String(rd.updatedAt ?? "") > String(mine.updatedAt ?? "")) {
      let changed = false;
      for (const [k, v] of Object.entries(clean)) if (JSON.stringify(mine[k]) !== JSON.stringify(v)) { mine[k] = v; changed = true; }
      if (changed) counts.healthDays++;
    } else {
      let changed = false;
      for (const [k, v] of Object.entries(clean)) if (mine[k] === undefined) { mine[k] = v; changed = true; }
      if (changed) counts.healthDays++;
    }
  }
  st.health.sort((a, b) => b.day.localeCompare(a.day));
  // Settings + prefs: server camelCase keys; standalone keeps a few uppercase
  // keys plus prefs. Anchor = last imported value per key.
  const imported = st.sync.server.importedSettings ??= {};
  const defaults: Record<string, string> = { name: "", theme: "auto", accent: "blue", startScreen: "today",
    weekStart: "sun", timeFormat: "24h", timezone: "", quietHours: "23:00-07:00", everyOverdue: "30" };
  const current = (key: string): string => {
    if (key === "timezone") return st.settings.TIMEZONE ?? "";
    if (key === "quietHours") return st.settings.QUIET_HOURS ?? "";
    if (key === "everyOverdue") return st.settings.NAG_INTERVAL_MINUTES ?? "30";
    if (key in st.prefs) return String((st.prefs as unknown as Record<string, unknown>)[key] ?? "");
    return st.settings[key] ?? "";
  };
  const apply = (key: string, value: string) => {
    if (key === "timezone") st.settings.TIMEZONE = value;
    else if (key === "quietHours") st.settings.QUIET_HOURS = value;
    else if (key === "everyOverdue") st.settings.NAG_INTERVAL_MINUTES = value;
    else if (key === "name") { st.prefs.name = value; st.settings.NAME = value; }
    else if (["theme", "accent", "startScreen", "weekStart", "timeFormat"].includes(key))
      (st.prefs as unknown as Record<string, unknown>)[key] = value;
    st.settings[key] = value;
  };
  const secretKey = /(key|token|secret|password|credential)/i;
  for (const [key, raw] of Object.entries(data.settings ?? {})) {
    if (secretKey.test(key) || typeof raw !== "string") continue;
    const cur = current(key);
    if (cur === raw) { imported[key] = raw; continue; }
    if (cur === (defaults[key] ?? "") || cur === imported[key] || (key === "timezone" && imported[key] === undefined)) { apply(key, raw); imported[key] = raw; counts.settings++; }
  }
  const paused = data.prefs?.pausedUntil;
  if (typeof paused === "string" && paused > new Date().toISOString() && !st.prefs.pausedUntil) {
    st.prefs.pausedUntil = paused; counts.settings++;
  }
  // Non-secret AI/Drive config: fill only when the device has none. Any
  // apiKey/clientSecret a server might send is ignored by construction.
  if (data.ai?.baseUrl && !st.ai.baseUrl) { st.ai.baseUrl = String(data.ai.baseUrl); counts.settings++; }
  if (data.ai?.model && !st.ai.model) { st.ai.model = String(data.ai.model); counts.settings++; }
  if (data.drive?.clientId && typeof localStorage !== "undefined" && !localStorage.getItem("oc-drive-client"))
    try { localStorage.setItem("oc-drive-client", String(data.drive.clientId)); } catch { /* storage full/blocked */ }
  save(); return counts;
}

/** One-time migration: pull the whole server vault into standalone mode. */
export async function importFromServer(cfg: ServerSyncConfig) {
  const list = await serverFetch(cfg, "/vault-sync/list") as { files: { path: string; hash: string }[] };
  const files: { path: string; content: string }[] = [];
  for (const f of list.files) {
    const got = await serverFetch(cfg, `/vault-sync/file?path=${encodeURIComponent(f.path)}`) as { contentBase64: string };
    files.push({ path: f.path, content: b64decode(got.contentBase64) });
  }
  const result = importVaultFiles(files);
  // Habits/health/settings ride along. New servers expose one export read;
  // older servers fall back to the existing views (recent habit days only).
  let migration: MigrationCounts = { habits: 0, habitDays: 0, healthDays: 0, settings: 0 };
  try {
    migration = mergeMigration(await serverFetch(cfg, "/migration/export") as MigrationData);
  } catch {
    const [habits, health, prefs, settings] = await Promise.all([
      serverFetch(cfg, "/habits").catch(() => ({ habits: [] })) as Promise<{ habits: Record<string, unknown>[] }>,
      serverFetch(cfg, "/health").catch(() => ({ health: { days: [] } })) as Promise<{ health: { days: Record<string, unknown>[] } }>,
      serverFetch(cfg, "/prefs").catch(() => ({})) as Promise<Record<string, unknown>>,
      serverFetch(cfg, "/settings").catch(() => ({ groups: [] })) as Promise<{ groups: { items: { key: string; value: string }[] }[] }>,
    ]);
    const flat: Record<string, string> = {};
    for (const g of settings.groups ?? []) for (const i of g.items ?? []) flat[i.key] = i.value;
    migration = mergeMigration({
      habits: (habits.habits ?? []).map((h) => ({ id: String(h.id), name: String(h.name),
        template: (h.template as string | null) ?? null, config: h.config as Record<string, unknown>,
        createdAt: h.createdAt as string,
        days: Object.fromEntries(((h.last7 as { date: string; value: number }[]) ?? []).filter((d) => d.value > 0).map((d) => [d.date, d.value])) })),
      health: (health.health?.days ?? []) as never, prefs, settings: flat,
    });
  }
  const st = load(); st.sync.server.lastSyncAt = new Date().toISOString(); st.sync.server.lastError = null;
  // Base = the server's SHA-256 per file, so the next sync can tell who moved.
  st.sync.server.hashes = Object.fromEntries(list.files.filter((f) => isSha256(f.hash)).map((f) => [f.path, f.hash]));
  save();
  return { ...result, ...migration };
}
/** Two-way sync with the server vault; diverged files keep a conflict copy note. */
export async function syncServer(cfg: ServerSyncConfig): Promise<{ pushed: number; pulled: number; conflicts: string[] }> {
  const st = load();
  try {
    const list = await serverFetch(cfg, "/vault-sync/list") as { files: { path: string; hash: string }[] };
    const remote = new Map(list.files.map((f) => [f.path, f.hash]));
    const localFiles = vaultFiles(); const conflicts: string[] = []; let pushed = 0, pulled = 0;
    const pull: { path: string; content: string }[] = [];
    const nextBase: Record<string, string> = {};
    const fetchFile = async (path: string) =>
      b64decode((await serverFetch(cfg, `/vault-sync/file?path=${encodeURIComponent(path)}`) as { contentBase64: string }).contentBase64);
    const pushFile = async (path: string, content: string, baseHash: string | null) => {
      await serverFetch(cfg, "/vault-sync/file", { method: "PUT", body: JSON.stringify({ path, contentBase64: b64encode(content), baseHash }) });
      pushed++;
    };
    for (const f of localFiles) {
      const localHash = checksum(f.content); // SHA-256 hex, same as the server's
      const rawBase = st.sync.server.hashes[f.path];
      const base = isSha256(rawBase) ? rawBase : undefined; // legacy hash = unknown base
      const remoteHash = remote.get(f.path);
      remote.delete(f.path);
      if (remoteHash === localHash) { nextBase[f.path] = localHash; continue; } // identical (or both absent handled below)
      const localChanged = base !== undefined && base !== localHash;
      const remoteChanged = remoteHash !== undefined && base !== undefined && base !== remoteHash;
      if (remoteHash !== undefined && (base === undefined || (localChanged && remoteChanged))) {
        // Diverged (or no trustworthy base): keep the server version as a
        // conflict copy NOTE (never merged into the project), then push local.
        conflicts.push(f.path);
        addConflictNote(f.path, await fetchFile(f.path), `Conflict copy: ${f.path}`);
        await pushFile(f.path, f.content, remoteHash);
        nextBase[f.path] = localHash;
      } else if (remoteChanged) {
        pull.push({ path: f.path, content: await fetchFile(f.path) }); pulled++;
        nextBase[f.path] = remoteHash!;
      } else if (localChanged || remoteHash === undefined) {
        await pushFile(f.path, f.content, remoteHash ?? null);
        nextBase[f.path] = localHash;
      } else nextBase[f.path] = localHash;
    }
    for (const [path, remoteHash] of remote) { // new on server only
      if (tombstoneFor("note", { path }) || tombstoneFor("project", { path })) {
        nextBase[path] = remoteHash; // deleted here: remember the base, don't resurrect
        continue;
      }
      pull.push({ path, content: await fetchFile(path) }); pulled++;
      nextBase[path] = remoteHash;
    }
    if (pull.length) importVaultFiles(pull);
    st.sync.server.hashes = nextBase;
    st.sync.server.lastSyncAt = new Date().toISOString(); st.sync.server.lastError = null; save();
    return { pushed, pulled, conflicts };
  } catch (e) { st.sync.server.lastError = e instanceof Error ? e.message : String(e); save(); throw e; }
}
export { replaceState };
