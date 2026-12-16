/**
 * Encrypted backup to any S3-compatible endpoint — including a self-hosted
 * Sia `s3d` gateway (the sia.storage app itself exposes no public S3 API;
 * you run s3d against your Sia account and point OmniCore at it, usually
 * on your LAN). See docs/DEPLOY.md "Encrypted S3 / Sia backup".
 *
 * Per-user private keys: every user has their own backup profile, their
 * own S3 credentials and their own random 256-bit encryption key. There
 * is no shared/global key. The raw key is shown once at generation (save
 * the key file); at rest it exists only wrapped under a key derived from
 * that user's own backup passphrase (scrypt + AES-256-GCM), so a database
 * copy alone cannot decrypt anyone's backups. Backup/restore ask for the
 * passphrase, or restore accepts the exported key file directly.
 *
 * Archive: vault files + a consistent SQLite snapshot (data/app.db) as
 * tar.gz, encrypted client-side (here, on the server, before upload) with
 * AES-256-GCM. The S3 endpoint only ever sees ciphertext. Restore
 * downloads + decrypts into a staging folder and applies on next restart
 * (the live DB is never swapped under a running server); the previous DB
 * is kept as a pre-restore snapshot.
 */
import {
  createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync,
} from "node:crypto";
import { lookup } from "node:dns/promises";
import {
  copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { isIP } from "node:net";
import { dirname, join, resolve, sep } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { z } from "zod";
import { sessionSecret } from "./accounts.js";
import type { AppContext } from "./context.js";
import { backupNow } from "./snapshot.js";

export class BackupError extends Error {
  constructor(message: string, readonly status = 400, readonly code = "backup_error") { super(message); }
}

const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024; // in-memory tar.gz + single PUT; honest cap, see docs
const MAGIC = Buffer.from("OMNICORE-BACKUP-1\n");

// ---------------------------------------------------------------- identity
/** Backup owner for a request: the signed-in user, else the instance owner. */
export function backupOwner(session?: { name?: string; u?: number } | null): string {
  if (session?.name) return session.name;
  if (session?.u) return `tg:${session.u}`;
  return "owner";
}

// ---------------------------------------------------------------- crypto
const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest();
export const keyFingerprint = (key: Buffer) => sha256(key).toString("hex").slice(0, 16);

function gcmEncrypt(key: Buffer, plain: Buffer, aad: string): { iv: string; tag: string; data: string } {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad));
  const data = Buffer.concat([c.update(plain), c.final()]);
  return { iv: iv.toString("base64url"), tag: c.getAuthTag().toString("base64url"), data: data.toString("base64url") };
}
function gcmDecrypt(key: Buffer, box: { iv: string; tag: string; data: string }, aad: string): Buffer {
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(box.iv, "base64url"));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(box.tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(box.data, "base64url")), d.final()]);
}

/** Server master secret for encrypting stored S3 secrets at rest. */
function masterKey(ctx: AppContext): Buffer {
  const material = ctx.config.BACKUP_SECRETS_KEY || ctx.config.API_TOKEN || sessionSecret(ctx.db);
  return sha256(`omnicore-backup-secrets-v1\n${material}`);
}
/** Encrypt a stored credential at rest under the server master secret. */
export const encryptStoredSecret = (ctx: AppContext, owner: string, label: string, plain: string) =>
  plain ? JSON.stringify(gcmEncrypt(masterKey(ctx), Buffer.from(plain), `${label}:${owner}`)) : "";
export function decryptStoredSecret(ctx: AppContext, owner: string, label: string, stored: string): string {
  if (!stored) return "";
  try { return gcmDecrypt(masterKey(ctx), JSON.parse(stored), `${label}:${owner}`).toString(); }
  catch { throw new BackupError("A stored backup secret can't be decrypted (API_TOKEN / BACKUP_SECRETS_KEY changed?). Re-enter it in Settings.", 409, "secret_undecryptable"); }
}
const encryptSecret = (ctx: AppContext, owner: string, plain: string) =>
  encryptStoredSecret(ctx, owner, "s3-secret", plain);
