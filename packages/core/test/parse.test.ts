import { describe, expect, it } from "vitest";
import { parseNote, parsePreview, parseQuickAdd, projects, setLineCheckbox, statusFromChar, tasks } from "../src/index.js";
import { setup } from "./helpers.js";

const NOTE = `---
title: Core Switch Upgrade
project: Homelab
tags: [network]
---
# Plan

See [[Network Map]] and [[Vendors#Juniper|juniper]].

- [ ] Order SFP modules !p1 📅 2026-11-12 14:00 #network ^oc-aaaa1111
  - [x] Compare vendors
  - [/] Get quote
- [-] Cancelled thing
* [ ] Star bullet

\`\`\`md
- [ ] not a task inside a fence
[[Not A Link]]
\`\`\`

1. [ ] Numbered task
`;

describe("parseNote", () => {
  const n = parseNote("projects/core-switch.md", NOTE);

  it("reads frontmatter title and project", () => {
    expect(n.title).toBe("Core Switch Upgrade");
    expect(n.frontmatter.project).toBe("Homelab");
  });

  it("extracts tasks with absolute line numbers, skipping fences", () => {
    expect(n.tasks.map((t) => t.title)).toEqual([
      "Order SFP modules",
      "Compare vendors",
      "Get quote",
      "Cancelled thing",
      "Star bullet",
      "Numbered task",
    ]);
    expect(n.tasks[0]!.line).toBe(9);
    expect(NOTE.split("\n")[9]).toBe(n.tasks[0]!.rawLine);
  });

  it("parses inline metadata", () => {
    const t = n.tasks[0]!;
    expect(t).toMatchObject({ priority: 1, dueDate: "2026-11-12", dueTime: "14:00", tags: ["network"], anchor: "oc-aaaa1111" });
  });

  it("maps statuses and nesting", () => {
    expect(n.tasks.map((t) => t.status)).toEqual(["ready", "done", "in_progress", "cancelled", "ready", "ready"]);
    expect(n.tasks[1]!.parentOrdinal).toBe(0);
    expect(n.tasks[2]!.parentOrdinal).toBe(0);
    expect(n.tasks[3]!.parentOrdinal).toBeUndefined();
  });

  it("extracts wikilinks with headings, ignoring fenced ones", () => {
    expect(n.links.map((l) => [l.target, l.heading])).toEqual([
      ["Network Map", undefined],
      ["Vendors", "Juniper"],
    ]);
  });

  it("handles CRLF files", () => {
    const crlf = parseNote("a.md", "- [ ] one\r\n- [x] two\r\n");
    expect(crlf.eol).toBe("\r\n");
    expect(crlf.tasks.map((t) => t.rawLine)).toEqual(["- [ ] one", "- [x] two"]);
  });

  it("falls back to filename for title and survives broken YAML", () => {
    const b = parseNote("inbox/Quick Idea.md", "---\nfoo: [unclosed\n---\n- [ ] x\n");
    expect(b.title).toBe("Quick Idea");
    expect(b.tasks).toHaveLength(1);
  });
});

describe("line helpers", () => {
  it("flips only the checkbox char", () => {
    const l = "    - [ ] Do the thing [not a box] ^oc-1";
    expect(setLineCheckbox(l, "x")).toBe("    - [x] Do the thing [not a box] ^oc-1");
  });
  it("unknown markers count as done", () => {
    expect(statusFromChar(">")).toBe("done");
  });
});

