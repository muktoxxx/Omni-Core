/**
 * Quotation site auto-auth: open a quote by number on the (external)
 * quotation dashboard, signing in server-side first when needed.
 *
 * Credentials and the session cookie jar live in the `settings` table
 * under internal `quotation:*` keys. The password and the cookie jar are
 * encrypted at rest with the same stored-secret encryption as the S3
 * backup secrets (see s3-backup.ts) and are never returned by any API,
 * export or migration payload: SettingsStore.stored()/describe() only
 * expose registered user settings, exportAll carries no settings at all,
 * and migrationExport builds its settings from describe(). The generic
 * settings write path refuses `quotation:*` keys, and every
 * /quotation/* route is gated from read-only tokens in routes/api.ts.
 *
 * The browser only ever receives the quote URL plus whether the
 * server-side sign-in worked; the actual session cookie stays on the
 * server, so opening the URL in a fresh browser may still show the
 * site's own login if that browser has no session of its own.
 */
import type { AppContext } from "./context.js";
import { decryptStoredSecret, encryptStoredSecret } from "./s3-backup.js";

export class QuotationError extends Error {
  constructor(message: string, readonly status = 400, readonly code = "quotation_error") { super(message); }
}

export const DEFAULT_QUOTATION_BASE = "https://dash.ajquote.dpdns.org";
export const QUOTE_NO_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;

const KEY = {
  url: "quotation:url",
  username: "quotation:username",
  passwordEnc: "quotation:password_enc",
  sessionEnc: "quotation:session_enc",
} as const;
const OWNER = "quotation";
const METADATA_HOSTS = new Set(["169.254.169.254", "fd00:ec2::254", "100.100.100.200", "metadata.google.internal", "metadata"]);
const isLoopback = (host: string) => ["localhost", "127.0.0.1", "::1"].includes(host.toLowerCase().replace(/^\[|\]$/g, ""));

/**
 * Normalise a configured site URL to the base the quote path hangs off.
 * Accepts the bare base (`https://host`, `https://host/app`) or a full
 * quote URL (`https://host/quote?recall=…`, `https://host/app/quote`);
 * empty means the default dashboard. https only, except http on
 * loopback so local mock servers can stand in during tests.
 */
export function normalizeQuotationBase(raw: string | null | undefined): string {
  const text = (raw ?? "").trim();
  if (!text) return DEFAULT_QUOTATION_BASE;
  let url: URL;
  try { url = new URL(text); }
  catch { throw new QuotationError("Quotation site URL isn't a valid URL (e.g. https://dash.ajquote.dpdns.org)."); }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname)))
    throw new QuotationError("Quotation site URL must start with https:// (http is only allowed for localhost).");
  if (url.username || url.password)
    throw new QuotationError("Put the username and password in their own fields, not in the quotation site URL.");
  if (METADATA_HOSTS.has(url.hostname.toLowerCase().replace(/^\[|\]$/g, "")))
    throw new QuotationError("That quotation site URL is a cloud metadata address and is blocked.", 403, "metadata_blocked");
  let path = url.pathname.replace(/\/+$/, "");
  if (path === "/quote" || path.endsWith("/quote")) path = path.slice(0, -"/quote".length);
  return `${url.origin}${path}`;
}

export const quoteUrl = (base: string, quoteNo: string) =>
  `${base}/quote?recall=${encodeURIComponent(quoteNo)}`;

