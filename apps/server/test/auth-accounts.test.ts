import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DUMMY_HASH, hashPassword, verifyPassword } from "../src/accounts.js";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { buildHttp } from "../src/http.js";

const API_TOKEN = "test-main-token-1234567890";

async function setup(extra: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "omnicore-auth-"));
  const vault = join(dir, "vault");
  mkdirSync(vault, { recursive: true });
  writeFileSync(join(vault, "Note.md"), "# Note\n- [ ] Something\n");
  const webDist = join(dir, "web");
  mkdirSync(webDist, { recursive: true });
  writeFileSync(join(webDist, "index.html"), "<!doctype html><title>OmniCore</title>");
  const config = loadConfig({
    VAULT_PATH: vault,
    DATABASE_PATH: join(dir, "data", "app.db"),
    TIMEZONE: "Asia/Riyadh",
    API_TOKEN,
    NAG_QUIET_HOURS: "",
    WEB_DIST: webDist,
    ...extra,
  });
  const ctx = createContext(config);
  await ctx.indexer.fullScan();
  const app = await buildHttp(ctx, { logger: false });
  return { app, ctx, config, dir };
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const cookieOf = (r: { headers: Record<string, unknown> }) => String(r.headers["set-cookie"]).split(";")[0]!;

describe("password hashing", () => {
  it("scrypt round-trip, wrong password and dummy hash never verify", async () => {
    const stored = await hashPassword("correct horse battery");
    expect(stored).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(await verifyPassword("correct horse battery", stored)).toBe(true);
    expect(await verifyPassword("wrong horse battery", stored)).toBe(false);
    expect(await verifyPassword("correct horse battery", DUMMY_HASH)).toBe(false);
    expect(await verifyPassword("x", "garbage")).toBe(false);
  });
});

describe("first-user setup guard", () => {
  it("unauthenticated creation is refused while a main token exists; token creates it once", async () => {
    const { app } = await setup();
    cleanup = () => app.close();
    const noToken = await app.inject({
      method: "POST",
      url: "/api/setup/user",
      payload: { username: "sabbir", password: "a-long-password" },
    });
    expect(noToken.statusCode).toBe(401);
    const wrongToken = await app.inject({
      method: "POST",
      url: "/api/setup/user",
      payload: { username: "sabbir", password: "a-long-password", token: "not-the-token-123456" },
    });
    expect(wrongToken.statusCode).toBe(401);
    const ok = await app.inject({
      method: "POST",
      url: "/api/setup/user",
      payload: { username: "sabbir", password: "a-long-password", token: API_TOKEN },
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ username: "sabbir" });
    // Second creation (takeover attempt) is refused even with the token.
    const again = await app.inject({
      method: "POST",
      url: "/api/setup/user",
      payload: { username: "attacker", password: "a-long-password", token: API_TOKEN },
    });
    expect(again.statusCode).toBe(409);
    expect((await app.inject({ url: "/api/me" })).json()).toMatchObject({ authenticated: false, hasUser: true });
  });

  it("short passwords and bad usernames are rejected", async () => {
    const { app } = await setup();
    cleanup = () => app.close();
    const short = await app.inject({
      method: "POST",
      url: "/api/setup/user",
      payload: { username: "sabbir", password: "short", token: API_TOKEN },
    });
    expect(short.statusCode).toBe(400);
    const badName = await app.inject({
      method: "POST",
      url: "/api/setup/user",
      payload: { username: "no spaces!", password: "a-long-password", token: API_TOKEN },
    });
    expect(badName.statusCode).toBe(400);
  });
});

