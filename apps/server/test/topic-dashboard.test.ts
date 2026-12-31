import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { buildHttp } from "../src/http.js";

const MAIN = "topic-test-main-token-0123456789";
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "omnicore-topic-"));
  const vault = join(dir, "vault");
  mkdirSync(vault, { recursive: true });
  const config = loadConfig({
    VAULT_PATH: vault, DATABASE_PATH: join(dir, "data", "app.db"),
    TIMEZONE: "Asia/Riyadh", AI_PROVIDER: "none", API_TOKEN: MAIN,
  });
  const ctx = createContext(config);
  const http = await buildHttp(ctx);
  return { ctx, http, main: bearer(MAIN) };
}

describe("topic + template + work dashboard API", () => {
  it("PUT topic partial, template dedupe, dashboard aggregate", async () => {
    const { ctx, http, main } = await setup();
    await ctx.tasks.createProject("Site work");
    await ctx.tasks.setProjectWorkInfo("site-work", { workType: "LV install", quoteNo: "Q-9" });
    const task = await ctx.tasks.create({ text: "Cable tray", projectSlug: "site-work" });

    let r = await http.inject({
      method: "PUT", url: `/api/tasks/${task.id}/topic`, headers: main,
      payload: { label: "waiting_client", cost: 450, material: "Tray", supplier: "Acme" },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({
      status: "blocked",
      topicMeta: { label: "waiting_client", cost: 450, material: "Tray", supplier: "Acme", dependsOnId: null },
      followUp: { intervalDays: 3 },
    });

    // Partial: cost only, label/supplier survive; updatedAt round-trips.
    r = await http.inject({
      method: "PUT", url: `/api/tasks/${task.id}/topic`, headers: main,
      payload: { cost: 400, updatedAt: r.json().topicMeta.updatedAt },
    });
    expect(r.json().topicMeta).toMatchObject({ label: "waiting_client", cost: 400, supplier: "Acme" });

    r = await http.inject({
      method: "PUT", url: `/api/tasks/${task.id}/topic`, headers: main,
      payload: { label: "bogus" },
    });
    expect(r.statusCode).toBe(400);
    r = await http.inject({
      method: "PUT", url: `/api/tasks/${task.id}/topic`, headers: main,
      payload: { dependsOnId: task.id },
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().message).toMatch(/itself/);

    // Template: existing title deduped case-insensitively.
    r = await http.inject({
      method: "POST", url: "/api/projects/site-work/template", headers: main,
      payload: { topics: ["cable TRAY", "Panel", "Testing"] },
    });
    expect(r.statusCode).toBe(201);
    expect(r.json().created.map((t: { title: string }) => t.title)).toEqual(["Panel", "Testing"]);
    expect(r.json().created[0].topicMeta.label).toBe("not_started");
    expect(r.json().skipped).toEqual(["cable TRAY"]);
    r = await http.inject({
      method: "POST", url: "/api/projects/site-work/template", headers: main,
      payload: { topics: ["Panel"] },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ created: [], skipped: ["Panel"] });
    r = await http.inject({
      method: "POST", url: "/api/projects/nope/template", headers: main,
      payload: { topics: ["Panel"] },
    });
    expect(r.statusCode).toBe(404);

    // Cards carry topicMeta.
    const detail = (await http.inject({ url: "/api/projects/site-work", headers: main })).json();
    const card = detail.openTasks.find((t: { id: string }) => t.id === task.id);
    expect(card.topicMeta).toMatchObject({ label: "waiting_client", cost: 400, supplier: "Acme" });

    r = await http.inject({ url: "/api/dashboard/work", headers: main });
    expect(r.statusCode).toBe(200);
    const dash = r.json();
    expect(dash.projects).toHaveLength(1);
    expect(dash.projects[0]).toMatchObject({
      slug: "site-work", workType: "LV install", quoteNo: "Q-9",
      open: 3, waitingClient: 1, waiting: 1, costTotal: 400, stale: false,
    });
    expect(dash.totals).toMatchObject({ projects: 1, open: 3, waiting: 1, costTotal: 400 });

    // {label:null} alone clears the whole meta.
    r = await http.inject({
      method: "PUT", url: `/api/tasks/${task.id}/topic`, headers: main,
      payload: { label: null },
    });
    expect(r.json().topicMeta).toBeNull();
    await http.close();
  });

  it("read token: dashboard gated 403 scope, cost/supplier scrubbed from cards", async () => {
    const { ctx, http, main } = await setup();
    await ctx.tasks.createProject("Site work");
    const task = await ctx.tasks.create({ text: "Cable tray", projectSlug: "site-work" });
    await ctx.tasks.setTopicMeta(task.id, { label: "in_progress", cost: 777, supplier: "Secret Supplier" });

    const read = (await http.inject({
      method: "POST", url: "/api/account/tokens", headers: main,
      payload: { name: "agent read", scope: "read" },
    })).json();
    const rt = bearer(read.token);

    const gated = await http.inject({ url: "/api/dashboard/work", headers: rt });
    expect(gated.statusCode).toBe(403);
    expect(gated.json().error).toBe("read_token_scope");

    for (const url of ["/api/projects/site-work", `/api/tasks/${task.id}/detail`, "/api/today/board", "/api/board"]) {
      const r = await http.inject({ url, headers: rt });
      expect(r.statusCode, url).toBe(200);
      expect(r.body, url).not.toContain("Secret Supplier");
      expect(r.body, url).not.toContain("777");
    }
    const detail = (await http.inject({ url: "/api/projects/site-work", headers: rt })).json();
    const card = detail.openTasks.find((t: { id: string }) => t.id === task.id);
    expect(card.topicMeta).toMatchObject({ label: "in_progress", cost: null, supplier: null });

    // Main token still sees everything.
    const full = await http.inject({ url: "/api/dashboard/work", headers: main });
    expect(full.statusCode).toBe(200);
    expect(full.json().totals.costTotal).toBe(777);
    await http.close();
  });
});
