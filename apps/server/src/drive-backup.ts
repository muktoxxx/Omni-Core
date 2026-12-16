/**
 * Encrypted backup to Google Drive (appDataFolder) — docs/GOOGLE_DRIVE_BACKUP.md.
 *
 * Server-side OAuth 2.0 (authorization code + PKCE, offline access) with the
 * narrowest Drive scope, `drive.appdata`: OmniCore can only see its own
 * hidden app folder, never the user's Drive files. Works from web and from
 * the Android app (Connect opens Google in the system browser; the callback
 * lands on this server). The archive is the exact per-user AES-256-GCM blob
 * the S3 backup uploads (s3-backup.ts) — Drive only ever sees ciphertext.
 *
 * Credentials are the user's own Google Cloud OAuth Web client, entered in
 * Settings (per user, secret encrypted at rest) or via .env. Nothing is
 * committed to the repo and no shared client exists. Refresh tokens are
 * stored encrypted under the server master secret, never returned/logged.
 *
 * SSRF: every Google URL is built from fixed hosts (config roots exist for
 * tests and must be https or http loopback — validated before each call).
 * User input never becomes a fetch target; redirects are refused. The
 * OAuth callback is public (Google's redirect carries no session cookie —
 * SameSite=Strict), so its authority is the encrypted, expiring,
 * single-use state minted by an authenticated admin in /connect.
 */
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { AppContext } from "./context.js";
import {
  BackupError, backupStatus, buildEncryptedBackup, decryptStoredSecret,
  encryptStoredSecret, readRestoreApplied, stageEncryptedRestore, unlockBackupKey,
} from "./s3-backup.js";

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.appdata";
const CALLBACK_PATH = "/api/backup/drive/callback";
const MAX_DOWNLOAD_BYTES = 300 * 1024 * 1024;
const ownerHash = (owner: string) => createHash("sha256").update(owner).digest("hex").slice(0, 16);

interface DriveRow {
  owner: string; client_id: string; client_secret_enc: string; redirect_uri: string;
  refresh_token_enc: string; connected_at: string | null; auto_enabled: number;
  auto_interval_hours: number; auto_key_enc: string; last_backup_at: string | null;
  last_restore_at: string | null;
  last_file_id: string | null; last_file_name: string | null;
  last_auto_attempt_at: string | null; last_error: string | null; updated_at: string;
}
const getRow = (ctx: AppContext, owner: string) =>
  ctx.db.$client.prepare("SELECT * FROM drive_backup_profiles WHERE owner = ?").get(owner) as DriveRow | undefined;

function upsert(ctx: AppContext, owner: string, cols: Record<string, string | number | null>) {
  const names = Object.keys(cols);
  ctx.db.$client.prepare(
    `INSERT INTO drive_backup_profiles(owner, ${names.join(", ")}, updated_at)
     VALUES (?, ${names.map(() => "?").join(", ")}, ?)
     ON CONFLICT(owner) DO UPDATE SET ${names.map((n) => `${n}=excluded.${n}`).join(", ")}, updated_at=excluded.updated_at`,
  ).run(owner, ...names.map((n) => cols[n]), new Date().toISOString());
}

/** Validate a redirect URI: https (or http on loopback for local dev), exact callback path, no query/fragment/credentials. */
export function checkRedirectUri(raw: string): string {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { throw new BackupError(`Redirect URI isn't a valid URL. It must look like https://your-omnicore.example.com${CALLBACK_PATH} — exactly what you register in Google Cloud.`); }
  const loopback = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    throw new BackupError("Redirect URI must be https:// (http:// is only allowed for localhost). Google rejects plain-http redirects on public hosts.");
  if (url.username || url.password || url.search || url.hash)
    throw new BackupError("Redirect URI must not contain credentials, a query string or a fragment.");
  if (url.pathname !== CALLBACK_PATH)
    throw new BackupError(`Redirect URI must end with ${CALLBACK_PATH} (that is where Google sends the sign-in result).`);
  return url.toString();
}

