import type { WorkDashboardProject } from "./types";

/** Work-dashboard stat filters (v0.9.29): tapping a summary number filters
 *  the project list under it. Pure so it is unit-tested without the UI. */
export type DashboardFilter = "all" | "remaining" | "waiting" | "blocked" | "stale" | "overdue" | "followups" | "cost";

export const DASHBOARD_FILTER_LABEL: Record<DashboardFilter, string> = {
  all: "All projects",
  remaining: "Remaining",
  waiting: "Waiting",
  blocked: "Blocked",
  stale: "Stale",
  overdue: "Overdue",
  followups: "Follow-ups due",
  cost: "Cost total",
};

export function dashboardProjectMatches(p: WorkDashboardProject, filter: DashboardFilter): boolean {
  switch (filter) {
    case "all": return true;
    case "remaining": return p.open > 0;
    case "waiting": return p.waiting > 0;
    case "blocked": return p.blocked > 0;
    case "stale": return p.stale;
    case "overdue": return p.overdue > 0;
    case "followups": return p.followupsDue > 0;
    case "cost": return p.costTotal > 0;
  }
}

export function filterDashboardProjects(projects: WorkDashboardProject[], filter: DashboardFilter): WorkDashboardProject[] {
  const out = projects.filter((p) => dashboardProjectMatches(p, filter));
  // Cost view reads as a ranking: biggest cost first.
  return filter === "cost" ? [...out].sort((a, b) => b.costTotal - a.costTotal) : out;
}

/** Quote chips shown before the "+N more" toggle (dashboard rows and
 *  Project info). Keeps a range of quotes from flooding the row. */
export const QUOTE_CHIPS_SHOWN = 3;

export function visibleQuoteNos(quoteNos: string[], expanded: boolean): { shown: string[]; hidden: number } {
  if (expanded || quoteNos.length <= QUOTE_CHIPS_SHOWN) return { shown: quoteNos, hidden: 0 };
  return { shown: quoteNos.slice(0, QUOTE_CHIPS_SHOWN), hidden: quoteNos.length - QUOTE_CHIPS_SHOWN };
}
