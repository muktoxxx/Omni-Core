import { describe, expect, it } from "vitest";
import { DEFAULT_NAG_CONFIG, projectStats, search } from "../src/index.js";
import { setup } from "./helpers.js";

const nag = { ...DEFAULT_NAG_CONFIG, timeZone: "Asia/Riyadh" };

describe("project search", () => {
  it("global search returns projects by name, work type, exact quote no and people, notes separate", async () => {
    const { db, service } = setup();
    await service.createProject("Mannar School", new Date(), { area: "work" });
    await service.createProject("Home Lab", new Date(), { area: "personal" });
    await service.setProjectWorkInfo("mannar-school", { workType: "CCTV installation", quoteNo: "AJ-57323" });
    await service.addPerson("mannar-school", { name: "Saaid", role: "Electrician", phone: "+966500000001" });

    expect(search(db, "mannar", nag).projects.map((p) => p.slug)).toEqual(["mannar-school"]);
    expect(search(db, "cctv", nag).projects.map((p) => p.slug)).toEqual(["mannar-school"]);
    // Exact quote number, punctuation/case-insensitive, ranked first.
    const byQuote = search(db, "aj57323", nag);
    expect(byQuote.projects[0]).toMatchObject({ slug: "mannar-school", quoteNo: "AJ-57323", area: "work" });
    expect(search(db, "AJ-57323", nag).projects[0]?.slug).toBe("mannar-school");
    // Partial quote digits still find it.
    expect(search(db, "57323", nag).projects.map((p) => p.slug)).toContain("mannar-school");
    // People by name and role.
    expect(search(db, "saaid", nag).projects.map((p) => p.slug)).toEqual(["mannar-school"]);
    expect(search(db, "electrician", nag).projects.map((p) => p.slug)).toEqual(["mannar-school"]);
    // Personal projects included; no match = empty, notes key stays separate.
    expect(search(db, "home", nag).projects.map((p) => p.slug)).toEqual(["home-lab"]);
    const none = search(db, "zzzznope", nag);
    expect(none.projects).toEqual([]);
    expect(Array.isArray(none.notes)).toBe(true);
    expect(Array.isArray(none.tasks)).toBe(true);
    // Short query: all empty.
    expect(search(db, "a", nag)).toEqual({ tasks: [], notes: [], projects: [] });
  });

  it("projectStats carries people names/roles (no phones) for the Projects search bar", async () => {
    const { db, service } = setup();
    await service.createProject("Mannar School", new Date(), { area: "work" });
    await service.addPerson("mannar-school", { name: "Saaid", role: "Electrician", phone: "+966500000001" });
    const row = projectStats(db, nag).find((p) => p.slug === "mannar-school")!;
    expect(row.people).toEqual([{ name: "Saaid", role: "Electrician" }]);
    expect(JSON.stringify(row.people)).not.toContain("9665");
  });
});