describe("username/password login", () => {
  it("logs in, wrong password and unknown user get the identical 401", async () => {
    const { app } = await setup();
    cleanup = () => app.close();
    await app.inject({
      method: "POST",
      url: "/api/setup/user",
      payload: { username: "Sabbir", password: "a-long-password", token: API_TOKEN },
    });
    const wrong = await app.inject({
      method: "POST",
      url: "/api/session/password",
      payload: { username: "sabbir", password: "not-the-password" },
    });
    const unknown = await app.inject({
      method: "POST",
      url: "/api/session/password",
      payload: { username: "nobody", password: "not-the-password" },
    });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(unknown.json()).toEqual(wrong.json()); // no user-enumeration oracle

    const ok = await app.inject({
      method: "POST",
      url: "/api/session/password",
      payload: { username: "sabbir", password: "a-long-password" }, // case-insensitive
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ ok: true, username: "Sabbir" });
    const cookie = cookieOf(ok);
    expect((await app.inject({ url: "/api/me", headers: { cookie } })).json()).toMatchObject({
      authenticated: true,
      username: "Sabbir",
    });
    // Android path: the returned session token works as a bearer credential.
    const sessionToken = ok.json().sessionToken as string;
    expect((await app.inject({ url: "/api/today/board", headers: bearer(sessionToken) })).statusCode).toBe(200);
  });

  it("repeated bad logins are throttled (429)", async () => {
    const { app } = await setup();
    cleanup = () => app.close();
    await app.inject({
      method: "POST",
      url: "/api/setup/user",
      payload: { username: "sabbir", password: "a-long-password", token: API_TOKEN },
    });
    let last = 0;
    for (let i = 0; i < 11; i++) {
      last = (
        await app.inject({
          method: "POST",
          url: "/api/session/password",
          payload: { username: "sabbir", password: "wrong-password" },
        })
      ).statusCode;
    }
    expect(last).toBe(429);
  });

  it("password change needs the current password and kills old sessions", async () => {
    const { app } = await setup();
    cleanup = () => app.close();
    const created = await app.inject({
      method: "POST",
      url: "/api/setup/user",
      payload: { username: "sabbir", password: "a-long-password", token: API_TOKEN },
    });
    const oldCookie = cookieOf(created);
    const oldBearer = created.json().sessionToken as string;

    const wrongCurrent = await app.inject({
      method: "POST",
      url: "/api/account/password",
      headers: { cookie: oldCookie, "x-omnicore": "1" },
      payload: { currentPassword: "nope-nope-nope", newPassword: "a-new-long-password" },
    });
    expect(wrongCurrent.statusCode).toBe(401);

    const changed = await app.inject({
      method: "POST",
      url: "/api/account/password",
      headers: { cookie: oldCookie, "x-omnicore": "1" },
      payload: { currentPassword: "a-long-password", newPassword: "a-new-long-password" },
    });
    expect(changed.statusCode).toBe(200);
    // Old cookie and old Android bearer are dead; the re-issued ones work.
    expect((await app.inject({ url: "/api/today/board", headers: { cookie: oldCookie } })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/today/board", headers: bearer(oldBearer) })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/today/board", headers: { cookie: cookieOf(changed) } })).statusCode).toBe(200);
    expect(
      (await app.inject({ url: "/api/today/board", headers: bearer(changed.json().sessionToken) })).statusCode,
    ).toBe(200);
    // Old password no longer logs in; the new one does.
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/session/password",
          payload: { username: "sabbir", password: "a-long-password" },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/session/password",
          payload: { username: "sabbir", password: "a-new-long-password" },
        })
      ).statusCode,
    ).toBe(200);
  });
});

