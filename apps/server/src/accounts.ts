import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { DB } from "@omnicore/core";

/**
 * Username/password account + scoped API tokens (0.8.13).
 *
 * Passwords: scrypt via node:crypto (no new dependency), per-user random salt,
 * parameters stored in the hash string so they can be raised later:
 *   scrypt$16384$8$1$<salt b64url>$<hash b64url>
 * Verification is constant-time; an unknown username verifies against a dummy
 * hash with identical parameters so the timing shape matches a wrong password.
 *
 * Scoped tokens: 32 random bytes, shown once, stored as sha256 hex only.
 * A token is high-entropy, so a fast hash is correct here (unlike passwords).
 */
const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
  opts: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 64;
const MAXMEM = 64 * 1024 * 1024;

export const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,39}$/;
export const MIN_PASSWORD = 10;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, saltB64, hashB64] = parts as [string, string, string, string, string, string];
  const expected = Buffer.from(hashB64, "base64url");
  if (!expected.length) return false;
  try {
    const got = await scryptAsync(password, Buffer.from(saltB64, "base64url"), expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
      maxmem: MAXMEM,
    });
    return got.length === expected.length && timingSafeEqual(got, expected);
  } catch {
    return false;
  }
}

/**
 * Dummy hash for unknown usernames: same algorithm/parameters, random-looking
 * salt+hash that no password matches. Verifying against it costs the same
 * scrypt work as a real check, so "no such user" and "wrong password" take
 * the same time and return the same message.
 */
export const DUMMY_HASH = (() => {
  const salt = createHash("sha256").update("omnicore-dummy-salt").digest().subarray(0, 16);
  const hash = createHash("sha512").update("omnicore-dummy-hash").digest();
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
})();

export interface UserRow {
  id: string;
  username: string;
  password_hash: string;
  session_version: number;
  created_at: string;
  updated_at: string;
}

const now = () => new Date().toISOString();

export function getUser(db: DB): UserRow | null {
  return (db.$client.prepare("SELECT * FROM users ORDER BY created_at LIMIT 1").get() as UserRow | undefined) ?? null;
}

export function getUserByName(db: DB, username: string): UserRow | null {
  return (
    (db.$client.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE").get(username) as UserRow | undefined) ??
    null
  );
}

export function hasUser(db: DB): boolean {
  return !!db.$client.prepare("SELECT 1 FROM users LIMIT 1").get();
}

export async function createUser(db: DB, username: string, password: string): Promise<UserRow> {
  const row: UserRow = {
    id: randomBytes(9).toString("base64url"),
    username,
    password_hash: await hashPassword(password),
    session_version: 1,
    created_at: now(),
    updated_at: now(),
  };
  db.$client
    .prepare(
      "INSERT INTO users (id, username, password_hash, session_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(row.id, row.username, row.password_hash, row.session_version, row.created_at, row.updated_at);
  return row;
}

/** Change password and bump session_version so every existing user session dies. */
export async function changePassword(db: DB, user: UserRow, newPassword: string): Promise<UserRow> {
  const hash = await hashPassword(newPassword);
  db.$client
    .prepare("UPDATE users SET password_hash = ?, session_version = session_version + 1, updated_at = ? WHERE id = ?")
    .run(hash, now(), user.id);
  return { ...user, password_hash: hash, session_version: user.session_version + 1, updated_at: now() };
}

/**
 * Session-signing secret for installs with no API_TOKEN and no bot token
 * (loopback-only open mode that then creates a user). Generated once, kept in
 * auth_meta; never returned by any API.
 */
const cachedSecrets = new WeakMap<DB, string>();
export function sessionSecret(db: DB): string {
  const cachedSecret = cachedSecrets.get(db);
  if (cachedSecret) return cachedSecret;
  const row = db.$client.prepare("SELECT value FROM auth_meta WHERE key = 'session_secret'").get() as
    | { value: string }
    | undefined;
  if (row) { cachedSecrets.set(db, row.value); return row.value; }
  const value = randomBytes(32).toString("base64url");
  db.$client.prepare("INSERT OR IGNORE INTO auth_meta (key, value) VALUES ('session_secret', ?)").run(value);
  const stored = db.$client.prepare("SELECT value FROM auth_meta WHERE key = 'session_secret'").get() as {
    value: string;
  };
  cachedSecrets.set(db, stored.value);
  return stored.value;
}

// ---------------------------------------------------------------- scoped tokens
export type TokenScope = "read" | "full";

export interface ApiTokenRow {
  id: string;
  name: string;
  scope: TokenScope;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  /** ISO instant after which the token is dead; null = never expires. */
  expires_at: string | null;
}

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export function listTokens(db: DB): ApiTokenRow[] {
  return db.$client
    .prepare("SELECT id, name, scope, created_at, last_used_at, revoked_at, expires_at FROM api_tokens ORDER BY created_at")
    .all() as unknown as ApiTokenRow[];
}

export function hasActiveToken(db: DB): boolean {
  const rows = db.$client
    .prepare("SELECT expires_at FROM api_tokens WHERE revoked_at IS NULL")
    .all() as unknown as { expires_at: string | null }[];
  return rows.some((r) => r.expires_at === null || Date.parse(r.expires_at) > Date.now());
}

/** Create a scoped token. The plaintext is returned once and never stored. */
export function createToken(db: DB, name: string, scope: TokenScope, expiresAt: string | null = null): { row: ApiTokenRow; token: string } {
  const token = `oc_${randomBytes(32).toString("base64url")}`;
  const row: ApiTokenRow = {
    id: randomBytes(9).toString("base64url"),
    name,
    scope,
    created_at: now(),
    last_used_at: null,
    revoked_at: null,
    expires_at: expiresAt,
  };
  db.$client
    .prepare("INSERT INTO api_tokens (id, name, scope, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(row.id, row.name, row.scope, tokenHash(token), row.created_at, row.expires_at);
  return { row, token };
}

export function revokeToken(db: DB, id: string): boolean {
  const r = db.$client
    .prepare("UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
    .run(now(), id) as { changes: number };
  return r.changes > 0;
}

/** Look up a presented bearer token; null when unknown, revoked or expired. */
export function findToken(db: DB, presented: string): ApiTokenRow | null {
  if (!presented.startsWith("oc_") || presented.length < 20) return null;
  const row = db.$client
    .prepare(
      "SELECT id, name, scope, created_at, last_used_at, revoked_at, expires_at FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)",
    )
    .get(tokenHash(presented), now()) as ApiTokenRow | undefined;
  if (!row) return null;
  // A malformed expires_at (manual DB edit / bad restore) string-compares
  // as "in the future" in SQL; parse it here so it can never mean
  // never-expires. Unparseable or past = dead, like revoked.
  if (row.expires_at !== null && !(Date.parse(row.expires_at) > Date.now())) return null;
  // last_used_at is for the owner's audit list; update at most once a minute
  // so a chatty integration doesn't write on every request.
  if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 60_000) {
    db.$client.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?").run(now(), row.id);
  }
  return row;
}

/** A fresh main API token (same shape as scoped tokens, full access). */
export const newMainToken = () => `oc_${randomBytes(32).toString("base64url")}`;
