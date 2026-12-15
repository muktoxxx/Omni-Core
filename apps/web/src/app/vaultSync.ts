/**
 * Vault sync wiring: the Android folder bridge (SAF, see VaultSyncPlugin.java)
 * and the server API as adapters for the engine in lib/vaultSync.ts, plus the
 * remembered sync state and the status Settings shows.
 *
 * State lives in localStorage, keyed to (server, folder): pointing the app at
 * a different server or a different folder starts from an empty base, which
 * the engine treats safely (identical files adopt, differing files become
 * conflict copies, nothing is overwritten blind).
 */
import { registerPlugin } from "@capacitor/core";
import { api, refreshAll, serverUrl } from "../lib/api";
import { runSync, type LocalVault, type RemoteVault, type SyncFileMeta, type SyncReport } from "../lib/vaultSync";
import { isNative } from "./native";

interface VaultFolderPlugin {
  pickFolder(): Promise<{ uri: string; name: string }>;
  getFolder(): Promise<{ uri: string; name: string; granted: boolean }>;
  clearFolder(): Promise<void>;
  listFiles(): Promise<{ files: SyncFileMeta[]; skipped: string[] }>;
  readFile(opts: { path: string }): Promise<{ dataBase64: string }>;
  writeFile(opts: { path: string; dataBase64: string }): Promise<void>;
}
const VaultFolder = registerPlugin<VaultFolderPlugin>("VaultSync");

export interface VaultSyncStatus {
  folderName: string | null;
  folderUri: string | null;
  granted: boolean;
  lastSyncAt: string | null;
  /** Plain-words summary of the last run, e.g. "3 up, 1 down, 1 conflict copy". */
  lastSummary: string | null;
  lastReport: SyncReport | null;
  syncing: boolean;
  error: string | null;
}

const STATE_KEY = "oc-vault-sync-v1";
interface StoredState {
  server: string;
  folderUri: string;
  files: Record<string, string>;
  lastSyncAt: string | null;
  lastSummary: string | null;
  lastReport: SyncReport | null;
}

function loadStored(): StoredState | null {
  try {
    const raw = localStorage.getItem(STATE_KEY);
    return raw ? (JSON.parse(raw) as StoredState) : null;
  } catch {
    return null;
  }
}
function saveStored(s: StoredState) {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(s));
  } catch {
    /* storage full/unavailable: next sync re-plans from an empty base, safely */
  }
}

let status: VaultSyncStatus = {
  folderName: null, folderUri: null, granted: false,
  lastSyncAt: loadStored()?.lastSyncAt ?? null,
  lastSummary: loadStored()?.lastSummary ?? null,
  lastReport: loadStored()?.lastReport ?? null,
  syncing: false, error: null,
};
const listeners = new Set<(s: VaultSyncStatus) => void>();
function setStatus(patch: Partial<VaultSyncStatus>) {
  status = { ...status, ...patch };
  for (const fn of listeners) fn(status);
}
export function vaultSyncStatus(): VaultSyncStatus {
  return status;
}
export function onVaultSyncStatus(fn: (s: VaultSyncStatus) => void): () => void {
  listeners.add(fn);
  fn(status);
  return () => listeners.delete(fn);
}

/** Refresh folder info from the native side (name, whether access still holds). */
export async function refreshVaultFolder(): Promise<VaultSyncStatus> {
  if (!isNative()) return status;
  try {
    const f = await VaultFolder.getFolder();
    setStatus({ folderName: f.uri ? f.name : null, folderUri: f.uri || null, granted: f.granted });
  } catch {
    setStatus({ folderName: null, folderUri: null, granted: false });
  }
  return status;
}

/** System folder picker (internal storage or SD card). Access is persisted by Android. */
export async function pickVaultFolder(): Promise<VaultSyncStatus> {
  const f = await VaultFolder.pickFolder();
  setStatus({ folderName: f.name, folderUri: f.uri, granted: true, error: null });
  return status;
}

