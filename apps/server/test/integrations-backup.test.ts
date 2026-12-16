import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { createHabit, listHabits } from "../src/habits.js";
import { buildHttp } from "../src/http.js";
import { applyPendingRestore, checkEndpoint, decryptArchive, encryptArchive, parseKeyFile, tarCreate, tarRead } from "../src/s3-backup.js";

const TOKEN = "test-token-0123456789";
const H = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "omnicore-integ-"));
  mkdirSync(join(dir, "vault"), { recursive: true });
  writeFileSync(join(dir, "vault", "note.md"), "# Secret note\nhello vault\n");
  const config = loadConfig({ VAULT_PATH: join(dir, "vault"), DATABASE_PATH: join(dir, "app.db"), API_TOKEN: TOKEN, AI_PROVIDER: "none", TIMEZONE: "Asia/Riyadh" });
  const ctx = createContext(config);
  await ctx.indexer.fullScan();
  const app = await buildHttp(ctx, { logger: false });
  return Object.assign(app, { testCtx: ctx, dir });
}

/** In-memory path-style S3 stand-in: records auth header + objects. */
async function mockS3() {
  const objects = new Map<string, Buffer>();
  const auths: string[] = [];
  const server = createServer((req, res) => {
    auths.push(req.headers.authorization ?? "");
    const key = decodeURIComponent((req.url ?? "").replace(/^\//, ""));
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c as Buffer));
    req.on("end", () => {
      if (req.method === "PUT") { objects.set(key, Buffer.concat(chunks)); res.writeHead(200).end(); }
      else if (req.method === "GET") {
        const body = objects.get(key);
        if (!body) res.writeHead(404, { "content-type": "application/xml" }).end("<Error><Code>NoSuchKey</Code></Error>");
        else res.writeHead(200).end(body);
      } else if (req.method === "DELETE") { objects.delete(key); res.writeHead(204).end(); }
      else res.writeHead(405).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { objects, auths, endpoint: `http://127.0.0.1:${port}`, close: () => server.close() };
}

describe("OpenQuran import", () => {
  it("logs by habit unit, idempotent by event id, creates habit when absent", async () => {
    const app = await setup();
    const payload = { events: [
      { id: "oq-1", date: "2026-12-15", minutes: 20, ayahs: 40, pages: 2 },
      { id: "oq-2", date: "2026-12-15", minutes: 10, ayahs: 15, pages: 1 },
      { id: "oq-3", date: "2026-12-16", minutes: 5 },
    ] };
    let r = await app.inject({ method: "POST", url: "/api/integrations/openquran/events", headers: H, payload });
    expect(r.statusCode).toBe(200);
    // Default Quran habit counts pages: 2+1 on the 15th; oq-3 has no pages.
    expect(r.json()).toMatchObject({ unit: "pages", imported: 2, duplicates: 0 });
    expect(r.json().skipped).toEqual([{ id: "oq-3", reason: expect.stringContaining("no pages") }]);
    const habit = listHabits(app.testCtx).find((h) => h.template === "quran")!;
    expect(habit.last7.find((d: { date: string }) => d.date === "2026-12-15")?.value ?? habit.totalValue).toBe(3);
    // Re-send whole queue: nothing double-logs.
    r = await app.inject({ method: "POST", url: "/api/integrations/openquran/events", headers: H, payload });
    expect(r.json()).toMatchObject({ imported: 0, duplicates: 2 });
    expect(listHabits(app.testCtx).find((h) => h.template === "quran")!.totalValue).toBe(3);
    await app.close();
  });

  it("minutes-unit habit logs minutes; single event + bare array forms work; auth enforced", async () => {
    const app = await setup();
    createHabit(app.testCtx, { template: "quran", config: { quranUnit: "minutes", dailyTarget: 15 } });
    let r = await app.inject({ method: "POST", url: "/api/integrations/openquran/events", headers: H,
      payload: { id: "m1", date: "2026-12-16", minutes: 12, ayahs: 30, pages: 2 } });
    expect(r.json()).toMatchObject({ unit: "minutes", imported: 1 });
    r = await app.inject({ method: "POST", url: "/api/integrations/openquran/events", headers: H,
      payload: [{ id: "m2", date: "2026-12-16", minutes: 3 }] });
    expect(r.json().imported).toBe(1);
    expect(listHabits(app.testCtx).find((h) => h.template === "quran")!.totalValue).toBe(15);
    r = await app.inject({ method: "POST", url: "/api/integrations/openquran/events", payload: { id: "x", date: "2026-12-16", minutes: 1 } });
    expect(r.statusCode).toBe(401);
    r = await app.inject({ method: "POST", url: "/api/integrations/openquran/events", headers: H, payload: { id: "bad", date: "2026-02-30", minutes: 1 } });
    expect(r.statusCode).toBe(400);
    await app.close();
  });

  it("scoped full token can post; read-only cannot", async () => {
    const app = await setup();
    const mk = async (scope: string) => (await app.inject({ method: "POST", url: "/api/account/tokens", headers: H, payload: { name: scope, scope } })).json().token as string;
    const full = await mk("full"); const read = await mk("read");
    const ev = { id: "s1", date: "2026-12-16", pages: 1 };
    let r = await app.inject({ method: "POST", url: "/api/integrations/openquran/events", headers: { authorization: `Bearer ${full}`, "content-type": "application/json" }, payload: ev });
    expect(r.statusCode).toBe(200);
    r = await app.inject({ method: "POST", url: "/api/integrations/openquran/events", headers: { authorization: `Bearer ${read}`, "content-type": "application/json" }, payload: { ...ev, id: "s2" } });
    expect(r.statusCode).toBe(403);
    // Exact OpenQuran contract: reading-events, Bearer + x-omnicore: 1,
    // seconds/page_count/surah_range, accepted_ids/acked_ids in reply.
    r = await app.inject({ method: "POST", url: "/api/integrations/openquran/reading-events",
      headers: { authorization: `Bearer ${full}`, "x-omnicore": "1", "content-type": "application/json" },
      payload: { events: [{ id: "day-2026-12-16", date: "2026-12-16", minutes: 20, seconds: 30, ayahs: 40, page_count: 2, surah_range: "2:1-2:25" }] } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ accepted_ids: ["day-2026-12-16"], acked_ids: ["day-2026-12-16"], imported: 1 });
    r = await app.inject({ method: "POST", url: "/api/integrations/openquran/reading-events",
      headers: { authorization: `Bearer ${full}`, "x-omnicore": "1", "content-type": "application/json" },
      payload: { events: [{ id: "day-2026-12-16", date: "2026-12-16", minutes: 20, seconds: 30, ayahs: 40, page_count: 2, surah_range: "2:1-2:25" }] } });
    expect(r.json()).toMatchObject({ accepted_ids: ["day-2026-12-16"], imported: 0, duplicates: 1 });
    // Scoped tokens never manage backups.
    r = await app.inject({ method: "GET", url: "/api/backup/s3", headers: { authorization: `Bearer ${full}` } });
    expect(r.statusCode).toBe(403);
    await app.close();
  });
});

describe("encrypted S3 backup (per-user private key)", () => {
  it("archive crypto + tar traversal guard", () => {
    const key = Buffer.alloc(32, 7);
    const blob = encryptArchive(key, Buffer.from("hello"), "alice");
    expect(decryptArchive(key, blob).tarGz.toString()).toBe("hello");
    expect(() => decryptArchive(Buffer.alloc(32, 8), blob)).toThrow(/doesn't match/);
    const tar = tarCreate([{ path: "vault/a.md", data: Buffer.from("x") }]);
    expect(tarRead(tar)[0]).toMatchObject({ path: "vault/a.md" });
    expect(() => tarRead(tarCreate([{ path: "../evil", data: Buffer.from("x") }]))).toThrow(/unsafe path/);
    expect(() => tarRead(tarCreate([{ path: "data/api-token", data: Buffer.from("x") }]))).toThrow(/unsafe path/);
  });

  it("SSRF guard: metadata blocked, LAN allowed + flagged", async () => {
    await expect(checkEndpoint("http://169.254.169.254/latest")).rejects.toThrow(/metadata/);
    await expect(checkEndpoint("http://metadata.google.internal/")).rejects.toThrow(/metadata/);
    await expect(checkEndpoint("file:///etc/passwd")).rejects.toThrow(/http/);
    await expect(checkEndpoint("http://user:pass@192.168.1.10:8080")).rejects.toThrow(/access\/secret/);
    expect((await checkEndpoint("http://192.168.1.10:8080")).privateLan).toBe(true);
  });

  it("full flow: target, key shown once, test, encrypted upload, restore staging + apply", async () => {
    const app = await setup();
    const s3 = await mockS3();
    try {
      let r = await app.inject({ method: "PUT", url: "/api/backup/s3", headers: H, payload: {
        endpoint: s3.endpoint, bucket: "omni", region: "us-east-1", prefix: "", accessKey: "AKTEST", secretKey: "s3-secret-value",
      } });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ configured: true, hasSecret: true, privateLan: true, hasKey: false });
      expect(r.body).not.toContain("s3-secret-value");
      // Secret at rest is encrypted, not plaintext.
      const row = app.testCtx.db.$client.prepare("SELECT secret_enc, key_wrap FROM backup_profiles WHERE owner='owner'").get() as { secret_enc: string };
      expect(row.secret_enc).not.toContain("s3-secret-value");

      r = await app.inject({ method: "POST", url: "/api/backup/s3/key", headers: H, payload: { passphrase: "correct horse battery" } });
      expect(r.statusCode).toBe(201);
      const { keyId, keyFile } = r.json();
      expect(parseKeyFile(keyFile)).toHaveLength(32);
      // Status never re-shows the key.
      r = await app.inject({ method: "GET", url: "/api/backup/s3", headers: H });
      expect(r.json()).toMatchObject({ hasKey: true, keyId });
      expect(r.body).not.toContain(JSON.parse(keyFile).key);
      const stored = app.testCtx.db.$client.prepare("SELECT key_wrap FROM backup_profiles WHERE owner='owner'").get() as { key_wrap: string };
      expect(stored.key_wrap).not.toContain(JSON.parse(keyFile).key);

      r = await app.inject({ method: "POST", url: "/api/backup/s3/test", headers: H, payload: {} });
      expect(r.json()).toMatchObject({ ok: true, privateLan: true });
      expect(s3.auths.some((a) => a.startsWith("AWS4-HMAC-SHA256 Credential=AKTEST/"))).toBe(true);

      // Wrong passphrase cannot back up.
      r = await app.inject({ method: "POST", url: "/api/backup/s3/run", headers: H, payload: { passphrase: "wrong passphrase!" } });
      expect(r.statusCode).toBe(403);

      r = await app.inject({ method: "POST", url: "/api/backup/s3/run", headers: H, payload: { passphrase: "correct horse battery" } });
      expect(r.statusCode).toBe(200);
      const object = r.json().object as string;
      expect(object).toMatch(/^omnicore\/user-[0-9a-f]{16}\/omnicore-.*\.tar\.gz\.enc$/);
      const blob = s3.objects.get(`omni/${object}`)!;
      expect(blob.toString()).not.toContain("hello vault"); // ciphertext only

      // Restore with imported key file (no passphrase): staged, not live.
      writeFileSync(join(app.dir, "vault", "note.md"), "# Changed after backup\n");
      r = await app.inject({ method: "POST", url: "/api/backup/s3/restore", headers: H, payload: { keyFile } });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ staged: true, applyOnRestart: true });
      expect(readFileSync(join(app.dir, "vault", "note.md"), "utf8")).toContain("Changed after backup");
      // Traversal / other-user prefix refused.
      r = await app.inject({ method: "POST", url: "/api/backup/s3/restore", headers: H, payload: { keyFile, object: "omnicore/user-0000000000000000/x.enc" } });
      expect(r.statusCode).toBe(403);

      // Startup apply: vault file restored, DB swapped, staging gone.
      const log = applyPendingRestore(app.testCtx.config);
      expect(log).toContain("applied staged");
      expect(readFileSync(join(app.dir, "vault", "note.md"), "utf8")).toContain("hello vault");
      expect(existsSync(join(app.dir, "restore-pending"))).toBe(false);
    } finally { s3.close(); await app.close(); }
  });

  it("per-user isolation: another user's key/profile is separate", async () => {
    const app = await setup();
    // Owner generates a key; a named user session gets a different profile.
    await app.inject({ method: "POST", url: "/api/backup/s3/key", headers: H, payload: { passphrase: "owner passphrase 1" } });
    let r = await app.inject({ method: "POST", url: "/api/setup/user", headers: H, payload: { username: "sabbir", password: "long-password-1", token: TOKEN } });
    expect([200, 201]).toContain(r.statusCode);
    const cookie = (r.headers["set-cookie"] as string).split(";")[0];
    r = await app.inject({ method: "GET", url: "/api/backup/s3", headers: { cookie } });
    expect(r.json()).toMatchObject({ owner: "sabbir", hasKey: false, configured: false });
    r = await app.inject({ method: "POST", url: "/api/backup/s3/key", headers: { cookie, "x-omnicore": "1", "content-type": "application/json" }, payload: { passphrase: "sabbir passphrase 1" } });
    expect(r.statusCode).toBe(201);
    const rows = app.testCtx.db.$client.prepare("SELECT owner, key_id FROM backup_profiles ORDER BY owner").all() as { owner: string; key_id: string }[];
    expect(rows.map((x) => x.owner)).toEqual(["owner", "sabbir"]);
    expect(rows[0]!.key_id).not.toBe(rows[1]!.key_id); // no shared key
    await app.close();
  });
});
