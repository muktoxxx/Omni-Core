import { createServer, type Server } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { buildHttp } from "../src/http.js";
import { normalizeQuotationBase, quoteUrl } from "../src/quotation.js";

const API_TOKEN = "quotation-test-main-token-123456";
const PASSWORD = "quote-pass-!secret-42";

/**
 * Mock quotation site: /quote needs the session cookie, otherwise it
 * redirects to a login form with non-standard field names, a hidden
 * CSRF field and a Remember-me checkbox. Login mints a fresh session
 * token; `expire()` invalidates the current one server-side.
 */
function mockSite() {
  let validSession = "";
  let logins = 0;
  const seen: { quoteUrls: string[]; loginBodies: URLSearchParams[] } = { quoteUrls: [], loginBodies: [] };
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const cookie = req.headers.cookie ?? "";
    if (url.pathname === "/quote") {
      seen.quoteUrls.push(req.url ?? "");
      if (validSession && cookie.includes(`session=${validSession}`)) {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<html><body>Quote ${url.searchParams.get("recall")}</body></html>`);
      } else {
        res.writeHead(302, { location: "/login" });
        res.end();
      }
      return;
    }
    if (url.pathname === "/login") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<html><body><form method="post" action="/auth/signin">
        <input type="hidden" name="_token" value="csrf-abc">
        <input type="text" name="user_name">
        <input type="password" name="pass_word">
        <label><input type="checkbox" name="remember_me" value="yes"> Remember me</label>
        <button type="submit">Sign in</button></form></body></html>`);
      return;
    }
    if (url.pathname === "/auth/signin" && req.method === "POST") {
      let raw = "";
      req.on("data", (c) => { raw += c; });
      req.on("end", () => {
        const body = new URLSearchParams(raw);
        seen.loginBodies.push(body);
        logins++;
        if (body.get("user_name") === "quoter" && body.get("pass_word") === PASSWORD
          && body.get("_token") === "csrf-abc" && body.get("remember_me") === "yes") {
          validSession = `sess-token-${logins}`;
          res.writeHead(302, {
            location: "/",
            "set-cookie": `session=${validSession}; Path=/; HttpOnly; Max-Age=2592000`,
          });
          res.end();
        } else {
          res.writeHead(302, { location: "/login?error=1" });
          res.end();
        }
      });
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html><body>home</body></html>");
  });
  return {
    server, seen,
    logins: () => logins,
    expire: () => { validSession = "rotated-away"; },
    listen: () => new Promise<string>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`))),
  };
}

describe("quotation base normalisation", () => {
  it("defaults, strips /quote + query, keeps a base path, refuses plain http off-loopback", () => {
    expect(normalizeQuotationBase("")).toBe("https://dash.ajquote.dpdns.org");
    expect(normalizeQuotationBase(undefined)).toBe("https://dash.ajquote.dpdns.org");
    expect(normalizeQuotationBase("https://dash.ajquote.dpdns.org/quote?recall=Q1")).toBe("https://dash.ajquote.dpdns.org");
    expect(normalizeQuotationBase("https://example.com/app/quote/")).toBe("https://example.com/app");
    expect(normalizeQuotationBase("http://localhost:8080")).toBe("http://localhost:8080");
    expect(() => normalizeQuotationBase("http://example.com")).toThrow(/https/);
    expect(() => normalizeQuotationBase("https://user:pw@example.com")).toThrow(/own fields/);
    expect(quoteUrl("https://example.com/app", "Q/1 2")).toBe("https://example.com/app/quote?recall=Q%2F1%202");
  });
});

describe("quotation settings + auto-auth open", () => {
  const site = mockSite();
  afterAll(() => site.server.close());

  it("logs in via the discovered form, re-logs in once on expiry, and never leaks the password", async () => {
    const base = await site.listen();
    const dir = mkdtempSync(join(tmpdir(), "oc-quote-"));
    const env = {
      DATABASE_PATH: join(dir, "app.db"), VAULT_PATH: join(dir, "vault"),
      TIMEZONE: "Asia/Riyadh", AI_PROVIDER: "none", API_TOKEN,
    };
    Object.assign(process.env, env);
    const ctx = createContext(loadConfig(env));
    const http = await buildHttp(ctx);
    const main = { authorization: `Bearer ${API_TOKEN}` };
    const raw = (key: string) =>
      (ctx.db.$client.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value;

    // Defaults before anything is saved.
    let r = await http.inject({ url: "/api/quotation/settings", headers: main });
    expect(r.json()).toEqual({ url: "https://dash.ajquote.dpdns.org", username: "", configured: false, hasPassword: false });

    // Bad URLs are refused plainly; a full /quote URL normalises to its base.
    r = await http.inject({ method: "PUT", url: "/api/quotation/settings", headers: main, payload: { url: "http://example.com" } });
    expect(r.statusCode).toBe(400);
    expect(r.json().message).toMatch(/https/);
    r = await http.inject({ method: "PUT", url: "/api/quotation/settings", headers: main, payload: { url: `${base}/quote?recall=Q9` } });
    expect(r.json().url).toBe(base);

    // Wrong credentials: one login attempt, authenticated=false, URL still returned.
    r = await http.inject({ method: "PUT", url: "/api/quotation/settings", headers: main, payload: { username: "quoter", password: "wrong-pass" } });
    expect(r.json()).toEqual({ url: base, username: "quoter", configured: true, hasPassword: true });
    expect(r.body).not.toContain("wrong-pass");
    r = await http.inject({ method: "POST", url: "/api/quotation/open", headers: main, payload: { quoteNo: "Q-100" } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ url: `${base}/quote?recall=Q-100`, authenticated: false });
    expect(r.json().detail).toMatch(/didn't accept/);
    expect(site.logins()).toBe(1);
    expect(raw("quotation:session_enc")).toBeUndefined();

    // Right credentials (password-only PUT keeps url/username): signs in,
    // quote number is URL-encoded, hidden field + Remember me were sent.
    await http.inject({ method: "PUT", url: "/api/quotation/settings", headers: main, payload: { password: PASSWORD } });
    r = await http.inject({ method: "POST", url: "/api/quotation/open", headers: main, payload: { quoteNo: "Q/2026.01-A_B" } });
    expect(r.json()).toMatchObject({ url: `${base}/quote?recall=Q%2F2026.01-A_B`, authenticated: true });
    expect(site.logins()).toBe(2);
    expect(site.seen.quoteUrls).toContain("/quote?recall=Q%2F2026.01-A_B");
    const login = site.seen.loginBodies.at(-1)!;
    expect(login.get("_token")).toBe("csrf-abc");
    expect(login.get("remember_me")).toBe("yes");

    // Stored password + session jar are ciphertext, never plaintext.
    expect(raw("quotation:password_enc")).toBeTruthy();
    expect(raw("quotation:password_enc")).not.toContain(PASSWORD);
    expect(raw("quotation:session_enc")).toBeTruthy();
    expect(raw("quotation:session_enc")).not.toContain("sess-token");

    // Live session is reused (no new login)…
    r = await http.inject({ method: "POST", url: "/api/quotation/open", headers: main, payload: { quoteNo: "Q-101" } });
    expect(r.json().authenticated).toBe(true);
    expect(site.logins()).toBe(2);

    // …and an expired session re-logs in exactly once.
    site.expire();
    r = await http.inject({ method: "POST", url: "/api/quotation/open", headers: main, payload: { quoteNo: "Q-102" } });
    expect(r.json().authenticated).toBe(true);
    expect(site.logins()).toBe(3);

    // Invalid quote numbers: 400, plain message, no site traffic.
    for (const quoteNo of ["", "-Q1", "Q 1", "Q?x=1", "Q".repeat(65), 42, null]) {
      r = await http.inject({ method: "POST", url: "/api/quotation/open", headers: main, payload: { quoteNo } });
      expect(r.statusCode, JSON.stringify(quoteNo)).toBe(400);
      expect(r.json().message).toMatch(/Quote number/);
    }
    expect(site.logins()).toBe(3);

    // Password/username/session appear in NO read surface: settings view,
    // generic settings, export.json, migration export, stored() snapshot.
    for (const url of ["/api/quotation/settings", "/api/settings", "/api/export.json", "/api/migration/export"]) {
      const res = await http.inject({ url, headers: main });
      expect(res.statusCode, url).toBe(200);
      expect(res.body, url).not.toContain(PASSWORD);
      expect(res.body, url).not.toContain("sess-token");
      expect(res.body, url).not.toContain("quotation:");
    }
    expect(JSON.stringify(ctx.settings.stored())).not.toContain("quotation");

    // The generic settings write path refuses internal quotation keys.
    r = await http.inject({ method: "PUT", url: "/api/settings", headers: main, payload: { values: { "quotation:password_enc": "x" } } });
    expect(r.statusCode).toBe(400);
    expect(r.json().message).toMatch(/not a setting/);
    expect(() => ctx.settings.set({ "quotation:url": "https://evil.example" })).toThrow(/not a setting/);

    // Read-only token: every /quotation/* method is a 403 scope refusal.
    const read = (await http.inject({
      method: "POST", url: "/api/account/tokens", headers: main,
      payload: { name: "agent read", scope: "read", expiresInDays: 30 },
    })).json();
    const rt = { authorization: `Bearer ${read.token}` };
    for (const [method, payload] of [["GET", undefined], ["PUT", { username: "x" }], ["DELETE", undefined], ["POST", { quoteNo: "Q-1" }]] as const) {
      const url = method === "POST" ? "/api/quotation/open" : "/api/quotation/settings";
      const res = await http.inject({ method, url, headers: rt, payload });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
      expect(res.json().error).toBe("read_token_scope");
      expect(res.body).not.toContain(PASSWORD);
    }

    // DELETE clears credentials + session (site URL stays); open then
    // reports not-set-up instead of trying to sign in.
    r = await http.inject({ method: "DELETE", url: "/api/quotation/settings", headers: main });
    expect(r.json()).toEqual({ url: base, username: "", configured: false, hasPassword: false });
    expect(raw("quotation:password_enc")).toBeUndefined();
    expect(raw("quotation:session_enc")).toBeUndefined();
    r = await http.inject({ method: "POST", url: "/api/quotation/open", headers: main, payload: { quoteNo: "Q-103" } });
    expect(r.json()).toMatchObject({ url: `${base}/quote?recall=Q-103`, authenticated: false });
    expect(r.json().detail).toMatch(/isn't set up/);
    expect(site.logins()).toBe(3);

    await http.close();
  });
});
