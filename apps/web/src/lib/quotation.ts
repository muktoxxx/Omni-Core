import { api, errorText } from "./api";
import { parseQuoteNos } from "./quoteNos";

export { parseQuoteNos, MAX_QUOTE_NOS } from "./quoteNos";

/** Quotation site integration (v0.9.26): Quote No → open the quote.
 *  The server holds the sign-in (password encrypted, write-only) and
 *  answers POST /quotation/open with the URL to open plus whether it
 *  could sign in first. This module is the client half: format checks
 *  and the tap-to-open flow shared by Work info, the work dashboard
 *  and the Settings test button. */

export const DEFAULT_QUOTATION_URL = "https://dash.ajquote.dpdns.org";

/** One quote number: letters/digits in groups joined by - _ / or .
 *  (e.g. AJ-00000), at most 64 chars, with at least one digit. */
const QUOTE_NO_RE = /^[A-Za-z0-9]+(?:[-_/.][A-Za-z0-9]+)*$/;

export const QUOTE_NO_HINT =
  "A Quote No looks like AJ-00000. Several quotes: list them (AJ-57276, AJ-57277) or give a range (AJ-57117 to AJ-57121) — each one gets its own link.";

/** The first quote number in a stored Quote No field (list/range aware).
 *  Falls back to the cleaned first token so error messages can name it. */
export function normalizeQuoteNo(raw: string | null | undefined): string {
  const all = parseQuoteNos(raw);
  if (all.length) return all[0]!;
  const first = (raw ?? "").split(/[,;\n·]+/)[0] ?? "";
  return first.trim().replace(/^#\s*/, "").replace(/^quotes?\s+/i, "").trim();
}

/** Why this Quote No cannot be opened, or null when it can. */
export function quoteNoError(raw: string | null | undefined): string | null {
  const quoteNo = normalizeQuoteNo(raw);
  if (!quoteNo) return "No Quote No set yet — add one in Project info — work first.";
  if (quoteNo.length > 64 || !QUOTE_NO_RE.test(quoteNo) || !/\d/.test(quoteNo))
    return `“${quoteNo}” doesn't look like a Quote No. ${QUOTE_NO_HINT} Fix it in Project info — work, then tap again.`;
  return null;
}

export const isValidQuoteNo = (raw: string | null | undefined): boolean =>
  quoteNoError(raw) === null;

/** A quotation site address the UI may save/open: http(s) only, no
 *  credentials baked into the URL. A bare host gets https://, an empty
 *  field means the default site. Null when it doesn't parse. */
export function normalizeQuotationUrl(raw: string | null | undefined): string | null {
  const text = (raw ?? "").trim();
  if (!text) return DEFAULT_QUOTATION_URL;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  return url.toString().replace(/\/+$/, "");
}

interface ToastLike {
  show: (t: { text: string }) => void;
}

/** Tap a Quote No: validate, ask the server for the (signed-in when
 *  possible) quote URL, then open it in the browser / in-app browser.
 *  Returns true only when a window actually opened. */
export async function openQuote(
  rawQuoteNo: string | null | undefined,
  toast: ToastLike,
): Promise<boolean> {
  const invalid = quoteNoError(rawQuoteNo);
  if (invalid) {
    toast.show({ text: invalid });
    return false;
  }
  const quoteNo = normalizeQuoteNo(rawQuoteNo);
  try {
    const r = await api.openQuotation(quoteNo);
    const url = r?.url?.trim() ? normalizeQuotationUrl(r.url) : null;
    if (!url) {
      toast.show({ text: `Couldn't open quote ${quoteNo} — the server didn't send back a usable link. Check Settings → Quotation, then try again.` });
      return false;
    }
    const opened = window.open(url, "_blank", "noopener");
    if (!opened) {
      toast.show({
        text: `Your browser blocked opening quote ${quoteNo}. Allow pop-ups for OmniCore, then tap the Quote No again.`,
      });
      return false;
    }
    if (!r.authenticated) {
      const detail = typeof r.detail === "string" ? r.detail.trim().slice(0, 200) : "";
      toast.show({
        text: `Opened quote ${quoteNo} — login may be needed${detail ? `: ${detail}` : "."}`,
      });
    }
    return true;
  } catch (e) {
    toast.show({
      text: errorText(e, `Couldn't open quote ${quoteNo}. Check Settings → Quotation, then try again.`),
    });
    return false;
  }
}
