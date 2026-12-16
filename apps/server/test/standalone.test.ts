import { beforeAll, describe, expect, it } from "vitest";

// Minimal localStorage stub so the web standalone engine runs under Node.
// @ts-expect-error test global
globalThis.localStorage = {
  _m: new Map<string, string>(),
  getItem(k: string) { return this._m.get(k) ?? null; },
  setItem(k: string, v: string) { this._m.set(k, v); },
  removeItem(k: string) { this._m.delete(k); },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let engine: any, sync: any;
beforeAll(async () => {
  // @ts-expect-error web module
  engine = await import("../../web/src/lib/local/engine.ts");
  // @ts-expect-error web module
  sync = await import("../../web/src/lib/local/sync.ts");
});

describe("standalone local engine", () => {
  it("creates, boards and completes tasks offline with parsing", async () => {
    const t = await engine.localReq("POST", "/tasks", { text: "Buy cables tomorrow 18:00 !p1 #errands @home" });
    expect(t.title).toBe("Buy cables");
    expect(t.priority).toBe(1);
    expect(t.projectSlug).toBe("home");
    expect(t.dueTime).toBe("18:00");
    const board = await engine.localReq("GET", "/today/board");
    expect(board.counts.open).toBeGreaterThan(0);
    const done = await engine.localReq("POST", `/tasks/${t.id}/actions/done`);
    expect(done.summary).toContain("Buy cables");
    const detail = await engine.localReq("GET", `/tasks/${t.id}/detail`);
    expect(detail.status).toBe("done");
  });

  it("rejects a tag-only task with a human message", async () => {
    await expect(engine.localReq("POST", "/tasks", { text: "#only-a-tag" })).rejects.toMatchObject({ status: 400 });
  });

  it("notes round-trip with checksum guard and backlinks", async () => {
    const a = await engine.localReq("POST", "/notes", { title: "Alpha", content: "# Alpha\nSee [[Beta]]" });
    await engine.localReq("POST", "/notes", { title: "Beta", content: "# Beta" });
    const detail = await engine.localReq("GET", `/notes/${a.id}`);
    expect(detail.outgoing[0].targetId).toBeTruthy();
    await expect(engine.localReq("PUT", `/notes/${a.id}`, { content: "# Alpha v2", checksum: "stale" })).rejects.toMatchObject({ status: 409 });
    const saved = await engine.localReq("PUT", `/notes/${a.id}`, { content: "# Alpha v2", checksum: detail.checksum });
    expect(saved.content).toContain("v2");
  });

  it("habits tick, prayer needs location then computes times", async () => {
    const { habits } = await engine.localReq("POST", "/habits", { template: "water" });
    const water = habits.find((h: { template: string }) => h.template === "water");
    const logged = await engine.localReq("POST", `/habits/${water.id}/log`, { amount: 8 });
    expect(logged.habits.find((h: { id: string }) => h.id === water.id).doneToday).toBe(true);
    const p = await engine.localReq("POST", "/habits", { template: "prayer", config: { lat: 24.7136, lng: 46.6753, locationLabel: "Riyadh" } });
    const prayer = p.habits.find((h: { template: string }) => h.template === "prayer");
    expect(prayer.prayer.needsLocation).toBe(false);
    expect(prayer.prayer.times).toHaveLength(5);
    expect(prayer.prayer.times[0].time).toMatch(/^\d{2}:\d{2}$/);
  });

  it("capture parses deterministically without AI and applies", async () => {
    const cap = await engine.localReq("POST", "/capture/understand", { text: "Call supplier tomorrow" });
    expect(cap.actions[0].kind).toBe("task");
    const applied = await engine.localReq("POST", "/capture/apply", { captureId: cap.id, actions: cap.actions });
    expect(applied.applied[0].title).toContain("Call supplier");
  });

  it("vault files are Obsidian Markdown and import merges by anchor", async () => {
    const files = engine.vaultFiles();
    expect(files.some((f: { path: string }) => f.path === "projects/home.md")).toBe(true);
    const before = (await engine.localReq("GET", "/today/board")).counts.open;
    const result = engine.importVaultFiles([
      { path: "projects/ccna.md", content: "# CCNA\n\n- [ ] Day 1 lesson 📅 2026-12-20 ^oc-test1234\n- [x] Setup done ^oc-test5678\n" },
      { path: "notes/imported.md", content: "# Imported\nhello" },
    ]);
    expect(result.tasks).toBe(2);
    expect(result.notes).toBe(1);
    // Re-import same files: no duplicates (anchor merge).
    const again = engine.importVaultFiles([{ path: "projects/ccna.md", content: "# CCNA\n\n- [ ] Day 1 lesson 📅 2026-12-20 ^oc-test1234\n" }]);
    expect(again.tasks).toBe(0);
    const after = (await engine.localReq("GET", "/today/board")).counts.open;
    expect(after).toBe(before + 1);
  });

  it("snapshot export/import merges with conflict reporting", async () => {
    const json = sync.exportSnapshotJson();
    const parsed = JSON.parse(json);
    parsed.state.tasks[0].title = "Changed elsewhere";
    parsed.state.tasks[0].updatedAt = new Date(Date.now() + 60000).toISOString();
    const { conflicts } = sync.importSnapshotJson(JSON.stringify(parsed));
    expect(conflicts.length).toBeGreaterThan(0);
    const search = await engine.localReq("GET", "/search?q=Changed%20elsewhere");
    expect(search.tasks.length).toBe(1);
  });

  it("notification schedule comes from local due tasks", async () => {
    const future = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    await engine.localReq("POST", "/tasks", { text: `Future reminder ${future} 09:00` });
    const { schedule } = await engine.localReq("GET", "/notifications/schedule");
    expect(schedule.some((n: { title: string }) => n.title.includes("Future reminder"))).toBe(true);
  });

  it("plan import previews and applies idempotently", async () => {
    const plan = { format: "omnicore-plan", version: 1, name: "P", project: "PlanProj", tasks: [{ title: "Plan task one" }], habit: { name: "PlanHabit", template: "coding" }, notes: [{ title: "PlanNote" }] };
    const preview = await engine.localReq("POST", "/plan/preview", plan);
    expect(preview.preview.tasks.new).toBe(1);
    const applied = await engine.localReq("POST", "/plan/import", plan);
    expect(applied.result.tasksCreated).toBe(1);
    const again = await engine.localReq("POST", "/plan/import", plan);
    expect(again.result.tasksCreated).toBe(0);
  });
});
