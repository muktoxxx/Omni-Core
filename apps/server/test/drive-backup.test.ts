import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { checkRedirectUri, runDueDriveBackups } from "../src/drive-backup.js";
import { buildHttp } from "../src/http.js";
import { applyPendingRestore, readRestoreApplied } from "../src/s3-backup.js";
// @ts-expect-error web module, plain TS with no DOM deps at import time
import { backupStamp } from "../../web/src/lib/format.ts";

const TOKEN = "test-token-0123456789";
const H = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
const PASS = "correct horse battery";

/** Mock Google: OAuth token/revoke + Drive appDataFolder upload/list/download. */
async function mockGoogle() {
  const files = new Map<string, { name: string; blob: Buffer; appProperties: Record<string, string> }>();
  const tokenCalls: URLSearchParams[] = [];
  let seq = 0;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c as Buffer));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const json = (o: unknown, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(o));
      if (url.pathname === "/token") {
        const params = new URLSearchParams(body.toString());
        tokenCalls.push(params);
        if (params.get("grant_type") === "authorization_code") {
          if (params.get("code") !== "good-code") return json({ error: "invalid_grant" }, 400);
          return json({ access_token: "at-1", refresh_token: "refresh-secret-1", expires_in: 3600 });
        }
        if (params.get("refresh_token") !== "refresh-secret-1") return json({ error: "invalid_grant" }, 400);
        return json({ access_token: "at-2", expires_in: 3600 });
      }
      if (url.pathname === "/revoke") return res.writeHead(200).end();
      if (req.headers.authorization !== "Bearer at-2" && req.headers.authorization !== "Bearer at-1")
        return json({ error: { message: "unauthorized" } }, 401);
      if (url.pathname === "/upload/drive/v3/files" && req.method === "POST") {
        const text = body.toString("latin1");
        const meta = JSON.parse(text.slice(text.indexOf("\r\n\r\n") + 4, text.indexOf("\r\n--"))) as
          { name: string; parents: string[]; appProperties: Record<string, string> };
        expect(meta.parents).toEqual(["appDataFolder"]);
        const start = body.indexOf(Buffer.from("OMNICORE-BACKUP-1"));
        const end = body.lastIndexOf(Buffer.from("\r\n--"));
        const id = `drivefile-${++seq}-abcdefghij`;
        files.set(id, { name: meta.name, blob: body.subarray(start, end), appProperties: meta.appProperties });
        return json({ id, name: meta.name, size: String(end - start) });
      }
      if (url.pathname === "/drive/v3/files" && req.method === "GET") {
        expect(url.searchParams.get("spaces")).toBe("appDataFolder");
        return json({ files: [...files.entries()].map(([id, f]) => ({
          id, name: f.name, size: String(f.blob.length),
          createdTime: new Date().toISOString(), appProperties: f.appProperties,
        })) });
      }
      const m = /^\/drive\/v3\/files\/([\w-]+)$/.exec(url.pathname);
      if (m && req.method === "GET") {
        const f = files.get(m[1]!);
        if (!f) return json({ error: { message: "not found" } }, 404);
        return res.writeHead(200, { "content-type": "application/octet-stream" }).end(f.blob);
      }
      return json({ error: { message: "unmocked" } }, 404);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const root = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { files, tokenCalls, root, close: () => server.close() };
}

async function setup(googleRoot?: string) {
  const dir = mkdtempSync(join(tmpdir(), "omnicore-drive-"));
  mkdirSync(join(dir, "vault"), { recursive: true });
  writeFileSync(join(dir, "vault", "note.md"), "# Secret note\nhello drive vault\n");
  const config = loadConfig({
    VAULT_PATH: join(dir, "vault"), DATABASE_PATH: join(dir, "app.db"), API_TOKEN: TOKEN,
    AI_PROVIDER: "none", TIMEZONE: "Asia/Riyadh",
    ...(googleRoot ? { GOOGLE_DRIVE_API_ROOT: googleRoot, GOOGLE_OAUTH_ROOT: googleRoot } : {}),
  });
  const ctx = createContext(config);
  await ctx.indexer.fullScan();
  const app = await buildHttp(ctx, { logger: false });
  return Object.assign(app, { testCtx: ctx, dir });
}

