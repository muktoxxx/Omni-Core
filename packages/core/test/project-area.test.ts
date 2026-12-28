import { describe, expect, it } from "vitest";
import { inferProjectArea, parseProjectArea, setNoteArea } from "../src/tasks/area.js";
import { inquiries, projectStats } from "../src/tasks/views.js";
import { DEFAULT_NAG_CONFIG } from "../src/nag/engine.js";
import { setup } from "./helpers.js";
import { runMigrations } from "../src/db/client.js";
import { join } from "node:path";

const nag = { ...DEFAULT_NAG_CONFIG, timeZone: "Asia/Riyadh" };
const areaOf = (s: ReturnType<typeof setup>, slug: string) =>
  projectStats(s.db, nag).find((p) => p.slug === slug)?.area;

describe("project area inference (one-time auto-sort)", () => {
  it("study/personal projects go Personal, client/site/smart-home stay Work", () => {
    for (const name of ["CCNA 200-301", "Cybersecurity SOC", "Cyber security", "Personal", "OMNI CORE", "OmniCore", "OpenQuran", "Open Quran"])
      expect(inferProjectArea(name), name).toBe("personal");
    for (const name of ["Ahmed Al Essa", "Al Sadan Villa", "Smart-home", "Home lab", "New site office"])
      expect(inferProjectArea(name), name).toBe("work");
    // Boundaries: whole-word for ccna/personal/omni/open quran, prefix
    // for cyber, exact token for omnicore/openquran (case-insensitive,
    // - and _ count as spaces). So a client "Omniya" or "Personalized
    // Villa" stays Work, while "Cyberdyne" (cyber prefix) goes Personal
    // until moved — the known one-time guess limit.
    expect(inferProjectArea("Omniya Site")).toBe("work");
    expect(inferProjectArea("Personalized Villa")).toBe("work");
    expect(inferProjectArea("Cyberdyne Client")).toBe("personal");
    expect(inferProjectArea("CCNA-lab client")).toBe("personal");
  });
  it("parse only accepts the two areas", () => {
    expect(parseProjectArea(" Personal ")).toBe("personal");
    expect(parseProjectArea("WORK")).toBe("work");
    expect(parseProjectArea("home")).toBeNull();
    expect(parseProjectArea(undefined)).toBeNull();
  });
  it("setNoteArea writes frontmatter and preserves the rest", () => {
    const raw = "---\nproject: \"Site\"\narea: work\ntags: [project]\n---\n\n# Site\n\n## Tasks\n";
    expect(setNoteArea(raw, "personal", "Site")).toContain("area: personal");
    expect(setNoteArea(raw, "personal", "Site")).toContain("## Tasks");
    expect(setNoteArea("# Bare\n", "work", "Bare")).toContain("area: work");
  });
});