interface Creds { clientId: string; clientSecret: string; redirectUri: string; source: "settings" | "env" | "mixed" | "none" }
function credsOf(ctx: AppContext, owner: string): Creds {
  const row = getRow(ctx, owner);
  const env = ctx.config;
  const clientId = row?.client_id || env.GOOGLE_DRIVE_CLIENT_ID || "";
  const clientSecret = row?.client_secret_enc
    ? decryptStoredSecret(ctx, owner, "drive-client-secret", row.client_secret_enc)
    : env.GOOGLE_DRIVE_CLIENT_SECRET || "";
  const redirectRaw = row?.redirect_uri || env.GOOGLE_DRIVE_REDIRECT_URI
    || (env.PUBLIC_URL ? `${env.PUBLIC_URL.replace(/\/$/, "")}${CALLBACK_PATH}` : "");
  const fromSettings = !!(row?.client_id || row?.client_secret_enc || row?.redirect_uri);
  const fromEnv = !!(env.GOOGLE_DRIVE_CLIENT_ID || env.GOOGLE_DRIVE_CLIENT_SECRET || env.GOOGLE_DRIVE_REDIRECT_URI || env.PUBLIC_URL);
  return {
    clientId, clientSecret,
    redirectUri: redirectRaw ? safeRedirect(redirectRaw) : "",
    source: fromSettings && fromEnv ? "mixed" : fromSettings ? "settings" : fromEnv ? "env" : "none",
  };
}
const safeRedirect = (raw: string) => { try { return checkRedirectUri(raw); } catch { return ""; } };

function requireCreds(ctx: AppContext, owner: string): Creds & { redirectUri: string } {
  const c = credsOf(ctx, owner);
  const missing = [
    !c.clientId && "OAuth client ID",
    !c.clientSecret && "OAuth client secret",
    !c.redirectUri && `redirect URI (set PUBLIC_URL, GOOGLE_DRIVE_REDIRECT_URI, or enter one ending ${CALLBACK_PATH} in Settings)`,
  ].filter(Boolean);
  if (missing.length)
    throw new BackupError(
      `Google Drive backup isn't set up yet — missing: ${missing.join(", ")}. Create your own Google Cloud OAuth client first (exact steps: docs/GOOGLE_DRIVE_BACKUP.md), then enter it here or in .env. Nothing is pre-configured and no shared client exists.`,
      409, "drive_not_configured");
  return c as Creds & { redirectUri: string };
}

export function driveStatus(ctx: AppContext, owner: string) {
  const row = getRow(ctx, owner);
  let c: Creds;
  try { c = credsOf(ctx, owner); } catch { c = { clientId: "", clientSecret: "", redirectUri: "", source: "none" }; }
  const s3 = backupStatus(ctx, owner);
  // Last Drive restore: the profile column (recorded at staging) merged
  // with the restore-applied sidecar beside the database, which survives
  // the restart that swaps in the restored database (whose copy may
  // predate the restore, or this column). Only Drive restores count here;
  // S3/manual restores are recorded in the sidecar but not surfaced.
  const applied = readRestoreApplied(ctx.config.DATABASE_PATH, owner);
  const restoreCandidates = [row?.last_restore_at ?? null,
    applied?.source.startsWith("drive:") ? applied.restoredAt : null]
    .filter((t): t is string => !!t && Number.isFinite(Date.parse(t)));
  const lastRestoreAt = restoreCandidates.length
    ? restoreCandidates.reduce((a, b) => (Date.parse(a) >= Date.parse(b) ? a : b)) : null;
  return {
    owner,
    configured: !!(c.clientId && c.clientSecret && c.redirectUri),
    credentialsSource: c.source,
    clientId: c.clientId,
    hasClientSecret: !!c.clientSecret,
    redirectUri: c.redirectUri,
    suggestedRedirectUri: ctx.config.PUBLIC_URL ? `${ctx.config.PUBLIC_URL.replace(/\/$/, "")}${CALLBACK_PATH}` : "",
    connected: !!row?.refresh_token_enc,
    connectedAt: row?.connected_at ?? null,
    hasKey: s3.hasKey,
    keyId: s3.keyId,
    pendingRestore: s3.pendingRestore,
    autoEnabled: !!row?.auto_enabled,
    autoIntervalHours: row?.auto_interval_hours ?? 24,
    lastBackupAt: row?.last_backup_at ?? null,
    lastRestoreAt,
    lastFileName: row?.last_file_name ?? null,
    lastError: row?.last_error ?? null,
    scope: DRIVE_SCOPE,
  };
}

export const DriveCredentialsSchema = z.object({
  clientId: z.string().trim().max(300).regex(/^[\w.-]*$/, "client ID: letters, numbers, dots, dashes"),
  /** Omit/empty keeps the stored secret. */
  clientSecret: z.string().max(500).optional(),
  redirectUri: z.string().trim().max(500).optional(),
}).strict();

