import { describe, expect, it } from "vitest";
import { parseProjectUpdates, renderProjectUpdateLine } from "../src/tasks/updates.js";
import { setup } from "./helpers.js";

describe("project updates (## Updates in the project note)", () => {
  it("round-trips a rendered dated line with its edit stamp", () => {
    const raw = `## Updates\n${renderProjectUpdateLine({ id: "update-abc123", text: "Cables pulled to floor 2", date: "2026-12-29", updatedAt: "2026-12-29T08:00:00.000Z" })}\n`;
    expect(parseProjectUpdates(raw)).toEqual([
      { id: "update-abc123", text: "Cables pulled to floor 2", date: "2026-12-29", updatedAt: "2026-12-29T08:00:00.000Z" },
    ]);
  });

  it("reads plain Obsidian bullets (dated or not), ignores tasks and other sections", () => {
    const raw = "# P\n\n## Tasks\n- [ ] real task\n\n## Updates\n- 2026-12-28 — Switch delivered\n- plain note from obsidian\n- [ ] not an update\n\n## Ideas\n- not counted\n";
    const updates = parseProjectUpdates(raw);
    expect(updates.map((u) => u.text)).toEqual(["Switch delivered", "plain note from obsidian"]);
    expect(updates[0]!.date).toBe("2026-12-28");
    expect(updates[1]!.date).toBeNull();
  });

  it("add (newest first), edit keeps the date, delete, empty rejected", async () => {
    const s = setup();
    const { slug } = await s.service.createProject("Harbor");
    const a = await s.service.addProjectUpdate(slug, { text: "First update" });
    const b = await s.service.addProjectUpdate(slug, { text: "Second update" });
    expect(a.date).toBeTruthy();
    expect(s.read(`projects/${slug}.md`)).toContain("## Updates");
    let list = await s.service.listProjectUpdates(slug);
    expect(list.map((u) => u.id)).toEqual([b.id, a.id]); // newest first

    const edited = await s.service.updateProjectUpdate(slug, a.id, { text: "First update, corrected" });
    expect(edited.date).toBe(a.date);
    expect(edited.updatedAt! >= a.updatedAt!).toBe(true);
    list = await s.service.listProjectUpdates(slug);
    expect(list.find((u) => u.id === a.id)!.text).toBe("First update, corrected");

    await s.service.deleteProjectUpdate(slug, b.id);
    expect((await s.service.listProjectUpdates(slug)).map((u) => u.id)).toEqual([a.id]);
    await expect(s.service.deleteProjectUpdate(slug, b.id)).rejects.toThrow();
    await expect(s.service.addProjectUpdate(slug, { text: "  " })).rejects.toThrow();
    await expect(s.service.updateProjectUpdate(slug, a.id, { text: " " })).rejects.toThrow();
  });
});
