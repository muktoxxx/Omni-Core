/**
 * Device glue: Android (Capacitor) local notifications + widget data + launch actions,
 * and browser Web Push. Everything degrades quietly on plain web / Telegram.
 */
import { Capacitor, registerPlugin } from "@capacitor/core";
import { api } from "../lib/api";
import { handleNotificationAction } from "./notificationActions";

interface OmniNativePlugin {
  setSystemBars(opts: { dark: boolean }): Promise<void>;
  syncWidget(opts: { json: string }): Promise<void>;
  consumeLaunch(): Promise<{ action?: string; text?: string }>;
  startSpeech(opts: { language?: string }): Promise<{ transcript: string }>;
  stopSpeech(): Promise<{ stopped: boolean }>;
  savePasswordCredential(opts: { username: string; password: string }): Promise<{ saved: boolean }>;
  healthStatus(): Promise<{ available: boolean; granted: boolean }>;
  requestHealthPermissions(): Promise<{ available: boolean; granted: boolean }>;
  readHealth(): Promise<{ daysJson: string }>;
  getPasswordCredential(): Promise<{ username?: string; password?: string }>;
  saveToDownloads(opts: { name: string; mime: string; base64: string }): Promise<{ path: string }>;
}
const OmniNative = registerPlugin<OmniNativePlugin>("OmniNative");

export const isNative = () => Capacitor.isNativePlatform();

/**
 * Tell Android the resolved in-app theme so the status/nav bar icons stay
 * readable (dark icons on the light Paper background, light on dark).
 * No-op on web/Telegram; older APKs without the method reject quietly.
 */
export function setNativeSystemBars(dark: boolean) {
  if (!isNative()) return;
  void OmniNative.setSystemBars({ dark }).catch(() => undefined);
}

/**
 * Offer the login to the user's password manager — whichever one that is
 * (Samsung Pass, Proton Pass, Norton, Google Password Manager, …).
 * Android app: system Credential Manager (14+). Browser: Credential
 * Management API. Both are manager-agnostic; the form's standard
 * autocomplete hints are the fallback everywhere else. Never blocks login.
 */
export async function offerSaveCredential(username: string, password: string): Promise<void> {
  if (!username || !password) return;
  try {
    if (isNative()) {
      await OmniNative.savePasswordCredential({ username, password });
      return;
    }
    const PC = (window as unknown as { PasswordCredential?: new (init: { id: string; password: string; name: string }) => Credential }).PasswordCredential;
    if (PC && navigator.credentials?.store) {
      await navigator.credentials.store(new PC({ id: username, password, name: username }));
    }
  } catch { /* user dismissed, or no manager — login proceeds regardless */ }
}

/** Saved login from the system picker (Android app), or null. */
export async function savedPasswordCredential(): Promise<{ username: string; password: string } | null> {
  if (!isNative()) return null;
  try {
    const r = await OmniNative.getPasswordCredential();
    return r.username && r.password ? { username: r.username, password: r.password } : null;
  } catch { return null; }
}

