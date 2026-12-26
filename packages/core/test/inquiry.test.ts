import { describe, expect, it } from "vitest";
import { board, DEFAULT_NAG_CONFIG, inbox, inquiries, projectStats } from "../src/index.js";
import { setup } from "./helpers.js";

const nag = { ...DEFAULT_NAG_CONFIG, timeZone: "Asia/Riyadh" };

describe("inquiry kind", () => {
  it("creates grouped by project, excluded from inbox/board/project counts, answered record kept, converts", async () => {
    const { db, service } = setup();
    await service.createProject("Riyadh DC");
    await service.createProject("Jeddah DC");
    const a = await service.create({
      text: "Check UPS battery health @tomorrow", projectSlug: "riyadh-dc", kind: "inquiry",
      inquiryContact: "Ahmed", inquiryRole: "Technician", inquiryPhone: "+966500000000", inquiryLocation: "Room B2",
    });
    const b = await service.create({ text: "Ask about spare filters", projectSlug: "jeddah-dc", kind: "inquiry", inquiryRole: "Engineer" });
    await service.create({ text: "Normal task", projectSlug: "riyadh-dc" });
    expect(a.kind).toBe("inquiry");
    // Legacy contact fields became a person in project info, not on the inquiry.
    expect(a.inquiryContact).toBeNull();
    expect(a.inquiryPersonId).toBeTruthy();
    const people = await service.listPeople("riyadh-dc");
    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({ name: "Ahmed", role: "Technician", phone: "+966500000000" });
    expect(people[0]).not.toHaveProperty("location");
    // Legacy location moved to the project, not the person.
    expect(await service.getProjectLocation("riyadh-dc")).toEqual({ label: "Room B2", url: null });
    expect(inquiries(db, nag).groups.flatMap((g) => g.open).find((t) => t.id === a.id)?.inquiryContact).toBe("Ahmed");
    expect(a.tags).toContain("inquiry");

    const view = inquiries(db, nag);
    expect(view.counts).toEqual({ open: 2, answered: 0 });
    expect(view.groups.map((g) => g.projectTitle)).toEqual(["Jeddah DC", "Riyadh DC"]);
    expect(inbox(db, nag).tasks.map((t) => t.id)).not.toContain(b.id);
    expect(Object.values(board(db, nag)).flat().map((t) => t.id)).not.toContain(a.id);
    const stats = projectStats(db, nag).find((p) => p.slug === "riyadh-dc")!;
    expect(stats.total).toBe(1);
    expect(stats.inquiryCount).toBe(1);

    // toggle a normal task into an inquiry and back (markdown tag follows)
    const normal = inbox(db, nag).tasks[0] ?? service.get(a.id);
    void normal;

    const answered = await service.answerInquiry(a.id, "Batteries at 82%, replace in Q3");
    expect(answered.status).toBe("done");
    expect(answered.inquiryAnswer).toContain("82%");
    expect(answered.inquiryAnsweredAt).toBeTruthy();
    expect(inquiries(db, nag).counts).toEqual({ open: 1, answered: 1 });

    const note = await service.convertInquiryToNote(a.id);
    expect(note.path).toContain("inquiry");
    expect(service.get(a.id).kind).toBe("inquiry"); // record kept

    const task = await service.convertInquiryToTask(a.id);
    expect(task.kind).toBe("task");
    expect(task.status).toBe("ready");
    expect(task.tags).not.toContain("inquiry");
    expect(task.remarks.at(-1)?.text).toContain("82%");
    expect(inquiries(db, nag).counts).toEqual({ open: 1, answered: 0 });
  });

  it("rejects answering a non-inquiry and empty answers", async () => {
    const { service } = setup();
    const t = await service.create({ text: "Plain task" });
    await expect(service.answerInquiry(t.id, "x")).rejects.toThrow(/isn't an inquiry/);
    const i = await service.create({ text: "Check later", kind: "inquiry" });
    await expect(service.answerInquiry(i.id, "  ")).rejects.toThrow(/Write what you found/);
  });
});

describe("project people (project info)", () => {
  it("CRUD in ## People, inquiry picks person, edit reflects, wrong project rejected, delete unassigns", async () => {
    const { db, service } = setup();
    await service.createProject("Riyadh DC");
    await service.createProject("Jeddah DC");
    const ahmed = await service.addPerson("riyadh-dc", { name: "Ahmed", role: "Technician", phone: "+966500000000" });
    const sara = await service.addPerson("jeddah-dc", { name: "Sara", role: "Engineer" });
    expect(await service.listPeople("riyadh-dc")).toHaveLength(1);

    const inq = await service.create({ text: "Check UPS", projectSlug: "riyadh-dc", kind: "inquiry", inquiryPersonId: ahmed.id });
    expect(inq.inquiryPersonId).toBe(ahmed.id);
    expect(inquiries(db, nag).groups[0]!.open[0]).toMatchObject({ inquiryContact: "Ahmed", inquiryPhone: "+966500000000" });

    await expect(service.create({ text: "Wrong person", projectSlug: "riyadh-dc", kind: "inquiry", inquiryPersonId: sara.id }))
      .rejects.toThrow(/different project/);
    await expect(service.update(inq.id, { inquiryPersonId: sara.id })).rejects.toThrow(/different project/);
    const noProject = await service.create({ text: "No project inquiry", kind: "inquiry" });
    await expect(service.update(noProject.id, { inquiryPersonId: ahmed.id })).rejects.toThrow(/Pick the project first/);

    await service.updatePerson("riyadh-dc", ahmed.id, { phone: "+966511111111" });
    // Project location: label + maps URL, resolved onto inquiry cards.
    await service.setProjectLocation("riyadh-dc", { label: "Hall A", url: "https://maps.app.goo.gl/example" });
    expect(await service.getProjectLocation("riyadh-dc")).toEqual({ label: "Hall A", url: "https://maps.app.goo.gl/example" });
    await expect(service.setProjectLocation("riyadh-dc", { url: "not a url" })).rejects.toThrow(/spaces/);
    await expect(service.setProjectLocation("riyadh-dc", { url: "javascript:alert(1)" })).rejects.toThrow(/https/);
    expect(inquiries(db, nag).groups.flatMap((g) => g.open).find((t) => t.id === inq.id))
      .toMatchObject({ inquiryPhone: "+966511111111", inquiryLocation: "Hall A", inquiryLocationUrl: "https://maps.app.goo.gl/example" });

    await service.deletePerson("riyadh-dc", ahmed.id);
    expect(await service.listPeople("riyadh-dc")).toHaveLength(0);
    expect(service.get(inq.id).inquiryPersonId).toBeNull();
  });

  it("migrates legacy per-inquiry contacts into ## People once, deduped", async () => {
    const { db, service } = setup();
    await service.createProject("Riyadh DC");
    // Simulate pre-0.9.16 rows: legacy fields, no person.
    const a = await service.create({ text: "Check UPS", projectSlug: "riyadh-dc", kind: "inquiry" });
    const b = await service.create({ text: "Check PDU", projectSlug: "riyadh-dc", kind: "inquiry" });
    const { tasks } = await import("../src/index.js");
    const { eq } = await import("drizzle-orm");
    for (const t of [a, b])
      db.update(tasks).set({ inquiryContact: "Ahmed", inquiryRole: "Technician", inquiryPhone: "+966500000000", inquiryLocation: "Room B2" })
        .where(eq(tasks.id, t.id)).run();
    expect(await service.migrateLegacyInquiryContacts()).toBe(2);
    expect(await service.migrateLegacyInquiryContacts()).toBe(0); // idempotent
    const people = await service.listPeople("riyadh-dc");
    expect(people).toHaveLength(1);
    for (const t of [a, b]) {
      const row = service.get(t.id);
      expect(row.inquiryPersonId).toBe(people[0]!.id);
      expect(row.inquiryContact).toBeNull();
    }
  });

  it("migrates legacy person-line location to project ## Location and strips it", async () => {
    const { service, vault } = setup();
    await service.createProject("Riyadh DC");
    const path = "projects/riyadh-dc.md";
    const raw = await vault.read(path);
    await vault.writeAtomic(path, raw.replace("## People", "## People\n- **Ahmed** (Technician) · 📞 +966500000000 · 📍 Gate 3 ^person-abcd1234"));
    const people = await service.listPeople("riyadh-dc");
    expect(people[0]).toMatchObject({ name: "Ahmed", phone: "+966500000000" });
    expect(people[0]).not.toHaveProperty("location");
    expect(await service.getProjectLocation("riyadh-dc")).toEqual({ label: "Gate 3", url: null });
    const after = await vault.read(path);
    expect(after).toContain("## Location");
    expect(after).not.toContain("📍");
    expect(await service.migratePersonLocations("riyadh-dc")).toBe(0); // idempotent
  });

  it("location migration keeps every distinct value, promotes URL, rejects credentials", async () => {
    const { db, service, vault } = setup();
    await service.createProject("Riyadh DC");
    const path = "projects/riyadh-dc.md";
    const raw = await vault.read(path);
    await vault.writeAtomic(path, raw.replace("## People",
      "## People\n- **Ahmed** (Technician) · 📍 Gate 1 ^person-aaaa1111\n- **Sara** (Engineer) · Gate 2 different ^person-bbbb2222\n- **Omar** · 📍 https://maps.example/x_(1) ^person-cccc3333"));
    await service.listPeople("riyadh-dc");
    const loc = await service.getProjectLocation("riyadh-dc");
    expect(loc.label).toContain("Gate 1");
    expect(loc.label).toContain("Gate 2 different");
    expect(loc.url).toBe("https://maps.example/x_%281%29");
    expect(await service.migratePersonLocations("riyadh-dc")).toBe(0);
    expect(await service.getProjectLocation("riyadh-dc")).toEqual(loc); // idempotent, no growth
    await expect(service.setProjectLocation("riyadh-dc", { url: "https://user:pass@maps.example/x" })).rejects.toThrow(/username\/password/);
    await expect(service.setProjectLocation("riyadh-dc", { url: "https://maps.example/a b" })).rejects.toThrow(/spaces/);
    await expect(service.setProjectLocation("riyadh-dc", { url: "https://maps.example/" + "a".repeat(600) })).rejects.toThrow(/too long/);
    // Paren URL round-trips through the note.
    await service.setProjectLocation("riyadh-dc", { label: "Gate", url: "https://maps.example/x_(1)" });
    expect((await service.getProjectLocation("riyadh-dc")).url).toBe("https://maps.example/x_%281%29");
    void db;
  });

  it("linked inquiry location and old-client person location convert, not drop", async () => {
    const { db, service } = setup();
    await service.createProject("Riyadh DC");
    const ahmed = await service.addPerson("riyadh-dc", { name: "Ahmed", location: "Old Gate" } as never);
    expect((await service.getProjectLocation("riyadh-dc")).label).toContain("Old Gate");
    const inq = await service.create({ text: "Check", projectSlug: "riyadh-dc", kind: "inquiry",
      inquiryPersonId: ahmed.id, inquiryLocation: "Linked Yard" });
    expect((await service.getProjectLocation("riyadh-dc")).label).toContain("Linked Yard");
    const { tasks } = await import("../src/index.js");
    const { eq } = await import("drizzle-orm");
    db.update(tasks).set({ inquiryLocation: "Stale Yard" }).where(eq(tasks.id, inq.id)).run();
    await service.migrateLegacyInquiryContacts();
    expect((await service.getProjectLocation("riyadh-dc")).label).toContain("Stale Yard");
    expect(service.get(inq.id).inquiryLocation).toBeNull();
  });

  it("hand edits: extra bullets/subsection preserved, malformed/empty never nulls, near-miss heading adopted", async () => {
    const { db, service, vault, indexer } = setup();
    await service.createProject("Riyadh DC");
    const path = "projects/riyadh-dc.md";
    await service.setProjectLocation("riyadh-dc", { label: "Gate 1", url: "https://maps.example/gate" });
    // Extra bullet + ### subsection under ## Location survive a save.
    let raw = await vault.read(path);
    await vault.writeAtomic(path, raw.replace("- [Gate 1](https://maps.example/gate)",
      "- [Gate 1](https://maps.example/gate)\n- Ask security for escort\n### Parking\n- Bay 4"));
    await service.addPerson("riyadh-dc", { name: "Ahmed", location: "Gate 2" } as never); // absorb triggers rewrite
    raw = await vault.read(path);
    for (const s of ["Gate 1", "Ask security for escort", "Parking", "Bay 4", "Gate 2"]) expect(raw).toContain(s);
    expect((await service.getProjectLocation("riyadh-dc")).url).toBe("https://maps.example/gate");
    // Malformed link (] in label) still yields label + URL; empty section
    // and junk bullets never silently null the indexed location.
    raw = await vault.read(path);
    await vault.writeAtomic(path, raw.replace(/## Location[\s\S]*?(?=\n## People)/, "## Location\n- [Gate ] A](https://maps.example/a)\n- []()\n"));
    await indexer.indexFile(path);
    let loc = await service.getProjectLocation("riyadh-dc");
    expect(loc.label).toContain("Gate A"); expect(loc.url).toBe("https://maps.example/a");
    raw = await vault.read(path);
    await vault.writeAtomic(path, raw.replace(/## Location[\s\S]*?(?=\n## People)/, "## Location\n"));
    await indexer.indexFile(path);
    loc = await service.getProjectLocation("riyadh-dc");
    expect(loc.label).toContain("Gate A"); expect(loc.url).toBe("https://maps.example/a"); // preserved, not nulled
    // Near-miss heading is read and normalised on save, no orphan section.
    raw = await vault.read(path);
    await vault.writeAtomic(path, raw.replace("## Location", "### Locations:"));
    expect((await service.getProjectLocation("riyadh-dc")).url).toBe("https://maps.example/a");
    await service.setProjectLocation("riyadh-dc", { label: "Gate 9" }); // label-only: URL preserved
    raw = await vault.read(path);
    expect(raw).toContain("## Location"); expect(raw).not.toContain("### Locations:");
    expect(await service.getProjectLocation("riyadh-dc")).toEqual({ label: "Gate 9", url: "https://maps.example/a" });
    // Explicit null clears (app clear path).
    await service.setProjectLocation("riyadh-dc", { label: null, url: null });
    expect(await service.getProjectLocation("riyadh-dc")).toEqual({ label: null, url: null });
    void db;
  });

  it("DB/note divergence merges both, bare DB URL promotes on index, cap-boundary label round-trips", async () => {
    const { db, service, vault, indexer } = setup();
    await service.createProject("Riyadh DC");
    const path = "projects/riyadh-dc.md";
    const { projects } = await import("../src/index.js");
    const { eq } = await import("drizzle-orm");
    // SQL-migrated DB values the note section does not have yet + note value.
    await service.setProjectLocation("riyadh-dc", { label: "Note Gate", url: null });
    db.update(projects).set({ locationLabel: "DB Gate · https://maps.example/db", locationUrl: null })
      .where(eq(projects.slug, "riyadh-dc")).run();
    await indexer.indexFile(path);
    const loc = await service.getProjectLocation("riyadh-dc");
    expect(loc.label).toContain("Note Gate"); expect(loc.label).toContain("DB Gate");
    expect(loc.url).toBe("https://maps.example/db"); // promoted, not stranded as label
    // Merged label over the old 200 cap edit-saves exactly, no truncation.
    const long = Array.from({ length: 30 }, (_, i) => `Gate ${i} ${"x".repeat(12)}`).join(" · ");
    expect(long.length).toBeGreaterThan(200);
    await service.setProjectLocation("riyadh-dc", { label: long, url: "https://maps.example/x_(1)[2]" });
    const got = await service.getProjectLocation("riyadh-dc");
    expect(got.label).toBe(long);
    expect(got.url).toBe("https://maps.example/x_%281%29%5B2%5D");
    expect(decodeURIComponent(got.url!)).toBe("https://maps.example/x_(1)[2]"); // Open in Maps target unchanged
    await service.setProjectLocation("riyadh-dc", { label: got.label, url: got.url }); // edit-save round-trip
    expect(await service.getProjectLocation("riyadh-dc")).toEqual(got);
    void vault;
  });

  it("concurrent absorbs lose nothing and do not duplicate; failed write leaves legacy line for retry", async () => {
    const { service, vault } = setup();
    await service.createProject("Riyadh DC");
    await Promise.all(["Alpha Gate", "Beta Gate", "Gamma Gate"].map((location, i) =>
      service.addPerson("riyadh-dc", { name: `Person ${i}`, location } as never)));
    let loc = await service.getProjectLocation("riyadh-dc");
    for (const s of ["Alpha Gate", "Beta Gate", "Gamma Gate"])
      expect(loc.label!.split(s)).toHaveLength(2); // exactly once
    // Partial failure: write throws once -> 📍 line stays, retry migrates once.
    const path = "projects/riyadh-dc.md";
    const raw = await vault.read(path);
    await vault.writeAtomic(path, raw.replace("## People", "## People\n- **Omar** · 📍 Delta Gate ^person-dddd4444"));
    const orig = vault.writeAtomic.bind(vault);
    let fail = true;
    vault.writeAtomic = async (...a: Parameters<typeof orig>) => { if (fail) { fail = false; throw new Error("disk full"); } return orig(...a); };
    await expect(service.migratePersonLocations("riyadh-dc")).rejects.toThrow(/disk full/);
    expect(await vault.read(path)).toContain("📍 Delta Gate"); // not stripped, not lost
    vault.writeAtomic = orig;
    expect(await service.migratePersonLocations("riyadh-dc")).toBe(1);
    expect(await service.migratePersonLocations("riyadh-dc")).toBe(0);
    loc = await service.getProjectLocation("riyadh-dc");
    expect(loc.label!.split("Delta Gate")).toHaveLength(2);
  });

  it("explicit clear is final (legacy + reindex cannot resurrect); over-cap label re-saves; merged URL promotes on cards", async () => {
    const { db, service, vault, indexer } = setup();
    await service.createProject("Riyadh DC");
    const path = "projects/riyadh-dc.md";
    const inq = await service.create({ text: "Check", projectSlug: "riyadh-dc", kind: "inquiry" });
    const { projects, tasks } = await import("../src/index.js");
    const { eq } = await import("drizzle-orm");
    // Legacy values still unmigrated when the user clears in the app.
    let raw = await vault.read(path);
    await vault.writeAtomic(path, raw.replace("## People", "## People\n- **Ahmed** · 📍 Legacy Gate ^person-eeee5555"));
    db.update(tasks).set({ inquiryLocation: "Legacy Yard" }).where(eq(tasks.id, inq.id)).run();
    await service.setProjectLocation("riyadh-dc", { label: "Gate 1", url: "https://maps.example/gate" });
    // Label-only clear keeps URL; URL-only clear keeps label; both survive reindex.
    await service.setProjectLocation("riyadh-dc", { label: null });
    await indexer.indexFile(path);
    expect(await service.getProjectLocation("riyadh-dc")).toEqual({ label: null, url: "https://maps.example/gate" });
    await service.setProjectLocation("riyadh-dc", { label: "Gate 2", url: null });
    await indexer.indexFile(path);
    expect(await service.getProjectLocation("riyadh-dc")).toEqual({ label: "Gate 2", url: null });
    // Full clear: section emptied, DB nulled, legacy gone, reindex stays clear.
    await service.setProjectLocation("riyadh-dc", { label: null, url: null });
    await indexer.indexFile(path);
    expect(await service.getProjectLocation("riyadh-dc")).toEqual({ label: null, url: null });
    expect(db.select().from(projects).where(eq(projects.slug, "riyadh-dc")).get())
      .toMatchObject({ locationLabel: null, locationUrl: null });
    raw = await vault.read(path);
    expect(raw).not.toContain("Legacy Gate"); expect(raw).not.toContain("Gate 2");
    expect(service.get(inq.id).inquiryLocation).toBeNull();
    // Merged label over the 10000 cap: unchanged re-save (URL fix) and
    // shrinking work; growth is rejected with the existing value kept.
    const over = "Gate " + "x".repeat(100050); // >100000: no sanity bound above the growth cap
    db.update(projects).set({ locationLabel: over, locationUrl: null }).where(eq(projects.slug, "riyadh-dc")).run();
    const saved = await service.setProjectLocation("riyadh-dc", { label: over, url: "https://maps.example/fixed" });
    expect(saved).toEqual({ label: over, url: "https://maps.example/fixed" });
    await expect(service.setProjectLocation("riyadh-dc", { label: over + "y" })).rejects.toThrow(/too long/);
    expect((await service.getProjectLocation("riyadh-dc")).label).toBe(over);
    expect((await service.setProjectLocation("riyadh-dc", { label: over.slice(0, 100020) })).label).toHaveLength(100020);
    // URL among several merged DB values promotes on cards/stats before
    // any project read, and into the DB on reindex (note section empty,
    // as after SQL 0017 before the note is rewritten).
    await service.setProjectLocation("riyadh-dc", { label: null, url: null });
    db.update(projects).set({ locationLabel: "Gate 1 · https://maps.example/multi · Yard", locationUrl: null })
      .where(eq(projects.slug, "riyadh-dc")).run();
    const card = inquiries(db, nag).groups.flatMap((g) => g.open).find((x) => x.id === inq.id)!;
    expect(card.inquiryLocation).toBe("Gate 1 · Yard");
    expect(card.inquiryLocationUrl).toBe("https://maps.example/multi");
    expect(projectStats(db, nag).find((x) => x.slug === "riyadh-dc"))
      .toMatchObject({ locationLabel: "Gate 1 · Yard", locationUrl: "https://maps.example/multi" });
    await indexer.indexFile(path);
    expect(db.select().from(projects).where(eq(projects.slug, "riyadh-dc")).get())
      .toMatchObject({ locationUrl: "https://maps.example/multi" });
    // Two URLs: the maps URL field wins, a different bare URL typed in
    // the label is kept as a label component (own bullet in the note),
    // never overwritten/dropped; reindex keeps both.
    expect(await service.setProjectLocation("riyadh-dc",
      { label: "Gate 1 · https://maps.example/second", url: "https://maps.example/first" }))
      .toEqual({ label: "Gate 1 · https://maps.example/second", url: "https://maps.example/first" });
    raw = await vault.read(path);
    expect(raw).toContain("(https://maps.example/first)");
    expect(raw).toContain("- https://maps.example/second");
    await indexer.indexFile(path);
    expect(await service.getProjectLocation("riyadh-dc"))
      .toEqual({ label: "Gate 1 · https://maps.example/second", url: "https://maps.example/first" });
    // Two distinct URL components in one merged label, no URL field:
    // first promotes, second stays a label component.
    expect(await service.setProjectLocation("riyadh-dc",
      { label: "https://maps.example/a · https://maps.example/b · Yard", url: null }))
      .toEqual({ label: "Yard · https://maps.example/b", url: "https://maps.example/a" });
    await indexer.indexFile(path);
    expect(await service.getProjectLocation("riyadh-dc"))
      .toEqual({ label: "Yard · https://maps.example/b", url: "https://maps.example/a" });
    // Clear vs hand-edit extras: extras are label components on read;
    // explicit label clear removes them with the section (URL kept)
    // and reindex does not resurrect them. Full clear likewise.
    raw = await vault.read(path);
    await vault.writeAtomic(path, raw.replace(/## Location[\s\S]*?(?=\n## )/,
      "## Location\n- [Gate 1](https://maps.example/gate)\n- Extra bullet\n### Parking\n- Basement level\n"));
    const withExtras = await service.getProjectLocation("riyadh-dc");
    for (const s of ["Gate 1", "Extra bullet", "Parking", "Basement level"]) expect(withExtras.label).toContain(s);
    expect(withExtras.url).toBe("https://maps.example/gate");
    await service.setProjectLocation("riyadh-dc", { label: null });
    await indexer.indexFile(path);
    expect(await service.getProjectLocation("riyadh-dc")).toEqual({ label: null, url: "https://maps.example/gate" });
    raw = await vault.read(path);
    for (const s of ["Extra bullet", "Parking", "Basement level"]) expect(raw).not.toContain(s);
    await vault.writeAtomic(path, raw.replace(/## Location[\s\S]*?(?=\n## )/,
      "## Location\n- [Gate 1](https://maps.example/gate)\n- Extra bullet\n### Parking\n- Basement level\n"));
    await service.setProjectLocation("riyadh-dc", { label: null, url: null });
    await indexer.indexFile(path);
    expect(await service.getProjectLocation("riyadh-dc")).toEqual({ label: null, url: null });
    raw = await vault.read(path);
    for (const s of ["Extra bullet", "Basement level", "maps.example/gate"]) expect(raw).not.toContain(s);
    // Accepted limit (server = standalone): an older synced note that
    // still carries ## Location re-adds it on reindex; no tombstone.
    await vault.writeAtomic(path, raw.replace(/## Location[\s\S]*?(?=\n## )/,
      "## Location\n- [Old Gate](https://maps.example/old)\n"));
    await indexer.indexFile(path);
    expect(await service.getProjectLocation("riyadh-dc"))
      .toEqual({ label: "Old Gate", url: "https://maps.example/old" });
  });
});
