/** All quote numbers in a stored Quote No field (v0.9.28).
 *  A project can carry several quotes, written as a list
 *  ("AJ-57276, AJ-57277") or a range ("AJ-57117 to AJ-57121",
 *  "AJ-57117–AJ-57121", "AJ-57117 to 57121"). Ranges expand to every
 *  number in between, capped at MAX_QUOTE_NOS so a typo like
 *  "AJ-1 to AJ-99999" cannot flood the UI/search. A bare number after
 *  a full one inherits its prefix ("AJ-57276, 57277"). Duplicates are
 *  dropped; tokens that are not quote-shaped are skipped. */
export const MAX_QUOTE_NOS = 100;
const QUOTE_TOKEN_RE = /^[A-Za-z0-9]+(?:[-_/.][A-Za-z0-9]+)*$/;
const cleanQuoteToken = (s: string) =>
  s.trim().replace(/^#\s*/, "").replace(/^quotes?\s+/i, "").trim();
const isQuoteToken = (s: string) =>
  s.length > 0 && s.length <= 64 && QUOTE_TOKEN_RE.test(s) && /\d/.test(s);

export function parseQuoteNos(raw: string | null | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (q: string) => {
    const key = q.toLowerCase();
    if (out.length < MAX_QUOTE_NOS && isQuoteToken(q) && !seen.has(key)) {
      seen.add(key); out.push(q);
    }
  };
  let prefix = "";
  for (const part of (raw ?? "").split(/[,;\n·]+/)) {
    const token = cleanQuoteToken(part);
    if (!token) continue;
    const range = token.match(/^(.+?)\s+(?:to|through|thru)\s+(.+)$/i)
      ?? token.match(/^(.+?)\s*[–—]\s*(.+)$/)
      ?? token.match(/^(.+?)\s+-\s+(.+)$/);
    const expand = (aRaw: string, bRaw: string): boolean => {
      let a = cleanQuoteToken(aRaw); let b = cleanQuoteToken(bRaw);
      if (/^\d+$/.test(b) && /^(.*?)(\d+)$/.test(a)) b = a.replace(/\d+$/, b);
      const ma = a.match(/^(.*?)(\d+)$/); const mb = b.match(/^(.*?)(\d+)$/);
      if (!ma || !mb || ma[1]!.toLowerCase() !== mb[1]!.toLowerCase()) return false;
      const lo = Math.min(Number(ma[2]), Number(mb[2]));
      const hi = Math.max(Number(ma[2]), Number(mb[2]));
      const width = Math.max(ma[2]!.length, mb[2]!.length);
      for (let n = lo; n <= hi && out.length < MAX_QUOTE_NOS; n++)
        push(`${ma[1]}${String(n).padStart(width, "0")}`);
      prefix = ma[1]!;
      return true;
    };
    if (range && expand(range[1]!, range[2]!)) continue;
    let q = token;
    if (/^\d+$/.test(q) && prefix) q = `${prefix}${q}`;
    if (isQuoteToken(q)) {
      push(q);
      const m = q.match(/^(.*?)(\d+)$/);
      if (m) prefix = m[1]!;
    }
  }
  return out;
}