const decryptSecret = (ctx: AppContext, owner: string, stored: string) =>
  decryptStoredSecret(ctx, owner, "s3-secret", stored);

/** Wrap a user's raw backup key under their own passphrase (scrypt). */
function wrapKey(owner: string, rawKey: Buffer, passphrase: string): string {
  const salt = randomBytes(16);
  const kek = scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
  return JSON.stringify({ salt: salt.toString("base64url"), ...gcmEncrypt(kek, rawKey, `backup-key:${owner}`) });
}
function unwrapKey(owner: string, wrapped: string, passphrase: string): Buffer {
  try {
    const box = JSON.parse(wrapped) as { salt: string; iv: string; tag: string; data: string };
    const kek = scryptSync(passphrase, Buffer.from(box.salt, "base64url"), 32, { N: 16384, r: 8, p: 1 });
    const key = gcmDecrypt(kek, box, `backup-key:${owner}`);
    if (key.length !== 32) throw new Error("bad key length");
    return key;
  } catch { throw new BackupError("That backup passphrase didn't unlock your key. Check it and try again.", 403, "bad_passphrase"); }
}

/** Exported key file (shown/downloaded once) <-> raw key. */
export function keyFile(owner: string, rawKey: Buffer): string {
  return JSON.stringify({
    format: "omnicore-backup-key", version: 1, owner, keyId: keyFingerprint(rawKey),
    key: rawKey.toString("base64url"), createdAt: new Date().toISOString(),
    warning: "Anyone with this file can decrypt this user's OmniCore backups. Keep it private and offline.",
  }, null, 2);
}
export function parseKeyFile(text: string): Buffer {
  let raw: string | undefined;
  try { raw = (JSON.parse(text) as { key?: string }).key; } catch { raw = text.trim(); }
  const key = Buffer.from(raw ?? "", "base64url");
  if (key.length !== 32) throw new BackupError("That key file doesn't contain a valid OmniCore backup key.", 400, "bad_key_file");
  return key;
}

// Archive encryption: MAGIC + JSON header line + GCM ciphertext.
export function encryptArchive(rawKey: Buffer, tarGz: Buffer, owner: string): Buffer {
  const box = gcmEncrypt(rawKey, tarGz, `archive:${owner}`);
  const header = Buffer.from(JSON.stringify({ v: 1, owner, keyId: keyFingerprint(rawKey), iv: box.iv, tag: box.tag }) + "\n");
  return Buffer.concat([MAGIC, header, Buffer.from(box.data, "base64url")]);
}
export function decryptArchive(rawKey: Buffer, blob: Buffer): { owner: string; tarGz: Buffer } {
  if (!blob.subarray(0, MAGIC.length).equals(MAGIC))
    throw new BackupError("That object isn't an OmniCore encrypted backup.", 422, "not_a_backup");
  const nl = blob.indexOf(0x0a, MAGIC.length);
  let header: { owner: string; keyId: string; iv: string; tag: string };
  try { header = JSON.parse(blob.subarray(MAGIC.length, nl).toString()); }
  catch { throw new BackupError("That backup's header is damaged.", 422, "bad_backup"); }
  if (header.keyId !== keyFingerprint(rawKey))
    throw new BackupError("That key doesn't match this backup (different key id). Use the key file saved when this backup key was generated.", 403, "key_mismatch");
  try {
    const tarGz = gcmDecrypt(rawKey, { iv: header.iv, tag: header.tag, data: blob.subarray(nl + 1).toString("base64url") }, `archive:${header.owner}`);
    return { owner: header.owner, tarGz };
  } catch { throw new BackupError("Backup decryption failed — wrong key or the object is damaged/tampered with.", 422, "decrypt_failed"); }
}

