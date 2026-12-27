import { describe, expect, it } from "vitest";
import { setOwner, topOwner, type OwnerEntry } from "../../web/src/lib/ownerStack.ts";

describe("frame Back/main-button owner stack", () => {
  it("closing a sheet over a project restores the project's Back (reported bug)", () => {
    const project = Symbol("project");
    const addSheet = Symbol("add-sheet");
    let stack: OwnerEntry<string>[] = [];
    stack = setOwner(stack, project, "back-to-projects");
    expect(topOwner(stack)).toBe("back-to-projects");
    stack = setOwner(stack, addSheet, "close-sheet"); // make a task in the project
    expect(topOwner(stack)).toBe("close-sheet");
    stack = setOwner(stack, addSheet, null); // sheet closes after saving
    expect(topOwner(stack)).toBe("back-to-projects"); // was null before the fix
  });

  it("nested sheets unwind in order, and clearing a buried owner keeps the top", () => {
    const a = Symbol("a"), b = Symbol("b"), c = Symbol("c");
    let stack: OwnerEntry<string>[] = [];
    stack = setOwner(stack, a, "a");
    stack = setOwner(stack, b, "b");
    stack = setOwner(stack, c, "c");
    stack = setOwner(stack, b, null); // buried owner unmounts first
    expect(topOwner(stack)).toBe("c");
    stack = setOwner(stack, c, null);
    expect(topOwner(stack)).toBe("a");
    stack = setOwner(stack, a, null);
    expect(topOwner(stack)).toBeNull();
  });

  it("re-setting a buried owner keeps its place under the sheet, never duplicates", () => {
    const screen = Symbol("screen"), sheet = Symbol("sheet");
    let stack: OwnerEntry<string>[] = [];
    stack = setOwner(stack, screen, "old-label");
    stack = setOwner(stack, sheet, "sheet");
    stack = setOwner(stack, screen, "new-label"); // screen re-registers (deps changed) while buried
    expect(stack).toHaveLength(2);
    expect(topOwner(stack)).toBe("sheet"); // the sheet stays on top
    stack = setOwner(stack, sheet, null); // sheet closes
    expect(topOwner(stack)).toBe("new-label"); // updated value, restored underneath
  });

  it("clearing an owner that never set anything is a no-op", () => {
    const a = Symbol("a");
    const stack = setOwner([], a, "a");
    expect(topOwner(setOwner(stack, Symbol("ghost"), null))).toBe("a");
    expect(topOwner([])).toBeNull();
  });
});
