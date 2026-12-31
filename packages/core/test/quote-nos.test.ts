import { describe, expect, it } from "vitest";
import { DEFAULT_NAG_CONFIG, parseQuoteNos, search, workDashboard } from "../src/index.js";
import { setup } from "./helpers.js";

const nag = { ...DEFAULT_NAG_CONFIG, timeZone: "Asia/Riyadh" };

describe("multiple quote numbers", () => {
  it("parses comma lists and ranges exactly as written in Project info", () => {
    expect(parseQuoteNos("AJ-57276, AJ-57277")).toEqual(["AJ-57276", "AJ-57277"]);
    expect(parseQuoteNos("AJ-57117 to AJ-57121")).toEqual(
      ["AJ-57117", "AJ-57118", "AJ-57119", "AJ-57120", "AJ-57121"]);
    expect(parseQuoteNos("AJ-57117–AJ-57121")).toHaveLength(5);
    expect(parseQuoteNos("AJ-57117 to 57121")).toHaveLength(5);
    expect(parseQuoteNos("AJ-57276, 57277")).toEqual(["AJ-57276", "AJ-57277"]);
    expect(parseQuoteNos("AJ-1, AJ-1, junk words, AJ-2")).toEqual(["AJ-1", "AJ-2"]);
    expect(parseQuoteNos(null)).toEqual([]);
    expect(parseQuoteNos("AJ-1 to AJ-99999")).toHaveLength(100); // capped
  });

  it("search and dashboard expose every quote, matched by any one", async () => {
    const { db, service } = setup();
    await service.createProject("Alarm Site", new Date(), { area: "work" });
    await service.setProjectWorkInfo("alarm-site", { workType: "CCTV, WAP, Video Intercom & LAN · Alarm", quoteNo: "AJ-57276, AJ-57277" });
    await service.createProject("Range Site", new Date(), { area: "work" });
    await service.setProjectWorkInfo("range-site", { workType: "CCTV · Data + Network · Smart UPS", quoteNo: "AJ-57117 to AJ-57121" });

    // Second in list and middle of range both find their project, exact.
    expect(search(db, "aj57277", nag).projects[0]).toMatchObject(
      { slug: "alarm-site", matched: "Quote AJ-57277", quoteNos: ["AJ-57276", "AJ-57277"] });
    expect(search(db, "AJ-57119", nag).projects[0]).toMatchObject(
      { slug: "range-site", matched: "Quote AJ-57119" });
    expect(search(db, "57121", nag).projects.map((p) => p.slug)).toContain("range-site");

    const dash = workDashboard(db, nag);
    expect(dash.projects.find((p) => p.slug === "alarm-site")?.quoteNos)
      .toEqual(["AJ-57276", "AJ-57277"]);
    expect(dash.projects.find((p) => p.slug === "range-site")?.quoteNos)
      .toEqual(["AJ-57117", "AJ-57118", "AJ-57119", "AJ-57120", "AJ-57121"]);
  });
});