export function saveDriveCredentials(ctx: AppContext, owner: string, input: z.infer<typeof DriveCredentialsSchema>) {
  const row = getRow(ctx, owner);
  const redirectUri = input.redirectUri ? checkRedirectUri(input.redirectUri) : row?.redirect_uri ?? "";
  const clientChanged = !!row && row.client_id !== input.clientId;
  upsert(ctx, owner, {
    client_id: input.clientId,
    client_secret_enc: input.clientSecret
      ? encryptStoredSecret(ctx, owner, "drive-client-secret", input.clientSecret)
      : row?.client_secret_enc ?? "",
    redirect_uri: redirectUri,
    // A different OAuth client invalidates the old refresh token.
    ...(clientChanged ? { refresh_token_enc: "", connected_at: null, auto_enabled: 0, auto_key_enc: "" } : {}),
  });
  return driveStatus(ctx, owner);
}

// ---------------------------------------------------------------- OAuth
const b64url = (b: Buffer) => b.toString("base64url");

export function driveConnectUrl(ctx: AppContext, owner: string): { url: string; redirectUri: string } {
  const c = requireCreds(ctx, owner);
  const verifier = b64url(randomBytes(48));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const nonce = b64url(randomBytes(18));
  const exp = Date.now() + 10 * 60_000;
  ctx.db.$client.prepare("DELETE FROM drive_oauth_nonces WHERE expires_at < ?").run(new Date().toISOString());
  ctx.db.$client.prepare("INSERT INTO drive_oauth_nonces(nonce, owner, expires_at) VALUES (?, ?, ?)")
    .run(nonce, owner, new Date(exp).toISOString());
  // State is encrypted (owner + PKCE verifier never travel in plaintext).
  const state = encryptStoredSecret(ctx, owner, "drive-oauth-state",
    JSON.stringify({ owner, verifier, nonce, exp }));
  const q = new URLSearchParams({
    client_id: c.clientId, redirect_uri: c.redirectUri, response_type: "code",
    scope: DRIVE_SCOPE, access_type: "offline", prompt: "consent",
    code_challenge: challenge, code_challenge_method: "S256", state,
  });
  return { url: `https://accounts.google.com/o/oauth2/v2/auth?${q}`, redirectUri: c.redirectUri };
}

function googleRoot(raw: string, what: string): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw new BackupError(`${what} is not a valid URL in the server config.`, 500, "bad_google_root"); }
  const loopback = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    throw new BackupError(`${what} must be https:// (http loopback only, for tests). Refusing to send Google credentials there.`, 500, "bad_google_root");
  if (url.username || url.password || url.search || url.hash)
    throw new BackupError(`${what} must not contain credentials or a query string.`, 500, "bad_google_root");
  return url.toString().replace(/\/$/, "");
}

async function googleFetch(ctx: AppContext, url: string, init: RequestInit, fetchFn: typeof fetch): Promise<Response> {
  let res: Response;
  try {
    res = await fetchFn(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(120_000) });
  } catch (e) {
    throw new BackupError(`Couldn't reach Google (${(e as Error).message}). Check the server's internet connection and try again.`, 502, "google_unreachable");
  }
  if (res.status >= 300 && res.status < 400)
    throw new BackupError("Google redirected the request unexpectedly; redirects are refused.", 502, "google_redirect");
  return res;
}

async function googleJson(ctx: AppContext, url: string, init: RequestInit, fetchFn: typeof fetch): Promise<Record<string, unknown>> {
  const res = await googleFetch(ctx, url, init, fetchFn);
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(text) as Record<string, unknown>; } catch { /* handled below */ }
  if (!res.ok) {
    const err = (body.error ?? {}) as { message?: string; status?: string };
    const detail = String(body.error_description ?? err.message ?? body.error ?? "").slice(0, 200);
    if (res.status === 401 || body.error === "invalid_grant")
      throw new BackupError("Google refused the saved sign-in (revoked or expired). Disconnect and connect again in Settings.", 409, "drive_reconnect");
    throw new BackupError(`Google request failed (${res.status}${detail ? `: ${detail}` : ""}).`, 502, "google_failed");
  }
  return body;
}

