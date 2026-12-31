import {
  AiUnavailableError,
  ask,
  applyTaskAction,
  describeHits,
  parseTimeHint,
  suggestSubtasks,
  board,
  graph,
  inbox,
  inquiries,
  listTasks,
  ORDER_SCOPE_RE,
  saveTaskOrder,
  tasks,
  NoteConflictError,
  noteDetail,
  notes,
  parsePreview,
  projects,
  projectStats,
  toCards,
  search,
  TASK_ACTIONS,
  TASK_STATUSES,
  taskDetail,
  TaskLineConflictError,
  TaskNotFoundError,
  UndoExpiredError,
  ValidationError,
  isRealDate,
  isRealTime,
  parseFollowUp,
  TOPIC_LABELS,
  todayBoard,
  workDashboard,
  todayView,
  upcoming,
  VaultPathError,
} from "@omnicore/core";
import { asc, eq } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  clearSessionCookie,
  newTgSession,
  newWebSession,
  readCookie,
  setSessionCookie,
  validateInitData,
  verifySession,
  type Session,
} from "../auth.js";
import type { AppContext } from "../context.js";
import { SettingError } from "../settings.js";
import { backupNow, listBackups } from "../snapshot.js";
import { importPlan, parsePlanFile, planAiPrompt, planFormatExample, planFormatSchema, previewPlan } from "../plan-import.js";
import { clearQada, createHabit as createHabitFull, HabitConfigSchema, HABIT_TEMPLATES, logHabit, markPrayer, reorderHabits, updateHabit } from "../habits.js";
import { PRESET_CITIES } from "../prayer.js";
import { HealthSyncSchema, healthSummary, parseHuaweiExport, syncHealth } from "../health.js";
import { migrationExport } from "../migration.js";
import { visitsPdf, visitsXlsx, type VisitAudience } from "../visit-export.js";
import { randomBytes } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { getMiniAppUrl } from "../telegram/format.js";
import { AuthGate, isLoopback, tokenMatches } from "../security.js";
import {
  changePassword,
  createToken,
  createUser,
  DUMMY_HASH,
  findToken,
  getUser,
  getUserByName,
  hasActiveToken,
  hasUser,
  listTokens,
  MIN_PASSWORD,
  newMainToken,
  revokeToken,
  sessionSecret,
  USERNAME_RE,
  verifyPassword,
  type TokenScope,
} from "../accounts.js";
import { rotateMainToken } from "../token.js";
import { aiFeatures, embedHealth, runDigest, runEmbedSync } from "../ai.js";
import { checkForUpdate, updateCheckStale, updateInfo } from "../version.js";
import { applyCapture, CaptureError, listCaptures, transcriptionStatus, understand } from "../capture.js";
import { ensureVapidKeys, notificationCenter, notificationSchedule, removeSubscription, saveSubscription, testNotification } from "../notify.js";
import { agenda, dailyReview, deleteHabit, exportAll, focusPlan, listHabits, recordFocus, tickHabit, triage } from "../daily.js";
import { checkIn, getPlan, later, packOverview, recordShieldAttempts, setPlan, shieldStatus, snoozeHistory, spendScroll, startNow, startSession, tomorrowPreview } from "../antipro.js";
import { requestUpdate, UpdateBusyError, UpdaterMissingError, updaterStatus, updateDir } from "../updater.js";
import { InkError, loadInkDoc, loadInkPng, saveInk, SaveInkBody } from "../ink.js";
import { downloadVaultFile, listVaultFiles, uploadVaultFile, UploadVaultFileBody, VaultSyncError } from "../vault-sync.js";
import { importOpenQuranEvents, parseOpenQuranPayload } from "../openquran.js";
import {
  BackupError, BackupTargetSchema, backupOwner, backupStatus, generateBackupKey, importBackupKey,
  restoreEncryptedBackup, runEncryptedBackup, saveBackupTarget, testBackupTarget,
} from "../s3-backup.js";
import {
  clearQuotationCredentials, openQuotation, QuotationError, quotationSettings, saveQuotationSettings,
} from "../quotation.js";
import {
  DriveCredentialsSchema, disconnectDrive, driveConnectUrl, driveStatus,
  handleDriveCallback, listDriveBackups, restoreDriveBackup, runDriveBackup,
  saveDriveCredentials, setDriveAuto,
} from "../drive-backup.js";

const Status = z.enum(TASK_STATUSES);
const IsoDate = z.string().refine(isRealDate, "not a real calendar date (YYYY-MM-DD)");
const Time = z.string().refine(isRealTime, "not a real time (HH:mm)");
const VaultPath = z
  .string()
  .max(300)
  .regex(/^(?![/\\])(?!.*(?:^|[/\\])\.\.(?:[/\\]|$))(?!.*[\\\u0000:%])[^\u0000]+\.md$/i, "relative vault path ending in .md, no '..', backslashes or drive letters");

const TaskQuery = z.object({
  status: z
    .string()
    .optional()
    .transform((s) => s?.split(",").filter(Boolean))
    .pipe(z.array(Status).optional()),
  project: z.string().optional(),
  tag: z.string().optional(),
  dueBefore: IsoDate.optional(),
  minRollover: z.coerce.number().int().optional(),
  limit: z.coerce.number().int().min(1).max(2000).optional(),
});

const InquiryKind = z.enum(["task", "inquiry"]);
const CreateTask = z.object({
  text: z.string().trim().min(1).max(2000),
  notePath: VaultPath.optional(),
  projectSlug: z.string().max(80).optional(),
  status: Status.optional(),
  kind: InquiryKind.optional(),
  inquiryPersonId: z.string().max(80).nullable().optional(),
  inquiryContact: z.string().max(120).nullable().optional(),
  inquiryRole: z.string().max(60).nullable().optional(),
  inquiryPhone: z.string().max(40).nullable().optional(),
  inquiryLocation: z.string().max(200).nullable().optional(),
});

const PatchTask = z
  .object({
    status: Status,
    title: z.string().trim().min(1).max(2000),
    priority: z.number().int().min(1).max(4),
    dueDate: IsoDate.nullable(),
    dueTime: Time.nullable(),
    pinned: z.boolean(),
    kind: InquiryKind,
    inquiryPersonId: z.string().max(80).nullable(),
    inquiryContact: z.string().max(120).nullable(),
    inquiryRole: z.string().max(60).nullable(),
    inquiryPhone: z.string().max(40).nullable(),
    inquiryLocation: z.string().max(200).nullable(),
    inquiryAnswer: z.string().max(4000).nullable(),
  })
  .partial()
  .refine((p) => Object.keys(p).length > 0, "Empty patch");

const Text = (max: number) => z.object({ text: z.string().trim().min(1).max(max) });

declare module "fastify" {
  interface FastifyRequest {
    session?: Session;
    /** How this request authenticated; scoped tokens may not do account admin. */
    authKind?: "session" | "main" | "scoped" | "open";
    tokenScope?: TokenScope;
  }
}

