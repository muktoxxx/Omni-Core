import type { Project } from "./types";
import { parseQuoteNos } from "./quoteNos";

/** Normalise for quote-number matching: "AJ-57323" = "aj 57323" = "aj57323". */
export const normQuote = (v: string | null | undefined) => (v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Does a project match the Projects-screen search? Name/slug, work type,
 *  quote number (exact normalised or partial digits) and people name/role.
 *  Mirrors the server ranking in packages/core searchProjects. */
export function projectMatches(p: Project, query: string): boolean {
  const clean = query.trim().toLowerCase();
  if (!clean) return true;
  const nq = normQuote(clean);
  const quotes = parseQuoteNos(p.quoteNo).map(normQuote);
  if (nq && quotes.some((quote) => quote === nq || (nq.length >= 3 && quote.includes(nq)))) return true;
  if (p.title.toLowerCase().includes(clean) || p.slug.includes(clean.replace(/\s+/g, "-"))) return true;
  if (p.workType?.toLowerCase().includes(clean)) return true;
  return (p.people ?? []).some((x) => x.name.toLowerCase().includes(clean) || x.role?.toLowerCase().includes(clean));
}

/** Exact-quote matches first, then name prefix, then the rest (stable). */
export function sortProjectMatches<T extends Project>(items: T[], query: string): T[] {
  const clean = query.trim().toLowerCase();
  const nq = normQuote(clean);
  const rank = (p: T) => {
    if (nq && parseQuoteNos(p.quoteNo).some((q) => normQuote(q) === nq)) return 0;
    if (p.title.toLowerCase() === clean) return 1;
    if (p.title.toLowerCase().startsWith(clean)) return 2;
    return 3;
  };
  return [...items].sort((a, b) => rank(a) - rank(b));
}