/** Schedule phone notifications from the server's plan; replaces the previous set. */
let syncingNotifications: Promise<string> | null = null;
export function syncNativeNotifications(): Promise<string> {
  if (!isNative()) return Promise.resolve("web");
  syncingNotifications ??= doSyncNativeNotifications().finally(() => { syncingNotifications = null; });
  return syncingNotifications;
}
async function doSyncNativeNotifications(): Promise<string> {
  try {
    const { LocalNotifications } = await import("@capacitor/local-notifications");
    // Check first: re-requesting on every app focus re-prompts denied users.
    let perm = await LocalNotifications.checkPermissions();
    if (perm.display === "prompt" || perm.display === "prompt-with-rationale") {
      perm = await LocalNotifications.requestPermissions();
    }
    if (perm.display !== "granted") return "denied";
    await LocalNotifications.createChannel({
      id: "omnicore-due", name: "Task reminders", description: "Due and upcoming tasks",
      importance: 4, visibility: 0,
    }).catch(() => undefined);
    // Quiet channel for silent reminders (e.g. prayers marked silent):
    // posted without sound/vibration/heads-up.
    await LocalNotifications.createChannel({
      id: "omnicore-quiet", name: "Quiet reminders", description: "Reminders you marked silent",
      importance: 2, visibility: 0,
    }).catch(() => undefined);
    // Shade actions act in place (foreground: false) — Done/Prayed/Snooze
    // must not yank the app open. Only Open and body taps navigate.
    await LocalNotifications.registerActionTypes({
      types: [
        {
          id: "OMNICORE_TASK",
          actions: [
            { id: "done", title: "Done", foreground: false },
            { id: "snooze", title: "Snooze 1h", foreground: false },
            { id: "open", title: "Open", foreground: true },
          ],
        },
        {
          id: "OMNICORE_PRAYER",
          actions: [
            { id: "prayed", title: "Prayed", foreground: false },
            { id: "open", title: "Open", foreground: true },
          ],
        },
        {
          id: "OMNICORE_OPEN",
          actions: [{ id: "open", title: "Open", foreground: true }],
        },
      ],
    }).catch(() => undefined);
    const { schedule } = await api.notificationSchedule();
    // Persistent prayer notifications must not linger after the prayer is
    // marked in-app (or its day passes): clear delivered ones now done.
    try {
      const delivered = await LocalNotifications.getDeliveredNotifications();
      const prayerNotes = delivered.notifications.filter((n) => n.extra?.kind === "prayer" || n.extra?.kind === "unmarked");
      if (prayerNotes.length) {
        const { habits } = await api.habits().catch(() => ({ habits: [] as never[] }));
        const today = new Date().toLocaleDateString("en-CA");
        const done = prayerNotes.filter((n) => {
          if (n.extra?.date && n.extra.date < today) return true;
          const h = habits.find((x: { id: string }) => x.id === n.extra?.habitId) as { prayer?: { times: { key: string; prayed: boolean }[]; unmarked: string[] } } | undefined;
          if (!h?.prayer) return false;
          return n.extra?.kind === "unmarked"
            ? h.prayer.unmarked.length === 0
            : !!h.prayer.times.find((t) => t.key === n.extra?.prayer)?.prayed;
        });
        if (done.length) await LocalNotifications.removeDeliveredNotifications({ notifications: done });
      }
    } catch { /* delivered cleanup is best-effort */ }
    const pending = await LocalNotifications.getPending();
    if (pending.notifications.length) await LocalNotifications.cancel({ notifications: pending.notifications.map((n) => ({ id: n.id })) });
    if (schedule.length) {
      await LocalNotifications.schedule({
        notifications: schedule.map((n) => ({
          id: n.id, title: n.title, body: n.body,
          channelId: n.silent ? "omnicore-quiet" : "omnicore-due",
          smallIcon: "ic_stat_omnicore", iconColor: "#C6A15B",
          // Never exact: exact alarms yank the user into system Settings
          // on Android 14+ when not granted; reminders don't need it.
          schedule: { at: new Date(n.at), allowWhileIdle: true, isExactNotification: false },
          // Prayer/unmarked reminders persist in the shade until Prayed/Open
          // (ongoing = not swipe-dismissible); removed on action or when a
          // later sync finds the prayer already marked.
          ...(n.kind === "prayer" || n.kind === "unmarked" ? { ongoing: true, autoCancel: false } : {}),
          extra: { url: n.url, kind: n.kind, taskId: n.taskId, habitId: n.habitId, prayer: n.prayer, date: n.date },
          actionTypeId: n.kind === "prayer" ? "OMNICORE_PRAYER" : n.kind === "unmarked" ? "OMNICORE_OPEN" : "OMNICORE_TASK",
        })),
      });
    }
    return `scheduled:${schedule.length}`;
  } catch {
    return "error";
  }
}

/** Notification taps / Done / Snooze from the Android shade. */
export async function listenNativeNotifications(navigate: (url: string) => void) {
  if (!isNative()) return;
  try {
    const { LocalNotifications } = await import("@capacitor/local-notifications");
    await LocalNotifications.addListener("localNotificationActionPerformed", async (event) => {
      await handleNotificationAction(event.notification.id, event.actionId, event.notification.extra ?? {}, {
        taskAction: (taskId, action) => api.action(taskId, action),
        markPrayer: (habitId, prayer, prayed, date) => api.markPrayer(habitId, prayer, prayed, date),
        navigate,
      });
      // Persistent notification: clear it from the shade once acted on/opened.
      if (event.notification.id != null)
        await LocalNotifications.removeDeliveredNotifications({ notifications: [{ id: event.notification.id } as never] }).catch(() => undefined);
      void syncNativeNotifications();
    });
  } catch { /* not native */ }
}

/** Push today's data to the home-screen widgets (they refresh on app sync). */
export async function syncWidgets() {
  if (!isNative()) return;
  try {
    const [today, center] = await Promise.all([api.today(), api.notifications()]);
    const next = [...center.dueToday, ...center.upcoming][0];
    await OmniNative.syncWidget({
      json: JSON.stringify({
        date: today.date,
        attention: today.attention.length,
        later: today.later.length,
        done: today.done.length,
        overdue: center.overdue.length,
        nextTitle: next?.title ?? "",
        nextWhen: next ? `${next.dueDate ?? ""} ${next.dueTime ?? ""}`.trim() : "",
        lines: [...center.overdue, ...center.dueToday, ...center.upcoming].slice(0, 8).map((t) => `${t.dueTime ?? ""} ${t.title}`.trim()),
        updatedAt: new Date().toISOString(),
      }),
    });
  } catch { /* widget sync is best-effort */ }
}

