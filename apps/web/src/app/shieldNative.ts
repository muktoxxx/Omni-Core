/**
 * Focus Shield device glue (Android only). Mirrors native.ts: on plain web /
 * Telegram every call degrades to an "unavailable" status instead of throwing,
 * so shared screens can render the setup explanation without platform checks.
 * Native half: ShieldPlugin / ShieldService / ShieldActivity (docs/FOCUS_SHIELD.md).
 */
import { Capacitor, registerPlugin } from "@capacitor/core";

export interface ShieldStatus {
  /** False on web / Telegram / iOS — no shield exists there. */
  available: boolean;
  /** Usage access granted in Android Settings (sees which app opened). */
  usageAccess: boolean;
  /** "Display over other apps" granted (lets the pause screen appear). */
  overlay: boolean;
  /** A focus session is being guarded right now. */
  running: boolean;
  hardMode: boolean;
  /** Earned scroll minutes left in the running session (0 when not running). */
  earnedMinutes: number;
  shieldedCount: number;
  /** Epoch ms the session ends, 0 when not running. */
  sessionEndsAt: number;
  taskTitle: string;
}

export interface ShieldApp {
  packageName: string;
  label: string;
}

export type ShieldAttemptAction =
  | "paused"
  | "back_to_task"
  | "opened_earned"
  | "opened_intention"
  | "hard_blocked"
  | "emergency_exit";

export interface ShieldAttempt {
  packageName: string;
  label: string;
  /** Epoch ms. */
  at: number;
  action: ShieldAttemptAction;
  taskTitle: string;
  /** Earned minutes deducted for this opening (0 unless opened_earned). */
  earnedSpent: number;
}

export type ShieldPermissionKind = "usage" | "overlay" | "battery";

interface FocusShieldPlugin {
  getShieldStatus(): Promise<ShieldStatus>;
  listLaunchableApps(): Promise<{ apps: ShieldApp[] }>;
  setShieldedApps(opts: { packages: string[] }): Promise<{ packages: string[] }>;
  getShieldedApps(): Promise<{ packages: string[] }>;
  startShieldSession(opts: {
    taskTitle: string;
    minutes: number;
    hardMode: boolean;
    earnedMinutes: number;
  }): Promise<ShieldStatus>;
  stopShieldSession(): Promise<ShieldStatus>;
  getShieldAttempts(): Promise<{ attempts: ShieldAttempt[] }>;
  clearShieldAttempts(): Promise<void>;
  openShieldPermission(opts: { kind: ShieldPermissionKind }): Promise<void>;
}
const FocusShield = registerPlugin<FocusShieldPlugin>("FocusShield");

const isNative = () => Capacitor.isNativePlatform();

const unavailableStatus = (): ShieldStatus => ({
  available: false,
  usageAccess: false,
  overlay: false,
  running: false,
  hardMode: false,
  earnedMinutes: 0,
  shieldedCount: 0,
  sessionEndsAt: 0,
  taskTitle: "",
});

export async function getShieldStatus(): Promise<ShieldStatus> {
  if (!isNative()) return unavailableStatus();
  try {
    return { ...unavailableStatus(), ...(await FocusShield.getShieldStatus()) };
  } catch {
    return unavailableStatus();
  }
}

/** Installed launchable apps for the picker (always-allowed apps excluded natively). */
export async function listLaunchableApps(): Promise<ShieldApp[]> {
  if (!isNative()) return [];
  try {
    return (await FocusShield.listLaunchableApps()).apps ?? [];
  } catch {
    return [];
  }
}

export async function getShieldedApps(): Promise<string[]> {
  if (!isNative()) return [];
  try {
    return (await FocusShield.getShieldedApps()).packages ?? [];
  } catch {
    return [];
  }
}

/** Returns the packages actually stored (always-allowed ones are filtered out natively). */
export async function setShieldedApps(packages: string[]): Promise<string[]> {
  if (!isNative()) return [];
  try {
    return (await FocusShield.setShieldedApps({ packages })).packages ?? [];
  } catch {
    return [];
  }
}

/**
 * Start guarding. Rejects on Android when usage access or overlay is missing
 * (code SHIELD_PERMISSION_MISSING) so the UI can send the user to Settings;
 * on web it resolves to the unavailable status.
 */
export async function startShieldSession(opts: {
  taskTitle: string;
  minutes: number;
  hardMode?: boolean;
  earnedMinutes?: number;
}): Promise<ShieldStatus> {
  if (!isNative()) return unavailableStatus();
  return FocusShield.startShieldSession({
    taskTitle: opts.taskTitle,
    minutes: opts.minutes,
    hardMode: opts.hardMode ?? false,
    earnedMinutes: opts.earnedMinutes ?? 0,
  });
}

export async function stopShieldSession(): Promise<ShieldStatus> {
  if (!isNative()) return unavailableStatus();
  try {
    return await FocusShield.stopShieldSession();
  } catch {
    return unavailableStatus();
  }
}

/** On-device attempt log, oldest first, for syncing to the user's own server. */
export async function getShieldAttempts(): Promise<ShieldAttempt[]> {
  if (!isNative()) return [];
  try {
    return (await FocusShield.getShieldAttempts()).attempts ?? [];
  } catch {
    return [];
  }
}

export async function clearShieldAttempts(): Promise<void> {
  if (!isNative()) return;
  try {
    await FocusShield.clearShieldAttempts();
  } catch { /* best-effort */ }
}

/** Open the Android Settings screen where the user grants this permission. */
export async function openShieldPermission(kind: ShieldPermissionKind): Promise<void> {
  if (!isNative()) return;
  await FocusShield.openShieldPermission({ kind });
}
