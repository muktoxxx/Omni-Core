import { describe, expect, it } from "vitest";
import { parseProjectWorkInfo, setNoteWorkInfo } from "../src/tasks/workinfo.js";
import { setup } from "./helpers.js";

describe("project work info (Work type + Quote No)", () => {
  it("legacy Systems/References read as Work type/Quote No", () => {
    const raw = `---\nproject: "Site"\narea: work\n---\n\n# Site\n\n## Systems\nCCTV · Network · Alarm\n\n## References\nAJ-1, AJ-2\n\n## Tasks\n`;
    expect(parseProjectWorkInfo(raw)).toEqual({ workType: "CCTV · Network · Alarm", quoteNo: "AJ-1, AJ-2" });
  });
  it("frontmatter wins, save migrates legacy sections, clear removes both", () => {
    const raw = `---\nproject: "Site"\nwork_type: "Old"\n---\n\n## Systems\nLegacy\n\n## References\nAJ-9\n\n## Tasks\n- [ ] x\n`;
    const saved = setNoteWorkInfo(raw, { workType: "CCTV · Alarm", quoteNo: "AJ-9" }, "Site");
    expect(saved).toContain('work_type: "CCTV · Alarm"');
    expect(saved).toContain('quote_no: "AJ-9"');
    expect(saved).not.toContain("## Systems");
    expect(saved).not.toContain("## References");
    expect(saved).toContain("## Tasks");
    const cleared = setNoteWorkInfo(saved, { workType: null, quoteNo: null }, "Site");
    expect(parseProjectWorkInfo(cleared)).toEqual({ workType: null, quoteNo: null });
  });
  it("service get/set preserves omitted field and indexes DB", async () => {
    const s = setup();
    await s.service.createProject("Harbor Site");
    const path = "projects/harbor-site.md";
    await s.service.writeNote(path, s.read(path) + "\n## Systems\nIP CCTV · Intercom\n\n## References\nAJ-100\n", (await import("../src/util/hash.js")).sha256(s.read(path)));
    expect(await s.service.getProjectWorkInfo("harbor-site")).toEqual({ workType: "IP CCTV · Intercom", quoteNo: "AJ-100" });
    expect(await s.service.setProjectWorkInfo("harbor-site", { quoteNo: "AJ-101" }))
      .toEqual({ workType: "IP CCTV · Intercom", quoteNo: "AJ-101" });
    const note = s.read(path);
    expect(note).toContain('work_type: "IP CCTV · Intercom"');
    expect(note).not.toContain("## Systems");
    await expect(s.service.setProjectWorkInfo("harbor-site", { workType: "x".repeat(501) })).rejects.toThrow(/too long/);
  });
  it("multi-line/duplicate/blank legacy, empty frontmatter, hostile values", () => {
    const raw = `---\nproject: "Site"\nwork_type: ""\nwork_type: "Dup"\n---\n\n## Systems\n- CCTV: north "gate"\n\n- CCTV: north "gate"\nAlarm\n\n## Systems\nIntercom\n\n## References\n\n## Notes\nkeep me\n`;
    // Empty first work_type falls through to the duplicate; legacy merged+deduped only when no fm value.
    expect(parseProjectWorkInfo(raw).workType).toBe("Dup");
    const legacyOnly = raw.replace('work_type: "Dup"\n', "");
    expect(parseProjectWorkInfo(legacyOnly)).toEqual({ workType: 'CCTV: north "gate" · Alarm · Intercom', quoteNo: null });
    const saved = setNoteWorkInfo(legacyOnly, parseProjectWorkInfo(legacyOnly), "Site");
    expect(saved).toContain("## Notes\nkeep me");
    expect(saved.match(/^work_type:/gm)).toHaveLength(1);
    expect(parseProjectWorkInfo(saved).workType).toBe('CCTV: north "gate" · Alarm · Intercom');
    const hostile = setNoteWorkInfo(saved, { workType: ' a: "b"\nquote_no: injected ', quoteNo: null }, "Site");
    expect(parseProjectWorkInfo(hostile)).toEqual({ workType: 'a: "b" quote_no: injected', quoteNo: null });
    expect(hostile.match(/^quote_no:/gm)).toBeNull();
  });
  it("personal rejected, unknown slug, long legacy preserved on other-field save", async () => {
    const s = setup();
    await s.service.createProject("Home Thing", new Date(), { area: "personal" });
    await expect(s.service.setProjectWorkInfo("home-thing", { workType: "CCTV" })).rejects.toThrow(/Work projects/);
    await expect(s.service.getProjectWorkInfo("nope")).rejects.toThrow(/No project/);
    await s.service.createProject("Long Site");
    const path = "projects/long-site.md";
    const long = "x".repeat(600);
    await s.service.writeNote(path, s.read(path) + `\n## Systems\n${long}\n`, (await import("../src/util/hash.js")).sha256(s.read(path)));
    expect((await s.service.setProjectWorkInfo("long-site", { quoteNo: "AJ-1" })).workType).toBe(long);
  });
});
