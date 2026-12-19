import { describe, expect, it } from "vitest";
import { parseIdeas, renderIdeaLine } from "../src/tasks/ideas.js";
import { setup } from "./helpers.js";

describe("project ideas", () => {
  it("round-trips a rendered idea line", () => {
    const raw = `## Ideas\n${renderIdeaLine({ id: "idea-abc123", text: "Try OSPF lab", topic: "Routing", pinned: true, created: "2026-12-16" })}\n`;
    expect(parseIdeas(raw)).toEqual([{ id: "idea-abc123", text: "Try OSPF lab", topic: "Routing", pinned: true, created: "2026-12-16" }]);
  });

  it("keeps a leading [bracket] in idea text, not as a topic", () => {
    const raw = `## Ideas\n${renderIdeaLine({ id: "idea-abc124", text: "[IGGY] check this", topic: null, pinned: false, created: "2026-12-16" })}\n`;
    expect(parseIdeas(raw)[0]).toMatchObject({ text: "[IGGY] check this", topic: null });
  });

  it("reads plain Obsidian bullets, ignores tasks and other sections", () => {
    const raw = "# P\n\n## Tasks\n- [ ] real task\n\n## Ideas\n- plain idea from obsidian\n- [ ] not an idea\n\n## Log\n- not counted\n";
    const ideas = parseIdeas(raw);
    expect(ideas).toHaveLength(1);
    expect(ideas[0]!.text).toBe("plain idea from obsidian");
  });

  it("capture, pin, search, edit, convert, delete in the project note", async () => {
    const s = setup();
    const { slug } = await s.service.createProject("CCNA");
    const a = await s.service.addIdea(slug, { text: "Build a home lab topology", topic: "Labs" });
    const b = await s.service.addIdea(slug, { text: "Post weekly progress" });
    expect(s.read(`projects/${slug}.md`)).toContain("## Ideas");
    expect(s.read(`projects/${slug}.md`)).toContain("[Labs] Build a home lab topology");

    await s.service.updateIdea(slug, b.id, { pinned: true });
    let ideas = await s.service.listIdeas(slug);
    expect(ideas.find((i) => i.id === b.id)!.pinned).toBe(true); // pin is a marker; order is manual/file order
    expect(await s.service.listIdeas(slug, "lab")).toHaveLength(1);
    expect(await s.service.listIdeas(slug, "Labs")).toHaveLength(1);

    const edited = await s.service.updateIdea(slug, a.id, { text: "Build a GNS3 lab", topic: null });
    expect(edited.topic).toBeNull();

    const { task } = await s.service.convertIdea(slug, a.id);
    expect(task.title).toContain("Build a GNS3 lab");
    ideas = await s.service.listIdeas(slug);
    expect(ideas.map((i) => i.id)).toEqual([b.id]);

    await s.service.deleteIdea(slug, b.id);
    expect(await s.service.listIdeas(slug)).toHaveLength(0);
    await expect(s.service.deleteIdea(slug, b.id)).rejects.toThrow();
    await expect(s.service.addIdea(slug, { text: "  " })).rejects.toThrow();
  });
});
