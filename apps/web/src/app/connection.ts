/**
 * Server-address normalization + login/restore error wording.
 * Pure logic, no DOM, so server tests can cover it (login-restore.test.ts).
 */

const PRIVATE_HOST =
  /^(localhost|.*\.local|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|\[::1\])$/i;

/**
 * Turn what the user (or a backup file) typed into a usable base URL.
 * - trims, strips trailing slashes
 * - adds a scheme when missing: http:// for home-network addresses
 *   (192.168.x.x, 10.x, 172.16-31.x, localhost, *.local), https:// otherwise
 * - keeps an explicit port/path, drops query/hash
 * Returns "" for empty input, null for something that is not a server address.
 */
export function normalizeServerUrl(input: string): string | null {
  let s = (input ?? "").trim().replace(/\s+/g, "");
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) {
    const host = s.split(/[/:?#]/)[0] ?? "";
    s = `${PRIVATE_HOST.test(host) ? "http" : "https"}://${s}`;
  }
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (!u.hostname) return null;
  const path = u.pathname.replace(/\/+$/, "");
  return `${u.protocol}//${u.host}${path}`;
}

export type LoginFailureKind =
  | "unreachable"
  | "password-rejected"
  | "rate-limited"
  | "bad-address"
  | "backup-missing"
  | "backup-unreadable"
  | "backup-cancelled"
  | "unknown";

/** Classify anything thrown by restore/sign-in. Never includes the password. */
export function classifyLoginFailure(err: unknown): LoginFailureKind {
  const e = err as { status?: unknown; code?: unknown; message?: unknown; name?: unknown } | null;
  const code = typeof e?.code === "string" ? e.code : "";
  const message = typeof e?.message === "string" ? e.message : "";
  if (code === "backup_missing" || /no omnicore-connection\.json found/i.test(message)) return "backup-missing";
  if (code === "backup_cancelled" || /no file was chosen/i.test(message)) return "backup-cancelled";
  if (code === "backup_unreadable" || /could not read the connection file|backup.*(empty|no password|unreadable)/i.test(message))
    return "backup-unreadable";
  const status = typeof e?.status === "number" ? e.status : null;
  if (status === 401 || status === 403) return "password-rejected";
  if (status === 429) return "rate-limited";
  if (status === 0) return "bad-address";
  // fetch() network failure (server down, wrong address, CORS, cleartext blocked)
  if (e?.name === "TypeError" || /failed to fetch|networkerror|load failed/i.test(message)) return "unreachable";
  return "unknown";
}

export function loginFailureMessage(kind: LoginFailureKind, server: string): string {
  const at = server ? ` at ${server}` : "";
  switch (kind) {
    case "unreachable":
      return `Couldn't reach the server${at}. Check it's running and the phone is on the same network (or the address is reachable), then tap Sign in again — your restored details stay filled in.`;
    case "password-rejected":
      return `The server${at} rejected the saved password. It may have changed since the backup was made — type the current password and tap Sign in.`;
    case "rate-limited":
      return "Too many sign-in attempts. Wait 15 minutes, then try again.";
    case "bad-address":
      return `That server address doesn't look right${server ? `: ${server}` : ""}. Use https://your-domain or http://192.168.x.x:3000 on your home network.`;
    case "backup-missing":
      return "Android hides the previous install's Downloads file from the reinstalled app. Tap Restore again and pick omnicore-connection.json in Downloads.";
    case "backup-unreadable":
      return "That backup file couldn't be read or has no password in it. Pick omnicore-connection.json from Downloads, or type the server and password.";
    case "backup-cancelled":
      return "No backup file was picked. Tap Restore and choose omnicore-connection.json in Downloads, or type the server and password.";
    default:
      return `Sign-in failed${at}. Check the server address and password, then tap Sign in again.`;
  }
}