// ------------------------------------------------------------ storage
const getKey = (ctx: AppContext, key: string): string =>
  (ctx.db.$client.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? "";
const setKey = (ctx: AppContext, key: string, value: string) => {
  if (!value) ctx.db.$client.prepare("DELETE FROM settings WHERE key = ?").run(key);
  else ctx.db.$client.prepare(
    "INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  ).run(key, value, new Date().toISOString());
};

function decrypt(ctx: AppContext, label: string, stored: string): string {
  if (!stored) return "";
  try { return decryptStoredSecret(ctx, OWNER, label, stored); }
  catch {
    throw new QuotationError(
      "The stored quotation password can't be decrypted (API_TOKEN / BACKUP_SECRETS_KEY changed?). Re-enter it in Settings.",
      409, "secret_undecryptable");
  }
}

export interface QuotationSettingsView { url: string; username: string; configured: boolean; hasPassword: boolean }

/** What the Settings page may see. The password itself never leaves. */
export function quotationSettings(ctx: AppContext): QuotationSettingsView {
  const username = getKey(ctx, KEY.username);
  const hasPassword = !!getKey(ctx, KEY.passwordEnc);
  let url = DEFAULT_QUOTATION_BASE;
  try { url = normalizeQuotationBase(getKey(ctx, KEY.url)); } catch { /* stored value predates validation: show default */ }
  return { url, username, configured: !!username && hasPassword, hasPassword };
}

export function saveQuotationSettings(
  ctx: AppContext, input: { url?: string; username?: string; password?: string },
): QuotationSettingsView {
  // Validate everything before writing anything.
  const url = input.url === undefined ? undefined : normalizeQuotationBase(input.url);
  const username = input.username?.trim();
  if (username !== undefined && username.length > 200)
    throw new QuotationError("Quotation username is too long (200 characters at most).");
  if (input.password !== undefined && input.password.length > 500)
    throw new QuotationError("Quotation password is too long (500 characters at most).");
  if (url !== undefined) setKey(ctx, KEY.url, url === DEFAULT_QUOTATION_BASE && !(input.url ?? "").trim() ? "" : url);
  if (username !== undefined) setKey(ctx, KEY.username, username);
  // Omit/empty password keeps the stored one (DELETE is how it is cleared).
  if (input.password) setKey(ctx, KEY.passwordEnc, encryptStoredSecret(ctx, OWNER, "quotation-password", input.password));
  // Any credential/site change invalidates the old session jar.
  if (url !== undefined || username !== undefined || input.password) setKey(ctx, KEY.sessionEnc, "");
  return quotationSettings(ctx);
}

/** Forget the credentials and the stored session (the site URL stays). */
export function clearQuotationCredentials(ctx: AppContext): QuotationSettingsView {
  setKey(ctx, KEY.username, "");
  setKey(ctx, KEY.passwordEnc, "");
  setKey(ctx, KEY.sessionEnc, "");
  return quotationSettings(ctx);
}

// ------------------------------------------------------------ cookie jar
interface JarCookie { value: string; expiresAt: number | null }
type Jar = Map<string, JarCookie>;

function loadJar(ctx: AppContext): Jar {
  const jar: Jar = new Map();
  const stored = getKey(ctx, KEY.sessionEnc);
  if (!stored) return jar;
  try {
    const parsed = JSON.parse(decrypt(ctx, "quotation-session", stored)) as Record<string, JarCookie>;
    for (const [name, c] of Object.entries(parsed))
      if (c && typeof c.value === "string" && (c.expiresAt === null || c.expiresAt > Date.now()))
        jar.set(name, { value: c.value, expiresAt: c.expiresAt ?? null });
  } catch (e) {
    if (e instanceof QuotationError) throw e;
    /* corrupt jar: start signed out rather than fail the open */
  }
  return jar;
}

function saveJar(ctx: AppContext, jar: Jar) {
  const live = Object.fromEntries([...jar].filter(([, c]) => c.value && (c.expiresAt === null || c.expiresAt > Date.now())));
  setKey(ctx, KEY.sessionEnc,
    Object.keys(live).length ? encryptStoredSecret(ctx, OWNER, "quotation-session", JSON.stringify(live)) : "");
}

function absorbCookies(jar: Jar, res: Response) {
  const headers = res.headers as Headers & { getSetCookie?: () => string[] };
  const lines = headers.getSetCookie?.() ?? (res.headers.get("set-cookie") ? [res.headers.get("set-cookie")!] : []);
  for (const line of lines) {
    const [pair, ...attrs] = line.split(";");
    const eq = pair?.indexOf("=") ?? -1;
    if (eq <= 0) continue;
    const name = pair!.slice(0, eq).trim();
    const value = pair!.slice(eq + 1).trim();
    let expiresAt: number | null = null;
    for (const attr of attrs) {
      const [k, v] = attr.split("=").map((s) => s.trim());
      if (k?.toLowerCase() === "max-age" && v !== undefined && Number.isFinite(Number(v)))
        expiresAt = Date.now() + Number(v) * 1000;
      else if (k?.toLowerCase() === "expires" && v && Number.isFinite(Date.parse(v)))
        expiresAt = Date.parse(v);
    }
    if (!value || (expiresAt !== null && expiresAt <= Date.now())) jar.delete(name);
    else jar.set(name, { value, expiresAt });
  }
}

const cookieHeader = (jar: Jar) =>
  [...jar].filter(([, c]) => c.expiresAt === null || c.expiresAt > Date.now())
    .map(([name, c]) => `${name}=${c.value}`).join("; ");

// ------------------------------------------------------------ fetching
interface Page { status: number; url: string; body: string }

async function readCapped(res: Response, cap = 1024 * 1024): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > cap) { await reader.cancel().catch(() => {}); break; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * One request chain against the quotation origin: manual redirects so
 * cookies are collected at every hop, never leaving the configured
 * origin (a redirect elsewhere — e.g. an SSO host — stops the chain
 * instead of carrying the session or credentials with it).
 */
async function request(
  jar: Jar, origin: string, start: string,
  init: { method?: string; body?: string } = {},
): Promise<Page> {
  let url = start;
  let method = init.method ?? "GET";
  let body = init.body;
  for (let hop = 0; hop <= 5; hop++) {
    const headers: Record<string, string> = {
      accept: "text/html,application/xhtml+xml",
      "user-agent": "OmniCore quotation opener",
    };
    const cookies = cookieHeader(jar);
    if (cookies) headers.cookie = cookies;
    if (body !== undefined) headers["content-type"] = "application/x-www-form-urlencoded";
    const res = await fetch(url, {
      method, body, headers, redirect: "manual", signal: AbortSignal.timeout(15_000),
    });
    absorbCookies(jar, res);
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location && hop < 5) {
      const next = new URL(location, url);
      await readCapped(res).catch(() => "");
      if (next.origin !== origin) return { status: res.status, url: next.toString(), body: "" };
      url = next.toString();
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        method = "GET"; body = undefined;
      }
      continue;
    }
    return { status: res.status, url, body: await readCapped(res) };
  }
  return { status: 508, url, body: "" }; // redirect loop
}

