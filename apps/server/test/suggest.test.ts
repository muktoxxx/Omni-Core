import { describe, expect, it } from "vitest";
import { suggestFor } from "../../web/src/tg/suggest.js";

const ctx = { today: "2026-11-12", projects: [{ slug: "emo", title: "emo" }, { slug: "home-lab", title: "Home Lab" }], tags: ["homelab", "errand"] };
const ins = (w: string) => suggestFor(w, ctx).map((s) => s.insert || (s.pickDate ? "pick" : ""));

describe("quick-add suggestions (Mini App)", () => {
  it("@ → dates, filtered as you type", () => {
    expect(ins("@")).toEqual(["@today", "@tomorrow", "@+2d", "@+3d", "@+7d", "pick"]);
    expect(ins("@to")).toEqual(["@today", "@tomorrow"]);
    expect(ins("@tom")).toEqual(["@tomorrow"]);
    expect(suggestFor("@", ctx)[1]!.hint).toBe("Fri 13 Nov");
  });
  it("! → priorities", () => {
    expect(ins("!")).toEqual(["!p1", "!p2", "!p3", "!p4"]);
    expect(ins("!p2")).toEqual(["!p2"]);
  });
  it("# → projects, tags, and creating a new project", () => {
    expect(ins("#")).toEqual(["#project/emo", "#project/home-lab", "#homelab", "#errand"]);
    expect(ins("#project/")).toEqual(["#project/emo", "#project/home-lab"]);
    expect(ins("#home")).toEqual(["#project/home-lab", "#homelab", "#project/home"]);
    expect(suggestFor("#project/garden", ctx).map((s) => s.label)).toEqual(["New project “garden”"]);
  });
  it("spaced project names keep suggesting and create quoted", () => {
    const spaced = { ...ctx, projects: [...ctx.projects, { slug: "harbor-view", title: "harbor view" }] };
    expect(suggestFor("#project/harbor vi", spaced).map((x) => x.insert)).toContain("#project/harbor-view");
    expect(suggestFor("#project/harbor_vi", spaced).map((x) => x.insert)).toContain("#project/harbor-view");
    expect(suggestFor("#project/new site", ctx)[0]).toMatchObject({ label: "New project “new site”", insert: '#project/"new site"' });
  });
  it("# → projects grouped Work first, new project disclosed as Work", () => {
    const grouped = { ...ctx, projects: [
      { slug: "ccna", title: "CCNA", area: "personal" as const },
      { slug: "site", title: "Client Site", area: "work" as const },
    ] };
    const out = suggestFor("#project/", grouped);
    expect(out.map((x) => x.insert)).toEqual(["#project/site", "#project/ccna"]);
    expect(out.map((x) => x.hint)).toEqual(["Work project", "Personal project"]);
    expect(suggestFor("#project/garden", grouped)[0]!.hint).toBe("create in Work");
  });
  it("numbers → times; every → repeats; plain words → nothing", () => {
    expect(ins("9")).toEqual(["09:00", "09:30", "21:00", "21:30"]);
    expect(ins("18:3")).toEqual(["18:30"]);
    expect(ins("25")).toEqual([]);
    expect(ins("ev")).toEqual(["🔁 every day", "🔁 every weekday", "🔁 every week", "🔁 every month"]);
    expect(ins("every w")).toEqual(["🔁 every weekday", "🔁 every week"]);
    expect(ins("battery")).toEqual([]);
  });
});