// ---------------------------------------------------------------- tar (ustar, store-only)
interface TarEntry { path: string; data: Buffer }
export function tarCreate(entries: TarEntry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    if (Buffer.byteLength(e.path) > 100) throw new BackupError(`Path too long for backup archive: ${e.path}`, 422, "path_too_long");
    const h = Buffer.alloc(512);
    h.write(e.path, 0, 100);
    h.write("0000600\0", 100); h.write("0000000\0", 108); h.write("0000000\0", 116);
    h.write(e.data.length.toString(8).padStart(11, "0") + "\0", 124);
    h.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, "0") + "\0", 136);
    h.write("        ", 148); h.write("0", 156); h.write("ustar\0", 257); h.write("00", 263);
    let sum = 0; for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    blocks.push(h, e.data);
    const pad = (512 - (e.data.length % 512)) % 512;
    if (pad) blocks.push(Buffer.alloc(pad));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}
export function tarRead(buf: Buffer): TarEntry[] {
  const out: TarEntry[] = [];
  let off = 0;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const name = h.subarray(0, 100).toString().replace(/\0.*$/, "");
    const prefix = h.subarray(345, 500).toString().replace(/\0.*$/, "");
    const path = prefix ? `${prefix}/${name}` : name;
    const size = parseInt(h.subarray(124, 136).toString().replace(/\0.*$/, "").trim() || "0", 8);
    if (!Number.isFinite(size) || size < 0 || off + 512 + size > buf.length)
      throw new BackupError("Backup archive is damaged.", 422, "bad_archive");
    // Traversal guard: only vault/… and data/app.db + manifest may land.
    if (path.includes("\\") || path.split("/").includes("..") || path.startsWith("/") ||
        !(path.startsWith("vault/") || path === "data/app.db" || path === "manifest.json"))
      throw new BackupError(`Backup archive contains an unsafe path: ${path}`, 422, "unsafe_path");
    if (h[156] === 0x30 || h[156] === 0) out.push({ path, data: Buffer.from(buf.subarray(off + 512, off + 512 + size)) });
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

function collectVault(root: string, rel = ""): TarEntry[] {
  const out: TarEntry[] = [];
  for (const name of readdirSync(join(root, rel))) {
    const p = join(root, rel, name);
    const st = statSync(p); // follows links; link targets outside vault are the owner's choice on their disk
    const r = rel ? `${rel}/${name}` : name;
    if (st.isDirectory()) out.push(...collectVault(root, r));
    else if (st.isFile()) out.push({ path: `vault/${r}`, data: readFileSync(p) });
  }
  return out;
}

// ---------------------------------------------------------------- S3 (SigV4, path-style)
export interface S3Target { endpoint: string; bucket: string; region: string; prefix: string; accessKey: string; secretKey: string }

const METADATA_HOSTS = new Set(["169.254.169.254", "fd00:ec2::254", "100.100.100.200", "metadata.google.internal", "metadata"]);
const isPrivateIp = (ip: string) =>
  /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|fe80:|fc|fd)/i.test(ip);

/**
 * SSRF guard: http(s) only, no embedded credentials/query, cloud metadata
 * endpoints always blocked (literal and DNS-resolved). Private/LAN
 * endpoints are allowed — s3d normally runs on the LAN — but flagged so
 * the UI can warn. Redirects are refused by the client below.
 */
export async function checkEndpoint(raw: string): Promise<{ url: URL; privateLan: boolean }> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new BackupError("Endpoint isn't a valid URL (e.g. http://192.168.1.10:8080 for s3d)."); }
  if (!["http:", "https:"].includes(url.protocol)) throw new BackupError("Endpoint must start with http:// or https://.");
  if (url.username || url.password) throw new BackupError("Put keys in the access/secret fields, not in the endpoint URL.");
  if (url.search || url.hash) throw new BackupError("Endpoint must not contain a query string or fragment.");
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (METADATA_HOSTS.has(host)) throw new BackupError("That endpoint is a cloud metadata address and is blocked.", 403, "metadata_blocked");
  let privateLan = host === "localhost" || host.endsWith(".local") || (isIP(host) !== 0 && isPrivateIp(host));
  if (!isIP(host) && host !== "localhost") {
    try {
      for (const a of await lookup(host, { all: true })) {
        if (METADATA_HOSTS.has(a.address.toLowerCase()))
          throw new BackupError("That endpoint resolves to a cloud metadata address and is blocked.", 403, "metadata_blocked");
        if (isPrivateIp(a.address)) privateLan = true;
      }
    } catch (e) {
      if (e instanceof BackupError) throw e;
      // Unresolvable here may still resolve for fetch (split DNS); let the
      // request itself fail with a clear connection error instead.
    }
  }
  return { url, privateLan };
}

