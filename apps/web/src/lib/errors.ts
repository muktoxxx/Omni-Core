/** Central client error mapping: one place decides what the user reads.
 *
 * Rules (the bug this fixes: a 400 "Task title is empty" shown as
 * "Couldn't save it. Check the connection"):
 * - A server validation/conflict message is shown as-is — it is specific.
 * - Auth / not-found / rate-limit / server errors get plain, actionable words.
 * - Only a real network failure is described as a connection problem.
 * - Raw exception text (fetch/JSON/TypeError internals) never reaches the UI.
 */

export class ApiError extends Error {
  constructor(readonly status: number, readonly body: unknown) {
    super(`HTTP ${status}`);
    this.name = "ApiError";
  }
}

interface ErrorBody {
  error?: string;
  message?: string;
  reason?: string;
  queued?: boolean;
  issues?: { path?: (string | number)[]; message?: string }[];
}

const bodyOf = (e: ApiError): ErrorBody | null =>
  typeof e.body === "object" && e.body ? (e.body as ErrorBody) : null;

/** "text: Required" -> "Text is required"; keep the server's own words otherwise. */
export function validationText(body: ErrorBody | null): string | null {
  if (body?.message?.trim()) return body.message.trim();
  const issues = (body?.issues ?? []).filter((i) => i?.message);
  if (!issues.length) return null;
  return issues
    .slice(0, 3)
    .map((i) => {
      const field = (i.path ?? []).filter((p) => typeof p === "string").join(" ");
      const msg = i.message!.trim();
      if (/^required$/i.test(msg) && field) return `${field[0]!.toUpperCase()}${field.slice(1)} is required.`;
      return field && !msg.toLowerCase().includes(field.toLowerCase()) ? `${field}: ${msg}` : msg;
    })
    .join(" ");
}

const RAW = /failed to fetch|networkerror|load failed|unexpected token|not valid json|json\.parse|cannot read propert|is not a function|is not defined|undefined is not|null is not|aborterror|the operation was aborted/i;

export const NETWORK_TEXT =
  "Couldn't reach your server. Check it's running and this device can reach it, then try again — what you typed is still here.";

/**
 * Plain-words text for any thrown value. `fallback` is the action-specific
 * sentence used only when nothing more specific is known
 * (e.g. "Couldn't delete it. Try again.").
 */
export function errorText(e: unknown, fallback = "That didn't work. Try again."): string {
  if (e instanceof ApiError) {
    const body = bodyOf(e);
    if (body?.queued && body.message) return body.message;
    const specific = validationText(body);
    switch (true) {
      case e.status === 0:
        return specific && body?.error !== "network" ? specific : NETWORK_TEXT;
      case e.status === 400 || e.status === 409 || e.status === 410 || e.status === 413 || e.status === 422:
        return specific ?? fallback;
      case e.status === 401:
        return "You're signed out. Sign in again, then retry.";
      case e.status === 403:
        return "The server refused that request (403). Reload the app and try again; if it keeps happening, update the server.";
      case e.status === 404:
        return specific ?? "Not found — it may have been deleted, or your server is older than this app. Refresh, and update the server if it keeps happening.";
      case e.status === 429:
        return specific ?? "Too many attempts — wait a minute, then try again.";
      case e.status === 503:
        return specific ?? "The server (or a service it needs, like the AI model) isn't available right now. Try again in a moment.";
      case e.status >= 500:
        return `The server hit an error (${e.status}). Try again; if it keeps happening, check the server logs.`;
      default:
        return specific ?? fallback;
    }
  }
  if (e instanceof Error) {
    if (RAW.test(e.message)) return /fetch|network|load failed/i.test(e.message) ? NETWORK_TEXT : fallback;
    // Native bridge / local errors are usually already plain words.
    if (e.message.trim() && e.message.length <= 240) return e.message.trim();
  }
  return fallback;
}

/** True when the failure is the user's input, not the connection or server. */
export const isValidationError = (e: unknown): boolean =>
  e instanceof ApiError && (e.status === 400 || e.status === 422);
