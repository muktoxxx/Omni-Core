import { QueryClient } from "@tanstack/react-query";
import { normalizeServerUrl } from "../app/connection";
import { ApiError, errorText } from "./errors";
import type { InkDoc } from "./ink";
import { normalizeWorkDashboard } from "./topic";
import { localReq, standaloneMode, load as loadLocal } from "./local/engine";
import { exportSnapshotJson } from "./local/sync";
import type { CaptureAction, CaptureResult, Habit, HabitConfig, HabitTemplate, PrayerKey, MiniTask, NotificationCenter, VersionInfo, AiStatus, AskResult, AskSource, GraphData, NoteDetail, NoteListItem, Parsed, Prefs, Project, ProjectDetail, ProjectIdea, ProjectLocation, ProjectUpdate, ProjectPerson, ProjectWorkInfo, ProjectVisit, QuotationOpenResult, QuotationSettings, QuotationSettingsInput, VisitSummary, SettingsPage, ShieldStatus, SnoozeEvent, SystemInfo, TaskAction, TaskPlan, TomorrowPreview, UpdaterStatus, TaskCard, TaskDetail, TodayBoard, FollowUp, TopicPatch, WorkDashboard, ProjectSearchHit } from "./types";

export { ApiError } from "./errors";
export { errorText, isValidationError } from "./errors";

const store = {
  get: (k: string) => { try { return localStorage.getItem(k) ?? ""; } catch { return ""; } },
  set: (k: string, v: string) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch { /* no storage */ } },
};
/** Android app / remote use: server address + password kept on this device (empty = same origin + cookie). */
export const serverUrl = () => store.get("oc-server").replace(/\/+$/, "");
export const savedServer = serverUrl;

