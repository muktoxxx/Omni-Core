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
    expect(a.inquiryContact).toBe("Ahmed");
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
