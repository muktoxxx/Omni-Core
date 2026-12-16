import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("tablet breakpoint", () => {
  const platform = read("../../web/src/app/platform.tsx");
  it("uses one sidebar breakpoint for init and resize", () => {
    const queries = [...platform.matchAll(/matchMedia\("\(min-width: (\d+)px\)"\)/g)].map((m) => m[1]);
    expect(queries.length).toBeGreaterThan(0);
    expect(new Set(queries).size).toBe(1);
    expect(queries[0]).toBe("768");
  });
});

describe("note body colour", () => {
  const markdown = read("../../web/src/lib/markdown.tsx");
  it("uses the theme foreground token, not a hard-coded pale colour", () => {
    expect(markdown).not.toContain("#d4d7de");
    expect(markdown).toContain("selectable text-[15px] leading-relaxed text-fg");
  });
});

describe("mock AI relative dates", () => {
  const mock = read("../../../tests/lib/mock-ai.mjs");
  it("resolves tomorrow against the prompt's local date, not UTC", () => {
    expect(mock).toContain("addDays(today(system), 1)");
    expect(mock).toMatch(/Today is \\w\+/);
  });
});