// ------------------------------------------------------------ login form
const decodeEntities = (s: string) => s
  .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const attr = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  const v = m?.[1] ?? m?.[2] ?? m?.[3];
  return v === undefined ? undefined : decodeEntities(v);
};

interface LoginForm { action: string; fields: Record<string, string>; userField: string; passField: string; rememberField: string | null; rememberValue: string }

/** Find the sign-in form (the one with a password input) in a page. */
export function discoverLoginForm(html: string, pageUrl: string): LoginForm | null {
  for (const formMatch of html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)) {
    const formHtml = formMatch[0];
    const openTag = /<form\b[^>]*>/i.exec(formHtml)![0];
    const inputs = [...formHtml.matchAll(/<input\b[^>]*>/gi)].map((m) => ({
      name: attr(m[0], "name"), type: (attr(m[0], "type") ?? "text").toLowerCase(), value: attr(m[0], "value") ?? "",
    })).filter((i) => i.name);
    const pass = inputs.find((i) => i.type === "password");
    if (!pass) continue;
    const user = inputs.find((i) => i !== pass && ["text", "email", "tel", ""].includes(i.type)
      && /user|email|login|name|account/i.test(i.name!))
      ?? inputs.find((i) => i !== pass && ["text", "email", "tel"].includes(i.type));
    if (!user) continue;
    const remember = inputs.find((i) => i.type === "checkbox" && /remember/i.test(i.name!));
    const fields: Record<string, string> = {};
    for (const i of inputs) if (i.type === "hidden") fields[i.name!] = i.value;
    return {
      action: new URL(attr(openTag, "action") || pageUrl, pageUrl).toString(),
      fields,
      userField: user.name!,
      passField: pass.name!,
      rememberField: remember?.name ?? null,
      rememberValue: remember?.value || "on",
    };
  }
  return null;
}

