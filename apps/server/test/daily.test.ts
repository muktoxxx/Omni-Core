import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { buildHttp } from "../src/http.js";

const TOKEN = "test-token-0123456789";
async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "omnicore-daily-"));
  const config = loadConfig({ VAULT_PATH: join(dir, "vault"), DATABASE_PATH: join(dir, "app.db"), API_TOKEN: TOKEN, AI_PROVIDER: "none" });
  mkdirSync(join(dir, "vault"), { recursive: true });
  const ctx = createContext(config);
  await ctx.indexer.fullScan();
  return buildHttp(ctx, { logger: false });
}
const H = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };

describe("daily-use API", () => {
  it("bad input is 400, not 500", async () => {
    const app = await setup();
    for (const [url, payload] of [
      ["/api/tasks", { text: "   " }],
      ["/api/tasks/many", { text: "  " }],
      ["/api/tasks", { text: "Impossible 📅 2026-02-31" }],
      ["/api/projects", { name: "   " }],
      ["/api/log", { text: " " }],
    ] as const) {
      const r = await app.inject({ method: "POST", url, headers: H, payload });
      expect(r.statusCode, url).toBe(400);
    }
    const ok = await app.inject({ method: "POST", url: "/api/projects", headers: H, payload: { name: "مشروع المنزل" } });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().slug).toBe("مشروع-المنزل");
    await app.close();
  });
  it("calendar.ics exports open dated tasks only", async () => {
    const app = await setup();
    await app.inject({ method: "POST", url: "/api/tasks", headers: H, payload: { text: "Dentist, check-up; bring card @tomorrow 09:30 #health" } });
    await app.inject({ method: "POST", url: "/api/tasks", headers: H, payload: { text: "No date task" } });
    const r = await app.inject({ method: "GET", url: "/api/calendar.ics", headers: H });
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toContain("text/calendar");
    expect(r.body).toContain("BEGIN:VCALENDAR");
    expect(r.body).toContain("SUMMARY:Dentist\\, check-up\\; bring card");
    expect(r.body).toContain("T093000");
    expect(r.body).not.toContain("No date task");
    const unauth = await app.inject({ method: "GET", url: "/api/calendar.ics" });
    expect(unauth.statusCode).toBe(401);
    await app.close();
  });
  it("short API_TOKEN is refused with a clear error", () => {
    expect(() => loadConfig({ API_TOKEN: "short" })).toThrow(/too short/);
  });
});
