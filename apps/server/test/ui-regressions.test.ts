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

describe("notification icon is PNG", () => {
  it("service worker passes a PNG icon+badge, never SVG (Edge toast fallback)", () => {
    const sw = read("../../web/public/sw.js");
    expect(sw).toContain('icon: ICON, badge: BADGE');
    expect(sw).toMatch(/const BADGE = "\/badge-96\.png\?v=/);
    expect(sw).toMatch(/const ICON = "\/icon-192\.png\?v=/);
    expect(sw).not.toMatch(/icon:.*\.svg/);
  });
  it("manifest and favicon reference generated PNG icons", () => {
    const manifest = read("../../web/public/manifest.webmanifest");
    expect(manifest).toContain("/icon-192.png");
    expect(manifest).toContain("/icon-maskable-512.png");
    expect(read("../../web/index.html")).toContain("/favicon-32.png");
    expect(read("../../web/package.json")).toContain("generate-icons.mjs");
  });
});

describe("login viewport anchoring", () => {
  it("sizes shell from visualViewport, never scrollIntoView center (void below form)", () => {
    const login = read("../../web/src/web/Login.tsx");
    const css = read("../../web/src/styles.css");
    expect(login).toContain("visualViewport");
    expect(login).toContain('"--vv-h"');
    expect(login).not.toContain('block: "center"');
    expect(css).toContain("height: var(--vv-h, 100dvh)");
    expect(css).not.toMatch(/\.login-shell \{[^}]*min-height: 100dvh/);
  });
});
