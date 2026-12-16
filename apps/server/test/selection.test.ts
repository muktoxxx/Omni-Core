import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error web module, plain TS with no DOM deps at import time
import { installSelectionGuard, isSelectableTarget, SELECTABLE_SELECTOR } from "../../web/src/lib/selection.ts";

const fakeEl = (matches: boolean) => ({ closest: (s: string) => (matches && s === SELECTABLE_SELECTOR ? {} : null) });

describe("isSelectableTarget", () => {
  it("allows fields, code and .selectable note bodies", () => {
    expect(isSelectableTarget(fakeEl(true))).toBe(true);
    expect(SELECTABLE_SELECTOR).toContain("input");
    expect(SELECTABLE_SELECTOR).toContain("textarea");
    expect(SELECTABLE_SELECTOR).toContain("[contenteditable]");
    expect(SELECTABLE_SELECTOR).toContain(".selectable");
  });
  it("blocks app chrome and non-elements", () => {
    expect(isSelectableTarget(fakeEl(false))).toBe(false);
    expect(isSelectableTarget(null)).toBe(false);
    expect(isSelectableTarget({})).toBe(false);
  });
});

describe("installSelectionGuard", () => {
  it("preventDefaults selectstart/contextmenu outside selectable areas only", () => {
    const handlers = new Map<string, (e: unknown) => void>();
    const doc = {
      addEventListener: (t: string, fn: (e: unknown) => void) => handlers.set(t, fn),
      removeEventListener: (t: string) => handlers.delete(t),
    };
    const uninstall = installSelectionGuard(doc as never);
    for (const type of ["selectstart", "contextmenu"]) {
      let prevented = false;
      handlers.get(type)!({ target: fakeEl(false), preventDefault: () => (prevented = true) });
      expect(prevented).toBe(true);
      prevented = false;
      handlers.get(type)!({ target: fakeEl(true), preventDefault: () => (prevented = true) });
      expect(prevented).toBe(false);
    }
    uninstall();
    expect(handlers.size).toBe(0);
  });
});

describe("styles.css selection rules", () => {
  const css = readFileSync(new URL("../../web/src/styles.css", import.meta.url), "utf8");
  it("disables selection + touch callout on the app shell", () => {
    expect(css).toMatch(/html, body, #root \{[^}]*user-select: none/);
    expect(css).toMatch(/html, body, #root \{[^}]*-webkit-touch-callout: none/);
    expect(css).toContain("-webkit-tap-highlight-color: transparent");
  });
  it("re-enables selection for fields, code and note bodies", () => {
    expect(css).toMatch(/input, textarea, select, pre, code, \.selectable,[^}]*user-select: text/);
  });
});