const enc = (s: string) => s.split("/").map(encodeURIComponent).join("/");
export async function s3Request(
  target: S3Target, method: "PUT" | "GET" | "DELETE" | "HEAD", key: string,
  body?: Buffer, fetchFn: typeof fetch = fetch,
): Promise<{ status: number; body: Buffer }> {
  const { url } = await checkEndpoint(target.endpoint);
  const path = `${url.pathname.replace(/\/$/, "")}/${enc(target.bucket)}/${enc(key)}`;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = amzDate.slice(0, 8);
  const payloadHash = sha256(body ?? Buffer.alloc(0)).toString("hex");
  const headers: Record<string, string> = {
    host: url.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate,
  };
  const signed = Object.keys(headers).sort().join(";");
  const canonical = [method, path, "", Object.keys(headers).sort().map((k) => `${k}:${headers[k]}\n`).join(""), signed, payloadHash].join("\n");
  const scope = `${date}/${target.region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical).toString("hex")].join("\n");
  const kDate = createHmac("sha256", `AWS4${target.secretKey}`).update(date).digest();
  const kRegion = createHmac("sha256", kDate).update(target.region).digest();
  const kService = createHmac("sha256", kRegion).update("s3").digest();
  const kSigning = createHmac("sha256", kService).update("aws4_request").digest();
  const signature = createHmac("sha256", kSigning).update(toSign).digest("hex");
  let res: Response;
  try {
    res = await fetchFn(`${url.origin}${path}`, {
      method, redirect: "manual", signal: AbortSignal.timeout(120_000),
      headers: { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${target.accessKey}/${scope}, SignedHeaders=${signed}, Signature=${signature}` },
      body: body ? new Uint8Array(body) : undefined,
    });
  } catch (e) {
    throw new BackupError(`Couldn't reach the S3 endpoint (${(e as Error).message}). Is s3d / the gateway running and reachable from the OmniCore server?`, 502, "s3_unreachable");
  }
  if (res.status >= 300 && res.status < 400)
    throw new BackupError("The S3 endpoint redirected the request; redirects are refused. Use the endpoint's final URL.", 502, "s3_redirect");
  return { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
}

async function s3Ok(target: S3Target, method: "PUT" | "GET" | "DELETE", key: string, body?: Buffer): Promise<Buffer> {
  const r = await s3Request(target, method, key, body);
  if (r.status < 200 || r.status >= 300) {
    const code = /<Code>([^<]+)<\/Code>/.exec(r.body.toString())?.[1];
    throw new BackupError(
      r.status === 403 ? "S3 refused the keys (403). Check access key, secret, bucket and region."
        : r.status === 404 ? "S3 object/bucket not found (404). Check the bucket name exists on the gateway."
        : `S3 request failed (${r.status}${code ? ` ${code}` : ""}).`,
      502, "s3_failed");
  }
  return r.body;
}

// ---------------------------------------------------------------- profiles
interface ProfileRow {
  owner: string; endpoint: string; bucket: string; region: string; prefix: string;
  access_key: string; secret_enc: string; key_id: string | null; key_wrap: string | null;
  last_backup_at: string | null; last_backup_object: string | null; last_test_at: string | null;
}
const getProfile = (ctx: AppContext, owner: string) =>
  ctx.db.$client.prepare("SELECT * FROM backup_profiles WHERE owner = ?").get(owner) as ProfileRow | undefined;

export const BackupTargetSchema = z.object({
  endpoint: z.string().trim().max(500),
  bucket: z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "bucket: letters, numbers, dots, dashes"),
  region: z.string().trim().min(1).max(40).default("us-east-1"),
  prefix: z.string().trim().max(200).default(""),
  accessKey: z.string().trim().min(1).max(200),
  /** Omit/empty keeps the stored secret. */
  secretKey: z.string().max(500).optional(),
}).strict();

