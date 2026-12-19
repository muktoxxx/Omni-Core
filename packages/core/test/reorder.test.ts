import { describe, expect, it } from "vitest";
import { listTasks } from "../src/tasks/queries.js";
import { applyTaskOrder, saveTaskOrder } from "../src/tasks/orders.js";
import { projectStats } from "../src/tasks/views.js";
import { DEFAULT_NAG_CONFIG } from "../src/nag/engine.js";
const nag = { ...DEFAULT_NAG_CONFIG, timeZone: "Asia/Riyadh" };
import { setup } from "./helpers.js";

describe("project task reorder", () => {
  it("persists manual order, moves note lines, survives re-index", async () => {
    const s = setup();
    const { slug } = await s.service.createProject("Smart-home");
    const a = await s.service.create({ text: "Remove old entities", projectSlug: slug });
    const b = await s.service.create({ text: "Check easyctl apps", projectSlug: slug });
    const c = await s.service.create({ text: "Create new VM", projectSlug: slug });

    await s.service.reorderProjectTasks(slug, [c.id, a.id, b.id]);

    const listed = listTasks(s.db, { projectSlug: slug, manualOrder: true }).map((t) => t.id);
    expect(listed).toEqual([c.id, a.id, b.id]);
    const note = s.read(`projects/${slug}.md`);
    expect(note.indexOf("Create new VM")).toBeLessThan(note.indexOf("Remove old entities"));
    expect(note.indexOf("Remove old entities")).toBeLessThan(note.indexOf("Check easyctl apps"));

    await s.indexer.indexFileUnlocked(`projects/${slug}.md`);
    expect(listTasks(s.db, { projectSlug: slug, manualOrder: true }).map((t) => t.id)).toEqual([c.id, a.id, b.id]);
  });

  it("refuses a stale or foreign list instead of merging silently", async () => {
    const s = setup();
    const { slug } = await s.service.createProject("Smart-home");
    const a = await s.service.create({ text: "One", projectSlug: slug });
    await s.service.create({ text: "Two", projectSlug: slug });
    await expect(s.service.reorderProjectTasks(slug, [a.id])).rejects.toThrow(/changed while you were dragging/);
    await expect(s.service.reorderProjectTasks(slug, [a.id, a.id])).rejects.toThrow(/changed while you were dragging/);
    await expect(s.service.reorderProjectTasks("nope", [])).rejects.toThrow();
  });

  it("new tasks append after the manually ordered ones", async () => {
    const s = setup();
    const { slug } = await s.service.createProject("Smart-home");
    const a = await s.service.create({ text: "First added", projectSlug: slug });
    const b = await s.service.create({ text: "Second added", projectSlug: slug });
    await s.service.reorderProjectTasks(slug, [b.id, a.id]);
    const c = await s.service.create({ text: "Added later", projectSlug: slug });
    expect(listTasks(s.db, { projectSlug: slug, manualOrder: true }).map((t) => t.id)).toEqual([b.id, a.id, c.id]);
  });
});

describe("manual order everywhere", () => {
  it("scoped task order: listed first in saved order, unlisted keep incoming order", async () => {
    const s = setup();
    const a = await s.service.create({ text: "Alpha" });
    const b = await s.service.create({ text: "Bravo" });
    const c = await s.service.create({ text: "Charlie" });
    saveTaskOrder(s.db, "board:ready", [c.id, a.id]);
    expect(applyTaskOrder(s.db, "board:ready", [a, b, c]).map((t) => t.id)).toEqual([c.id, a.id, b.id]);
    expect(applyTaskOrder(s.db, "today:later", [a, b, c]).map((t) => t.id)).toEqual([a.id, b.id, c.id]);
  });

  it("projects list reorder persists in projectStats", async () => {
    const s = setup();
    await s.service.createProject("Alpha");
    await s.service.createProject("Bravo");
    const before = projectStats(s.db, nag);
    await s.service.reorderProjects([...before].reverse().map((p) => p.id));
    const after = projectStats(s.db, nag);
    expect(after.map((p) => p.slug)).toEqual([...before].reverse().map((p) => p.slug));
    await expect(s.service.reorderProjects([before[0]!.id])).rejects.toThrow(/changed while you were dragging/);
  });

  it("ideas reorder rewrites note lines", async () => {
    const s = setup();
    const { slug } = await s.service.createProject("Smart-home");
    const a = await s.service.addIdea(slug, { text: "First idea" });
    const b = await s.service.addIdea(slug, { text: "Second idea" });
    await s.service.reorderIdeas(slug, [b.id, a.id]);
    expect((await s.service.listIdeas(slug)).map((i) => i.id)).toEqual([b.id, a.id]);
    const note = s.read(`projects/${slug}.md`);
    expect(note.indexOf("Second idea")).toBeLessThan(note.indexOf("First idea"));
  });

  it("subtask reorder rewrites indented lines", async () => {
    const s = setup();
    const parent = await s.service.create({ text: "Parent task" });
    const kids = await s.service.addSubtasks(parent.id, ["Step one", "Step two", "Step three"]);
    await s.service.reorderSubtasks(parent.id, [kids[2]!.id, kids[0]!.id, kids[1]!.id]);
    const rows = s.db.$client.prepare("SELECT title FROM tasks WHERE parent_task_id = ? ORDER BY ordinal").all(parent.id) as { title: string }[];
    expect(rows.map((r) => r.title)).toEqual(["Step three", "Step one", "Step two"]);
  });
});
