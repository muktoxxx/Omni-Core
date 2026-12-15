import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { z } from "zod";
import type { AppContext } from "./context.js";

/**
 * Vault sync: a device (Android app with a user-picked Obsidian folder, SD card
 * included) mirrors the server vault file by file. The server is the hub: every
 * device syncs with it, so notes written on one device reach the others through
 * here. The client owns the merge logic (hashes + a remembered base per file,
 * conflict copies, no auto-delete); this module is only a safe file window:
 *
 *   GET  /api/vault-sync/list          every syncable file: path, sha256, mtime, size
 *   GET  /api/vault-sync/file?path=…   one file, base64
 *   PUT  /api/vault-sync/file          one file, base64, guarded by baseHash
 *
 * The baseHash guard is the server half of "never silently overwrite": an upload
 * must name the hash it based its decision on (null = "I believe this is new").
 * If the server file has moved on since, the upload is refused with 409 and the
 * client re-plans, which turns the divergence into a conflict copy instead of a
 * lost edit. There is deliberately no delete endpoint in v1.
 */

/** Notes plus the attachment kinds Obsidian vaults actually carry (incl. ink). */
export const SYNC_EXTENSIONS = new Set([
  "md", "txt", "png", "jpg", "jpeg", "gif", "webp", "svg", "pdf", "json",
  "mp3", "m4a", "wav", "ogg", "mp4", "mov",
]);
/** Per-file cap. Notes are far smaller; this is for attachments. */
export const MAX_SYNC_FILE_BYTES = 10 * 1024 * 1024;
/** A vault bigger than this needs a real sync protocol, not a list endpoint. */
export const MAX_SYNC_FILES = 10_000;

const IGNORED_DIRS = new Set([".obsidian", ".trash", ".git", "node_modules", ".omnicore"]);

export class VaultSyncError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface SyncFileMeta {
  path: string;
  hash: string;
  /** Milliseconds since epoch, server clock. Only a tie-breaker; hashes decide. */
  mtime: number;
  size: number;
}

export function syncExtension(path: string): string {
  const name = path.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/**
 * A syncable vault-relative path: POSIX separators, no absolute/drive/`..`/empty
 * or hidden segments (so `.obsidian/`, `.trash/`, dotfiles never sync), and an
 * allow-listed extension. Returns the path unchanged or throws.
 */
export function checkSyncPath(path: string): string {
  const bad = (why: string) => new VaultSyncError(400, "invalid_path", `Cannot sync ${JSON.stringify(path)}: ${why}`);
  if (!path || path.length > 500) throw bad("empty or too long");
  if (path.includes("\0") || path.includes("\\")) throw bad("backslashes and NUL are not allowed");
  if (path.startsWith("/") || /^[a-zA-Z]:/.test(path)) throw bad("must be relative to the vault");
  const segments = path.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") throw bad("empty, '.' or '..' segment");
    if (seg.startsWith(".")) throw bad("hidden files and folders do not sync");
    if (IGNORED_DIRS.has(seg)) throw bad(`${seg} does not sync`);
    if (seg.length > 200) throw bad("a folder or file name is too long");
  }
  if (!SYNC_EXTENSIONS.has(syncExtension(path))) throw bad("this file type does not sync");
  return path;
}

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** Every syncable file in the vault, hashed. Symlinks are never followed. */
export async function listVaultFiles(ctx: AppContext): Promise<{ files: SyncFileMeta[]; skipped: string[] }> {
  const files: SyncFileMeta[] = [];
  const skipped: string[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return; // vault folder may not exist yet on a fresh install
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || IGNORED_DIRS.has(e.name)) continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        await walk(join(dir, e.name), childRel);
      } else if (e.isFile() && SYNC_EXTENSIONS.has(syncExtension(e.name))) {
        if (files.length >= MAX_SYNC_FILES) {
          throw new VaultSyncError(413, "vault_too_large", `Vault has more than ${MAX_SYNC_FILES} syncable files.`);
        }
        const abs = join(dir, e.name);
        const st = await lstat(abs);
        if (st.size > MAX_SYNC_FILE_BYTES) {
          skipped.push(childRel);
          continue;
        }
        const data = await readFile(abs);
        files.push({ path: childRel, hash: sha256(data), mtime: Math.round(st.mtimeMs), size: data.length });
      }
      // Symlinks and anything else: not followed, not synced.
    }
  };
  await walk(ctx.vault.root, "");
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, skipped };
}