export function backupStatus(ctx: AppContext, owner: string) {
  const p = getProfile(ctx, owner);
  const env = ctx.config;
  return {
    owner,
    configured: !!(p?.endpoint && p.bucket && p.access_key && p.secret_enc),
    endpoint: p?.endpoint || env.BACKUP_S3_ENDPOINT || "",
    bucket: p?.bucket || env.BACKUP_S3_BUCKET || "",
    region: p?.region || env.BACKUP_S3_REGION || "us-east-1",
    prefix: p?.prefix ?? env.BACKUP_S3_PREFIX ?? "",
    accessKey: p?.access_key || env.BACKUP_S3_ACCESS_KEY || "",
    hasSecret: !!p?.secret_enc || !!env.BACKUP_S3_SECRET_KEY,
    hasKey: !!p?.key_wrap,
    keyId: p?.key_id ?? null,
    lastBackupAt: p?.last_backup_at ?? null,
    lastBackupObject: p?.last_backup_object ?? null,
    lastTestAt: p?.last_test_at ?? null,
    pendingRestore: existsSync(pendingDir(ctx.config.DATABASE_PATH)),
  };
}

export async function saveBackupTarget(ctx: AppContext, owner: string, input: z.infer<typeof BackupTargetSchema>) {
  const { privateLan } = await checkEndpoint(input.endpoint);
  const p = getProfile(ctx, owner);
  const secret = input.secretKey ? encryptSecret(ctx, owner, input.secretKey) : p?.secret_enc ?? "";
  if (!secret && !ctx.config.BACKUP_S3_SECRET_KEY)
    throw new BackupError("Enter the S3 secret key (it is stored encrypted on the server and never shown again).");
  const prefix = input.prefix.replace(/^\/+|\/+$/g, "");
  if (prefix.split("/").includes("..")) throw new BackupError("Prefix must not contain '..'.");
  ctx.db.$client.prepare(
    `INSERT INTO backup_profiles(owner, endpoint, bucket, region, prefix, access_key, secret_enc, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(owner) DO UPDATE SET endpoint=excluded.endpoint, bucket=excluded.bucket, region=excluded.region,
       prefix=excluded.prefix, access_key=excluded.access_key, secret_enc=excluded.secret_enc, updated_at=excluded.updated_at`,
  ).run(owner, input.endpoint.replace(/\/$/, ""), input.bucket, input.region, prefix, input.accessKey, secret, new Date().toISOString());
  return { ...backupStatus(ctx, owner), privateLan };
}

function targetOf(ctx: AppContext, owner: string): S3Target {
  const p = getProfile(ctx, owner);
  const env = ctx.config;
  const target: S3Target = {
    endpoint: p?.endpoint || env.BACKUP_S3_ENDPOINT || "",
    bucket: p?.bucket || env.BACKUP_S3_BUCKET || "",
    region: p?.region || env.BACKUP_S3_REGION || "us-east-1",
    prefix: p?.prefix ?? env.BACKUP_S3_PREFIX ?? "",
    accessKey: p?.access_key || env.BACKUP_S3_ACCESS_KEY || "",
    secretKey: p?.secret_enc ? decryptSecret(ctx, owner, p.secret_enc) : env.BACKUP_S3_SECRET_KEY || "",
  };
  if (!target.endpoint || !target.bucket || !target.accessKey || !target.secretKey)
    throw new BackupError("Set up the S3 backup target first (Settings → Updates & system → Encrypted backup).", 409, "not_configured");
  return target;
}

/** Object key namespace per user (hashed owner: no username in the bucket). */
export const userPrefix = (target: S3Target, owner: string) =>
  [target.prefix, `omnicore/user-${sha256(owner).toString("hex").slice(0, 16)}`].filter(Boolean).join("/");

/**
 * Generate (or replace) THIS user's private backup key. The raw key is
 * returned exactly once for export; only the passphrase-wrapped copy is
 * stored. Replacing a key orphans older backups unless their key file was
 * saved — the UI confirms first.
 */