export async function apiRoutes(app: FastifyInstance, ctx: AppContext, opts: { telegramStatus?: () => string } = {}) {
  const { db, config } = ctx;
  // Per-IP throttle + global failure budget (rotating IPs / spoofed proxy
  // headers must not reset the guessing budget). See AuthGate for how a
  // global lock avoids both owner lockout and a guessing oracle.
  const gate = new AuthGate();
  const tooMany = (reply: { status: (n: number) => { send: (b: unknown) => unknown } }) =>
    reply.status(429).send({ error: "too_many_failed_attempts", message: "Too many failed sign-in attempts. Wait a few minutes, then try again." });
  const notFound = (reply: { status: (n: number) => { send: (b: unknown) => unknown } }, what = "That") =>
    reply.status(404).send({ error: "not_found", message: `${what} doesn't exist any more. Refresh the list and try again.` });
  const clientKey = (req: FastifyRequest) =>
    (config.TRUST_PROXY && typeof req.headers["cf-connecting-ip"] === "string" && req.headers["cf-connecting-ip"]) || req.ip;

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof z.ZodError) {
      // Human message first (clients show it), machine issues kept for detail.
      const message = err.issues.slice(0, 3).map((i) => {
        const field = i.path.filter((x) => typeof x === "string").join(" ");
        if (/^required$/i.test(i.message) && field) return `${field[0]!.toUpperCase()}${field.slice(1)} is required.`;
        if (/too small|at least 1 character/i.test(i.message) && field) return `${field[0]!.toUpperCase()}${field.slice(1)} can't be empty.`;
        return field && !i.message.toLowerCase().includes(field.toLowerCase()) ? `${field}: ${i.message}` : i.message;
      }).join(" ");
      return reply.status(400).send({ error: "validation", message, issues: err.issues });
    }
    if (err instanceof TaskNotFoundError) return notFound(reply, "That task");
    if (err instanceof TaskLineConflictError) return reply.status(409).send({ error: "conflict", message: err.message });
    if (err instanceof NoteConflictError) return reply.status(409).send({ error: "note_conflict", message: "This note changed on disk (maybe in Obsidian) since you opened it. Copy your text, reload, and re-apply.", checksum: err.currentChecksum });
    if (err instanceof VaultPathError) return reply.status(400).send({ error: "invalid_path", message: err.message });
    if (err instanceof ValidationError) return reply.status(400).send({ error: "validation", message: err.message });
    if (err instanceof UndoExpiredError) return reply.status(410).send({ error: "undo_expired", message: err.message });
    if (err instanceof UpdaterMissingError) return reply.status(409).send({ error: "updater_missing", message: err.message });
    if (err instanceof UpdateBusyError) return reply.status(409).send({ error: "update_busy", message: err.message });
    if (err instanceof CaptureError) return reply.status(err.status).send({ error: err.code, message: err.message });
    if (err instanceof InkError) return reply.status(err.status).send({ error: err.code, message: err.message });
    if (err instanceof VaultSyncError) return reply.status(err.status).send({ error: err.code, message: err.message });
    if (err instanceof BackupError) return reply.status(err.status).send({ error: err.code, message: err.message });
    if (err instanceof QuotationError) return reply.status(err.status).send({ error: err.code, message: err.message });
    if (err instanceof AiUnavailableError) {
      return reply.status(err.reason === "busy" ? 429 : 503).send({ error: "ai_unavailable", reason: err.reason, message: err.message });
    }
    // Fastify's own client errors (bad JSON, prototype poisoning, body too large, …) keep their 4xx.
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.status(status).send(status === 413
        ? { error: "payload_too_large", message: "That was too large for the server to accept. Make it smaller and try again." }
        : { error: "bad_request", message: "The server couldn't read that request. Reload the app and try again; if it keeps happening, update the server." });
    }
    app.log.error(err);
    return reply.status(500).send({ error: "internal", message: "The server hit an error. Try again; if it keeps happening, check the server logs." });
  });

  // ------------------------------------------------------------ public: sessions
  // Open mode = loopback install with no main token, no user and no scoped
  // token yet. Creating a user/token closes it (checked per request).
  const authOpen = () => !config.API_TOKEN && !hasUser(db) && !hasActiveToken(db);
  const secret = () => sessionSecret(db);
  /** Signed session (cookie value or Android bearer), with password-change invalidation. */
  const validSessionValue = (value: string | undefined): Session | null => {
    const s = verifySession(config, value, Date.now(), secret());
    if (!s) return null;
    if (s.name) {
      const u = getUserByName(db, s.name);
      if (!u || u.session_version !== s.sv) return null;
    }
    return s;
  };
  const bearerValue = (req: FastifyRequest) =>
    req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : undefined;
  const isMainToken = (value: string | undefined) =>
    !!value && !!config.API_TOKEN && tokenMatches(`Bearer ${value}`, config.API_TOKEN);
  const unauthorized = (reply: { status: (n: number) => { send: (b: unknown) => unknown } }, message: string) =>
    reply.status(401).send({ error: "unauthorized", message });

  app.get("/me", async (req) => {
    const base = { hasUser: hasUser(db), telegramLogin: !!config.TELEGRAM_BOT_TOKEN };
    if (authOpen()) return { authenticated: true, mode: "open", ...base };
    const s = validSessionValue(readCookie(req));
    if (s) return { authenticated: true, mode: s.k, username: s.name ?? null, ...base };
    const presented = bearerValue(req);
    if (isMainToken(presented)) return { authenticated: true, mode: "token", scope: "full", ...base };
    const scoped = presented ? findToken(db, presented) : null;
    if (scoped) return { authenticated: true, mode: "token", scope: scoped.scope, ...base };
    const bs = validSessionValue(presented);
    if (bs) return { authenticated: true, mode: bs.k, username: bs.name ?? null, ...base };
    return { authenticated: false, ...base };
  });

  // Token login (main API token only; scoped tokens are bearer-only and never
  // mint a session). Kept for migration and Android connection restore.
  app.post("/session", async (req, reply) => {
    const key = clientKey(req);
    if (gate.ipLocked(key)) return tooMany(reply);
    const { token } = z.object({ token: z.string().min(1).max(512) }).parse(req.body);
    if (authOpen()) return { ok: true, mode: "open" };
    if (!isMainToken(token)) {
      gate.fail(key);
      return gate.globalLocked() ? tooMany(reply) : unauthorized(reply, "That API token wasn't accepted. Check it and try again.");
    }
    if (!gate.bypassesGlobalLock(key, "token")) return tooMany(reply);
    gate.succeed(key);
    setSessionCookie(req, reply, config, newWebSession(), secret());
    return { ok: true, mode: "web" };
  });

  // Username + password login. Unknown user and wrong password are the same
  // message and the same scrypt work (dummy hash), throttled by the AuthGate.
  app.post("/session/password", async (req, reply) => {
    const key = clientKey(req);
    if (gate.ipLocked(key)) return tooMany(reply);
    const { username, password } = z
      .object({ username: z.string().min(1).max(64), password: z.string().min(1).max(256) })
      .parse(req.body);
    const user = getUserByName(db, username.trim());
    const ok = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !ok) {
      gate.fail(key);
      return gate.globalLocked()
        ? tooMany(reply)
        : unauthorized(reply, "That username or password wasn't accepted. Check them and try again.");
    }
    if (!gate.bypassesGlobalLock(key, "token")) return tooMany(reply);
    gate.succeed(key);
    const sessionToken = setSessionCookie(req, reply, config, newWebSession(user), secret());
    // sessionToken lets the Android app (cross-origin) authenticate as bearer
    // without storing the password; it expires and dies on password change.
    return { ok: true, mode: "web", username: user.username, sessionToken };
  });

  /**
   * First-user setup. Guarded so an unauthenticated stranger cannot take over
   * an install that already has a main token: creating the first user needs
   * the main token (in the body, as bearer, or an existing full session).
   * The only tokenless path is open mode from loopback — an install that is
   * already fully open to whoever can reach it, so this adds no exposure and
   * closes open mode behind the new account.
   */
  const SetupBody = z.object({
    username: z.string().regex(USERNAME_RE, "Use 2–40 letters, numbers, dots, dashes or underscores."),
    password: z.string().min(MIN_PASSWORD, `Password needs at least ${MIN_PASSWORD} characters.`).max(256),
    token: z.string().min(1).max(512).optional(),
  });
  app.post("/setup/user", async (req, reply) => {
    const key = clientKey(req);
    if (gate.ipLocked(key)) return tooMany(reply);
    if (hasUser(db)) return reply.status(409).send({ error: "user_exists", message: "An account already exists. Sign in with it instead." });
    const body = SetupBody.parse(req.body);
    const presented = body.token ?? bearerValue(req);
    const authorized =
      (authOpen() && (isLoopback(req.ip) || req.ip === "::ffff:127.0.0.1")) ||
      isMainToken(presented) ||
      !!validSessionValue(readCookie(req));
    if (!authorized) {
      if (presented) gate.fail(key);
      return gate.globalLocked()
        ? tooMany(reply)
        : unauthorized(reply, "Creating the first account needs your current API token (Settings → Account after signing in with it, or paste it here).");
    }
    if (!gate.bypassesGlobalLock(key, "token")) return tooMany(reply);
    gate.succeed(key);
    const user = await createUser(db, body.username, body.password);
    const sessionToken = setSessionCookie(req, reply, config, newWebSession(user), secret());
    return reply.status(201).send({ ok: true, username: user.username, sessionToken });
  });

  app.post("/session/telegram", async (req, reply) => {
    const key = clientKey(req);
    if (gate.ipLocked(key)) return tooMany(reply);
    if (!config.TELEGRAM_BOT_TOKEN) return reply.status(404).send({ error: "telegram_disabled", message: "Telegram sign-in isn't set up on this server (TELEGRAM_BOT_TOKEN in .env)." });
    const { initData } = z.object({ initData: z.string().min(1).max(8192) }).parse(req.body);
    const user = validateInitData(initData, config.TELEGRAM_BOT_TOKEN);
    if (!user || !config.TELEGRAM_ALLOWED_USER_IDS.includes(user.id)) {
      gate.fail(key);
      return gate.globalLocked() ? tooMany(reply) : unauthorized(reply, "Telegram sign-in wasn't accepted for this account.");
    }
    // Valid signed initData cannot be guessed, so it bypasses a global lock
    // like a session does (see AuthGate).
    gate.succeed(key);
    setSessionCookie(req, reply, config, newTgSession(user.id), secret());
    return { ok: true, mode: "tg", user: { id: user.id, firstName: user.first_name ?? null } };
  });

  app.post("/logout", async (_req, reply) => {
    clearSessionCookie(reply);
    return { ok: true };
  });

  // Google Drive OAuth callback: Google's cross-site redirect carries no
  // session cookie (SameSite=Strict), so this is public and its authority
  // is the encrypted single-use state minted by an authenticated admin.
  // Only a fixed result code goes back in the redirect — no error detail.
  app.get("/backup/drive/callback", async (req, reply) => {
    const q = z.object({
      code: z.string().max(2000).optional(), state: z.string().max(4000).optional(),
      error: z.string().max(200).optional(),
    }).passthrough().parse(req.query ?? {});
    try {
      await handleDriveCallback(ctx, q);
      return reply.redirect("/?drive=connected");
    } catch (e) {
      const code = e instanceof BackupError ? e.code : "drive_failed";
      return reply.redirect(`/?drive_error=${encodeURIComponent(code)}`);
    }
  });

  // ------------------------------------------------------------ protected
  // Read-token minimisation (audit P1-3): a scoped "read" token is for an
  // agent/script reading tasks, notes and projects. It must not bulk-export
  // or read contacts / exact pins / health, even though those ride along in
  // project notes and task cards. Two layers, read-scope only — session,
  // main-token, full-token and Telegram auth are untouched:
  //  1. Gate: sensitive/bulk GETs return 403 read_token_scope.
  //  2. Redact: every other JSON response has phone/pin/quote fields nulled
  //     and ## People / ## Location note sections + maps URLs + phone-like
  //     numbers scrubbed from note bodies/snippets.
  const READ_GATED = new Set([
    "/migration/export", "/export.json", "/vault-sync/list", "/vault-sync/file",
    "/health", "/habits", "/calendar.ics", "/captures",
    "/notifications", "/notifications/schedule", "/notifications/vapid",
    "/antipro", "/shield/status", "/dashboard/work",
  ]);
  const READ_GATED_RE = [
    /^\/projects\/[^/]+\/(people|location|work-info|visits|updates)(\/.*)?$/,
    /^\/notes\/[^/]+\/ink(\/.*)?$/,
    /^\/tasks\/[^/]+\/plan$/,
  ];
  const scrubText = (text: string): string => {
    // Drop ## People / ## Location / ## Updates sections (until the next heading):
    // updates are free text and can carry phone numbers or exact pins.
    const lines = text.split("\n");
    const out: string[] = [];
    let skipping = false;
    for (const line of lines) {
      const heading = line.match(/^(#{1,6})\s+(?:📍\s*)?(People|Locations?|Updates)\b/i);
      if (heading) { skipping = true; out.push(line, "_Hidden from read-only tokens._"); continue; }
      if (skipping && /^#{1,6}\s+/.test(line)) skipping = false;
      if (!skipping) out.push(line);
    }
    return out.join("\n")
      .replace(/https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps|(?:www\.)?google\.[a-z.]+\/maps|maps\.google\.[a-z.]+)\S*/gi, "[hidden location]")
      .replace(/-?\d{1,3}\.\d{5,}\s*,\s*-?\d{1,3}\.\d{5,}/g, "[hidden location]")
      .replace(/\+?\d[\d\s-]{7,}\d/g, (m) => (m.replace(/\D/g, "").length >= 9 ? "[hidden phone]" : m));
  };
  // Topic cost/supplier are commercial detail, redacted like quoteNo;
  // the work dashboard (cost totals + quote numbers) is gated above.
  const NULL_KEYS = new Set(["inquiryPhone", "inquiryLocation", "inquiryLocationUrl", "phone", "locationLabel", "locationUrl", "quoteNo", "cost", "supplier", "costTotal"]);
  const redactForRead = (value: unknown, path: string, key = ""): unknown => {
    if (Array.isArray(value)) return value.map((v) => redactForRead(v, path));
    if (!value || typeof value !== "object") return value;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "quoteNos") out[k] = [];
      else if (NULL_KEYS.has(k)) out[k] = null;
      else if (k === "location") out[k] = v && typeof v === "object" ? { label: null, url: null } : null;
      else if (k === "habits" || k === "backups") out[k] = [];
      else if (k === "transcript") out[k] = "[hidden from read-only tokens]";
      else if (["content", "snippet", "rawLine", "title", "text", "body", "inquiryAnswer"].includes(k) && typeof v === "string") out[k] = scrubText(v);
      else if (path === "/prefs" && k === "name") out[k] = "";
      else if (path === "/settings" && k === "value" && (value as { key?: string }).key === "name") out[k] = "";
      else out[k] = redactForRead(v, path, k);
    }
    return out;
  };
  const isReadScoped = (req: FastifyRequest) => req.authKind === "scoped" && req.tokenScope === "read";
  const apiPath = (req: FastifyRequest) => req.url.split("?")[0]!.replace(/^\/api(?=\/)/, "");

  await app.register(async (api) => {
    api.addHook("onSend", async (req, reply, payload) => {
      if (!isReadScoped(req) || typeof payload !== "string") return payload;
      if (!String(reply.getHeader("content-type") ?? "").includes("application/json")) return payload;
      try {
        const redacted = JSON.stringify(redactForRead(JSON.parse(payload), apiPath(req)));
        reply.removeHeader("content-length");
        return redacted;
      } catch {
        return payload;
      }
    });
    api.addHook("onRequest", async (req, reply) => {
      if (authOpen()) {
        req.authKind = "open";
        return;
      }
      const key = clientKey(req);
      if (gate.ipLocked(key)) return tooMany(reply);
      const presented = bearerValue(req);
      if (presented !== undefined || req.headers.authorization) {
        if (isMainToken(presented)) {
          if (!gate.bypassesGlobalLock(key, "token")) return tooMany(reply);
          gate.succeed(key);
          req.authKind = "main";
          req.tokenScope = "full";
          return;
        }
        const scoped = presented ? findToken(db, presented) : null;
        if (scoped) {
          if (!gate.bypassesGlobalLock(key, "token")) return tooMany(reply);
          gate.succeed(key);
          req.authKind = "scoped";
          req.tokenScope = scoped.scope;
          // Quotation credentials/session: read tokens never touch them,
          // any method (before the generic read-only write refusal).
          if (scoped.scope === "read" && /^\/quotation(\/|$)/.test(apiPath(req))) {
            return reply.status(403).send({ error: "read_token_scope", message: "This read-only token can't access quotation settings. Use a full token or sign in as yourself for that." });
          }
          // Read-only tokens can never write, whatever the route.
          if (scoped.scope === "read" && req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") {
            return reply.status(403).send({ error: "read_only_token", message: "This API token is read-only, so it can't make changes." });
          }
          // Read tokens read tasks/notes/projects (redacted, see onSend);
          // bulk exports, vault download, health/habits, contacts, exact
          // pins and visit files need a full token or a signed-in session.
          if (scoped.scope === "read") {
            const path = apiPath(req);
            if (READ_GATED.has(path) || READ_GATED_RE.some((re) => re.test(path))) {
              return reply.status(403).send({ error: "read_token_scope", message: "This read-only token can't access exports, health, contacts or exact locations. Use a full token or sign in as yourself for that." });
            }
          }
          return;
        }
        // Android username/password login keeps the signed session as bearer.
        const bs = validSessionValue(presented);
        if (bs) {
          gate.succeed(key);
          req.authKind = "session";
          req.session = bs;
          return;
        }
        gate.fail(key);
        return gate.globalLocked() ? tooMany(reply) : unauthorized(reply, "That API token or session wasn't accepted. Sign in again, or check the token.");
      }
      const s = validSessionValue(readCookie(req));
      if (!s) return unauthorized(reply, "You're signed out. Sign in again, then retry.");
      gate.succeed(key);
      // Cookie-authenticated writes must come from our own front-end (CSRF defence on top of SameSite).
      if (req.method !== "GET" && req.method !== "HEAD" && req.headers["x-omnicore"] !== "1") {
        return reply.status(403).send({ error: "csrf", message: "The server refused that request (403). Reload the app and try again." });
      }
      req.authKind = "session";
      req.session = s;
    });

    // --- account admin (Settings → Account). Scoped tokens — even full ones —
    // cannot manage credentials; that needs a session, the main token, or open mode.
    const requireAdmin = (req: FastifyRequest, reply: { status: (n: number) => { send: (b: unknown) => unknown } }) =>
      req.authKind === "scoped"
        ? reply.status(403).send({ error: "admin_only", message: "API tokens can't manage accounts or other tokens. Sign in as yourself to do that." })
        : null;
    const accountView = (req: FastifyRequest) => ({
      username: req.session?.name ?? getUser(db)?.username ?? null,
      hasUser: hasUser(db),
      mainTokenSource: config.API_TOKEN ? (config.API_TOKEN_SOURCE ?? "env") : "none",
      tokens: listTokens(db).map((t) => ({
        id: t.id,
        name: t.name,
        scope: t.scope,
        createdAt: t.created_at,
        lastUsedAt: t.last_used_at,
        revokedAt: t.revoked_at,
        expiresAt: t.expires_at,
      })),
    });

    api.get("/account", async (req, reply) => requireAdmin(req, reply) ?? accountView(req));

    api.post("/account/user", async (req, reply) => {
      const denied = requireAdmin(req, reply);
      if (denied) return denied;
      if (hasUser(db)) return reply.status(409).send({ error: "user_exists", message: "An account already exists." });
      const body = SetupBody.omit({ token: true }).parse(req.body);
      const user = await createUser(db, body.username, body.password);
      const sessionToken = setSessionCookie(req, reply, config, newWebSession(user), secret());
      return reply.status(201).send({ ok: true, sessionToken, ...accountView(req) });
    });

    api.post("/account/password", async (req, reply) => {
      const denied = requireAdmin(req, reply);
      if (denied) return denied;
      const body = z
        .object({
          username: z.string().min(1).max(64).optional(),
          currentPassword: z.string().min(1).max(256),
          newPassword: z.string().min(MIN_PASSWORD, `Password needs at least ${MIN_PASSWORD} characters.`).max(256),
        })
        .parse(req.body);
      const name = body.username ?? req.session?.name;
      const user = name ? getUserByName(db, name) : null;
      const ok = await verifyPassword(body.currentPassword, user?.password_hash ?? DUMMY_HASH);
      if (!user || !ok) return unauthorized(reply, "That current password wasn't accepted. Check it and try again.");
      const updated = await changePassword(db, user, body.newPassword);
      // Re-issue this session at the new version; every other user session is dead.
      const sessionToken = setSessionCookie(req, reply, config, newWebSession(updated), secret());
      return { ok: true, username: updated.username, sessionToken };
    });

    api.post("/account/tokens", async (req, reply) => {
      const denied = requireAdmin(req, reply);
      if (denied) return denied;
      const body = z
        .object({
          name: z.string().trim().min(1).max(60),
          scope: z.enum(["read", "full"]),
          // Optional expiry: days from now (UI) or an explicit future instant.
          expiresInDays: z.number().int().min(1).max(3650).optional(),
          expiresAt: z.string().datetime({ offset: true }).optional(),
        })
        .parse(req.body);
      if (body.expiresAt && body.expiresInDays)
        return reply.status(400).send({ error: "validation", message: "Give expiresAt or expiresInDays, not both." });
      const expiresAt = body.expiresAt ? new Date(body.expiresAt).toISOString()
        : body.expiresInDays ? new Date(Date.now() + body.expiresInDays * 86_400_000).toISOString() : null;
      if (expiresAt && Date.parse(expiresAt) <= Date.now())
        return reply.status(400).send({ error: "validation", message: "Token expiry must be in the future." });
      const { row, token } = createToken(db, body.name, body.scope, expiresAt);
      return reply.status(201).send({
        token, // shown once; only its sha256 is stored
        id: row.id,
        name: row.name,
        scope: row.scope,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        ...accountView(req),
      });
    });

    api.delete<{ Params: { id: string } }>("/account/tokens/:id", async (req, reply) => {
      const denied = requireAdmin(req, reply);
      if (denied) return denied;
      if (!revokeToken(db, req.params.id)) return notFound(reply, "That token");
      return { ok: true, ...accountView(req) };
    });

    api.post("/account/rotate-main-token", async (req, reply) => {
      const denied = requireAdmin(req, reply);
      if (denied) return denied;
      const token = newMainToken();
      const { envOverride } = rotateMainToken(config, token);
      // The signing key derives from the main token, so all old sessions just
      // died; re-issue this one (preserving the signed-in user, if any).
      const user = req.session?.name ? getUserByName(db, req.session.name) : null;
      const sessionToken = setSessionCookie(req, reply, config, newWebSession(user ?? undefined), secret());
      return {
        ok: true,
        token, // shown once
        sessionToken,
        envOverride,
        warning: envOverride
          ? "API_TOKEN is set in .env, so it will win again when the server restarts. Remove API_TOKEN from .env to keep this new token (it is saved in data/api-token)."
          : null,
        ...accountView(req),
      };
    });

    const nag = () => ctx.nag;

    // --- views for the UI
    api.get("/today", async () => todayView(db, config.TIMEZONE));
    api.get("/today/board", async () => todayBoard(db, nag()));
    // Work dashboard aggregate (stale/waiting/overdue/follow-ups/costs).
    // Read-token gated: it carries quote numbers and cost totals.
    api.get("/dashboard/work", async () => workDashboard(db, nag()));
    api.get("/upcoming", async (req) => {
      const { days } = z.object({ days: z.coerce.number().int().min(1).max(90).default(14) }).parse(req.query);
      return upcoming(db, nag(), days);
    });
    api.get("/inbox", async () => inbox(db, nag()));
    api.get("/inquiries", async () => { await ctx.tasks.migrateLegacyInquiryContacts(); return inquiries(db, nag()); });
    api.get("/board", async () => board(db, nag()));
    // Drag-reorder any manual task list (board column, today group, upcoming
    // day, agenda, focus, inbox). Scope is allow-listed; ids must exist.
    api.post("/reorder", async (req) => {
      const body = z.object({ scope: z.string().regex(ORDER_SCOPE_RE), order: z.array(z.string().min(1).max(128)).max(2000) }).parse(req.body);
      const existing = new Set(db.select({ id: tasks.id }).from(tasks).all().map((t) => t.id));
      if (new Set(body.order).size !== body.order.length || body.order.some((id) => !existing.has(id)))
        throw new ValidationError("That list changed while you were dragging — refresh and try again.");
      saveTaskOrder(db, body.scope, body.order);
      return { scope: body.scope, order: body.order };
    });
    api.post("/projects/reorder", async (req) => {
      const body = z.object({ order: z.array(z.string().min(1).max(128)).max(2000), area: z.enum(["work", "personal"]).optional() }).parse(req.body);
      return ctx.tasks.reorderProjects(body.order, body.area);
    });
    api.post("/habits/reorder", async (req) =>
      reorderHabits(ctx, z.object({ order: z.array(z.string().min(1).max(128)).max(2000) }).parse(req.body).order),
    );
    api.get("/search", async (req) => search(db, z.object({ q: z.string().max(200) }).parse(req.query).q, nag()));
    api.post("/parse", async (req) => parsePreview(Text(2000).parse(req.body).text, config.TIMEZONE, new Date(), db.select({ slug: projects.slug, title: projects.title }).from(projects).all()));
    api.get("/config", async () => ({
      timezone: config.TIMEZONE,
      nag: { intervals: config.NAG_INTERVALS, quietHours: config.NAG_QUIET_HOURS, defaultDueTime: config.NAG_DEFAULT_DUE_TIME },
      telegram: !!config.TELEGRAM_BOT_TOKEN,
      vaultName: ctx.vault.root.split(/[\\/]/).pop() ?? "vault",
    }));

    // --- tasks
    api.get("/tasks", async (req) => {
      const q = TaskQuery.parse(req.query);
      return listTasks(db, { ...q, projectSlug: q.project });
    });
    api.get<{ Params: { id: string } }>("/tasks/:id", async (req) => ctx.tasks.get(req.params.id));
    api.get<{ Params: { id: string } }>("/tasks/:id/detail", async (req, reply) => taskDetail(db, req.params.id, nag()) ?? notFound(reply));
    api.post("/tasks", async (req, reply) => reply.status(201).send(await ctx.tasks.create(CreateTask.parse(req.body))));
    api.post("/tasks/many", async (req, reply) => reply.status(201).send({ tasks: await ctx.tasks.createMany(CreateTask.parse(req.body)) }));
    api.patch<{ Params: { id: string } }>("/tasks/:id", async (req) => ctx.tasks.update(req.params.id, PatchTask.parse(req.body)));
    api.post<{ Params: { id: string; action: string } }>("/tasks/:id/actions/:action", async (req) => {
      const action = z.enum(TASK_ACTIONS).parse(req.params.action);
      return applyTaskAction(ctx.tasks, req.params.id, action, { tomorrowTime: config.TOMORROW_TIME });
    });
    api.delete<{ Params: { id: string } }>("/tasks/:id", async (req) => ctx.tasks.delete(req.params.id));
    api.post("/undo", async (req) => ctx.tasks.restore(z.object({ token: z.string().min(8).max(64) }).parse(req.body).token));
    api.post<{ Params: { id: string } }>("/tasks/:id/inquiry/answer", async (req) =>
      ctx.tasks.answerInquiry(req.params.id, Text(4000).parse(req.body).text),
    );
    api.post<{ Params: { id: string } }>("/tasks/:id/inquiry/to-task", async (req) =>
      ctx.tasks.convertInquiryToTask(req.params.id),
    );
    api.post<{ Params: { id: string } }>("/tasks/:id/inquiry/to-note", async (req) =>
      ctx.tasks.convertInquiryToNote(req.params.id),
    );
    api.post<{ Params: { id: string } }>("/tasks/:id/remarks", async (req) =>
      ctx.tasks.addRemark(req.params.id, Text(4000).parse(req.body).text, req.session?.k === "tg" ? "telegram" : "web"),
    );
    // Follow-up (0.9.26): intervalDays (check back if no update for N days)
    // or date (fires that day regardless). Exactly one; service validates.
    const FollowUpBody = z.object({
      intervalDays: z.number().int().min(1).max(365).nullish(),
      date: IsoDate.nullish(),
    }).strict();
    const SnoozeBody = z.object({ days: z.number().int().min(1).max(365) }).strict();
    api.put<{ Params: { id: string } }>("/tasks/:id/follow-up", async (req) =>
      ctx.tasks.setTaskFollowUp(req.params.id, FollowUpBody.parse(req.body)));
    api.delete<{ Params: { id: string } }>("/tasks/:id/follow-up", async (req) =>
      ctx.tasks.setTaskFollowUp(req.params.id, null));
    api.post<{ Params: { id: string } }>("/tasks/:id/follow-up/snooze", async (req) =>
      ctx.tasks.snoozeTaskFollowUp(req.params.id, SnoozeBody.parse(req.body).days));
    // Topic meta (0.9.26): partial PUT — omitted fields keep their
    // value, null clears a field; {label:null} alone (or a null body)
    // clears the whole meta. updatedAt is accepted and ignored so a
    // client can PUT back the meta it read. Label syncs status in the
    // service; waiting_client starts a 3-day follow-up if none exists.
    const TopicBody = z.object({
      label: z.enum(TOPIC_LABELS).nullish(),
      cost: z.number().min(0).max(1e12).nullish(),
      material: z.string().trim().max(500).nullish(),
      supplier: z.string().trim().max(500).nullish(),
      dependsOnId: z.string().trim().max(128).nullish(),
      updatedAt: z.string().max(64).nullish(),
    }).strict();
    api.put<{ Params: { id: string } }>("/tasks/:id/topic", async (req) => {
      if (req.body === null) return ctx.tasks.setTopicMeta(req.params.id, null);
      const { updatedAt: _ignored, ...input } = TopicBody.parse(req.body);
      const defined = Object.entries(input).filter(([, v]) => v !== undefined);
      if (input.label === null && defined.length === 1) return ctx.tasks.setTopicMeta(req.params.id, null);
      return ctx.tasks.setTopicMeta(req.params.id, input);
    });

    // --- projects & notes
    api.get("/projects", async () => projectStats(db, nag()));
    api.post("/projects", async (req, reply) => {
      const { name, area } = z.object({ name: z.string().trim().min(1).max(80), area: z.enum(["work", "personal"]).optional() }).parse(req.body);
      const r = await ctx.tasks.createProject(name, new Date(), { area });
      const stats = projectStats(db, nag()).find((p) => p.slug === r.slug);
      return reply.status(r.created ? 201 : 200).send({ ...stats, path: r.path, created: r.created });
    });
    api.delete<{ Params: { slug: string }; Querystring: { keepTasks?: string } }>("/projects/:slug", async (req) =>
      ctx.tasks.deleteProject(req.params.slug, { keepTasks: req.query.keepTasks !== "false" && req.query.keepTasks !== "0" }),
    );
    api.get<{ Params: { slug: string } }>("/projects/:slug", async (req, reply) => {
      const p = db.select().from(projects).where(eq(projects.slug, req.params.slug)).get();
      if (!p) return notFound(reply);
      const people = await ctx.tasks.listPeople(p.slug);
      const location = await ctx.tasks.getProjectLocation(p.slug);
      const workInfo = await ctx.tasks.getProjectWorkInfo(p.slug);
      const rows = listTasks(db, { projectSlug: p.slug, limit: 2000, manualOrder: true }).filter((t) => t.status !== "cancelled" && !t.parentTaskId);
      const cards = toCards(db, rows, nag());
      return {
        ...projectStats(db, nag()).find((x) => x.slug === p.slug),
        openTasks: cards.filter((t) => t.kind === "task" && t.status !== "done"),
        doneTasks: cards.filter((t) => t.kind === "task" && t.status === "done"),
        inquiries: cards.filter((t) => t.kind === "inquiry" && t.status !== "done"),
        people,
        location,
        workInfo,
        followUp: parseFollowUp(p.followUp),
      };
    });

    // Topic template: create the missing topics in this project
    // (existing titles deduped case-insensitively). Returns
    // {created: Task[], skipped: string[]}.
    api.post<{ Params: { slug: string } }>("/projects/:slug/template", async (req, reply) => {
      const body = z.object({
        topics: z.array(z.string().trim().min(1).max(500)).min(1).max(100),
      }).parse(req.body);
      const r = await ctx.tasks.applyProjectTemplate(req.params.slug, body.topics);
      return reply.status(r.created.length ? 201 : 200).send(r);
    });
    api.post<{ Params: { slug: string } }>("/projects/:slug/ideas/reorder", async (req) =>
      ctx.tasks.reorderIdeas(req.params.slug, z.object({ order: z.array(z.string().min(1).max(128)).max(2000) }).parse(req.body).order),
    );
    api.post<{ Params: { slug: string } }>("/projects/:slug/reorder", async (req) =>
      ctx.tasks.reorderProjectTasks(req.params.slug, z.object({ order: z.array(z.string().min(1).max(128)).max(2000) }).parse(req.body).order),
    );

    // --- project people (## People in the project note = project info)
    const PersonBody = z.object({
      name: z.string().trim().min(1).max(120),
      role: z.string().trim().max(60).nullish(),
      phone: z.string().trim().max(40).nullish(),
      location: z.string().trim().max(200).nullish(), // old client: converted to project location
    });
    api.get<{ Params: { slug: string } }>("/projects/:slug/people", async (req) =>
      ({ people: await ctx.tasks.listPeople(req.params.slug) }));
    api.post<{ Params: { slug: string } }>("/projects/:slug/people", async (req, reply) =>
      reply.status(201).send(await ctx.tasks.addPerson(req.params.slug, PersonBody.parse(req.body))));
    api.patch<{ Params: { slug: string; id: string } }>("/projects/:slug/people/:id", async (req) =>
      ctx.tasks.updatePerson(req.params.slug, req.params.id, PersonBody.partial().parse(req.body)));
    api.delete<{ Params: { slug: string; id: string } }>("/projects/:slug/people/:id", async (req) =>
      ctx.tasks.deletePerson(req.params.slug, req.params.id));
    const LocationBody = z.object({
      label: z.string().trim().nullish(), // no length bound here: service enforces the 10000 growth cap, and an unchanged merged label of any size must reach it (UI also omits an unchanged label)
      url: z.string().trim().max(500).nullish(),
    });
    api.put<{ Params: { slug: string } }>("/projects/:slug/area", async (req) =>
      ctx.tasks.setProjectArea(req.params.slug, z.object({ area: z.enum(["work", "personal"]) }).parse(req.body).area));
    api.get<{ Params: { slug: string } }>("/projects/:slug/location", async (req) =>
      ctx.tasks.getProjectLocation(req.params.slug));
    api.put<{ Params: { slug: string } }>("/projects/:slug/location", async (req) =>
      ctx.tasks.setProjectLocation(req.params.slug, LocationBody.parse(req.body)));
    const WorkInfoBody = z.object({
      workType: z.string().trim().max(500).nullish(),
      quoteNo: z.string().trim().max(500).nullish(),
    });
    api.get<{ Params: { slug: string } }>("/projects/:slug/work-info", async (req) =>
      ctx.tasks.getProjectWorkInfo(req.params.slug));
    api.put<{ Params: { slug: string } }>("/projects/:slug/work-info", async (req) =>
      ctx.tasks.setProjectWorkInfo(req.params.slug, WorkInfoBody.parse(req.body)));
    api.put<{ Params: { slug: string } }>("/projects/:slug/follow-up", async (req) =>
      ctx.tasks.setProjectFollowUp(req.params.slug, FollowUpBody.parse(req.body)));
    api.delete<{ Params: { slug: string } }>("/projects/:slug/follow-up", async (req) =>
      ctx.tasks.setProjectFollowUp(req.params.slug, null));
    api.post<{ Params: { slug: string } }>("/projects/:slug/follow-up/snooze", async (req) =>
      ctx.tasks.snoozeProjectFollowUp(req.params.slug, SnoozeBody.parse(req.body).days));

    // --- project ideas (## Ideas in the project note)
    const IdeaBody = z.object({ text: z.string().trim().min(1).max(2000), topic: z.string().trim().max(60).nullish(), pinned: z.boolean().optional() });
    api.get<{ Params: { slug: string }; Querystring: { q?: string } }>("/projects/:slug/ideas", async (req) =>
      ({ ideas: await ctx.tasks.listIdeas(req.params.slug, req.query.q ?? "") }));
    api.post<{ Params: { slug: string } }>("/projects/:slug/ideas", async (req, reply) =>
      reply.status(201).send(await ctx.tasks.addIdea(req.params.slug, IdeaBody.parse(req.body))));
    api.patch<{ Params: { slug: string; id: string } }>("/projects/:slug/ideas/:id", async (req) =>
      ctx.tasks.updateIdea(req.params.slug, req.params.id, IdeaBody.partial().parse(req.body)));
    api.delete<{ Params: { slug: string; id: string } }>("/projects/:slug/ideas/:id", async (req) =>
      ctx.tasks.deleteIdea(req.params.slug, req.params.id));
    api.post<{ Params: { slug: string; id: string } }>("/projects/:slug/ideas/:id/convert", async (req, reply) => {
      const r = await ctx.tasks.convertIdea(req.params.slug, req.params.id);
      return reply.status(201).send({ idea: r.idea, task: toCards(db, [r.task], nag())[0] });
    });

    // --- project updates (## Updates in the project note; generic log,
    // separate from per-topic remarks). Read-token gated above: free text
    // can carry phones/pins, same as visit reports.
    const UpdateBody = z.object({ text: z.string().trim().min(1).max(2000) });
    api.get<{ Params: { slug: string } }>("/projects/:slug/updates", async (req) =>
      ({ updates: await ctx.tasks.listProjectUpdates(req.params.slug) }));
    api.post<{ Params: { slug: string } }>("/projects/:slug/updates", async (req, reply) =>
      reply.status(201).send(await ctx.tasks.addProjectUpdate(req.params.slug, UpdateBody.parse(req.body))));
    api.patch<{ Params: { slug: string; id: string } }>("/projects/:slug/updates/:id", async (req) =>
      ctx.tasks.updateProjectUpdate(req.params.slug, req.params.id, UpdateBody.parse(req.body)));
    api.delete<{ Params: { slug: string; id: string } }>("/projects/:slug/updates/:id", async (req) =>
      ctx.tasks.deleteProjectUpdate(req.params.slug, req.params.id));

    // --- project visit reports (## Visit reports in the project note)
    const VisitBody = z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      site: z.string().trim().min(1).max(200),
      who: z.string().trim().max(200).nullish(),
      purpose: z.string().trim().max(500).nullish(),
      comments: z.string().max(4000).nullish(),
      followUp: z.string().trim().max(500).nullish(),
      followUpDue: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
    });
    api.get<{ Params: { slug: string }; Querystring: { site?: string } }>("/projects/:slug/visits", async (req) =>
      ctx.tasks.listVisits(req.params.slug, { site: req.query.site }));
    api.post<{ Params: { slug: string } }>("/projects/:slug/visits", async (req, reply) =>
      reply.status(201).send(await ctx.tasks.addVisit(req.params.slug, VisitBody.parse(req.body))));
    api.patch<{ Params: { slug: string; id: string } }>("/projects/:slug/visits/:id", async (req) =>
      ctx.tasks.updateVisit(req.params.slug, req.params.id, VisitBody.partial().parse(req.body)));
    api.delete<{ Params: { slug: string; id: string } }>("/projects/:slug/visits/:id", async (req) =>
      ctx.tasks.deleteVisit(req.params.slug, req.params.id));
    // Photos / files for one visit: stored in vault/assets/visits/, embedded
    // in the visit block. Allowlisted types, 10 MB cap, sanitised name.
    const ATTACH_EXT = new Set(["jpg", "jpeg", "png", "gif", "webp", "heic", "pdf", "doc", "docx", "xls", "xlsx", "txt", "csv"]);
    api.post<{ Params: { slug: string; id: string } }>("/projects/:slug/visits/:id/attachments", { bodyLimit: 16 * 1024 * 1024 }, async (req, reply) => {
      const body = z.object({
        filename: z.string().trim().min(1).max(200),
        contentBase64: z.string().min(1).max(14_500_000),
      }).parse(req.body);
      const ext = (body.filename.split(".").pop() ?? "").toLowerCase();
      if (!ATTACH_EXT.has(ext)) {
        return reply.status(400).send({ error: "bad_attachment", message: `That file type (.${ext || "?"}) can't be attached. Photos, PDF, Word, Excel, text and CSV are allowed.` });
      }
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body.contentBase64)) {
        return reply.status(400).send({ error: "bad_attachment", message: "That file could not be read. Try attaching it again." });
      }
      const data = Buffer.from(body.contentBase64, "base64");
      if (!data.length || data.length > 10 * 1024 * 1024) {
        return reply.status(413).send({ error: "attachment_too_large", message: "Attachments must be at most 10 MB." });
      }
      // Visit must exist before anything is written to the vault.
      const { visits } = await ctx.tasks.listVisits(req.params.slug);
      if (!visits.some((v) => v.id === req.params.id)) return notFound(reply);
      const safe = body.filename.replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "attachment";
      const vaultPath = `assets/visits/${req.params.id}-${randomBytes(3).toString("hex")}-${safe}.${ext}`;
      await ctx.vault.writeBinaryAtomic(vaultPath, data);
      return reply.status(201).send(await ctx.tasks.addVisitAttachment(req.params.slug, req.params.id, vaultPath));
    });
    api.get<{ Params: { slug: string; id: string }; Querystring: { path?: string } }>("/projects/:slug/visits/:id/attachment", async (req, reply) => {
      const wanted = req.query.path ?? "";
      const { visits } = await ctx.tasks.listVisits(req.params.slug);
      const visit = visits.find((v) => v.id === req.params.id);
      // Only files actually attached to this visit are downloadable.
      if (!visit || !visit.attachments.includes(wanted) || !wanted.startsWith("assets/visits/")) return notFound(reply);
      const root = await realpath(ctx.vault.root);
      const file = await realpath(join(root, wanted)).catch(() => null);
      if (!file || !file.startsWith(join(root, "assets", "visits") + sep)) return notFound(reply);
      const name = wanted.split("/").pop() ?? "attachment";
      return reply.type("application/octet-stream")
        .header("content-disposition", `attachment; filename="${name.replace(/"/g, "")}"`)
        .header("cache-control", "private, no-store")
        .send(await readFile(file));
    });
    // Export for boss / internal: Excel sheet or PDF.
    api.get<{ Params: { slug: string }; Querystring: { format?: string; audience?: string; site?: string } }>(
      "/projects/:slug/visits/export", async (req, reply) => {
        const format = req.query.format === "pdf" ? "pdf" : "xlsx";
        const audience: VisitAudience = req.query.audience === "internal" ? "internal" : "boss";
        const proj = db.select().from(projects).where(eq(projects.slug, req.params.slug)).get();
        if (!proj) return notFound(reply);
        const { visits } = await ctx.tasks.listVisits(req.params.slug, { site: req.query.site });
        const stamp = new Date().toISOString().slice(0, 10);
        const filename = `${req.params.slug}-visit-reports-${audience}-${stamp}.${format}`;
        const body = format === "pdf" ? visitsPdf(proj.title, visits, audience) : visitsXlsx(proj.title, visits, audience);
        return reply
          .type(format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
          .header("content-disposition", `attachment; filename="${filename}"`)
          .send(body);
      });

    // What the quick-add box suggests: projects and tags already in use.
    api.get("/suggest", async () => ({
      projects: db.select({ slug: projects.slug, title: projects.title, area: projects.area }).from(projects).orderBy(asc(projects.title)).all(),
      tags: (db.$client.prepare("SELECT value AS tag, count(*) AS n FROM tasks, json_each(tasks.tags) WHERE value NOT LIKE 'project/%' GROUP BY value ORDER BY n DESC LIMIT 30").all() as { tag: string }[]).map((r) => r.tag),
    }));
    api.get("/notes", async () =>
      db.select({ id: notes.id, title: notes.title, path: notes.path, updatedAt: notes.updatedAt }).from(notes).orderBy(asc(notes.path)).all(),
    );
    api.get("/notes/by-path", async (req, reply) => {
      const { path } = z.object({ path: VaultPath }).parse(req.query);
      const n = db.select({ id: notes.id }).from(notes).where(eq(notes.path, path)).get();
      return n ? noteDetail(db, n.id, nag()) : notFound(reply);
    });
    api.get<{ Params: { id: string } }>("/notes/:id", async (req, reply) => noteDetail(db, req.params.id, nag()) ?? notFound(reply));
    api.put<{ Params: { id: string } }>("/notes/:id", async (req, reply) => {
      const body = z.object({ content: z.string().max(512 * 1024), checksum: z.string().regex(/^[0-9a-f]{64}$/) }).parse(req.body);
      const n = db.select({ path: notes.path }).from(notes).where(eq(notes.id, req.params.id)).get();
      if (!n) return notFound(reply);
      await ctx.tasks.writeNote(n.path, body.content, body.checksum);
      return noteDetail(db, req.params.id, nag());
    });
    api.delete<{ Params: { id: string } }>("/notes/:id", async (req, reply) => {
      const n = db.select().from(notes).where(eq(notes.id, req.params.id)).get();
      if (!n) return notFound(reply);
      return ctx.tasks.deleteNote(n.path);
    });
    api.post("/notes", async (req, reply) => {
      const body = z.object({ title: z.string().trim().min(1).max(200), content: z.string().max(512 * 1024).default("") }).parse(req.body);
      const path = await ctx.tasks.captureNote(body.title, body.content);
      const n = db.select({ id: notes.id }).from(notes).where(eq(notes.path, path)).get();
      return reply.status(201).send(n ? noteDetail(db, n.id, nag()) : { path });
    });
    // --- stylus ink attached to a note (PNG + editable strokes in vault/assets/ink/)
    const notePath = (id: string) => db.select({ path: notes.path }).from(notes).where(eq(notes.id, id)).get()?.path ?? null;
    api.post<{ Params: { id: string } }>("/notes/:id/ink", { bodyLimit: 16 * 1024 * 1024 }, async (req, reply) => {
      const path = notePath(req.params.id);
      if (!path) return notFound(reply);
      return reply.status(201).send(await saveInk(ctx, path, SaveInkBody.parse(req.body)));
    });
    api.get<{ Params: { id: string; inkId: string } }>("/notes/:id/ink/:inkId", async (req, reply) => {
      const path = notePath(req.params.id);
      if (!path) return notFound(reply);
      return { inkId: req.params.inkId, doc: await loadInkDoc(ctx, path, req.params.inkId) };
    });
    api.get<{ Params: { id: string; inkId: string } }>("/notes/:id/ink/:inkId/png", async (req, reply) => {
      const path = notePath(req.params.id);
      if (!path) return notFound(reply);
      const png = await loadInkPng(ctx, path, req.params.inkId);
      // Re-saving an edited drawing overwrites the same file, so never cache it.
      return reply.type("image/png").header("cache-control", "private, no-store").send(png);
    });
    // Ink for one task: same drawing files, embedded under that task's line
    // in its note (projects are notes, so project Draw is note Draw).
    api.post<{ Params: { id: string } }>("/tasks/:id/ink", { bodyLimit: 16 * 1024 * 1024 }, async (req, reply) => {
      const t = taskDetail(db, req.params.id, nag());
      if (!t?.notePath) return notFound(reply);
      return reply.status(201).send({ ...(await saveInk(ctx, t.notePath, SaveInkBody.parse(req.body), { afterAnchor: t.anchor })), noteId: t.noteId, notePath: t.notePath });
    });
    api.post("/log", async (req) => ({ path: await ctx.tasks.appendLog(Text(4000).parse(req.body).text) }));

    api.get("/version", async () => ({ ...updateInfo(), repo: config.UPDATE_CHECK_REPO ?? null, updateCommand: "scripts/update.sh", dockerUpdate: "docker compose pull && docker compose up -d" }));

    // --- settings (Settings page) and system info
    api.get("/prefs", async () => ctx.settings.prefs());
    api.get("/settings", async () => ({
      groups: ctx.settings.describe(ctx.appliedSettings),
      timezones: Intl.supportedValuesOf("timeZone"),
      canRestart: process.env.OMNICORE_DOCKER === "1",
    }));
    api.put("/settings", async (req, reply) => {
      const body = z.object({ values: z.record(z.string().min(1).max(64), z.union([z.string().max(200), z.null()])).refine((v) => Object.keys(v).length <= 50, "too many settings at once") }).parse(req.body);
      try {
        const r = ctx.settings.set(body.values);
        // Read-per-use settings take effect now.
        if ("tomorrowTime" in body.values) config.TOMORROW_TIME = ctx.settings.get("tomorrowTime");
        return { ...r, groups: ctx.settings.describe(ctx.appliedSettings) };
      } catch (e) {
        if (e instanceof SettingError) return reply.status(400).send({ error: "invalid_setting", message: e.message });
        throw e;
      }
    });
    api.post("/settings/restart", async (_req, reply) => {
      if (process.env.OMNICORE_DOCKER !== "1") return reply.status(409).send({ error: "manual_restart", message: "Restart the app yourself to apply (outside Docker it can't restart itself)." });
      setTimeout(() => process.kill(process.pid, "SIGTERM"), 400).unref();
      return { restarting: true };
    });
    api.post("/reminders/pause", async (req) => {
      const { minutes } = z.object({ minutes: z.number().int().min(0).max(14 * 24 * 60) }).parse(req.body);
      ctx.settings.pause(minutes ? new Date(Date.now() + minutes * 60_000) : null);
      return { pausedUntil: ctx.settings.pausedUntil() };
    });
    // --- quotation site: stored login + server-side auto-auth open.
    // Password/session are encrypted internal settings, never returned;
    // read tokens are gated from all of /quotation/* in onRequest above.
    api.get("/quotation/settings", async () => quotationSettings(ctx));
    api.put("/quotation/settings", async (req) =>
      saveQuotationSettings(ctx, z.object({
        url: z.string().max(500).optional(),
        username: z.string().max(200).optional(),
        password: z.string().max(500).optional(),
      }).strict().parse(req.body ?? {})));
    api.delete("/quotation/settings", async () => clearQuotationCredentials(ctx));
    api.post("/quotation/open", async (req) =>
      openQuotation(ctx, (req.body as { quoteNo?: unknown } | null)?.quoteNo));

    api.get("/system", async () => {
      // The updater helper (git/image) and the GitHub release cache are two
      // sources; if they disagree (helper says "available" but the cached
      // latest is not newer than running) or the cache is old, refresh the
      // GitHub side so "Latest version" never shows a stale release next to
      // an "update ready" button for that same version.
      const updater = updaterStatus(updateDir(config.DATABASE_PATH));
      if (config.UPDATE_CHECK_REPO && (updateCheckStale(10 * 60_000) || (updater.state === "available" && !updateInfo().updateAvailable)))
        await checkForUpdate(config.UPDATE_CHECK_REPO, config.GITHUB_API_ROOT);
      return {
      version: updateInfo(),
      updateCommand: "scripts/update.sh",
      telegram: { status: opts.telegramStatus?.() ?? "disabled", miniApp: !!getMiniAppUrl() },
      ai: { ...aiFeatures(ctx), model: config.AI_PROVIDER === "none" ? null : config.AI_CHAT_MODEL },
      counts: {
        tasks: (db.$client.prepare("SELECT count(*) AS n FROM tasks WHERE status NOT IN ('done','cancelled')").get() as { n: number }).n,
        done: (db.$client.prepare("SELECT count(*) AS n FROM tasks WHERE status = 'done'").get() as { n: number }).n,
        notes: (db.$client.prepare("SELECT count(*) AS n FROM notes").get() as { n: number }).n,
        projects: (db.$client.prepare("SELECT count(*) AS n FROM projects").get() as { n: number }).n,
      },
      backups: listBackups(config.DATABASE_PATH).slice(0, 5),
      docker: process.env.OMNICORE_DOCKER === "1",
      updater,
      };
    });
    api.post("/backup", async () => backupNow(config.DATABASE_PATH));
    // --- OpenQuran -> OmniCore: queued reading events log to the Quran
    // habit, idempotent by event id (docs/API.md). Any authenticated write
    // token works (scoped "full" included; read-only is blocked above) so
    // OpenQuran can hold its own scoped token.
    // Exact OpenQuran contract (51101fd): Bearer + x-omnicore: 1,
    // one event per day, response carries accepted_ids/acked_ids.
    const openQuranImport = async (req: FastifyRequest) =>
      importOpenQuranEvents(ctx, parseOpenQuranPayload(req.body));
    api.post("/integrations/openquran/reading-events", { bodyLimit: 2 * 1024 * 1024 }, openQuranImport);
    api.post("/integrations/openquran/events", { bodyLimit: 2 * 1024 * 1024 }, openQuranImport);

    // --- Encrypted S3 / Sia (s3d) backup, per user: own target, own
    // private key, no shared key. Scoped tokens may not manage backups
    // (same admin rule as account credentials).
    const backupUser = (req: FastifyRequest, reply: { status: (n: number) => { send: (b: unknown) => unknown } }) =>
      requireAdmin(req, reply) ?? backupOwner(req.session);
    api.get("/backup/s3", async (req, reply) => {
      const owner = backupUser(req, reply); if (typeof owner !== "string") return owner;
      return backupStatus(ctx, owner);
    });
    api.put("/backup/s3", async (req, reply) => {
      const owner = backupUser(req, reply); if (typeof owner !== "string") return owner;
      return saveBackupTarget(ctx, owner, BackupTargetSchema.parse(req.body));
    });
    api.post("/backup/s3/test", async (req, reply) => {
      const owner = backupUser(req, reply); if (typeof owner !== "string") return owner;
      return testBackupTarget(ctx, owner);
    });
    api.post("/backup/s3/key", async (req, reply) => {
      const owner = backupUser(req, reply); if (typeof owner !== "string") return owner;
      const body = z.object({ passphrase: z.string().min(1).max(256) }).strict().parse(req.body);
      // Raw key returned once for export; only the wrapped copy is stored.
      return reply.status(201).send(generateBackupKey(ctx, owner, body.passphrase));
    });
    api.post("/backup/s3/key/import", async (req, reply) => {
      const owner = backupUser(req, reply); if (typeof owner !== "string") return owner;
      const body = z.object({ keyFile: z.string().min(1).max(4096), passphrase: z.string().min(1).max(256) }).strict().parse(req.body);
      return importBackupKey(ctx, owner, body.keyFile, body.passphrase);
    });
    const UnlockBody = z.object({
      passphrase: z.string().min(1).max(256).optional(),
      keyFile: z.string().min(1).max(4096).optional(),
    }).strict();
    api.post("/backup/s3/run", async (req, reply) => {
      const owner = backupUser(req, reply); if (typeof owner !== "string") return owner;
      const body = UnlockBody.parse(req.body ?? {});
      return runEncryptedBackup(ctx, owner, body.passphrase, body.keyFile);
    });
    api.post("/backup/s3/restore", async (req, reply) => {
      const owner = backupUser(req, reply); if (typeof owner !== "string") return owner;
      const body = UnlockBody.extend({ object: z.string().trim().min(1).max(1000).optional() }).parse(req.body ?? {});
      return restoreEncryptedBackup(ctx, owner, body);
    });
    // --- Encrypted Google Drive backup (appDataFolder), per user: same
    // private key/archive as S3, own Google OAuth client. Admin-only.
    api.get("/backup/drive", async (req, reply) => {
      const owner = backupUser(req, reply); if (typeof owner !== "string") return owner;
      return driveStatus(ctx, owner);
    });
    api.put("/backup/drive", async (req, reply) => {
      const owner = backupUser(req, reply); if (typeof owner !== "string") return owner;
      return saveDriveCredentials(ctx, owner, DriveCredentialsSchema.parse(req.body));
    });
    api.post("/backup/drive/connect", async (req, reply) => {
      const owner = backupUser(req, reply); if (typeof owner !== "string") return owner;
      return driveConnectUrl(ctx, owner);
    });
    api.post("/backup/drive/disconnect", async (req, reply) => {
      const owner = backupUser(req, reply); if (typeof owner !== "string") return owner;
      return disconnectDrive(ctx, owner);
    });
    api.get("/backup/drive/files", async (req, reply) => {
      const owner = backupUser(req, reply); if (typeof owner !== "string") return owner;
      return { files: await listDriveBackups(ctx, owner) };
    });
    api.post("/backup/drive/run", async (req, reply) => {
      const owner = backupUser(req, reply); if (typeof owner !== "string") return owner;
      const body = UnlockBody.parse(req.body ?? {});
      return runDriveBackup(ctx, owner, body);
    });
    api.post("/backup/drive/restore", async (req, reply) => {
      const owner = backupUser(req, reply); if (typeof owner !== "string") return owner;
      const body = UnlockBody.extend({ fileId: z.string().trim().min(1).max(200).optional() }).parse(req.body ?? {});
      return restoreDriveBackup(ctx, owner, body);
    });
    api.put("/backup/drive/auto", async (req, reply) => {
      const owner = backupUser(req, reply); if (typeof owner !== "string") return owner;
      const body = z.object({
        enabled: z.boolean(),
        intervalHours: z.number().int().optional(),
        passphrase: z.string().min(1).max(256).optional(),
      }).strict().parse(req.body);
      return setDriveAuto(ctx, owner, body);
    });
    api.post("/system/update", async (req) => {
      const kind = z.object({ kind: z.enum(["check", "update"]) }).parse(req.body).kind;
      // A server check refreshes BOTH sources together: the GitHub latest
      // release shown in Settings and the helper's git/image check.
      if (kind === "check" && config.UPDATE_CHECK_REPO) await checkForUpdate(config.UPDATE_CHECK_REPO, config.GITHUB_API_ROOT);
      return requestUpdate(updateDir(config.DATABASE_PATH), kind);
    });

    // --- AI
    const deps = () => ({ db, ai: ctx.ai, semantic: ctx.semantic, nag: ctx.nag });
    api.get("/ai/status", async () => ({
      ...ctx.ai.status(),
      index: ctx.semantic ? { ...ctx.semantic.stats(), health: embedHealth() } : null,
      features: aiFeatures(ctx),
    }));
    api.post("/ai/ask", async (req) => ask(deps(), z.object({ q: z.string().min(1).max(500) }).parse(req.body).q));
    api.get("/search/semantic", async (req) => {
      const { q, k } = z.object({ q: z.string().min(2).max(200), k: z.coerce.number().int().min(1).max(30).default(8) }).parse(req.query);
      if (!ctx.semantic) return { hits: [] };
      const hint = parseTimeHint(q, config.TIMEZONE);
      const all = await ctx.semantic.search(q, k, hint ?? {});
      // "Related" should mean related: keep only hits close to the best match.
      const top = all[0]?.score ?? 0;
      const hits = all.filter((h) => h.score >= top * 0.8);
      return { timeRange: hint?.label ?? null, hits: describeHits(db, hits).map((h, i) => ({ ...h, score: Math.round((hits[i]!.score) * 1000) / 1000 })) };
    });
    api.post<{ Params: { id: string } }>("/tasks/:id/breakdown", async (req) => {
      const { hint } = z.object({ hint: z.string().max(300).optional() }).parse(req.body ?? {});
      ctx.tasks.get(req.params.id); // 404 early
      return suggestSubtasks(deps(), req.params.id, hint);
    });
    api.post<{ Params: { id: string } }>("/tasks/:id/subtasks", async (req, reply) => {
      const { titles } = z.object({ titles: z.array(z.string().min(1).max(200)).min(1).max(20) }).parse(req.body);
      return reply.status(201).send(await ctx.tasks.addSubtasks(req.params.id, titles));
    });
    api.post<{ Params: { id: string } }>("/tasks/:id/subtasks/reorder", async (req) =>
      ctx.tasks.reorderSubtasks(req.params.id, z.object({ order: z.array(z.string().min(1).max(128)).max(500) }).parse(req.body).order),
    );
    api.post("/ai/digest", async (req) => {
      const { kind } = z.object({ kind: z.enum(["standup", "retro"]) }).parse(req.body);
      return runDigest(ctx, kind);
    });
    api.post("/ai/reindex", async (_req, reply) => {
      if (!ctx.semantic) return reply.status(503).send({ error: "ai_unavailable", reason: "disabled", message: "AI is turned off. Turn it on in Settings, or use the built-in parser." });
      await runEmbedSync(ctx, { force: true });
      return { ...ctx.semantic.stats(), health: embedHealth() };
    });
    // Calendar export: open tasks with a due date as an .ics file (import into any calendar app).
    api.get("/calendar.ics", async (_req, reply) => {
      const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
      const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
      const rows = listTasks(db, { limit: 2000 }).filter((t) => t.dueDate && isRealDate(t.dueDate) && t.status !== "done" && t.status !== "cancelled");
      const events = rows.map((t) => {
        const d = t.dueDate!.replace(/-/g, "");
        const when = t.dueTime && isRealTime(t.dueTime)
          ? [`DTSTART:${d}T${t.dueTime.replace(":", "")}00`]
          : [`DTSTART;VALUE=DATE:${d}`];
        return ["BEGIN:VEVENT", `UID:${t.anchor ?? t.id}@omnicore`, `DTSTAMP:${stamp}`, ...when,
          `SUMMARY:${esc(t.title)}`, ...(t.tags.length ? [`CATEGORIES:${t.tags.map(esc).join(",")}`] : []),
          `PRIORITY:${Math.min(9, t.priority * 2)}`, "END:VEVENT"].join("\r\n");
      });
      const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//OmniCore//Tasks//EN", "CALSCALE:GREGORIAN", ...events, "END:VCALENDAR", ""].join("\r\n");
      return reply.type("text/calendar; charset=utf-8").header("content-disposition", 'attachment; filename="omnicore-tasks.ics"').send(ics);
    });

    // --- capture: voice note / natural language → preview → apply (never applied sight-unseen)
    api.get("/capture/status", async () => transcriptionStatus(ctx));
    api.post("/capture/understand", { bodyLimit: 36 * 1024 * 1024 }, async (req) => {
      const body = z.object({
        text: z.string().max(8000).optional(),
        transcript: z.string().max(8000).optional(),
        audioBase64: z.string().max(36 * 1024 * 1024).optional(),
        audioMime: z.string().max(80).optional(),
        source: z.enum(["voice", "text", "share", "telegram"]).optional(),
      }).parse(req.body ?? {});
      return understand(ctx, body);
    });
    api.post("/capture/apply", async (req) => {
      const body = z.object({ captureId: z.string().max(80).optional(), actions: z.array(z.unknown()).min(1).max(20) }).parse(req.body);
      return applyCapture(ctx, body.captureId, body.actions);
    });
    api.get("/captures", async () => ({ captures: listCaptures(ctx) }));

    // --- notifications: center, Android schedule, Web Push, test
    api.get("/notifications", async () => notificationCenter(ctx));
    api.get("/notifications/schedule", async () => notificationSchedule(ctx));
    api.get("/notifications/vapid", async () => { const v = ensureVapidKeys(config); return { publicKey: v.publicKey, configured: true }; });
    api.post("/notifications/subscribe", async (req) => {
      const body = z.object({
        subscription: z.object({ endpoint: z.string().url().max(2000), keys: z.object({ p256dh: z.string().max(500), auth: z.string().max(500) }) }),
        label: z.string().max(80).optional(),
      }).parse(req.body);
      return saveSubscription(ctx, body.subscription, body.label);
    });
    api.post("/notifications/unsubscribe", async (req) =>
      removeSubscription(ctx, z.object({ endpoint: z.string().url().max(2000) }).parse(req.body).endpoint));
    api.post("/notifications/test", async () => testNotification(ctx));

    // --- daily use: agenda, focus, triage, review, habits, export
    api.get("/agenda", async (req) => agenda(ctx, z.object({ days: z.coerce.number().int().min(1).max(31).default(7) }).parse(req.query).days));
    api.get("/focus", async () => focusPlan(ctx));
    api.post("/focus/session", async (req) =>
      recordFocus(ctx, z.object({ taskId: z.string().max(80).optional(), title: z.string().min(1).max(200), minutes: z.number().int().min(1).max(480), completed: z.boolean() }).parse(req.body)));
    api.get("/triage", async () => triage(ctx));
    // --- anti-procrastination pack: booked starts, no naked later, shield bank
    api.get("/antipro", async () => packOverview(ctx));
    api.get<{ Params: { id: string } }>("/tasks/:id/plan", async (req) => ({ plan: getPlan(ctx, req.params.id), history: snoozeHistory(ctx, req.params.id) }));
    api.post<{ Params: { id: string } }>("/tasks/:id/plan", async (req) => {
      const body = z.object({
        startAt: z.string().max(40).nullable().optional(),
        sessionMinutes: z.number().int().optional(),
        triggerText: z.string().max(120).nullable().optional(),
        firstStep: z.string().max(200).nullable().optional(),
      }).parse(req.body);
      return { plan: setPlan(ctx, req.params.id, body) };
    });
    api.post<{ Params: { id: string } }>("/tasks/:id/later", async (req) => {
      const body = z.object({
        choice: z.enum(["reschedule", "shrink", "park", "drop"]),
        reason: z.string().min(1).max(300),
        newStartAt: z.string().max(40).optional(),
        reviewDate: z.string().max(10).optional(),
        sessionMinutes: z.number().int().optional(),
      }).parse(req.body);
      return later(ctx, req.params.id, body);
    });
    api.post<{ Params: { id: string } }>("/tasks/:id/start-now", async (req) =>
      startNow(ctx, req.params.id, z.object({ minutes: z.number().int().optional() }).parse(req.body ?? {}).minutes));
    api.post<{ Params: { id: string } }>("/tasks/:id/start-session", async (req) => {
      const body = z.object({ minutes: z.number().int() }).parse(req.body);
      return { session: startSession(ctx, req.params.id, body.minutes) };
    });
    api.post<{ Params: { id: string } }>("/focus/session/:id/checkin", async (req) => {
      const body = z.object({ outcome: z.enum(["done", "partial", "stuck"]), stopNote: z.string().max(300).optional() }).parse(req.body);
      return checkIn(ctx, req.params.id, body.outcome, body.stopNote);
    });
    api.get("/tomorrow", async () => tomorrowPreview(ctx));
    api.get("/shield/status", async () => shieldStatus(ctx));
    api.post("/shield/attempts", async (req) => {
      const body = z.object({ attempts: z.array(z.object({
        packageName: z.string().min(1).max(200), appLabel: z.string().max(100).optional(), label: z.string().max(100).optional(), at: z.string().max(40).optional(),
        action: z.string().max(30), taskTitle: z.string().max(200).optional(),
        earnedSpent: z.number().int().min(0).max(600).optional(), attemptedAt: z.string().max(40).optional(),
      })).max(200) }).parse(req.body);
      return recordShieldAttempts(ctx, body.attempts);
    });
    api.post("/shield/spend", async (req) => spendScroll(ctx, z.object({ minutes: z.number().int().min(0).max(600) }).parse(req.body).minutes));

    api.get("/review", async () => dailyReview(ctx));
    api.get("/habits", async () => ({ habits: listHabits(ctx), templates: HABIT_TEMPLATES, cities: PRESET_CITIES }));
    // Standalone migration: full habits/health/settings in one read (no secrets).
    api.get("/migration/export", async () => migrationExport(ctx));
    api.post("/habits", async (req, reply) => reply.status(201).send({ habits: createHabitFull(ctx, z.object({
      name: z.string().trim().min(1).max(80).optional(),
      template: z.enum(HABIT_TEMPLATES).optional(),
      config: HabitConfigSchema.optional(),
    }).strict().parse(req.body ?? {})) }));
    api.post<{ Params: { id: string } }>("/habits/:id/tick", async (req) => ({ habits: tickHabit(ctx, req.params.id) }));
    api.post<{ Params: { id: string } }>("/habits/:id/log", async (req) => {
      const body = z.object({ amount: z.number().min(-100_000).max(100_000), mode: z.enum(["add", "set"]).default("add") }).strict().parse(req.body);
      return { habits: logHabit(ctx, req.params.id, body.amount, body.mode) };
    });
    api.put<{ Params: { id: string } }>("/habits/:id", async (req) => {
      const body = z.object({ name: z.string().trim().min(1).max(80).optional(), config: HabitConfigSchema.optional() }).strict().parse(req.body ?? {});
      return { habits: updateHabit(ctx, req.params.id, body) };
    });
    api.post<{ Params: { id: string } }>("/habits/:id/prayer", async (req) => {
      // `date` is the notification's own local date, fixed at schedule time:
      // a late tap after midnight (or a timezone change since scheduling)
      // still marks the day the reminder belonged to, never tap-day.
      const body = z.object({
        prayer: z.enum(["fajr", "dhuhr", "asr", "maghrib", "isha"]), prayed: z.boolean(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(`${d}T12:00:00Z`)) && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d, "not a real date").optional(),
      }).strict().parse(req.body);
      return { habits: markPrayer(ctx, req.params.id, body.prayer, body.prayed, body.date) };
    });
    api.post<{ Params: { id: string } }>("/habits/:id/qada/clear", async (req) => {
      const body = z.object({ prayer: z.enum(["fajr", "dhuhr", "asr", "maghrib", "isha"]) }).strict().parse(req.body);
      return { habits: clearQada(ctx, req.params.id, body.prayer) };
    });
    api.delete<{ Params: { id: string } }>("/habits/:id", async (req) => ({ habits: deleteHabit(ctx, req.params.id) }));
    // --- health sync: Android Health Connect + Huawei export import
    api.get("/health", async () => ({ health: healthSummary(ctx) }));
    api.post("/health/sync", async (req) => {
      const body = HealthSyncSchema.parse(req.body);
      return syncHealth(ctx, body.source, body.days);
    });
    api.post("/health/import-huawei", { bodyLimit: 20 * 1024 * 1024 }, async (req, reply) => {
      const days = parseHuaweiExport(req.body);
      if (!days.length) return reply.status(422).send({ error: "no_health_data", message: "No health days found in that file. Import a JSON file from the Huawei Health data copy (motion path detail / daily summary), not the encrypted ZIP itself." });
      return syncHealth(ctx, "huawei-import", days);
    });
    // --- plan import: preview first, then apply (docs/PLAN_IMPORT.md)
    api.post("/plan/preview", { bodyLimit: 2 * 1024 * 1024 }, async (req) =>
      ({ preview: previewPlan(ctx, parsePlanFile(req.body)) }));
    api.post("/plan/import", { bodyLimit: 2 * 1024 * 1024 }, async (req) =>
      ({ result: await importPlan(ctx, parsePlanFile(req.body)) }));
    // Plan format, generated from the schema (single source; see plan-import.ts).
    api.get("/plan/format", async () => ({ example: planFormatExample(), schema: planFormatSchema(), prompt: planAiPrompt() }));
    api.get("/plan/example.json", async (_req, reply) =>
      reply.type("application/json").header("content-disposition", 'attachment; filename="omnicore-plan-example.json"').send(JSON.stringify(planFormatExample(), null, 2)));
    api.get("/plan/schema.json", async (_req, reply) =>
      reply.type("application/json").header("content-disposition", 'attachment; filename="omnicore-plan-schema.json"').send(JSON.stringify(planFormatSchema(), null, 2)));
    api.get("/export.json", async (_req, reply) =>
      reply.type("application/json").header("content-disposition", 'attachment; filename="omnicore-export.json"').send(JSON.stringify(exportAll(ctx), null, 2)));
    api.post("/version/check", async () => {
      if (!config.UPDATE_CHECK_REPO) return { ...updateInfo(), checkError: "Update checks are off (UPDATE_CHECK_REPO is empty).", repo: null };
      await checkForUpdate(config.UPDATE_CHECK_REPO, config.GITHUB_API_ROOT);
      return { ...updateInfo(), repo: config.UPDATE_CHECK_REPO, updateCommand: "scripts/update.sh" };
    });
    api.get("/graph", async () => graph(db));
    api.post("/vault/reindex", async () => ctx.indexer.fullScan());
    // --- vault sync: device Obsidian folder <-> server vault (see vault-sync.ts).
    // Same auth as everything else here; uploads are baseHash-guarded, no deletes.
    api.get("/vault-sync/list", async () => listVaultFiles(ctx));
    api.get("/vault-sync/file", async (req) =>
      downloadVaultFile(ctx, z.object({ path: z.string().min(1).max(500) }).parse(req.query).path));
    api.put("/vault-sync/file", { bodyLimit: 16 * 1024 * 1024 }, async (req) =>
      uploadVaultFile(ctx, UploadVaultFileBody.parse(req.body)));
  });
}