describe("project areas end to end (core)", () => {
  it("create honours explicit area, infers otherwise, writes frontmatter", async () => {
    const s = setup();
    const a = await s.service.createProject("Harbor View", new Date(), { area: "personal" });
    expect(a.area).toBe("personal");
    expect(s.read("projects/harbor-view.md")).toContain("area: personal");
    const b = await s.service.createProject("CCNA 200-301");
    expect(b.area).toBe("personal");
    const c = await s.service.createProject("Smart-home");
    expect(c.area).toBe("work");
    expect(areaOf(s, "smart-home")).toBe("work");
  });

  it("quick-add tag creation lands in Work even for a study name", async () => {
    const s = setup();
    await s.service.create({ text: "Lesson 1 #project/ccna" });
    expect(areaOf(s, "ccna")).toBe("work");
  });

  it("move writes frontmatter, survives reindex, missing area never resets", async () => {
    const s = setup();
    await s.service.createProject("Harbor View");
    expect(areaOf(s, "harbor-view")).toBe("work");
    await s.service.setProjectArea("harbor-view", "personal");
    expect(s.read("projects/harbor-view.md")).toContain("area: personal");
    await s.indexer.indexFileUnlocked("projects/harbor-view.md");
    expect(areaOf(s, "harbor-view")).toBe("personal");
    // Hand-delete the frontmatter line: the chosen section must not reset.
    s.write("projects/harbor-view.md", s.read("projects/harbor-view.md").replace("area: personal\n", ""));
    await s.indexer.indexFileUnlocked("projects/harbor-view.md");
    expect(areaOf(s, "harbor-view")).toBe("personal");
    // Hand-edit it back: frontmatter wins.
    s.write("projects/harbor-view.md", s.read("projects/harbor-view.md").replace("tags:", "area: work\ntags:"));
    await s.indexer.indexFileUnlocked("projects/harbor-view.md");
    expect(areaOf(s, "harbor-view")).toBe("work");
  });

  it("a pre-0.9.21 project note without area auto-sorts on first index", async () => {
    const s = setup();
    s.write("projects/ccna.md", "---\nproject: \"CCNA\"\ntitle: \"CCNA\"\ntags: [project]\n---\n\n# CCNA\n\n## Tasks\n");
    s.write("projects/site.md", "---\nproject: \"Client Site\"\ntitle: \"Client Site\"\ntags: [project]\n---\n\n# Client Site\n\n## Tasks\n");
    await s.indexer.fullScan();
    expect(areaOf(s, "ccna")).toBe("personal");
    expect(areaOf(s, "client-site")).toBe("work");
  });

  it("section reorder keeps the other section's order and slots", async () => {
    const s = setup();
    const w1 = await s.service.createProject("Work One", new Date(), { area: "work" });
    const p1 = await s.service.createProject("Pers One", new Date(), { area: "personal" });
    const w2 = await s.service.createProject("Work Two", new Date(), { area: "work" });
    const p2 = await s.service.createProject("Pers Two", new Date(), { area: "personal" });
    const ids = Object.fromEntries(projectStats(s.db, nag).map((p) => [p.slug, p.id]));
    await s.service.reorderProjects([ids["pers-two"]!, ids["pers-one"]!], "personal");
    const order = projectStats(s.db, nag).map((p) => p.slug);
    expect(order.filter((x) => x.startsWith("pers"))).toEqual(["pers-two", "pers-one"]);
    expect(order.filter((x) => x.startsWith("work"))).toEqual(["work-one", "work-two"]);
    await expect(s.service.reorderProjects([ids["pers-one"]!], "personal")).rejects.toThrow(/changed while you were dragging/);
    void w1; void p1; void w2; void p2;
  });

  it("migration 0018 auto-sorts existing projects once", async () => {
    const s = setup();
    const ins = s.db.$client.prepare("INSERT INTO projects (id, title, slug) VALUES (?, ?, ?)");
    ins.run("p1", "CCNA 200-301", "ccna-200-301");
    ins.run("p2", "Cybersecurity SOC", "cybersecurity-soc");
    ins.run("p3", "Ahmed Al Essa", "ahmed-al-essa");
    ins.run("p4", "Smart-home", "smart-home");
    ins.run("p5", "OMNI CORE", "omni-core");
    // Rewind to the pre-0.9.21 shape, then apply 0018 as an upgrade would.
    s.db.$client.exec("ALTER TABLE projects DROP COLUMN area; ALTER TABLE projects DROP COLUMN area_updated_at;");
    s.db.$client.prepare("DELETE FROM _migrations WHERE name = '0018_project_area.sql'").run();
    expect(runMigrations(s.db.$client, join(import.meta.dirname, "../migrations"))).toEqual(["0018_project_area.sql"]);
    expect(areaOf(s, "ccna-200-301")).toBe("personal");
    expect(areaOf(s, "cybersecurity-soc")).toBe("personal");
    expect(areaOf(s, "omni-core")).toBe("personal");
    expect(areaOf(s, "ahmed-al-essa")).toBe("work");
    expect(areaOf(s, "smart-home")).toBe("work");
  });

  it("inquiries group Work before Personal with area on each group", async () => {
    const s = setup();
    await s.service.createProject("CCNA", new Date(), { area: "personal" });
    await s.service.createProject("Client Site", new Date(), { area: "work" });
    await s.service.create({ text: "Ask about lab #project/ccna", kind: "inquiry" });
    await s.service.create({ text: "Ask about gate #project/client-site", kind: "inquiry" });
    const out = inquiries(s.db, nag);
    expect(out.groups.map((g) => [g.projectSlug, g.projectArea])).toEqual([
      ["client-site", "work"],
      ["ccna", "personal"],
    ]);
  });
});