describe("scoped API tokens", () => {
  it("read-only token reads but cannot write; full token writes; neither can do account admin", async () => {
    const { app } = await setup();
    cleanup = () => app.close();
    const created = await app.inject({
      method: "POST",
      url: "/api/account/tokens",
      headers: bearer(API_TOKEN),
      payload: { name: "Iggy read-only", scope: "read" },
    });
    expect(created.statusCode).toBe(201);
    const readToken = created.json().token as string;
    expect(readToken).toMatch(/^oc_/);
    // Listed without the plaintext.
    const list = (await app.inject({ url: "/api/account", headers: bearer(API_TOKEN) })).json();
    expect(list.tokens).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(readToken);
    expect(list.tokens[0]).toMatchObject({ name: "Iggy read-only", scope: "read", lastUsedAt: null });

    expect((await app.inject({ url: "/api/today/board", headers: bearer(readToken) })).statusCode).toBe(200);
    const writes = [
      ["POST", "/api/tasks"],
      ["PUT", "/api/notes/some-id"],
      ["PATCH", "/api/tasks/some-id"],
      ["DELETE", "/api/tasks/some-id"],
    ] as const;
    for (const [method, url] of writes) {
      const r = await app.inject({ method, url, headers: bearer(readToken), payload: { text: "x" } });
      expect(r.statusCode, method).toBe(403);
      expect(r.json().error).toBe("read_only_token");
    }
    // A read-only token cannot mint a session either.
    expect(
      (await app.inject({ method: "POST", url: "/api/session", payload: { token: readToken } })).statusCode,
    ).toBe(401);
    // last_used_at is recorded.
    const after = (await app.inject({ url: "/api/account", headers: bearer(API_TOKEN) })).json();
    expect(after.tokens[0].lastUsedAt).toBeTruthy();

    const full = (
      await app.inject({
        method: "POST",
        url: "/api/account/tokens",
        headers: bearer(API_TOKEN),
        payload: { name: "script", scope: "full" },
      })
    ).json().token as string;
    expect(
      (await app.inject({ method: "POST", url: "/api/tasks", headers: bearer(full), payload: { text: "via token" } }))
        .statusCode,
    ).toBe(201);
    // Even a full scoped token cannot manage tokens/accounts.
    expect((await app.inject({ url: "/api/account", headers: bearer(full) })).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/account/tokens",
          headers: bearer(full),
          payload: { name: "evil", scope: "full" },
        })
      ).statusCode,
    ).toBe(403);
  });

  it("revoked token fails immediately", async () => {
    const { app } = await setup();
    cleanup = () => app.close();
    const created = (
      await app.inject({
        method: "POST",
        url: "/api/account/tokens",
        headers: bearer(API_TOKEN),
        payload: { name: "temp", scope: "read" },
      })
    ).json();
    expect((await app.inject({ url: "/api/today/board", headers: bearer(created.token) })).statusCode).toBe(200);
    const revoked = await app.inject({
      method: "DELETE",
      url: `/api/account/tokens/${created.id}`,
      headers: bearer(API_TOKEN),
    });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json().tokens[0].revokedAt).toBeTruthy();
    expect((await app.inject({ url: "/api/today/board", headers: bearer(created.token) })).statusCode).toBe(401);
  });
});

describe("main token rotation", () => {
  it("old token dies at once, new token works, env override is reported honestly", async () => {
    const { app, dir } = await setup();
    cleanup = () => app.close();
    const login = await app.inject({ method: "POST", url: "/api/session", payload: { token: API_TOKEN } });
    const oldCookie = cookieOf(login);

    const rotated = await app.inject({
      method: "POST",
      url: "/api/account/rotate-main-token",
      headers: bearer(API_TOKEN),
    });
    expect(rotated.statusCode).toBe(200);
    const body = rotated.json();
    expect(body.token).toMatch(/^oc_/);
    expect(body.envOverride).toBe(true); // API_TOKEN came from env in this setup
    expect(body.warning).toContain(".env");
    expect(body.mainTokenSource).toBe("file");
    // Written to data/api-token for the next start (once .env is cleaned).
    expect(readFileSync(join(dir, "data", "api-token"), "utf8").trim()).toBe(body.token);

    expect((await app.inject({ url: "/api/today/board", headers: bearer(API_TOKEN) })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/today/board", headers: bearer(body.token) })).statusCode).toBe(200);
    // Sessions signed under the old token are dead; the re-issued one works.
    expect((await app.inject({ url: "/api/today/board", headers: { cookie: oldCookie } })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/today/board", headers: { cookie: cookieOf(rotated) } })).statusCode).toBe(200);
    // Token login with the new token still works (Android restore path).
    expect((await app.inject({ method: "POST", url: "/api/session", payload: { token: body.token } })).statusCode).toBe(200);
  });
});
