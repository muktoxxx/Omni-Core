import { describe, expect, it } from "vitest";
import { parseVisits, renderVisitBlock } from "../src/tasks/visits.js";
import { setup } from "./helpers.js";

describe("project visit reports", () => {
  it("round-trips a rendered visit block", () => {
    const v = {
      id: "visit-abc123", date: "2026-12-16", site: "Riyadh DC", who: "Sabbir",
      purpose: "UPS inspection", comments: "Battery swelling\nSecond line",
      followUp: "Order batteries", followUpDue: "2026-12-20",
      followUpTaskAnchor: "oc-1234abcd", attachments: ["assets/visits/visit-abc123-photo.jpg", "assets/visits/report.pdf"],
    };
    expect(parseVisits(`## Visit reports\n\n${renderVisitBlock(v)}\n`)).toEqual([v]);
  });

  it("add, follow-up task, summary, filter, edit, attach, delete", async () => {
    const s = setup();
    const { slug } = await s.service.createProject("AJ Sites");
    const a = await s.service.addVisit(slug, {
      date: "2026-12-15", site: "Riyadh DC", who: "Sabbir", purpose: "UPS inspection",
      comments: "Battery swelling", followUp: "Order batteries", followUpDue: "2026-12-20",
    });
    expect(a.followUpOpen).toBe(true);
    expect(a.followUpTaskAnchor).toBeTruthy();
    const b = await s.service.addVisit(slug, { date: "2026-12-16", site: "Jeddah Office", comments: "All good" });
    expect(b.followUpOpen).toBeNull();

    const note = s.read(`projects/${slug}.md`);
    expect(note).toContain("## Visit reports");
    expect(note).toContain("### 2026-12-15 — Riyadh DC");
    expect(note).toContain("Follow-up (Riyadh DC): Order batteries");

    let r = await s.service.listVisits(slug);
    expect(r.summary).toMatchObject({ total: 2, openFollowUps: 1, lastVisit: "2026-12-16" });
    expect(r.summary.sites).toEqual(["Jeddah Office", "Riyadh DC"]);
    expect(r.visits[0]!.site).toBe("Jeddah Office"); // newest first
    r = await s.service.listVisits(slug, { site: "riyadh" });
    expect(r.visits).toHaveLength(1);

    // Completing the follow-up task closes it in the summary.
    const taskId = r.visits[0]!.followUpTaskId!;
    await s.service.update(taskId, { status: "done" });
    r = await s.service.listVisits(slug);
    expect(r.summary.openFollowUps).toBe(0);

    const edited = await s.service.updateVisit(slug, b.id, { comments: "All good\nPhotos taken", followUp: "Send report", followUpDue: "2026-12-18" });
    expect(edited.comments).toContain("Photos taken");
    expect(edited.followUpOpen).toBe(true); // new follow-up got a task

    const withPhoto = await s.service.addVisitAttachment(slug, b.id, "assets/visits/visit-x-photo.jpg");
    expect(withPhoto.attachments).toEqual(["assets/visits/visit-x-photo.jpg"]);
    expect(s.read(`projects/${slug}.md`)).toContain("![[assets/visits/visit-x-photo.jpg]]");

    await s.service.deleteVisit(slug, b.id);
    expect((await s.service.listVisits(slug)).summary.total).toBe(1);
    await expect(s.service.deleteVisit(slug, b.id)).rejects.toThrow();
    await expect(s.service.addVisit(slug, { site: "  " })).rejects.toThrow(/site/i);
    await expect(s.service.addVisit(slug, { site: "X", date: "2026-02-30" })).rejects.toThrow(/date/i);
    await expect(s.service.addVisit(slug, { site: "X", followUp: "Y", followUpDue: "2026-13-01" })).rejects.toThrow(/date/i);
    await expect(s.service.listVisits("no-such-project")).rejects.toThrow();
  });
});