/** Deep link / share-target / shortcut that launched the app, if any. */
export async function consumeLaunch(): Promise<{ action?: string; text?: string }> {
  if (!isNative()) return {};
  try { return await OmniNative.consumeLaunch(); } catch { return {}; }
}

/** On-device speech recognition (Android). Rejects when unavailable. */
export async function nativeSpeech(language = "en-US"): Promise<string> {
  const r = await OmniNative.startSpeech({ language });
  return r.transcript;
}

/** Finish listening now; the pending nativeSpeech() resolves with what was heard. */
export async function stopNativeSpeech(): Promise<boolean> {
  if (!isNative()) return false;
  try { return (await OmniNative.stopSpeech()).stopped; } catch { return false; }
}

// ---------------------------------------------------------------- Web Push
function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

export interface WebPushState {
  supported: boolean;
  permission: NotificationPermission | "unsupported";
  subscribed: boolean;
}

/** This device's real state — permission + live subscription, not server count. */
export async function webPushState(): Promise<WebPushState> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return { supported: false, permission: "unsupported", subscribed: false };
  }
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    return { supported: true, permission: Notification.permission, subscribed: !!sub };
  } catch {
    return { supported: true, permission: Notification.permission, subscribed: false };
  }
}

/**
 * Heal drift: if this browser holds a subscription, re-save it server-side.
 * Covers rotated endpoints (pushsubscriptionchange), a restored database,
 * and subscriptions the server pruned as stale. No-op when not subscribed.
 */
export async function syncWebPushSubscription(): Promise<WebPushState> {
  const state = await webPushState();
  if (!state.supported || !state.subscribed || state.permission !== "granted") return state;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) await api.pushSubscribe(sub.toJSON(), navigator.userAgent.slice(0, 60));
  } catch { /* best-effort; Enable re-creates it */ }
  return state;
}

export async function enableWebPush(): Promise<string> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return "This browser doesn't support push notifications.";
  const { publicKey, configured } = await api.vapid();
  if (!configured || !publicKey) return "Browser notifications are not ready on the server yet. Update the server, then try again.";
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return permission === "denied"
      ? "Notifications are blocked for this site. Allow them in the browser's site settings, then tap Enable again."
      : "Notification permission was not granted.";
  }
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // A subscription made under an old VAPID key cannot be reused or re-keyed:
  // subscribe() throws InvalidStateError. Drop it and subscribe fresh.
  const existingKey = sub?.options.applicationServerKey;
  if (sub && existingKey) {
    const wanted = urlBase64ToUint8Array(publicKey);
    const have = new Uint8Array(existingKey as ArrayBuffer);
    if (have.length !== wanted.length || have.some((b, i) => b !== wanted[i])) {
      await api.pushUnsubscribe(sub.endpoint).catch(() => undefined);
      await sub.unsubscribe().catch(() => false);
      sub = null;
    }
  }
  sub ??= await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
  });
  await api.pushSubscribe(sub.toJSON(), navigator.userAgent.slice(0, 60));
  return "Browser notifications are on for this device.";
}

export async function disableWebPush(): Promise<string> {
  if (!("serviceWorker" in navigator)) return "Nothing to turn off here.";
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return "Browser notifications are already off for this device.";
  await api.pushUnsubscribe(sub.endpoint).catch(() => undefined);
  await sub.unsubscribe();
  return "Browser notifications are off for this device.";
}

// ------------------------------------------------------- connection + APK update
export interface DownloadedUpdate { path: string; version: string; signatureMatch: boolean; canInstall: boolean }
interface OmniNativeUpdatePlugin {
  saveConnection(o: { server: string; token: string }): Promise<void>;
  loadConnection(): Promise<{ server: string; token: string }>;
  clearConnection(): Promise<void>;
  exportConnection(): Promise<{ where: string }>;
  importConnection(): Promise<{ server: string; token: string }>;
  pickConnectionFile(): Promise<{ server: string; token: string }>;
  downloadUpdate(o: { url: string; name: string }): Promise<DownloadedUpdate>;
  installUpdate(o: { path: string }): Promise<{ needsPermission: boolean }>;
  prepareReinstall(o: { path: string }): Promise<{ where: string; apkName: string }>;
  uninstallSelf(): Promise<{ opened: "uninstall" | "settings" }>;
  hasConnectionBackup(): Promise<{ found: boolean; server?: string }>;

  cleanupUpdate(): Promise<void>;
  getAppInfo(): Promise<{ version: string; versionCode?: number }>;