const tokenPost = (ctx: AppContext, params: Record<string, string>, fetchFn: typeof fetch) =>
  googleJson(ctx, `${googleRoot(ctx.config.GOOGLE_OAUTH_ROOT, "GOOGLE_OAUTH_ROOT")}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  }, fetchFn);

/**
 * Public callback (Google redirects here; no session cookie). Authority =
 * encrypted state + single-use nonce minted by an authenticated admin.
 * Returns the owner on success; throws BackupError with a safe code.
 */
export async function handleDriveCallback(
  ctx: AppContext, query: { code?: string; state?: string; error?: string },
  fetchFn: typeof fetch = fetch,
): Promise<{ owner: string }> {
  if (query.error) throw new BackupError(`Google sign-in was cancelled or refused (${String(query.error).slice(0, 60)}).`, 400, "drive_denied");
  if (!query.code || !query.state) throw new BackupError("Google's redirect was missing its code/state. Start Connect again from Settings.", 400, "drive_bad_callback");
  // The state is encrypted for a specific owner; we don't know it yet, so
  // try each owner with a live nonce (tiny table, AAD binds the owner).
  const nonces = ctx.db.$client.prepare(
    "SELECT nonce, owner FROM drive_oauth_nonces WHERE expires_at >= ?",
  ).all(new Date().toISOString()) as { nonce: string; owner: string }[];
  let payload: { owner: string; verifier: string; nonce: string; exp: number } | null = null;
  for (const n of nonces) {
    try {
      const p = JSON.parse(decryptStoredSecret(ctx, n.owner, "drive-oauth-state", query.state));
      if (p.owner === n.owner && p.nonce === n.nonce) { payload = p; break; }
    } catch { /* not this owner */ }
  }
  if (!payload || payload.exp < Date.now())
    throw new BackupError("That Google sign-in link expired or was already used. Start Connect again from Settings.", 400, "drive_state_expired");
  const consumed = ctx.db.$client.prepare("DELETE FROM drive_oauth_nonces WHERE nonce = ?").run(payload.nonce);
  if (!consumed.changes)
    throw new BackupError("That Google sign-in was already used. Start Connect again from Settings.", 400, "drive_state_reused");
  const c = requireCreds(ctx, payload.owner);
  const tokens = await tokenPost(ctx, {
    code: query.code, client_id: c.clientId, client_secret: c.clientSecret,
    redirect_uri: c.redirectUri, grant_type: "authorization_code", code_verifier: payload.verifier,
  }, fetchFn);
  const refresh = typeof tokens.refresh_token === "string" ? tokens.refresh_token : "";
  if (!refresh)
    throw new BackupError("Google didn't return a refresh token, so scheduled backups couldn't run. Remove OmniCore at myaccount.google.com/permissions, then Connect again.", 409, "drive_no_refresh");
  upsert(ctx, payload.owner, {
    refresh_token_enc: encryptStoredSecret(ctx, payload.owner, "drive-refresh-token", refresh),
    connected_at: new Date().toISOString(), last_error: null,
  });
  return { owner: payload.owner };
}

async function accessToken(ctx: AppContext, owner: string, fetchFn: typeof fetch): Promise<string> {
  const row = getRow(ctx, owner);
  if (!row?.refresh_token_enc)
    throw new BackupError("Google Drive isn't connected for your account yet. Use Connect in Settings → Encrypted backup (Google Drive) first.", 409, "drive_not_connected");
  const c = requireCreds(ctx, owner);
  const tokens = await tokenPost(ctx, {
    client_id: c.clientId, client_secret: c.clientSecret, grant_type: "refresh_token",
    refresh_token: decryptStoredSecret(ctx, owner, "drive-refresh-token", row.refresh_token_enc),
  }, fetchFn);
  const token = typeof tokens.access_token === "string" ? tokens.access_token : "";
  if (!token) throw new BackupError("Google didn't return an access token. Disconnect and connect again.", 502, "google_failed");
  return token;
}

export async function disconnectDrive(ctx: AppContext, owner: string, fetchFn: typeof fetch = fetch) {
  const row = getRow(ctx, owner);
  if (row?.refresh_token_enc) {
    try {
      const refresh = decryptStoredSecret(ctx, owner, "drive-refresh-token", row.refresh_token_enc);
      await googleFetch(ctx, `${googleRoot(ctx.config.GOOGLE_OAUTH_ROOT, "GOOGLE_OAUTH_ROOT")}/revoke`, {
        method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: refresh }).toString(),
      }, fetchFn);
    } catch { /* local disconnect still proceeds; revoke is best-effort */ }
  }
  upsert(ctx, owner, { refresh_token_enc: "", connected_at: null, auto_enabled: 0, auto_key_enc: "" });
  return driveStatus(ctx, owner);
}

// ---------------------------------------------------------------- Drive files
export interface DriveFile { id: string; name: string; size: number; createdTime: string | null; keyId: string | null }
const FILE_ID_RE = /^[\w-]{10,200}$/;

export async function listDriveBackups(ctx: AppContext, owner: string, fetchFn: typeof fetch = fetch): Promise<DriveFile[]> {
  const token = await accessToken(ctx, owner, fetchFn);
  const root = googleRoot(ctx.config.GOOGLE_DRIVE_API_ROOT, "GOOGLE_DRIVE_API_ROOT");
  const q = new URLSearchParams({
    spaces: "appDataFolder", pageSize: "50", orderBy: "createdTime desc",
    q: "name contains 'omnicore-' and trashed = false",
    fields: "files(id,name,size,createdTime,appProperties)",
  });
  const body = await googleJson(ctx, `${root}/drive/v3/files?${q}`, {
    headers: { authorization: `Bearer ${token}` },
  }, fetchFn);
  const files = Array.isArray(body.files) ? body.files as Record<string, unknown>[] : [];
  return files
    .filter((f) => {
      const props = (f.appProperties ?? {}) as Record<string, string>;
      // Shared Google account + shared client: only ever show/restore own.
      return props.omnicore === "backup" && props.ownerHash === ownerHash(owner)
        && typeof f.id === "string" && FILE_ID_RE.test(f.id);
    })
    .map((f) => ({
      id: String(f.id), name: String(f.name ?? ""), size: Number(f.size ?? 0),
      createdTime: typeof f.createdTime === "string" ? f.createdTime : null,
      keyId: ((f.appProperties ?? {}) as Record<string, string>).keyId ?? null,
    }));
}

async function uploadToDrive(ctx: AppContext, owner: string, name: string, blob: Buffer, keyId: string, fetchFn: typeof fetch) {
  const token = await accessToken(ctx, owner, fetchFn);
  const root = googleRoot(ctx.config.GOOGLE_DRIVE_API_ROOT, "GOOGLE_DRIVE_API_ROOT");
  const boundary = `omnicore-${randomBytes(12).toString("hex")}`;
  const meta = JSON.stringify({
    name, parents: ["appDataFolder"], mimeType: "application/octet-stream",
    appProperties: { omnicore: "backup", ownerHash: ownerHash(owner), keyId },
  });
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\ncontent-type: application/octet-stream\r\n\r\n`),
    blob, Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await googleJson(ctx, `${root}/upload/drive/v3/files?uploadType=multipart&fields=id,name,size,createdTime`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": `multipart/related; boundary=${boundary}` },
    body: new Uint8Array(body),
  }, fetchFn);
  if (typeof res.id !== "string" || !FILE_ID_RE.test(res.id))
    throw new BackupError("Google Drive accepted the upload but returned no file id. Check the backup list before retrying.", 502, "google_failed");
  return { id: res.id, name: String(res.name ?? name) };
}

