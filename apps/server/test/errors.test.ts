import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { buildHttp } from "../src/http.js";
// @ts-expect-error web modules, plain TS with no DOM deps at import time
import { ApiError, errorText } from "../../web/src/lib/errors.ts";
// @ts-expect-error web module, plain TS with no DOM deps at import time
import { taskInputProblem, taskTitleOf } from "../../web/src/lib/taskInput.ts";

describe("errorText: validation is never a connection error", () => {
  it("shows the server's validation message as-is (tag-only task)", () => {
    const e = new ApiError(400, { error: "validation", message: "Add a task title — #project/personal only sets the project." });
    expect(errorText(e, "Couldn't save it. Check the connection and try again.")).toContain("Add a task title");
    expect(errorText(e)).not.toMatch(/connection/i);
  });
  it("humanizes zod issues when there is no message", () => {
    expect(errorText(new ApiError(400, { issues: [{ path: ["text"], message: "Required" }] }))).toBe("Text is required.");
  });
  it("maps auth, forbidden, not-found, conflict, rate-limit and server errors", () => {
    expect(errorText(new ApiError(401, { error: "unauthorized" }))).toMatch(/signed out/i);
    expect(errorText(new ApiError(403, { error: "csrf" }))).toMatch(/403/);
    expect(errorText(new ApiError(404, { error: "not_found" }))).toMatch(/not found/i);
    expect(errorText(new ApiError(409, { message: "This note changed on disk." }))).toContain("changed on disk");
    expect(errorText(new ApiError(429, {}))).toMatch(/too many/i);
    expect(errorText(new ApiError(500, { error: "internal" }))).toMatch(/server hit an error \(500\)/i);
    expect(errorText(new ApiError(503, {}))).toMatch(/isn't available/i);
  });
  it("only network failures mention reaching the server; raw exceptions never leak", () => {
    expect(errorText(new ApiError(0, { error: "network" }))).toMatch(/couldn't reach your server/i);
    expect(errorText(new TypeError("Failed to fetch"))).toMatch(/couldn't reach your server/i);
    expect(errorText(new SyntaxError("Unexpected token '<' in JSON"))).not.toMatch(/unexpected token/i);
    expect(errorText(new Error("Cannot read properties of undefined (reading 'x')"), "Fallback.")).toBe("Fallback.");
    expect(errorText(null, "Fallback.")).toBe("Fallback.");
  });
  it("keeps the offline-queued message", () => {
    expect(errorText(new ApiError(0, { queued: true, message: "You're offline — saved on this device." }))).toContain("offline");
  });
});

describe("taskInputProblem: inline validation before save", () => {
  it("tag-only input explains the project tag is not a title", () => {
    expect(taskInputProblem("#project/personal")).toMatch(/add a task title.*#project\/personal only sets the project/i);
    expect(taskInputProblem("#groceries")).toMatch(/add a task title/i);
    expect(taskInputProblem("@tomorrow !p1 18:00")).toMatch(/add a task title/i);
  });
  it("real titles pass, with or without tokens", () => {
    expect(taskInputProblem("Call the ISP #project/personal")).toBeNull();
    expect(taskInputProblem("Buy milk @tomorrow !p2")).toBeNull();
    expect(taskInputProblem("")).toBeNull();
    expect(taskTitleOf("1. Buy milk #groceries")).toBe("Buy milk");
  });
  it("uses the server preview title/items when present", () => {
    expect(taskInputProblem("#project/personal", { title: "", items: null })).toMatch(/add a task title/i);
    expect(taskInputProblem("anything", { title: "Real", items: null })).toBeNull();
  });
});

describe("server error bodies carry an actionable message", () => {
  async function setup() {
    const dir = mkdtempSync(join(tmpdir(), "omnicore-errors-"));
    const vault = join(dir, "vault");
    mkdirSync(vault, { recursive: true });
    writeFileSync(join(vault, "Inbox.md"), "# Inbox\n");
    const config = loadConfig({
      VAULT_PATH: vault,
      DATABASE_PATH: join(dir, "app.db"),
      TIMEZONE: "Asia/Riyadh",
      API_TOKEN: "test-token-0123456789abcdef",
      NAG_QUIET_HOURS: "",
    });
    const ctx = createContext(config);
    await ctx.indexer.fullScan();
    return buildHttp(ctx, { logger: false });
  }
  const auth = { authorization: "Bearer test-token-0123456789abcdef", "x-omnicore": "1" };

  it("tag-only task: 400 with a title message, not a bare code", async () => {
    const app = await setup();
    const r = await app.inject({ method: "POST", url: "/api/tasks/many", headers: auth, payload: { text: "#project/personal" } });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toMatchObject({ error: "validation" });
    expect(r.json().message).toMatch(/add a task title/i);
    await app.close();
  });
  it("zod validation, 404 and 401 all carry messages", async () => {
    const app = await setup();
    const bad = await app.inject({ method: "POST", url: "/api/tasks", headers: auth, payload: { text: "" } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toMatch(/text/i);
    const nf = await app.inject({ method: "GET", url: "/api/tasks/nope/detail", headers: auth });
    expect(nf.statusCode).toBe(404);
    expect(nf.json().message).toMatch(/doesn't exist/i);
    const un = await app.inject({ method: "GET", url: "/api/today" });
    expect(un.statusCode).toBe(401);
    expect(un.json().message).toBeTruthy();
    await app.close();
  });

  it("DELETE/POST with an empty JSON body is {} not a 400; bad JSON still 400s", async () => {
    const app = await setup();
    const created = await app.inject({ method: "POST", url: "/api/tasks", headers: auth, payload: { text: "Delete me empty-body" } });
    expect(created.statusCode).toBeLessThan(300);
    const id = created.json().id ?? created.json().task?.id;
    const del = await app.inject({ method: "DELETE", url: `/api/tasks/${id}`, headers: { ...auth, "content-type": "application/json" }, payload: "" });
    expect(del.statusCode).toBeLessThan(300);
    const bad = await app.inject({ method: "POST", url: "/api/tasks", headers: { ...auth, "content-type": "application/json" }, payload: "{nope" });
    expect(bad.statusCode).toBe(400);
    await app.close();
  });
  it("large JSON replies are gzip-compressed when the client accepts it", async () => {
    const app = await setup();
    const r = await app.inject({ method: "GET", url: "/api/settings", headers: { ...auth, "accept-encoding": "gzip" } });
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-encoding"]).toBe("gzip");
    await app.close();
  });
});
