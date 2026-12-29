import { beforeAll, beforeEach, describe, expect, it } from "vitest";

// Two-device Drive/snapshot merge (audit P0-3): divergent edits on phone and
// tablet must union, never revert each other, and a legacy snapshot missing a
// field must never reset local data — while a newer explicit clear must
// propagate and not resurrect.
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

const T1 = "2026-12-20T10:00:00.000Z";
const T2 = "2026-12-21T10:00:00.000Z";
const T3 = "2026-12-22T10:00:00.000Z";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const proj = (st: any, slug = "harbor") => st.projects.find((p: any) => p.slug === slug);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const habit = (st: any) => st.habits.find((h: any) => h.id === "habit-prayer");

function seedLocal() {
  const st = engine.load();
  st.projects.push({
    id: "proj-harbor", title: "Harbor", slug: "harbor", area: "work", areaUpdatedAt: T1,
    workType: "CCTV", quoteNo: "Q-1", workInfoUpdatedAt: T1,
    location: { label: "Gate A", url: null },
    people: [{ id: "person-ali", name: "Ali", role: "Tech", phone: "+966500000001", updatedAt: T1 }],
    ideas: [], visits: [], createdAt: T1,
  });
  st.habits.push({
    id: "habit-prayer", name: "Prayer", template: "prayer",
    config: { unit: "prayers", dailyTarget: 5, method: "umm-al-qura" },
    days: {}, prayers: {}, qadaCleared: { fajr: 5 }, createdAt: T1,
  });
  st.health.push({ day: "2026-12-20", source: "health-connect", steps: 100, updatedAt: T2 });
  st.prefs = { name: "", theme: "auto", accent: "blue", startScreen: "today", weekStart: "sun", timeFormat: "24h", pausedUntil: null };
  st.settings = { TIMEZONE: "Asia/Riyadh", QUIET_HOURS: "23:00-07:00", NAME: "" };
  engine.save();
  return st;
}
/** A snapshot as the other device would upload it (its own anchors don't travel as ours). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const remoteOf = (): any => { const r = engine.snapshot(); delete r.mergeAnchors; return r; };

beforeEach(() => {
  (globalThis as any).localStorage._m.clear();
  engine.reloadState();
  seedLocal();
});

describe("snapshot merge: divergent two-device edits (P0-3)", () => {
  it("unions people/location/health/prefs/settings/qada/config/title instead of reverting", () => {
    const remote = remoteOf();
    const rp = proj(remote);
    rp.title = "Harbor View"; rp.titleUpdatedAt = T3; // renamed there, stamped newer
    rp.people.push({ id: "person-sara", name: "Sara", role: "PM", phone: "+966500000002", updatedAt: T2 });
    rp.location = { label: "Gate A", url: "https://maps.example/harbor" }; // url added there, label kept
    remote.health.push({ day: "2026-12-21", source: "health-connect", steps: 8000, updatedAt: T2 });
    remote.prefs.theme = "dark"; // local still default auto
    remote.settings.QUIET_HOURS = "22:00-06:00"; // local still default
    const rh = habit(remote);
    rh.qadaCleared = { fajr: 2, dhuhr: 7 };
    rh.config = { ...rh.config, locationLabel: "Riyadh", lat: 24.7136, lng: 46.6753 };
    rh.updatedAt = T3; rh.name = "Salah";

    const { conflicts, merged } = sync.mergeSnapshot(remote);
    const st = engine.load();
    expect(proj(st).title).toBe("Harbor View");
    expect(proj(st).people.map((p: any) => p.name).sort()).toEqual(["Ali", "Sara"]);
    expect(proj(st).people.find((p: any) => p.id === "person-ali").phone).toBe("+966500000001");
    expect(proj(st).location).toEqual({ label: "Gate A", url: "https://maps.example/harbor" });
    expect(st.health.map((d: any) => d.day).sort()).toEqual(["2026-12-20", "2026-12-21"]);
    expect(st.prefs.theme).toBe("dark");
    expect(st.settings.QUIET_HOURS).toBe("22:00-06:00");
    // Qada by max per prayer: fajr stays 5 (not reverted to 2), dhuhr adopts 7.
    expect(habit(st).qadaCleared).toEqual({ fajr: 5, dhuhr: 7 });
    expect(habit(st).name).toBe("Salah");
    expect(habit(st).config.locationLabel).toBe("Riyadh");
    expect(habit(st).config.method).toBe("umm-al-qura");
    expect(conflicts).toEqual([]);
    for (const c of ["people", "location", "health", "prefs", "settings", "qada", "habit-config", "project-title"])
      expect(merged).toContain(c);
  });

  it("legacy snapshot missing fields never resets local people/location/health/prefs/settings/qada/config/title", () => {
    const remote = remoteOf();
    const rp = proj(remote);
    delete rp.people; delete rp.location; delete rp.title;
    delete remote.health; delete remote.prefs; delete remote.settings;
    const rh = habit(remote);
    delete rh.qadaCleared; delete rh.config; delete rh.name; delete rh.template;

    sync.mergeSnapshot(remote);
    const st = engine.load();
    expect(proj(st).title).toBe("Harbor");
    expect(proj(st).people).toHaveLength(1);
    expect(proj(st).location).toEqual({ label: "Gate A", url: null });
    expect(st.health).toHaveLength(1);
    expect(st.settings.QUIET_HOURS).toBe("23:00-07:00");
    expect(habit(st).qadaCleared).toEqual({ fajr: 5 });
    expect(habit(st).config.method).toBe("umm-al-qura");
    expect(habit(st).name).toBe("Prayer");
    expect(habit(st).template).toBe("prayer");
  });

  it("stale empty/default remote values never clear local edits (no stamp, no anchor)", () => {
    const st0 = engine.load();
    st0.prefs.theme = "dark"; st0.prefs.name = "Mukto"; st0.settings.NAME = "Mukto";
    engine.save();
    const remote = remoteOf();
    const rp = proj(remote);
    rp.people = []; // other device never had Ali (or is stale): union keeps him
    rp.location = { label: null, url: null };
    remote.prefs = { ...remote.prefs, theme: "auto", name: "" };
    remote.settings = { ...remote.settings, NAME: "" };
    remote.health = [];
    habit(remote).qadaCleared = {};
    habit(remote).template = null;

    sync.mergeSnapshot(remote);
    const st = engine.load();
    expect(proj(st).people).toHaveLength(1);
    expect(proj(st).location.label).toBe("Gate A");
    expect(st.prefs.theme).toBe("dark");
    expect(st.prefs.name).toBe("Mukto");
    expect(st.health).toHaveLength(1);
    expect(habit(st).qadaCleared.fajr).toBe(5);
    expect(habit(st).template).toBe("prayer");
  });

  it("newer explicit clears propagate and do not resurrect (location, person tombstone, prefs, settings, habit)", () => {
    const remote = remoteOf();
    const rp = proj(remote);
    rp.location = { label: null, url: null }; rp.locationUpdatedAt = T3;
    rp.people = [];
    remote.tombstones.push({ kind: "person", id: "person-ali", deletedAt: T3 });
    remote.prefs.name = ""; remote.prefsFieldUpdatedAt = { name: T3 };
    const st0 = engine.load(); st0.prefs.name = "Mukto"; st0.settings.NAME = "Mukto"; engine.save();
    remote.settings.NAME = ""; remote.settingsFieldUpdatedAt = { NAME: T3 };
    const rh = habit(remote);
    rh.template = null; rh.config = { ...rh.config, method: null }; rh.updatedAt = T3;

    const { merged } = sync.mergeSnapshot(remote);
    const st = engine.load();
    expect(proj(st).location).toEqual({ label: null, url: null });
    expect(proj(st).people).toEqual([]);
    expect(st.prefs.name).toBe("");
    expect(st.settings.NAME).toBe("");
    expect(habit(st).template).toBeNull();
    expect(habit(st).config.method).toBeUndefined();
    expect(merged).toContain("location");
    expect(merged).toContain("people");

    // Re-merging a stale snapshot that still carries the cleared values
    // (older stamps / tombstone now local) must not resurrect them.
    const stale = remoteOf();
    const sp = proj(stale);
    sp.location = { label: "Gate A", url: null }; sp.locationUpdatedAt = T1;
    sp.people = [{ id: "person-ali", name: "Ali", role: "Tech", phone: "+966500000001", updatedAt: T1 }];
    sync.mergeSnapshot(stale);
    expect(proj(engine.load()).location.label).toBeNull();
    expect(proj(engine.load()).people).toEqual([]);
  });

  it("anchor: sequential edits adopt, stale snapshot does not revert, clear after anchor propagates, absent person kept", () => {
    // First sync with an identical snapshot establishes the common anchor.
    sync.mergeSnapshot(remoteOf());
    expect(engine.load().mergeAnchors).toBeTruthy();
    engine.reloadState(); // anchors survive reload (normalizeState preserves them)
    expect(engine.load().mergeAnchors).toBeTruthy();

    // Other device edits phone, location label, theme, habit name/config, title.
    const remote = remoteOf();
    remote.updatedAt = new Date(Date.now() + 60000).toISOString();
    const rp = proj(remote);
    rp.people[0].phone = "+966500000009"; delete rp.people[0].updatedAt;
    rp.location.label = "Gate B";
    rp.title = "Harbor North";
    remote.prefs.theme = "dark";
    habit(remote).name = "Salah";
    habit(remote).config.dailyTarget = 6;
    const first = sync.mergeSnapshot(remote);
    let st = engine.load();
    expect(proj(st).people[0].phone).toBe("+966500000009");
    expect(proj(st).location.label).toBe("Gate B");
    expect(proj(st).title).toBe("Harbor North");
    expect(st.prefs.theme).toBe("dark");
    expect(habit(st).name).toBe("Salah");
    expect(habit(st).config.dailyTarget).toBe(6);
    expect(first.conflicts).toEqual([]);

    // We edit theme locally; a stale snapshot (pre-edit values) must not revert.
    st.prefs.theme = "light"; engine.save();
    const stale = remoteOf(); stale.prefs.theme = "dark";
    sync.mergeSnapshot(stale);
    expect(engine.load().prefs.theme).toBe("light");

    // A stale snapshot predating the adopted phone edit must not revert it.
    const stalePhone = remoteOf();
    stalePhone.updatedAt = "2026-12-19T10:00:00.000Z";
    proj(stalePhone).people[0].phone = "+966500000001";
    sync.mergeSnapshot(stalePhone);
    expect(proj(engine.load()).people[0].phone).toBe("+966500000009");

    // Other device clears the location (explicit nulls, untouched here
    // since the anchor): propagates. Ali merely absent from its people
    // list does NOT delete him — absence is not a tombstone.
    const cleared = remoteOf();
    cleared.updatedAt = new Date(Date.now() + 120000).toISOString();
    proj(cleared).people = [];
    proj(cleared).location = { label: null, url: null };
    sync.mergeSnapshot(cleared);
    st = engine.load();
    expect(proj(st).people).toHaveLength(1);
    expect(proj(st).location).toEqual({ label: null, url: null });
  });

  it("same-field divergent edit with no stamp/anchor: local kept, remote preserved as conflict, not silent", () => {
    const remote = remoteOf();
    proj(remote).location = { label: "Gate B", url: null };
    remote.prefs.theme = "dark";
    const st0 = engine.load(); st0.prefs.theme = "light"; engine.save();

    const { conflicts } = sync.mergeSnapshot(remote);
    const st = engine.load();
    expect(proj(st).location.label).toBe("Gate A");
    expect(st.prefs.theme).toBe("light");
    expect(conflicts.join(" ")).toMatch(/location/);
    expect(conflicts.join(" ")).toMatch(/prefs: theme/);
    const notes = st.notes.filter((n: any) => n.path.startsWith("notes/conflicts/"));
    expect(notes.some((n: any) => n.content.includes("Gate B"))).toBe(true);
    expect(notes.some((n: any) => n.content.includes("dark"))).toBe(true);
  });

  it("person/health: newer updatedAt wins, older fills gaps only", () => {
    const remote = remoteOf();
    proj(remote).people[0].phone = "+966500000099";
    proj(remote).people[0].updatedAt = T3;
    remote.health[0] = { day: "2026-12-20", source: "health-connect", steps: 999, sleepHours: 7, updatedAt: T1 };
    sync.mergeSnapshot(remote);
    let st = engine.load();
    expect(proj(st).people[0].phone).toBe("+966500000099");
    expect(st.health[0].steps).toBe(100); // local day is newer (T2 > T1)
    expect(st.health[0].sleepHours).toBe(7); // gap filled from older remote

    const newer = remoteOf();
    newer.health[0] = { day: "2026-12-20", source: "health-connect", steps: 120, sleepHours: 7, updatedAt: T3 };
    sync.mergeSnapshot(newer);
    st = engine.load();
    expect(st.health[0].steps).toBe(120);
  });

  it("prefs/settings divergent different keys merge; secret-looking settings never adopted", () => {
    const st0 = engine.load();
    st0.prefs.theme = "dark"; engine.save();
    const remote = remoteOf();
    remote.prefs.theme = "auto"; // stale default, must not revert dark
    remote.prefs.accent = "teal"; // local default blue -> adopt
    remote.settings.QUIET_HOURS = "22:00-06:00";
    remote.settings.API_TOKEN = "should-not-travel";
    const { merged } = sync.mergeSnapshot(remote);
    const st = engine.load();
    expect(st.prefs.theme).toBe("dark");
    expect(st.prefs.accent).toBe("teal");
    expect(st.settings.QUIET_HOURS).toBe("22:00-06:00");
    expect(st.settings.API_TOKEN).toBeUndefined();
    expect(merged).toContain("prefs");
    expect(merged).toContain("settings");
  });

  it("area and work-info merges still work and are reported (v0.9.21/v0.9.22 credit)", () => {
    const remote = remoteOf();
    const rp = proj(remote);
    rp.area = "personal"; rp.areaUpdatedAt = T3;
    rp.workType = null; rp.quoteNo = null; rp.workInfoUpdatedAt = T3;
    const { merged } = sync.mergeSnapshot(remote);
    const st = engine.load();
    expect(proj(st).area).toBe("personal");
    expect(proj(st).workType).toBeNull();
    expect(proj(st).quoteNo).toBeNull();
    expect(merged).toContain("area");
    expect(merged).toContain("work-info");
  });

  it("project note text, frontmatter and vaultExtra fill gaps and union", () => {
    const remote = remoteOf();
    const rp = proj(remote);
    rp.noteExtra = "Freeform site notes from the other device.";
    rp.noteFrontmatterExtra = ["custom_field: keep-me", "owner: ops"];
    remote.vaultExtra = { "inbox.md": "Loose inbox text." };
    const { conflicts, merged } = sync.mergeSnapshot(remote);
    const st = engine.load();
    expect(conflicts).toEqual([]);
    expect(proj(st).noteExtra).toBe("Freeform site notes from the other device.");
    expect(proj(st).noteFrontmatterExtra).toEqual(["custom_field: keep-me", "owner: ops"]);
    expect(st.vaultExtra["inbox.md"]).toBe("Loose inbox text.");
    expect(merged).toContain("project-notes");
    expect(merged).toContain("vault-extra");
    // And it re-emits in the vault file instead of vanishing on export.
    const file = engine.vaultFiles().find((f: any) => f.path === "projects/harbor.md");
    expect(file.content).toContain("Freeform site notes");
    expect(file.content).toContain("custom_field: keep-me");
  });

  it("divergent note text/frontmatter/vaultExtra conflict-preserves; absent/empty never resets", () => {
    const st0 = engine.load();
    proj(st0).noteExtra = "Local freeform.";
    proj(st0).noteFrontmatterExtra = ["custom_field: local", "owner: ops"];
    st0.vaultExtra = { "inbox.md": "Local inbox text." };
    engine.save();
    const remote = remoteOf();
    const rp = proj(remote);
    rp.noteExtra = "Remote freeform.";
    rp.noteFrontmatterExtra = ["custom_field: remote", "region: north"];
    remote.vaultExtra = { "inbox.md": "Remote inbox text.", "other.md": "Adopted file text." };
    const { conflicts, merged } = sync.mergeSnapshot(remote);
    const st = engine.load();
    // Local kept, remote preserved as conflict notes, unions still happen.
    expect(proj(st).noteExtra).toBe("Local freeform.");
    expect(proj(st).noteFrontmatterExtra).toEqual(["custom_field: local", "owner: ops", "region: north"]);
    expect(st.vaultExtra["inbox.md"]).toBe("Local inbox text.");
    expect(st.vaultExtra["other.md"]).toBe("Adopted file text.");
    expect(conflicts.join(" ")).toMatch(/project note: harbor/);
    expect(conflicts.join(" ")).toMatch(/project frontmatter: harbor/);
    expect(conflicts.join(" ")).toMatch(/vault file: inbox\.md/);
    const conflictText = st.notes.filter((n: any) => n.path.startsWith("notes/conflicts/"))
      .map((n: any) => n.content).join("\n");
    expect(conflictText).toContain("Remote freeform.");
    expect(conflictText).toContain("custom_field: remote");
    expect(conflictText).toContain("Remote inbox text.");
    expect(merged).toContain("project-notes");

    // Legacy/empty snapshot: absent or empty extras never reset local text.
    const legacy = remoteOf();
    delete proj(legacy).noteExtra;
    delete proj(legacy).noteFrontmatterExtra;
    delete legacy.vaultExtra;
    sync.mergeSnapshot(legacy);
    const empty = remoteOf();
    proj(empty).noteExtra = null;
    proj(empty).noteFrontmatterExtra = [];
    empty.vaultExtra = { "inbox.md": "" };
    sync.mergeSnapshot(empty);
    const after = engine.load();
    expect(proj(after).noteExtra).toBe("Local freeform.");
    expect(proj(after).noteFrontmatterExtra).toContain("custom_field: local");
    expect(after.vaultExtra["inbox.md"]).toBe("Local inbox text.");
  });

  it("stamped clear is not resurrected by an unstamped legacy snapshot; conflict note does not grow on re-merge", () => {
    const st0 = engine.load();
    proj(st0).location = { label: null, url: null };
    proj(st0).locationUpdatedAt = T3; // cleared here, stamped
    engine.save();
    const remote = remoteOf();
    proj(remote).location = { label: "Gate A", url: null };
    delete proj(remote).locationUpdatedAt; // legacy/unstamped
    const first = sync.mergeSnapshot(remote);
    let st = engine.load();
    expect(proj(st).location.label).toBeNull();
    expect(first.conflicts.join(" ")).toMatch(/location/);
    const count1 = st.notes.filter((n: any) => n.path.startsWith("notes/conflicts/")).length;
    expect(count1).toBeGreaterThan(0);
    // Same divergent snapshot again: same conflict reported, no new notes.
    sync.mergeSnapshot(remote);
    st = engine.load();
    expect(proj(st).location.label).toBeNull();
    expect(st.notes.filter((n: any) => n.path.startsWith("notes/conflicts/"))).toHaveLength(count1);
  });

  it("same conflict copy arriving from the other device (different id, same path+content) is not duplicated", () => {
    const st0 = engine.load();
    st0.notes.push({ id: "note-local-conflict", title: "Conflict copy: x", path: "notes/conflicts/sync-x.conflict-abcdef12.md", content: "loser", updatedAt: T1 });
    engine.save();
    const remote = remoteOf();
    remote.notes.push({ id: "note-remote-conflict", title: "Conflict copy: x", path: "notes/conflicts/sync-x.conflict-abcdef12.md", content: "loser", updatedAt: T1 });
    sync.mergeSnapshot(remote);
    const st = engine.load();
    expect(st.notes.filter((n: any) => n.path === "notes/conflicts/sync-x.conflict-abcdef12.md")).toHaveLength(1);
    expect(engine.vaultFiles().filter((f: any) => f.path === "notes/conflicts/sync-x.conflict-abcdef12.md")).toHaveLength(1);
  });

  it("snapshot format version other than 1 is refused, nothing merged", () => {
    const text = JSON.stringify({ format: "omnicore-standalone", version: 2, state: remoteOf() });
    expect(() => sync.importSnapshotJson(text)).toThrow(/version 2/);
  });
});
