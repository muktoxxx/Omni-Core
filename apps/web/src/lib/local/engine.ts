/**
 * Standalone (local-first) engine: the whole OmniCore API surface answered
 * on-device from a local vault + state store, no server required.
 *
 * Storage: one JSON document in localStorage (`oc-local-v1`) holding tasks,
 * notes (Markdown), projects, habits, plans, health, settings and sync
 * metadata. Notes/projects also render to Obsidian-compatible Markdown files
 * (see vaultFiles()) which is what server/Drive sync exchanges, so the vault
 * stays portable. A native SQLite/filesystem store can replace the
 * localStorage backing later without changing this API.
 */
import { ApiError } from "../errors";
import type { CaptureAction, Habit, HabitConfig, HabitTemplate, MiniTask, Parsed, Prefs, PrayerKey, Project, ProjectArea, ProjectIdea, ProjectLocation, ProjectUpdate, ProjectPerson, ProjectVisit, ProjectWorkInfo, SettingsPage, TaskCard, TaskDetail, TaskStatus, TopicLabel, TopicMeta } from "../types";
import { normQuote, projectMatches, sortProjectMatches } from "../projectSearch";
import { parseQuoteNos } from "../quoteNos";
import { PRAYER_KEYS, PRAYER_LABELS, PRESET_CITIES, prayerTimes, tzOffsetHours } from "./prayer";

export const MODE_KEY = "oc-mode";
export const standaloneMode = () => { try { return localStorage.getItem(MODE_KEY) === "standalone"; } catch { return false; } };
export const setStandaloneMode = (on: boolean) => { try { on ? localStorage.setItem(MODE_KEY, "standalone") : localStorage.removeItem(MODE_KEY); } catch { /* no storage */ } };

const KEY = "oc-local-v1";
const uid = (p = "") => p + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

/* ---------------- quotation (AJ Quote) — device-only credentials ----------------
 * Parity endpoints: GET/PUT/DELETE /quotation/settings and
 * POST /quotation/open {quoteNo} -> {url, authenticated:false, detail}.
 *
 * The login (site URL + username + password) lives OUTSIDE LocalState, in
 * its own localStorage key, AES-GCM-encrypted (WebCrypto) under a random
 * device key kept in a second, separate localStorage key. It therefore
 * never rides a snapshot, vault file, export, Drive/server sync, or a
 * migration merge; stripQuotationSecrets() also removes it if a foreign
 * snapshot/state somehow carries it.
 * Honest limit: the device key sits next to the ciphertext, so this
 * protects the password from plaintext at rest and from ever syncing —
 * it does NOT protect against compromise of the unlocked device/browser
 * profile, where both keys are readable. */
export const QUOTATION_DEFAULT_URL = "https://dash.ajquote.dpdns.org";
export const QUOTATION_KEY = "oc-quotation-v1";
export const QUOTATION_DEVICE_KEY = "oc-quotation-device-key-v1";
export interface QuotationSettings { url: string; baseUrl: string; username: string;
  hasPassword: boolean; configured: boolean; hasCredentials: boolean }
interface QuotationRecord { url: string; username: string; password: string }
const QUOTATION_SECRET_KEY = /quotation|ajquote/i;
/** Remove any quotation login a foreign snapshot/state/migration carries:
 *  top-level record, settings/prefs keys, merge anchors, and vault
 *  frontmatter lines. Mutates and returns the value; note/task text that
 *  merely mentions quotations is untouched. */
export function stripQuotationSecrets<T>(v: T): T {
  if (!v || typeof v !== "object") return v;
  const rec = v as Record<string, unknown>;
  for (const k of Object.keys(rec))
    if (/^(quotation|quotationSettings|quotationCredentials|ajquote)$/i.test(k)) delete rec[k];
  for (const bag of ["settings", "prefs", "mergeAnchors", "mergeAnchorAt",
      "settingsFieldUpdatedAt", "prefsFieldUpdatedAt"] as const) {
    const o = rec[bag];
    if (o && typeof o === "object" && !Array.isArray(o))
      for (const k of Object.keys(o as Record<string, unknown>))
        if (QUOTATION_SECRET_KEY.test(k)) delete (o as Record<string, unknown>)[k];
  }
  const projects = rec.projects;
  if (Array.isArray(projects)) for (const p of projects as Record<string, unknown>[]) {
    if (p && typeof p === "object") {
      for (const k of Object.keys(p))
        if (/^(quotation|quotationSettings|quotationCredentials|ajquote)$/i.test(k)) delete p[k];
      if (Array.isArray(p.noteFrontmatterExtra))
        p.noteFrontmatterExtra = (p.noteFrontmatterExtra as unknown[]).filter((line) =>
          typeof line !== "string" || !/^\s*[A-Za-z0-9_-]*(quotation|ajquote)[A-Za-z0-9_-]*\s*:/i.test(line));
    }
  }
  return v;
}
/** Normalize a quotation site address: blank -> the default dashboard,
 *  bare host -> https://, http/https only, no embedded credentials,
 *  query/fragment dropped, no trailing slash. */
export function normalizeQuotationUrl(raw: unknown): string {
  if (raw === null || raw === undefined || (typeof raw === "string" && !raw.trim()))
    return QUOTATION_DEFAULT_URL;
  if (typeof raw !== "string") throw new ApiError(400, { message: "The quotation site address must be text, like https://dash.ajquote.dpdns.org." });
  let s = raw.trim();
  if (s.length > 500) throw new ApiError(400, { message: "That quotation site address is too long." });
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try { u = new URL(s); } catch { throw new ApiError(400, { message: `“${raw.trim()}” isn't a valid quotation site address. Use something like ${QUOTATION_DEFAULT_URL}.` }); }
  if (u.protocol !== "http:" && u.protocol !== "https:")
    throw new ApiError(400, { message: "The quotation site address must start with http:// or https://." });
  if (u.username || u.password)
    throw new ApiError(400, { message: "Keep the username and password out of the site address — save them in the quotation login fields instead." });
  u.search = ""; u.hash = "";
  u.pathname = u.pathname.replace(/\/+$/, "");
  return u.toString().replace(/\/+$/, "");
}
const QUOTE_NO_RE = /^[A-Za-z0-9][A-Za-z0-9._\-/]{0,63}$/;
export function validateQuoteNo(raw: unknown): string {
  const quoteNo = typeof raw === "string" ? raw.trim() : "";
  if (!QUOTE_NO_RE.test(quoteNo) || quoteNo.includes(".."))
    throw new ApiError(400, { message: "Add a valid Quote No first (letters, numbers, - _ . / — up to 64 characters)." });
  return quoteNo;
}
/** Deep link for a quote. The dashboard's own route is not known to the
 *  standalone engine, so the quote rides as a query the site/search can
 *  pick up; encodeURIComponent keeps a "/" in the number from splitting
 *  the path. Align this one helper if the server contract names a path. */
export const quotationOpenUrl = (baseUrl: string, quoteNo: string): string =>
  `${normalizeQuotationUrl(baseUrl)}/quote?recall=${encodeURIComponent(validateQuoteNo(quoteNo))}`;