/** Forget the folder on this device. Files on both sides stay exactly as they are. */
export async function clearVaultFolder(): Promise<void> {
  await VaultFolder.clearFolder().catch(() => undefined);
  setStatus({ folderName: null, folderUri: null, granted: false, error: null });
}

// ------------------------------------------------------------------ adapters
const toBase64 = (data: Uint8Array): string => {
  let bin = "";
  for (let i = 0; i < data.length; i += 0x8000) bin += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(bin);
};
const fromBase64 = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

const localVault: LocalVault = {
  list: () => VaultFolder.listFiles(),
  read: async (path) => fromBase64((await VaultFolder.readFile({ path })).dataBase64),
  write: async (path, data) => {
    await VaultFolder.writeFile({ path, dataBase64: toBase64(data) });
  },
};

const remoteVault: RemoteVault = {
  list: () => api.vaultSyncList(),
  download: async (path) => {
    const r = await api.vaultSyncDownload(path);
    return { meta: { path: r.path, hash: r.hash, mtime: r.mtime, size: r.size }, data: fromBase64(r.contentBase64) };
  },
  upload: async (path, data, baseHash) => {
    const r = await api.vaultSyncUpload(path, toBase64(data), baseHash);
    return { path: r.path, hash: r.hash, mtime: r.mtime, size: r.size };
  },
};

function summarize(r: SyncReport): string {
  const parts: string[] = [];
  if (r.uploaded.length) parts.push(`${r.uploaded.length} sent to server`);
  if (r.downloaded.length) parts.push(`${r.downloaded.length} received`);
  if (r.conflicts.length) parts.push(`${r.conflicts.length} conflict ${r.conflicts.length === 1 ? "copy" : "copies"} kept`);
  if (r.missingOnServer.length + r.missingOnDevice.length) {
    parts.push(`${r.missingOnServer.length + r.missingOnDevice.length} deleted on one side, left as-is`);
  }
  if (r.errors.length) parts.push(`${r.errors.length} failed`);
  return parts.length ? parts.join(", ") : "already in sync";
}

let running: Promise<SyncReport | null> | null = null;

/**
 * Sync now. Concurrent calls share one run. Returns null when there is no
 * folder to sync (web/Telegram, or none picked yet) so auto-sync can call
 * this blindly.
 */
export function syncVaultNow(): Promise<SyncReport | null> {
  running ??= doSync().finally(() => {
    running = null;
  });
  return running;
}

async function doSync(): Promise<SyncReport | null> {
  if (!isNative()) return null;
  const folder = await refreshVaultFolder();
  if (!folder.folderUri || !folder.granted) return null;
  setStatus({ syncing: true, error: null });
  try {
    const server = serverUrl();
    const stored = loadStored();
    const base = stored && stored.server === server && stored.folderUri === folder.folderUri ? stored.files : {};
    const { report, state } = await runSync(localVault, remoteVault, { files: base });
    const lastSyncAt = new Date().toISOString();
    const lastSummary = summarize(report);
    saveStored({ server, folderUri: folder.folderUri, files: state.files, lastSyncAt, lastSummary, lastReport: report });
    setStatus({ syncing: false, lastSyncAt, lastSummary, lastReport: report });
    if (report.uploaded.length || report.downloaded.length || report.conflicts.length) void refreshAll();
    return report;
  } catch (e) {
    const error = e instanceof Error ? e.message : "Sync failed. Check the server connection and try again.";
    setStatus({ syncing: false, error });
    throw e;
  }
}

let lastAutoSync = 0;
/** App open / back to foreground: sync if a folder is set, at most once a minute. */
export function autoSyncVault() {
  if (!isNative() || Date.now() - lastAutoSync < 60_000) return;
  lastAutoSync = Date.now();
  void syncVaultNow().catch(() => undefined);
}