export function generateBackupKey(ctx: AppContext, owner: string, passphrase: string) {
  if (passphrase.length < 10) throw new BackupError("Backup passphrase needs at least 10 characters — it protects your private key.");
  const rawKey = randomBytes(32);
  const now = new Date().toISOString();
  ctx.db.$client.prepare(
    `INSERT INTO backup_profiles(owner, key_id, key_wrap, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(owner) DO UPDATE SET key_id=excluded.key_id, key_wrap=excluded.key_wrap, updated_at=excluded.updated_at`,
  ).run(owner, keyFingerprint(rawKey), wrapKey(owner, rawKey, passphrase), now);
  return { keyId: keyFingerprint(rawKey), keyFile: keyFile(owner, rawKey) };
}

/** Import an exported key file as this user's key (re-wrapped under a passphrase). */
export function importBackupKey(ctx: AppContext, owner: string, keyFileText: string, passphrase: string) {
  if (passphrase.length < 10) throw new BackupError("Backup passphrase needs at least 10 characters — it protects your private key.");
  const rawKey = parseKeyFile(keyFileText);
  ctx.db.$client.prepare(
    `INSERT INTO backup_profiles(owner, key_id, key_wrap, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(owner) DO UPDATE SET key_id=excluded.key_id, key_wrap=excluded.key_wrap, updated_at=excluded.updated_at`,
  ).run(owner, keyFingerprint(rawKey), wrapKey(owner, rawKey, passphrase), new Date().toISOString());
  return { keyId: keyFingerprint(rawKey) };
}

export function unlockBackupKey(ctx: AppContext, owner: string, passphrase?: string, keyFileText?: string): Buffer {
  if (keyFileText) return parseKeyFile(keyFileText);
  const p = getProfile(ctx, owner);
  if (!p?.key_wrap) throw new BackupError("Generate your backup key first (Settings → Encrypted backup).", 409, "no_key");
  if (!passphrase) throw new BackupError("Enter your backup passphrase to unlock your private key.", 400, "passphrase_required");
  return unwrapKey(owner, p.key_wrap, passphrase);
}

export async function testBackupTarget(ctx: AppContext, owner: string) {
  const target = targetOf(ctx, owner);
  const { privateLan } = await checkEndpoint(target.endpoint);
  const probe = `${userPrefix(target, owner)}/.omnicore-probe-${randomBytes(6).toString("hex")}`;
  await s3Ok(target, "PUT", probe, Buffer.from("omnicore connection test"));
  await s3Ok(target, "DELETE", probe);
  ctx.db.$client.prepare("UPDATE backup_profiles SET last_test_at = ? WHERE owner = ?")
    .run(new Date().toISOString(), owner);
  return { ok: true, privateLan };
}

/** Build the encrypted archive shared by every backup target (S3, Drive). */
export async function buildEncryptedBackup(ctx: AppContext, owner: string, rawKey: Buffer, label: string) {
  const snap = await backupNow(ctx.config.DATABASE_PATH, label);
  const dbFile = join(dirname(resolve(ctx.config.DATABASE_PATH)), "backups", snap.name);
  const entries: TarEntry[] = [
    { path: "manifest.json", data: Buffer.from(JSON.stringify({
      format: "omnicore-backup", version: 1, owner, keyId: keyFingerprint(rawKey), createdAt: new Date().toISOString(),
    })) },
    { path: "data/app.db", data: readFileSync(dbFile) },
    ...(existsSync(ctx.config.VAULT_PATH) ? collectVault(resolve(ctx.config.VAULT_PATH)) : []),
  ];
  const tarGz = gzipSync(tarCreate(entries));
  if (tarGz.length > MAX_ARCHIVE_BYTES)
    throw new BackupError(`Backup is ${(tarGz.length / 1048576).toFixed(0)} MB compressed; the in-memory limit is 256 MB. Trim large vault attachments or back the vault up separately.`, 422, "too_large");
  const blob = encryptArchive(rawKey, tarGz, owner);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
  return { blob, name: `omnicore-${stamp}.tar.gz.enc`, bytes: blob.length, files: entries.length, keyId: keyFingerprint(rawKey) };
}

