/**
 * Two-way vault sync engine: this device's Obsidian folder <-> the server vault.
 * Other devices meet in the middle, on the server.
 *
 * The merge rule is hash-first, clock-last:
 *  - Every file has a sha256 on each side and a remembered "base" hash: the
 *    content both sides agreed on at the last successful sync of that file.
 *  - Only one side moved away from base: that side wins, plain copy.
 *  - Both sides moved (or there is no base yet and they differ): diverged.
 *    The newer mtime keeps the original name (last writer wins) and the other
 *    version is preserved next to it as `name.conflict-<timestamp>.md`, on
 *    BOTH sides. A diverged edit is never silently overwritten.
 *  - Deletions never propagate in v1. A file missing on one side while the
 *    other side is unchanged since base is reported and left alone; if the
 *    surviving side was edited since base, the edit is copied back (data is
 *    preserved, nothing is deleted).
 *
 * This module is pure orchestration over injected file stores, so it is unit
 * tested with stubbed filesystems. The Android folder (SAF) and the HTTP API
 * are adapters in app/vaultSync.ts.
 */

export interface SyncFileMeta {
  path: string;
  hash: string;
  /** Milliseconds since epoch on that side's clock. Tie-breaker only. */
  mtime: number;
  size: number;
}

export interface LocalVault {
  list(): Promise<{ files: SyncFileMeta[]; skipped: string[] }>;
  read(path: string): Promise<Uint8Array>;
  write(path: string, data: Uint8Array): Promise<void>;
}

export interface RemoteVault {
  list(): Promise<{ files: SyncFileMeta[]; skipped: string[] }>;
  download(path: string): Promise<{ meta: SyncFileMeta; data: Uint8Array }>;
  /**
   * Upload guarded by baseHash (null = believed new). Must reject with an
   * error carrying `status: 409` when the server file moved on meanwhile.
   */
  upload(path: string, data: Uint8Array, baseHash: string | null): Promise<SyncFileMeta>;
}

export interface SyncState {
  /** path -> hash both sides agreed on at last sync. */
  files: Record<string, string>;
}

export interface SyncReport {
  uploaded: string[];
  downloaded: string[];
  /** Conflict copies created, as the copy's path. Originals kept the newer edit. */
  conflicts: string[];
  /** Present here, gone on the server, unchanged here: left alone (no auto-delete). */
  missingOnServer: string[];
  /** Present on the server, gone here, unchanged there: left alone. */
  missingOnDevice: string[];
  /** Too large or otherwise not syncable, either side. */
  skipped: string[];
  errors: { path: string; message: string }[];
  unchanged: number;
}

export type SyncAction =
  | { kind: "adopt"; path: string; hash: string }
  | { kind: "upload"; path: string; local: SyncFileMeta; baseHash: string | null }
  | { kind: "download"; path: string; remote: SyncFileMeta; local?: SyncFileMeta }
  | { kind: "conflict"; path: string; local: SyncFileMeta; remote: SyncFileMeta }
  | { kind: "missingOnServer"; path: string }
  | { kind: "missingOnDevice"; path: string };

/** Decide what each path needs. Pure: same inputs, same plan. */
export function planSync(local: SyncFileMeta[], remote: SyncFileMeta[], base: Record<string, string>): SyncAction[] {
  const localBy = new Map(local.map((f) => [f.path, f]));
  const remoteBy = new Map(remote.map((f) => [f.path, f]));
  const paths = [...new Set([...localBy.keys(), ...remoteBy.keys()])].sort();
  const actions: SyncAction[] = [];
  for (const path of paths) {
    const l = localBy.get(path);
    const r = remoteBy.get(path);
    const b = base[path];
    if (l && r) {
      if (l.hash === r.hash) actions.push({ kind: "adopt", path, hash: l.hash });
      else if (b !== undefined && l.hash === b) actions.push({ kind: "download", path, remote: r, local: l });
      else if (b !== undefined && r.hash === b) actions.push({ kind: "upload", path, local: l, baseHash: r.hash });
      else actions.push({ kind: "conflict", path, local: l, remote: r });
    } else if (l) {
      if (b === undefined) actions.push({ kind: "upload", path, local: l, baseHash: null });
      else if (l.hash === b) actions.push({ kind: "missingOnServer", path });
      else actions.push({ kind: "upload", path, local: l, baseHash: null }); // edited here, deleted there: keep the edit
    } else if (r) {
      if (b === undefined) actions.push({ kind: "download", path, remote: r });
      else if (r.hash === b) actions.push({ kind: "missingOnDevice", path });
      else actions.push({ kind: "download", path, remote: r }); // edited there, deleted here: keep the edit
    }
  }
  return actions;
}

