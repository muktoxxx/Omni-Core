import { describe, expect, it } from "vitest";
import { filterDashboardProjects, visibleQuoteNos } from "../../web/src/lib/dashboardFilter.ts";
import type { WorkDashboardProject } from "../../web/src/lib/types.ts";

const proj = (slug: string, patch: Partial<WorkDashboardProject>): WorkDashboardProject => ({
  id: slug, title: slug, slug, workType: null, quoteNo: null, quoteNos: [],
  total: 0, open: 0, done: 0, overdue: 0, waitingClient: 0, waitingMaterial: 0,
  waiting: 0, blocked: 0,
  labels: { not_started: 0, in_progress: 0, waiting_client: 0, waiting_material: 0, blocked: 0, done: 0 },
  stale: false, lastActivity: null, followupsDue: 0, costTotal: 0, ...patch,
});

const projects = [
  proj("waiting-one", { open: 3, waiting: 2, waitingClient: 2 }),
  proj("blocked-one", { open: 1, blocked: 1, overdue: 1 }),
  proj("stale-one", { open: 2, stale: true, followupsDue: 1 }),
  proj("costly", { open: 0, done: 4, costTotal: 900 }),
  proj("cheap", { open: 1, costTotal: 50 }),
  proj("empty", {}),
];
const slugs = (f: Parameters<typeof filterDashboardProjects>[1]) => filterDashboardProjects(projects, f).map((p) => p.slug);

describe("dashboard stat filters", () => {
  it("each number filters to only its projects", () => {
    expect(slugs("all")).toHaveLength(6);
    expect(slugs("remaining")).toEqual(["waiting-one", "blocked-one", "stale-one", "cheap"]);
    expect(slugs("waiting")).toEqual(["waiting-one"]);
    expect(slugs("blocked")).toEqual(["blocked-one"]);
    expect(slugs("stale")).toEqual(["stale-one"]);
    expect(slugs("overdue")).toEqual(["blocked-one"]);
    expect(slugs("followups")).toEqual(["stale-one"]);
  });
  it("cost filters and ranks biggest first", () => {
    expect(slugs("cost")).toEqual(["costly", "cheap"]);
  });
});

describe("quote chip collapse", () => {
  const eight = ["AJ-57091", "AJ-57092", "AJ-57093", "AJ-57094", "AJ-57095", "AJ-57096", "AJ-57097", "AJ-57098"];
  it("shows 3 and hides the rest until expanded", () => {
    expect(visibleQuoteNos(eight, false)).toEqual({ shown: eight.slice(0, 3), hidden: 5 });
    expect(visibleQuoteNos(eight, true)).toEqual({ shown: eight, hidden: 0 });
    expect(visibleQuoteNos(eight.slice(0, 3), false).hidden).toBe(0);
  });
});
