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
  if (input.updateAvailable || input.state === "available")
    return {
      label: input.latestVersion ? `Update server to ${input.latestVersion}` : "Update server",
      action: "update", disabled: false, busy: false,
    };
  if (input.state === "uptodate" || input.state === "updated")
    return { label: "Server up to date", action: "none", disabled: true, busy: false };
  return { label: "Check for server updates", action: "check", disabled: false, busy: false };
}