export async function runEncryptedBackup(ctx: AppContext, owner: string, passphrase?: string, keyFileText?: string) {
  const target = targetOf(ctx, owner);
  const rawKey = unlockBackupKey(ctx, owner, passphrase, keyFileText);
  const built = await buildEncryptedBackup(ctx, owner, rawKey, "s3-backup");
  const object = `${userPrefix(target, owner)}/${built.name}`;
  await s3Ok(target, "PUT", object, built.blob);
  ctx.db.$client.prepare("UPDATE backup_profiles SET last_backup_at = ?, last_backup_object = ? WHERE owner = ?")
    .run(new Date().toISOString(), object, owner);
  return { object, bytes: built.bytes, files: built.files, keyId: built.keyId };
}

const pendingDir = (dbPath: string) => join(dirname(resolve(dbPath)), "restore-pending");

/**
 * Sidecar record of the last applied restore, kept BESIDE the database
 * (restore-applied.json, keyed by owner) rather than in it: applying a
 * staged restore replaces the database with the backup's copy, which may
 * predate the restore itself, so an in-database timestamp alone would be
 * lost on restart. Written for every restore source; consumers decide
 * which sources they surface (Drive status only shows `drive:` ones).
 */
export interface RestoreAppliedRecord { source: string; restoredAt: string; appliedAt: string }
const restoreAppliedPath = (dbPath: string) => join(dirname(resolve(dbPath)), "restore-applied.json");