const looksLikeLogin = (page: Page) =>
  /\/login\b/i.test(new URL(page.url).pathname) || discoverLoginForm(page.body, page.url) !== null;

// ------------------------------------------------------------ open
export interface QuotationOpenResult { url: string; authenticated: boolean; detail: string }

/**
 * Build the quote URL and make sure the server-side session can see it:
 * try the stored cookie jar first; if that lands on a login page
 * (never signed in, or the session expired), sign in once with the
 * stored credentials ("Remember me" ticked) and re-check. A failed
 * sign-in is reported, not thrown — the URL is still returned so the
 * user can open it and sign in by hand.
 */
export async function openQuotation(ctx: AppContext, quoteNo: unknown): Promise<QuotationOpenResult> {
  if (typeof quoteNo !== "string" || !QUOTE_NO_RE.test(quoteNo))
    throw new QuotationError("Quote number can only use letters, numbers, dots, dashes, underscores and slashes (64 characters at most).");
  const base = normalizeQuotationBase(getKey(ctx, KEY.url));
  const url = quoteUrl(base, quoteNo);
  const username = getKey(ctx, KEY.username);
  const password = decrypt(ctx, "quotation-password", getKey(ctx, KEY.passwordEnc));
  if (!username || !password)
    return { url, authenticated: false, detail: "Quotation login isn't set up yet. Add the username and password in Settings, or sign in on the site yourself." };

  const origin = new URL(base).origin;
  const jar = loadJar(ctx);
  try {
    let page = await request(jar, origin, url);
    if (looksLikeLogin(page)) {
      // Session missing/expired: sign in once, then re-check the quote.
      const form = discoverLoginForm(page.body, page.url)
        ?? { action: `${base}/login`, fields: {}, userField: "username", passField: "password", rememberField: "remember", rememberValue: "on" };
      if (new URL(form.action).origin !== origin) {
        saveJar(ctx, jar);
        return { url, authenticated: false, detail: "The quotation site sends sign-in to a different site, so OmniCore didn't send your password there. Open the quote and sign in yourself." };
      }
      const body = new URLSearchParams({
        ...form.fields,
        [form.userField]: username,
        [form.passField]: password,
        ...(form.rememberField ? { [form.rememberField]: form.rememberValue } : {}),
      }).toString();
      await request(jar, origin, form.action, { method: "POST", body });
      page = await request(jar, origin, url);
      if (looksLikeLogin(page)) {
        setKey(ctx, KEY.sessionEnc, ""); // don't keep a jar that doesn't sign in
        return { url, authenticated: false, detail: "The quotation site didn't accept the stored username and password. Check them in Settings, or sign in on the site yourself." };
      }
    }
    saveJar(ctx, jar);
    if (page.status >= 200 && page.status < 400)
      return { url, authenticated: true, detail: "Signed in to the quotation site on the server; the quote should open ready to view." };
    return { url, authenticated: false, detail: `The quotation site answered ${page.status} for that quote. Open it to see what it says.` };
  } catch (e) {
    if (e instanceof QuotationError) throw e;
    return { url, authenticated: false, detail: "Couldn't reach the quotation site from the server just now. Open the quote and sign in yourself if it asks." };
  }
}
