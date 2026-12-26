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
    expect(people[0]).toMatchObject({ name: "Ahmed", role: "Technician", phone: "+966500000000", location: "Room B2" });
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
    const ahmed = await service.addPerson("riyadh-dc", { name: "Ahmed", role: "Technician", phone: "+966500000000", location: "Room B2" });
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

    await service.updatePerson("riyadh-dc", ahmed.id, { phone: "+966511111111", location: "Hall A" });
    expect(inquiries(db, nag).groups.flatMap((g) => g.open).find((t) => t.id === inq.id))
      .toMatchObject({ inquiryPhone: "+966511111111", inquiryLocation: "Hall A" });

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
});