export async function runDriveBackup(
  ctx: AppContext, owner: string,
  opts: { passphrase?: string; keyFile?: string; rawKey?: Buffer } = {},
  fetchFn: typeof fetch = fetch,
) {
  // Fail before building the archive if Drive isn't usable.
  await accessToken(ctx, owner, fetchFn);
  const rawKey = opts.rawKey ?? unlockBackupKey(ctx, owner, opts.passphrase, opts.keyFile);
  const built = await buildEncryptedBackup(ctx, owner, rawKey, "drive-backup");
  const up = await uploadToDrive(ctx, owner, built.name, built.blob, built.keyId, fetchFn);
  upsert(ctx, owner, {
    last_backup_at: new Date().toISOString(), last_file_id: up.id, last_file_name: up.name, last_error: null,
  });
  return { fileId: up.id, name: up.name, bytes: built.bytes, files: built.files, keyId: built.keyId };
}

export async function restoreDriveBackup(
  ctx: AppContext, owner: string,
  opts: { fileId?: string; passphrase?: string; keyFile?: string },
  fetchFn: typeof fetch = fetch,
) {
  const rawKey = unlockBackupKey(ctx, owner, opts.passphrase, opts.keyFile);
  const files = await listDriveBackups(ctx, owner, fetchFn);
  const file = opts.fileId ? files.find((f) => f.id === opts.fileId) : files[0];
  if (!file)
    throw new BackupError(opts.fileId
      ? "That Drive backup isn't in your OmniCore app folder (or belongs to another OmniCore user on this Google account)."
      : "No Drive backups found for your account yet. Run a backup first.", 404, "drive_no_backup");
  if (file.size > MAX_DOWNLOAD_BYTES)
    throw new BackupError("That Drive backup is larger than the 300 MB restore limit.", 422, "too_large");
  const token = await accessToken(ctx, owner, fetchFn);
  const root = googleRoot(ctx.config.GOOGLE_DRIVE_API_ROOT, "GOOGLE_DRIVE_API_ROOT");
  const res = await googleFetch(ctx, `${root}/drive/v3/files/${encodeURIComponent(file.id)}?alt=media`, {
    headers: { authorization: `Bearer ${token}` },
  }, fetchFn);
  if (!res.ok) throw new BackupError(`Google Drive download failed (${res.status}).`, 502, "google_failed");
  const blob = Buffer.from(await res.arrayBuffer());
  if (blob.length > MAX_DOWNLOAD_BYTES)
    throw new BackupError("That Drive backup is larger than the 300 MB restore limit.", 422, "too_large");
  const staged = stageEncryptedRestore(ctx, owner, rawKey, blob, `drive:${file.name}`);
  // Recorded at successful staging; the restore-applied sidecar written
  // when this is applied on restart keeps the same time visible after
  // the database swap (see driveStatus).
  const lastRestoreAt = staged.stagedAt;
  upsert(ctx, owner, { last_restore_at: lastRestoreAt, last_error: null });
  return { fileId: file.id, name: file.name, ...staged, lastRestoreAt };
}