export interface QueuedItem { method: string; path: string; body: unknown; at: string }
const QUEUE_KEY = "oc-offline-queue";
export const queuedItems = (): QueuedItem[] => { try { return JSON.parse(localStorage.getItem(QUEUE_KEY) ?? "[]") as QueuedItem[]; } catch { return []; } };
function queueOffline(method: string, path: string, body: unknown) {
  const q = queuedItems(); q.push({ method, path, body, at: new Date().toISOString() });
  try { localStorage.setItem(QUEUE_KEY, JSON.stringify(q.slice(-50))); } catch { /* no storage */ }
}
/** Replay queued writes when connectivity returns. Returns how many landed. */
export async function flushOfflineQueue(): Promise<number> {
  const q = queuedItems();
  if (!q.length) return 0;
  const left: QueuedItem[] = [];
  let done = 0;
  for (const item of q) {
    try { await req(item.method, item.path, item.body); done++; }
    catch (e) { if (e instanceof ApiError && e.status !== 0) done++; else left.push(item); }
  }
  try { localStorage.setItem(QUEUE_KEY, JSON.stringify(left)); } catch { /* no storage */ }
  if (done) await refreshAll();
  return done;
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (standaloneMode()) return localReq<T>(method, path, body);
  const token = store.get("oc-token");
  let res: Response;
  try {
    res = await fetch(`${serverUrl()}/api${path}`, {
    method,
    credentials: "same-origin",
    // x-omnicore is required by the server for cookie-authenticated writes (CSRF defence).
    headers: { "x-omnicore": "1", ...(token && { authorization: `Bearer ${token}` }), ...(body !== undefined && { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    // Offline: queue the writes that are safe to replay (new task, text capture).
    const queueable = method === "POST" && (path === "/tasks" || (path === "/capture/understand" && !(body as { audioBase64?: string })?.audioBase64));
    if (queueable) { queueOffline(method, path, body); throw new ApiError(0, { queued: true, message: "You're offline — saved on this device and will sync when you're back." }); }
    // A fetch rejection is a network failure, never a validation problem:
    // label it so errorText() can say so instead of leaking "Failed to fetch".
    throw new ApiError(0, { error: "network" });
  }
  const text = await res.text();
  let json: unknown = null;
  if (text) {
    try { json = JSON.parse(text); }
    catch {
      // A proxy/login page answered instead of the API: say that, don't throw raw JSON errors.
      throw new ApiError(res.ok ? 502 : res.status, { error: "bad_response", message: "Your server sent back something this app couldn't read — it may be a proxy or login page in front of OmniCore. Check the server address, then try again." });
    }
  }
  if (!res.ok) throw new ApiError(res.status, json);
  return json as T;
}


/**
 * Save a file the user asked for. Android WebView silently ignores
 * <a download> blob clicks, so in the app the bytes go through the native
 * bridge into Downloads and this only resolves once Android has the file.
 * Browser: normal blob download.
 */
export async function saveBlob(blob: Blob, filename: string): Promise<void> {
  const { Capacitor, registerPlugin } = await import("@capacitor/core");
  if (Capacitor.isNativePlatform()) {
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    const plugin = registerPlugin<{ saveToDownloads(o: { name: string; mime: string; base64: string }): Promise<{ path: string }> }>("OmniNative");
    await plugin.saveToDownloads({ name: filename, mime: blob.type || "application/octet-stream", base64: btoa(bin) });
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export interface PlanPreview {
  name: string; project: string; projectExists: boolean; timezone: string;
  tasks: { total: number; new: number; duplicates: number; duplicateTitles: string[]; firstDate: string | null; lastDate: string | null; bookedStarts: number };
  habit: { name: string; template: string | null; exists: boolean } | null;
  weeklyGoal: { label: string; target: number; unit?: string } | null;
  notes: { title: string; exists: boolean }[];
}
export interface VaultSyncMeta { path: string; hash: string; mtime: number; size: number }

export interface PlanImportResult {
  project: string; projectCreated: boolean; tasksCreated: number; tasksSkippedDuplicates: number;
  bookedStartsSet: number; bookedStartsSkippedPast: number; habitCreated: boolean;
  weeklyGoal: { label: string; target: number; unit?: string } | null;
  notesCreated: number; notesSkippedExisting: number;
}

export interface OpenQuranImportResult {
  accepted_ids: string[]; acked_ids: string[];
  habitId: string; unit: string; imported: number; duplicates: number;
  skipped: { id: string; reason: string }[];
}
export interface BackupStatus {
  owner: string; configured: boolean; endpoint: string; bucket: string; region: string;
  prefix: string; accessKey: string; hasSecret: boolean; hasKey: boolean; keyId: string | null;
  lastBackupAt: string | null; lastBackupObject: string | null; lastTestAt: string | null;
  pendingRestore: boolean; privateLan?: boolean;
}
export interface DriveBackupStatus {
  owner: string; configured: boolean; credentialsSource: string; clientId: string;
  hasClientSecret: boolean; redirectUri: string; suggestedRedirectUri: string;
  connected: boolean; connectedAt: string | null; hasKey: boolean; keyId: string | null;
  pendingRestore: boolean; autoEnabled: boolean; autoIntervalHours: number;
  lastBackupAt: string | null; lastRestoreAt: string | null;
  lastFileName: string | null; lastError: string | null; scope: string;
}
export interface DriveBackupFile { id: string; name: string; size: number; createdTime: string | null; keyId: string | null }
export interface AccountToken {
  id: string;
  name: string;
  scope: "read" | "full";
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  expiresAt: string | null;
}
export interface AccountInfo {
  username: string | null;
  hasUser: boolean;
  mainTokenSource: "env" | "file" | "none";
  tokens: AccountToken[];
}

export interface HealthDayInput {
  day: string; steps?: number; activeKcal?: number; totalKcal?: number;
  workoutMinutes?: number; sleepHours?: number; avgHr?: number;
  weightKg?: number; waterLiters?: number; distanceM?: number;
}
export interface HealthSummary {
  days: (HealthDayInput & { source: string; updatedAt: string })[];
  lastSync: string | null;
}
export const api = {
  me: () => req<{ authenticated: boolean; mode?: string; username?: string | null; hasUser?: boolean }>("GET", "/me"),
  login: async (token: string, server = "") => {
    // Bare LAN addresses get http://, bare domains https://, slashes trimmed.
    const base = normalizeServerUrl(server);
    if (base === null) throw new ApiError(0, { message: "That server address doesn't look right. Use https://your-domain or http://192.168.x.x:3000 on your home network." });
    store.set("oc-server", base);
    store.set("oc-token", "");
    try {
      const r = await req<{ ok: boolean }>("POST", "/session", { token });
      // Cross-origin (Android app) cookies won't stick, so keep the password as a bearer token.
      if (base) store.set("oc-token", token);
      return r;
    } catch (e) {
      if (base) store.set("oc-server", "");
      throw e;
    }
  },
  loginTelegram: (initData: string) => req<{ ok: boolean; user: { id: number; firstName: string | null } }>("POST", "/session/telegram", { initData }),
  /** Username/password login. Cross-origin (Android) the signed session token
   *  is kept as the bearer credential — never the password itself. */
  loginPassword: async (username: string, password: string, server = "") => {
    const base = normalizeServerUrl(server);
    if (base === null) throw new ApiError(0, { message: "That server address doesn't look right. Use https://your-domain or http://192.168.x.x:3000 on your home network." });
    store.set("oc-server", base);
    store.set("oc-token", "");
    try {
      const r = await req<{ ok: boolean; username: string; sessionToken: string }>("POST", "/session/password", { username, password });
      if (base) store.set("oc-token", r.sessionToken);
      return r;
    } catch (e) {
      if (base) store.set("oc-server", "");
      throw e;
    }
  },
  /** First-account setup; needs the current main API token unless open/local. */
  setupUser: async (username: string, password: string, token: string, server = "") => {
    const base = normalizeServerUrl(server);
    if (base === null) throw new ApiError(0, { message: "That server address doesn't look right. Use https://your-domain or http://192.168.x.x:3000 on your home network." });
    store.set("oc-server", base);
    store.set("oc-token", "");
    try {
      const r = await req<{ ok: boolean; username: string; sessionToken: string }>("POST", "/setup/user", {
        username,
        password,
        ...(token ? { token } : {}),
      });
      if (base) store.set("oc-token", r.sessionToken);
      return r;
    } catch (e) {
      if (base) store.set("oc-server", "");
      throw e;
    }
  },
  account: () => req<AccountInfo>("GET", "/account"),
  createAccountUser: (username: string, password: string) =>
    req<AccountInfo & { sessionToken: string }>("POST", "/account/user", { username, password }),
  changePassword: async (currentPassword: string, newPassword: string, username?: string) => {
    const r = await req<{ ok: boolean; username: string; sessionToken: string }>("POST", "/account/password", {
      currentPassword,
      newPassword,
      ...(username ? { username } : {}),
    });
    // Android bearer session was just invalidated by the change; swap in the new one.
    if (serverUrl()) store.set("oc-token", r.sessionToken);
    return r;
  },
  createApiToken: (name: string, scope: "read" | "full", expiresInDays?: number) =>
    req<AccountInfo & { token: string }>("POST", "/account/tokens", { name, scope, ...(expiresInDays ? { expiresInDays } : {}) }),
  revokeApiToken: (id: string) => req<AccountInfo>("DELETE", `/account/tokens/${encodeURIComponent(id)}`),
  rotateMainToken: async () => {
    const r = await req<AccountInfo & { token: string; sessionToken: string; envOverride: boolean; warning: string | null }>(
      "POST",
      "/account/rotate-main-token",
    );
    // If this device authenticated with the (now dead) main token, keep it
    // signed in with the re-issued session instead.
    if (serverUrl()) store.set("oc-token", r.sessionToken);
    return r;
  },
  logout: async () => { store.set("oc-token", ""); return req("POST", "/logout").catch(() => ({ ok: true })); },
  calendarUrl: () => `${serverUrl()}/api/calendar.ics`,
  downloadCalendar: async () => {
    if (standaloneMode()) {
      const events = loadLocal().tasks.filter((t) => t.dueDate && t.status !== "done").map((t) =>
        ["BEGIN:VEVENT", `UID:${t.anchor}@omnicore`, `SUMMARY:${t.title.replace(/[,;]/g, " ")}`, `DTSTART:${t.dueDate!.replace(/-/g, "")}T${(t.dueTime ?? "09:00").replace(":", "")}00`, "END:VEVENT"].join("\r\n"));
      await saveBlob(new Blob([["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//OmniCore//Standalone//EN", ...events, "END:VCALENDAR"].join("\r\n")], { type: "text/calendar" }), "omnicore-tasks.ics");
      return;
    }
    const token = store.get("oc-token");
    const res = await fetch(`${serverUrl()}/api/calendar.ics`, { credentials: "same-origin", headers: token ? { authorization: `Bearer ${token}` } : {} }).catch(() => { throw new ApiError(0, { error: "network" }); });
    if (!res.ok) throw new ApiError(res.status, null);
    await saveBlob(await res.blob(), "omnicore-tasks.ics");
  },
  today: () => req<TodayBoard>("GET", "/today/board"),
  upcoming: (days = 14) => req<{ date: string; tasks: TaskCard[] }[]>("GET", `/upcoming?days=${days}`),
  inbox: () => req<{ tasks: TaskCard[]; notes: NoteListItem[] }>("GET", "/inbox"),
  board: () => req<Record<"backlog" | "ready" | "in_progress" | "blocked" | "done", TaskCard[]>>("GET", "/board"),
  detail: (id: string) => req<TaskDetail>("GET", `/tasks/${encodeURIComponent(id)}/detail`),
  create: (text: string) => req<TaskCard>("POST", "/tasks", { text }),
  patch: (id: string, patch: Record<string, unknown>) => req<TaskCard>("PATCH", `/tasks/${encodeURIComponent(id)}`, patch),
  action: (id: string, action: TaskAction) => req<{ summary: string }>("POST", `/tasks/${encodeURIComponent(id)}/actions/${action}`),
  remark: (id: string, text: string) => req("POST", `/tasks/${encodeURIComponent(id)}/remarks`, { text }),
  setTaskFollowUp: (id: string, body: { intervalDays?: number | null; date?: string | null }) =>
    req<{ followUp: FollowUp | null }>("PUT", `/tasks/${encodeURIComponent(id)}/follow-up`, body),
  clearTaskFollowUp: (id: string) => req<{ followUp: null }>("DELETE", `/tasks/${encodeURIComponent(id)}/follow-up`),
  snoozeTaskFollowUp: (id: string, days: number) =>
    req<{ followUp: FollowUp | null }>("POST", `/tasks/${encodeURIComponent(id)}/follow-up/snooze`, { days }),
  setProjectFollowUp: (slug: string, body: { intervalDays?: number | null; date?: string | null }) =>
    req<{ followUp: FollowUp | null }>("PUT", `/projects/${encodeURIComponent(slug)}/follow-up`, body),
  clearProjectFollowUp: (slug: string) => req<{ followUp: null }>("DELETE", `/projects/${encodeURIComponent(slug)}/follow-up`),
  snoozeProjectFollowUp: (slug: string, days: number) =>
    req<{ followUp: FollowUp | null }>("POST", `/projects/${encodeURIComponent(slug)}/follow-up/snooze`, { days }),
  /** Topic meta (label/cost/material/supplier/depends-on); null clears a field.
   *  Automations live server-side: waiting_client → 3-day follow-up, done → log. */
  setTopic: (id: string, partial: TopicPatch) =>
    req<TaskCard>("PUT", `/tasks/${encodeURIComponent(id)}/topic`, partial),
  /** Add the (user-edited) standard topics to a project; existing titles are skipped. */
  applyProjectTemplate: (slug: string, topics: string[]) =>
    req<{ created: TaskCard[]; skipped: string[] }>("POST", `/projects/${encodeURIComponent(slug)}/template`, { topics }),
  workDashboard: async (): Promise<WorkDashboard> =>
    normalizeWorkDashboard(await req<unknown>("GET", "/dashboard/work")),
  /** Quotation site sign-in. Password is write-only (see QuotationSettings). */
  quotationSettings: () => req<QuotationSettings>("GET", "/quotation/settings"),
  saveQuotationSettings: (body: QuotationSettingsInput) =>
    req<QuotationSettings>("PUT", "/quotation/settings", body),
  clearQuotationSettings: () => req<QuotationSettings>("DELETE", "/quotation/settings"),
  /** Ask the server to sign in (when configured) and hand back the quote URL. */
  openQuotation: (quoteNo: string) =>
    req<QuotationOpenResult>("POST", "/quotation/open", { quoteNo }),
  parse: (text: string) => req<Parsed>("POST", "/parse", { text }),
  search: (q: string) => req<{ projects: ProjectSearchHit[]; tasks: TaskCard[]; notes: (NoteListItem & { snippet: string })[] }>("GET", `/search?q=${encodeURIComponent(q)}`),
  projects: () => req<Project[]>("GET", "/projects"),
  prefs: () => req<Prefs>("GET", "/prefs"),
  settings: () => req<SettingsPage>("GET", "/settings"),
  saveSettings: (values: Record<string, string | null>) => req<SettingsPage & { restart: string[]; unknown?: string[] }>("PUT", "/settings", { values }),
  restart: () => req<{ restarting: boolean }>("POST", "/settings/restart"),
  pause: (minutes: number) => req<{ pausedUntil: string | null }>("POST", "/reminders/pause", { minutes }),
  system: () => req<SystemInfo>("GET", "/system"),
  requestUpdate: (kind: "check" | "update") => req<UpdaterStatus>("POST", "/system/update", { kind }),
  backupNow: () => req<{ name: string; bytes: number }>("POST", "/backup"),
  importOpenQuran: (data: unknown) => req<OpenQuranImportResult>("POST", "/integrations/openquran/reading-events", data),
  backupS3Status: () => req<BackupStatus>("GET", "/backup/s3"),
  saveBackupS3: (body: { endpoint: string; bucket: string; region: string; prefix: string; accessKey: string; secretKey?: string }) =>
    req<BackupStatus>("PUT", "/backup/s3", body),
  testBackupS3: () => req<{ ok: boolean; privateLan: boolean }>("POST", "/backup/s3/test", {}),
  generateBackupKey: (passphrase: string) => req<{ keyId: string; keyFile: string }>("POST", "/backup/s3/key", { passphrase }),
  importBackupKey: (keyFile: string, passphrase: string) => req<{ keyId: string }>("POST", "/backup/s3/key/import", { keyFile, passphrase }),
  runBackupS3: (passphrase: string) => req<{ object: string; bytes: number; files: number }>("POST", "/backup/s3/run", { passphrase }),
  restoreBackupS3: (body: { passphrase?: string; keyFile?: string; object?: string }) =>
    req<{ object: string; files: number; staged: boolean }>("POST", "/backup/s3/restore", body),
  backupDriveStatus: () => req<DriveBackupStatus>("GET", "/backup/drive"),
  saveBackupDrive: (body: { clientId: string; clientSecret?: string; redirectUri?: string }) =>
    req<DriveBackupStatus>("PUT", "/backup/drive", body),
  connectBackupDrive: () => req<{ url: string; redirectUri: string }>("POST", "/backup/drive/connect", {}),
  disconnectBackupDrive: () => req<DriveBackupStatus>("POST", "/backup/drive/disconnect", {}),
  backupDriveFiles: () => req<{ files: DriveBackupFile[] }>("GET", "/backup/drive/files"),
  runBackupDrive: (passphrase: string) => req<{ fileId: string; name: string; bytes: number; files: number }>("POST", "/backup/drive/run", { passphrase }),
  restoreBackupDrive: (body: { passphrase?: string; keyFile?: string; fileId?: string }) =>
    req<{ fileId: string; name: string; files: number; staged: boolean; lastRestoreAt: string }>("POST", "/backup/drive/restore", body),
  setBackupDriveAuto: (body: { enabled: boolean; intervalHours?: number; passphrase?: string }) =>
    req<DriveBackupStatus>("PUT", "/backup/drive/auto", body),
  deleteTask: (id: string) => req<{ title: string; removed: number; undo: string | null }>("DELETE", `/tasks/${encodeURIComponent(id)}`),
  deleteProject: (slug: string, keepTasks: boolean) => req<{ title: string; tasksDeleted: number; tasksKept: number }>("DELETE", `/projects/${encodeURIComponent(slug)}?keepTasks=${keepTasks}`),
  deleteNote: (id: string) => req<{ trash: string; undo: string }>("DELETE", `/notes/${encodeURIComponent(id)}`),
  undo: (token: string) => req<{ kind: string; path: string }>("POST", "/undo", { token }),
  project: (slug: string) => req<ProjectDetail>("GET", `/projects/${encodeURIComponent(slug)}`),
  reorderProject: (slug: string, order: string[]) => req<{ order: string[] }>("POST", `/projects/${encodeURIComponent(slug)}/reorder`, { order }),
  reorderList: (scope: string, order: string[]) => req<{ scope: string; order: string[] }>("POST", "/reorder", { scope, order }),
  reorderProjects: (order: string[], area?: "work" | "personal") => req<{ order: string[] }>("POST", "/projects/reorder", { order, ...(area ? { area } : {}) }),
  reorderHabits: (order: string[]) => req<{ order: string[] }>("POST", "/habits/reorder", { order }),
  reorderIdeas: (slug: string, order: string[]) => req<{ order: string[] }>("POST", `/projects/${encodeURIComponent(slug)}/ideas/reorder`, { order }),
  reorderSubtasks: (id: string, order: string[]) => req<{ order: string[] }>("POST", `/tasks/${encodeURIComponent(id)}/subtasks/reorder`, { order }),
  createProject: (name: string, area?: "work" | "personal") => req<Project & { path: string; created: boolean }>("POST", "/projects", { name, ...(area ? { area } : {}) }),
  setProjectArea: (slug: string, area: "work" | "personal") => req<{ slug: string; area: "work" | "personal" }>("PUT", `/projects/${encodeURIComponent(slug)}/area`, { area }),
  people: (slug: string) => req<{ people: ProjectPerson[] }>("GET", `/projects/${encodeURIComponent(slug)}/people`),
  addPerson: (slug: string, body: { name: string; role?: string | null; phone?: string | null }) =>
    req<ProjectPerson>("POST", `/projects/${encodeURIComponent(slug)}/people`, body),
  updatePerson: (slug: string, id: string, body: Partial<ProjectPerson>) =>
    req<ProjectPerson>("PATCH", `/projects/${encodeURIComponent(slug)}/people/${encodeURIComponent(id)}`, body),
  deletePerson: (slug: string, id: string) => req<{ name: string }>("DELETE", `/projects/${encodeURIComponent(slug)}/people/${encodeURIComponent(id)}`),
  projectLocation: (slug: string) => req<ProjectLocation>("GET", `/projects/${encodeURIComponent(slug)}/location`),
  setProjectLocation: (slug: string, body: Partial<ProjectLocation>) => req<ProjectLocation>("PUT", `/projects/${encodeURIComponent(slug)}/location`, body),
  projectWorkInfo: (slug: string) => req<ProjectWorkInfo>("GET", `/projects/${encodeURIComponent(slug)}/work-info`),
  setProjectWorkInfo: (slug: string, body: Partial<ProjectWorkInfo>) => req<ProjectWorkInfo>("PUT", `/projects/${encodeURIComponent(slug)}/work-info`, body),
  ideas: (slug: string, q = "") => req<{ ideas: ProjectIdea[] }>("GET", `/projects/${encodeURIComponent(slug)}/ideas${q ? `?q=${encodeURIComponent(q)}` : ""}`),
  addIdea: (slug: string, text: string, topic?: string) => req<ProjectIdea>("POST", `/projects/${encodeURIComponent(slug)}/ideas`, { text, topic: topic || null }),
  updateIdea: (slug: string, id: string, patch: Partial<ProjectIdea>) => req<ProjectIdea>("PATCH", `/projects/${encodeURIComponent(slug)}/ideas/${encodeURIComponent(id)}`, patch),
  deleteIdea: (slug: string, id: string) => req<{ text: string }>("DELETE", `/projects/${encodeURIComponent(slug)}/ideas/${encodeURIComponent(id)}`),
  convertIdea: (slug: string, id: string) => req<{ idea: ProjectIdea; task: TaskCard }>("POST", `/projects/${encodeURIComponent(slug)}/ideas/${encodeURIComponent(id)}/convert`),
  projectUpdates: (slug: string) => req<{ updates: ProjectUpdate[] }>("GET", `/projects/${encodeURIComponent(slug)}/updates`),
  addProjectUpdate: (slug: string, text: string) => req<ProjectUpdate>("POST", `/projects/${encodeURIComponent(slug)}/updates`, { text }),
  updateProjectUpdate: (slug: string, id: string, text: string) => req<ProjectUpdate>("PATCH", `/projects/${encodeURIComponent(slug)}/updates/${encodeURIComponent(id)}`, { text }),
  deleteProjectUpdate: (slug: string, id: string) => req<{ text: string }>("DELETE", `/projects/${encodeURIComponent(slug)}/updates/${encodeURIComponent(id)}`),
  visits: (slug: string, site = "") => req<{ visits: ProjectVisit[]; summary: VisitSummary }>("GET", `/projects/${encodeURIComponent(slug)}/visits${site ? `?site=${encodeURIComponent(site)}` : ""}`),
  addVisit: (slug: string, body: Record<string, unknown>) => req<ProjectVisit>("POST", `/projects/${encodeURIComponent(slug)}/visits`, body),
  updateVisit: (slug: string, id: string, body: Record<string, unknown>) => req<ProjectVisit>("PATCH", `/projects/${encodeURIComponent(slug)}/visits/${encodeURIComponent(id)}`, body),
  deleteVisit: (slug: string, id: string) => req<{ site: string; date: string }>("DELETE", `/projects/${encodeURIComponent(slug)}/visits/${encodeURIComponent(id)}`),
  addVisitAttachment: (slug: string, id: string, filename: string, contentBase64: string) =>
    req<ProjectVisit>("POST", `/projects/${encodeURIComponent(slug)}/visits/${encodeURIComponent(id)}/attachments`, { filename, contentBase64 }),
  visitExport: async (slug: string, format: "xlsx" | "pdf", audience: "boss" | "internal", site = "") => {
    if (standaloneMode()) {
      const proj = loadLocal().projects.find((x) => x.slug === slug);
      const rows = (proj?.visits ?? []).filter((v) => !site || v.site === site)
        .map((v) => [v.date, v.site, v.who ?? "", v.purpose ?? "", v.comments ?? "", v.followUp ?? "", v.followUpDue ?? ""].map((c) => `"${String(c).replace(/"/g, '""')}"`).join(","));
      await saveBlob(new Blob([["date,site,who,purpose,comments,follow-up,follow-up due", ...rows].join("\n")], { type: "text/csv" }), `${slug}-visit-reports-${audience}.csv`);
      return "downloaded" as const;
    }
    const token = store.get("oc-token");
    const res = await fetch(`${serverUrl()}/api/projects/${encodeURIComponent(slug)}/visits/export?format=${format}&audience=${audience}${site ? `&site=${encodeURIComponent(site)}` : ""}`, {
      credentials: "same-origin", headers: token ? { authorization: `Bearer ${token}` } : {},
    }).catch(() => { throw new ApiError(0, { error: "network" }); });
    if (!res.ok) throw new ApiError(res.status, null);
    const blob = await res.blob();
    const filename = `${slug}-visit-reports-${audience}.${format}`;
    const file = new File([blob], filename, { type: blob.type });
    const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean; share?: (d: { files: File[]; title: string }) => Promise<void> };
    if (nav.canShare?.({ files: [file] }) && nav.share) {
      try { await nav.share({ files: [file], title: filename }); return "shared" as const; } catch { /* user cancelled: fall through to download */ }
    }
    await saveBlob(blob, filename);
    return "downloaded" as const;
  },
  suggest: () => req<{ projects: { slug: string; title: string; area?: "work" | "personal" }[]; tags: string[] }>("GET", "/suggest"),
  createMany: (text: string, projectSlug?: string, extra?: Record<string, unknown>) => req<{ tasks: TaskCard[] }>("POST", "/tasks/many", { text, ...(projectSlug ? { projectSlug } : {}), ...(extra ?? {}) }),
  inquiries: () => req<import("./types").Inquiries>("GET", "/inquiries"),
  answerInquiry: (id: string, text: string) => req<TaskCard>("POST", `/tasks/${encodeURIComponent(id)}/inquiry/answer`, { text }),
  inquiryToTask: (id: string) => req<TaskCard>("POST", `/tasks/${encodeURIComponent(id)}/inquiry/to-task`),
  inquiryToNote: (id: string) => req<{ task: TaskCard; path: string }>("POST", `/tasks/${encodeURIComponent(id)}/inquiry/to-note`),
  createIn: (text: string, projectSlug?: string) => req<TaskCard>("POST", "/tasks", projectSlug ? { text, projectSlug } : { text }),
  notes: () => req<NoteListItem[]>("GET", "/notes"),
  note: (id: string) => req<NoteDetail>("GET", `/notes/${encodeURIComponent(id)}`),
  noteByPath: (path: string) => req<NoteDetail>("GET", `/notes/by-path?path=${encodeURIComponent(path)}`),
  saveNote: (id: string, content: string, checksum: string) => req<NoteDetail>("PUT", `/notes/${encodeURIComponent(id)}`, { content, checksum }),
  createNote: (title: string, content = "") => req<NoteDetail>("POST", "/notes", { title, content }),
  saveInk: (noteId: string, body: { inkId?: string; pngBase64: string; doc: InkDoc }) =>
    req<{ inkId: string; pngPath: string; jsonPath: string }>("POST", `/notes/${encodeURIComponent(noteId)}/ink`, body),
  saveTaskInk: (taskId: string, body: { inkId?: string; pngBase64: string; doc: InkDoc }) =>
    req<{ inkId: string; pngPath: string; jsonPath: string; noteId: string | null }>("POST", `/tasks/${encodeURIComponent(taskId)}/ink`, body),
  inkDoc: (noteId: string, inkId: string) =>
    req<{ inkId: string; doc: InkDoc }>("GET", `/notes/${encodeURIComponent(noteId)}/ink/${encodeURIComponent(inkId)}`),
  /** Ink PNG as an object URL (the endpoint needs the auth header / cookie). Caller revokes. */
  inkPngUrl: async (noteId: string, inkId: string): Promise<string> => {
    if (standaloneMode()) throw new ApiError(404, { message: "Ink image is stored with the drawing on this device." });
    const token = store.get("oc-token");
    const res = await fetch(`${serverUrl()}/api/notes/${encodeURIComponent(noteId)}/ink/${encodeURIComponent(inkId)}/png`, {
      credentials: "same-origin",
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }).catch(() => { throw new ApiError(0, { error: "network" }); });
    if (!res.ok) throw new ApiError(res.status, null);
    return URL.createObjectURL(await res.blob());
  },

  log: (text: string) => req<{ path: string }>("POST", "/log", { text }),
  graph: () => req<GraphData>("GET", "/graph"),
  ai: () => req<AiStatus>("GET", "/ai/status"),
  version: () => req<VersionInfo>("GET", "/version"),
  ask: (q: string) => req<AskResult>("POST", "/ai/ask", { q }),
  related: (q: string) => req<{ timeRange: string | null; hits: (AskSource & { score: number })[] }>("GET", `/search/semantic?q=${encodeURIComponent(q)}&k=6`),
  breakdown: (id: string, hint?: string) => req<{ subtasks: string[]; provider: string; model: string }>("POST", `/tasks/${encodeURIComponent(id)}/breakdown`, hint ? { hint } : {}),
  addSubtasks: (id: string, titles: string[]) => req<TaskCard[]>("POST", `/tasks/${encodeURIComponent(id)}/subtasks`, { titles }),
  digest: (kind: "standup" | "retro") => req<{ text: string; ai: boolean; empty?: boolean; path: string; model?: string }>("POST", "/ai/digest", { kind }),
  captureStatus: () => req<{ clientTranscript: boolean; whisperApi: boolean; localCommand: boolean; model: string | null; aiUnderstanding: boolean }>("GET", "/capture/status"),
  captureUnderstand: (body: { text?: string; transcript?: string; audioBase64?: string; audioMime?: string; source?: string }) =>
    req<CaptureResult>("POST", "/capture/understand", body),
  captureApply: (captureId: string, actions: CaptureAction[]) =>
    req<{ applied: { kind: string; title: string; ref: string }[]; notePath: string }>("POST", "/capture/apply", { captureId, actions }),
  notifications: () => req<NotificationCenter>("GET", "/notifications"),
  notificationSchedule: () => req<{ schedule: import("../app/notificationActions").ScheduleEntry[] }>("GET", "/notifications/schedule"),
  vapid: () => req<{ publicKey: string | null; configured: boolean }>("GET", "/notifications/vapid"),
  pushSubscribe: (subscription: unknown, label?: string) => req<{ ok: boolean; subscriptions: number }>("POST", "/notifications/subscribe", { subscription, label }),
  pushUnsubscribe: (endpoint: string) => req<{ ok: boolean }>("POST", "/notifications/unsubscribe", { endpoint }),
  testNotification: () => req<{ ok: boolean; webPush: { sent: number; configured: boolean }; android: string; telegram: string; setup: string | null }>("POST", "/notifications/test"),
  agenda: (days = 7) => req<{ today: string; overdue: MiniTask[]; days: { date: string; timed: MiniTask[]; untimed: MiniTask[] }[] }>("GET", `/agenda?days=${days}`),
  focus: () => req<{ today: string; top: (MiniTask & { why: string })[]; next: MiniTask[]; focusMinutesToday: number }>("GET", "/focus"),
  focusSession: (title: string, minutes: number, completed: boolean, taskId?: string) =>
    req<{ focusMinutesToday: number }>("POST", "/focus/session", { title, minutes, completed, taskId }),
  triage: () => req<{ total: number; stale: (MiniTask & { ageDays: number })[]; older: (MiniTask & { ageDays: number })[]; thisWeek: (MiniTask & { ageDays: number })[]; suggestions: string[] }>("GET", "/triage"),
  review: () => req<{ date: string; doneToday: MiniTask[]; stillOpen: MiniTask[]; tomorrow: MiniTask[]; habits: Habit[]; focusMinutesToday: number; prompt: string }>("GET", "/review"),
  plan: (id: string) => req<{ plan: TaskPlan; history: SnoozeEvent[] }>("GET", `/tasks/${encodeURIComponent(id)}/plan`),
  setPlan: (id: string, body: { startAt?: string | null; sessionMinutes?: number; triggerText?: string | null; firstStep?: string | null }) =>
    req<{ plan: TaskPlan }>("POST", `/tasks/${encodeURIComponent(id)}/plan`, body),
  later: (id: string, body: { choice: "reschedule" | "shrink" | "park" | "drop"; reason: string; newStartAt?: string; reviewDate?: string; sessionMinutes?: number }) =>
    req<{ plan: TaskPlan; firstStep?: string; decisionDue: boolean; message?: string }>("POST", `/tasks/${encodeURIComponent(id)}/later`, body),
  startNow: (id: string, minutes?: number) =>
    req<{ firstStep: string; stopNote: string | null; session: { id: string; title: string; minutes: number; endsAt: string } }>("POST", `/tasks/${encodeURIComponent(id)}/start-now`, { minutes }),
  checkin: (sessionId: string, outcome: "done" | "partial" | "stuck", stopNote?: string) =>
    req<{ earnedMinutes: number; scrollBalance: number }>("POST", `/focus/session/${encodeURIComponent(sessionId)}/checkin`, { outcome, stopNote }),
  tomorrow: () => req<TomorrowPreview>("GET", "/tomorrow"),
  shieldStatus: () => req<ShieldStatus>("GET", "/shield/status"),
  syncShieldAttempts: (attempts: { packageName: string; label?: string; action: string; taskTitle?: string; earnedSpent?: number; at?: string }[]) =>
    req<ShieldStatus>("POST", "/shield/attempts", { attempts }),
  habits: () => req<{ habits: Habit[]; templates: HabitTemplate[]; cities: { name: string; lat: number; lng: number }[] }>("GET", "/habits"),
  createHabit: (input: string | { name?: string; template?: HabitTemplate; config?: HabitConfig }) =>
    req<{ habits: Habit[] }>("POST", "/habits", typeof input === "string" ? { name: input } : input),
  tickHabit: (id: string) => req<{ habits: Habit[] }>("POST", `/habits/${encodeURIComponent(id)}/tick`),
  logHabit: (id: string, amount: number, mode: "add" | "set" = "add") =>
    req<{ habits: Habit[] }>("POST", `/habits/${encodeURIComponent(id)}/log`, { amount, mode }),
  updateHabit: (id: string, patch: { name?: string; config?: HabitConfig }) =>
    req<{ habits: Habit[] }>("PUT", `/habits/${encodeURIComponent(id)}`, patch),
  markPrayer: (id: string, prayer: PrayerKey, prayed: boolean, date?: string) =>
    req<{ habits: Habit[] }>("POST", `/habits/${encodeURIComponent(id)}/prayer`, { prayer, prayed, ...(date ? { date } : {}) }),
  clearQada: (id: string, prayer: PrayerKey) =>
    req<{ habits: Habit[] }>("POST", `/habits/${encodeURIComponent(id)}/qada/clear`, { prayer }),
  deleteHabit: (id: string) => req<{ habits: Habit[] }>("DELETE", `/habits/${encodeURIComponent(id)}`),
  health: () => req<{ health: HealthSummary }>("GET", "/health"),
  syncHealth: (source: string, days: HealthDayInput[]) =>
    req<{ stored: number; applied: { habit: string; day: string; value: number }[]; health: HealthSummary; habits: Habit[] }>("POST", "/health/sync", { source, days }),
  importHuaweiHealth: (data: unknown) =>
    req<{ stored: number; applied: { habit: string; day: string; value: number }[]; health: HealthSummary; habits: Habit[] }>("POST", "/health/import-huawei", data),
  planFormat: () => req<{ example: unknown; schema: unknown; prompt: string }>("GET", "/plan/format"),
  previewPlan: (plan: unknown) => req<{ preview: PlanPreview }>("POST", "/plan/preview", plan),
  importPlan: (plan: unknown) => req<{ result: PlanImportResult }>("POST", "/plan/import", plan),
  // Vault sync (device Obsidian folder <-> server vault; engine in lib/vaultSync.ts)
  vaultSyncList: () => req<{ files: VaultSyncMeta[]; skipped: string[] }>("GET", "/vault-sync/list"),
  vaultSyncDownload: (path: string) =>
    req<VaultSyncMeta & { contentBase64: string }>("GET", `/vault-sync/file?path=${encodeURIComponent(path)}`),
  vaultSyncUpload: (path: string, contentBase64: string, baseHash: string | null) =>
    req<VaultSyncMeta & { unchanged: boolean }>("PUT", "/vault-sync/file", { path, contentBase64, baseHash }),
  checkVersion: () => req<VersionInfo>("POST", "/version/check"),
  downloadFile: async (path: string, filename: string) => {
    if (standaloneMode()) {
      // Standalone has no server files: serve only what was asked for.
      // (This used to dump the whole vault Markdown — phone numbers and
      // all — for any download, including the plan example.)
      if (path === "/plan/example.json" || path === "/plan/schema.json") {
        const fmt = await localReq<{ example: unknown; schema: unknown }>("GET", "/plan/format");
        await saveBlob(new Blob([JSON.stringify(path.includes("example") ? fmt.example : fmt.schema, null, 2)], { type: "application/json" }), filename);
        return;
      }
      const att = Object.values(loadLocal().attachments).find((a) => a.filename === filename);
      if (att) {
        const bin = atob(att.contentBase64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        await saveBlob(new Blob([bytes]), filename);
        return;
      }
      throw new ApiError(404, { error: "not_found", message: "That file isn't stored on this device." });
    }
    const token = store.get("oc-token");
    const res = await fetch(`${serverUrl()}/api${path}`, { credentials: "same-origin", headers: token ? { authorization: `Bearer ${token}` } : {} }).catch(() => { throw new ApiError(0, { error: "network" }); });
    if (!res.ok) throw new ApiError(res.status, null);
    await saveBlob(await res.blob(), filename);
  },
  downloadExport: async () => {
    if (standaloneMode()) { await saveBlob(new Blob([exportSnapshotJson()], { type: "application/json" }), "omnicore-standalone.json"); return; }
    const token = store.get("oc-token");
    const res = await fetch(`${serverUrl()}/api/export.json`, { credentials: "same-origin", headers: token ? { authorization: `Bearer ${token}` } : {} }).catch(() => { throw new ApiError(0, { error: "network" }); });
    if (!res.ok) throw new ApiError(res.status, null);
    await saveBlob(await res.blob(), "omnicore-export.json");
  },
};

/** A friendly message for AI errors (model down, busy, not configured). */
export function aiErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    const b = e.body as { reason?: string; message?: string } | null;
    if (e.status === 429) return "The AI is busy with another request. Try again in a moment.";
    if (b?.reason === "disabled") return b.message ?? "AI is turned off in Settings.";
    if (e.status === 503) return b?.message ?? "The AI model didn't answer. Is Ollama running, with the model pulled?";
  }
  return errorText(e, "The AI request didn't work. Try again, or check Settings → AI.");
}

export const queryClient = new QueryClient({
  defaultOptions: {
    // The nag engine and the vault watcher change data server-side; keep views fresh.
    queries: { refetchInterval: 60_000, refetchOnWindowFocus: true, staleTime: 30_000, retry: (n, e) => !(e instanceof ApiError && e.status === 401) && n < 2 },
  },
});

/** After any write, refresh everything (small app, cheap queries, always consistent). */
export const refreshAll = () => queryClient.invalidateQueries();