describe("backupStamp (Settings last backup / last restore)", () => {
  it("formats HH:mm dd-MM-yy in local time, never when unset/invalid", () => {
    // Constructed from local parts, so the expectation holds in any TZ.
    expect(backupStamp(new Date(2026, 11, 16, 21, 5).toISOString())).toBe("21:05 16-12-26");
    expect(backupStamp(new Date(2027, 0, 3, 0, 7).toISOString())).toBe("00:07 03-01-27");
    expect(backupStamp(null)).toBe("never");
    expect(backupStamp(undefined)).toBe("never");
    expect(backupStamp("not-a-date")).toBe("never");
  });
});

describe("Google Drive encrypted backup", () => {
  it("redirect URI validation: https + exact callback path, loopback http ok", () => {
    expect(checkRedirectUri("https://omni.example.com/api/backup/drive/callback")).toContain("https://");
    expect(checkRedirectUri("http://localhost:3000/api/backup/drive/callback")).toContain("localhost");
    expect(() => checkRedirectUri("http://omni.example.com/api/backup/drive/callback")).toThrow(/https/);
    expect(() => checkRedirectUri("https://omni.example.com/other")).toThrow(/must end with/);
    expect(() => checkRedirectUri("https://user:pass@omni.example.com/api/backup/drive/callback")).toThrow(/credentials/);
    expect(() => checkRedirectUri("https://omni.example.com/api/backup/drive/callback?x=1")).toThrow(/query/);
  });

  it("unconfigured is honest; auth enforced; scoped tokens refused", async () => {
    const app = await setup();
    let r = await app.inject({ method: "GET", url: "/api/backup/drive" });
    expect(r.statusCode).toBe(401);
    r = await app.inject({ method: "GET", url: "/api/backup/drive", headers: H });
    expect(r.json()).toMatchObject({ configured: false, connected: false, hasKey: false, lastBackupAt: null, lastRestoreAt: null });
    r = await app.inject({ method: "POST", url: "/api/backup/drive/connect", headers: H, payload: {} });
    expect(r.statusCode).toBe(409);
    expect(r.json().message).toContain("GOOGLE_DRIVE_BACKUP.md");
    r = await app.inject({ method: "POST", url: "/api/backup/drive/run", headers: H, payload: { passphrase: PASS } });
    expect(r.statusCode).toBe(409);
    const scoped = (await app.inject({ method: "POST", url: "/api/account/tokens", headers: H, payload: { name: "s", scope: "full" } })).json().token;
    r = await app.inject({ method: "GET", url: "/api/backup/drive", headers: { authorization: `Bearer ${scoped}` } });
    expect(r.statusCode).toBe(403);
    // Bad redirect URIs rejected at save time.
    r = await app.inject({ method: "PUT", url: "/api/backup/drive", headers: H, payload: {
      clientId: "123-abc.apps.googleusercontent.com", clientSecret: "shh", redirectUri: "http://evil.example.com/api/backup/drive/callback",
    } });
    expect(r.statusCode).toBe(400);
    await app.close();
  });

  it("full flow: save client, PKCE connect, callback, encrypted upload/list/restore, auto, disconnect", async () => {
    const google = await mockGoogle();
    const app = await setup(google.root);
    try {
      let r = await app.inject({ method: "PUT", url: "/api/backup/drive", headers: H, payload: {
        clientId: "123-abc.apps.googleusercontent.com", clientSecret: "client-secret-value",
        redirectUri: "https://omni.example.com/api/backup/drive/callback",
      } });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ configured: true, connected: false, hasClientSecret: true });
      expect(r.body).not.toContain("client-secret-value");
      const row = app.testCtx.db.$client.prepare(
        "SELECT client_secret_enc FROM drive_backup_profiles WHERE owner='owner'").get() as { client_secret_enc: string };
      expect(row.client_secret_enc).not.toContain("client-secret-value");

      // Connect URL: appdata scope only, PKCE S256, offline+consent, opaque state.
      r = await app.inject({ method: "POST", url: "/api/backup/drive/connect", headers: H, payload: {} });
      const authUrl = new URL(r.json().url);
      expect(authUrl.origin + authUrl.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
      expect(authUrl.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/drive.appdata");
      expect(authUrl.searchParams.get("access_type")).toBe("offline");
      expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
      const state = authUrl.searchParams.get("state")!;
      expect(state).not.toContain("owner");

      // Callback is public (no cookie from Google) but state-bound.
      r = await app.inject({ method: "GET", url: `/api/backup/drive/callback?code=good-code&state=${encodeURIComponent(state)}` });
      expect(r.statusCode).toBe(302);
      expect(r.headers.location).toBe("/?drive=connected");
      const exchange = google.tokenCalls.find((p) => p.get("grant_type") === "authorization_code")!;
      expect(createHash("sha256").update(exchange.get("code_verifier")!).digest("base64url"))
        .toBe(authUrl.searchParams.get("code_challenge"));
      // Replay of the same state fails (single-use nonce).
      r = await app.inject({ method: "GET", url: `/api/backup/drive/callback?code=good-code&state=${encodeURIComponent(state)}` });
      expect(r.headers.location).toContain("drive_error=");
      // Forged state fails.
      r = await app.inject({ method: "GET", url: "/api/backup/drive/callback?code=good-code&state=forged" });
      expect(r.headers.location).toContain("drive_error=");

      r = await app.inject({ method: "GET", url: "/api/backup/drive", headers: H });
      expect(r.json()).toMatchObject({ connected: true });
      expect(r.body).not.toContain("refresh-secret-1");

      // Same per-user key as S3.
      r = await app.inject({ method: "POST", url: "/api/backup/s3/key", headers: H, payload: { passphrase: PASS } });
      expect(r.statusCode).toBe(201);

      r = await app.inject({ method: "POST", url: "/api/backup/drive/run", headers: H, payload: { passphrase: "wrong passphrase!" } });
      expect(r.statusCode).toBe(403);
      r = await app.inject({ method: "POST", url: "/api/backup/drive/run", headers: H, payload: { passphrase: PASS } });
      expect(r.statusCode).toBe(200);
      expect(r.json().name).toMatch(/^omnicore-.*\.tar\.gz\.enc$/);
      const stored = [...google.files.values()][0]!;
      expect(stored.blob.toString()).not.toContain("hello drive vault"); // ciphertext only
      expect(stored.appProperties.omnicore).toBe("backup");
      // Last backup persisted, no restore yet.
      r = await app.inject({ method: "GET", url: "/api/backup/drive", headers: H });
      const lastBackupAt = r.json().lastBackupAt as string;
      expect(Number.isFinite(Date.parse(lastBackupAt))).toBe(true);
      expect(Math.abs(Date.now() - Date.parse(lastBackupAt))).toBeLessThan(60_000);
      expect(r.json().lastRestoreAt).toBeNull();
      const persisted = app.testCtx.db.$client.prepare(
        "SELECT last_backup_at, last_restore_at FROM drive_backup_profiles WHERE owner='owner'")
        .get() as { last_backup_at: string; last_restore_at: string | null };
      expect(persisted).toEqual({ last_backup_at: lastBackupAt, last_restore_at: null });

      r = await app.inject({ method: "GET", url: "/api/backup/drive/files", headers: H });
      expect(r.json().files).toHaveLength(1);

      // Another user's file on the same Google account is invisible/unrestorable.
      google.files.set("otheruser-abcdefghij", { name: "omnicore-x.tar.gz.enc", blob: stored.blob,
        appProperties: { omnicore: "backup", ownerHash: "0000000000000000" } });
      r = await app.inject({ method: "GET", url: "/api/backup/drive/files", headers: H });
      expect(r.json().files).toHaveLength(1);
      r = await app.inject({ method: "POST", url: "/api/backup/drive/restore", headers: H,
        payload: { passphrase: PASS, fileId: "otheruser-abcdefghij" } });
      expect(r.statusCode).toBe(404);

      // Restore latest: staged, applies on restart.
      writeFileSync(join(app.dir, "vault", "note.md"), "# Changed\n");
      r = await app.inject({ method: "POST", url: "/api/backup/drive/restore", headers: H, payload: { passphrase: PASS } });
      expect(r.json()).toMatchObject({ staged: true, applyOnRestart: true });
      const lastRestoreAt = r.json().lastRestoreAt as string;
      expect(Number.isFinite(Date.parse(lastRestoreAt))).toBe(true);
      // Persisted at staging and shown in status beside lastBackupAt.
      r = await app.inject({ method: "GET", url: "/api/backup/drive", headers: H });
      expect(r.json()).toMatchObject({ lastBackupAt, lastRestoreAt });
      expect(applyPendingRestore(app.testCtx.config)).toContain("applied staged");
      expect(readFileSync(join(app.dir, "vault", "note.md"), "utf8")).toContain("hello drive vault");
      expect(existsSync(join(app.dir, "restore-pending"))).toBe(false);
      // The applied restore is recorded beside the DB, so its time
      // survives the DB swap even when the restored copy predates it
      // (simulated by clearing the column the backup snapshot lacked).
      const sidecar = JSON.parse(readFileSync(join(app.dir, "restore-applied.json"), "utf8"));
      expect(sidecar.owner.source).toMatch(/^drive:omnicore-.*\.tar\.gz\.enc$/);
      expect(sidecar.owner.restoredAt).toBe(lastRestoreAt);
      expect(readRestoreApplied(app.testCtx.config.DATABASE_PATH, "owner")?.restoredAt).toBe(lastRestoreAt);
      app.testCtx.db.$client.prepare(
        "UPDATE drive_backup_profiles SET last_restore_at = NULL WHERE owner='owner'").run();
      r = await app.inject({ method: "GET", url: "/api/backup/drive", headers: H });
      expect(r.json()).toMatchObject({ lastBackupAt, lastRestoreAt });

      // Auto schedule: enabling needs the passphrase; due run uploads again.
      r = await app.inject({ method: "PUT", url: "/api/backup/drive/auto", headers: H,
        payload: { enabled: true, intervalHours: 24, passphrase: "wrong passphrase!" } });
      expect(r.statusCode).toBe(403);
      r = await app.inject({ method: "PUT", url: "/api/backup/drive/auto", headers: H,
        payload: { enabled: true, intervalHours: 24, passphrase: PASS } });
      expect(r.json()).toMatchObject({ autoEnabled: true, autoIntervalHours: 24 });
      app.testCtx.db.$client.prepare(
        "UPDATE drive_backup_profiles SET last_backup_at = ? WHERE owner='owner'")
        .run(new Date(Date.now() - 25 * 3_600_000).toISOString());
      const before = google.files.size;
      expect(await runDueDriveBackups(app.testCtx)).toBe(1);
      expect(google.files.size).toBe(before + 1);
      // Not due again immediately.
      expect(await runDueDriveBackups(app.testCtx)).toBe(0);

      // Disconnect revokes + clears auto/key copy.
      r = await app.inject({ method: "POST", url: "/api/backup/drive/disconnect", headers: H, payload: {} });
      expect(r.json()).toMatchObject({ connected: false, autoEnabled: false });
      const after = app.testCtx.db.$client.prepare(
        "SELECT refresh_token_enc, auto_key_enc FROM drive_backup_profiles WHERE owner='owner'")
        .get() as { refresh_token_enc: string; auto_key_enc: string };
      expect(after).toEqual({ refresh_token_enc: "", auto_key_enc: "" });
    } finally { google.close(); await app.close(); }
  });
});