// ---------------------------------------------------------------- auto schedule
export function setDriveAuto(
  ctx: AppContext, owner: string,
  input: { enabled: boolean; intervalHours?: number; passphrase?: string },
) {
  const row = getRow(ctx, owner);
  if (!input.enabled) {
    upsert(ctx, owner, { auto_enabled: 0, auto_key_enc: "" });
    return driveStatus(ctx, owner);
  }
  if (!row?.refresh_token_enc)
    throw new BackupError("Connect Google Drive first, then turn on automatic backups.", 409, "drive_not_connected");
  const interval = input.intervalHours ?? row.auto_interval_hours ?? 24;
  if (![6, 12, 24, 168].includes(interval))
    throw new BackupError("Automatic backup interval must be 6, 12, 24 or 168 hours.");
  // The timer can't ask for a passphrase, so enabling auto re-wraps the raw
  // key under the server master secret (opt-in; UI + docs warn plainly).
  const rawKey = unlockBackupKey(ctx, owner, input.passphrase);
  upsert(ctx, owner, {
    auto_enabled: 1, auto_interval_hours: interval,
    auto_key_enc: encryptStoredSecret(ctx, owner, "drive-auto-key", rawKey.toString("base64url")),
    last_error: null,
  });
  return driveStatus(ctx, owner);
}

/** Timer entry (index.ts, hourly): run due auto backups, record failures. */
export async function runDueDriveBackups(ctx: AppContext, fetchFn: typeof fetch = fetch): Promise<number> {
  const rows = ctx.db.$client.prepare(
    "SELECT * FROM drive_backup_profiles WHERE auto_enabled = 1 AND refresh_token_enc != '' AND auto_key_enc != ''",
  ).all() as unknown as DriveRow[];
  let ran = 0;
  for (const row of rows) {
    const dueAt = row.last_backup_at
      ? Date.parse(row.last_backup_at) + row.auto_interval_hours * 3_600_000 : 0;
    const retryAt = row.last_auto_attempt_at ? Date.parse(row.last_auto_attempt_at) + 3_600_000 : 0;
    if (Date.now() < Math.max(dueAt, retryAt)) continue;
    upsert(ctx, row.owner, { last_auto_attempt_at: new Date().toISOString() });
    try {
      const rawKey = Buffer.from(decryptStoredSecret(ctx, row.owner, "drive-auto-key", row.auto_key_enc), "base64url");
      if (rawKey.length !== 32) throw new BackupError("Stored automatic-backup key is damaged. Turn auto backup off and on again.", 409, "secret_undecryptable");
      await runDriveBackup(ctx, row.owner, { rawKey }, fetchFn);
      ran++;
    } catch (e) {
      upsert(ctx, row.owner, { last_error: (e as Error).message.slice(0, 300) });
    }
  }
  return ran;
}