/** Resolve a sync path to a real file inside the vault, or null when absent. */
async function existingFile(ctx: AppContext, path: string): Promise<{ abs: string; data: Buffer; mtime: number } | null> {
  const abs = ctx.vault.abs(path);
  let st;
  try {
    st = await lstat(abs);
  } catch {
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new VaultSyncError(400, "invalid_path", `${path} is not a regular file in the vault.`);
  }
  // The file itself is not a link, but a parent folder could be: stay inside.
  const [real, realRoot] = await Promise.all([realpath(abs), realpath(ctx.vault.root)]);
  if (real !== realRoot && !real.startsWith(realRoot + sep)) {
    throw new VaultSyncError(400, "invalid_path", `${path} leaves the vault.`);
  }
  if (st.size > MAX_SYNC_FILE_BYTES) {
    throw new VaultSyncError(413, "file_too_large", `${path} is larger than ${MAX_SYNC_FILE_BYTES / 1024 / 1024} MB and does not sync.`);
  }
  return { abs, data: await readFile(abs), mtime: Math.round(st.mtimeMs) };
}

export async function downloadVaultFile(ctx: AppContext, rawPath: string) {
  const path = checkSyncPath(rawPath);
  const found = await existingFile(ctx, path);
  if (!found) throw new VaultSyncError(404, "not_found", `${path} is not in the server vault.`);
  return {
    path,
    hash: sha256(found.data),
    mtime: found.mtime,
    size: found.data.length,
    contentBase64: found.data.toString("base64"),
  };
}

export const UploadVaultFileBody = z.object({
  path: z.string().min(1).max(500),
  contentBase64: z.string().max(Math.ceil(MAX_SYNC_FILE_BYTES * 1.4)),
  /** Hash the client based its decision on; null = client believes the file is new. */
  baseHash: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
});

export async function uploadVaultFile(ctx: AppContext, body: z.infer<typeof UploadVaultFileBody>) {
  const path = checkSyncPath(body.path);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(body.contentBase64)) {
    throw new VaultSyncError(400, "invalid_content", "contentBase64 is not valid base64.");
  }
  const data = Buffer.from(body.contentBase64, "base64");
  if (data.length > MAX_SYNC_FILE_BYTES) {
    throw new VaultSyncError(413, "file_too_large", `${path} is larger than ${MAX_SYNC_FILE_BYTES / 1024 / 1024} MB and does not sync.`);
  }
  const hash = sha256(data);

  // Serialize per path with the indexer lock: a sync upload must not race a
  // task edit or the vault watcher on the same file.
  return ctx.indexer.lock.run(path, async () => {
    const current = await existingFile(ctx, path).catch((e: unknown) => {
      // An oversized or linked server file must never be clobbered by sync.
      if (e instanceof VaultSyncError) throw e;
      return null;
    });
    const currentHash = current ? sha256(current.data) : null;
    if (currentHash === hash) {
      return { path, hash, mtime: current!.mtime, size: data.length, unchanged: true };
    }
    if (currentHash !== body.baseHash) {
      throw new VaultSyncError(
        409,
        "sync_conflict",
        current
          ? `${path} changed on the server since this device last saw it. Sync again to keep both copies.`
          : `${path} was deleted on the server since this device last saw it. Sync again to decide.`,
      );
    }
    await ctx.vault.writeBinaryAtomic(path, data);
    // Indexing may append task anchors, changing the file after this upload.
    // The returned hash stays the uploaded one on purpose: it becomes the
    // device's base, so its next sync sees "server moved, I didn't" and
    // downloads the anchored version instead of overwriting it.
    if (syncExtension(path) === "md") await ctx.indexer.indexFileUnlocked(path);
    const st = await lstat(ctx.vault.abs(path));
    return { path, hash, mtime: Math.round(st.mtimeMs), size: data.length, unchanged: false };
  });
}