  addListener(event: "updateProgress", cb: (e: { percent: number; downloaded: number; total: number }) => void): Promise<{ remove: () => Promise<void> }>;
}
const OmniUpdate = registerPlugin<OmniNativeUpdatePlugin>("OmniNative");

/** Mirror server+password into native storage (survives WebView storage loss; not uninstall). */
export function saveNativeConnection(server: string, token: string) {
  if (!isNative() || !server) return;
  void OmniUpdate.saveConnection({ server, token }).catch(() => undefined);
}
export function clearNativeConnection() {
  if (!isNative()) return;
  void OmniUpdate.clearConnection().catch(() => undefined);
}
/** On launch: restore into localStorage if empty, else mirror what's there (upgrade path). */
export async function restoreNativeConnection() {
  if (!isNative()) return;
  try {
    const server = localStorage.getItem("oc-server") ?? "";
    const token = localStorage.getItem("oc-token") ?? "";
    if (server && token) { saveNativeConnection(server, token); return; }
    const saved = await OmniUpdate.loadConnection();
    if (saved.server && saved.token) {
      localStorage.setItem("oc-server", saved.server);
      localStorage.setItem("oc-token", saved.token);
    }
  } catch { /* older APK without the bridge */ }
  void OmniUpdate.cleanupUpdate().catch(() => undefined);
}
/** Installed APK versionName, or null on web / older APK without the bridge. */
export async function nativeAppVersion(): Promise<string | null> {
  if (!isNative()) return null;
  try {
    const r = await OmniUpdate.getAppInfo();
    return r.version ? r.version.replace(/^v/, "") : null;
  } catch { return null; }
}
export const exportNativeConnection = () => OmniUpdate.exportConnection();
export async function importNativeConnection() {
  const c = await OmniUpdate.importConnection();
  if (c.server) localStorage.setItem("oc-server", c.server);
  if (c.token) localStorage.setItem("oc-token", c.token);
  return c;
}
/**
 * Restore via the system file picker. Needed after uninstall/reinstall:
 * scoped storage hides the previous install's Downloads file from the new
 * app, so the direct read finds nothing; picking the file grants access.
 */
export async function pickNativeConnection() {
  const c = await OmniUpdate.pickConnectionFile();
  if (c.server) localStorage.setItem("oc-server", c.server);
  if (c.token) localStorage.setItem("oc-token", c.token);
  return c;
}
export async function downloadNativeUpdate(url: string, name: string, onProgress: (percent: number) => void): Promise<DownloadedUpdate> {
  const listener = await OmniUpdate.addListener("updateProgress", (e) => onProgress(e.percent));
  try { return await OmniUpdate.downloadUpdate({ url, name }); }
  finally { void listener.remove().catch(() => undefined); }
}
export const installNativeUpdate = (path: string) => OmniUpdate.installUpdate({ path });
export const prepareNativeReinstall = (path: string) => OmniUpdate.prepareReinstall({ path });
export const uninstallNativeSelf = () => OmniUpdate.uninstallSelf();
/** Login screen: a Downloads connection backup exists (after reinstall). */
export async function nativeConnectionBackup(): Promise<{ found: boolean; server?: string }> {
  if (!isNative()) return { found: false };
  try { return await OmniUpdate.hasConnectionBackup(); } catch { return { found: false }; }
}

// ---------------------------------------------------------------- Health Connect
/** Android Health Connect state, or null on web / older APK. */
export async function healthConnectStatus(): Promise<{ available: boolean; granted: boolean } | null> {
  if (!isNative()) return null;
  try { return await OmniNative.healthStatus(); } catch { return null; }
}
export async function requestHealthConnect(): Promise<{ available: boolean; granted: boolean }> {
  return OmniNative.requestHealthPermissions();
}
/** Read last 14 days from Health Connect and sync them to the server. */
export async function syncHealthConnect(): Promise<{ days: number; applied: number }> {
  const { daysJson } = await OmniNative.readHealth();
  const days = JSON.parse(daysJson) as Parameters<typeof api.syncHealth>[1];
  if (!days.length) return { days: 0, applied: 0 };
  const r = await api.syncHealth("health-connect", days);
  return { days: r.stored, applied: r.applied.length };
}

/** Android back: close an open sheet/dialog first, else go back, else minimise. */
export async function listenNativeBack() {
  if (!isNative()) return;
  try {
    const { App } = await import("@capacitor/app");
    await App.addListener("backButton", ({ canGoBack }) => {
      const close = document.querySelector<HTMLButtonElement>("[role='dialog'] button[aria-label='Close']");
      if (close) { close.click(); return; }
      if (canGoBack) window.history.back();
      else void App.minimizeApp();
    });
  } catch { /* not native */ }
}