describe("parseQuickAdd", () => {
  const now = new Date("2026-11-11T22:30:00Z"); // 01:30 on the 12th in Riyadh
  it("resolves @today in the configured timezone", () => {
    expect(parseQuickAdd("Call ISP @today !p2", "Asia/Riyadh", now)).toMatchObject({ title: "Call ISP", dueDate: "2026-11-12", priority: 2 });
  });
  it("spaced project names: existing project consumed whole, title kept", () => {
    const known = [{ slug: "harbor-view", title: "harbor view" }];
    // Exact screenshot case: only the project typed, no title yet.
    expect(parseQuickAdd("#project/harbor view", "Asia/Riyadh", now, known))
      .toMatchObject({ title: "", projectSlug: "harbor-view", projectTitle: "harbor view" });
    expect(parseQuickAdd("Call supplier #project/harbor view", "Asia/Riyadh", now, known))
      .toMatchObject({ title: "Call supplier", projectSlug: "harbor-view", projectTitle: "harbor view" });
    expect(parseQuickAdd("#project/harbor view check the site gate", "Asia/Riyadh", now, known))
      .toMatchObject({ title: "check the site gate", projectSlug: "harbor-view" });
    // Mid-typing the spaced name already previews as that project.
    expect(parseQuickAdd("Call supplier #project/harbor vi", "Asia/Riyadh", now, known))
      .toMatchObject({ title: "Call supplier", projectSlug: "harbor-view", projectTitle: "harbor view" });
    // Hyphen and underscore forms match the same spaced project.
    expect(parseQuickAdd("Call #project/harbor-view", "Asia/Riyadh", now, known).projectSlug).toBe("harbor-view");
    expect(parseQuickAdd("Call #project/harbor_view", "Asia/Riyadh", now, known))
      .toMatchObject({ title: "Call", projectSlug: "harbor-view", projectTitle: "harbor view" });
    // Quoted form works for existing and brand-new spaced names.
    expect(parseQuickAdd('Call #project/"harbor view"', "Asia/Riyadh", now, known).projectTitle).toBe("harbor view");
    expect(parseQuickAdd('Call #project/"new site office"', "Asia/Riyadh", now, known))
      .toMatchObject({ title: "Call", projectSlug: "new-site-office", projectTitle: "new site office" });
    // Unknown unquoted: never silently extended — first word only, as before.
    expect(parseQuickAdd("#project/unknown words here", "Asia/Riyadh", now, known))
      .toMatchObject({ title: "words here", projectSlug: "unknown" });
    // No-space regression + Arabic multi-word project.
    expect(parseQuickAdd("Call ISP #project/personal", "Asia/Riyadh", now, known))
      .toMatchObject({ title: "Call ISP", projectSlug: "personal" });
    const ar = [{ slug: "مشروع-الرياض", title: "مشروع الرياض" }];
    expect(parseQuickAdd("اتصل بالمورد #project/مشروع الرياض", "Asia/Riyadh", now, ar))
      .toMatchObject({ title: "اتصل بالمورد", projectSlug: "مشروع-الرياض", projectTitle: "مشروع الرياض" });
  });
  it("spaced ambiguity: longest match, prefix, slug collision, case", () => {
    // (a) One-word + spaced starting with it: longest match is intended, so
    // the title's first word is taken when it completes the spaced name.
    const both = [{ slug: "harbor", title: "harbor" }, { slug: "harbor-view", title: "harbor view" }];
    expect(parseQuickAdd("#project/harbor view the site", "Asia/Riyadh", now, both))
      .toMatchObject({ title: "the site", projectSlug: "harbor-view" });
    expect(parseQuickAdd("Call #project/harbor", "Asia/Riyadh", now, both))
      .toMatchObject({ title: "Call", projectSlug: "harbor" });
    // (b) Unique prefix resolves in preview exactly as on save (same
    // parser); quoting the partial is the escape hatch for a literal name.
    const one = [{ slug: "harbor-view", title: "harbor view" }];
    expect(parsePreview("Call #project/harbor vi", "Asia/Riyadh", now, one))
      .toMatchObject({ title: "Call", project: "harbor-view", projectTitle: "harbor view" });
    expect(parseQuickAdd('Call #project/"harbor vi"', "Asia/Riyadh", now, one))
      .toMatchObject({ title: "Call", projectSlug: "harbor-vi", projectTitle: "harbor vi" });
    // Two prefix matches: no guess — first word only, rest stays in title.
    const two = [...one, { slug: "harbor-village", title: "harbor village" }];
    expect(parseQuickAdd("Call #project/harbor vi", "Asia/Riyadh", now, two))
      .toMatchObject({ title: "Call vi", projectSlug: "harbor" });
    expect(parseQuickAdd("Call #project/harbor vie", "Asia/Riyadh", now, two))
      .toMatchObject({ title: "Call", projectSlug: "harbor-view" });
    // (c) Space/hyphen/underscore are one slug identity, first match wins;
    // distinct projects differing only that way cannot coexist (service
    // test below proves no duplicate is created).
    const colliding = [
      { slug: "harbor-view", title: "harbor view" },
      { slug: "harbor-view-2", title: "harbor-view" },
      { slug: "harbor-view-3", title: "harbor_view" },
    ];
    for (const form of ["harbor view", "harbor-view", "harbor_view", '"harbor-view"', '"harbor_view"']) {
      expect(parseQuickAdd(`Call #project/${form}`, "Asia/Riyadh", now, colliding).projectSlug).toBe("harbor-view");
    }
    // (d) Case-insensitive in every form; stored title keeps its case.
    expect(parseQuickAdd("Call #project/HARBOR VIEW", "Asia/Riyadh", now, one))
      .toMatchObject({ title: "Call", projectSlug: "harbor-view", projectTitle: "harbor view" });
    expect(parseQuickAdd("Call #project/Harbor_View", "Asia/Riyadh", now, one).projectSlug).toBe("harbor-view");
    expect(parseQuickAdd('Call #project/"Harbor View"', "Asia/Riyadh", now, one).projectTitle).toBe("harbor view");
  });
  it("quoted/unknown edges: empty, unterminated, inner quote, trailing meta", () => {
    const known = [{ slug: "harbor-view", title: "harbor view" }];
    // Empty/whitespace/punctuation-only quotes: no project, clean title.
    for (const form of ['""', '"  "', '"!!!"', "''"]) {
      const m = parseQuickAdd(`Call #project/${form}`, "Asia/Riyadh", now, known);
      expect(m.title).toBe("Call");
      expect(m.projectSlug).toBeUndefined();
      expect(m.tags).toEqual([]);
    }
    // Unterminated quote: no project created/guessed, words stay in title.
    expect(parseQuickAdd('Call #project/"harbor view', "Asia/Riyadh", now, known))
      .toMatchObject({ title: "Call harbor view" });
    expect(parseQuickAdd('Call #project/"harbor view', "Asia/Riyadh", now, known).projectSlug).toBeUndefined();
    // Quote inside the name is unsupported: no concatenated/empty slug,
    // words are kept in the title instead of being silently assigned.
    const inner = parseQuickAdd('Call #project/"harbor "view" site"', "Asia/Riyadh", now, known);
    expect(inner.projectSlug).toBeUndefined();
    expect(inner.title).toContain("harbor");
    // Apostrophe inside double quotes works; single-quoted form works.
    expect(parseQuickAdd(`Call #project/"o'clock site"`, "Asia/Riyadh", now, known))
      .toMatchObject({ title: "Call", projectSlug: "o-clock-site", projectTitle: "o'clock site" });
    expect(parseQuickAdd("Call #project/'new site office'", "Asia/Riyadh", now, known))
      .toMatchObject({ title: "Call", projectSlug: "new-site-office" });
    // Quoted name plus title, priority, date/time and another tag after it.
    expect(parseQuickAdd('Call supplier #project/"new site office" !p1 @tomorrow 10:00 #errand', "Asia/Riyadh", now, known))
      .toMatchObject({ title: "Call supplier", projectSlug: "new-site-office", priority: 1, dueDate: "2026-11-13", dueTime: "10:00", tags: ["project/new-site-office", "errand"] });
    expect(parseQuickAdd('#project/"new site office" Call supplier #errand @tomorrow', "Asia/Riyadh", now, known))
      .toMatchObject({ title: "Call supplier", projectSlug: "new-site-office", dueDate: "2026-11-13" });
    // Recurring task text keeps recurrence with a spaced project either side.
    expect(parseQuickAdd("Water plants #project/harbor view 🔁 every week @tomorrow", "Asia/Riyadh", now, known))
      .toMatchObject({ title: "Water plants", projectSlug: "harbor-view", recurrence: "every week" });
    expect(parseQuickAdd("Water plants 🔁 every week #project/harbor view", "Asia/Riyadh", now, known))
      .toMatchObject({ title: "Water plants", projectSlug: "harbor-view", recurrence: "every week" });
  });
  it("service parity: direct create, edit, recurrence clone, no duplicates", async () => {
    const { db, service } = setup();
    await service.createProject("harbor view");
    // Direct create (the POST /api/tasks path) with the spaced name.
    const t = await service.create({ text: "Call supplier #project/harbor view" });
    expect(t.title).toBe("Call supplier");
    expect(t.tags).toContain("project/harbor-view");
    // Quoted brand-new spaced name creates the full project, once.
    const q = await service.create({ text: 'Site visit #project/"new site office"' });
    expect(q.title).toBe("Site visit");
    expect(q.tags).toContain("project/new-site-office");
    expect(db.select().from(projects).all().find((p) => p.slug === "new-site-office")?.title).toBe("new site office");
    // Slug collision: hyphen/underscore variants create no duplicate and
    // keep the original title.
    await service.createProject("harbor-view");
    await service.createProject("harbor_view");
    const hv = db.select().from(projects).all().filter((p) => p.slug === "harbor-view");
    expect(hv).toHaveLength(1);
    expect(hv[0]!.title).toBe("harbor view");
    // Unknown unquoted spaced: first word only (creates that one-word
    // project via the indexer, as before — never the whole phrase).
    const u = await service.create({ text: "Call #project/unknown words here" });
    expect(u.title).toBe("Call words here");
    expect(u.tags).toContain("project/unknown");
    expect(db.select().from(projects).all().some((p) => p.slug === "unknown-words-here")).toBe(false);
    // Empty quotes on save: no empty-slug project, title kept.
    const e = await service.create({ text: 'Email quote #project/""' });
    expect(e.title).toBe("Email quote");
    expect(db.select().from(projects).all().some((p) => p.slug === "")).toBe(false);
    // Edit/update: title edit preserves the spaced project; the stored
    // line carries the slug form, so re-parsing cannot steal title words.
    const edited = await service.update(t.id, { title: "Call supplier about the view" });
    expect(edited.title).toBe("Call supplier about the view");
    expect(edited.tags).toContain("project/harbor-view");
    expect(edited.projectId).toBe(t.projectId);
    // Recurring: completing clones the next occurrence in the same project.
    const r = await service.create({ text: "Water plants #project/harbor view 🔁 every week @tomorrow" });
    expect(r).toMatchObject({ title: "Water plants", recurrence: "every week" });
    expect(r.tags).toContain("project/harbor-view");
    await service.update(r.id, { status: "done" });
    expect(service.get(r.id).status).toBe("done");
    const clones = db.select().from(tasks).all().filter((x) => x.title === "Water plants" && x.id !== r.id);
    expect(clones).toHaveLength(1);
    expect(clones[0]).toMatchObject({ recurrence: "every week", projectId: r.projectId });
    expect(clones[0]!.tags).toContain("project/harbor-view");
    expect(db.select().from(projects).all().filter((p) => p.slug === "harbor-view")).toHaveLength(1);
  });
  it("supports @tomorrow with a time and @+Nd", () => {
    expect(parseQuickAdd("Backup @tomorrow 08:00", "Asia/Riyadh", now)).toMatchObject({ dueDate: "2026-11-13", dueTime: "08:00" });
    expect(parseQuickAdd("Renew cert @+7d", "Asia/Riyadh", now).dueDate).toBe("2026-11-19");
  });
});
