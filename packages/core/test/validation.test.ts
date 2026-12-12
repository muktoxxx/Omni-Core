import { describe, expect, it } from "vitest";
import { isRealDate, isRealTime, slugify, ValidationError } from "../src/index.js";
import { setup } from "./helpers.js";

describe("daily-use validation", () => {
  it("rejects impossible dates and times, accepts real ones", () => {
    expect(isRealDate("2026-02-31")).toBe(false);
    expect(isRealDate("2024-02-29")).toBe(true);
    expect(isRealDate("2026-13-01")).toBe(false);
    expect(isRealTime("99:99")).toBe(false);
    expect(isRealTime("23:59")).toBe(true);
  });
  it("whitespace-only task/log/project is a ValidationError, not a crash", async () => {
    const s = setup();
    await expect(s.service.create({ text: "   " })).rejects.toBeInstanceOf(ValidationError);
    await expect(s.service.createMany({ text: "  " })).rejects.toBeInstanceOf(ValidationError);
    await expect(s.service.appendLog("   ")).rejects.toBeInstanceOf(ValidationError);
    await expect(s.service.createProject("   ")).rejects.toBeInstanceOf(ValidationError);
    await expect(s.service.create({ text: "Impossible 📅 2026-02-31" })).rejects.toBeInstanceOf(ValidationError);
  });
  it("Arabic and emoji project names get usable slugs", async () => {
    const s = setup();
    expect(slugify("مشروع المنزل")).toBe("مشروع-المنزل");
    const ar = await s.service.createProject("مشروع المنزل");
    expect(ar.slug).toBe("مشروع-المنزل");
    const em = await s.service.createProject("🏠🏠");
    expect(em.slug).toMatch(/^project-[0-9a-f]{8}$/);
    const t = await s.service.create({ text: "Fix sink", projectSlug: ar.slug });
    expect(t.title).toBe("Fix sink");
  });
});
