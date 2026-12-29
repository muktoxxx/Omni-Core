import { beforeAll, beforeEach, describe, expect, it } from "vitest";

// Project Updates (v0.9.25): standalone parity, vault round-trip and
// snapshot merge must not revert a newer edit or resurrect a delete.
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
beforeEach(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (globalThis as any).localStorage._m.clear();
  engine.reloadState();
});

describe("standalone project updates", () => {
  it("quick-add newest first, edit, delete; vault file carries ## Updates and re-imports", async () => {
    await engine.localReq("POST", "/projects", { name: "Harbor" });
    const a = await engine.localReq("POST", "/projects/harbor/updates", { text: "First update" });
    const b = await engine.localReq("POST", "/projects/harbor/updates", { text: "Second update" });
    expect(a.date).toBeTruthy();
    let list = (await engine.localReq("GET", "/projects/harbor/updates")).updates;
    expect(list.map((u: { id: string }) => u.id)).toEqual([b.id, a.id]);

    const edited = await engine.localReq("PATCH", `/projects/harbor/updates/${a.id}`, { text: "First update, corrected" });
    expect(edited.date).toBe(a.date);
    await expect(engine.localReq("POST", "/projects/harbor/updates", { text: "  " })).rejects.toMatchObject({ status: 400 });

    const file = engine.vaultFiles().find((f: { path: string }) => f.path === "projects/harbor.md");
    expect(file.content).toContain("## Updates");
    expect(file.content).toContain("First update, corrected");

    // Re-importing the exported vault file keeps both updates, no duplicates.
    engine.importVaultFiles([file]);
    list = (await engine.localReq("GET", "/projects/harbor/updates")).updates;
    expect(list).toHaveLength(2);
    expect(list.find((u: { id: string }) => u.id === a.id).text).toBe("First update, corrected");

    await engine.localReq("DELETE", `/projects/harbor/updates/${b.id}`);
    list = (await engine.localReq("GET", "/projects/harbor/updates")).updates;
    expect(list.map((u: { id: string }) => u.id)).toEqual([a.id]);
  });

  it("snapshot merge: union, newer edit wins, stale snapshot never reverts, delete tombstone travels", async () => {
    await engine.localReq("POST", "/projects", { name: "Harbor" });
    const a = await engine.localReq("POST", "/projects/harbor/updates", { text: "Local wording" });
    // Remote snapshot from before the local edit + one update only there.
    const remote = engine.snapshot();
    const rp = remote.projects.find((p: { slug: string }) => p.slug === "harbor");
    rp.updates = [
      { ...a, text: "Stale wording", updatedAt: "2026-12-20T10:00:00.000Z" },
      { id: "update-remote1", text: "Only on tablet", date: "2026-12-28", updatedAt: "2026-12-28T10:00:00.000Z" },
    ];
    // Local edit is newer than the stale remote copy.
    const st = engine.load();
    st.projects[0].updates[0].updatedAt = "2026-12-29T10:00:00.000Z";
    engine.save();
    sync.mergeSnapshot(remote);
    let list = (await engine.localReq("GET", "/projects/harbor/updates")).updates;
    expect(list.find((u: { id: string }) => u.id === a.id).text).toBe("Local wording");
    expect(list.some((u: { id: string }) => u.id === "update-remote1")).toBe(true);

    // A newer remote edit wins; a legacy snapshot with no updates field never clears.
    const remote2 = engine.snapshot();
    const rp2 = remote2.projects.find((p: { slug: string }) => p.slug === "harbor");
    rp2.updates.find((u: { id: string }) => u.id === a.id).text = "Newer tablet wording";
    rp2.updates.find((u: { id: string }) => u.id === a.id).updatedAt = "2026-12-30T10:00:00.000Z";
    sync.mergeSnapshot(remote2);
    list = (await engine.localReq("GET", "/projects/harbor/updates")).updates;
    expect(list.find((u: { id: string }) => u.id === a.id).text).toBe("Newer tablet wording");

    const legacy = engine.snapshot();
    delete legacy.projects.find((p: { slug: string }) => p.slug === "harbor").updates;
    sync.mergeSnapshot(legacy);
    list = (await engine.localReq("GET", "/projects/harbor/updates")).updates;
    expect(list.length).toBeGreaterThan(0);

    // Delete here, then merge a snapshot that still carries it: stays deleted.
    // (Edit stamp normalised to before the delete, as in real chronology.)
    const st2 = engine.load();
    st2.projects[0].updates.find((u: { id: string }) => u.id === a.id).updatedAt = "2026-12-28T10:00:00.000Z";
    engine.save();
    const stale = engine.snapshot();
    await engine.localReq("DELETE", `/projects/harbor/updates/${a.id}`);
    sync.mergeSnapshot(stale);
    list = (await engine.localReq("GET", "/projects/harbor/updates")).updates;
    expect(list.some((u: { id: string }) => u.id === a.id)).toBe(false);
  });
});
