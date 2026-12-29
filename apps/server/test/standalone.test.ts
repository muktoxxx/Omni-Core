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

  it("spaced project names in quick-add (existing, quoted new, underscore)", async () => {
    await engine.localReq("POST", "/projects", { name: "harbor view" });
    const preview = await engine.localReq("POST", "/parse", { text: "#project/harbor view" });
    expect(preview).toMatchObject({ title: "", project: "harbor-view", projectTitle: "harbor view" });
    const t = await engine.localReq("POST", "/tasks", { text: "Call supplier #project/harbor view" });
    expect(t).toMatchObject({ title: "Call supplier", projectSlug: "harbor-view", projectTitle: "harbor view" });
    const u = await engine.localReq("POST", "/tasks", { text: "Email quote #project/harbor_view" });
    expect(u).toMatchObject({ title: "Email quote", projectSlug: "harbor-view" });
    const q = await engine.localReq("POST", "/tasks", { text: 'Site visit #project/"new site office"' });
    expect(q).toMatchObject({ title: "Site visit", projectSlug: "new-site-office", projectTitle: "new site office" });
    // Slug collision: hyphen/underscore variants are the same project,
    // never a duplicate, and the original spaced title is kept.
    await engine.localReq("POST", "/projects", { name: "harbor-view" });
    await engine.localReq("POST", "/projects", { name: "harbor_view" });
    const hv = engine.snapshot().projects.filter((p: any) => p.slug === "harbor-view");
    expect(hv).toHaveLength(1);
    expect(hv[0].title).toBe("harbor view");
    // Empty/unterminated quotes assign no project and invent none.
    const before = engine.snapshot().projects.length;
    const e = await engine.localReq("POST", "/tasks", { text: 'Email quote #project/""' });
    expect(e.title).toBe("Email quote");
    expect(e.projectSlug ?? null).toBeNull();
    const un = await engine.localReq("POST", "/parse", { text: 'Call #project/"harbor view' });
    expect(un).toMatchObject({ title: "Call harbor view", project: null });
    expect(engine.snapshot().projects).toHaveLength(before);
    // Edit preserves the spaced project.
    const edited = await engine.localReq("PATCH", `/tasks/${t.id}`, { title: "Call supplier about the view" });
    expect(edited).toMatchObject({ title: "Call supplier about the view", projectSlug: "harbor-view" });
    // Standalone quoted-create syncs by slug: the vault file is
    // projects/<slug>.md (the server's project identity), and a snapshot
    // carrying the same slug under a different id merges into the one
    // existing project instead of duplicating it.
    const file = engine.vaultFiles().find((f: any) => f.path === "projects/new-site-office.md");
    expect(file).toBeTruthy();
    expect(file.content).toContain("# new site office");
    const remote = engine.snapshot();
    const rp = remote.projects.find((p: any) => p.slug === "new-site-office");
    rp.id = "proj-from-server";
    sync.mergeSnapshot(remote);
    expect(engine.snapshot().projects.filter((p: any) => p.slug === "new-site-office")).toHaveLength(1);
    // Vault import of a spaced project's file merges by slug path too:
    // re-importing the exported file creates no second project.
    const countBefore = engine.snapshot().projects.length;
    engine.importVaultFiles([file]);
    expect(engine.snapshot().projects).toHaveLength(countBefore);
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
    // v0.9.10 parity with server: explicit kind on every entry.
    for (const n of schedule) expect(["task", "prayer", "unmarked"]).toContain(n.kind);
    expect(schedule.find((n: { title: string }) => n.title.includes("Future reminder")).kind).toBe("task");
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

describe("standalone engine/sync hardening", () => {
  const reset = () => { (globalThis as any).localStorage._m.clear(); engine.reloadState(); };
  const sha = async (s: string) => (await import("node:crypto")).createHash("sha256").update(s).digest("hex");

  it("sha256Hex matches node:crypto (server vault-sync hashes), incl. unicode", async () => {
    expect(engine.sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(engine.sha256Hex("")).toBe(await sha(""));
    expect(engine.sha256Hex("# مشروع 📅 2026-12-20\n- [ ] مهمة")).toBe(await sha("# مشروع 📅 2026-12-20\n- [ ] مهمة"));
    expect(engine.checksum("x")).toBe(engine.sha256Hex("x"));
    expect(engine.isSha256(engine.sha256Hex("x"))).toBe(true);
    expect(engine.isSha256("deadbeef")).toBe(false);
  });

  it("corrupt state is quarantined raw, not silently overwritten", () => {
    reset();
    (globalThis as any).localStorage.setItem("oc-local-v1", "{broken json!!");
    const st = engine.reloadState();
    expect(st.tasks).toEqual([]);
    expect((globalThis as any).localStorage.getItem(engine.CORRUPT_KEY)).toBe("{broken json!!");
    (globalThis as any).localStorage.setItem("oc-local-v1", JSON.stringify({ tasks: "nope" }));
    engine.reloadState();
    expect((globalThis as any).localStorage.getItem(engine.CORRUPT_KEY)).toContain('"tasks":"nope"');
    (globalThis as any).localStorage.setItem("oc-local-v1", JSON.stringify({ version: 1, tasks: [], notes: [], projects: [], habits: [] }));
    const old = engine.reloadState();
    expect(old.ink).toEqual({}); expect(old.tombstones).toEqual([]); expect(old.ai.apiKey).toBe("");
  });

  it("snapshot export strips ai.apiKey and import never adopts one", async () => {
    reset();
    const st = engine.load(); st.ai = { baseUrl: "http://localhost:11434", model: "m", apiKey: "sk-secret-123" }; engine.save();
    const json = sync.exportSnapshotJson();
    expect(json).not.toContain("sk-secret-123");
    expect(engine.snapshot().ai.apiKey).toBe("");
    expect(engine.load().ai.apiKey).toBe("sk-secret-123");
    const parsed = JSON.parse(json); parsed.state.ai.apiKey = "sk-attacker";
    sync.importSnapshotJson(JSON.stringify(parsed));
    expect(engine.load().ai.apiKey).toBe("sk-secret-123");
  });

  it("ink and visit attachments persist in state across reload", async () => {
    reset();
    const note = await engine.localReq("POST", "/notes", { title: "Sketch", content: "# Sketch" });
    const saved = await engine.localReq("POST", `/notes/${note.id}/ink`,
      { inkId: "ink-test1234", doc: { version: 1, width: 1200, height: 1600, strokes: [{ tool: "pen", color: "#000", size: 2, points: [] }] }, pngBase64: "aGVsbG8=" });
    expect(saved.pngPath).toBe("assets/ink/ink-test1234.png");
    const proj = await engine.localReq("POST", "/projects", { name: "Site" });
    const visit = await engine.localReq("POST", `/projects/${proj.slug}/visits`, { site: "Plant", date: "2026-12-17" });
    await engine.localReq("POST", `/projects/${proj.slug}/visits/${visit.id}/attachments`, { filename: "photo.jpg", contentBase64: "aGVsbG8=" });
    engine.reloadState();
    const ink = await engine.localReq("GET", `/notes/${note.id}/ink/ink-test1234`);
    expect(ink.doc.strokes).toHaveLength(1); expect(ink.pngBase64).toBe("aGVsbG8=");
    const detail = await engine.localReq("GET", `/notes/${note.id}`);
    expect(detail.content).toContain("![[assets/ink/ink-test1234.png]]");
    const att = Object.values(engine.load().attachments) as any[];
    expect(att).toHaveLength(1); expect(att[0].contentBase64).toBe("aGVsbG8="); expect(att[0].filename).toBe("photo.jpg");
    await expect(engine.localReq("POST", `/projects/${proj.slug}/visits/${visit.id}/attachments`, { filename: "x.jpg", contentBase64: "!!!" }))
      .rejects.toMatchObject({ status: 400 });
  });

  it("AI url normalization, timeout, error mapping and empty answers", async () => {
    reset();
    expect(engine.normalizeAiBaseUrl("localhost:11434")).toBe("http://localhost:11434");
    expect(engine.normalizeAiBaseUrl(" http://192.168.1.10:11434/v1/ ")).toBe("http://192.168.1.10:11434");
    expect(engine.normalizeAiBaseUrl("https://api.example.com/v1/chat/completions")).toBe("https://api.example.com");
    expect(() => engine.normalizeAiBaseUrl("ftp://x")).toThrowError(expect.objectContaining({ status: 400, body: expect.objectContaining({ reason: "invalid-url" }) }));
    expect(() => engine.normalizeAiBaseUrl("")).toThrowError(expect.objectContaining({ status: 400 }));
    const st = engine.load(); st.ai = { baseUrl: "localhost:11434/v1", model: "llama", apiKey: "" }; engine.save();
    const realFetch = globalThis.fetch; const seen: string[] = [];
    const mock = (impl: any) => { globalThis.fetch = async (url: any, init: any) => { seen.push(String(url)); expect(init.signal).toBeTruthy(); return impl(); }; };
    try {
      mock(async () => new Response(JSON.stringify({ choices: [{ message: { content: [{ text: "hi " }, { text: "there" }] } }] }), { status: 200 }));
      expect((await engine.localReq("POST", "/ai/ask", { q: "hello world" })).answer).toBe("hi there");
      expect(seen[0]).toBe("http://localhost:11434/v1/chat/completions");
      for (const [status, reason] of [[401, "auth"], [404, "not-found"], [429, "rate-limited"], [500, "upstream"]] as const) {
        mock(async () => new Response("nope", { status }));
        await expect(engine.localReq("POST", "/ai/ask", { q: "hello world" })).rejects.toMatchObject({ body: { reason } });
      }
      mock(async () => new Response(JSON.stringify({ choices: [{ message: { content: "  " } }] }), { status: 200 }));
      await expect(engine.localReq("POST", "/ai/ask", { q: "hello world" })).rejects.toMatchObject({ status: 502, body: { reason: "empty" } });
      mock(async () => new Response("<html>not json", { status: 200 }));
      await expect(engine.localReq("POST", "/ai/ask", { q: "hello world" })).rejects.toMatchObject({ body: { reason: "invalid-response" } });
      mock(async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); });
      await expect(engine.localReq("POST", "/ai/ask", { q: "hello world" })).rejects.toMatchObject({ body: { reason: "timeout" } });
      mock(async () => { throw new TypeError("fetch failed"); });
      await expect(engine.localReq("POST", "/ai/ask", { q: "hello world" })).rejects.toMatchObject({ body: { reason: "network" } });
    } finally { globalThis.fetch = realFetch; }
  });

  it("PATCH whitelists reject unknown/invalid fields (task, idea, visit, plan)", async () => {
    reset();
    const t = await engine.localReq("POST", "/tasks", { text: "Patch me" });
    for (const patch of [{ id: "hacked" }, { anchor: "oc-x" }, { progress: 50 }, { remarks: [] }, {}, { priority: 9 }, { priority: 1.5 },
      { status: "nope" }, { title: "  " }, { dueDate: "2026-02-30" }, { dueTime: "25:00" }, { pinned: "yes" }])
      await expect(engine.localReq("PATCH", `/tasks/${t.id}`, patch)).rejects.toMatchObject({ status: 400 });
    const ok = await engine.localReq("PATCH", `/tasks/${t.id}`, { title: "Patched", priority: 1, dueDate: "2026-12-20", dueTime: "09:30", pinned: true, status: "in_progress" });
    expect(ok.title).toBe("Patched"); expect(ok.id).toBe(t.id); expect(ok.priority).toBe(1);
    const proj = await engine.localReq("POST", "/projects", { name: "P" });
    const idea = await engine.localReq("POST", `/projects/${proj.slug}/ideas`, { text: "Idea" });
    await expect(engine.localReq("PATCH", `/projects/${proj.slug}/ideas/${idea.id}`, { id: "x" })).rejects.toMatchObject({ status: 400 });
    expect((await engine.localReq("PATCH", `/projects/${proj.slug}/ideas/${idea.id}`, { pinned: true })).pinned).toBe(true);
    const visit = await engine.localReq("POST", `/projects/${proj.slug}/visits`, { site: "S", date: "2026-12-17" });
    await expect(engine.localReq("PATCH", `/projects/${proj.slug}/visits/${visit.id}`, { attachments: [] })).rejects.toMatchObject({ status: 400 });
    await expect(engine.localReq("PATCH", `/projects/${proj.slug}/visits/${visit.id}`, { date: "2026-13-01" })).rejects.toMatchObject({ status: 400 });
    await expect(engine.localReq("POST", `/tasks/${t.id}/plan`, { snoozeCount: 99 })).rejects.toMatchObject({ status: 400 });
    expect((await engine.localReq("POST", `/tasks/${t.id}/plan`, { sessionMinutes: 50 })).plan.sessionMinutes).toBe(50);
  });

  it("deletion tombstones stop resurrection via vault import and snapshot merge; undo clears", async () => {
    reset();
    const t = await engine.localReq("POST", "/tasks", { text: "Delete me @proj" });
    const note = await engine.localReq("POST", "/notes", { title: "Gone", content: "# Gone" });
    const del = await engine.localReq("DELETE", `/tasks/${t.id}`);
    await engine.localReq("DELETE", `/notes/${note.id}`);
    expect(engine.load().tombstones.map((x: any) => x.kind).sort()).toEqual(["note", "task"]);
    engine.importVaultFiles([
      { path: "projects/proj.md", content: `# Proj\n\n- [ ] Delete me ^${t.anchor}\n` },
      { path: note.path, content: "# Gone\nback from the server" },
    ]);
    expect(engine.load().tasks.some((x: any) => x.anchor === t.anchor)).toBe(false);
    expect(engine.load().notes.some((n: any) => n.path === note.path)).toBe(false);
    const stale = engine.snapshot(); stale.tasks.push(t); stale.notes.push(note); stale.tombstones = [];
    sync.mergeSnapshot(stale);
    expect(engine.load().tasks.some((x: any) => x.id === t.id)).toBe(false);
    const keep = await engine.localReq("POST", "/notes", { title: "Keep?", content: "# Keep" });
    const remote = engine.snapshot();
    remote.tombstones = [{ kind: "note", id: keep.id, path: keep.path, deletedAt: new Date(Date.now() + 1000).toISOString() }];
    sync.mergeSnapshot(remote);
    expect(engine.load().notes.some((n: any) => n.id === keep.id)).toBe(false);
    await engine.localReq("POST", "/undo", { token: del.undo });
    expect(engine.load().tasks.some((x: any) => x.id === t.id)).toBe(true);
    expect(engine.tombstoneFor("task", { id: t.id })).toBeUndefined();
  });

  it("snapshot merge keeps the losing version as a conflict note", async () => {
    reset();
    const note = await engine.localReq("POST", "/notes", { title: "Doc", content: "# Doc\nlocal version" });
    const remote = engine.snapshot();
    remote.notes[0].content = "# Doc\nremote version";
    remote.notes[0].updatedAt = new Date(Date.now() + 60000).toISOString();
    const { conflicts } = sync.mergeSnapshot(remote);
    expect(conflicts.length).toBeGreaterThan(0);
    const notes = engine.load().notes;
    expect(notes.find((n: any) => n.id === note.id).content).toContain("remote version");
    const copy = notes.find((n: any) => n.path.startsWith("notes/conflicts/"));
    expect(copy?.content).toContain("local version");
    sync.mergeSnapshot(remote);
    expect(engine.load().notes.filter((n: any) => n.path.startsWith("notes/conflicts/"))).toHaveLength(1);
  });

  it("server sync: sha256 bases, conflict copy as note (no project merge), legacy base", async () => {
    reset();
    await engine.localReq("POST", "/tasks", { text: "Local task @alpha" });
    const localFile = engine.vaultFiles().find((f: any) => f.path === "projects/alpha.md");
    const remoteContent = "# Alpha\n\n- [ ] Remote task ^oc-remote99\n";
    const remoteHash = await sha(remoteContent);
    const realFetch = globalThis.fetch; const puts: any[] = [];
    const server = (files: { path: string; hash: string }[], contents: Record<string, string>) => {
      globalThis.fetch = async (url: any, init: any = {}) => {
        const u = String(url);
        if (u.includes("/vault-sync/list")) return Response.json({ files });
        if (init.method === "PUT") { puts.push(JSON.parse(init.body)); return Response.json({ ok: true }); }
        const path = decodeURIComponent(u.split("path=")[1]);
        return Response.json({ contentBase64: Buffer.from(contents[path]).toString("base64") });
      };
    };
    try {
      engine.load().sync.server.hashes = { "projects/alpha.md": "legacy-djb2" }; engine.save();
      server([{ path: "projects/alpha.md", hash: await sha(localFile.content) }], {});
      let r = await sync.syncServer({ url: "http://srv", token: "t" });
      expect(r).toMatchObject({ pushed: 0, pulled: 0, conflicts: [] });
      expect(engine.load().sync.server.hashes["projects/alpha.md"]).toBe(await sha(localFile.content));
      engine.load().sync.server.hashes = { "projects/alpha.md": await sha("# Alpha\nold base\n") }; engine.save();
      server([{ path: "projects/alpha.md", hash: remoteHash }], { "projects/alpha.md": remoteContent });
      r = await sync.syncServer({ url: "http://srv", token: "t" });
      expect(r.conflicts).toEqual(["projects/alpha.md"]); expect(r.pushed).toBe(1);
      expect(puts.at(-1).baseHash).toBe(remoteHash);
      expect(engine.load().tasks.some((t: any) => t.title === "Remote task")).toBe(false);
      expect(engine.load().projects.some((p: any) => p.slug.includes("conflict"))).toBe(false);
      const copy = engine.load().notes.find((n: any) => n.path.startsWith("notes/conflicts/"));
      expect(copy?.content).toContain("Remote task");
      expect(engine.load().sync.server.hashes["projects/alpha.md"]).toBe(await sha(localFile.content));
      const gone = await engine.localReq("POST", "/notes", { title: "Gone", content: "# Gone" });
      await engine.localReq("DELETE", `/notes/${gone.id}`);
      server([{ path: gone.path, hash: await sha("# Gone") }], { [gone.path]: "# Gone" });
      r = await sync.syncServer({ url: "http://srv", token: "t" });
      expect(engine.load().notes.some((n: any) => n.path === gone.path)).toBe(false);
    } finally { globalThis.fetch = realFetch; }
  });

  it("importVaultFiles treats conflict copies as notes only", () => {
    reset();
    const r = engine.importVaultFiles([{ path: "projects/alpha.conflict-dev1.md", content: "# Alpha\n\n- [ ] Sneaky ^oc-sneak123\n" }]);
    expect(r.projects).toBe(0); expect(r.tasks).toBe(0); expect(r.notes).toBe(1);
    expect(engine.load().projects).toHaveLength(0);
    expect(engine.load().notes[0].path).toBe("projects/alpha.conflict-dev1.md");
  });

  it("plan import accepts the server format (kind, project object, bookedStart)", async () => {
    reset();
    const future = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    const plan = { kind: "omnicore-plan", version: 1, name: "CCNA", timezone: "Asia/Riyadh", project: { name: "CCNA Study" },
      weeklyGoal: { label: "Lessons", target: 12, unit: "lessons/week" },
      habit: { name: "Study habit", template: "coding", config: { dailyTarget: 90 } },
      tasks: [
        { title: "Day 1 lesson", dueDate: future, dueTime: "21:30", priority: 2, tags: ["lesson"], note: "Learned:",
          bookedStart: { date: future, time: "19:00", timezone: "Asia/Riyadh", sessionMinutes: 50, trigger: "After dinner", firstStep: "Open video" } },
        { title: "Other project task", project: "Side", bookedStart: { date: "2020-01-01", time: "09:00" } },
      ],
      notes: [{ title: "Plan note", content: "# Plan note\nhello" }] };
    const preview = await engine.localReq("POST", "/plan/preview", plan);
    expect(preview.preview.project).toBe("CCNA Study");
    expect(preview.preview.tasks.bookedStarts).toBe(2);
    const applied = await engine.localReq("POST", "/plan/import", plan);
    expect(applied.result.tasksCreated).toBe(2);
    expect(applied.result.bookedStartsSet).toBe(1);
    expect(applied.result.bookedStartsSkippedPast).toBe(1);
    const task = engine.load().tasks.find((t: any) => t.title === "Day 1 lesson");
    expect(task.projectSlug).toBe("ccna-study"); expect(task.tags).toEqual(["lesson"]);
    expect(task.remarks[0].text).toBe("Learned:");
    expect(engine.load().plans[task.id].startAt).toBe(`${future}T16:00:00.000Z`);
    expect(engine.load().plans[task.id].triggerText).toBe("After dinner");
    expect(engine.load().habits[0].config.dailyTarget).toBe(90);
    const again = await engine.localReq("POST", "/plan/import", plan);
    expect(again.result.tasksCreated).toBe(0);
    await expect(engine.localReq("POST", "/plan/import", { ...plan, kind: "other" })).rejects.toMatchObject({ status: 400 });
    await expect(engine.localReq("POST", "/plan/import", { kind: "omnicore-plan", version: 1, name: "X", project: { name: "X" },
      tasks: [{ title: "Bad", bookedStart: { date: "2026-02-30", time: "09:00" } }] })).rejects.toMatchObject({ status: 400 });
    const format = await engine.localReq("GET", "/plan/format");
    expect(format.example.kind).toBe("omnicore-plan");
    expect(format.example.project).toEqual({ name: "My project" });
    expect(format.example.tasks[0].bookedStart.time).toBe("19:00");
  });

  it("migration merge: habits/health/settings, idempotent, local edits and secrets protected", async () => {
    reset();
    const data = {
      habits: [{ id: "hab-prayer", name: "Prayer", template: "prayer",
        config: { unit: "prayers", dailyTarget: 5, method: "umm-al-qura", lat: 21.4, lng: 39.8 },
        createdAt: "2026-12-01T00:00:00.000Z",
        days: { "2026-12-15": 5, "2026-12-16": 3 },
        prayers: { "2026-12-15": { fajr: true, dhuhr: true }, "2026-12-16": { fajr: true } },
        qadaCleared: { fajr: 2 } },
      { id: "hab-water", name: "Water", template: "water", config: { unit: "glasses", dailyTarget: 8 },
        days: { "2026-12-16": 8 }, prayers: {}, qadaCleared: {} }],
      health: [{ day: "2026-12-16", source: "health-connect", steps: 9000, sleepHours: 7,
        updatedAt: "2026-12-16T20:00:00.000Z" }],
      prefs: { name: "mukto", pausedUntil: null },
      settings: { name: "mukto", timezone: "Asia/Riyadh", quietHours: "22:00-06:00", theme: "dark",
        accent: "violet", apiToken: "should-never-import", clientSecret: "nope" },
      ai: { baseUrl: "http://192.168.1.10:11434", model: "qwen3:4b-instruct", apiKey: "secret-key" },
      drive: { clientId: "abc.apps.googleusercontent.com", clientSecret: "drive-secret" },
    };
    const first = sync.mergeMigration(data);
    expect(first).toEqual({ habits: 2, habitDays: 6, healthDays: 1, settings: 7 });
    const st = engine.load();
    expect(st.habits.find((h: any) => h.id === "hab-prayer").qadaCleared.fajr).toBe(2);
    expect(st.habits.find((h: any) => h.id === "hab-prayer").config.lat).toBe(21.4);
    expect(st.health[0].steps).toBe(9000);
    expect(st.prefs.name).toBe("mukto"); expect(st.prefs.theme).toBe("dark");
    expect(st.settings.QUIET_HOURS).toBe("22:00-06:00");
    expect(st.ai.baseUrl).toContain("192.168.1.10"); expect(st.ai.apiKey).toBe("");
    expect(JSON.stringify(st)).not.toContain("secret-key");
    expect(JSON.stringify(st)).not.toContain("should-never-import");
    // Idempotent re-import: nothing new, no duplicates.
    expect(sync.mergeMigration(data)).toEqual({ habits: 0, habitDays: 0, healthDays: 0, settings: 0 });
    expect(engine.load().habits).toHaveLength(2);
    // Local edits after migration are not clobbered by re-import.
    const local = engine.load();
    local.prefs.theme = "light"; local.settings.theme = "light";
    local.habits.find((h: any) => h.id === "hab-water").days["2026-12-16"] = 10;
    engine.save();
    expect(sync.mergeMigration(data).settings).toBe(0);
    expect(engine.load().prefs.theme).toBe("light");
    expect(engine.load().habits.find((h: any) => h.id === "hab-water").days["2026-12-16"]).toBe(10);
  });
});

describe("standalone project reorder", () => {
  it("reorders project tasks and the rendered project note, refuses stale lists", async () => {
    const proj = await engine.localReq("POST", "/projects", { name: "Smart-home" });
    const a = await engine.localReq("POST", "/tasks", { text: "Remove old entities", projectSlug: proj.slug });
    const b = await engine.localReq("POST", "/tasks", { text: "Create new VM", projectSlug: proj.slug });
    await engine.localReq("POST", `/projects/${proj.slug}/reorder`, { order: [b.id, a.id] });
    const detail = await engine.localReq("GET", `/projects/${proj.slug}`);
    expect(detail.openTasks.map((t: any) => t.id)).toEqual([b.id, a.id]);
    const note = engine.vaultFiles().find((f: any) => f.path === `projects/${proj.slug}.md`);
    expect(note.content.indexOf("Create new VM")).toBeLessThan(note.content.indexOf("Remove old entities"));
    await expect(engine.localReq("POST", `/projects/${proj.slug}/reorder`, { order: [a.id] })).rejects.toMatchObject({ status: 400 });
  });
});

describe("standalone manual order everywhere", () => {
  it("scoped order, projects, habits, ideas, subtasks persist", async () => {
    const a = await engine.localReq("POST", "/tasks", { text: "Order alpha" });
    const b = await engine.localReq("POST", "/tasks", { text: "Order bravo" });
    await engine.localReq("POST", "/reorder", { scope: "board:ready", order: [b.id, a.id] });
    const board = await engine.localReq("GET", "/board");
    const readyIds = board.ready.map((t: any) => t.id);
    expect(readyIds.indexOf(b.id)).toBeLessThan(readyIds.indexOf(a.id));
    await expect(engine.localReq("POST", "/reorder", { scope: "evil", order: [] })).rejects.toMatchObject({ status: 400 });

    const projects = await engine.localReq("GET", "/projects");
    if (projects.length > 1) {
      const reversed = [...projects].reverse().map((p: any) => p.id);
      await engine.localReq("POST", "/projects/reorder", { order: reversed });
      expect((await engine.localReq("GET", "/projects")).map((p: any) => p.id)).toEqual(reversed);
    }
    const habits = (await engine.localReq("GET", "/habits")).habits;
    if (habits.length > 1) {
      const reversed = [...habits].reverse().map((h: any) => h.id);
      await engine.localReq("POST", "/habits/reorder", { order: reversed });
      expect((await engine.localReq("GET", "/habits")).habits.map((h: any) => h.id)).toEqual(reversed);
    }
  });

  it("inquiry: grouped by project, answered record, convert to task/note", async () => {
    const { tasks } = await engine.localReq("POST", "/tasks/many", {
      text: "Check generator fuel", projectSlug: "riyadh-dc", kind: "inquiry",
      inquiryContact: "Harbor", inquiryRole: "Technician", inquiryPhone: "+966500000000", inquiryLocation: "Yard",
    });
    const inq = tasks[0];
    expect(inq.kind).toBe("inquiry");
    expect(inq.inquiryRole).toBe("Technician"); // resolved from project info
    expect(inq.inquiryPersonId).toBeTruthy();
    const people = (await engine.localReq("GET", "/projects/riyadh-dc/people")).people;
    expect(people.some((x: any) => x.name === "Harbor" && x.phone === "+966500000000" && !("location" in x))).toBe(true);
    // Legacy inquiry location became the project location; maps URL round-trips.
    expect(await engine.localReq("GET", "/projects/riyadh-dc/location")).toEqual({ label: "Yard", url: null });
    expect(await engine.localReq("PUT", "/projects/riyadh-dc/location", { label: "Yard gate", url: "https://maps.app.goo.gl/example" }))
      .toEqual({ label: "Yard gate", url: "https://maps.app.goo.gl/example" });
    await expect(engine.localReq("PUT", "/projects/riyadh-dc/location", { url: "not a url" })).rejects.toThrow(/HTTP 400/);
    await expect(engine.localReq("PUT", "/projects/riyadh-dc/location", { url: "https://user:pass@maps.example/x" })).rejects.toThrow(/HTTP 400/);
    // Old-client person location converts to project location, not dropped/rejected.
    const legacyPerson = await engine.localReq("POST", "/projects/riyadh-dc/people", { name: "Legacy", location: "Legacy Gate" });
    expect(legacyPerson).not.toHaveProperty("location");
    expect((await engine.localReq("GET", "/projects/riyadh-dc/location")).label).toContain("Legacy Gate");
    // Picking a person from another project is rejected with a real reason.
    await engine.localReq("POST", "/projects", { name: "Jeddah DC" });
    const other = await engine.localReq("POST", "/projects/jeddah-dc/people", { name: "Sara", role: "Engineer" });
    await expect(engine.localReq("PATCH", `/tasks/${inq.id}`, { inquiryPersonId: other.id })).rejects.toThrow(/HTTP 400/);
    const edited = await engine.localReq("PATCH", `/projects/riyadh-dc/people/${inq.inquiryPersonId}`, { phone: "+966522222222" });
    expect(edited.phone).toBe("+966522222222");
    const view = await engine.localReq("GET", "/inquiries");
    expect(view.counts.open).toBeGreaterThanOrEqual(1);
    expect(view.groups.flatMap((g: any) => g.open).map((t: any) => t.id)).toContain(inq.id);
    const board = await engine.localReq("GET", "/board");
    expect(Object.values(board).flat().map((t: any) => t.id)).not.toContain(inq.id);
    const answered = await engine.localReq("POST", `/tasks/${inq.id}/inquiry/answer`, { text: "Fuel at 60%" });
    expect(answered.status).toBe("done");
    expect(answered.inquiryAnswer).toContain("60%");
    const note = await engine.localReq("POST", `/tasks/${inq.id}/inquiry/to-note`);
    expect(note.path).toContain("inquiry");
    const task = await engine.localReq("POST", `/tasks/${inq.id}/inquiry/to-task`);
    expect(task.kind).toBe("task");
    expect(task.status).toBe("ready");
  });

  it("project location parity: merge, label-only preserve, URL rules, create-with-person", async () => {
    // Label-only PUT preserves the maps URL; explicit null clears.
    await engine.localReq("PUT", "/projects/riyadh-dc/location", { label: "Yard gate", url: "https://maps.example/yard" });
    expect(await engine.localReq("PUT", "/projects/riyadh-dc/location", { label: "Yard gate 2" }))
      .toEqual({ label: "Yard gate 2", url: "https://maps.example/yard" });
    // Paren/bracket URL round-trips percent-encoded; decoded target identical.
    const enc = await engine.localReq("PUT", "/projects/riyadh-dc/location", { url: "https://maps.example/x_(1)[2]" });
    expect(enc.url).toBe("https://maps.example/x_%281%29%5B2%5D");
    expect(decodeURIComponent(enc.url)).toBe("https://maps.example/x_(1)[2]");
    expect(enc.label).toBe("Yard gate 2"); // url-only PUT preserves label
    await expect(engine.localReq("PUT", "/projects/riyadh-dc/location", { url: "https://maps.example/" + "a".repeat(600) })).rejects.toThrow(/HTTP 400/);
    await expect(engine.localReq("PUT", "/projects/riyadh-dc/location", { url: "https://maps.example/a b" })).rejects.toThrow(/HTTP 400/);
    await expect(engine.localReq("PUT", "/projects/riyadh-dc/location", { url: "https://maps.example/a\tb" })).rejects.toThrow(/HTTP 400/);
    const cleaned = await engine.localReq("PUT", "/projects/riyadh-dc/location", { label: "Gate [A] (north)\n## Evil" });
    expect(cleaned.label).not.toMatch(/[\[\]()\n]/); expect(cleaned.url).toBe(enc.url);
    // Merged label over the old 200 cap edit-saves exactly; over 10000 rejected, not truncated.
    const long = Array.from({ length: 30 }, (_, i) => `Gate ${i} ${"x".repeat(12)}`).join(" · ");
    expect((await engine.localReq("PUT", "/projects/riyadh-dc/location", { label: long })).label).toBe(long);
    await expect(engine.localReq("PUT", "/projects/riyadh-dc/location", { label: "y".repeat(10001) })).rejects.toThrow(/HTTP 400/);
    expect((await engine.localReq("GET", "/projects/riyadh-dc/location")).label).toBe(long);
    // Create-with-person (single POST /tasks) absorbs the location.
    const people = (await engine.localReq("GET", "/projects/riyadh-dc/people")).people;
    const created = await engine.localReq("POST", "/tasks", { text: "Check gate", projectSlug: "riyadh-dc",
      kind: "inquiry", inquiryPersonId: people[0].id, inquiryLocation: "Created Yard" });
    expect(created.inquiryPersonId).toBe(people[0].id);
    expect((await engine.localReq("GET", "/projects/riyadh-dc/location")).label).toContain("Created Yard");
    // Standalone merge parity: legacy people + linked inquiry locations all
    // survive normalize (not first-wins), bare URL promotes.
    const snap = engine.snapshot();
    const proj = snap.projects.find((x: any) => x.slug === "riyadh-dc");
    proj.location = { label: null, url: null };
    proj.people = [
      { id: "person-m1", name: "A", role: null, phone: null, location: "Merge Gate A" },
      { id: "person-m2", name: "B", role: null, phone: null, location: "Merge Gate B" },
      { id: "person-m3", name: "C", role: null, phone: null, location: "https://maps.example/merged" },
    ];
    const task = snap.tasks.find((x: any) => x.kind === "inquiry" && x.projectId === proj.id) ?? snap.tasks[0];
    Object.assign(task, { kind: "inquiry", projectId: proj.id, projectSlug: proj.slug,
      inquiryPersonId: "person-m1", inquiryLocation: "Merge Yard C" });
    engine.replaceState(snap);
    const loc = await engine.localReq("GET", "/projects/riyadh-dc/location");
    for (const s of ["Merge Gate A", "Merge Gate B", "Merge Yard C"]) expect(loc.label).toContain(s);
    expect(loc.url).toBe("https://maps.example/merged");
    const after = (await engine.localReq("GET", "/projects/riyadh-dc/people")).people;
    expect(after.every((x: any) => !("location" in x))).toBe(true);
  });

  it("project location clear is final, over-cap re-saves, merged URL promotes (standalone)", async () => {
    await engine.localReq("PUT", "/projects/riyadh-dc/location", { label: "Gate 1", url: "https://maps.example/gate" });
    expect(await engine.localReq("PUT", "/projects/riyadh-dc/location", { label: null }))
      .toEqual({ label: null, url: "https://maps.example/gate" }); // label-only clear
    expect(await engine.localReq("PUT", "/projects/riyadh-dc/location", { label: "Gate 2", url: null }))
      .toEqual({ label: "Gate 2", url: null }); // URL-only clear
    expect(await engine.localReq("PUT", "/projects/riyadh-dc/location", { label: null, url: null }))
      .toEqual({ label: null, url: null });
    const exported = engine.vaultFiles().find((f: any) => f.path === "projects/riyadh-dc.md");
    expect(exported.content).not.toContain("## Location");
    engine.importVaultFiles([exported]); // re-import of the cleared export
    expect(await engine.localReq("GET", "/projects/riyadh-dc/location")).toEqual({ label: null, url: null });
    // Over-cap merged label: unchanged re-save + URL fix works, growth rejected.
    const over = "Gate " + "x".repeat(100050); // >100000: no sanity bound above the growth cap
    const snap = engine.snapshot();
    snap.projects.find((x: any) => x.slug === "riyadh-dc").location = { label: over, url: null };
    engine.replaceState(snap);
    expect(await engine.localReq("PUT", "/projects/riyadh-dc/location", { label: over, url: "https://maps.example/fixed" }))
      .toEqual({ label: over, url: "https://maps.example/fixed" });
    await expect(engine.localReq("PUT", "/projects/riyadh-dc/location", { label: over + "y" })).rejects.toThrow(/HTTP 400/);
    expect((await engine.localReq("GET", "/projects/riyadh-dc/location")).label).toBe(over);
    // URL among several merged values promotes on normalize/read.
    const snap2 = engine.snapshot();
    snap2.projects.find((x: any) => x.slug === "riyadh-dc").location =
      { label: "Gate 1 · https://maps.example/multi · Yard", url: null };
    engine.replaceState(snap2);
    expect(await engine.localReq("GET", "/projects/riyadh-dc/location"))
      .toEqual({ label: "Gate 1 · Yard", url: "https://maps.example/multi" });
    // Two URLs: maps URL field wins, different bare URL in the label
    // kept as a label component; two URL components: first promotes,
    // second stays. Neither is overwritten or dropped.
    expect(await engine.localReq("PUT", "/projects/riyadh-dc/location",
      { label: "Gate 1 · https://maps.example/second", url: "https://maps.example/first" }))
      .toEqual({ label: "Gate 1 · https://maps.example/second", url: "https://maps.example/first" });
    expect(await engine.localReq("PUT", "/projects/riyadh-dc/location",
      { label: "https://maps.example/a · https://maps.example/b · Yard", url: null }))
      .toEqual({ label: "Yard · https://maps.example/b", url: "https://maps.example/a" });
    const exported2 = engine.vaultFiles().find((f: any) => f.path === "projects/riyadh-dc.md");
    expect(exported2.content).toContain("(https://maps.example/a)");
    expect(exported2.content).toContain("- https://maps.example/b");
    // Clear vs hand-edit extras: imported extras are label components;
    // explicit label clear removes them (URL kept), export carries
    // none of them, re-import does not resurrect them.
    await engine.localReq("PUT", "/projects/riyadh-dc/location", { label: null, url: null });
    engine.importVaultFiles([{ path: "projects/riyadh-dc.md", content:
      "# Riyadh DC\n\n## Location\n- [Gate 1](https://maps.example/gate)\n- Extra bullet\n### Parking\n- Basement level\n" }]);
    const withExtras = await engine.localReq("GET", "/projects/riyadh-dc/location");
    for (const s of ["Extra bullet", "Parking", "Basement level"]) expect(withExtras.label).toContain(s);
    expect(await engine.localReq("PUT", "/projects/riyadh-dc/location", { label: null }))
      .toEqual({ label: null, url: "https://maps.example/gate" });
    const exported3 = engine.vaultFiles().find((f: any) => f.path === "projects/riyadh-dc.md");
    for (const s of ["Extra bullet", "Parking", "Basement level"]) expect(exported3.content).not.toContain(s);
    engine.importVaultFiles([exported3]);
    expect(await engine.localReq("GET", "/projects/riyadh-dc/location"))
      .toEqual({ label: null, url: "https://maps.example/gate" });
  });
});

describe("standalone project areas (Personal/Work)", () => {
  const proj = (slug: string) => engine.snapshot().projects.find((p: any) => p.slug === slug);

  it("explicit area on create, inference otherwise, quick-add stays Work", async () => {
    const a = await engine.localReq("POST", "/projects", { name: "Area Harbor", area: "personal" });
    expect(a.area).toBe("personal");
    const b = await engine.localReq("POST", "/projects", { name: "Cybersecurity SOC" });
    expect(b.area).toBe("personal");
    const c = await engine.localReq("POST", "/projects", { name: "Smart-home Area" });
    expect(c.area).toBe("work");
    await engine.localReq("POST", "/tasks", { text: "Lesson #project/ccna-quick" });
    expect(proj("ccna-quick").area).toBe("work");
  });

  it("move via area endpoint, vault export carries frontmatter, import honours it", async () => {
    await engine.localReq("PUT", "/projects/area-harbor/area", { area: "work" });
    expect(proj("area-harbor").area).toBe("work");
    expect(proj("area-harbor").areaUpdatedAt).toBeTruthy();
    const file = engine.vaultFiles().find((f: any) => f.path === "projects/area-harbor.md");
    expect(file.content).toContain("area: work");
    expect(file.content).toContain('project: "Area Harbor"');
    // A vault file with explicit personal area moves it; one without
    // area must not reset the section chosen here.
    engine.importVaultFiles([{ path: "projects/area-harbor.md", content: "---\nproject: \"Area Harbor\"\narea: personal\n---\n\n# Area Harbor\n" }]);
    expect(proj("area-harbor").area).toBe("personal");
    engine.importVaultFiles([{ path: "projects/area-harbor.md", content: "# Area Harbor\n" }]);
    expect(proj("area-harbor").area).toBe("personal");
    await expect(engine.localReq("PUT", "/projects/area-harbor/area", { area: "home" })).rejects.toMatchObject({ status: 400 });
  });

  it("section reorder only reorders that section", async () => {
    const all = await engine.localReq("GET", "/projects");
    const personal = all.filter((p: any) => p.area === "personal");
    const workBefore = all.filter((p: any) => p.area === "work").map((p: any) => p.slug);
    await engine.localReq("POST", "/projects/reorder", { order: personal.map((p: any) => p.id).reverse(), area: "personal" });
    const after = await engine.localReq("GET", "/projects");
    expect(after.filter((p: any) => p.area === "personal").map((p: any) => p.slug))
      .toEqual(personal.map((p: any) => p.slug).reverse());
    expect(after.filter((p: any) => p.area === "work").map((p: any) => p.slug)).toEqual(workBefore);
  });

  it("snapshot merge: newer move wins, legacy/tie/no-timestamp never resets, people/location unioned", async () => {
    await engine.localReq("PUT", "/projects/area-harbor/area", { area: "personal" });
    const remote = engine.snapshot();
    const rp = remote.projects.find((p: any) => p.slug === "area-harbor");
    // Older remote move loses.
    rp.area = "work"; rp.areaUpdatedAt = new Date(Date.now() - 60000).toISOString();
    sync.mergeSnapshot(remote);
    expect(proj("area-harbor").area).toBe("personal");
    // Legacy remote (no area at all) must not reset.
    const legacy = engine.snapshot();
    const lp = legacy.projects.find((p: any) => p.slug === "area-harbor");
    delete lp.area; delete lp.areaUpdatedAt;
    sync.mergeSnapshot(legacy);
    expect(proj("area-harbor").area).toBe("personal");
    // Equal timestamps, different areas: local is kept (no flip-flop;
    // the next explicit move, with a newer stamp, resolves it).
    const tie = engine.snapshot();
    const tp = tie.projects.find((p: any) => p.slug === "area-harbor");
    tp.area = "work"; // areaUpdatedAt copied unchanged = tie
    sync.mergeSnapshot(tie);
    expect(proj("area-harbor").area).toBe("personal");
    // Remote area with no timestamp never beats a stamped local choice.
    const unstamped = engine.snapshot();
    const up = unstamped.projects.find((p: any) => p.slug === "area-harbor");
    up.area = "work"; delete up.areaUpdatedAt;
    sync.mergeSnapshot(unstamped);
    expect(proj("area-harbor").area).toBe("personal");
    // Newer remote move wins. People/location union (P0-3): a remote-only
    // person and a location set on the other device adopt here; absence
    // still never deletes/clears (see sync-merge.test.ts).
    const peopleBefore = (proj("area-harbor").people ?? []).map((x: any) => x.id);
    const locationBefore = proj("area-harbor").location;
    const newer = engine.snapshot();
    const np = newer.projects.find((p: any) => p.slug === "area-harbor");
    np.area = "work"; np.areaUpdatedAt = new Date(Date.now() + 60000).toISOString();
    np.people = [...(np.people ?? []), { id: "person-remote1", name: "Remote Tech", role: "Technician", phone: "+966500000000" }];
    np.location = { label: "Site gate", url: "https://maps.app.goo.gl/example" };
    sync.mergeSnapshot(newer);
    expect(proj("area-harbor").area).toBe("work");
    expect((proj("area-harbor").people ?? []).map((x: any) => x.id)).toEqual([...peopleBefore, "person-remote1"]);
    expect(locationBefore).toBeTruthy();
    expect(proj("area-harbor").location).toEqual({ label: "Site gate", url: "https://maps.app.goo.gl/example" });
  });

  it("legacy state without area auto-sorts on load, stored choice kept", async () => {
    const state = engine.snapshot();
    const ccna = state.projects.find((p: any) => p.slug === "ccna");
    if (ccna) { delete ccna.area; delete ccna.areaUpdatedAt; }
    const harbor = state.projects.find((p: any) => p.slug === "area-harbor");
    harbor.area = "work"; // explicit choice, even though name has no clue
    engine.replaceState(state);
    if (ccna) expect(proj("ccna").area).toBe("personal");
    expect(proj("area-harbor").area).toBe("work");
  });
});

describe("standalone project work info", () => {
  it("set/get, vault frontmatter, legacy import, merge newer wins", async () => {
    await engine.localReq("POST", "/projects", { name: "Work Info Site", area: "work" });
    expect(await engine.localReq("PUT", "/projects/work-info-site/work-info", { workType: "CCTV · Network", quoteNo: "AJ-200" }))
      .toEqual({ workType: "CCTV · Network", quoteNo: "AJ-200" });
    expect(await engine.localReq("GET", "/projects/work-info-site/work-info"))
      .toEqual({ workType: "CCTV · Network", quoteNo: "AJ-200" });
    const file = engine.vaultFiles().find((f: any) => f.path === "projects/work-info-site.md");
    expect(file.content).toContain('work_type: "CCTV · Network"');
    expect(file.content).toContain('quote_no: "AJ-200"');
    engine.importVaultFiles([{ path: "projects/legacy-site.md", content: `---\nproject: "Legacy Site"\narea: work\n---\n\n## Systems\nAlarm · Intercom\n\n## References\nAJ-300\n` }]);
    expect(await engine.localReq("GET", "/projects/legacy-site/work-info"))
      .toEqual({ workType: "Alarm · Intercom", quoteNo: "AJ-300" });
    const remote = engine.snapshot();
    const rp = remote.projects.find((p: any) => p.slug === "work-info-site");
    rp.workType = "Old"; rp.workInfoUpdatedAt = new Date(Date.now() - 60000).toISOString();
    sync.mergeSnapshot(remote);
    expect((await engine.localReq("GET", "/projects/work-info-site/work-info")).workType).toBe("CCTV · Network");
    // Newer explicit clear propagates (no resurrection); equal timestamp keeps local.
    const cleared = engine.snapshot();
    const cp = cleared.projects.find((p: any) => p.slug === "work-info-site");
    cp.workType = null; cp.quoteNo = null; cp.workInfoUpdatedAt = new Date(Date.now() + 60000).toISOString();
    sync.mergeSnapshot(cleared);
    expect(await engine.localReq("GET", "/projects/work-info-site/work-info")).toEqual({ workType: null, quoteNo: null });
    await engine.localReq("POST", "/projects", { name: "Home Info", area: "personal" });
    await expect(engine.localReq("PUT", "/projects/home-info/work-info", { workType: "CCTV" })).rejects.toThrow(/HTTP 400/);
  });
});

describe("standalone merge stamps (engine side of snapshot merge)", () => {
  it("stamps title/location/people/habit/qada/settings/prefs and tombstones person deletes", async () => {
    await engine.localReq("POST", "/projects", { name: "Stamp Site", area: "work" });
    const proj = () => engine.snapshot().projects.find((p: any) => p.slug === "stamp-site");
    expect(proj().titleUpdatedAt).toBeTruthy();
    expect(proj().locationUpdatedAt).toBeNull(); // empty location carries no stamp

    await engine.localReq("PUT", "/projects/stamp-site/location", { label: "Gate B", url: null });
    const locStamp = proj().locationUpdatedAt;
    expect(locStamp).toBeTruthy();
    await engine.localReq("PUT", "/projects/stamp-site/location", { label: null, url: null }); // explicit clear
    expect(proj().location).toEqual({ label: null, url: null });
    expect(proj().locationUpdatedAt >= locStamp).toBe(true);

    const person = await engine.localReq("POST", "/projects/stamp-site/people", { name: "Stamp Person", phone: "+966500000009" });
    expect(person.updatedAt).toBeTruthy();
    const patched = await engine.localReq("PATCH", `/projects/stamp-site/people/${person.id}`, { role: "Tech" });
    expect(patched.updatedAt >= person.updatedAt).toBe(true);
    await engine.localReq("DELETE", `/projects/stamp-site/people/${person.id}`);
    expect(engine.snapshot().tombstones).toContainEqual(
      expect.objectContaining({ kind: "person", id: person.id }));

    await engine.localReq("POST", "/habits", { name: "Stamp habit" });
    const habit = () => engine.snapshot().habits.find((h: any) => h.name === "Stamp habit");
    expect(habit().updatedAt).toBeTruthy();
    expect(habit().qadaUpdatedAt).toBeNull();
    await engine.localReq("PUT", `/habits/${habit().id}`, { name: "Stamp habit", config: { dailyTarget: 3 } });
    expect(habit().updatedAt).toBeTruthy();
    await engine.localReq("POST", `/habits/${habit().id}/qada/clear`, { prayer: "fajr" });
    expect(habit().qadaCleared.fajr).toBe(1);
    expect(habit().qadaUpdatedAt).toBeTruthy();

    await engine.localReq("PUT", "/settings", { values: { NAME: "Stamp Name", QUIET_HOURS: "22:00-06:00" } });
    let st = engine.snapshot();
    expect(st.settingsFieldUpdatedAt.NAME).toBeTruthy();
    expect(st.settingsFieldUpdatedAt.QUIET_HOURS).toBeTruthy();
    expect(st.prefsFieldUpdatedAt.name).toBeTruthy();
    expect(st.prefs.name).toBe("Stamp Name");
    await engine.localReq("POST", "/reminders/pause", { minutes: 30 });
    st = engine.snapshot();
    expect(st.prefs.pausedUntil).toBeTruthy();
    expect(st.prefsFieldUpdatedAt.pausedUntil).toBeTruthy();
    await engine.localReq("POST", "/reminders/pause", { minutes: 0 });

    // Anchors/stamps survive a reload (normalizeState preserves them).
    const live = engine.load();
    live.mergeAnchors = { "prefs:theme": "dark" };
    live.mergeAnchorAt = { "prefs:theme": "2026-12-28T00:00:00.000Z" };
    engine.save();
    const reloaded = engine.reloadState();
    expect(reloaded.mergeAnchors["prefs:theme"]).toBe("dark");
    expect(reloaded.mergeAnchorAt["prefs:theme"]).toBe("2026-12-28T00:00:00.000Z");
    expect(reloaded.settingsFieldUpdatedAt.NAME).toBeTruthy();
    expect(reloaded.prefsFieldUpdatedAt.pausedUntil).toBeTruthy();
  });
});