/** `notes/Idea.md` + a moment -> `notes/Idea.conflict-20261215-203907.md` */
export function conflictPath(path: string, at: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  return dot > slash ? `${path.slice(0, dot)}.conflict-${stamp}${path.slice(dot)}` : `${path}.conflict-${stamp}`;
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", data as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isConflict = (e: unknown) => typeof e === "object" && e !== null && (e as { status?: number }).status === 409;

/**
 * Run one sync. Files are handled one by one; a failure on one file is
 * reported and leaves that file's base untouched, so the next sync retries it
 * with fresh eyes. The returned state replaces the old one.
 */
export async function runSync(
  local: LocalVault,
  remote: RemoteVault,
  state: SyncState,
  now: () => Date = () => new Date(),
): Promise<{ report: SyncReport; state: SyncState }> {
  const [localList, remoteList] = await Promise.all([local.list(), remote.list()]);
  const actions = planSync(localList.files, remoteList.files, state.files);
  const report: SyncReport = {
    uploaded: [], downloaded: [], conflicts: [],
    missingOnServer: [], missingOnDevice: [],
    skipped: [...new Set([...localList.skipped, ...remoteList.skipped])].sort(),
    errors: [], unchanged: 0,
  };
  // Start from the old base: paths that fail or are only reported keep theirs,
  // which is what makes deletions stick as a visible state instead of looping
  // into a re-upload/re-download. Paths gone from both sides drop out.
  const present = new Set([...localList.files, ...remoteList.files].map((f) => f.path));
  const next: Record<string, string> = {};
  for (const [path, hash] of Object.entries(state.files)) if (present.has(path)) next[path] = hash;

  const readLocalChecked = async (meta: SyncFileMeta): Promise<Uint8Array> => {
    const data = await local.read(meta.path);
    if ((await sha256Hex(data)) !== meta.hash) throw new Error("changed on this device while syncing; will retry next sync");
    return data;
  };
  /** Refuse to overwrite a local file that changed (or appeared) since the listing. */
  const guardLocalUnchanged = async (meta: SyncFileMeta | undefined, path: string) => {
    if (meta) {
      await readLocalChecked(meta);
      return;
    }
    try {
      await local.read(path);
    } catch {
      return; // still absent, as listed
    }
    throw new Error("appeared on this device while syncing; will retry next sync");
  };

  for (const action of actions) {
    try {
      switch (action.kind) {
        case "adopt":
          next[action.path] = action.hash;
          report.unchanged++;
          break;
        case "missingOnServer":
          report.missingOnServer.push(action.path);
          break;
        case "missingOnDevice":
          report.missingOnDevice.push(action.path);
          break;
        case "upload": {
          const data = await readLocalChecked(action.local);
          const saved = await remote.upload(action.path, data, action.baseHash);
          next[action.path] = saved.hash;
          report.uploaded.push(action.path);
          break;
        }
        case "download": {
          const { meta, data } = await remote.download(action.path);
          if (meta.hash !== action.remote.hash) throw new Error("changed on the server while syncing; will retry next sync");
          await guardLocalUnchanged(action.local, action.path);
          await local.write(action.path, data);
          next[action.path] = meta.hash;
          report.downloaded.push(action.path);
          break;
        }
        case "conflict": {
          // Last writer keeps the name; the other version becomes a conflict
          // copy on both sides BEFORE the winner overwrites anything.
          const localWins = action.local.mtime > action.remote.mtime;
          const winner = localWins ? action.local : action.remote;
          const loser = localWins ? action.remote : action.local;
          const loserData = localWins
            ? (await remote.download(action.path)).data
            : await readLocalChecked(action.local);
          if ((await sha256Hex(loserData)) !== loser.hash) throw new Error("changed while syncing; will retry next sync");

          let copyPath = conflictPath(action.path, now());
          for (let n = 2; next[copyPath] !== undefined || present.has(copyPath); n++) {
            copyPath = conflictPath(action.path, now()).replace(/(\.[^./]+)?$/, `-${n}$1`);
          }
          await local.write(copyPath, loserData);
          const copySaved = await remote.upload(copyPath, loserData, null);
          next[copyPath] = copySaved.hash;
          present.add(copyPath);

          if (localWins) {
            const data = await readLocalChecked(action.local);
            const saved = await remote.upload(action.path, data, action.remote.hash);
            next[action.path] = saved.hash;
            report.uploaded.push(action.path);
          } else {
            const { meta, data } = await remote.download(action.path);
            if (meta.hash !== winner.hash) throw new Error("changed on the server while syncing; will retry next sync");
            await guardLocalUnchanged(action.local, action.path);
            await local.write(action.path, data);
            next[action.path] = meta.hash;
            report.downloaded.push(action.path);
          }
          report.conflicts.push(copyPath);
          break;
        }
      }
    } catch (e) {
      report.errors.push({
        path: action.path,
        message: isConflict(e)
          ? "changed on the server during sync; nothing overwritten, sync again to keep both copies"
          : message(e),
      });
      // Base stays as it was (already carried into `next` when present), so
      // the next plan sees the true divergence.
      const oldBase = state.files[action.path];
      if (oldBase !== undefined && present.has(action.path)) next[action.path] = oldBase;
    }
  }
  return { report, state: { files: next } };
}