function readRestoreAppliedMap(dbPath: string): Record<string, RestoreAppliedRecord> {
  try {
    const parsed = JSON.parse(readFileSync(restoreAppliedPath(dbPath), "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, RestoreAppliedRecord> = {};
    for (const [owner, rec] of Object.entries(parsed as Record<string, unknown>)) {
      const r = rec as Partial<RestoreAppliedRecord> | null;
      if (r && typeof r.source === "string" && typeof r.restoredAt === "string"
        && Number.isFinite(Date.parse(r.restoredAt)))
        out[owner] = { source: r.source, restoredAt: r.restoredAt, appliedAt: typeof r.appliedAt === "string" ? r.appliedAt : r.restoredAt };
    }
    return out;
  } catch { return {}; } // missing/corrupt sidecar: no record, never fatal
}

/** Last applied restore for this owner, or null (see sidecar note above). */
export function readRestoreApplied(dbPath: string, owner: string): RestoreAppliedRecord | null {
  return readRestoreAppliedMap(dbPath)[owner] ?? null;
}

function writeRestoreApplied(dbPath: string, owner: string, source: string, stagedAt: string | null) {
  const appliedAt = new Date().toISOString();
  const map = readRestoreAppliedMap(dbPath);
  // restoredAt is when the user staged the restore (the moment they acted);
  // appliedAt is the restart that swapped the database in.
  map[owner] = { source, restoredAt: stagedAt && Number.isFinite(Date.parse(stagedAt)) ? stagedAt : appliedAt, appliedAt };
  const dest = restoreAppliedPath(dbPath);
  const tmp = `${dest}.tmp`;
  writeFileSync(tmp, JSON.stringify(map, null, 2), { mode: 0o600 });
  renameSync(tmp, dest);
}

/**
 * Download + decrypt a backup (default: this user's latest) into staging.
 * Nothing live is touched; applyPendingRestore runs at next startup.
 * Object keys are confined to this user's prefix (no traversal into
 * another user's backups).
 */
export async function restoreEncryptedBackup(
  ctx: AppContext, owner: string, opts: { object?: string; passphrase?: string; keyFile?: string },
) {
  const target = targetOf(ctx, owner);
  const rawKey = unlockBackupKey(ctx, owner, opts.passphrase, opts.keyFile);
  const p = getProfile(ctx, owner);
  const object = opts.object || p?.last_backup_object || "";
  if (!object) throw new BackupError("No backup object named and none recorded for you yet. Run a backup first, or paste the object key.", 409, "no_object");
  if (object.includes("..") || object.startsWith("/") || !object.startsWith(`${userPrefix(target, owner)}/`))
    throw new BackupError("That object isn't inside your backup prefix, so it can't be restored from your account.", 403, "outside_prefix");
  const blob = await s3Ok(target, "GET", object);
  const staged = stageEncryptedRestore(ctx, owner, rawKey, blob, object);
  return { object, ...staged };
}

/** Decrypt + stage an archive from any target; applies on next restart. */
export function stageEncryptedRestore(ctx: AppContext, owner: string, rawKey: Buffer, blob: Buffer, source: string) {
  const { tarGz } = decryptArchive(rawKey, blob);
  let entries: TarEntry[];
  try { entries = tarRead(gunzipSync(tarGz)); }
  catch (e) { if (e instanceof BackupError) throw e; throw new BackupError("Backup archive is damaged.", 422, "bad_archive"); }
  if (!entries.some((e) => e.path === "data/app.db"))
    throw new BackupError("That backup has no database in it.", 422, "bad_archive");
  const dir = pendingDir(ctx.config.DATABASE_PATH);
  rmSync(dir, { recursive: true, force: true });
  for (const e of entries) {
    const dest = join(dir, e.path);
    if (!resolve(dest).startsWith(resolve(dir) + sep)) throw new BackupError(`Unsafe path in backup: ${e.path}`, 422, "unsafe_path");
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, e.data, { mode: 0o600 });
  }
  const stagedAt = new Date().toISOString();
  writeFileSync(join(dir, "READY.json"), JSON.stringify({ owner, object: source, stagedAt }));
  return { files: entries.length, staged: true, applyOnRestart: true, stagedAt };
}

/**
 * Startup hook (index.ts, before the DB opens): if a restore was staged,
 * keep the current DB as a pre-restore snapshot, swap in the restored DB,
 * and copy restored vault files over the vault (never deletes). Returns a
 * log line or null. A failed apply leaves staging in place and throws —
 * starting on a half-restored state silently would be worse.
 */
export function applyPendingRestore(config: { DATABASE_PATH: string; VAULT_PATH: string }): string | null {
  const dir = pendingDir(config.DATABASE_PATH);
  if (!existsSync(join(dir, "READY.json"))) return null;
  let ready: { owner?: unknown; object?: unknown; stagedAt?: unknown } = {};
  try { ready = JSON.parse(readFileSync(join(dir, "READY.json"), "utf8")) as typeof ready; } catch { /* older staging */ }
  const dbPath = resolve(config.DATABASE_PATH);
  const restoredDb = join(dir, "data", "app.db");
  if (!existsSync(restoredDb)) throw new Error(`Staged restore in ${dir} has no data/app.db — remove the folder to start normally.`);
  mkdirSync(dirname(dbPath), { recursive: true });
  if (existsSync(dbPath)) {
    const keep = join(dirname(dbPath), "backups", `app-pre-restore-${new Date().toISOString().replace(/[:.]/g, "-")}.db`);
    mkdirSync(dirname(keep), { recursive: true });
    copyFileSync(dbPath, keep);
  }
  for (const ext of ["-wal", "-shm"]) rmSync(dbPath + ext, { force: true });
  renameSync(restoredDb, dbPath);
  const stagedVault = join(dir, "vault");
  if (existsSync(stagedVault)) cpSync(stagedVault, resolve(config.VAULT_PATH), { recursive: true, force: true });
  // Record the restore beside the (just replaced) database so its time
  // survives even when the restored copy predates it. Best-effort: the
  // restore itself has already succeeded and must not be undone by this.
  if (typeof ready.owner === "string" && ready.owner) {
    try {
      writeRestoreApplied(config.DATABASE_PATH, ready.owner,
        typeof ready.object === "string" ? ready.object : "",
        typeof ready.stagedAt === "string" ? ready.stagedAt : null);
    } catch { /* timestamp record only; restore stands */ }
  }
  rmSync(dir, { recursive: true, force: true });
  return "applied staged encrypted-backup restore (previous database kept in data/backups/app-pre-restore-*.db)";
}
