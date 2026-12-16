/** Pure state logic for the Settings update buttons: one dynamic button per section. */

export type AppPhase = "idle" | "checking" | "downloading" | "ready" | "mismatch" | "prepared" | "error";
export type AppAction = "check" | "download" | "install" | "prepare" | "uninstall" | "none";

export interface AppButton {
  label: string;
  action: AppAction;
  disabled: boolean;
  busy: boolean;
}

export function appUpdateButton(input: {
  phase: AppPhase;
  percent: number;
  hasLatest: boolean;
  updateAvailable: boolean;
  apkAvailable: boolean;
  latestVersion: string | null;
  native: boolean;
}): AppButton {
  const v = input.latestVersion ? ` ${input.latestVersion}` : "";
  switch (input.phase) {
    case "checking":
      return { label: "Checking for updates…", action: "none", disabled: true, busy: true };
    case "downloading":
      return {
        label: input.percent >= 0 ? `Downloading… ${input.percent}%` : "Downloading…",
        action: "none", disabled: true, busy: true,
      };
    case "ready":
      return { label: `Install update${v}`, action: "install", disabled: false, busy: false };
    case "mismatch":
      return { label: "Back up login + APK to Downloads", action: "prepare", disabled: false, busy: false };
    case "prepared":
      return { label: "Uninstall OmniCore now", action: "uninstall", disabled: false, busy: false };
    case "error":
      return { label: "Retry download", action: "download", disabled: false, busy: false };
    case "idle":
      if (!input.hasLatest) return { label: "Check for updates", action: "check", disabled: false, busy: false };
      if (!input.updateAvailable) return { label: "Up to date", action: "none", disabled: true, busy: false };
      if (!input.apkAvailable) return { label: "Check for updates", action: "check", disabled: false, busy: false };
      return {
        label: input.native ? `Download update${v}` : `Download Android APK${v}`,
        action: "download", disabled: false, busy: false,
      };
  }
}

export type ServerAction = "check" | "update" | "none";

export interface ServerButton {
  label: string;
  action: ServerAction;
  disabled: boolean;
  busy: boolean;
}

export function serverUpdateButton(input: {
  busy: boolean;
  kind: "check" | "update" | null;
  state: "idle" | "queued" | "running" | "uptodate" | "available" | "updated" | "failed";
  restarting: boolean;
  updateAvailable: boolean;
  latestVersion: string | null;
  runningVersion?: string | null;
}): ServerButton {
  if (input.busy) {
    if (input.kind === "update")
      return {
        label: input.restarting ? "Restarting server…" : "Updating server…",
        action: "none", disabled: true, busy: true,
      };
    return { label: "Checking for updates…", action: "none", disabled: true, busy: true };
  }
  if (input.state === "failed")
    return { label: input.kind === "update" ? "Retry server update" : "Check again", action: input.kind === "update" ? "update" : "check", disabled: false, busy: false };
  // Only name a target version that is actually newer than running. The
  // helper can report "available" (newer commit/rebuild) while the cached
  // GitHub latest still equals running; labelling that "Update server to
  // <running>" is the stale-latest bug. Generic label until latest refreshes.
  const latestIsNewer = !!(input.latestVersion && (!input.runningVersion || compareVersions(input.latestVersion, input.runningVersion) > 0));
  if ((input.updateAvailable && latestIsNewer) || input.state === "available")
    return {
      label: latestIsNewer ? `Update server to ${input.latestVersion}` : "Update server",
      action: "update", disabled: false, busy: false,
    };
  if (input.state === "uptodate" || input.state === "updated")
    return { label: "Server up to date", action: "none", disabled: true, busy: false };
  return { label: "Check for server updates", action: "check", disabled: false, busy: false };
}

/** Compare dotted versions: >0 when a is newer than b. */
export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, "").split(".").map((x) => parseInt(x, 10) || 0);
  const pb = b.replace(/^v/, "").split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export type AppStatus = "unknown" | "up-to-date" | "update-available" | "downloaded" | "mismatch";

/**
 * One status line for the Android app card. Mismatch only counts when a
 * downloaded APK is actually newer than the installed app; if installed
 * already equals latest, the answer is simply up to date.
 */
export function appUpdateStatus(input: {
  installedVersion: string | null;
  latestVersion: string | null;
  phase: AppPhase;
  downloadedVersion: string | null;
}): { status: AppStatus; label: string; updateAvailable: boolean } {
  const { installedVersion: inst, latestVersion: latest, phase, downloadedVersion: dl } = input;
  const updateAvailable = !!(inst && latest && compareVersions(latest, inst) > 0);
  const dlIsNewer = !!(dl && (!inst || compareVersions(dl, inst) > 0));
  if ((phase === "mismatch" || phase === "prepared") && dlIsNewer)
    return { status: "mismatch", label: "Signature mismatch: reinstall needed", updateAvailable };
  if (phase === "ready" && dlIsNewer)
    return { status: "downloaded", label: `Downloaded ${dl}, ready to install`, updateAvailable };
  if (!latest) return { status: "unknown", label: "Not checked yet", updateAvailable: false };
  if (!inst) return { status: "unknown", label: `Latest available is ${latest}`, updateAvailable: false };
  if (updateAvailable) return { status: "update-available", label: `Update available: ${latest}`, updateAvailable };
  return { status: "up-to-date", label: "Up to date", updateAvailable: false };
}

/** Release notes as plain readable lines: no raw markdown or backticks. */
export function cleanChangelog(notes: string): string[] {
  return notes
    .split("\n")
    .map((l) => l.replace(/^#{1,6}\s*/, "").replace(/^[-*]\s+/, "").replace(/`([^`]*)`/g, "$1").replace(/\*\*([^*]*)\*\*/g, "$1").trim())
    .filter(Boolean)
    .slice(0, 12);
}