const b64 = (bytes: Uint8Array): string => {
  let s = ""; for (const byte of bytes) s += String.fromCharCode(byte);
  return btoa(s);
};
const unb64 = (s: string): Uint8Array => {
  const bin = atob(s); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const quotationCrypto = (): SubtleCrypto => {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new ApiError(503, { message: "This browser can't encrypt the quotation login here (WebCrypto needs a secure context). Open OmniCore over https or on the device app, then save it again." });
  return subtle;
};
async function quotationDeviceKey(create: boolean): Promise<CryptoKey | null> {
  let raw: string | null = null;
  try { raw = localStorage.getItem(QUOTATION_DEVICE_KEY); } catch { /* no storage */ }
  if (!raw) {
    if (!create) return null;
    const bytes = new Uint8Array(32);
    globalThis.crypto.getRandomValues(bytes);
    raw = b64(bytes);
    try { localStorage.setItem(QUOTATION_DEVICE_KEY, raw); }
    catch { throw new ApiError(507, { message: "This device's local storage is full, so the quotation login couldn't be saved." }); }
  }
  return quotationCrypto().importKey("raw", unb64(raw) as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function readQuotationRecord(): Promise<QuotationRecord | null> {
  let raw: string | null = null;
  try { raw = localStorage.getItem(QUOTATION_KEY); } catch { /* no storage */ }
  if (!raw) return null;
  try {
    const env = JSON.parse(raw) as { v?: unknown; iv?: unknown; data?: unknown };
    if (env.v !== 1 || typeof env.iv !== "string" || typeof env.data !== "string") return null;
    const key = await quotationDeviceKey(false);
    if (!key) return null;
    const plain = await quotationCrypto().decrypt(
      { name: "AES-GCM", iv: unb64(env.iv) as BufferSource }, key, unb64(env.data) as BufferSource);
    const rec = JSON.parse(new TextDecoder().decode(plain)) as Partial<QuotationRecord>;
    return { url: normalizeQuotationUrl(rec.url), username: typeof rec.username === "string" ? rec.username : "",
      password: typeof rec.password === "string" ? rec.password : "" };
  } catch { return null; } // corrupt/foreign ciphertext: treated as not configured, never echoed
}
async function writeQuotationRecord(rec: QuotationRecord): Promise<void> {
  const key = await quotationDeviceKey(true);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const cipher = await quotationCrypto().encrypt({ name: "AES-GCM", iv: iv as BufferSource }, key!,
    new TextEncoder().encode(JSON.stringify(rec)) as BufferSource);
  try { localStorage.setItem(QUOTATION_KEY, JSON.stringify({ v: 1, iv: b64(iv), data: b64(new Uint8Array(cipher)) })); }
  catch { throw new ApiError(507, { message: "This device's local storage is full, so the quotation login couldn't be saved." }); }
}
const quotationView = (rec: QuotationRecord | null): QuotationSettings => {
  const url = rec?.url ?? QUOTATION_DEFAULT_URL;
  const username = rec?.username ?? "";
  const hasPassword = !!rec?.password;
  const configured = !!username && hasPassword;
  return { url, baseUrl: url, username, hasPassword, configured, hasCredentials: configured };
};
export const getQuotationSettings = async (): Promise<QuotationSettings> =>
  quotationView(await readQuotationRecord());
export async function putQuotationSettings(body: unknown): Promise<QuotationSettings & { ok: true }> {
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new ApiError(400, { message: "Send the quotation site address, username and password to save the login on this device." });
  const b = body as Record<string, unknown>;
  const allowed = ["url", "baseUrl", "siteUrl", "username", "user", "email", "password"];
  const unknown = Object.keys(b).filter((k) => !allowed.includes(k));
  if (unknown.length) throw new ApiError(400, { message: `Can't save ${unknown.join(", ")} in the quotation login. Allowed: url, username, password.` });
  const cur = await readQuotationRecord();
  const urlRaw = "url" in b ? b.url : "baseUrl" in b ? b.baseUrl : "siteUrl" in b ? b.siteUrl : cur?.url;
  const userRaw = "username" in b ? b.username : "user" in b ? b.user : "email" in b ? b.email : cur?.username;
  if (userRaw !== null && userRaw !== undefined && typeof userRaw !== "string")
    throw new ApiError(400, { message: "The quotation username must be text." });
  const username = typeof userRaw === "string" ? userRaw.trim() : "";
  if (username.length > 200) throw new ApiError(400, { message: "That quotation username is too long." });
  let password = cur?.password ?? "";
  if ("password" in b) {
    if (b.password !== null && typeof b.password !== "string")
      throw new ApiError(400, { message: "The quotation password must be text." });
    password = typeof b.password === "string" ? b.password : ""; // ""/null clears; omitted keeps
    if (password.length > 500) throw new ApiError(400, { message: "That quotation password is too long." });
  }
  const rec: QuotationRecord = { url: normalizeQuotationUrl(urlRaw), username, password };
  await writeQuotationRecord(rec);
  return { ok: true, ...quotationView(rec) };
}
export function deleteQuotationSettings(): QuotationSettings & { ok: true } {
  try { localStorage.removeItem(QUOTATION_KEY); localStorage.removeItem(QUOTATION_DEVICE_KEY); }
  catch { /* no storage: nothing saved here anyway */ }
  return { ok: true, ...quotationView(null) };
}
/** POST /quotation/open. Standalone cannot auto-authenticate cross-origin:
 *  there is no known login endpoint to post the password to (and guessing
 *  one would spray the credential), and a credentialed fetch to the quote
 *  page is CORS-blocked/opaque from this origin, so its result can never
 *  prove a session. We still attempt that fetch when a login is saved (a
 *  browser session may already exist), then honestly report
 *  authenticated:false and let the browser do the login. */
export async function openQuotation(body: unknown): Promise<{ url: string; authenticated: false; detail: string }> {
  const b = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  const quoteNo = validateQuoteNo(b.quoteNo ?? b.quote_no ?? b.quote);
  const rec = await readQuotationRecord();
  const url = quotationOpenUrl(rec?.url ?? QUOTATION_DEFAULT_URL, quoteNo);
  if (!rec?.username || !rec.password)
    return { url, authenticated: false,
      detail: "No quotation login is saved on this device. Open the link and log in in the browser." };
  try {
    await fetch(url, { method: "GET", credentials: "include", mode: "cors",
      signal: typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? AbortSignal.timeout(4000) : undefined });
  } catch { /* CORS/offline: expected standalone; the browser login below is the path */ }
  return { url, authenticated: false,
    detail: "Standalone can't sign you in to the quotation site automatically (cross-origin login is blocked). Open the link and log in in the browser — it may already be signed in there." };
}
export const slugify = (s: string) => s.toLowerCase().trim().replace(/[^a-z0-9؀-ۿ]+/g, "-").replace(/^-+|-+$/g, "") || "project";
/* Project area (Personal/Work) — parity with packages/core tasks/area.ts.
   Frontmatter `area:` in the project note is the truth on vault sync;
   snapshot merge lets the newer areaUpdatedAt win (sync.ts). */
export const parseProjectArea = (v: unknown): ProjectArea | null =>
  typeof v === "string" && (v.trim().toLowerCase() === "personal" || v.trim().toLowerCase() === "work")
    ? (v.trim().toLowerCase() as ProjectArea) : null;
export function inferProjectArea(title: string, slug = ""): ProjectArea {
  const hay = ` ${`${title} ${slug}`.toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ")} `;
  return / ccna | cyber| personal | omni | omnicore | open quran | openquran /.test(hay) ? "personal" : "work";
}
const todayStr = (tz?: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz || undefined, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const addDays = (d: string, n: number) => { const x = new Date(d + "T12:00:00"); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
/* Work window + follow-ups (v0.9.26 parity). Prefs.workWindow is canonical;
   the flat settings keys workWindowEnabled/workStart/workEnd/workDays/
   workTodayOff mirror it both ways in standalone settings handling.
   Settings contract (server parity): workWindowEnabled is "on"/"off" and
   workTodayOff is a YYYY-MM-DD day-off date or "" — never a boolean string.
   Prefs expose the derived `todayOff` boolean (date === today); the date
   itself rides as `todayOffDate` so it clears itself after that day. */
export interface WorkWindow { enabled: boolean; start: string; end: string; days: string[]; todayOff: boolean;
  /** YYYY-MM-DD the day off applies to; null = no day off set. */
  todayOffDate?: string | null }
export const WORK_DAYS = ["sat", "sun", "mon", "tue", "wed", "thu", "fri"] as const;
export const DEFAULT_WORK_WINDOW: WorkWindow = { enabled: true, start: "08:00", end: "17:00", days: ["sat", "sun", "mon", "tue", "wed", "thu"], todayOff: false, todayOffDate: null };
const isObjEarly = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const validTime = (v: unknown): v is string => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const validDateEarly = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  !Number.isNaN(Date.parse(v + "T12:00:00Z")) && new Date(v + "T12:00:00Z").toISOString().slice(0, 10) === v;
export { todayStr };
export function parseWorkDays(v: unknown): string[] | null {
  const raw = Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.replace(/[\[\]"]/g, " ").split(/[\s,;]+/) : null;
  if (!raw) return null;
  const days = WORK_DAYS.filter((d) => raw.some((x) => x.trim().toLowerCase().slice(0, 3) === d));
  return days.length ? [...days] : null;
}
export function normalizeWorkWindow(v: unknown, todayDate: string = todayStr()): WorkWindow {
  const o = isObjEarly(v) ? v : {};
  // A legacy bare todayOff:true (pre-date contract) pins to today: the
  // day it was meant for is unknowable, and it must not stick forever.
  const todayOffDate = validDateEarly(o.todayOffDate) ? o.todayOffDate
    : o.todayOff === true ? todayDate : null;
  return { enabled: typeof o.enabled === "boolean" ? o.enabled : DEFAULT_WORK_WINDOW.enabled,
    start: validTime(o.start) ? o.start : DEFAULT_WORK_WINDOW.start,
    end: validTime(o.end) ? o.end : DEFAULT_WORK_WINDOW.end,
    days: parseWorkDays(o.days) ?? [...DEFAULT_WORK_WINDOW.days],
    todayOff: todayOffDate !== null && todayOffDate === todayDate,
    todayOffDate };
}
export const workWindowToSettings = (w: WorkWindow, todayDate: string = todayStr()): Record<string, string> => ({
  workWindowEnabled: w.enabled ? "on" : "off", workStart: w.start, workEnd: w.end,
  workDays: w.days.join(","),
  workTodayOff: validDateEarly(w.todayOffDate) ? w.todayOffDate : w.todayOff ? todayDate : "" });
const parseBoolSetting = (v: unknown): boolean | null =>
  typeof v === "boolean" ? v : typeof v === "string" && /^(true|1|yes|on)$/i.test(v.trim()) ? true
  : typeof v === "string" && /^(false|0|no|off)$/i.test(v.trim()) ? false : null;
/** Overlay flat work* settings keys onto a work window (partial keys OK).
 *  workTodayOff: "" clears, YYYY-MM-DD sets that date; a legacy boolean
 *  string from an old snapshot still reads (true = off today). */
export function workWindowFromSettings(settings: Record<string, string>, base: WorkWindow = DEFAULT_WORK_WINDOW,
    todayDate: string = todayStr()): WorkWindow {
  const w = normalizeWorkWindow(base, todayDate);
  const en = parseBoolSetting(settings.workWindowEnabled); if (en !== null) w.enabled = en;
  if (validTime(settings.workStart)) w.start = settings.workStart;
  if (validTime(settings.workEnd)) w.end = settings.workEnd;
  const days = parseWorkDays(settings.workDays); if (days) w.days = days;
  if ("workTodayOff" in settings) {
    const raw = settings.workTodayOff;
    if (validDateEarly(raw)) w.todayOffDate = raw;
    else if (raw === "" || parseBoolSetting(raw) === false) w.todayOffDate = null;
    else if (parseBoolSetting(raw) === true) w.todayOffDate = todayDate;
    // anything else is junk: keep the existing date rather than guessing
    w.todayOff = w.todayOffDate !== null && w.todayOffDate === todayDate;
  }
  return w;
}
export interface FollowUp { intervalDays: number | null; date: string | null; nextAt: string | null;
  lastUpdateAt: string | null; snoozedUntil: string | null; updatedAt: string }
const validDateStr = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  !Number.isNaN(Date.parse(v + "T12:00:00Z")) && new Date(v + "T12:00:00Z").toISOString().slice(0, 10) === v;
const atStr = (v: unknown): string | null => validDateStr(v) ? `${v}T00:00:00.000Z`
  : typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null;
export function normalizeFollowUp(v: unknown): FollowUp | null {
  if (!isObjEarly(v)) return null;
  const intervalDays = Number.isInteger(v.intervalDays) && (v.intervalDays as number) > 0 ? v.intervalDays as number : null;
  const date = validDateStr(v.date) ? v.date : null;
  if (!intervalDays && !date) return null;
  const lastUpdateAt = atStr(v.lastUpdateAt);
  return { intervalDays, date, nextAt: atStr(v.nextAt) ?? (date ? `${date}T00:00:00.000Z` : null),
    lastUpdateAt, snoozedUntil: atStr(v.snoozedUntil),
    updatedAt: atStr(v.updatedAt) ?? lastUpdateAt ?? "" };
}
export const followUpStamp = (h: { followUp?: FollowUp | null; followUpUpdatedAt?: string | null }): string =>
  h.followUpUpdatedAt ?? h.followUp?.updatedAt ?? "";
export function followUpDue(f: FollowUp | null | undefined, todayDate: string): boolean {
  if (!f) return false;
  if (f.snoozedUntil && f.snoozedUntil.slice(0, 10) > todayDate) return false;
  const eff = (f.nextAt ?? f.date)?.slice(0, 10);
  return !!eff && eff <= todayDate;
}
/* Work topics (v0.9.26 parity): a project task may carry topic metadata —
   a workflow label kept in sync with the task status, cost/material/
   supplier, and a dependency on another topic in the same project.
   `topicUpdatedAt` on the task is the set/clear tombstone stamp, so a
   clear propagates through snapshot/vault merge like followUp's. */
export type { TopicLabel, TopicMeta };
export const TOPIC_LABELS: TopicLabel[] = ["not_started", "in_progress", "waiting_client", "waiting_material", "blocked", "done"];
export const isTopicLabel = (v: unknown): v is TopicLabel =>
  typeof v === "string" && (TOPIC_LABELS as string[]).includes(v);
const topicText = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim().replace(/\s+/g, " ").slice(0, 500) : null;
/** Defensive parse of a stored/sidecar/snapshot topic; junk/all-empty → null. */
export function normalizeTopic(v: unknown): TopicMeta | null {
  if (!isObjEarly(v)) return null;
  const label = isTopicLabel(v.label) ? v.label : v.label === "todo" ? "not_started" as const : null;
  if (!label) return null; // server parseTopicMeta: no valid label, no meta
  const cost = typeof v.cost === "number" && Number.isFinite(v.cost) && v.cost >= 0
    ? Math.round(v.cost * 100) / 100 : null;
  const material = topicText(v.material);
  const supplier = topicText(v.supplier);
  const dependsOnId = typeof v.dependsOnId === "string" && v.dependsOnId ? v.dependsOnId : null;
  return { label, cost, material, supplier, dependsOnId,
    updatedAt: atStr(v.updatedAt) ?? "" };
}
export const topicStamp = (h: { topic?: TopicMeta | null; topicUpdatedAt?: string | null }): string =>
  h.topicUpdatedAt ?? h.topic?.updatedAt ?? "";
/** Label a status implies when the topic has no more specific label. */
export const topicLabelForStatus = (status: TaskStatus): TopicLabel | null =>
  status === "done" ? "done" : status === "cancelled" ? null
  : status === "blocked" ? "blocked" : status === "in_progress" ? "in_progress"
  : "not_started";
/** Status a label implies, or null for labels with no status meaning. */
export function statusForTopicLabel(label: TopicLabel, current: TaskStatus): TaskStatus {
  switch (label) {
    case "done": return "done";
    case "blocked": case "waiting_client": case "waiting_material": return "blocked";
    case "in_progress": return "in_progress";
    case "not_started": return current === "backlog" ? "backlog" : "ready";
  }
}
/* SHA-256 (sync, dependency-free): sync base hashes must be byte-identical to
 * the server vault-sync hashes (node:crypto sha256 hex of the UTF-8 bytes),
 * and crypto.subtle is async-only, so a small pure implementation it is. */
const SHA256_K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
export function sha256Hex(s: string): string {
  const bytes = new TextEncoder().encode(s);
  const bitLen = bytes.length * 8;
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  padded.set(bytes); padded[bytes.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 4, bitLen >>> 0); dv.setUint32(padded.length - 8, Math.floor(bitLen / 4294967296));
  const h = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const w = new Uint32Array(64); const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) { const a = w[i - 15]!, b = w[i - 2]!;
      w[i] = (w[i - 16]! + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) + w[i - 7]! + (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10))) >>> 0; }
    let [a, b, c, d, e, f, g, hh] = h as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + SHA256_K[i]! + w[i]!) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0; h[1] = (h[1]! + b) >>> 0; h[2] = (h[2]! + c) >>> 0; h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0; h[5] = (h[5]! + f) >>> 0; h[6] = (h[6]! + g) >>> 0; h[7] = (h[7]! + hh) >>> 0;
  }
  return h.map((x) => x.toString(16).padStart(8, "0")).join("");
}
export const isSha256 = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
export const checksum = sha256Hex;

export interface LocalTask extends Omit<TaskCard, "remarks" | "lastRemark" | "nag" | "sub" | "followUp"> {
  remarks: { at: string; text: string; source: string }[];
  followUp?: FollowUp | null;
  /** Stamp of the last followUp set/clear, so a clear propagates in merge. */
  followUpUpdatedAt?: string | null;
  topic?: TopicMeta | null;
  /** Stamp of the last topic set/clear, so a clear propagates in merge. */
  topicUpdatedAt?: string | null;
  createdAt: string; updatedAt: string;
}
export interface LocalNote { id: string; title: string; path: string; content: string; updatedAt: string }
export interface LocalProject { id: string; title: string; slug: string; area: ProjectArea; areaUpdatedAt?: string | null; workType?: string | null; quoteNo?: string | null; workInfoUpdatedAt?: string | null; titleUpdatedAt?: string | null; locationUpdatedAt?: string | null; followUp?: FollowUp | null; followUpUpdatedAt?: string | null; location?: ProjectLocation; people: ProjectPerson[]; ideas: ProjectIdea[]; visits: ProjectVisit[]; updates: ProjectUpdate[]; createdAt: string;
  /** Unknown/freeform project-note Markdown (preamble, unknown sections,
   * stray lines in managed sections) preserved verbatim and re-emitted by
   * vaultFiles() so a standalone export never silently drops note text. */
  noteExtra?: string | null;
  /** Unknown frontmatter entries (verbatim lines) preserved the same way. */
  noteFrontmatterExtra?: string[] }
export interface LocalHabit { id: string; name: string; template: HabitTemplate | null; config: HabitConfig; days: Record<string, number>; prayers: Record<string, Partial<Record<PrayerKey, boolean>>>; qadaCleared: Partial<Record<PrayerKey, number>>; createdAt: string; updatedAt?: string | null; qadaUpdatedAt?: string | null }
export interface LocalState {
  version: 1; deviceId: string; updatedAt: string;
  tasks: LocalTask[]; notes: LocalNote[]; projects: LocalProject[]; habits: LocalHabit[];
  prefs: Prefs & { workWindow: WorkWindow }; settings: Record<string, string>;
  plans: Record<string, { startAt: string | null; sessionMinutes: number; triggerText: string | null; firstStep: string | null; stopNote: string | null; snoozeCount: number; parkedUntil: string | null; parkReason: string | null; updatedAt: string }>;
  snoozeHistory: { taskId: string; reason: string; choice: string; newStartAt: string | null; createdAt: string }[];
  focus: { day: string; minutes: number; sessions: { id: string; title: string; minutes: number; endsAt: string; taskId?: string }[] };
  health: { day: string; source: string; updatedAt: string; [k: string]: unknown }[];
  shield: { scrollBalance: number; attempts: { packageName: string; label: string | null; action: string; taskTitle: string | null; earnedSpent: number; attemptedAt: string }[] };
  trash: { kind: string; path: string; payload: unknown; at: string }[];
  captures: Record<string, CaptureAction[]>;
  sync: { drive: { lastSyncAt: string | null; lastError: string | null; fileId: string | null; remoteUpdatedAt: string | null };
          server: { lastSyncAt: string | null; lastError: string | null; hashes: Record<string, string>; importedSettings?: Record<string, string> } };
  ai: { baseUrl: string; model: string; apiKey: string };
  /** Ink drawings persisted with the state (doc + rendered PNG), keyed by inkId. */
  ink: Record<string, { doc: unknown; pngBase64: string | null; noteId: string | null; updatedAt: string }>;
  /** Visit attachments persisted with the state, keyed by `${visitId}/${filename}`. */
  attachments: Record<string, { filename: string; contentBase64: string; visitId: string; projectSlug: string; updatedAt: string }>;
  /** Deletion tombstones so sync/snapshot merges don't resurrect deleted records. */
  tombstones: Tombstone[];
  /** Manual list order per scope (board/today/upcoming/agenda/focus/inbox). */
  orders?: Record<string, string[]>;
  /** Preserved freeform Markdown for managed vault files with no project
   * record to hold it (currently inbox.md), re-emitted by vaultFiles(). */
  vaultExtra?: Record<string, string>;
  /** Snapshot-merge anchors/stamps (sync.ts): last-merged value per field
   * plus per-key prefs/settings edit stamps, so a stale snapshot can
   * never revert a local edit and an explicit clear can travel. */
  mergeAnchors?: Record<string, unknown>;
  mergeAnchorAt?: Record<string, string>;
  prefsFieldUpdatedAt?: Record<string, string>;
  settingsFieldUpdatedAt?: Record<string, string>;
}
export interface Tombstone { kind: "task" | "note" | "project" | "habit" | "idea" | "visit" | "person" | "health" | "update"; id: string; anchor?: string; path?: string; slug?: string; deletedAt: string }

const TEMPLATE_DEFAULTS: Record<HabitTemplate, { name: string; config: HabitConfig }> = {
  prayer: { name: "Prayer", config: { unit: "prayers", dailyTarget: 5, method: "umm-al-qura", asrSchool: "shafii", adhanTone: true } },
  reading: { name: "Reading", config: { unit: "pages", dailyTarget: 10 } },
  exercise: { name: "Exercise", config: { unit: "minutes", dailyTarget: 30, exerciseType: "Workout" } },
  language: { name: "Language", config: { unit: "minutes", dailyTarget: 15 } },
  quran: { name: "Quran", config: { unit: "pages", dailyTarget: 2, quranUnit: "pages" } },
  water: { name: "Water", config: { unit: "glasses", dailyTarget: 8 } },
  sleep: { name: "Sleep", config: { unit: "hours", dailyTarget: 8, bedtime: "23:00" } },
  coding: { name: "Coding / study", config: { unit: "minutes", dailyTarget: 60 } },
};
export const HABIT_TEMPLATES = Object.keys(TEMPLATE_DEFAULTS) as HabitTemplate[];

function fresh(): LocalState {
  return {
    version: 1, deviceId: uid("dev-"), updatedAt: new Date().toISOString(),
    tasks: [], notes: [], projects: [], habits: [],
    prefs: { name: "", theme: "auto", accent: "blue", startScreen: "today", weekStart: "sun", timeFormat: "24h", pausedUntil: null, workWindow: normalizeWorkWindow(null) },
    settings: { TIMEZONE: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Riyadh", QUIET_HOURS: "23:00-07:00", ...workWindowToSettings(DEFAULT_WORK_WINDOW) },
    plans: {}, snoozeHistory: [], focus: { day: todayStr(), minutes: 0, sessions: [] },
    health: [], shield: { scrollBalance: 0, attempts: [] }, trash: [], captures: {},
    sync: { drive: { lastSyncAt: null, lastError: null, fileId: null, remoteUpdatedAt: null }, server: { lastSyncAt: null, lastError: null, hashes: {} } },
    ai: { baseUrl: "", model: "", apiKey: "" },
    ink: {}, attachments: {}, tombstones: [],
    mergeAnchors: {}, mergeAnchorAt: {}, prefsFieldUpdatedAt: {}, settingsFieldUpdatedAt: {},
  };
}
/** Where a corrupt state document is quarantined (raw, latest only) instead of silently dropped. */
export const CORRUPT_KEY = `${KEY}.corrupt`;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** Fill defaults for missing/older fields; returns null when the shape is unusable. */
function normalizeState(raw: unknown): LocalState | null {
  if (!isObj(raw)) return null;
  stripQuotationSecrets(raw); // device-only login never enters LocalState
  for (const k of ["tasks", "notes", "projects", "habits", "health", "trash", "snoozeHistory", "tombstones"] as const)
    if (raw[k] !== undefined && !Array.isArray(raw[k])) return null;
  for (const k of ["prefs", "settings", "plans", "captures", "focus", "shield", "sync", "ai", "ink", "attachments"] as const)
    if (raw[k] !== undefined && !isObj(raw[k])) return null;
  const f = fresh(); const s = { ...f, ...(raw as Partial<LocalState>) } as LocalState;
  s.prefs = { ...f.prefs, ...(isObj(raw.prefs) ? raw.prefs : {}) } as LocalState["prefs"];
  s.settings = { ...f.settings, ...(isObj(raw.settings) ? raw.settings as Record<string, string> : {}) };
  // Old state: no prefs.workWindow -> derive from any flat work* settings
  // keys; prefs is canonical after that and settings mirror it.
  const tzToday = todayStr(typeof s.settings.TIMEZONE === "string" && s.settings.TIMEZONE ? s.settings.TIMEZONE : undefined);
  s.prefs.workWindow = isObj(raw.prefs) && isObj((raw.prefs as Record<string, unknown>).workWindow)
    ? normalizeWorkWindow((raw.prefs as Record<string, unknown>).workWindow, tzToday)
    : workWindowFromSettings(s.settings, DEFAULT_WORK_WINDOW, tzToday);
  // A day-off date in the flat settings (newer contract) wins over a
  // prefs window that never recorded one; then settings re-mirror prefs.
  if (!s.prefs.workWindow.todayOffDate && validDateEarly(s.settings.workTodayOff))
    s.prefs.workWindow = workWindowFromSettings({ workTodayOff: s.settings.workTodayOff }, s.prefs.workWindow, tzToday);
  Object.assign(s.settings, workWindowToSettings(s.prefs.workWindow, tzToday));
  s.focus = { ...f.focus, ...(isObj(raw.focus) ? raw.focus : {}) } as LocalState["focus"];
  if (!Array.isArray(s.focus.sessions)) s.focus.sessions = [];
  s.shield = { ...f.shield, ...(isObj(raw.shield) ? raw.shield : {}) } as LocalState["shield"];
  if (!Array.isArray(s.shield.attempts)) s.shield.attempts = [];
  const sync = isObj(raw.sync) ? raw.sync : {};
  s.sync = { drive: { ...f.sync.drive, ...(isObj(sync.drive) ? sync.drive : {}) },
             server: { ...f.sync.server, ...(isObj(sync.server) ? sync.server : {}) } } as LocalState["sync"];
  if (!isObj(s.sync.server.hashes)) s.sync.server.hashes = {};
  s.ai = { ...f.ai, ...(isObj(raw.ai) ? raw.ai : {}) } as LocalState["ai"];
  for (const k of ["tasks", "notes", "projects", "habits", "health", "trash", "snoozeHistory", "tombstones"] as const)
    if (!Array.isArray(s[k])) (s as unknown as Record<string, unknown>)[k] = [];
  for (const k of ["plans", "captures", "ink", "attachments"] as const)
    if (!isObj(s[k])) (s as unknown as Record<string, unknown>)[k] = {};
  // Merge anchors/stamps survive a reload/restore; junk shapes reset to
  // empty rather than poisoning the next snapshot merge.
  if (!isObj(s.mergeAnchors)) s.mergeAnchors = {};
  for (const k of ["mergeAnchorAt", "prefsFieldUpdatedAt", "settingsFieldUpdatedAt"] as const) {
    if (!isObj(s[k])) s[k] = {};
    for (const [key, v] of Object.entries(s[k]!)) if (typeof v !== "string" || !v) delete s[k]![key];
  }
  if (!isObj(s.vaultExtra)) s.vaultExtra = {};
  for (const [k, v] of Object.entries(s.vaultExtra)) if (typeof v !== "string" || !v.trim()) delete s.vaultExtra[k];
  for (const proj of s.projects) {
    // Pre-0.9.21 state has no area: auto-sort once by name. A stored valid
    // area (including Work for a CCNA project the user moved) is kept.
    if (!parseProjectArea(proj.area)) proj.area = inferProjectArea(proj.title ?? "", proj.slug ?? "");
    if (typeof proj.areaUpdatedAt !== "string") proj.areaUpdatedAt = null;
    if (typeof proj.workType !== "string") proj.workType = null;
    if (typeof proj.quoteNo !== "string") proj.quoteNo = null;
    if (typeof proj.workInfoUpdatedAt !== "string") proj.workInfoUpdatedAt = null;
    if (typeof proj.titleUpdatedAt !== "string") proj.titleUpdatedAt = null;
    if (typeof proj.locationUpdatedAt !== "string") proj.locationUpdatedAt = null;
    proj.followUp = normalizeFollowUp(proj.followUp);
    if (typeof proj.followUpUpdatedAt !== "string" || !proj.followUpUpdatedAt)
      proj.followUpUpdatedAt = proj.followUp?.updatedAt || null;
    if (!Array.isArray(proj.people)) proj.people = []; if (!Array.isArray(proj.ideas)) proj.ideas = []; if (!Array.isArray(proj.visits)) proj.visits = []; if (!Array.isArray(proj.updates)) proj.updates = [];
    if (typeof proj.noteExtra !== "string" || !proj.noteExtra.trim()) proj.noteExtra = null;
    if (!Array.isArray(proj.noteFrontmatterExtra)) proj.noteFrontmatterExtra = [];
    proj.noteFrontmatterExtra = proj.noteFrontmatterExtra.filter((x) => typeof x === "string" && x.trim());
    if (!proj.location || typeof proj.location !== "object") proj.location = { label: null, url: null };
    // Location belongs to the project: move legacy person locations there, strip from people.
    for (const person of proj.people as (ProjectPerson & { location?: string | null })[]) {
      if (person.location) absorbLocation(proj, [person.location]);
      delete person.location;
      if (typeof person.updatedAt !== "string") person.updatedAt = null;
    }
    absorbLocation(proj, []); // promote a bare URL merged into the label, so cards show Open in Maps
  }
  for (const task of s.tasks) {
    task.followUp = normalizeFollowUp(task.followUp);
    if (typeof task.followUpUpdatedAt !== "string" || !task.followUpUpdatedAt)
      task.followUpUpdatedAt = task.followUp?.updatedAt || null;
    task.topic = normalizeTopic(task.topic ?? task.topicMeta);
    delete task.topicMeta; // card alias only; `topic` is the stored field
    if (typeof task.topicUpdatedAt !== "string" || !task.topicUpdatedAt)
      task.topicUpdatedAt = task.topic?.updatedAt || null;
    if (!Array.isArray(task.remarks)) task.remarks = [];
  }
  for (const habit of s.habits) {
    if (!isObj(habit.config)) habit.config = {};
    // config.area (Personal/Work habit grouping) rides in config verbatim;
    // only a non-string junk value is dropped.
    const cfgArea = parseProjectArea((habit.config as Record<string, unknown>).area);
    if (cfgArea) habit.config.area = cfgArea;
    else delete (habit.config as Record<string, unknown>).area;
    if (typeof habit.updatedAt !== "string") habit.updatedAt = null;
    if (typeof habit.qadaUpdatedAt !== "string") habit.qadaUpdatedAt = null;
  }
  // Legacy per-inquiry contact fields move into project info (people).
  for (const task of s.tasks) {
    if (task.kind !== "inquiry") continue;
    if (!(task.inquiryContact || task.inquiryRole || task.inquiryPhone || task.inquiryLocation)) continue;
    const proj = s.projects.find((x) => x.id === task.projectId || x.slug === task.projectSlug);
    if (!proj) continue; // no project to hold them yet
    if (task.inquiryLocation) absorbLocation(proj, [task.inquiryLocation]);
    if (task.inquiryPersonId) { task.inquiryLocation = null; continue; }
    const fields = { name: task.inquiryContact ?? task.inquiryRole ?? task.inquiryPhone ?? "Project contact",
      role: task.inquiryRole ?? null, phone: task.inquiryPhone ?? null };
    let person = proj.people.find((x) => [x.name, x.role ?? "", x.phone ?? ""].join("|").toLowerCase() ===
      [fields.name, fields.role ?? "", fields.phone ?? ""].join("|").toLowerCase());
    if (!person) { person = { id: uid("person-"), ...fields }; proj.people.push(person); }
    task.inquiryPersonId = person.id;
    task.inquiryContact = task.inquiryRole = task.inquiryPhone = task.inquiryLocation = null;
  }
  return s;
}
let cache: LocalState | null = null;
export function load(): LocalState {
  if (cache) return cache;
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEY); } catch { /* no storage */ }
  if (raw) {
    let parsed: unknown = null; try { parsed = JSON.parse(raw); } catch { /* corrupt below */ }
    const state = parsed === null ? null : normalizeState(parsed);
    if (state) { cache = state; return cache; }
    // Corrupt state: quarantine the raw bytes for recovery before starting
    // fresh — never silently overwrite the only copy of the user's data.
    try { localStorage.setItem(CORRUPT_KEY, raw); } catch { /* quota: nothing more we can do */ }
  }
  cache = fresh(); save(); return cache;
}
/** Drop the in-memory cache and re-read storage (recovery / tests). */
export function reloadState(): LocalState { cache = null; return load(); }
export function save() {
  if (!cache) return;
  stripQuotationSecrets(cache); // belt and braces: login is never in LocalState
  cache.updatedAt = new Date().toISOString();
  try { localStorage.setItem(KEY, JSON.stringify(cache)); }
  catch { throw new ApiError(507, { message: "This device's local storage is full. Export a backup from Settings → Standalone, then remove large notes/ink." }); }
}
export function replaceState(s: LocalState) {
  const state = normalizeState(s);
  if (!state) throw new ApiError(400, { message: "That snapshot isn't a usable OmniCore standalone state." });
  // A restored snapshot never carries an AI key (snapshots strip it); keep the
  // key already on this device instead of wiping it.
  if (!state.ai.apiKey) state.ai.apiKey = (cache ?? load()).ai.apiKey;
  cache = state; save();
}
/** Deep copy for export/Drive. The AI apiKey and the device-only
 *  quotation login never leave the device. */
export const snapshot = (): LocalState => {
  const s = JSON.parse(JSON.stringify(load())) as LocalState;
  s.ai = { ...s.ai, apiKey: "" };
  return stripQuotationSecrets(s);
};
/* ---------------- tombstones ---------------- */
export function addTombstone(t: Omit<Tombstone, "deletedAt"> & { deletedAt?: string }) {
  const st = load(); const deletedAt = t.deletedAt ?? new Date().toISOString();
  st.tombstones = st.tombstones.filter((x) => !(x.kind === t.kind && x.id === t.id));
  st.tombstones.push({ ...t, deletedAt });
  if (st.tombstones.length > 1000) st.tombstones = st.tombstones.slice(-1000);
}
export const removeTombstone = (kind: Tombstone["kind"], id: string) => {
  const st = load(); st.tombstones = st.tombstones.filter((x) => !(x.kind === kind && x.id === id));
};
/** A tombstone that is at least as new as `updatedAt` (or any, when unknown) wins. */
export function tombstoneFor(kind: Tombstone["kind"], match: { id?: string; anchor?: string; path?: string; slug?: string }, updatedAt?: string): Tombstone | undefined {
  return load().tombstones.find((x) => x.kind === kind &&
    ((match.id && x.id === match.id) || (match.anchor && x.anchor === match.anchor) ||
     (match.path && x.path === match.path) || (match.slug && x.slug === match.slug)) &&
    (!updatedAt || x.deletedAt >= updatedAt));
}
const tz = () => load().settings.TIMEZONE || undefined;
const today = () => todayStr(tz());

/* ---------------- tasks ---------------- */
function card(t: LocalTask): TaskCard {
  const kids = load().tasks.filter((x) => x.parentTaskId === t.id);
  const person = t.inquiryPersonId ? load().projects.flatMap((p) => p.people ?? []).find((x) => x.id === t.inquiryPersonId) : undefined;
  const proj = load().projects.find((p) => p.id === t.projectId);
  return { ...Object.assign({ kind: "task" as const, inquiryPersonId: null, inquiryContact: null, inquiryRole: null, inquiryPhone: null,
    inquiryLocation: null, inquiryAnswer: null, inquiryAnsweredAt: null }, t),
    ...(person ? { inquiryContact: person.name, inquiryRole: person.role, inquiryPhone: person.phone } : {}),
    ...(proj?.location && (proj.location.label || proj.location.url)
      ? { inquiryLocation: proj.location.label, inquiryLocationUrl: proj.location.url }
      : { inquiryLocationUrl: null }),
    projectArea: proj?.area ?? null, followUp: t.followUp ?? null,
    topic: t.topic ?? null, topicMeta: t.topic ?? null,
    ...({ topicUpdatedAt: t.topicUpdatedAt ?? null } as Partial<TaskCard>),
    sub: { done: kids.filter((k) => k.status === "done").length, total: kids.length },
    lastRemark: t.remarks[t.remarks.length - 1] ?? null, nag: null };
}
const open = (t: LocalTask) => t.status !== "done" && t.status !== "cancelled";
const byDue = (a: LocalTask, b: LocalTask) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.priority - b.priority;

export function parseTaskText(text: string): Parsed & { cleanTitle: string } {
  // Spaced project names (server parity): #project/"harbor view" quoted,
  // #project/harbor view when that project exists (longest match, title
  // words after it stay), #project/harbor_view / harbor-view as the slug.
  const known = load().projects;
  let projectTitle: string | null = null;
  let resolved = text.replace(/(^|\s)#project\/(?:"([^"]*)"|'([^']*)')(?=\s|$|[.,!?;:)\]}])/giu, (m, sp: string, dq?: string, sq?: string) => {
    const name = (dq ?? sq ?? "").trim();
    // Empty/punctuation-only quotes assign no project (core parity); the
    // local slugify fallback would otherwise invent a "project" project.
    if (!/[\p{L}\p{N}]/u.test(name)) return sp;
    projectTitle = known.find((p) => p.slug === slugify(name))?.title ?? name;
    return `${sp}#project/${slugify(name)}`;
  });
  // Unterminated/malformed quote: strip marker + opening quote, words stay
  // in the title, no project assigned (core parity).
  resolved = resolved.replace(/(^|\s)#project\/["']/giu, "$1");
  resolved = resolved.replace(/(^|\s)#project\/([\p{L}\p{N}_/-]+)((?:\s+[\p{L}\p{N}_-]+){0,5})/giu,
    (m, sp: string, first: string, rest: string) => {
      const words = [first, ...rest.trim().split(/\s+/).filter(Boolean)];
      for (let k = words.length; k >= 1; k--) {
        const hit = known.find((p) => p.slug === slugify(words.slice(0, k).join(" ")) || slugify(p.title) === slugify(words.slice(0, k).join(" ")));
        if (hit) { projectTitle = hit.title; const tail = words.slice(k).join(" "); return `${sp}#project/${hit.slug}${tail ? ` ${tail}` : ""}`; }
      }
      if (words.length >= 2) {
        const typed = slugify(words.join(" "));
        const hits = known.filter((p) => p.slug.startsWith(typed) && p.slug !== typed);
        if (hits.length === 1) { projectTitle = hits[0]!.title; return `${sp}#project/${hits[0]!.slug}`; }
      }
      return `${sp}#project/${slugify(first)}${rest}`;
    });
  let s = " " + resolved.trim() + " ";
  const allTags = [...s.matchAll(/#([\p{L}\p{N}_/-]+)/gu)].map((m) => m[1]!);
  const tags = allTags.filter((t) => !t.startsWith("project/"));
  s = s.replace(/#[\p{L}\p{N}_/-]+/gu, " ");
  let priority: number | null = null;
  const pm = s.match(/!p([1-4])\b/i); if (pm) { priority = Number(pm[1]); s = s.replace(pm[0], " "); }
  let project: string | null = allTags.find((t) => t.startsWith("project/"))?.slice("project/".length) || null;
  if (project && !projectTitle) projectTitle = known.find((p) => p.slug === project)?.title ?? null;
  if (!project) { const pr = s.match(/\B@([\w-]+)/); if (pr && !/^(today|tomorrow)$/i.test(pr[1]!)) { project = pr[1] ?? null; s = s.replace(pr[0], " "); } }
  let dueDate: string | null = null, dueTime: string | null = null, recurrence: string | null = null;
  const iso = s.match(/\b(20\d\d-\d\d-\d\d)(?:[T ](\d{1,2}:\d{2}))?\b/);
  if (iso) { dueDate = iso[1] ?? null; dueTime = iso[2] ?? null; s = s.replace(iso[0], " "); }
  if (/\btomorrow\b/i.test(s)) { dueDate = addDays(today(), 1); s = s.replace(/\btomorrow\b/i, " "); }
  else if (/\btoday\b/i.test(s)) { dueDate = today(); s = s.replace(/\btoday\b/i, " "); }
  const tm = s.match(/\b(?:at\s*)?(\d{1,2}):(\d{2})\s*(am|pm)?\b/i);
  if (tm && !dueTime) { let h = Number(tm[1]); if (tm[3]?.toLowerCase() === "pm" && h < 12) h += 12; if (tm[3]?.toLowerCase() === "am" && h === 12) h = 0; dueTime = `${String(h).padStart(2, "0")}:${tm[2]}`; dueDate ??= today(); s = s.replace(tm[0], " "); }
  const rec = s.match(/\bevery\s+(day|weekday|week|month)\b/i);
  if (rec) { recurrence = `every ${rec[1]!.toLowerCase()}`; s = s.replace(rec[0], " "); }
  const cleanTitle = s.replace(/\s+/g, " ").trim();
  return { title: cleanTitle, cleanTitle, priority, dueDate, dueTime, recurrence, project, projectTitle, tags };
}

function ensureProject(titleOrSlug: string, area?: ProjectArea, slugOverride?: string): LocalProject {
  const st = load(); const slug = slugOverride || slugify(titleOrSlug);
  let p = st.projects.find((x) => x.slug === slug);
  // Default Work: quick-add #project/… creation lands in Work (disclosed
  // in the Add sheet). Explicit create/import/plan paths pass an area.
  if (!p) { const now = new Date().toISOString();
    p = { id: uid("proj-"), title: titleOrSlug, slug, area: area ?? "work", areaUpdatedAt: null, workType: null, quoteNo: null, workInfoUpdatedAt: null, titleUpdatedAt: now, locationUpdatedAt: null, followUp: null, followUpUpdatedAt: null, location: { label: null, url: null }, people: [], ideas: [], visits: [], updates: [], createdAt: now }; st.projects.push(p); }
  return p;
}
/* Project location merge (server parity): every distinct legacy value
   kept, bare URL promoted to maps URL, no truncation, no credentials. */
function cleanLocUrl(v: string): string | null {
  const t = v.trim();
  if (!t || t.length > 500 || /[\s\u0000-\u001f\u007f]/.test(t)) return null;
  try { const u = new URL(t);
    if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) return null;
    return u.toString().replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/\[/g, "%5B").replace(/\]/g, "%5D");
  } catch { return null; }
}
function absorbLocation(proj: LocalProject, values: (string | null | undefined)[]) {
  if (!proj.location || typeof proj.location !== "object") proj.location = { label: null, url: null };
  let url = proj.location.url ? cleanLocUrl(proj.location.url) : null;
  const parts: string[] = [];
  const feed = (raw: string | null | undefined) => {
    if (!raw) return;
    for (const piece of raw.split(" · ")) {
      const v = piece.trim(); if (!v) continue;
      const asUrl = cleanLocUrl(v);
      const val = asUrl && !url ? (url = asUrl, null) : asUrl && asUrl === url ? null : asUrl ?? v.replace(/[\[\]()]/g, " ").replace(/\s+/g, " ").trim();
      if (val && !parts.includes(val)) parts.push(val);
    }
  };
  feed(proj.location.label); if (proj.location.url && !url) feed(proj.location.url);
  for (const v of values) feed(v);
  // Canonical order (server parity): text first, extra URLs last, so
  // save -> vault export -> re-import returns the identical label.
  const ordered = [...parts.filter((x) => !cleanLocUrl(x)), ...parts.filter((x) => cleanLocUrl(x))];
  proj.location = { label: ordered.length ? ordered.join(" · ") : null, url };
}
function createTask(text: string, projectSlug?: string, extra: Partial<LocalTask> = {}): LocalTask {
  const st = load(); const parsed = parseTaskText(text);
  if (!parsed.cleanTitle) throw new ApiError(400, { message: "Add a task title — a project or tag alone isn't a task." });
  const proj = projectSlug ? ensureProject(projectSlug) : parsed.project ? ensureProject(parsed.projectTitle ?? parsed.project) : null;
  const t: LocalTask = {
    id: uid("task-"), title: parsed.cleanTitle, status: "ready", priority: parsed.priority ?? 3,
    dueDate: parsed.dueDate, dueTime: parsed.dueTime, tags: parsed.tags, rolloverCount: 0, remarks: [],
    pinned: false, progress: 0, snoozedUntil: null, recurrence: parsed.recurrence,
    kind: "task", inquiryPersonId: null, inquiryContact: null, inquiryRole: null, inquiryPhone: null, inquiryLocation: null, inquiryLocationUrl: null,
    inquiryAnswer: null, inquiryAnsweredAt: null,
    anchor: "oc-" + uid().slice(0, 8), noteId: null, projectId: proj?.id ?? null, parentTaskId: null,
    completedAt: null, projectTitle: proj?.title ?? null, projectSlug: proj?.slug ?? null, notePath: null, followUp: null, followUpUpdatedAt: null,
    topic: null, topicUpdatedAt: null,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...extra,
  };
  st.tasks.push(t); save(); return t;
}
const findTask = (id: string) => { const t = load().tasks.find((x) => x.id === id || x.anchor === id); if (!t) throw new ApiError(404, { message: "That task no longer exists on this device." }); return t; };
const mini = (t: LocalTask): MiniTask => ({ id: t.id, title: t.title, dueDate: t.dueDate, dueTime: t.dueTime, priority: t.priority, tags: t.tags, rolloverCount: t.rolloverCount, status: t.status, pinned: t.pinned });

/* ---------------- notes / vault ---------------- */
const noteItem = (n: LocalNote) => ({ id: n.id, title: n.title, path: n.path, updatedAt: n.updatedAt });
function noteDetail(n: LocalNote) {
  const st = load();
  const outgoing = [...n.content.matchAll(/\[\[([^\]|#]+)(?:#([^\]|]+))?\]\]/g)].map((m) => {
    const target = st.notes.find((x) => x.title.toLowerCase() === m[1]!.trim().toLowerCase());
    return { title: m[1]!.trim(), heading: m[2] ?? null, targetId: target?.id ?? null };
  });
  const backlinks = st.notes.filter((x) => x.id !== n.id && x.content.toLowerCase().includes(`[[${n.title.toLowerCase()}`)).map(noteItem);
  return { ...noteItem(n), content: n.content, checksum: checksum(n.content), frontmatter: {}, backlinks, outgoing,
    tasks: st.tasks.filter((t) => t.noteId === n.id).map(card) };
}
/* ---- vault round-trip (audit P0-1/P0-2) ----
 * The Markdown line/section formats mirror the server (packages/core:
 * markdown/tasks.ts, tasks/people.ts, tasks/ideas.ts, tasks/visits.ts) so a
 * standalone export indexes identically on the server and in Obsidian:
 * status chars [ ] [/] [!] [-] [x], #inquiry kind, indent = subtask parent,
 * ## People/Location/Ideas/Visit reports canonical lines, area/work_type/
 * quote_no frontmatter. Task fields Markdown cannot carry (progress,
 * pinned, snooze, remarks, inquiry answer/person link, backlog vs ready,
 * rollover, exact completion/creation times, ids) ride in one trailing
 * HTML-comment sidecar per file — invisible in Obsidian reading view and
 * ignored by the server indexer, read back on standalone import. Line
 * fields always win over the sidecar, so a server/Obsidian edit to the
 * visible line is never overridden by stale sidecar data. Unknown/freeform
 * note text is preserved verbatim (LocalProject.noteExtra) and re-emitted. */
const singleLine = (s: string) => s.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
const STATUS_CHAR: Record<TaskStatus, string> = { backlog: " ", ready: " ", in_progress: "/", blocked: "!", done: "x", cancelled: "-" };
const statusFromChar = (ch: string): TaskStatus =>
  ch === " " ? "ready" : ch === "/" ? "in_progress" : ch === "!" ? "blocked" : ch === "-" ? "cancelled" : "done";
const TASK_LINE_RE = /^(\s*)([-*+]|\d+[.)])\s+\[(.)\]\s+(.*)$/;
const FENCE_RE = /^\s*(```|~~~)/;
const indentWidth = (ws: string) => [...ws].reduce((w, c) => w + (c === "\t" ? 4 : 1), 0);

export function taskLine(t: LocalTask, indent = ""): string {
  const bits = [`${indent}- [${STATUS_CHAR[t.status] ?? " "}] ${singleLine(t.title) || "(untitled)"}`];
  if (t.priority >= 1 && t.priority <= 4) bits.push(`!p${t.priority}`);
  if (t.recurrence) bits.push(`🔁 ${singleLine(t.recurrence)}`);
  if (t.dueDate) bits.push(`📅 ${t.dueDate}${t.dueTime ? " " + t.dueTime : ""}`);
  if (t.status === "done" && t.completedAt) bits.push(`✅ ${t.completedAt.slice(0, 10)}`);
  const tags = [...new Set(t.tags.filter((x) => x && !x.startsWith("project/")))];
  if (t.kind === "inquiry" && !tags.includes("inquiry")) tags.push("inquiry");
  for (const tag of tags) bits.push(`#${singleLine(tag).replace(/\s/g, "-")}`);
  if (t.anchor) bits.push(`^${t.anchor}`);
  return bits.join(" ");
}
/** Parents before children, children indented under them; orphans/cycles top-level. */
function orderedTaskLines(tasks: LocalTask[]): { task: LocalTask; line: string; parentInFile: boolean }[] {
  const ids = new Set(tasks.map((t) => t.id));
  const kids = new Map<string, LocalTask[]>();
  for (const t of tasks) if (t.parentTaskId && ids.has(t.parentTaskId) && t.parentTaskId !== t.id)
    kids.set(t.parentTaskId, [...(kids.get(t.parentTaskId) ?? []), t]);
  const out: { task: LocalTask; line: string; parentInFile: boolean }[] = [];
  const seen = new Set<string>();
  const walk = (t: LocalTask, depth: number, parentInFile: boolean) => {
    if (seen.has(t.id)) return;
    seen.add(t.id);
    out.push({ task: t, line: taskLine(t, "  ".repeat(depth)), parentInFile });
    for (const k of kids.get(t.id) ?? []) walk(k, depth + 1, true);
  };
  for (const t of tasks) if (!t.parentTaskId || !ids.has(t.parentTaskId)) walk(t, 0, false);
  for (const t of tasks) walk(t, 0, false); // cycle leftovers
  return out;
}
interface TaskSidecar { [anchor: string]: Record<string, unknown> }
function taskSidecar(entries: { task: LocalTask; parentInFile: boolean }[], project?: LocalProject): string {
  if (!entries.length && !project) return "";
  const tasks: TaskSidecar = {};
  for (const { task: t, parentInFile } of entries) {
    if (!t.anchor) continue;
    const e: Record<string, unknown> = { id: t.id, createdAt: t.createdAt };
    if (t.status === "backlog") e.status = "backlog"; // [ ] cannot tell backlog from ready
    if (t.progress !== (t.status === "done" ? 100 : 0)) e.progress = t.progress;
    if (t.pinned) e.pinned = true;
    if (t.snoozedUntil) e.snoozedUntil = t.snoozedUntil;
    if (t.rolloverCount) e.rolloverCount = t.rolloverCount;
    if (t.remarks.length) e.remarks = t.remarks;
    if (t.inquiryPersonId) e.inquiryPersonId = t.inquiryPersonId;
    if (t.inquiryAnswer) e.inquiryAnswer = t.inquiryAnswer;
    if (t.inquiryAnsweredAt) e.inquiryAnsweredAt = t.inquiryAnsweredAt;
    for (const k of ["inquiryContact", "inquiryRole", "inquiryPhone", "inquiryLocation", "inquiryLocationUrl"] as const)
      if (t[k]) e[k] = t[k];
    if (t.parentTaskId && !parentInFile) {
      const parent = load().tasks.find((x) => x.id === t.parentTaskId);
      if (parent?.anchor) e.parentAnchor = parent.anchor;
    }
    if (t.status === "done" && t.completedAt) e.completedAt = t.completedAt;
    if (t.followUp) e.followUp = t.followUp;
    if (t.followUpUpdatedAt) e.followUpUpdatedAt = t.followUpUpdatedAt; // clear tombstone travels too
    if (t.topic) e.topic = t.topic;
    if (t.topicUpdatedAt) e.topicUpdatedAt = t.topicUpdatedAt; // clear tombstone travels too
    const projectTags = t.tags.filter((x) => x.startsWith("project/"));
    if (projectTags.length) e.projectTags = projectTags;
    tasks[t.anchor] = e;
  }
  const data: Record<string, unknown> = { v: 1, tasks };
  if (project) data.project = { id: project.id, createdAt: project.createdAt,
    ...(project.areaUpdatedAt ? { areaUpdatedAt: project.areaUpdatedAt } : {}),
    ...(project.workInfoUpdatedAt ? { workInfoUpdatedAt: project.workInfoUpdatedAt } : {}),
    ...(project.titleUpdatedAt ? { titleUpdatedAt: project.titleUpdatedAt } : {}),
    ...(project.locationUpdatedAt ? { locationUpdatedAt: project.locationUpdatedAt } : {}),
    ...(project.followUp ? { followUp: project.followUp } : {}),
    ...(project.followUpUpdatedAt ? { followUpUpdatedAt: project.followUpUpdatedAt } : {}),
    ...(project.people.some((x) => x.updatedAt)
      ? { peopleUpdatedAt: Object.fromEntries(project.people.filter((x) => x.updatedAt).map((x) => [x.id, x.updatedAt])) } : {}) };
  // Escape "<" so remark/answer text can never close the HTML comment.
  return `<!-- omnicore:task-data ${JSON.stringify(data).replace(/</g, "\\u003c")} -->`;
}
const SIDECAR_RE = /<!--\s*omnicore:task-data\s+(\{.*\})\s*-->/;
function parseSidecar(content: string): { tasks: TaskSidecar; project?: Record<string, unknown> } | null {
  const line = content.split("\n").find((l) => l.includes("omnicore:task-data"));
  const m = line?.match(SIDECAR_RE);
  if (!m) return null;
  try {
    const data = JSON.parse(m[1]!) as { v?: unknown; tasks?: unknown; project?: unknown };
    // Unknown sidecar version: ignore the sidecar (visible line fields
    // still import) rather than misreading a future format as v1.
    if (data.v !== 1) return null;
    return { tasks: isObj(data.tasks) ? data.tasks as TaskSidecar : {},
      project: isObj(data.project) ? data.project : undefined };
  } catch { return null; }
}
const renderPersonLine = (x: ProjectPerson) =>
  `- **${singleLine(x.name)}**${x.role ? ` (${singleLine(x.role)})` : ""}${x.phone ? ` · 📞 ${singleLine(x.phone)}` : ""} ^${x.id}`;
const renderIdeaLine = (i: ProjectIdea) => {
  const parts = ["-"];
  if (i.pinned) parts.push("📌");
  if (i.topic) parts.push(`[${singleLine(i.topic).replace(/[[\]]/g, "")}]`);
  const text = singleLine(i.text);
  parts.push(text.startsWith("[") ? `\\${text}` : text);
  if (i.created) parts.push(`➕ ${i.created}`);
  parts.push(`^${i.id}`);
  return parts.join(" ");
};
/* Project updates (## Updates) — parity with packages/core tasks/updates.ts:
   dated bullet, oc-updated stamp comment (invisible in Obsidian), ^update- id. */
const renderUpdateLine = (u: ProjectUpdate) =>
  `- ${u.date ? `**${u.date}** ` : ""}${singleLine(u.text)}${u.updatedAt ? ` <!-- oc-updated:${u.updatedAt} -->` : ""} ^${u.id}`;
const sortUpdates = (xs: ProjectUpdate[]) => xs.map((u, i) => ({ u, i }))
  .sort((a, b) => (b.u.date ?? "").localeCompare(a.u.date ?? "") ||
    (b.u.updatedAt ?? "").localeCompare(a.u.updatedAt ?? "") || b.i - a.i).map((x) => x.u);
const cleanUpdateText = (v: string) => singleLine(v).replace(/^\[[ xX/-]\]\s*/, "")
  .replace(/\s*<!--\s*oc-updated:[^>]*-->/gi, " ").replace(/\s\^update-[a-z0-9]+\s*$/i, "")
  .replace(/\s+/g, " ").trim();
function parseUpdateLine(line: string): ProjectUpdate | null {
  const m = line.match(/^\s*[-*+]\s+(.*\S)\s*$/);
  if (!m || TASK_LINE_RE.test(line)) return null;
  let rest = m[1]!.trim();
  let id: string | null = null;
  const anchor = rest.match(/\s\^(update-[a-z0-9]+)\s*$/i);
  if (anchor) { id = anchor[1]!.toLowerCase(); rest = rest.slice(0, anchor.index).trim(); }
  let updatedAt: string | null = null;
  const stamp = rest.match(/\s*<!--\s*oc-updated:([0-9T:.+-]+Z?)\s*-->/i);
  if (stamp) { updatedAt = Number.isNaN(Date.parse(stamp[1]!)) ? null : new Date(stamp[1]!).toISOString();
    rest = rest.replace(/\s*<!--\s*oc-updated:[0-9T:.+-]+Z?\s*-->/i, " ").trim(); }
  let date: string | null = null;
  const dm = rest.match(/^(?:\*\*)?(\d{4}-\d{2}-\d{2})(?:\*\*)?\s*(?:[—–-]\s*)?/);
  if (dm && rest.slice(dm[0].length).trim()) { date = dm[1]!; rest = rest.slice(dm[0].length).trim(); }
  const text = singleLine(rest);
  if (!text) return null;
  return { id: id ?? `update-${sha256Hex(line.trim()).slice(0, 8)}`, text, date, updatedAt };
}
const renderVisitBlock = (v: ProjectVisit) => {
  const lines = [`### ${v.date} — ${singleLine(v.site)} ^${v.id}`];
  if (v.who) lines.push(`- Who: ${singleLine(v.who)}`);
  if (v.purpose) lines.push(`- Purpose: ${singleLine(v.purpose)}`);
  if (v.comments) lines.push(`- Comments: ${v.comments.replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean).join(" ↩ ")}`);
  if (v.followUp) lines.push(`- Follow-up: ${singleLine(v.followUp)}${v.followUpDue ? ` (due ${v.followUpDue})` : ""}`);
  if (v.followUpTaskAnchor) lines.push(`- Follow-up task: ^${v.followUpTaskAnchor}`);
  if (v.attachments.length)
    lines.push(`- Attachments: ${v.attachments.map((a) => /\.(png|jpe?g|gif|webp)$/i.test(a) ? `![[${a}]]` : `[[${a}]]`).join(" ")}`);
  return lines.join("\n");
};
/** Obsidian-compatible Markdown files for the whole local vault. */
export function vaultFiles(): { path: string; content: string }[] {
  const st = load(); const files: { path: string; content: string }[] = [];
  // Anchor is task identity in the vault; assign one to any task missing
  // it so export -> import merges instead of duplicating.
  let anchored = false;
  for (const t of st.tasks) if (!t.anchor) { t.anchor = "oc-" + uid().slice(0, 8); anchored = true; }
  if (anchored) save();
  for (const p of st.projects) {
    const ordered = orderedTaskLines(st.tasks.filter((t) => t.projectId === p.id));
    const fmExtra = (p.noteFrontmatterExtra ?? []).filter((x) => x.trim() &&
      !/^\s*[A-Za-z0-9_-]*(quotation|ajquote)[A-Za-z0-9_-]*\s*:/i.test(x)); // login never rides the vault
    let c = `---\nproject: ${JSON.stringify(p.title)}\ntitle: ${JSON.stringify(p.title)}\narea: ${p.area ?? inferProjectArea(p.title, p.slug)}\n${p.workType ? `work_type: ${JSON.stringify(p.workType)}\n` : ""}${p.quoteNo ? `quote_no: ${JSON.stringify(p.quoteNo)}\n` : ""}${fmExtra.length ? fmExtra.join("\n") + "\n" : ""}${fmExtra.some((x) => /^tags\s*:/i.test(x)) ? "" : "tags: [project]\n"}---\n\n# ${singleLine(p.title)}\n`;
    if (p.noteExtra?.trim()) c += `\n${p.noteExtra.trim()}\n`;
    c += `\n## Tasks\n${ordered.map((x) => x.line).join("\n")}${ordered.length ? "\n" : ""}`;
    if (p.updates?.length) c += `\n## Updates\n${p.updates.map(renderUpdateLine).join("\n")}\n`;
    if (p.location?.label || p.location?.url) {
      const parts = (p.location.label ?? "").split(" · ").filter(Boolean);
      const labels = parts.filter((x) => !cleanLocUrl(x));
      c += `\n## Location\n`;
      if (p.location.url) c += `- [${labels.join(" · ") || "Open in Maps"}](${p.location.url})\n`;
      else if (labels.length) c += `- ${labels.join(" · ")}\n`;
      for (const u of parts.filter((x) => cleanLocUrl(x))) c += `- ${u}\n`;
    }
    if (p.people?.length) c += `\n## People\n${p.people.map(renderPersonLine).join("\n")}\n`;
    if (p.ideas.length) c += `\n## Ideas\n${p.ideas.map(renderIdeaLine).join("\n")}\n`;
    if (p.visits.length) c += `\n## Visit reports\n${p.visits.map(renderVisitBlock).join("\n\n")}\n`;
    const sidecar = taskSidecar(ordered, p);
    if (sidecar) c += `\n${sidecar}\n`;
    files.push({ path: `projects/${p.slug}.md`, content: c });
  }
  const inbox = orderedTaskLines(st.tasks.filter((t) => !t.projectId && !t.noteId));
  const inboxExtra = st.vaultExtra?.["inbox.md"]?.trim();
  if (inbox.length || inboxExtra) {
    let c = `# Inbox\n`;
    if (inboxExtra) c += `\n${inboxExtra}\n`;
    if (inbox.length) c += `\n${inbox.map((x) => x.line).join("\n")}\n`;
    const sidecar = taskSidecar(inbox);
    if (sidecar) c += `\n${sidecar}\n`;
    files.push({ path: "inbox.md", content: c });
  }
  for (const n of st.notes) {
    if (n.path === "inbox.md") continue; // managed above, never a duplicate file
    // Patch this note's task lines from current task state (status/title
    // edits made in the app), leaving every other byte of the note alone.
    const noteTasks = st.tasks.filter((t) => t.noteId === n.id && t.anchor);
    let content = n.content;
    if (noteTasks.length) {
      const byAnchor = new Map(noteTasks.map((t) => [t.anchor!, t]));
      content = content.split("\n").flatMap((line) => {
        const m = line.match(TASK_LINE_RE);
        const anchor = m?.[4]!.match(/\s\^([A-Za-z0-9-]+)\s*$/)?.[1];
        if (anchor && tombstoneFor("task", { anchor })) return []; // deleted here: don't re-emit
        const t = anchor ? byAnchor.get(anchor) : undefined;
        return [t ? taskLine(t, m![1]!) : line];
      }).join("\n");
      const missing = noteTasks.filter((t) => !content.includes(`^${t.anchor}`));
      if (missing.length) content = `${content.replace(/\n+$/, "")}\n${missing.map((t) => taskLine(t)).join("\n")}\n`;
      // Note lines keep their own indent, so parent links ride the sidecar.
      const sidecar = taskSidecar(orderedTaskLines(noteTasks).map((x) => ({ ...x, parentInFile: false })));
      if (sidecar && !SIDECAR_RE.test(content)) content = `${content.replace(/\n+$/, "")}\n\n${sidecar}\n`;
      else if (sidecar) content = content.replace(SIDECAR_RE, sidecar);
    }
    files.push({ path: n.path, content });
  }
  return files;
}
/** Keep a losing/diverged version as a plain note under notes/conflicts/ — never merged back into projects/tasks. Deduped by content. */
export function addConflictNote(sourcePath: string, content: string, label?: string): LocalNote {
  const st = load();
  const base = sourcePath.replace(/\.md$/, "").replace(/[^a-zA-Z0-9؀-ۿ/_-]+/g, "-").replace(/\//g, "-");
  const path = `notes/conflicts/${base}.conflict-${sha256Hex(content).slice(0, 8)}.md`;
  let n = st.notes.find((x) => x.path === path);
  if (!n) {
    n = { id: uid("note-"), title: label ?? `Conflict copy: ${sourcePath}`, path, content, updatedAt: new Date().toISOString() };
    st.notes.push(n);
  }
  return n;
}
const isConflictPath = (p: string) => p.startsWith("notes/conflicts/") || /\.conflict-[^/]+\.md$/.test(p);
/* ---- vault import parsers (server-format parity, see vaultFiles) ---- */
function fmParse(content: string): { values: Map<string, string>; extra: string[]; bodyStart: number } {
  const lines = content.split("\n");
  const values = new Map<string, string>(); const extra: string[] = [];
  if (lines[0]?.trim() !== "---") return { values, extra, bodyStart: 0 };
  const end = lines.findIndex((l, i) => i > 0 && (l.trim() === "---" || l.trim() === "..."));
  if (end < 0) return { values, extra, bodyStart: 0 };
  const managed = new Set(["project", "title", "area", "work_type", "quote_no"]);
  let entry: string[] = []; let entryKey = "";
  const flush = () => {
    if (!entry.length) return;
    const isDefaultTags = entryKey === "tags" && entry.length === 1 && /^tags:\s*\[project\]\s*$/i.test(entry[0]!);
    if (!managed.has(entryKey) && !isDefaultTags) extra.push(...entry);
    entry = []; entryKey = "";
  };
  for (let i = 1; i < end; i++) {
    const line = lines[i]!;
    const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (m && !/^\s/.test(line)) {
      flush(); entry = [line]; entryKey = m[1]!.toLowerCase();
      let v = m[2]!.trim();
      if (v.startsWith('"')) { try { v = JSON.parse(v) as string; } catch { v = v.replace(/^"|"$/g, ""); } }
      else v = v.replace(/^'|'$/g, "");
      if (!values.has(entryKey)) values.set(entryKey, v);
    } else if (entry.length) entry.push(line);
    else if (line.trim()) extra.push(line);
  }
  flush();
  return { values, extra, bodyStart: end + 1 };
}
const cleanField = (v: string | null | undefined, max: number): string | null => {
  if (!v) return null;
  const t = singleLine(v).replace(/[·*^]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return t || null;
};
function parsePersonLine(line: string): { person: ProjectPerson; legacyLocations: string[] } | null {
  const m = line.match(/^\s*[-*+]\s+(.*\S)\s*$/);
  if (!m || TASK_LINE_RE.test(line)) return null;
  let rest = m[1]!.trim();
  let id: string | null = null;
  const anchor = rest.match(/\s\^(person-[a-z0-9]+)\s*$/i);
  if (anchor) { id = anchor[1]!.toLowerCase(); rest = rest.slice(0, anchor.index).trim(); }
  const segs = rest.split("·").map((x) => x.trim()).filter(Boolean);
  const head = segs.shift() ?? "";
  let phone: string | null = null; const legacyLocations: string[] = [];
  for (const seg of segs) { // every segment counts — the phone is usually the first
    if (seg.startsWith("📞")) phone = cleanField(seg.slice(2), 40);
    else if (!phone && /^[+\d][\d\s-]{5,}$/.test(seg)) phone = cleanField(seg, 40);
    else { const v = cleanField(seg.startsWith("📍") ? seg.slice(2) : seg, 200); if (v) legacyLocations.push(v); }
  }
  const rm = head.match(/^(.*?)\s*\(([^)]{1,60})\)\s*$/);
  const name = cleanField((rm ? rm[1]! : head).replace(/\*\*/g, ""), 120);
  if (!name) return null;
  return { person: { id: id ?? `person-${sha256Hex(line.trim()).slice(0, 8)}`, name,
    role: rm ? cleanField(rm[2], 60) : null, phone }, legacyLocations };
}
function parseIdeaLine(line: string): ProjectIdea | null {
  const m = line.match(/^\s*[-*+]\s+(.*\S)\s*$/);
  if (!m || TASK_LINE_RE.test(line)) return null;
  let rest = m[1]!.trim();
  let id: string | null = null;
  const anchor = rest.match(/\s\^(idea-[a-z0-9]+)\s*$/i);
  if (anchor) { id = anchor[1]!.toLowerCase(); rest = rest.slice(0, anchor.index).trim(); }
  let created: string | null = null;
  const cm = rest.match(/\s➕\s*(\d{4}-\d{2}-\d{2})\s*$/);
  if (cm) { created = cm[1]!; rest = rest.slice(0, cm.index).trim(); }
  let pinned = false;
  if (rest.startsWith("📌")) { pinned = true; rest = rest.slice(2).trim(); }
  if (rest.endsWith("📌")) { pinned = true; rest = rest.slice(0, -2).trim(); } // pre-round-trip standalone format
  let topic: string | null = null;
  const escaped = rest.startsWith("\\[");
  if (escaped) rest = rest.slice(1);
  const tm = escaped ? null : rest.match(/^\[([^\]]{1,60})\]\s+(.+)$/);
  if (tm) { topic = tm[1]!.trim(); rest = tm[2]!.trim(); }
  const text = singleLine(rest);
  if (!text) return null;
  return { id: id ?? `idea-${sha256Hex(line.trim()).slice(0, 8)}`, text, topic, pinned, created };
}
const VISIT_HEAD_RE = /^###\s+(\d{4}-\d{2}-\d{2})\s*[—-]\s*(.+?)(?:\s+\^(visit-[a-z0-9]+))?\s*$/i;
const VISIT_FIELD_RE = /^\s*[-*+]\s+(Who|Purpose|Comments|Follow-up task|Follow-up|Attachments):\s*(.*)$/i;
const blankVisit = (id: string, date: string, site: string): ProjectVisit => ({ id, date, site, who: null,
  purpose: null, comments: null, followUp: null, followUpDue: null, followUpTaskAnchor: null,
  attachments: [], followUpOpen: null, followUpTaskId: null });
/** Legacy one-line standalone visit: `- 2026-12-16 · Site — comments (follow-up: X by 2026-12-20)` */
function parseLegacyVisitLine(line: string): ProjectVisit | null {
  const m = line.match(/^\s*[-*+]\s+(\d{4}-\d{2}-\d{2})\s+·\s+(.+?)(?:\s+—\s+(.*?))?(?:\s+\(follow-up:\s+(.+?)(?:\s+by\s+(\d{4}-\d{2}-\d{2}))?\))?\s*$/);
  if (!m) return null;
  const v = blankVisit(`visit-${sha256Hex(line.trim()).slice(0, 8)}`, m[1]!, m[2]!.trim());
  v.comments = m[3]?.trim() || null;
  v.followUp = m[4]?.trim() || null;
  v.followUpDue = m[5] ?? null;
  return v;
}
function parseVisitLines(lines: string[]): ProjectVisit[] {
  const out: ProjectVisit[] = []; let cur: ProjectVisit | null = null;
  for (const line of lines) {
    const head = line.match(VISIT_HEAD_RE);
    if (head) { cur = blankVisit(head[3]?.toLowerCase() ?? `visit-${sha256Hex(line.trim()).slice(0, 8)}`, head[1]!, head[2]!.trim()); out.push(cur); continue; }
    if (/^#{1,6}\s/.test(line)) { cur = null; continue; }
    if (!cur) { const legacy = parseLegacyVisitLine(line); if (legacy) out.push(legacy); continue; }
    const f = line.match(VISIT_FIELD_RE);
    if (!f) continue;
    const key = f[1]!.toLowerCase(); const val = f[2]!.trim();
    if (key === "who") cur.who = val || null;
    else if (key === "purpose") cur.purpose = val || null;
    else if (key === "comments") cur.comments = val ? val.split(" ↩ ").join("\n") : null;
    else if (key === "follow-up task") cur.followUpTaskAnchor = val.replace(/^\^/, "").trim() || null;
    else if (key === "follow-up") {
      const due = val.match(/^(.*?)\s*\(due (\d{4}-\d{2}-\d{2})\)\s*$/);
      cur.followUp = (due ? due[1]! : val).trim() || null;
      cur.followUpDue = due ? due[2]! : null;
    } else if (key === "attachments")
      cur.attachments = [...val.matchAll(/!?\[\[([^\]]+)\]\]/g)].map((x) => x[1]!.trim()).filter(Boolean);
  }
  return out;
}
/** Lines under a `## Name` section (server heading rules per section). */
function sectionLines(content: string, name: string, endAtAnyHeading: boolean): string[] {
  const out: string[] = []; let inside = false;
  for (const line of content.split("\n")) {
    if (new RegExp(`^##\\s+${name}\\s*$`, "i").test(line)) { inside = true; continue; }
    if (inside && (endAtAnyHeading ? /^#{1,6}\s/ : /^#{1,2}\s/).test(line)) inside = false;
    if (inside) out.push(line);
  }
  return out;
}
const MANAGED_SECTIONS = new Set(["tasks", "people", "ideas", "updates", "visit reports", "location", "locations", "systems", "references"]);
/** Unknown/freeform Markdown of a project (or inbox) note, verbatim, minus
 * managed task lines and the sidecar (both re-emitted from state). Stray
 * lines inside managed sections are kept under their original heading. */
function extractNoteExtra(content: string, title: string): string | null {
  const { bodyStart } = fmParse(content);
  const lines = content.split("\n").slice(bodyStart);
  interface Seg { heading: string | null; level: number; body: string[] }
  const segs: Seg[] = [{ heading: null, level: 0, body: [] }];
  let inFence = false;
  for (const line of lines) {
    if (FENCE_RE.test(line)) inFence = !inFence;
    const h = !inFence && line.match(/^(#{1,2})\s+(.+?)\s*$/);
    if (h) segs.push({ heading: line, level: h[1]!.length, body: [] });
    else segs[segs.length - 1]!.body.push(line);
  }
  const chunks: string[] = [];
  let titleSeen = false;
  for (const seg of segs) {
    const name = seg.heading?.replace(/^#{1,2}\s+/, "").replace(/:$/, "").trim().toLowerCase() ?? "";
    let fence = false;
    const visible = seg.body.filter((line) => {
      if (FENCE_RE.test(line)) { fence = !fence; return true; }
      if (fence) return true;
      return !SIDECAR_RE.test(line);
    });
    const trimBlanks = (xs: string[]) => {
      const a = [...xs];
      while (a.length && !a[0]!.trim()) a.shift();
      while (a.length && !a[a.length - 1]!.trim()) a.pop();
      return a;
    };
    if (seg.level === 0) {
      const body = trimBlanks(visible.filter((l) => !TASK_LINE_RE.test(l)));
      if (body.some((l) => l.trim())) chunks.push(body.join("\n"));
    } else if (seg.level === 1) {
      const body = trimBlanks(visible.filter((l) => !TASK_LINE_RE.test(l)));
      if (!titleSeen && name === title.trim().toLowerCase()) {
        titleSeen = true;
        if (body.some((l) => l.trim())) chunks.push(body.join("\n"));
      } else chunks.push([seg.heading!, ...body].join("\n"));
    } else if (!MANAGED_SECTIONS.has(name)) {
      const body = trimBlanks(visible.filter((l) => !TASK_LINE_RE.test(l)));
      chunks.push([seg.heading!, ...body].join("\n"));
    } else if (name !== "location" && name !== "locations" && name !== "systems" && name !== "references") {
      // Managed section: keep only lines the structured parser cannot read.
      const stray: string[] = []; let f2 = false; let inVisit = false;
      for (const line of visible) {
        if (FENCE_RE.test(line)) { f2 = !f2; stray.push(line); continue; }
        if (f2) { stray.push(line); continue; }
        if (!line.trim()) continue;
        if (TASK_LINE_RE.test(line)) continue;
        if (name === "people" && parsePersonLine(line)) continue;
        if (name === "ideas" && parseIdeaLine(line)) continue;
        if (name === "updates" && parseUpdateLine(line)) continue;
        if (name === "visit reports") {
          if (VISIT_HEAD_RE.test(line)) { inVisit = true; continue; }
          if (/^#{3,6}\s/.test(line)) { inVisit = false; stray.push(line); continue; }
          if (inVisit && VISIT_FIELD_RE.test(line)) continue;
          if (!inVisit && parseLegacyVisitLine(line)) continue;
        }
        stray.push(line);
      }
      if (stray.length) chunks.push([seg.heading!, ...stray].join("\n"));
    }
  }
  const extra = chunks.join("\n\n").trim();
  return extra || null;
}
interface ParsedVaultTask { status: TaskStatus; title: string; priority: number; dueDate: string | null;
  dueTime: string | null; tags: string[]; recurrence: string | null; doneDate: string | null;
  anchor: string | null; indent: number; parentIndex: number | null }
function parseVaultTaskText(text: string): Omit<ParsedVaultTask, "status" | "indent" | "parentIndex"> {
  let rest = text; let anchor: string | null = null;
  const a = rest.match(/\s\^([A-Za-z0-9-]+)\s*$/);
  if (a) { anchor = a[1]!; rest = rest.slice(0, a.index); }
  let priority = 4;
  const p = rest.match(/(?:^|\s)!p([1-4])(?=\s|$)/i);
  if (p) { priority = Number(p[1]); rest = rest.replace(p[0], " "); }
  let dueDate: string | null = null, dueTime: string | null = null;
  const d = rest.match(/(?:^|\s)(?:📅|@)\s?(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?(?=\s|$)/u);
  if (d) { dueDate = d[1]!; dueTime = d[2] ?? null; rest = rest.replace(d[0], " "); }
  let doneDate: string | null = null;
  const dn = rest.match(/(?:^|\s)✅\s?(\d{4}-\d{2}-\d{2})(?=\s|$)/u);
  if (dn) { doneDate = dn[1]!; rest = rest.replace(dn[0], " "); }
  let recurrence: string | null = null;
  const rc = rest.match(/(?:^|\s)🔁\s*(every(?:\s+[a-z0-9,]+)+?)(?=\s+(?:📅|⏳|🛫|✅|#|\^|!p[1-4]|@\d)|\s*$)/iu);
  if (rc) { recurrence = rc[1]!.trim().toLowerCase(); rest = rest.replace(rc[0], " "); }
  const tags = [...rest.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)].map((m) => m[1]!).filter((t) => t !== "project/");
  const title = rest.replace(/(?:^|\s)#[\p{L}\p{N}_/-]+/gu, " ").replace(/\s+/g, " ").trim();
  return { title: title || "(untitled)", priority, dueDate, dueTime, tags, recurrence, doneDate, anchor };
}
function collectVaultTasks(content: string): ParsedVaultTask[] {
  const { bodyStart } = fmParse(content);
  const lines = content.split("\n");
  const out: ParsedVaultTask[] = [];
  const stack: { indent: number; index: number }[] = [];
  let inFence = false;
  for (let i = bodyStart; i < lines.length; i++) {
    const line = lines[i]!;
    if (FENCE_RE.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = line.match(TASK_LINE_RE);
    if (!m) {
      if (line.trim() !== "" && !/^\s/.test(line)) stack.length = 0;
      continue;
    }
    const indent = indentWidth(m[1]!);
    while (stack.length && stack[stack.length - 1]!.indent >= indent) stack.pop();
    out.push({ ...parseVaultTaskText(m[4]!), status: statusFromChar(m[3]!), indent,
      parentIndex: stack.length ? stack[stack.length - 1]!.index : null });
    stack.push({ indent, index: out.length - 1 });
  }
  return out;
}
const strOrNull = (v: unknown) => typeof v === "string" && v ? v : null;

/** Import Markdown vault files (server migration / sync pull). Merges by anchor/path: line/section fields are the file's truth, absent records are never deleted (partial files are safe), conflict copies import as notes only. */
export function importVaultFiles(files: { path: string; content: string }[]): { tasks: number; notes: number; projects: number; conflicts: string[] } {
  const st = load(); let tasks = 0, notes = 0, projects = 0; const conflicts: string[] = [];
  const pendingParent: { task: LocalTask; anchor: string }[] = [];
  for (const f of files) {
    if (isConflictPath(f.path)) { // a conflict copy is evidence, not a project/task source
      if (!st.notes.some((n) => n.path === f.path)) {
        const title = f.content.match(/^#\s+(.+)$/m)?.[1]?.trim() || `Conflict copy: ${f.path}`;
        st.notes.push({ id: uid("note-"), title, path: f.path, content: f.content, updatedAt: new Date().toISOString() }); notes++;
      }
      continue;
    }
    if (!f.path.endsWith(".md")) continue;
    if (tombstoneFor("note", { path: f.path }) || tombstoneFor("project", { path: f.path })) continue; // deleted here; don't resurrect
    const projMatch = f.path.match(/^projects\/([^/]+)\.md$/);
    const isInbox = f.path === "inbox.md";
    const fm = fmParse(f.content);
    const sidecar = parseSidecar(f.content);
    const h1 = f.content.split("\n").slice(fm.bodyStart).find((l) => /^#\s+\S/.test(l))?.replace(/^#\s+/, "").trim();
    let proj: LocalProject | null = null;
    if (projMatch) {
      projects++;
      const slug = projMatch[1]!;
      const fmArea = parseProjectArea(fm.values.get("area"));
      const title = fm.values.get("project")?.trim() || h1 || fm.values.get("title")?.trim() || slug;
      const existed = st.projects.some((x) => x.slug === slug);
      proj = ensureProject(title, fmArea ?? inferProjectArea(title, slug), slug);
      if ((fm.values.get("project")?.trim() || h1 || fm.values.get("title")?.trim()) && proj.title !== title) {
        proj.title = title; proj.titleUpdatedAt = new Date().toISOString();
      }
      // Frontmatter area is the file's truth; a missing one never resets a
      // section chosen on this device.
      if (fmArea) proj.area = fmArea;
      if (sidecar?.project) {
        const sp = sidecar.project;
        if (!existed && typeof sp.id === "string" && !st.projects.some((x) => x !== proj && x.id === sp.id)) proj.id = sp.id;
        if (!existed && typeof sp.createdAt === "string") proj.createdAt = sp.createdAt;
        // Project follow-up: newer stamp wins, so a stale file neither
        // reverts a reset nor resurrects a cleared follow-up.
        const spStamp = typeof sp.followUpUpdatedAt === "string" ? sp.followUpUpdatedAt
          : normalizeFollowUp(sp.followUp)?.updatedAt ?? "";
        if (spStamp && spStamp >= followUpStamp(proj)) {
          proj.followUp = normalizeFollowUp(sp.followUp);
          proj.followUpUpdatedAt = spStamp;
        }
        for (const k of ["areaUpdatedAt", "workInfoUpdatedAt", "titleUpdatedAt", "locationUpdatedAt"] as const)
          // Fresh import: the sidecar stamp is the truth (ensureProject
          // just stamped "now", which would churn every round-trip).
          if (typeof sp[k] === "string" && (!existed || !proj[k] || (sp[k] as string) > proj[k]!)) proj[k] = sp[k] as string;
      }
      // Work type / Quote No: frontmatter wins, legacy Systems/References read until saved.
      const legacySection = (heading: string) => {
        const parts: string[] = [];
        for (const line of sectionLines(f.content, heading, false)) {
          if (!line.trim() || /^#{1,2}\s/.test(line)) continue;
          const body = (line.match(/^\s*[-*+]\s+(.*\S)\s*$/)?.[1] ?? line).trim();
          if (body && !parts.includes(body)) parts.push(body);
        }
        return parts.length ? parts.join(" · ") : null;
      };
      const nextWt = fm.values.get("work_type")?.trim() || legacySection("Systems");
      const nextQn = fm.values.get("quote_no")?.trim() || legacySection("References");
      if (nextWt) proj.workType = nextWt;
      if (nextQn) proj.quoteNo = nextQn;
      // ## Location lines -> project location (merge, never silently clear).
      let inLoc = false;
      for (const line of f.content.split("\n")) {
        if (/^#{1,6}\s*(?:📍\s*)?Locations?\s*:?\s*$/i.test(line)) { inLoc = true; continue; }
        if (/^#{1,2}\s/.test(line)) { inLoc = false; continue; }
        if (!inLoc || !line.trim()) continue;
        const body = (line.match(/^\s*[-*+]\s+(.*\S)\s*$/)?.[1] ?? line.replace(/^#{3,6}\s*/, "")).trim();
        const link = body.match(/^\[(.*)\]\((https?:\/\/[^)\s]+)\)$/);
        if (link) absorbLocation(proj, [link[1] === "Open in Maps" ? "" : link[1]!, link[2]!]);
        else absorbLocation(proj, [body]);
      }
      // ## People lines -> project info (phone is the first · segment).
      for (const line of sectionLines(f.content, "People", true)) {
        const parsed = parsePersonLine(line);
        if (!parsed) continue;
        for (const loc of parsed.legacyLocations) absorbLocation(proj, [loc]);
        const at = proj.people.findIndex((x) => x.id === parsed.person.id);
        const sidecarStamp = isObj(sidecar?.project?.peopleUpdatedAt)
          ? (sidecar!.project!.peopleUpdatedAt as Record<string, unknown>)[parsed.person.id] : undefined;
        const keptStamp = [at >= 0 ? proj.people[at]!.updatedAt : null,
          typeof sidecarStamp === "string" ? sidecarStamp : null].filter(Boolean).sort().pop() ?? null;
        parsed.person.updatedAt = keptStamp;
        if (at >= 0) proj.people[at] = parsed.person; else proj.people.push(parsed.person);
      }
      // ## Ideas / ## Visit reports -> structured records, ids preserved.
      for (const line of sectionLines(f.content, "Ideas", true)) {
        const idea = parseIdeaLine(line);
        if (!idea || tombstoneFor("idea", { id: idea.id })) continue;
        const at = proj.ideas.findIndex((x) => x.id === idea.id);
        if (at >= 0) proj.ideas[at] = idea; else proj.ideas.push(idea);
      }
      for (const line of sectionLines(f.content, "Updates", true)) {
        const upd = parseUpdateLine(line);
        if (!upd || tombstoneFor("update", { id: upd.id }, upd.updatedAt ?? undefined)) continue;
        const at = proj.updates.findIndex((x) => x.id === upd.id);
        // File is truth, but a stale file must not revert a newer local edit.
        if (at >= 0) { if (!proj.updates[at]!.updatedAt || (upd.updatedAt ?? "") >= proj.updates[at]!.updatedAt!) proj.updates[at] = upd; }
        else proj.updates.push(upd);
      }
      for (const visit of parseVisitLines(sectionLines(f.content, "Visit reports", false))) {
        if (tombstoneFor("visit", { id: visit.id })) continue;
        const at = proj.visits.findIndex((x) => x.id === visit.id);
        if (at >= 0) proj.visits[at] = visit; else proj.visits.push(visit);
      }
      // Freeform/unknown note text: replace when the file carries some,
      // keep the local copy when it carries none (partial-file safety).
      const extra = extractNoteExtra(f.content, proj.title);
      if (extra) proj.noteExtra = extra;
      const fmExtra = fm.extra.filter((x) =>
        !/^\s*[A-Za-z0-9_-]*(quotation|ajquote)[A-Za-z0-9_-]*\s*:/i.test(x));
      if (fmExtra.length) proj.noteFrontmatterExtra = fmExtra;
    }
    // Non-project notes keep their full Markdown; inbox is managed state.
    let note: LocalNote | null = null;
    if (!projMatch && !isInbox) {
      const title = h1 || f.path.split("/").pop()!.replace(/\.md$/, "");
      note = st.notes.find((n) => n.path === f.path) ?? null;
      if (note) { if (note.content !== f.content) conflicts.push(f.path); note.content = f.content; note.title = title; note.updatedAt = new Date().toISOString(); }
      else { note = { id: uid("note-"), title, path: f.path, content: f.content, updatedAt: new Date().toISOString() }; st.notes.push(note); notes++; }
    }
    if (isInbox) {
      const extra = extractNoteExtra(f.content, "Inbox");
      if (extra) (st.vaultExtra ??= {})["inbox.md"] = extra;
    }
    // Tasks: every status char, #inquiry kind, indent parent, sidecar extras.
    const parsedTasks = collectVaultTasks(f.content);
    const byIndex: (LocalTask | null)[] = [];
    for (const pt of parsedTasks) {
      if (pt.anchor && tombstoneFor("task", { anchor: pt.anchor })) { byIndex.push(null); continue; }
      const existing = pt.anchor ? st.tasks.find((t) => t.anchor === pt.anchor) : undefined;
      const extra = pt.anchor ? sidecar?.tasks[pt.anchor] : undefined;
      const projectTag = pt.tags.find((t) => t.startsWith("project/"))?.slice("project/".length);
      const taskProj = proj ?? (projectTag ? ensureProject(projectTag, inferProjectArea(projectTag), slugify(projectTag)) : null);
      const kind = pt.tags.includes("inquiry") ? "inquiry" as const : existing?.kind ?? "task" as const;
      const status = pt.status === "ready" && extra?.status === "backlog" ? "backlog" as const : pt.status;
      const now = new Date().toISOString();
      const t: LocalTask = existing ?? {
        id: typeof extra?.id === "string" && !st.tasks.some((x) => x.id === extra.id) ? extra.id : uid("task-"),
        title: pt.title, status, priority: pt.priority, dueDate: pt.dueDate, dueTime: pt.dueTime,
        tags: [], rolloverCount: 0, remarks: [], pinned: false, progress: 0, snoozedUntil: null,
        recurrence: pt.recurrence, kind, inquiryPersonId: null, inquiryContact: null, inquiryRole: null,
        inquiryPhone: null, inquiryLocation: null, inquiryLocationUrl: null, inquiryAnswer: null,
        inquiryAnsweredAt: null, followUp: null, followUpUpdatedAt: null,
        topic: null, topicUpdatedAt: null, anchor: pt.anchor ?? "oc-" + uid().slice(0, 8), noteId: null,
        projectId: null, parentTaskId: null, completedAt: null, projectTitle: null, projectSlug: null,
        notePath: null, createdAt: typeof extra?.createdAt === "string" ? extra.createdAt : now, updatedAt: now,
      };
      if (existing && (existing.title !== pt.title || existing.status !== status)) conflicts.push(existing.title);
      t.title = pt.title; t.status = status; t.priority = pt.priority;
      t.dueDate = pt.dueDate; t.dueTime = pt.dueTime; t.recurrence = pt.recurrence; t.kind = kind;
      t.tags = [...new Set([...pt.tags, ...(Array.isArray(extra?.projectTags) ? extra.projectTags.filter((x): x is string => typeof x === "string") : [])])];
      t.projectId = taskProj?.id ?? null;
      t.projectTitle = taskProj?.title ?? null;
      t.projectSlug = taskProj?.slug ?? null;
      t.noteId = note?.id ?? null;
      t.notePath = f.path;
      t.completedAt = status === "done"
        ? strOrNull(extra?.completedAt) ?? (existing?.status === "done" && existing.completedAt ? existing.completedAt
          : pt.doneDate ? `${pt.doneDate}T12:00:00.000Z` : now)
        : null;
      if (extra) { // sidecar present for this anchor: it is the extras truth
        t.progress = typeof extra.progress === "number" ? extra.progress : status === "done" ? 100 : 0;
        t.pinned = extra.pinned === true;
        t.snoozedUntil = strOrNull(extra.snoozedUntil);
        t.rolloverCount = typeof extra.rolloverCount === "number" ? extra.rolloverCount : 0;
        t.remarks = Array.isArray(extra.remarks)
          ? extra.remarks.filter((r): r is LocalTask["remarks"][number] => isObj(r) && typeof r.at === "string" && typeof r.text === "string")
              .map((r) => ({ at: r.at, text: r.text, source: typeof r.source === "string" ? r.source : "user" }))
          : [];
        t.inquiryPersonId = strOrNull(extra.inquiryPersonId);
        t.inquiryAnswer = strOrNull(extra.inquiryAnswer);
        t.inquiryAnsweredAt = strOrNull(extra.inquiryAnsweredAt);
        t.inquiryContact = strOrNull(extra.inquiryContact);
        t.inquiryRole = strOrNull(extra.inquiryRole);
        t.inquiryPhone = strOrNull(extra.inquiryPhone);
        t.inquiryLocation = strOrNull(extra.inquiryLocation);
        t.inquiryLocationUrl = strOrNull(extra.inquiryLocationUrl);
        // Follow-up by stamp (not unconditional sidecar truth): a stale
        // file must not revert a reset or resurrect a cleared follow-up.
        const fuStamp = typeof extra.followUpUpdatedAt === "string" ? extra.followUpUpdatedAt
          : normalizeFollowUp(extra.followUp)?.updatedAt ?? "";
        if (fuStamp && fuStamp >= followUpStamp(t)) {
          t.followUp = normalizeFollowUp(extra.followUp);
          t.followUpUpdatedAt = fuStamp;
        }
        // Topic by stamp too (clear tombstone included): a stale file
        // must not revert a newer topic edit or resurrect a cleared one.
        const tpStamp = typeof extra.topicUpdatedAt === "string" ? extra.topicUpdatedAt
          : normalizeTopic(extra.topic)?.updatedAt ?? "";
        if (tpStamp && tpStamp >= topicStamp(t)) {
          t.topic = normalizeTopic(extra.topic);
          t.topicUpdatedAt = tpStamp;
        } else if (!tpStamp && extra.topic && !t.topic && !topicStamp(t)) {
          t.topic = normalizeTopic(extra.topic); // unstamped legacy sidecar fills a gap only
          t.topicUpdatedAt = t.topic?.updatedAt || null;
        }
      } else if (status === "done") t.progress = 100;
      else if (t.progress === 100) t.progress = 0;
      // Parent: indent in this file wins; an indented line with no parent
      // in the file keeps the known parent; sidecar parentAnchor is the
      // cross-file fallback (resolved after all files are read).
      const parent = pt.parentIndex !== null ? byIndex[pt.parentIndex] : null;
      if (parent) t.parentTaskId = parent.id;
      else if (pt.indent > 0 && existing?.parentTaskId) { /* keep */ }
      else if (typeof extra?.parentAnchor === "string") pendingParent.push({ task: t, anchor: extra.parentAnchor });
      else t.parentTaskId = null;
      // The visible line status wins over a stale sidecar label (a
      // waiting_* label under a blocked line is consistent and kept).
      // No done automation on import: the file already records history.
      syncTopicLabelToStatus(t, now);
      t.updatedAt = now;
      if (!existing) { st.tasks.push(t); tasks++; }
      byIndex.push(t);
    }
    if (proj) for (const v of proj.visits) { // follow-up task link/open state
      const ft = v.followUpTaskAnchor ? st.tasks.find((x) => x.anchor === v.followUpTaskAnchor) : undefined;
      v.followUpTaskId = ft?.id ?? null;
      v.followUpOpen = v.followUp ? !(ft && ft.status === "done") : null;
    }
  }
  for (const { task, anchor } of pendingParent) {
    const parent = st.tasks.find((x) => x.anchor === anchor);
    task.parentTaskId = parent && parent.id !== task.id ? parent.id : null;
  }
  save(); return { tasks, notes, projects, conflicts };
}

/* ---------------- habits ---------------- */
function habitView(h: LocalHabit): Habit {
  const t = today(); const target = h.config.dailyTarget ?? (h.template ? TEMPLATE_DEFAULTS[h.template].config.dailyTarget ?? 1 : 1);
  const last7 = Array.from({ length: 7 }, (_, i) => { const d = addDays(t, i - 6); const v = h.days[d] ?? 0; return { date: d, done: v >= target, value: v }; });
  let streak = 0; for (let i = 0; ; i++) { const d = addDays(t, -i); if ((h.days[d] ?? 0) >= target) streak++; else if (i > 0) break; else if ((h.days[d] ?? 0) < target) continue; if (i > 365) break; }
  const todayValue = h.days[t] ?? 0;
  const view: Habit = { id: h.id, name: h.name, doneToday: todayValue >= target, streak, totalDays: Object.values(h.days).filter((v) => v >= target).length,
    last7, template: h.template, config: h.config, area: parseProjectArea(h.config.area) ?? undefined, unit: h.config.unit ?? null, dailyTarget: target, todayValue,
    totalValue: Object.values(h.days).reduce((a, b) => a + b, 0),
    progressPct: h.config.totalPages ? Math.min(100, Math.round((Object.values(h.days).reduce((a, b) => a + b, 0) / h.config.totalPages) * 100)) : null, prayer: null };
  if (h.template === "prayer") view.prayer = prayerState(h);
  return view;
}
function prayerState(h: LocalHabit) {
  const t = today(); const { lat, lng } = h.config;
  const isFriday = new Date(t + "T12:00:00").getDay() === 5;
  if (lat == null || lng == null) return { needsLocation: true, date: t, isFriday, locationLabel: h.config.locationLabel ?? null, method: h.config.method ?? "umm-al-qura", asrSchool: h.config.asrSchool ?? "shafii", sunrise: null, times: [], nextPrayer: null, unmarkedAfterIsha: false, unmarked: [], qada: [], qadaTotal: 0 };
  const times = prayerTimes(t, lat, lng, tzOffsetHours(tz() || "Asia/Riyadh", t), (h.config.method as never) ?? "umm-al-qura", h.config.asrSchool ?? "shafii");
  const prayed = h.prayers[t] ?? {};
  const now = new Date(); const nowHM = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const list = PRAYER_KEYS.map((k) => ({ key: k, label: k === "dhuhr" && isFriday ? "Jumu'ah" : PRAYER_LABELS[k], time: times[k], at: times[k] ? `${t}T${times[k]}:00` : null,
    prayed: !!prayed[k], reminder: h.config.reminders?.[k] !== false, silent: !!h.config.silent?.[k] }));
  const next = list.find((x) => x.time && x.time > nowHM);
  const isha = times.isha; const afterIsha = !!isha && nowHM > isha;
  const unmarked = afterIsha ? PRAYER_KEYS.filter((k) => !prayed[k]) : [];
  const qada = PRAYER_KEYS.map((k) => {
    let missed = 0;
    for (const [d, p] of Object.entries(h.prayers)) if (d < t && !p[k]) missed++;
    return { key: k, label: PRAYER_LABELS[k], count: Math.max(0, missed - (h.qadaCleared[k] ?? 0)) };
  }).filter((q) => q.count > 0);
  return { needsLocation: false, date: t, isFriday, locationLabel: h.config.locationLabel ?? null, method: h.config.method ?? "umm-al-qura",
    asrSchool: h.config.asrSchool ?? "shafii", sunrise: times.sunrise, times: list,
    nextPrayer: next ? { key: next.key, label: next.label, time: next.time! } : null,
    unmarkedAfterIsha: afterIsha && unmarked.length > 0, unmarked, qada, qadaTotal: qada.reduce((a, q) => a + q.count, 0) };
}
const habitsPayload = () => ({ habits: load().habits.map(habitView), templates: HABIT_TEMPLATES, cities: PRESET_CITIES });

/* ---------------- settings / prefs ---------------- */
const SETTING_DEFS: { key: string; label: string; help: string; type: SettingsPage["groups"][0]["items"][0]["type"]; def: string; options?: { value: string; label: string }[] }[] = [
  { key: "NAME", label: "Your name", help: "Used to greet you in the app.", type: "text", def: "" },
  { key: "TIMEZONE", label: "Time zone", help: "Decides what “today” is on this device.", type: "timezone", def: "Asia/Riyadh" },
  { key: "QUIET_HOURS", label: "Quiet hours", help: "No reminders in this window; they wait until it ends.", type: "quiet-hours", def: "23:00-07:00" },
  { key: "NAG_INTERVAL_MINUTES", label: "Remind me every", help: "How often an overdue task nags again.", type: "minutes", def: "30" },
  { key: "workWindowEnabled", label: "Work window", help: "Work-area items only surface inside this window; Personal and prayer are never held back.", type: "select", def: "on", options: [{ value: "on", label: "On" }, { value: "off", label: "Off" }] },
  { key: "workStart", label: "Work starts", help: "Start of the work window.", type: "time", def: "08:00" },
  { key: "workEnd", label: "Work ends", help: "End of the work window.", type: "time", def: "17:00" },
  { key: "workDays", label: "Work days", help: "Days the work window applies.", type: "weekdays", def: "sat,sun,mon,tue,wed,thu" },
  // Date contract (server parity): a YYYY-MM-DD day off, or "" for none.
  { key: "workTodayOff", label: "Day off (date)", help: "One date with no work window — a holiday or a day off (YYYY-MM-DD, blank for none). Clears itself after that date.", type: "text", def: "" },
];
function settingsPage(): SettingsPage {
  const st = load();
  const workSettings = workWindowToSettings(normalizeWorkWindow(st.prefs.workWindow, today()), today());
  return { groups: [{ id: "standalone", title: "On this device", items: SETTING_DEFS.map((d) => ({ key: d.key, label: d.label, help: d.help, type: d.type, options: d.options, value: workSettings[d.key] ?? st.settings[d.key] ?? d.def, source: "app" as const, restart: false, pending: false })) }],
    timezones: typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : ["Asia/Riyadh", "UTC"], canRestart: false };
}

/* ---------------- AI (Ollama-compatible endpoint, optional) ---------------- */
export const AI_TIMEOUT_MS = 30_000;
/** Accept what people actually paste: bare host:port, trailing /v1, or the full completions URL. */
export function normalizeAiBaseUrl(raw: string): string {
  let s = raw.trim();
  if (!s) throw new ApiError(400, { reason: "invalid-url", message: "Add the AI endpoint address first (for example http://192.168.1.10:11434)." });
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `http://${s}`;
  let u: URL;
  try { u = new URL(s); } catch { throw new ApiError(400, { reason: "invalid-url", message: `“${raw.trim()}” isn't a valid AI endpoint address. Use something like http://192.168.1.10:11434.` }); }
  if (u.protocol !== "http:" && u.protocol !== "https:")
    throw new ApiError(400, { reason: "invalid-url", message: "The AI endpoint address must start with http:// or https://." });
  u.search = ""; u.hash = "";
  u.pathname = u.pathname.replace(/\/+$/, "").replace(/\/(v1\/chat\/completions|v1|api\/chat|api)$/i, "");
  return u.toString().replace(/\/+$/, "");
}
async function aiChat(prompt: string): Promise<string> {
  const { baseUrl, model, apiKey } = load().ai;
  if (!baseUrl || !model) throw new ApiError(503, { reason: "disabled", message: "No AI endpoint set. Add an Ollama/LM Studio address in Settings → Standalone → AI, or keep using the built-in quick-add parser (no AI needed)." });
  const base = normalizeAiBaseUrl(baseUrl);
  let res: Response;
  try {
    res = await fetch(`${base}/v1/chat/completions`, { method: "POST",
      headers: { "content-type": "application/json", ...(apiKey && { authorization: `Bearer ${apiKey}` }) },
      body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }], stream: false }),
      signal: AbortSignal.timeout(AI_TIMEOUT_MS) });
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    if (name === "TimeoutError" || name === "AbortError")
      throw new ApiError(503, { reason: "timeout", message: `The AI endpoint at ${base} didn't answer within ${AI_TIMEOUT_MS / 1000}s. The model may still be loading — try again, or pick a smaller model.` });
    throw new ApiError(503, { reason: "network", message: `Couldn't reach the AI endpoint at ${base}. Is Ollama/LM Studio running and reachable from this device?` });
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    const hint = detail.replace(/\s+/g, " ").slice(0, 160);
    if (res.status === 401 || res.status === 403)
      throw new ApiError(503, { reason: "auth", message: `The AI endpoint rejected the API key (${res.status}). Check the key in Settings → Standalone → AI.` });
    if (res.status === 404)
      throw new ApiError(503, { reason: "not-found", message: `The AI endpoint answered 404. Check the address (${base}) and that the model “${model}” is pulled/loaded there.` });
    if (res.status === 429)
      throw new ApiError(503, { reason: "rate-limited", message: "The AI endpoint is rate-limiting requests (429). Wait a moment and try again." });
    if (res.status >= 500)
      throw new ApiError(503, { reason: "upstream", message: `The AI endpoint failed (${res.status})${hint ? `: ${hint}` : ""}. Check the model “${model}” is loaded there.` });
    throw new ApiError(503, { reason: "upstream", message: `The AI endpoint answered ${res.status}${hint ? `: ${hint}` : ""}.` });
  }
  let j: { choices?: { message?: { content?: unknown } }[]; error?: { message?: string } };
  try { j = await res.json() as typeof j; }
  catch { throw new ApiError(502, { reason: "invalid-response", message: `The AI endpoint at ${base} didn't return JSON. Check it's an OpenAI-compatible (Ollama/LM Studio) address.` }); }
  if (j.error?.message) throw new ApiError(502, { reason: "upstream", message: `The AI endpoint reported: ${String(j.error.message).slice(0, 200)}` });
  const content = j.choices?.[0]?.message?.content;
  const text = typeof content === "string" ? content
    : Array.isArray(content) ? content.map((p) => (p as { text?: string })?.text ?? "").join("") : "";
  if (!text.trim())
    throw new ApiError(502, { reason: "empty", message: `The AI model “${model}” returned an empty answer. Try again, or check the model is loaded at ${base}.` });
  return text;
}

/* ---------------- validation (PATCH whitelists, server parity) ---------------- */
const bad = (message: string) => new ApiError(400, { message });
export const isRealDate = (s: unknown): s is string => {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T12:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
export const isRealTime = (s: unknown): s is string => typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const TASK_STATUSES = ["backlog", "ready", "in_progress", "blocked", "done", "cancelled"];
function whitelist(b: Body, allowed: string[], what: string): Record<string, unknown> {
  if (!b || typeof b !== "object" || Array.isArray(b)) throw bad(`Send a JSON object to update the ${what}.`);
  const keys = Object.keys(b);
  const unknown = keys.filter((k) => !allowed.includes(k));
  if (unknown.length) throw bad(`Can't update ${unknown.join(", ")} on a ${what}. Allowed: ${allowed.join(", ")}.`);
  if (!keys.length) throw bad(`Nothing to update on the ${what} — the patch was empty.`);
  return b;
}
const optText = (v: unknown, field: string, max: number, nullable = true): string | null => {
  if (v === null && nullable) return null;
  if (typeof v !== "string" || v.trim().length > max) throw bad(`${field} must be text of at most ${max} characters${nullable ? " or null" : ""}.`);
  return v.trim();
};
function validateTaskPatch(b: Body): Partial<LocalTask> {
  const p = whitelist(b, ["status", "title", "priority", "dueDate", "dueTime", "pinned", "kind", "inquiryPersonId", "inquiryContact", "inquiryRole", "inquiryPhone", "inquiryLocation", "inquiryAnswer"], "task");
  const out: Partial<LocalTask> = {};
  if ("status" in p) { if (!TASK_STATUSES.includes(String(p.status))) throw bad(`status must be one of: ${TASK_STATUSES.join(", ")}.`); out.status = p.status as LocalTask["status"]; }
  if ("title" in p) { const title = optText(p.title, "title", 2000, false)?.replace(/\s+/g, " "); if (!title) throw bad("Add a task title — it can't be blank."); out.title = title; }
  if ("priority" in p) { if (!Number.isInteger(p.priority) || (p.priority as number) < 1 || (p.priority as number) > 4) throw bad("priority must be a whole number from 1 (highest) to 4."); out.priority = p.priority as number; }
  if ("dueDate" in p) { if (p.dueDate !== null && !isRealDate(p.dueDate)) throw bad("dueDate must be a real calendar date (YYYY-MM-DD) or null."); out.dueDate = p.dueDate as string | null; }
  if ("dueTime" in p) { if (p.dueTime !== null && !isRealTime(p.dueTime)) throw bad("dueTime must be HH:mm (24h) or null."); out.dueTime = p.dueTime as string | null; }
  if ("pinned" in p) { if (typeof p.pinned !== "boolean") throw bad("pinned must be true or false."); out.pinned = p.pinned; }
  if ("kind" in p) { if (p.kind !== "task" && p.kind !== "inquiry") throw bad("kind must be task or inquiry."); out.kind = p.kind; }
  if ("inquiryPersonId" in p) out.inquiryPersonId = optText(p.inquiryPersonId, "inquiryPersonId", 80) || null;
  for (const [k, max] of [["inquiryContact", 120], ["inquiryRole", 60], ["inquiryPhone", 40], ["inquiryLocation", 200], ["inquiryAnswer", 4000]] as const)
    if (k in p) out[k] = optText(p[k], k, max) || null;
  return out;
}
function validateIdeaPatch(b: Body): Partial<ProjectIdea> {
  const p = whitelist(b, ["text", "topic", "pinned"], "idea"); const out: Partial<ProjectIdea> = {};
  if ("text" in p) { const text = optText(p.text, "text", 2000, false); if (!text) throw bad("Idea text can't be blank."); out.text = text; }
  if ("topic" in p) out.topic = optText(p.topic, "topic", 60) || null;
  if ("pinned" in p) { if (typeof p.pinned !== "boolean") throw bad("pinned must be true or false."); out.pinned = p.pinned; }
  return out;
}
function validateUpdatePatch(b: Body): { text: string } {
  const p = whitelist(b, ["text"], "update");
  const text = "text" in p ? cleanUpdateText(optText(p.text, "text", 2000, false) ?? "") : "";
  if (!text) throw bad("Write the update first, then add it.");
  return { text };
}
function validatePersonPatch(b: Body): Partial<ProjectPerson> & { location?: string | null } {
  const p = whitelist(b, ["name", "role", "phone", "location"], "person"); const out: Partial<ProjectPerson> & { location?: string | null } = {};
  if ("location" in p) out.location = optText(p.location, "location", 200) || null;
  if ("name" in p) { const name = optText(p.name, "name", 120, false); if (!name) throw bad("Add the person's name first."); out.name = name; }
  if ("role" in p) out.role = optText(p.role, "role", 60) || null;
  if ("phone" in p) out.phone = optText(p.phone, "phone", 40) || null;
  return out;
}
function validateVisitPatch(b: Body): Partial<ProjectVisit> {
  const p = whitelist(b, ["date", "site", "who", "purpose", "comments", "followUp", "followUpDue"], "visit");
  const out: Partial<ProjectVisit> = {};
  if ("date" in p) { if (!isRealDate(p.date)) throw bad("date must be a real calendar date (YYYY-MM-DD)."); out.date = p.date; }
  if ("site" in p) { const site = optText(p.site, "site", 200, false); if (!site) throw bad("site can't be blank."); out.site = site; }
  for (const k of ["who", "purpose", "followUp"] as const) if (k in p) out[k] = optText(p[k], k, k === "who" ? 200 : 500);
  if ("comments" in p) out.comments = optText(p.comments, "comments", 4000);
  if ("followUpDue" in p) { if (p.followUpDue !== null && !isRealDate(p.followUpDue)) throw bad("followUpDue must be a real calendar date (YYYY-MM-DD) or null."); out.followUpDue = p.followUpDue as string | null; }
  return out;
}
type FollowUpHolder = { followUp?: FollowUp | null; followUpUpdatedAt?: string | null };
const followUpNextAt = (days: number) => `${addDays(today(), days)}T00:00:00.000Z`;
/** PUT body: {intervalDays} and/or {date}. Interval mode resets on update. */
function setFollowUp(holder: FollowUpHolder, b: Body): FollowUp {
  if (!b || typeof b !== "object" || Array.isArray(b)) throw bad("Send { intervalDays } or { date } to set a follow-up.");
  const unknown = Object.keys(b).filter((k) => !["intervalDays", "date"].includes(k));
  if (unknown.length) throw bad(`Can't set ${unknown.join(", ")} on a follow-up. Allowed: intervalDays, date.`);
  let intervalDays: number | null = null;
  if (b.intervalDays !== undefined && b.intervalDays !== null) {
    if (!Number.isInteger(b.intervalDays) || (b.intervalDays as number) < 1 || (b.intervalDays as number) > 3650)
      throw bad("intervalDays must be a whole number of days (1–3650).");
    intervalDays = b.intervalDays as number;
  }
  let date: string | null = null;
  if (b.date !== undefined && b.date !== null) {
    if (!isRealDate(b.date)) throw bad("date must be a real calendar date (YYYY-MM-DD).");
    date = b.date;
  }
  if (!intervalDays && !date) throw bad("Pick a follow-up interval in days or a follow-up date.");
  const now = new Date().toISOString();
  holder.followUp = { intervalDays, date,
    nextAt: date ? `${date}T00:00:00.000Z` : followUpNextAt(intervalDays!),
    lastUpdateAt: now, snoozedUntil: null, updatedAt: now };
  holder.followUpUpdatedAt = now;
  return holder.followUp;
}
function clearFollowUp(holder: FollowUpHolder) {
  const now = new Date().toISOString();
  holder.followUp = null; holder.followUpUpdatedAt = now; // tombstone stamp
}
function snoozeFollowUp(holder: FollowUpHolder, b: Body): FollowUp {
  if (!holder.followUp) throw bad("There's no follow-up to snooze — set one first.");
  const days = b?.days;
  if (!Number.isInteger(days) || (days as number) < 1 || (days as number) > 3650)
    throw bad("days must be a whole number of days (1–3650).");
  const now = new Date().toISOString();
  holder.followUp = { ...holder.followUp, snoozedUntil: followUpNextAt(days as number), updatedAt: now };
  holder.followUpUpdatedAt = now;
  return holder.followUp;
}
/** An update (remark / project update) resets an interval follow-up. */
function resetIntervalFollowUp(holder: FollowUpHolder) {
  const f = holder.followUp;
  if (!f?.intervalDays) return;
  const now = new Date().toISOString();
  holder.followUp = { ...f, lastUpdateAt: now, nextAt: followUpNextAt(f.intervalDays),
    snoozedUntil: null, updatedAt: now };
  holder.followUpUpdatedAt = now;
}

/* ---------------- work topics: label/status sync + automation ---------------- */
type TopicPatch = Partial<Pick<TopicMeta, "label" | "cost" | "material" | "supplier" | "dependsOnId">>;
function validateTopicPatch(b: Body, allowEmpty = false): TopicPatch {
  if (allowEmpty && b && typeof b === "object" && !Array.isArray(b) && !Object.keys(b).length) return {};
  const p = whitelist(b, ["label", "cost", "material", "supplier", "dependsOnId", "updatedAt"], "topic");
  const out: TopicPatch = {};
  if ("label" in p) {
    if (p.label === null) out.label = null;
    else if (typeof p.label === "string") {
      const raw = p.label.trim().toLowerCase().replace(/[\s-]+/g, "_");
      const label = raw === "todo" || raw === "ready" ? "not_started" : raw;
      if (!isTopicLabel(label))
        throw bad(`label must be one of: ${TOPIC_LABELS.join(", ")}, or null.`);
      out.label = label;
    } else throw bad("label must be text like waiting_client, or null.");
  }
  if ("cost" in p) {
    if (p.cost === null || p.cost === "") out.cost = null;
    else {
      const cost = typeof p.cost === "number" ? p.cost
        : typeof p.cost === "string" && p.cost.trim() ? Number(p.cost) : NaN;
      if (!Number.isFinite(cost) || cost < 0 || cost > 1_000_000_000)
        throw bad("cost must be a number of 0 or more, or null.");
      out.cost = Math.round(cost * 100) / 100;
    }
  }
  for (const k of ["material", "supplier"] as const)
    if (k in p) out[k] = optText(p[k], k, 500) || null;
  if ("dependsOnId" in p) out.dependsOnId = optText(p.dependsOnId, "dependsOnId", 120) || null;
  return out;
}
/** Dependency must be another topic task in the same project, acyclic. */
function validateDependency(task: LocalTask, dependsOnId: string | null) {
  if (!dependsOnId) return;
  if (dependsOnId === task.id) throw bad("A topic can't depend on itself.");
  const dep = load().tasks.find((x) => x.id === dependsOnId || x.anchor === dependsOnId);
  if (!dep) throw bad("That dependency no longer exists — pick another topic.");
  if (!task.projectId || dep.projectId !== task.projectId)
    throw bad("A topic can only depend on another topic in the same project.");
  const seen = new Set<string>([task.id]);
  let cur: LocalTask | undefined = dep;
  while (cur) {
    if (seen.has(cur.id)) throw bad("That dependency would make a loop — topics can't depend on each other in a circle.");
    seen.add(cur.id);
    const nextId: string | null = cur.topic?.dependsOnId ?? null;
    cur = nextId ? load().tasks.find((x) => x.id === nextId) : undefined;
  }
}
const stampTopic = (task: LocalTask, now: string) => {
  if (task.topic) task.topic = { ...task.topic, updatedAt: now };
  task.topicUpdatedAt = now;
};
function setDateFollowUp(holder: FollowUpHolder, date: string, now: string) {
  holder.followUp = { intervalDays: null, date, nextAt: `${date}T00:00:00.000Z`,
    lastUpdateAt: now, snoozedUntil: null, updatedAt: now };
  holder.followUpUpdatedAt = now;
}
/** Done automation (once per completion): project update log + label done,
 *  and dependents unblock — follow-up today, a remark, label reset. */
function onTaskDone(task: LocalTask, wasDone: boolean, now: string) {
  const st = load();
  if (task.topic && task.topic.label !== "done") { task.topic = { ...task.topic, label: "done" }; stampTopic(task, now); }
  if (wasDone) return;
  const proj = task.projectId ? st.projects.find((p) => p.id === task.projectId) : undefined;
  if (proj && task.topic) {
    const text = `Done: ${task.title}`;
    if (!(proj.updates ?? []).some((u) => u.text === text && u.date === today())) {
      (proj.updates ??= []).push({ id: uid("update-"), text, date: today(), updatedAt: now });
      resetIntervalFollowUp(proj);
    }
  }
  for (const dep of st.tasks) {
    if (dep.topic?.dependsOnId !== task.id || !open(dep)) continue;
    // Server parity: only a plain blocked label resets (waiting_* keeps
    // waiting), a follow-up dated today is set only when none exists
    // (due now, not at 09:00), and the remark always lands.
    if (dep.topic.label === "blocked") {
      dep.topic = { ...dep.topic, label: "not_started" }; stampTopic(dep, now);
      if (dep.status === "blocked") dep.status = "ready";
    }
    if (!dep.followUp) {
      setDateFollowUp(dep, today(), now);
      if (dep.followUp!.nextAt! > now) dep.followUp = { ...dep.followUp!, nextAt: now };
    }
    dep.remarks.push({ at: now, text: `Unblocked: ${task.title} done`, source: "system" });
    dep.updatedAt = now;
  }
}
/** Keep an existing topic label in step after a plain status change.
 *  Specific waiting_* labels survive a move to blocked; done/cancelled
 *  labels reset when the task reopens. */
function syncTopicLabelToStatus(task: LocalTask, now: string) {
  if (!task.topic) return;
  const label = task.topic.label;
  let next: TopicLabel | null = label;
  if (task.status === "done") next = "done";
  else if (task.status === "cancelled") next = label; // cancelled keeps its label
  else if (task.status === "blocked") next = label?.startsWith("waiting") ? label : "blocked";
  else if (task.status === "in_progress") next = "in_progress";
  else next = "not_started"; // ready/backlog
  if (next !== label) { task.topic = { ...task.topic, label: next }; stampTopic(task, now); }
}
/** Central status-change bookkeeping: completion stamps, label sync,
 *  done automation. Call after task.status has been changed. */
function afterStatusChange(task: LocalTask, prevStatus: TaskStatus, now = new Date().toISOString()) {
  if (task.status === "done") {
    task.completedAt = task.completedAt ?? now; task.progress = 100;
    onTaskDone(task, prevStatus === "done", now);
  } else {
    task.completedAt = null;
    if (prevStatus === "done" && task.progress === 100) task.progress = 0;
    syncTopicLabelToStatus(task, now);
  }
  task.updatedAt = now;
}
/** PUT /tasks/:id/topic core: partial merge, label drives status (and
 *  waiting_client gets a 3-day interval follow-up when it has none). */
function setTopic(task: LocalTask, patch: TopicPatch): TopicMeta | null {
  if ("dependsOnId" in patch) validateDependency(task, patch.dependsOnId ?? null);
  const now = new Date().toISOString();
  const prevStatus = task.status;
  // Server makeTopicMeta: defaults are not_started + nulls; a null
  // label beside a real value keeps the current label (whole-meta clear
  // is {label:null} alone, an all-null partial, or {topic:null} —
  // isTopicClearPatch, handled in the route).
  const { label: patchLabel, ...restPatch } = patch;
  const merged: TopicMeta = { label: patchLabel ?? task.topic?.label ?? "not_started",
    cost: task.topic?.cost ?? null, material: task.topic?.material ?? null,
    supplier: task.topic?.supplier ?? null, dependsOnId: task.topic?.dependsOnId ?? null,
    updatedAt: now, ...restPatch };
  if (merged.dependsOnId) { // store the canonical id, not an anchor alias
    const dep = load().tasks.find((x) => x.id === merged.dependsOnId || x.anchor === merged.dependsOnId);
    if (dep) merged.dependsOnId = dep.id;
  }
  task.topic = merged; task.topicUpdatedAt = now;
  const status = statusForTopicLabel(merged.label ?? "not_started", task.status);
  if (status !== task.status) {
    task.status = status;
    afterStatusChange(task, prevStatus, now);
  } else if (status === "done") onTaskDone(task, prevStatus === "done", now);
  if (patch.label === "waiting_client" && !task.followUp) {
    // 3-day interval follow-up (server parity), only when none exists.
    task.followUp = { intervalDays: 3, date: null,
      nextAt: new Date(Date.parse(now) + 3 * 86_400_000).toISOString(),
      lastUpdateAt: now, snoozedUntil: null, updatedAt: now };
    task.followUpUpdatedAt = now;
  }
  task.updatedAt = now;
  return task.topic;
}
function clearTopic(task: LocalTask) {
  const now = new Date().toISOString();
  task.topic = null; task.topicUpdatedAt = now; task.updatedAt = now;
}
/** Whole-meta clear contract (server parity): {label:null} alone clears,
 *  and so does an all-null partial ({label:null, cost:null, material:null,
 *  supplier:null, dependsOnId:null} — what the UI's clear sends). A null
 *  label beside a real value still merges (label kept), and clearing one
 *  non-label field alone ({cost:null}) only clears that field. */
const isTopicClearPatch = (patch: TopicPatch): boolean =>
  patch.label === null &&
  (["cost", "material", "supplier", "dependsOnId"] as const)
    .every((k) => !(k in patch) || patch[k] === null);
type LocalPlan = LocalState["plans"][string];
function validatePlanPatch(b: Body): Partial<LocalPlan> {
  const p = whitelist(b, ["startAt", "sessionMinutes", "triggerText", "firstStep", "stopNote", "parkedUntil", "parkReason"], "plan");
  const out: Partial<LocalPlan> = {};
  if ("startAt" in p) { if (p.startAt !== null && (typeof p.startAt !== "string" || Number.isNaN(Date.parse(p.startAt)))) throw bad("startAt must be an ISO date-time or null."); out.startAt = p.startAt as string | null; }
  if ("sessionMinutes" in p) { if (!Number.isInteger(p.sessionMinutes) || (p.sessionMinutes as number) < 1 || (p.sessionMinutes as number) > 480) throw bad("sessionMinutes must be a whole number of minutes (1–480)."); out.sessionMinutes = p.sessionMinutes as number; }
  for (const k of ["triggerText", "firstStep", "stopNote", "parkReason"] as const) if (k in p) out[k] = optText(p[k], k, 500);
  if ("parkedUntil" in p) { if (p.parkedUntil !== null && !isRealDate(p.parkedUntil) && Number.isNaN(Date.parse(String(p.parkedUntil)))) throw bad("parkedUntil must be a date (YYYY-MM-DD) or null."); out.parkedUntil = p.parkedUntil as string | null; }
  return out;
}

/** Legacy contact fields on a task become a person in its project info. */
function legacyToPerson(task: LocalTask) {
  const st = load();
  if (!(task.inquiryContact || task.inquiryRole || task.inquiryPhone || task.inquiryLocation)) return;
  const proj = st.projects.find((x) => x.id === task.projectId);
  if (!proj) return;
  const current = task.inquiryPersonId ? proj.people.find((x) => x.id === task.inquiryPersonId) : undefined;
  if (task.inquiryLocation) absorbLocation(proj, [task.inquiryLocation]);
  const fields = { name: task.inquiryContact ?? current?.name ?? task.inquiryRole ?? task.inquiryPhone ?? "Project contact",
    role: task.inquiryRole ?? current?.role ?? null, phone: task.inquiryPhone ?? current?.phone ?? null };
  if (current) { Object.assign(current, fields); current.updatedAt = new Date().toISOString(); }
  else { const person = { id: uid("person-"), ...fields, updatedAt: new Date().toISOString() }; proj.people.push(person); task.inquiryPersonId = person.id; }
  task.inquiryContact = task.inquiryRole = task.inquiryPhone = task.inquiryLocation = null;
}
function checkPerson(task: LocalTask, personId: string | null | undefined) {
  if (!personId) return;
  const proj = load().projects.find((x) => x.id === task.projectId);
  if (!proj) throw bad("Pick the project first — people live in the project info.");
  if (!proj.people.some((x) => x.id === personId)) throw bad("That person belongs to a different project. Pick someone from this project's info.");
}

/* ---------------- router ---------------- */
type Body = Record<string, unknown> | undefined;
export async function localReq<T>(method: string, rawPath: string, body?: unknown): Promise<T> {
  const st = load(); const b = (body ?? {}) as Body;
  const [path = "", qs] = rawPath.split("?"); const q = new URLSearchParams(qs ?? "");
  const seg = path.split("/").filter(Boolean).map(decodeURIComponent);
  const t = today();
  const done = <X,>(v: X): X => v;

  if (path === "/me") return done({ authenticated: true, mode: "standalone", username: st.prefs.name || null, hasUser: true }) as T;
  if (path === "/logout") { setStandaloneMode(false); return done({ ok: true }) as T; }
  if (path === "/prefs") return done({ ...st.prefs,
    workWindow: normalizeWorkWindow(st.prefs.workWindow, t) }) as T;
  if (path === "/settings" && method === "GET") return done(settingsPage()) as T;
  if (path === "/settings" && method === "PUT") {
    const now = new Date().toISOString();
    // Validate work* keys before mutating anything (no partial apply).
    const incoming = (b?.values ?? {}) as Record<string, string | null>;
    for (const k of ["workStart", "workEnd"] as const)
      if (incoming[k] != null && !isRealTime(incoming[k])) throw bad(`${k} must be HH:mm (24h).`);
    if (incoming.workDays != null && !parseWorkDays(incoming.workDays)) throw bad("workDays must list work days, e.g. sat,sun,mon,tue,wed,thu.");
    if (incoming.workWindowEnabled != null && parseBoolSetting(incoming.workWindowEnabled) === null)
      throw bad("workWindowEnabled must be on or off.");
    // workTodayOff is a date (YYYY-MM-DD) or "" — the UI saves exactly
    // that; a legacy boolean string is still read for old snapshots.
    if (incoming.workTodayOff != null && incoming.workTodayOff !== "" &&
        !isRealDate(incoming.workTodayOff) && parseBoolSetting(incoming.workTodayOff) === null)
      throw bad("workTodayOff must be a date like 2026-12-31, or blank for no day off.");
    st.settingsFieldUpdatedAt ??= {}; st.prefsFieldUpdatedAt ??= {};
    for (const [k, v] of Object.entries((b?.values ?? {}) as Record<string, string | null>)) {
      // The quotation login is device-only encrypted storage
      // (/quotation/settings); it must never land in synced settings.
      if (QUOTATION_SECRET_KEY.test(k)) continue;
      if (v == null) delete st.settings[k]; else st.settings[k] = v;
      st.settingsFieldUpdatedAt[k] = now; // explicit set/clear travels in snapshot merge
    }
    const values = (b?.values ?? {}) as Record<string, string | null>;
    if (["workWindowEnabled", "workStart", "workEnd", "workDays", "workTodayOff"].some((k) => k in values)) {
      const flat: Record<string, string> = {};
      for (const k of ["workWindowEnabled", "workStart", "workEnd", "workDays", "workTodayOff"] as const)
        if (values[k] != null) flat[k] = values[k]!;
      st.prefs.workWindow = workWindowFromSettings(flat, normalizeWorkWindow(st.prefs.workWindow, t), t);
      for (const k of ["workWindowEnabled", "workStart", "workEnd", "workDays", "workTodayOff"] as const)
        if (values[k] === null) st.prefs.workWindow = workWindowFromSettings(
          { [k]: workWindowToSettings(DEFAULT_WORK_WINDOW, t)[k]! }, st.prefs.workWindow, t);
      Object.assign(st.settings, workWindowToSettings(st.prefs.workWindow, t));
      st.prefsFieldUpdatedAt.workWindow = now;
    }
    if (st.settings.NAME != null) { st.prefs.name = st.settings.NAME; st.prefsFieldUpdatedAt.name = now; }
    else if (b?.values && "NAME" in (b.values as Record<string, unknown>)) {
      st.prefs.name = ""; st.prefsFieldUpdatedAt.name = now;
    }
    save(); return done({ ...settingsPage(), restart: [] }) as T;
  }
  if (path === "/reminders/pause") { const m = Number(b?.minutes ?? 0); st.prefs.pausedUntil = m > 0 ? new Date(Date.now() + m * 60000).toISOString() : null;
    (st.prefsFieldUpdatedAt ??= {}).pausedUntil = new Date().toISOString(); save(); return done({ pausedUntil: st.prefs.pausedUntil }) as T; }
  if (path === "/version" || path === "/version/check") return done({ version: "standalone", sha: null, builtAt: null, latest: null, updateAvailable: false, updateCommand: "" }) as T;
  if (path === "/system") return done({ version: { version: "standalone", sha: null, builtAt: null, latest: null, updateAvailable: false, updateCommand: "" }, updateCommand: "",
    telegram: { status: "optional-server", miniApp: false }, ai: { ask: !!(st.ai.baseUrl && st.ai.model), model: st.ai.model || null },
    counts: { tasks: st.tasks.filter(open).length, done: st.tasks.filter((x) => x.status === "done").length, notes: st.notes.length, projects: st.projects.length },
    backups: [], docker: false, updater: { available: false, busy: false, state: "idle", kind: null, startedAt: null, finishedAt: null, error: null, log: [] } }) as T;
  if (path === "/account") return done({ username: st.prefs.name || "On this device", hasUser: true, mainTokenSource: "none", tokens: [] }) as T;
  /* quotation (device-only login; never in LocalState/snapshot/vault) */
  if (path === "/quotation/settings" && method === "GET")
    return done(await getQuotationSettings()) as T;
  if (path === "/quotation/settings" && method === "PUT")
    return done(await putQuotationSettings(body)) as T;
  if (path === "/quotation/settings" && method === "DELETE")
    return done(deleteQuotationSettings()) as T;
  if (path === "/quotation/open" && method === "POST")
    return done(await openQuotation(body)) as T;

  /* views */
  const openTasks = () => st.tasks.filter(open).sort(byDue);
  const applyOrder = <X extends { id: string }>(scope: string, rows: X[]): X[] => {
    const saved = st.orders?.[scope]; if (!saved?.length) return rows;
    const pos = new Map(saved.map((id, i) => [id, i]));
    return rows.map((r, i) => ({ r, i, p: pos.get(r.id) }))
      .sort((a, b) => (a.p === undefined ? 1 : 0) - (b.p === undefined ? 1 : 0) || (a.p ?? 0) - (b.p ?? 0) || a.i - b.i)
      .map((x) => x.r);
  };
  if (path === "/today/board") {
    const due = openTasks().filter((x) => (x.dueDate && x.dueDate <= t) || followUpDue(x.followUp, t));
    return done({ date: t, dailyNotePath: `daily/${t}.md`, attention: applyOrder("today:attention", due).map(card),
      later: applyOrder("today:later", openTasks().filter((x) => !due.includes(x) && !(x.kind === "inquiry" && !x.dueDate))).slice(0, 20).map(card),
      pinned: applyOrder("today:pinned", openTasks().filter((x) => x.pinned)).map(card),
      done: st.tasks.filter((x) => x.kind !== "inquiry" && x.status === "done" && x.completedAt?.slice(0, 10) === t).map(card),
      counts: { open: openTasks().filter((x) => !(x.kind === "inquiry" && !x.dueDate)).length, done: st.tasks.filter((x) => x.status === "done" && x.kind !== "inquiry").length } }) as T;
  }
  if (path === "/dashboard/work" && method === "GET") {
    // Work dashboard aggregate — exact server shape/semantics
    // (packages/core tasks/views.ts workDashboard): one row per Work
    // project over top-level kind=task topics, stale is a project-level
    // boolean (open work, no activity for 7+ days), attention sort.
    const now = new Date(); const staleBefore = now.getTime() - 7 * 86_400_000;
    const round2 = (n: number) => Math.round(n * 100) / 100;
    const dueNow = (f: FollowUp | null | undefined, lastRemarkAt?: string | null) => {
      if (!f) return false;
      let base: number | null = null;
      if (f.intervalDays) {
        const last = Math.max(f.lastUpdateAt ? Date.parse(f.lastUpdateAt) : -Infinity,
          lastRemarkAt ? Date.parse(lastRemarkAt) : -Infinity);
        base = Number.isFinite(last) ? last + f.intervalDays * 86_400_000
          : f.nextAt ? Date.parse(f.nextAt) : null;
      } else if (f.nextAt) base = Date.parse(f.nextAt);
      if (base === null || Number.isNaN(base)) return false;
      const snoozed = f.snoozedUntil ? Date.parse(f.snoozedUntil) : null;
      return now.getTime() >= (snoozed !== null && !Number.isNaN(snoozed) ? Math.max(base, snoozed) : base);
    };
    const projects = st.projects
      .filter((p) => (p.area ?? inferProjectArea(p.title, p.slug)) === "work")
      .map((p) => {
        const mine = st.tasks.filter((x) => x.projectId === p.id && x.kind === "task" && !x.parentTaskId);
        const live = mine.filter((x) => x.status !== "cancelled");
        const openTs = live.filter(open);
        const labels = Object.fromEntries(TOPIC_LABELS.map((l) => [l, 0])) as Record<TopicLabel, number>;
        let waitingClient = 0, waitingMaterial = 0, blocked = 0, costTotal = 0;
        const activity: string[] = [p.createdAt];
        for (const x of live) {
          const meta = x.topic;
          if (meta) {
            if (meta.label) labels[meta.label]++;
            if (meta.cost !== null) costTotal += meta.cost;
            activity.push(meta.updatedAt);
            if (open(x)) {
              if (meta.label === "waiting_client") waitingClient++;
              else if (meta.label === "waiting_material") waitingMaterial++;
              else if (meta.label === "blocked") blocked++;
            }
          }
          activity.push(x.createdAt);
          if (x.completedAt) activity.push(x.completedAt);
          for (const r of x.remarks) activity.push(r.at);
        }
        let lastUpdateAt: string | null = null;
        for (const u of p.updates ?? []) {
          const at = u.updatedAt ?? (u.date ? `${u.date}T12:00:00.000Z` : null);
          if (at) { activity.push(at); if (!lastUpdateAt || at > lastUpdateAt) lastUpdateAt = at; }
        }
        const lastActivity = activity.filter((a) => a && !Number.isNaN(Date.parse(a))).sort().at(-1) ?? null;
        const followupsDue = openTs.filter((x) => dueNow(x.followUp, x.remarks.at(-1)?.at)).length +
          (dueNow(p.followUp, lastUpdateAt) ? 1 : 0);
        return { id: p.id, title: p.title, slug: p.slug,
          workType: p.workType ?? null, quoteNo: p.quoteNo ?? null, quoteNos: parseQuoteNos(p.quoteNo),
          total: live.length, open: openTs.length,
          done: live.filter((x) => x.status === "done").length,
          overdue: openTs.filter((x) => x.dueDate !== null && x.dueDate < t).length,
          waitingClient, waitingMaterial, waiting: waitingClient + waitingMaterial, blocked, labels,
          stale: openTs.length > 0 && (lastActivity === null || Date.parse(lastActivity) < staleBefore),
          lastActivity, followupsDue, costTotal: round2(costTotal) };
      });
    projects.sort((a, b) => Number(b.stale) - Number(a.stale) ||
      b.followupsDue - a.followupsDue || b.overdue - a.overdue || b.waiting - a.waiting ||
      (a.lastActivity ?? "").localeCompare(b.lastActivity ?? "") || a.title.localeCompare(b.title));
    const sum = (f: (p: typeof projects[number]) => number) => projects.reduce((n, p) => n + f(p), 0);
    return done({ date: t, generatedAt: now.toISOString(), projects, totals: {
      projects: projects.length, open: sum((p) => p.open), done: sum((p) => p.done),
      overdue: sum((p) => p.overdue), waitingClient: sum((p) => p.waitingClient),
      waitingMaterial: sum((p) => p.waitingMaterial), waiting: sum((p) => p.waiting),
      blocked: sum((p) => p.blocked), stale: projects.filter((p) => p.stale).length,
      followupsDue: sum((p) => p.followupsDue), costTotal: round2(sum((p) => p.costTotal)) } }) as T;
  }
  if (path === "/upcoming") { const days = Number(q.get("days") ?? 14);
    return done(Array.from({ length: days }, (_, i) => { const d = addDays(t, i); return { date: d, tasks: applyOrder(`upcoming:${d}`, openTasks().filter((x) => x.dueDate === d)).map(card) }; })) as T; }
  if (path === "/inquiries") {
    const all = st.tasks.filter((x) => x.kind === "inquiry" && !x.parentTaskId);
    const openI = all.filter(open).sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.priority - b.priority);
    const answered = all.filter((x) => x.status === "done").sort((a, b) => (b.inquiryAnsweredAt ?? b.completedAt ?? "").localeCompare(a.inquiryAnsweredAt ?? a.completedAt ?? ""));
    const groups = new Map<string, { projectTitle: string | null; projectSlug: string | null; projectArea: ProjectArea | null; open: ReturnType<typeof card>[]; answered: ReturnType<typeof card>[] }>();
    const put = (x: LocalTask, k: "open" | "answered") => { const key = x.projectSlug ?? "";
      if (!groups.has(key)) groups.set(key, { projectTitle: x.projectTitle, projectSlug: x.projectSlug, projectArea: st.projects.find((p) => p.slug === x.projectSlug)?.area ?? null, open: [], answered: [] });
      groups.get(key)![k].push(card(x)); };
    openI.forEach((x) => put(x, "open")); answered.forEach((x) => put(x, "answered"));
    return done({ groups: [...groups.values()].sort((a, b) =>
        (a.projectArea === "work" ? 0 : a.projectArea === "personal" ? 1 : 2) - (b.projectArea === "work" ? 0 : b.projectArea === "personal" ? 1 : 2)
        || (a.projectTitle ?? "\uffff").localeCompare(b.projectTitle ?? "\uffff")),
      counts: { open: openI.length, answered: answered.length } }) as T; }
  if (path === "/inbox") return done({ tasks: applyOrder("inbox", openTasks().filter((x) => !x.projectId && x.kind !== "inquiry")).map(card), notes: st.notes.slice(-10).map(noteItem) }) as T;
  if (path === "/board") { const cols = ["backlog", "ready", "in_progress", "blocked", "done"] as const;
    return done(Object.fromEntries(cols.map((c) => [c, applyOrder(`board:${c}`, st.tasks.filter((x) => x.kind !== "inquiry" && x.status === c).sort(byDue)).map(card)]))) as T; }
  if (path === "/agenda") { const days = Number(q.get("days") ?? 7);
    return done({ today: t, overdue: applyOrder("agenda:overdue", openTasks().filter((x) => x.dueDate && x.dueDate < t)).map(mini),
      days: Array.from({ length: days }, (_, i) => { const d = addDays(t, i); const ts = openTasks().filter((x) => x.dueDate === d);
        return { date: d, timed: ts.filter((x) => x.dueTime).map(mini), untimed: applyOrder(`agenda:${d}`, ts.filter((x) => !x.dueTime)).map(mini) }; }) }) as T; }
  if (path === "/focus") { if (st.focus.day !== t) { st.focus = { day: t, minutes: 0, sessions: [] }; save(); }
    const ranked = applyOrder("focus", openTasks().filter((x) => x.kind !== "inquiry"));
    const top = ranked.slice(0, 3).map((x) => ({ ...mini(x), why: x.dueDate && x.dueDate <= t ? "Due now" : x.pinned ? "Pinned" : "Next up" }));
    return done({ today: t, top, next: ranked.slice(3, 8).map(mini), focusMinutesToday: st.focus.minutes }) as T; }
  if (path === "/focus/session") { const mins = Number(b?.minutes ?? 0); if (b?.completed) st.focus.minutes += mins; save(); return done({ focusMinutesToday: st.focus.minutes }) as T; }
  if (path === "/triage") { const stale = openTasks().filter((x) => x.dueDate && x.dueDate < addDays(t, -7));
    const older = openTasks().filter((x) => x.dueDate && x.dueDate >= addDays(t, -7) && x.dueDate < t);
    const age = (x: LocalTask) => ({ ...mini(x), ageDays: Math.max(0, Math.round((Date.parse(t) - Date.parse(x.dueDate ?? t)) / 86400000)) });
    return done({ total: stale.length + older.length, stale: stale.map(age), older: older.map(age), thisWeek: [], suggestions: [] }) as T; }
  if (path === "/review") return done({ date: t, doneToday: st.tasks.filter((x) => x.completedAt?.slice(0, 10) === t).map(mini),
    stillOpen: openTasks().filter((x) => x.dueDate && x.dueDate <= t).map(mini),
    tomorrow: openTasks().filter((x) => x.dueDate === addDays(t, 1)).map(mini), habits: st.habits.map(habitView),
    focusMinutesToday: st.focus.day === t ? st.focus.minutes : 0, prompt: "What got done today, and what's the first step tomorrow?" }) as T;
  if (path === "/tomorrow") { const tm = addDays(t, 1);
    return done({ today: t, tomorrow: tm,
      bookedStarts: Object.entries(st.plans).filter(([, p]) => p.startAt?.slice(0, 10) === tm).map(([taskId, p]) => ({ taskId, title: st.tasks.find((x) => x.id === taskId)?.title ?? "", startAt: p.startAt!, sessionMinutes: p.sessionMinutes, triggerText: p.triggerText })),
      snoozeDebt: Object.entries(st.plans).filter(([, p]) => p.snoozeCount > 0).map(([taskId, p]) => ({ taskId, title: st.tasks.find((x) => x.id === taskId)?.title ?? "", snoozeCount: p.snoozeCount, decisionDue: p.snoozeCount >= 3 })),
      parkedDue: Object.entries(st.plans).filter(([, p]) => p.parkedUntil && p.parkedUntil <= tm).map(([taskId, p]) => ({ taskId, title: st.tasks.find((x) => x.id === taskId)?.title ?? "", parkedUntil: p.parkedUntil! })),
      overdue: openTasks().filter((x) => x.dueDate && x.dueDate < t).map((x) => ({ id: x.id, title: x.title, dueDate: x.dueDate })),
      dueTomorrow: openTasks().filter((x) => x.dueDate === tm).map((x) => ({ id: x.id, title: x.title, dueTime: x.dueTime })),
      shield: shieldStatus(), scrollBalance: st.shield.scrollBalance }) as T; }
  if (path === "/suggest") return done({ projects: st.projects.map((p) => ({ slug: p.slug, title: p.title, area: p.area })), tags: [...new Set(st.tasks.flatMap((x) => x.tags))] }) as T;
  if (path === "/search") { const raw = q.get("q") ?? ""; const needle = raw.trim().toLowerCase();
    if (needle.length < 2) return done({ projects: [], tasks: [], notes: [] }) as T;
    const views = st.projects.map((pr) => ({ id: pr.id, title: pr.title, slug: pr.slug, area: pr.area ?? inferProjectArea(pr.title, pr.slug), workType: pr.workType ?? null, quoteNo: pr.quoteNo ?? null, people: (pr.people ?? []).map((x) => ({ name: x.name, role: x.role ?? null })), total: 0, done: 0, blocked: 0, overdue: 0, dueToday: 0, percent: 0 }));
    const projects = sortProjectMatches(views.filter((v) => projectMatches(v, raw)), raw).slice(0, 12).map((v) => {
      const person = (v.people ?? []).find((x) => x.name.toLowerCase().includes(needle) || x.role?.toLowerCase().includes(needle));
      const exactQuote = parseQuoteNos(v.quoteNo).find((q) => normQuote(q) === normQuote(raw));
      const matched = exactQuote ? `Quote ${exactQuote}`
        : person && !v.title.toLowerCase().includes(needle) ? (person.role ? `${person.name} · ${person.role}` : person.name)
        : v.workType && v.workType.toLowerCase().includes(needle) && !v.title.toLowerCase().includes(needle) ? v.workType : null;
      return { id: v.id, title: v.title, slug: v.slug, area: v.area, workType: v.workType ?? null, quoteNo: v.quoteNo ?? null, quoteNos: parseQuoteNos(v.quoteNo), people: v.people ?? [], matched };
    });
    return done({ projects, tasks: st.tasks.filter((x) => x.title.toLowerCase().includes(needle)).map(card),
      notes: st.notes.filter((n) => (n.title + n.content).toLowerCase().includes(needle)).map((n) => ({ ...noteItem(n), snippet: n.content.slice(0, 160) })) }) as T; }
  if (path === "/graph") { const nodes = st.notes.map((n) => ({ id: n.id, title: n.title, path: n.path, orphan: true }));
    const edges: { source: string; target: string }[] = []; const dangling: { source: string; targetTitle: string }[] = [];
    for (const n of st.notes) for (const m of n.content.matchAll(/\[\[([^\]|#]+)/g)) { const target = st.notes.find((x) => x.title.toLowerCase() === m[1]!.trim().toLowerCase());
      if (target) { edges.push({ source: n.id, target: target.id }); nodes.find((x) => x.id === n.id)!.orphan = false; nodes.find((x) => x.id === target.id)!.orphan = false; }
      else dangling.push({ source: n.id, targetTitle: m[1]!.trim() }); }
    return done({ nodes, edges, dangling }) as T; }
  if (path === "/log") { const p = `daily/${t}.md`; let n = st.notes.find((x) => x.path === p);
    if (!n) { n = { id: uid("note-"), title: t, path: p, content: `# ${t}\n`, updatedAt: new Date().toISOString() }; st.notes.push(n); }
    n.content += `\n- ${new Date().toTimeString().slice(0, 5)} ${String(b?.text ?? "")}`; n.updatedAt = new Date().toISOString(); save();
    return done({ path: p }) as T; }
  if (path === "/parse") return done(parseTaskText(String(b?.text ?? ""))) as T;

  if (path === "/reorder" && method === "POST") {
    const scope = String(b?.scope ?? "");
    if (!/^(board:(backlog|ready|in_progress|blocked|done)|today:(pinned|attention|later)|upcoming:\d{4}-\d{2}-\d{2}|agenda:(overdue|\d{4}-\d{2}-\d{2})|focus|inbox)$/.test(scope)) throw bad("That list can't be reordered.");
    const order = Array.isArray(b?.order) ? b.order.map(String) : [];
    const ids = new Set(st.tasks.map((x) => x.id));
    if (new Set(order).size !== order.length || order.some((id) => !ids.has(id))) throw bad("That list changed while you were dragging — refresh and try again.");
    st.orders = { ...(st.orders ?? {}), [scope]: order }; save();
    return done({ scope, order }) as T;
  }
  if (path === "/projects/reorder" && method === "POST") {
    const order = Array.isArray(b?.order) ? b.order.map(String) : [];
    const area = parseProjectArea(b?.area);
    const scoped = area ? st.projects.filter((x) => x.area === area) : st.projects;
    if (order.length !== scoped.length || new Set(order).size !== order.length || order.some((id) => !scoped.some((x) => x.id === id)))
      throw bad("That list changed while you were dragging — refresh and try again.");
    if (!area) st.projects = order.map((id) => st.projects.find((x) => x.id === id)!);
    else { // section reorder keeps its global slots; other section untouched
      const slots = scoped.map((x) => st.projects.indexOf(x));
      const next = [...st.projects];
      order.forEach((id, i) => { next[slots[i]!] = st.projects.find((x) => x.id === id)!; });
      st.projects = next;
    }
    save();
    return done({ order }) as T;
  }
  if (path === "/habits/reorder" && method === "POST") {
    const order = Array.isArray(b?.order) ? b.order.map(String) : [];
    if (order.length !== st.habits.length || new Set(order).size !== order.length || order.some((id) => !st.habits.some((x) => x.id === id)))
      throw bad("That list changed while you were dragging — refresh and try again.");
    st.habits = order.map((id) => st.habits.find((x) => x.id === id)!); save();
    return done({ order }) as T;
  }

  /* tasks */
  if (path === "/tasks" && method === "POST") {
    const extra: Partial<LocalTask> = {};
    if (b?.kind === "inquiry") { extra.kind = "inquiry";
      if (typeof b.inquiryPersonId === "string" && b.inquiryPersonId) extra.inquiryPersonId = b.inquiryPersonId;
      for (const k of ["inquiryContact", "inquiryRole", "inquiryPhone", "inquiryLocation"] as const)
        extra[k] = typeof b[k] === "string" && (b[k] as string).trim() ? (b[k] as string).trim().slice(0, 200) : null; }
    const task = createTask(String(b?.text ?? ""), b?.projectSlug as string | undefined, extra);
    checkPerson(task, task.inquiryPersonId);
    if (task.kind === "inquiry" && !task.inquiryPersonId) legacyToPerson(task);
    else if (task.inquiryLocation) { const proj = st.projects.find((x) => x.id === task.projectId);
      if (proj) absorbLocation(proj, [task.inquiryLocation]); task.inquiryLocation = null; }
    save(); return done(card(task)) as T; }
  if (path === "/tasks/many") { const lines = String(b?.text ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
    const extra: Partial<LocalTask> = {};
    if (b?.kind === "inquiry") { extra.kind = "inquiry";
      if (typeof b.inquiryPersonId === "string" && b.inquiryPersonId) extra.inquiryPersonId = b.inquiryPersonId;
      for (const k of ["inquiryContact", "inquiryRole", "inquiryPhone", "inquiryLocation"] as const)
        extra[k] = typeof b[k] === "string" && (b[k] as string).trim() ? (b[k] as string).trim().slice(0, 200) : null; }
    const use = extra.kind === "inquiry" ? [lines.join(" ")] : lines;
    return done({ tasks: use.map((l) => { const task = createTask(l, b?.projectSlug as string | undefined, extra);
      checkPerson(task, task.inquiryPersonId);
      if (!task.inquiryPersonId) legacyToPerson(task);
      else if (task.inquiryLocation) { const proj = st.projects.find((x) => x.id === task.projectId);
        if (proj) absorbLocation(proj, [task.inquiryLocation]); task.inquiryLocation = null; }
      save(); return card(task); }) }) as T; }
  if (seg[0] === "tasks" && seg[1]) {
    const task = findTask(seg[1]);
    if (seg[2] === "detail") return done({ ...card(task), children: st.tasks.filter((x) => x.parentTaskId === task.id).map(card), reminders: [], parent: null, sourceLine: null, rawLine: taskLine(task) }) as T;
    if (method === "PATCH") { const patch = validateTaskPatch(b);
      if (patch.inquiryPersonId !== undefined) checkPerson(task, patch.inquiryPersonId);
      const prevStatus = task.status;
      Object.assign(task, patch); legacyToPerson(task);
      if (patch.dueDate !== undefined) task.snoozedUntil = null; // rescheduling clears snooze (server parity)
      afterStatusChange(task, prevStatus);
      save(); return done(card(task)) as T; }
    if (seg[2] === "topic" && method === "PUT" && !seg[3]) {
      // {label,cost,material,supplier,dependsOnId} partial merge, or
      // {topic: {...}|null}; a null body, {label:null} alone, or an
      // all-null partial clears the whole meta (server parity;
      // tombstone stamp travels). Validation runs first, so an unknown
      // key still errors instead of clearing.
      const cleared = () => { clearTopic(task); save();
        return done({ ...card(task), topic: null, topicMeta: null }) as T; };
      if (body === null) return cleared();
      if (b && "topic" in b) {
        if (b.topic === null) return cleared();
        if (!b.topic || typeof b.topic !== "object" || Array.isArray(b.topic))
          throw bad("topic must be an object like { label, cost, material, supplier, dependsOnId }, or null to clear.");
        const patch = validateTopicPatch(b.topic as Body);
        if (isTopicClearPatch(patch)) return cleared();
        const topic = setTopic(task, patch);
        save(); return done({ ...card(task), topic, topicMeta: topic }) as T;
      }
      const patch = validateTopicPatch(b);
      if (isTopicClearPatch(patch)) return cleared();
      const topic = setTopic(task, patch);
      save(); return done({ ...card(task), topic, topicMeta: topic }) as T; }
    if (seg[2] === "topic" && method === "DELETE" && !seg[3]) {
      clearTopic(task); save(); return done({ ...card(task), ok: true, topic: null, topicMeta: null }) as T; }
    if (method === "DELETE" && !seg[2]) { st.tasks = st.tasks.filter((x) => x.id !== task.id);
      addTombstone({ kind: "task", id: task.id, anchor: task.anchor ?? undefined });
      const token = uid("undo-"); st.trash.push({ kind: "task", path: task.title, payload: task, at: token }); save();
      return done({ title: task.title, removed: 1, undo: token }) as T; }
    if (seg[2] === "inquiry" && seg[3] === "answer") {
      if (task.kind !== "inquiry") throw bad("That isn't an inquiry — tick Inquiry on it first.");
      const text = String(b?.text ?? "").trim().slice(0, 4000);
      if (!text) throw bad("Write what you found first, then mark it answered.");
      task.inquiryAnswer = text; task.inquiryAnsweredAt = new Date().toISOString();
      const prevStatus = task.status; task.status = "done";
      afterStatusChange(task, prevStatus); save(); return done(card(task)) as T; }
    if (seg[2] === "inquiry" && seg[3] === "to-task") {
      if (task.kind !== "inquiry") throw bad("That isn't an inquiry.");
      if (task.inquiryAnswer) task.remarks.push({ at: new Date().toISOString(), text: `Inquiry answer: ${task.inquiryAnswer}`, source: "system" });
      const prevStatus = task.status;
      task.kind = "task"; task.status = "ready"; task.progress = 0;
      task.tags = task.tags.filter((x) => x !== "inquiry");
      afterStatusChange(task, prevStatus); save(); return done(card(task)) as T; }
    if (seg[2] === "inquiry" && seg[3] === "to-note") {
      if (task.kind !== "inquiry") throw bad("That isn't an inquiry.");
      const c = card(task);
      const who = [c.inquiryContact, c.inquiryRole ? `(${c.inquiryRole})` : "", c.inquiryPhone ?? ""].filter(Boolean).join(" ");
      const content = [`# Inquiry: ${task.title}`, "", task.projectTitle ? `Project: ${task.projectTitle}` : "",
        who ? `Ask: ${who}` : "", c.inquiryLocation || c.inquiryLocationUrl ? `Location: ${[c.inquiryLocation, c.inquiryLocationUrl].filter(Boolean).join(" ")}` : "",
        task.dueDate ? `When: ${task.dueDate}${task.dueTime ? ` ${task.dueTime}` : ""}` : "",
        "", "## Question", task.title, "", "## Finding", task.inquiryAnswer ?? "(not answered yet)", ""]
        .filter((l, i, a) => l || a[i - 1]).join("\n");
      const notePath = `inbox/inquiry-${slugify(task.title)}.md`;
      let note = st.notes.find((x) => x.path === notePath);
      if (note) { note.content += `\n---\n${content}`; note.updatedAt = new Date().toISOString(); }
      else { note = { id: uid("note-"), title: `Inquiry: ${task.title}`, path: notePath, content, updatedAt: new Date().toISOString() }; st.notes.push(note); }
      save(); return done({ task: card(task), path: notePath }) as T; }
    if (seg[2] === "actions") { const a = seg[3] ?? "";
      const prevStatus = task.status;
      if (a === "done") { const wasDone = task.status === "done";
        task.status = "done"; afterStatusChange(task, prevStatus);
        if (task.recurrence && !wasDone) { const next = task.recurrence.includes("week") && !task.recurrence.includes("weekday") ? 7 : task.recurrence.includes("month") ? 30 : 1;
          // The next occurrence starts clean: no follow-up, no topic
          // (cost/dependency belong to the occurrence that just finished).
          const copy = { ...task, id: uid("task-"), anchor: "oc-" + uid().slice(0, 8), status: "ready" as const, progress: 0, completedAt: null, dueDate: addDays(task.dueDate ?? t, next), remarks: [], followUp: null, followUpUpdatedAt: null, topic: null, topicUpdatedAt: null };
          st.tasks.push(copy); } }
      else if (a === "reopen") { task.status = "ready"; task.progress = 0; afterStatusChange(task, prevStatus); }
      else if (a === "start") { task.status = "in_progress"; afterStatusChange(task, prevStatus); }
      else if (a.startsWith("p")) { task.progress = Number(a.slice(1)); task.status = "in_progress"; afterStatusChange(task, prevStatus); }
      else if (a === "snooze1h") task.snoozedUntil = new Date(Date.now() + 3600000).toISOString();
      else if (a === "tomorrow") task.dueDate = addDays(t, 1);
      else if (a === "mute") task.snoozedUntil = addDays(t, 7) + "T00:00:00";
      task.updatedAt = new Date().toISOString(); save(); return done({ summary: `${task.title}: ${a}` }) as T; }
    if (seg[2] === "remarks") { task.remarks.push({ at: new Date().toISOString(), text: String(b?.text ?? ""), source: "app" });
      resetIntervalFollowUp(task); task.updatedAt = new Date().toISOString(); save(); return done({ ok: true }) as T; }
    if (seg[2] === "follow-up" && seg[3] === "snooze" && method === "POST") {
      const followUp = snoozeFollowUp(task, b); task.updatedAt = followUp.updatedAt; save(); return done({ followUp }) as T; }
    if (seg[2] === "follow-up" && method === "PUT" && !seg[3]) {
      const followUp = setFollowUp(task, b); task.updatedAt = followUp.updatedAt; save(); return done({ followUp }) as T; }
    if (seg[2] === "follow-up" && method === "DELETE" && !seg[3]) {
      clearFollowUp(task); task.updatedAt = task.followUpUpdatedAt!; save(); return done({ ok: true, followUp: null }) as T; }
    if (seg[2] === "subtasks" && seg[3] === "reorder") {
      const order = Array.isArray(b?.order) ? b.order.map(String) : [];
      const children = st.tasks.filter((x) => x.parentTaskId === task.id);
      if (order.length !== children.length || new Set(order).size !== order.length || order.some((id) => !children.some((x) => x.id === id)))
        throw bad("That list changed while you were dragging — refresh and try again.");
      const byId = new Map(children.map((x) => [x.id, x])); let next = 0;
      st.tasks = st.tasks.map((x) => (x.parentTaskId === task.id ? byId.get(order[next++]!)! : x));
      save(); return done({ order }) as T;
    }
    if (seg[2] === "subtasks") { const titles = (b?.titles ?? []) as string[];
      return done(titles.map((title) => card(createTask(title, task.projectSlug ?? undefined, { parentTaskId: task.id })))) as T; }
    if (seg[2] === "breakdown") { const text = await aiChat(`Break this task into at most 6 concrete subtasks, one per line, no numbering: ${task.title}${b?.hint ? "\nHint: " + String(b.hint) : ""}`);
      return done({ subtasks: text.split("\n").map((l) => l.replace(/^[-*\d.\s]+/, "").trim()).filter(Boolean).slice(0, 6), provider: "endpoint", model: st.ai.model }) as T; }
    if (seg[2] === "plan" && method === "GET") { const p = st.plans[task.id] ?? { startAt: null, sessionMinutes: 25, triggerText: null, firstStep: null, stopNote: null, snoozeCount: 0, parkedUntil: null, parkReason: null, updatedAt: new Date().toISOString() };
      return done({ plan: { taskId: task.id, ...p, decisionDue: p.snoozeCount >= 3 }, history: st.snoozeHistory.filter((h) => h.taskId === task.id) }) as T; }
    if (seg[2] === "plan") { const p = st.plans[task.id] ?? { startAt: null, sessionMinutes: 25, triggerText: null, firstStep: null, stopNote: null, snoozeCount: 0, parkedUntil: null, parkReason: null, updatedAt: "" };
      Object.assign(p, validatePlanPatch(b)); p.updatedAt = new Date().toISOString(); st.plans[task.id] = p; save();
      return done({ plan: { taskId: task.id, ...p, decisionDue: p.snoozeCount >= 3 } }) as T; }
    if (seg[2] === "later") { const p = st.plans[task.id] ?? { startAt: null, sessionMinutes: 25, triggerText: null, firstStep: null, stopNote: null, snoozeCount: 0, parkedUntil: null, parkReason: null, updatedAt: "" };
      p.snoozeCount++; if (b?.choice === "reschedule" && b?.newStartAt) p.startAt = String(b.newStartAt);
      if (b?.choice === "park") p.parkedUntil = String(b?.reviewDate ?? addDays(t, 7));
      if (b?.choice === "drop") { const prevStatus = task.status; task.status = "cancelled"; afterStatusChange(task, prevStatus); }
      if (b?.sessionMinutes) p.sessionMinutes = Number(b.sessionMinutes);
      p.updatedAt = new Date().toISOString(); st.plans[task.id] = p;
      st.snoozeHistory.push({ taskId: task.id, reason: String(b?.reason ?? ""), choice: String(b?.choice ?? ""), newStartAt: (b?.newStartAt as string) ?? null, createdAt: new Date().toISOString() });
      save(); return done({ plan: { taskId: task.id, ...p, decisionDue: p.snoozeCount >= 3 }, decisionDue: p.snoozeCount >= 3 }) as T; }
    if (seg[2] === "start-now") { const minutes = Number(b?.minutes ?? st.plans[task.id]?.sessionMinutes ?? 25);
      const session = { id: uid("sess-"), title: task.title, minutes, endsAt: new Date(Date.now() + minutes * 60000).toISOString(), taskId: task.id };
      st.focus.sessions.push(session); const prevStatus = task.status; task.status = "in_progress";
      afterStatusChange(task, prevStatus); save();
      return done({ firstStep: st.plans[task.id]?.firstStep ?? task.title, stopNote: st.plans[task.id]?.stopNote ?? null, session }) as T; }
    if (seg[2] === "ink") return inkSave(task.noteId, b, task);
  }
  if (seg[0] === "focus" && seg[1] === "session" && seg[3] === "checkin") {
    const s = st.focus.sessions.find((x) => x.id === seg[2]); const earned = s && b?.outcome !== "stuck" ? s.minutes : 0;
    if (st.focus.day !== t) st.focus = { day: t, minutes: 0, sessions: st.focus.sessions };
    st.focus.minutes += earned; st.shield.scrollBalance += earned; save();
    return done({ earnedMinutes: earned, scrollBalance: st.shield.scrollBalance }) as T; }
  if (path === "/undo") { const i = st.trash.findIndex((x) => x.at === b?.token); if (i < 0) throw new ApiError(404, { message: "Nothing to undo." });
    const item = st.trash.splice(i, 1)[0]!;
    if (item.kind === "task") { st.tasks.push(item.payload as LocalTask); removeTombstone("task", (item.payload as LocalTask).id); }
    if (item.kind === "note") { st.notes.push(item.payload as LocalNote); removeTombstone("note", (item.payload as LocalNote).id); }
    save(); return done({ kind: item.kind, path: item.path }) as T; }

  /* projects / ideas / visits */
  const projView = (p: LocalProject): Project => { const all = st.tasks.filter((x) => x.projectId === p.id);
    const ts = all.filter((x) => x.kind !== "inquiry");
    return { id: p.id, title: p.title, slug: p.slug, area: p.area ?? inferProjectArea(p.title, p.slug), workType: p.workType ?? null, quoteNo: p.quoteNo ?? null, quoteNos: parseQuoteNos(p.quoteNo), people: (p.people ?? []).map((x) => ({ name: x.name, role: x.role ?? null })),
      ...({ followUp: p.followUp ?? null } as Partial<Project>), total: ts.length, done: ts.filter((x) => x.status === "done").length,
      blocked: ts.filter((x) => x.status === "blocked").length, overdue: ts.filter((x) => open(x) && x.dueDate && x.dueDate < t).length,
      dueToday: ts.filter((x) => open(x) && x.dueDate === t).length,
      inquiryCount: all.filter((x) => x.kind === "inquiry" && open(x)).length,
      percent: ts.length ? Math.round((ts.filter((x) => x.status === "done").length / ts.length) * 100) : 0 }; };
  if (path === "/projects" && method === "GET") return done(st.projects.map(projView)) as T;
  if (path === "/projects" && method === "POST") { const name = String(b?.name ?? "").trim();
    if (!name) throw bad("Give the project a name first.");
    const existed = st.projects.some((p) => p.slug === slugify(name));
    const explicit = parseProjectArea(b?.area);
    const p = ensureProject(name, explicit ?? inferProjectArea(name));
    if (existed && explicit && p.area !== explicit) { p.area = explicit; p.areaUpdatedAt = new Date().toISOString(); }
    save(); return done({ ...projView(p), path: `projects/${p.slug}.md`, created: !existed }) as T; }
  if (seg[0] === "projects" && seg[1]) {
    const p = st.projects.find((x) => x.slug === seg[1]); if (!p) throw new ApiError(404, { message: "That project isn't on this device." });
    if (method === "DELETE" && !seg[2]) { const ts = st.tasks.filter((x) => x.projectId === p.id);
      if (q.get("keepTasks") === "true") ts.forEach((x) => { x.projectId = null; x.projectSlug = null; x.projectTitle = null; x.inquiryPersonId = null; });
      else st.tasks = st.tasks.filter((x) => x.projectId !== p.id);
      if (q.get("keepTasks") !== "true") ts.forEach((x) => addTombstone({ kind: "task", id: x.id, anchor: x.anchor ?? undefined }));
      st.projects = st.projects.filter((x) => x.id !== p.id);
      addTombstone({ kind: "project", id: p.id, slug: p.slug, path: `projects/${p.slug}.md` }); save();
      return done({ title: p.title, tasksDeleted: q.get("keepTasks") === "true" ? 0 : ts.length, tasksKept: q.get("keepTasks") === "true" ? ts.length : 0 }) as T; }
    if (!seg[2]) return done({ ...projView(p), openTasks: st.tasks.filter((x) => x.projectId === p.id && x.kind !== "inquiry" && open(x)).map(card), doneTasks: st.tasks.filter((x) => x.projectId === p.id && x.kind !== "inquiry" && x.status === "done").map(card), inquiries: st.tasks.filter((x) => x.projectId === p.id && x.kind === "inquiry" && open(x)).map(card), people: p.people ?? [], location: p.location ?? { label: null, url: null }, workInfo: { workType: p.workType ?? null, quoteNo: p.quoteNo ?? null, quoteNos: parseQuoteNos(p.quoteNo) } }) as T;
    if (seg[2] === "reorder" && method === "POST") {
      const order = Array.isArray(b?.order) ? b.order.map(String) : [];
      const openTasks = st.tasks.filter((x) => x.projectId === p.id && x.kind !== "inquiry" && open(x));
      const ids = new Set(openTasks.map((x) => x.id));
      if (order.length !== openTasks.length || new Set(order).size !== order.length || order.some((id) => !ids.has(id)))
        throw bad("That list changed while you were dragging — refresh and try again.");
      // Reorder in place in the task array: project view and the rendered
      // project note (vaultFiles) both follow array order.
      const byId = new Map(openTasks.map((x) => [x.id, x]));
      let next = 0;
      st.tasks = st.tasks.map((x) => (x.projectId === p.id && x.kind !== "inquiry" && open(x) ? byId.get(order[next++]!)! : x));
      save(); return done({ order }) as T;
    }
    if (seg[2] === "follow-up" && seg[3] === "snooze" && method === "POST") {
      const followUp = snoozeFollowUp(p, b); save(); return done({ followUp }) as T; }
    if (seg[2] === "follow-up" && method === "PUT" && !seg[3]) {
      const followUp = setFollowUp(p, b); save(); return done({ followUp }) as T; }
    if (seg[2] === "follow-up" && method === "DELETE" && !seg[3]) {
      clearFollowUp(p); save(); return done({ ok: true, followUp: null }) as T; }
    if (seg[2] === "template" && method === "POST" && !seg[3]) {
      // Apply a topic template: {topics: [title | {title, label, cost,
      // material, supplier, dependsOnId?, dependsOnTitle?}]}. Dedupe by
      // normalized title against the project's existing tasks and within
      // the template itself — re-applying a template creates nothing.
      if (!Array.isArray(b?.topics) || !b.topics.length) throw bad("Add at least one topic to the template first.");
      if (b.topics.length > 100) throw bad("That template has too many topics — keep it to 100 or fewer.");
      interface TemplateTopic { title: string; patch: TopicPatch; dependsOnTitle: string | null }
      const parsed: TemplateTopic[] = [];
      for (const raw of b.topics as unknown[]) {
        const item = typeof raw === "string" ? { title: raw }
          : raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
        if (!item) throw bad("Each template topic must be a title or an object with a title.");
        const title = optText(item.title ?? item.name, "title", 2000, false)?.replace(/\s+/g, " ");
        if (!title) throw bad("Every template topic needs a title.");
        const { title: _t, name: _n, dependsOnTitle, ...rest } = item;
        parsed.push({ title, patch: validateTopicPatch(rest as Body, true),
          dependsOnTitle: typeof dependsOnTitle === "string" && dependsOnTitle.trim() ? dependsOnTitle.trim() : null });
      }
      const normTitle = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
      const existing = new Map(st.tasks
        .filter((x) => x.projectId === p.id && x.kind === "task" && !x.parentTaskId && x.status !== "cancelled")
        .map((x) => [normTitle(x.title), x]));
      // Validate everything before creating anything (no partial apply):
      // dependency titles must resolve, ids must be in this project, and
      // title-dependency chains must not loop.
      const knownTitles = new Set([...existing.keys(), ...parsed.map((x) => normTitle(x.title))]);
      for (const item of parsed) {
        if (item.dependsOnTitle && !knownTitles.has(normTitle(item.dependsOnTitle)))
          throw bad(`"${item.title}" depends on "${item.dependsOnTitle}", which isn't a topic in this project.`);
        if (item.dependsOnTitle && normTitle(item.dependsOnTitle) === normTitle(item.title))
          throw bad("A topic can't depend on itself.");
        if (item.patch.dependsOnId) {
          const dep = st.tasks.find((x) => x.id === item.patch.dependsOnId || x.anchor === item.patch.dependsOnId);
          if (!dep || dep.projectId !== p.id)
            throw bad("A topic can only depend on another topic in the same project.");
        }
      }
      const depByTitle = new Map(parsed.filter((x) => x.dependsOnTitle)
        .map((x) => [normTitle(x.title), normTitle(x.dependsOnTitle!)]));
      for (const start of depByTitle.keys()) {
        const seen = new Set<string>(); let cur: string | undefined = start;
        while (cur && depByTitle.has(cur)) {
          if (seen.has(cur)) throw bad("That template's dependencies make a loop — topics can't depend on each other in a circle.");
          seen.add(cur); cur = depByTitle.get(cur);
        }
      }
      const created: LocalTask[] = []; const skipped: string[] = [];
      const pendingDeps: { task: LocalTask; dependsOnTitle: string }[] = [];
      for (const item of parsed) {
        if (existing.has(normTitle(item.title))) { skipped.push(item.title); continue; }
        const task = createTask(item.title, p.slug);
        // Every template topic carries topic metadata (label defaults
        // from its status) even when the template gave no fields.
        setTopic(task, { label: item.patch.label ?? "not_started", ...item.patch });
        existing.set(normTitle(item.title), task);
        created.push(task);
        if (item.dependsOnTitle) pendingDeps.push({ task, dependsOnTitle: item.dependsOnTitle });
      }
      for (const { task, dependsOnTitle } of pendingDeps) {
        const dep = existing.get(normTitle(dependsOnTitle));
        if (!dep) throw bad(`"${task.title}" depends on "${dependsOnTitle}", which isn't a topic in this project.`);
        setTopic(task, { dependsOnId: dep.id }); // validates same-project + no cycle
      }
      save();
      return done({ created: created.map(card), skipped,
        createdCount: created.length, skippedCount: skipped.length }) as T; }
    if (seg[2] === "area" && method === "PUT") {
      const area = parseProjectArea(b?.area);
      if (!area) throw bad("Pick Personal or Work for this project.");
      p.area = area; p.areaUpdatedAt = new Date().toISOString(); save();
      return done({ slug: p.slug, area }) as T; }
    if (seg[2] === "work-info" && method === "GET") return done({ workType: p.workType ?? null, quoteNo: p.quoteNo ?? null }) as T;
    if (seg[2] === "work-info" && method === "PUT") {
      if ((p.area ?? inferProjectArea(p.title, p.slug)) !== "work") throw bad("Work type and Quote No are for Work projects — move this project to Work first.");
      const clean = (key: "workType" | "quoteNo") => {
        if (!b || !(key in b)) return p[key] ?? null;
        const v = b[key]; if (v === null) return null;
        if (typeof v !== "string") throw bad(`${key} must be text or null.`);
        const t = v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
        if (t.length > 500) throw bad("That value is too long — shorten it to 500 characters or less.");
        return t || null;
      };
      p.workType = clean("workType"); p.quoteNo = clean("quoteNo");
      p.workInfoUpdatedAt = new Date().toISOString(); save();
      return done({ workType: p.workType, quoteNo: p.quoteNo }) as T; }
    if (seg[2] === "location" && method === "GET") return done(p.location ?? { label: null, url: null }) as T;
    if (seg[2] === "location" && method === "PUT") {
      // Omitted field = preserve existing (label-only save keeps the maps
      // URL; server parity). Explicit null = clear that field (vault
      // export then carries no ## Location, so re-import stays cleared).
      // Label growth cap 10000; an unchanged/shrinking over-cap merged
      // label edit-saves (e.g. fixing only the URL), never truncated.
      const cur = p.location ?? { label: null, url: null };
      // No length bound on the incoming label: the growth cap below is
      // the only cap, so an unchanged merged label of any size re-saves.
      const label = b && "label" in b
        ? (b.label === null ? null : typeof b.label === "string" ? b.label.trim() || null : (() => { throw bad("label must be text or null."); })())
        : cur.label;
      if (label && label.trim().length > Math.max(10000, cur.label?.length ?? 0))
        throw bad("That location name is too long — shorten it to 10000 characters or less.");
      let url: string | null = cur.url;
      if (b && "url" in b) { const rawUrl = optText(b.url, "url", 500) || null; url = null;
        if (rawUrl) { url = cleanLocUrl(rawUrl);
          if (!url) throw bad("That location link isn't valid — paste the plain maps share link, starting with https:// (no username/password, no spaces)."); } }
      p.location = { label: label?.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/[\[\]()]/g, " ").replace(/\s+/g, " ").trim() || null, url };
      absorbLocation(p, []); // promote a bare URL component in the label
      p.locationUpdatedAt = new Date().toISOString(); // stamped even on explicit clear, so the clear travels
      save(); return done(p.location) as T; }
    if (seg[2] === "people" && method === "GET" && !seg[3]) return done({ people: p.people ?? [] }) as T;
    if (seg[2] === "people" && method === "POST" && !seg[3]) {
      const v = validatePersonPatch(b); if (!v.name) throw bad("Add the person's name first.");
      const person: ProjectPerson = { id: uid("person-"), name: v.name, role: v.role ?? null, phone: v.phone ?? null, updatedAt: new Date().toISOString() };
      p.people.push(person); if (v.location) { absorbLocation(p, [v.location]); p.locationUpdatedAt = new Date().toISOString(); } save(); return done(person) as T; }
    if (seg[2] === "people" && seg[3]) { const person = p.people.find((x) => x.id === seg[3]);
      if (!person) throw new ApiError(404, { message: "Person not found." });
      if (method === "DELETE") { p.people = p.people.filter((x) => x.id !== person.id);
        st.tasks.forEach((x) => { if (x.inquiryPersonId === person.id) x.inquiryPersonId = null; });
        addTombstone({ kind: "person", id: person.id });
        save(); return done({ name: person.name }) as T; }
      const v = validatePersonPatch(b); const { location: legacyLoc, ...rest } = v;
      Object.assign(person, rest); person.updatedAt = new Date().toISOString();
      if (legacyLoc) { absorbLocation(p, [legacyLoc]); p.locationUpdatedAt = new Date().toISOString(); }
      save(); return done(person) as T; }
    if (seg[2] === "ideas" && seg[3] === "reorder" && method === "POST") {
      const order = Array.isArray(b?.order) ? b.order.map(String) : [];
      if (order.length !== p.ideas.length || new Set(order).size !== order.length || order.some((id) => !p.ideas.some((x) => x.id === id)))
        throw bad("That list changed while you were dragging — refresh and try again.");
      p.ideas = order.map((id) => p.ideas.find((x) => x.id === id)!); save();
      return done({ order }) as T;
    }
    if (seg[2] === "ideas" && method === "GET") { const needle = (q.get("q") ?? "").toLowerCase();
      return done({ ideas: p.ideas.filter((i) => !needle || (i.text + (i.topic ?? "")).toLowerCase().includes(needle)) }) as T; }
    if (seg[2] === "ideas" && method === "POST") { const idea: ProjectIdea = { id: uid("idea-"), text: String(b?.text ?? ""), topic: (b?.topic as string) ?? null, pinned: false, created: t };
      p.ideas.push(idea); save(); return done(idea) as T; }
    if (seg[2] === "ideas" && seg[3]) { const idea = p.ideas.find((i) => i.id === seg[3]); if (!idea) throw new ApiError(404, { message: "Idea not found." });
      if (seg[4] === "convert") { const task = createTask(idea.text, p.slug); p.ideas = p.ideas.filter((i) => i.id !== idea.id); save(); return done({ idea, task: card(task) }) as T; }
      if (method === "DELETE") { p.ideas = p.ideas.filter((i) => i.id !== idea.id); addTombstone({ kind: "idea", id: idea.id }); save(); return done({ text: idea.text }) as T; }
      Object.assign(idea, validateIdeaPatch(b)); save(); return done(idea) as T; }
    if (seg[2] === "updates" && method === "GET" && !seg[3])
      return done({ updates: sortUpdates(p.updates ?? []) }) as T;
    if (seg[2] === "updates" && method === "POST" && !seg[3]) {
      const v = validateUpdatePatch(b);
      const upd: ProjectUpdate = { id: uid("update-"), text: v.text, date: t, updatedAt: new Date().toISOString() };
      (p.updates ??= []).push(upd); resetIntervalFollowUp(p); save(); return done(upd) as T; }
    if (seg[2] === "updates" && seg[3]) { const upd = (p.updates ?? []).find((x) => x.id === seg[3]);
      if (!upd) throw new ApiError(404, { message: "Update not found." });
      if (method === "DELETE") { p.updates = p.updates.filter((x) => x.id !== upd.id);
        addTombstone({ kind: "update", id: upd.id }); save(); return done({ text: upd.text }) as T; }
      upd.text = validateUpdatePatch(b).text; upd.updatedAt = new Date().toISOString();
      save(); return done(upd) as T; }
    if (seg[2] === "visits") {
      const summary = () => ({ total: p.visits.length, sites: [...new Set(p.visits.map((v) => v.site))],
        openFollowUps: p.visits.filter((v) => v.followUpOpen).length, lastVisit: p.visits.map((v) => v.date).sort().pop() ?? null });
      if (method === "GET" && !seg[3]) { const site = q.get("site") ?? "";
        return done({ visits: p.visits.filter((v) => !site || v.site === site), summary: summary() }) as T; }
      if (method === "POST" && !seg[3]) { const v: ProjectVisit = { id: uid("visit-"), date: String(b?.date ?? t), site: String(b?.site ?? ""), who: (b?.who as string) ?? null,
          purpose: (b?.purpose as string) ?? null, comments: (b?.comments as string) ?? null, followUp: (b?.followUp as string) ?? null,
          followUpDue: (b?.followUpDue as string) ?? null, followUpTaskAnchor: null, attachments: [], followUpOpen: !!b?.followUp, followUpTaskId: null };
        if (v.followUp) { const task = createTask(`${v.followUp} (${v.site})${v.followUpDue ? " " + v.followUpDue : ""}`, p.slug); v.followUpTaskId = task.id; v.followUpTaskAnchor = task.anchor; }
        p.visits.push(v); save(); return done(v) as T; }
      const v = p.visits.find((x) => x.id === seg[3]); if (!v) throw new ApiError(404, { message: "Visit not found." });
      if (seg[4] === "attachments") { const filename = String(b?.filename ?? "").trim().split(/[\\/]/).pop() ?? "";
        const contentBase64 = String(b?.contentBase64 ?? "");
        if (!filename) throw bad("Give the attachment a filename.");
        if (!contentBase64 || !/^[A-Za-z0-9+/]*={0,2}$/.test(contentBase64)) throw bad("That attachment didn't arrive intact — pick the file again.");
        if (contentBase64.length > 14_500_000) throw new ApiError(413, { message: "That attachment is over 10 MB and can't be stored on this device." });
        st.attachments[`${v.id}/${filename}`] = { filename, contentBase64, visitId: v.id, projectSlug: p.slug, updatedAt: new Date().toISOString() };
        if (!v.attachments.includes(filename)) v.attachments.push(filename);
        save(); return done(v) as T; }
      if (method === "DELETE") { p.visits = p.visits.filter((x) => x.id !== v.id); addTombstone({ kind: "visit", id: v.id }); save(); return done({ site: v.site, date: v.date }) as T; }
      Object.assign(v, validateVisitPatch(b)); v.followUpOpen = !!v.followUp && !(v.followUpTaskId && st.tasks.find((x) => x.id === v.followUpTaskId)?.status === "done"); save(); return done(v) as T; }
  }

  /* notes */
  if (path === "/notes" && method === "GET") return done(st.notes.map(noteItem)) as T;
  if (path === "/notes" && method === "POST") { const title = String(b?.title ?? "Untitled");
    const n: LocalNote = { id: uid("note-"), title, path: `notes/${slugify(title)}-${uid().slice(0, 4)}.md`, content: String(b?.content ?? `# ${title}\n`), updatedAt: new Date().toISOString() };
    st.notes.push(n); save(); return done(noteDetail(n)) as T; }
  if (path === "/notes/by-path") { const n = st.notes.find((x) => x.path === q.get("path")); if (!n) throw new ApiError(404, { message: "That note isn't on this device yet." }); return done(noteDetail(n)) as T; }
  if (seg[0] === "notes" && seg[1]) {
    const n = st.notes.find((x) => x.id === seg[1]); if (!n) throw new ApiError(404, { message: "That note isn't on this device." });
    if (seg[2] === "ink" && method === "POST") return inkSave(n.id, b);
    if (seg[2] === "ink" && seg[3]) { const rec = st.ink[seg[3]]; if (!rec) throw new ApiError(404, { message: "Ink drawing not found on this device." });
      return done({ inkId: seg[3], doc: rec.doc, pngBase64: rec.pngBase64 }) as T; }
    if (method === "PUT") { if (b?.checksum && b.checksum !== checksum(n.content)) throw new ApiError(409, { message: "This note changed since you opened it. Reopen it to see the latest." });
      n.content = String(b?.content ?? ""); n.title = n.content.match(/^#\s+(.+)$/m)?.[1]?.trim() || n.title; n.updatedAt = new Date().toISOString(); save(); return done(noteDetail(n)) as T; }
    if (method === "DELETE") { st.notes = st.notes.filter((x) => x.id !== n.id);
      addTombstone({ kind: "note", id: n.id, path: n.path }); const token = uid("undo-");
      st.trash.push({ kind: "note", path: n.path, payload: n, at: token }); save(); return done({ trash: n.path, undo: token }) as T; }
    return done(noteDetail(n)) as T;
  }

  /* habits / health / shield */
  if (path === "/habits" && method === "GET") return done(habitsPayload()) as T;
  if (path === "/habits" && method === "POST") { const template = (b?.template as HabitTemplate) ?? null;
    const def = template ? TEMPLATE_DEFAULTS[template] : null;
    const now = new Date().toISOString();
    const habitConfig: HabitConfig = { ...(def?.config ?? {}), ...((b?.config as HabitConfig) ?? {}) };
    const createArea = parseProjectArea(b?.area) ?? parseProjectArea(habitConfig.area);
    if (createArea) habitConfig.area = createArea; else delete habitConfig.area;
    st.habits.push({ id: uid("habit-"), name: String(b?.name ?? def?.name ?? "Habit"), template, config: habitConfig, days: {}, prayers: {}, qadaCleared: {}, createdAt: now, updatedAt: now, qadaUpdatedAt: null });
    save(); return done({ habits: st.habits.map(habitView) }) as T; }
  if (seg[0] === "habits" && seg[1]) { const h = st.habits.find((x) => x.id === seg[1]); if (!h) throw new ApiError(404, { message: "Habit not found." });
    if (seg[2] === "tick") { const target = h.config.dailyTarget ?? 1; h.days[t] = (h.days[t] ?? 0) >= target ? 0 : target; }
    else if (seg[2] === "log") { const amt = Number(b?.amount ?? 0); h.days[t] = b?.mode === "set" ? amt : (h.days[t] ?? 0) + amt; }
    else if (seg[2] === "prayer") { // date = notification's own local date (late tap after midnight marks that day)
      const day = typeof b?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : t;
      h.prayers[day] = { ...(h.prayers[day] ?? {}), [String(b?.prayer)]: !!b?.prayed };
      const n = PRAYER_KEYS.filter((k) => h.prayers[day]![k]).length;
      if (n === 0) delete h.days[day]; else h.days[day] = n; }
    else if (seg[2] === "qada") { const k = seg[3] === "clear" ? String(b?.prayer) as PrayerKey : seg[3] as PrayerKey;
      h.qadaCleared[k] = (h.qadaCleared[k] ?? 0) + 1; h.qadaUpdatedAt = new Date().toISOString(); }
    else if (method === "DELETE") { st.habits = st.habits.filter((x) => x.id !== h.id); addTombstone({ kind: "habit", id: h.id }); }
    else if (method === "PUT") { if (b?.name) h.name = String(b.name);
      if (b?.config) h.config = { ...h.config, ...(b.config as HabitConfig) };
      if (b && "area" in b) { const a = parseProjectArea(b.area);
        if (a) h.config.area = a; else if (b.area === null) delete h.config.area; }
      const keptArea = parseProjectArea(h.config.area);
      if (keptArea) h.config.area = keptArea; else delete h.config.area;
      h.updatedAt = new Date().toISOString(); }
    save(); return done({ habits: st.habits.map(habitView) }) as T; }
  if (path === "/health") return done({ health: { days: st.health, lastSync: st.health.map((d) => d.updatedAt).sort().pop() ?? null } }) as T;
  if (path === "/health/sync" || path === "/health/import-huawei") {
    const days = (path.endsWith("sync") ? (b?.days ?? []) : []) as Record<string, unknown>[];
    const applied: { habit: string; day: string; value: number }[] = [];
    for (const d of days) { const day = String(d.day); const existing = st.health.find((x) => x.day === day);
      const rec = { ...d, day, source: String(b?.source ?? "health-connect"), updatedAt: new Date().toISOString() };
      if (existing) Object.assign(existing, rec); else st.health.push(rec as never);
      const raise = (template: HabitTemplate, value: number | undefined) => { const h = st.habits.find((x) => x.template === template);
        if (h && value != null && value > (h.days[day] ?? 0)) { h.days[day] = value; applied.push({ habit: h.name, day, value }); } };
      raise("exercise", (d.workoutMinutes as number) ?? undefined);
      raise("sleep", d.sleepHours as number | undefined);
      raise("water", d.waterLiters != null ? Math.round((d.waterLiters as number) * 4) : undefined);
    }
    save(); return done({ stored: days.length, applied, health: { days: st.health, lastSync: new Date().toISOString() }, habits: st.habits.map(habitView) }) as T; }
  function shieldStatus() { const todays = st.shield.attempts.filter((a) => a.attemptedAt.slice(0, 10) === t);
    const byApp = [...new Set(todays.map((a) => a.packageName))].map((pkg) => ({ packageName: pkg, label: todays.find((a) => a.packageName === pkg)?.label ?? pkg,
      attempts: todays.filter((a) => a.packageName === pkg).length, opened: todays.filter((a) => a.packageName === pkg && a.action === "opened").length }));
    return { enabled: true, hardMode: false, scrollBalance: st.shield.scrollBalance, attemptsToday: todays.length, byApp, recent: st.shield.attempts.slice(-20).reverse() }; }
  if (path === "/shield/status") return done(shieldStatus()) as T;
  if (path === "/shield/attempts") { for (const a of (b?.attempts ?? []) as Record<string, unknown>[])
      st.shield.attempts.push({ packageName: String(a.packageName), label: (a.label as string) ?? null, action: String(a.action), taskTitle: (a.taskTitle as string) ?? null, earnedSpent: Number(a.earnedSpent ?? 0), attemptedAt: String(a.at ?? new Date().toISOString()) });
    save(); return done(shieldStatus()) as T; }

  /* notifications (local schedule drives Android local notifications) */
  if (path === "/notifications/schedule") { const schedule: { id: number; kind: "task" | "prayer" | "unmarked"; taskId?: string; habitId?: string; prayer?: string; date?: string; title: string; body: string; at: string; url: string; silent?: boolean }[] = [];
    let id = 1; const paused = st.prefs.pausedUntil && st.prefs.pausedUntil > new Date().toISOString();
    if (!paused) for (const task of openTasks()) { if (!task.dueDate) continue;
      const at = new Date(`${task.dueDate}T${task.dueTime ?? "09:00"}:00`);
      if (at.getTime() > Date.now()) schedule.push({ id: id++, kind: "task", taskId: task.id, title: task.title, body: task.projectTitle ?? "OmniCore reminder", at: at.toISOString(), url: `/task/${task.id}` }); }
    for (const h of st.habits.filter((x) => x.template === "prayer")) { const ps = prayerState(h);
      for (const p of ps.times) if (p.reminder && p.at && new Date(p.at).getTime() > Date.now())
        schedule.push({ id: id++, kind: "prayer", habitId: h.id, prayer: p.key, date: t, title: `${p.label} prayer`, body: p.time ?? "", at: new Date(p.at).toISOString(), url: "/habits", silent: p.silent });
      // Isha + 60 unmarked prompt, same as server (Open only, no Prayed).
      const isha = ps.times.find((x) => x.key === "isha");
      if (isha?.at) { const promptAt = new Date(isha.at).getTime() + 60 * 60_000;
        if (promptAt > Date.now()) schedule.push({ id: id++, kind: "unmarked", habitId: h.id, prayer: "isha", date: t, title: "Any unmarked prayers today?", body: "Tap to mark today's prayers — missed ones become qada.", at: new Date(promptAt).toISOString(), url: "/habits" }); } }
    return done({ schedule: schedule.slice(0, 60) }) as T; }
  if (path === "/notifications") return done({ prefs: { leadMinutes: 0, quietHours: st.settings.QUIET_HOURS ?? "", pausedUntil: st.prefs.pausedUntil, webPushConfigured: false, subscriptions: 0, notifyChannels: "android" },
    quietNow: false, overdue: openTasks().filter((x) => x.dueDate && x.dueDate < t).map(mini),
    dueToday: openTasks().filter((x) => x.dueDate === t).map(mini),
    upcoming: openTasks().filter((x) => x.dueDate && x.dueDate > t).slice(0, 10).map(mini), history: [], telegramHistory: [] }) as T;
  if (path === "/notifications/vapid") return done({ publicKey: null, configured: false }) as T;
  if (path === "/notifications/test") return done({ ok: true, webPush: { sent: 0, configured: false }, android: "local", telegram: "optional-server", setup: null }) as T;
  if (path.startsWith("/notifications/")) return done({ ok: true, subscriptions: 0 }) as T;

  /* capture / AI */
  if (path === "/capture/status") return done({ clientTranscript: true, whisperApi: false, localCommand: false, model: st.ai.model || null, aiUnderstanding: !!(st.ai.baseUrl && st.ai.model) }) as T;
  if (path === "/capture/understand") { const text = String(b?.text ?? b?.transcript ?? "").trim();
    if (!text) throw new ApiError(400, { message: "Nothing to understand yet — type or speak something first." });
    let actions: CaptureAction[];
    if (st.ai.baseUrl && st.ai.model) {
      try { const raw = await aiChat(`Extract actions from this note as a JSON array only. Each item: {"kind":"task|note|log|project","title":"...","dueDate":"YYYY-MM-DD or null","dueTime":"HH:MM or null","tags":[]}. Today is ${t}. Note: ${text}`);
        const parsed = JSON.parse(raw.slice(raw.indexOf("["), raw.lastIndexOf("]") + 1)) as Record<string, unknown>[];
        actions = parsed.map((a) => ({ kind: (a.kind as CaptureAction["kind"]) ?? "task", title: String(a.title ?? text), dueDate: (a.dueDate as string) ?? undefined, dueTime: (a.dueTime as string) ?? undefined, tags: (a.tags as string[]) ?? [], confidence: 0.8, source: "ai-endpoint" }));
      } catch { actions = [deterministicAction(text)]; }
    } else actions = text.split(/\n|;/).map((l) => l.trim()).filter(Boolean).map(deterministicAction);
    const id = uid("cap-"); st.captures[id] = actions; save();
    return done({ id, transcript: text, audioPath: null, transcribedBy: b?.transcript ? "device" : null, understoodBy: st.ai.model || "built-in parser", summary: `${actions.length} action(s) found`, actions }) as T; }
  if (path === "/capture/apply") { const actions = (b?.actions ?? st.captures[String(b?.captureId)] ?? []) as CaptureAction[];
    const applied: { kind: string; title: string; ref: string }[] = [];
    for (const a of actions) { if (a.kind === "note" || a.kind === "log") { const n: LocalNote = { id: uid("note-"), title: a.title, path: `notes/${slugify(a.title)}-${uid().slice(0, 4)}.md`, content: `# ${a.title}\n\n${a.body ?? ""}`, updatedAt: new Date().toISOString() }; st.notes.push(n); applied.push({ kind: a.kind, title: a.title, ref: n.id }); }
      else if (a.kind === "project") { const p = ensureProject(a.projectName ?? a.title, inferProjectArea(a.projectName ?? a.title)); applied.push({ kind: a.kind, title: p.title, ref: p.slug }); }
      else { const task = createTask(`${a.title}${a.dueDate ? " " + a.dueDate : ""}${a.dueTime ? " " + a.dueTime : ""}`, a.projectSlug); applied.push({ kind: a.kind, title: task.title, ref: task.id }); } }
    save(); return done({ applied, notePath: `daily/${t}.md` }) as T; }
  if (path === "/ai/status") return done({ enabled: !!(st.ai.baseUrl && st.ai.model), local: st.ai.model ? { provider: "ollama-compatible", chatModel: st.ai.model, embedModel: "" } : undefined,
    speechToText: false, vision: false, index: null,
    features: { ask: !!(st.ai.baseUrl && st.ai.model), breakdown: !!(st.ai.baseUrl && st.ai.model), summaries: !!(st.ai.baseUrl && st.ai.model), voice: true, photos: false, localReachable: null } }) as T;
  if (path === "/ai/ask") { const needle = String(b?.q ?? "").toLowerCase().split(/\s+/).filter((w) => w.length > 3);
    const hits = st.notes.filter((n) => needle.some((w) => (n.title + n.content).toLowerCase().includes(w))).slice(0, 5);
    const context = hits.map((n, i) => `[${i + 1}] ${n.title}\n${n.content.slice(0, 800)}`).join("\n\n");
    const answer = await aiChat(`Answer using only these notes, cite [n]. If not covered, say so.\n\n${context}\n\nQuestion: ${String(b?.q ?? "")}`);
    return done({ answer, sources: hits.map((n, i) => ({ n: i + 1, kind: "note", title: n.title, path: n.path, noteId: n.id, taskId: null, heading: null, day: null, snippet: n.content.slice(0, 160) })),
      cited: hits.map((_, i) => i + 1), provider: "endpoint", model: st.ai.model, timeRange: null }) as T; }
  if (path === "/ai/digest") { const kind = String(b?.kind ?? "standup");
    const lines = [`# ${kind === "retro" ? "Retro" : "Standup"} ${t}`, "", "Done:", ...st.tasks.filter((x) => x.completedAt?.slice(0, 10) === t).map((x) => `- ${x.title}`),
      "", "Open:", ...openTasks().filter((x) => x.dueDate && x.dueDate <= t).map((x) => `- ${x.title}`)];
    let text = lines.join("\n"); let ai = false;
    if (st.ai.baseUrl && st.ai.model) { try { text = await aiChat(`Write a short ${kind} from this data:\n${text}`); ai = true; } catch { /* deterministic fallback */ } }
    const p = `daily/${t}.md`; let n = st.notes.find((x) => x.path === p);
    if (!n) { n = { id: uid("note-"), title: t, path: p, content: `# ${t}\n`, updatedAt: new Date().toISOString() }; st.notes.push(n); }
    n.content += `\n\n${text}`; save();
    return done({ text, ai, path: p, model: ai ? st.ai.model : undefined }) as T; }
  if (path === "/search/semantic") { const needle = (q.get("q") ?? "").toLowerCase();
    return done({ timeRange: null, hits: st.notes.filter((n) => (n.title + n.content).toLowerCase().includes(needle)).slice(0, 6)
      .map((n, i) => ({ n: i + 1, kind: "note", title: n.title, path: n.path, noteId: n.id, taskId: null, heading: null, day: null, snippet: n.content.slice(0, 160), score: 1 })) }) as T; }

  /* plan import */
  if (path === "/plan/format") return done(planFormat()) as T;
  if (path === "/plan/preview" || path === "/plan/import") return done(planImport(b as never, path.endsWith("import"))) as T;

  /* integrations / backup stubs with honest wording */
  if (path === "/integrations/openquran/reading-events") {
    const events = ((b?.events ?? []) as Record<string, unknown>[]);
    let h = st.habits.find((x) => x.template === "quran");
    if (!h) { const now = new Date().toISOString(); h = { id: uid("habit-"), name: "Quran", template: "quran", config: { ...TEMPLATE_DEFAULTS.quran.config }, days: {}, prayers: {}, qadaCleared: {}, createdAt: now, updatedAt: now, qadaUpdatedAt: null }; st.habits.push(h); }
    const acked: string[] = [];
    for (const e of events) { const day = String(e.date ?? t); const value = Number(e.pages ?? e.ayahs ?? e.minutes ?? 0);
      if (value > (h.days[day] ?? 0)) h.days[day] = value; if (e.id) acked.push(String(e.id)); }
    save(); return done({ accepted_ids: acked, acked_ids: acked, habitId: h.id, unit: h.config.quranUnit ?? "pages", imported: events.length, duplicates: 0, skipped: [] }) as T; }
  if (path === "/backup") return done({ name: `omnicore-local-${t}.json`, bytes: JSON.stringify(st).length }) as T;
  if (path.startsWith("/backup/")) throw new ApiError(400, { message: "Server backup isn't used in standalone mode. Use Settings → Standalone for Google Drive / server sync and snapshot export." });
  if (path === "/system/update") throw new ApiError(400, { message: "Standalone mode updates with the app itself (Settings → App update), not a server." });
  if (path.startsWith("/account/") || path.startsWith("/session") || path.startsWith("/setup/"))
    throw new ApiError(400, { message: "No account needed in standalone mode — everything is on this device." });

  throw new ApiError(404, { message: `Standalone mode doesn't have ${method} ${path} yet.` });
}

function inkSave(noteId: string | null, b: Body, task?: LocalTask) {
  const st = load(); const inkId = String(b?.inkId ?? uid("ink-"));
  if (!/^ink-[a-z0-9][a-z0-9-]{2,63}$/i.test(inkId)) throw bad("That ink drawing id isn't valid.");
  if (!b?.doc || typeof b.doc !== "object") throw bad("That ink drawing didn't arrive intact — try saving it again.");
  let n = noteId ? st.notes.find((x) => x.id === noteId) : undefined;
  if (!n && task) { n = { id: uid("note-"), title: task.title, path: `notes/${slugify(task.title)}-ink.md`, content: `# ${task.title}\n`, updatedAt: new Date().toISOString() }; st.notes.push(n); task.noteId = n.id; }
  // Persist doc + PNG in state so they survive reloads and ride snapshots/Drive.
  st.ink[inkId] = { doc: b.doc, pngBase64: typeof b.pngBase64 === "string" && b.pngBase64 ? b.pngBase64 : st.ink[inkId]?.pngBase64 ?? null,
    noteId: n?.id ?? noteId, updatedAt: new Date().toISOString() };
  if (n && !n.content.includes(`assets/ink/${inkId}.png`)) n.content += `\n\n![[assets/ink/${inkId}.png]]\n`;
  save();
  return { inkId, pngPath: `assets/ink/${inkId}.png`, jsonPath: `assets/ink/${inkId}.json`, noteId: n?.id ?? null } as never;
}
function deterministicAction(text: string): CaptureAction {
  const p = parseTaskText(text);
  return { kind: "task", title: p.cleanTitle || text, dueDate: p.dueDate ?? undefined, dueTime: p.dueTime ?? undefined,
    priority: p.priority ?? undefined, projectSlug: p.project ?? undefined, tags: p.tags, recurrence: p.recurrence ?? undefined, confidence: 0.7, source: "built-in parser" };
}
function planFormat() {
  const example = { kind: "omnicore-plan", version: 1, name: "My plan", project: { name: "My project" }, timezone: tz() ?? "Asia/Riyadh",
    tasks: [{ title: "First task", dueDate: today(), priority: 2, tags: ["lesson"],
      bookedStart: { date: today(), time: "19:00", timezone: tz() ?? "Asia/Riyadh", sessionMinutes: 25, trigger: "After dinner", firstStep: "Open the first lesson" } }],
    habit: { name: "Study", template: "coding" }, notes: [{ title: "My plan — how this works", content: "# How this works" }] };
  return { example,
    schema: { type: "object", required: ["kind", "version", "name", "project", "tasks"],
      properties: { kind: { const: "omnicore-plan" }, version: { const: 1 }, name: { type: "string" }, description: { type: "string" },
        timezone: { type: "string" }, project: { type: "object", required: ["name"], properties: { name: { type: "string" } } },
        weeklyGoal: { type: "object" }, habit: { type: "object" }, tasks: { type: "array", minItems: 1 }, notes: { type: "array" } } },
    prompt: "Create an omnicore-plan v1 JSON: kind:\"omnicore-plan\", version:1, name, project:{name}, timezone, tasks[] (title, project, dueDate, dueTime, priority 1-4, tags, bookedStart:{date,time,timezone,sessionMinutes,trigger,firstStep}, note), habit (name, template, config), weeklyGoal (label, target, unit), notes[] (title, content). dueDate/bookedStart.date are YYYY-MM-DD; dueTime/bookedStart.time are HH:mm." };
}
/** Instant for a wall-clock date+time in an IANA timezone. */
export function zonedToInstant(date: string, time: string, timeZone: string): Date {
  const guess = Date.parse(`${date}T${time}:00Z`);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(new Date(guess));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return new Date(guess - (asUtc - guess));
}
interface PlanTaskIn { title?: unknown; project?: unknown; dueDate?: unknown; dueTime?: unknown; priority?: unknown; tags?: unknown; note?: unknown;
  startAt?: unknown; sessionMinutes?: unknown;
  bookedStart?: { date?: unknown; time?: unknown; timezone?: unknown; sessionMinutes?: unknown; trigger?: unknown; firstStep?: unknown } }
interface PlanIn { kind?: unknown; format?: unknown; version?: unknown; name?: unknown; description?: unknown; timezone?: unknown;
  project?: unknown; tasks?: PlanTaskIn[]; habit?: { name?: string; template?: HabitTemplate; config?: HabitConfig };
  notes?: { title: string; content?: string }[]; weeklyGoal?: { label: string; target: number; unit?: string } }
function planImport(raw: PlanIn, apply: boolean) {
  const st = load();
  if (!raw || typeof raw !== "object") throw bad("That plan file isn't a JSON object.");
  const kind = raw.kind ?? raw.format; // server plans use kind; older standalone plans used format
  if (kind !== undefined && kind !== "omnicore-plan") throw bad(`Not an OmniCore plan: kind must be "omnicore-plan".`);
  if (raw.version !== undefined && raw.version !== 1) throw bad("Only omnicore-plan version 1 is supported.");
  const projectName = typeof raw.project === "string" ? raw.project.trim()
    : isObj(raw.project) && typeof raw.project.name === "string" ? raw.project.name.trim() : "";
  const planName = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : projectName || "Plan";
  if (!projectName) throw bad("The plan needs a project: project: { name: \"…\" }.");
  const planTz = typeof raw.timezone === "string" && raw.timezone ? raw.timezone : tz() ?? "Asia/Riyadh";
  try { new Intl.DateTimeFormat("en", { timeZone: planTz }); } catch { throw bad(`"${planTz}" isn't an IANA timezone (e.g. Asia/Riyadh).`); }
  const tasks = Array.isArray(raw.tasks) ? raw.tasks : [];
  if (!tasks.length) throw bad("The plan has no tasks.");
  if (tasks.length > 500) throw bad("Plans are limited to 500 tasks.");
  const taskProject = (x: PlanTaskIn) => typeof x.project === "string" && x.project.trim() ? x.project.trim() : projectName;
  const keyOf = (title: string, proj: string) => `${slugify(proj)}::${title.trim().replace(/\s+/g, " ").toLowerCase()}`;
  const seen = new Set<string>();
  for (const x of tasks) {
    const title = typeof x.title === "string" ? x.title.trim() : "";
    if (!title) throw bad("Every plan task needs a title.");
    if (x.dueDate !== undefined && x.dueDate !== null && !isRealDate(x.dueDate)) throw bad(`"${title}": dueDate must be a real date (YYYY-MM-DD).`);
    if (x.dueTime !== undefined && x.dueTime !== null && !isRealTime(x.dueTime)) throw bad(`"${title}": dueTime must be HH:mm.`);
    if (x.priority !== undefined && (!Number.isInteger(x.priority) || (x.priority as number) < 1 || (x.priority as number) > 4))
      throw bad(`"${title}": priority must be 1–4.`);
    if (x.bookedStart !== undefined) {
      const bs = x.bookedStart;
      if (!isObj(bs) || !isRealDate(bs.date) || !isRealTime(bs.time)) throw bad(`"${title}": bookedStart needs a real date (YYYY-MM-DD) and time (HH:mm).`);
      if (bs.timezone !== undefined) { try { new Intl.DateTimeFormat("en", { timeZone: String(bs.timezone) }); } catch { throw bad(`"${title}": bookedStart.timezone isn't an IANA timezone.`); } }
    }
    const key = keyOf(title, taskProject(x));
    if (seen.has(key)) throw bad(`Plan has two tasks titled "${title}" in the same project.`);
    seen.add(key);
  }
  const existing = new Set(st.tasks.map((x) => keyOf(x.title, x.projectTitle ?? "")));
  const freshTasks = tasks.filter((x) => !existing.has(keyOf(String(x.title), taskProject(x))));
  const bookedCount = tasks.filter((x) => x.bookedStart || x.startAt).length;
  const preview = { name: planName, project: projectName, projectExists: st.projects.some((p) => p.slug === slugify(projectName)),
    timezone: planTz,
    tasks: { total: tasks.length, new: freshTasks.length, duplicates: tasks.length - freshTasks.length,
      duplicateTitles: tasks.filter((x) => !freshTasks.includes(x)).map((x) => String(x.title)),
      firstDate: tasks.map((x) => x.dueDate as string).filter(Boolean).sort()[0] ?? null,
      lastDate: tasks.map((x) => x.dueDate as string).filter(Boolean).sort().pop() ?? null,
      bookedStarts: bookedCount },
    habit: raw.habit ? { name: raw.habit.name ?? "Habit", template: raw.habit.template ?? null, exists: st.habits.some((h) => h.name === raw.habit!.name) } : null,
    weeklyGoal: raw.weeklyGoal ?? null,
    notes: (raw.notes ?? []).map((n) => ({ title: n.title, exists: st.notes.some((x) => x.title === n.title) })) };
  if (!apply) return { preview };
  const proj = ensureProject(projectName, inferProjectArea(projectName));
  let booked = 0, bookedPast = 0;
  for (const x of freshTasks) {
    const p = ensureProject(taskProject(x), inferProjectArea(taskProject(x)));
    const task = createTask(String(x.title), p.slug);
    if (x.dueDate) task.dueDate = x.dueDate as string;
    if (x.dueTime) task.dueTime = x.dueTime as string;
    if (x.priority) task.priority = x.priority as number;
    if (Array.isArray(x.tags)) task.tags = x.tags.filter((t): t is string => typeof t === "string");
    if (typeof x.note === "string" && x.note.trim()) task.remarks.push({ at: new Date().toISOString(), text: x.note.trim(), source: "plan" });
    const bs = x.bookedStart;
    const startAt = bs ? zonedToInstant(bs.date as string, bs.time as string, typeof bs.timezone === "string" ? bs.timezone : planTz).toISOString()
      : typeof x.startAt === "string" ? x.startAt : null;
    if (startAt) {
      if (Date.parse(startAt) <= Date.now() - 60_000) bookedPast++;
      else {
        st.plans[task.id] = { startAt, sessionMinutes: Number(bs?.sessionMinutes ?? x.sessionMinutes ?? 25) || 25,
          triggerText: typeof bs?.trigger === "string" ? bs.trigger : null,
          firstStep: typeof bs?.firstStep === "string" ? bs.firstStep : null,
          stopNote: null, snoozeCount: 0, parkedUntil: null, parkReason: null, updatedAt: new Date().toISOString() };
        booked++;
      }
    }
  }
  let habitCreated = false;
  if (raw.habit && !st.habits.some((h) => h.name === raw.habit!.name)) {
    const template = raw.habit.template && HABIT_TEMPLATES.includes(raw.habit.template) ? raw.habit.template : null;
    const habitNow = new Date().toISOString();
    st.habits.push({ id: uid("habit-"), name: raw.habit.name ?? "Habit", template,
      config: { ...(template ? TEMPLATE_DEFAULTS[template].config : {}), ...(raw.habit.config ?? {}) },
      days: {}, prayers: {}, qadaCleared: {}, createdAt: habitNow, updatedAt: habitNow, qadaUpdatedAt: null });
    habitCreated = true; }
  let notesCreated = 0;
  for (const n of raw.notes ?? []) if (!st.notes.some((x) => x.title === n.title)) {
    st.notes.push({ id: uid("note-"), title: n.title, path: `notes/${slugify(n.title)}.md`, content: n.content ?? `# ${n.title}\n`, updatedAt: new Date().toISOString() }); notesCreated++; }
  save();
  return { result: { project: proj.slug, projectCreated: true, tasksCreated: freshTasks.length, tasksSkippedDuplicates: tasks.length - freshTasks.length,
    bookedStartsSet: booked, bookedStartsSkippedPast: bookedPast, habitCreated, weeklyGoal: raw.weeklyGoal ?? null,
    notesCreated, notesSkippedExisting: (raw.notes?.length ?? 0) - notesCreated } };
}
