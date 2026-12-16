import { describe, expect, it } from "vitest";
// @ts-expect-error web module, plain TS with no DOM deps
import { appUpdateButton, appUpdateStatus, cleanChangelog, compareVersions, serverUpdateButton } from "../../web/src/app/updateState.ts";

const app = (over: Record<string, unknown> = {}) =>
  appUpdateButton({ phase: "idle", percent: 0, hasLatest: true, updateAvailable: false, apkAvailable: true, latestVersion: "0.8.5", native: true, ...over });

describe("app update button", () => {
  it("walks check → download → downloading → install", () => {
    expect(app({ hasLatest: false }).label).toBe("Check for updates");
    expect(app({ updateAvailable: true })).toMatchObject({ label: "Download update 0.8.5", action: "download" });
    expect(app({ phase: "downloading", percent: 42 })).toMatchObject({ label: "Downloading… 42%", disabled: true });
    expect(app({ phase: "ready" })).toMatchObject({ label: "Install update 0.8.5", action: "install" });
  });
  it("up to date is disabled; error retries; mismatch guides reinstall", () => {
    expect(app()).toMatchObject({ label: "Up to date", disabled: true, action: "none" });
    expect(app({ phase: "error" })).toMatchObject({ label: "Retry download", action: "download" });
    expect(app({ phase: "mismatch" }).action).toBe("prepare");
    expect(app({ phase: "prepared" }).action).toBe("uninstall");
  });
});

const server = (over: Record<string, unknown> = {}) =>
  serverUpdateButton({ busy: false, kind: null, state: "idle", restarting: false, updateAvailable: false, latestVersion: "0.8.5", runningVersion: "0.8.4", ...over });

describe("server update button", () => {
  it("walks check → update → updating → restarting → up to date", () => {
    expect(server().label).toBe("Check for server updates");
    expect(server({ updateAvailable: true })).toMatchObject({ label: "Update server to 0.8.5", action: "update" });
    expect(server({ busy: true, kind: "update" })).toMatchObject({ label: "Updating server…", disabled: true });
    expect(server({ busy: true, kind: "update", restarting: true }).label).toBe("Restarting server…");
    expect(server({ state: "uptodate" })).toMatchObject({ label: "Server up to date", disabled: true });
  });
  it("never labels an update with the running version (stale latest)", () => {
    // Screenshot bug: running 0.8.20, cached latest 0.8.20, helper available.
    expect(server({ state: "available", latestVersion: "0.8.20", runningVersion: "0.8.20" }))
      .toMatchObject({ label: "Update server", action: "update" });
    expect(server({ updateAvailable: true, latestVersion: "0.8.20", runningVersion: "0.8.20" }).label)
      .not.toContain("0.8.20");
    expect(server({ state: "available", latestVersion: "0.8.21", runningVersion: "0.8.20" }).label)
      .toBe("Update server to 0.8.21");
    expect(server({ state: "uptodate", latestVersion: "0.8.20", runningVersion: "0.8.20" }))
      .toMatchObject({ label: "Server up to date", disabled: true });
  });
  it("failure offers retry, not a dead end", () => {
    expect(server({ state: "failed", kind: "update" })).toMatchObject({ label: "Retry server update", action: "update" });
    expect(server({ state: "failed", kind: "check" })).toMatchObject({ label: "Check again", action: "check" });
  });
});

describe("app update status", () => {
  const st = (over: Record<string, unknown> = {}) =>
    appUpdateStatus({ installedVersion: "0.8.6", latestVersion: "0.8.6", phase: "idle", downloadedVersion: null, ...over });
  it("installed == latest is up to date, never mismatch", () => {
    expect(st()).toMatchObject({ status: "up-to-date", label: "Up to date", updateAvailable: false });
    // Even if a same-version APK was downloaded with a different signature.
    expect(st({ phase: "mismatch", downloadedVersion: "0.8.6" }).status).toBe("up-to-date");
    expect(st({ phase: "ready", downloadedVersion: "0.8.6" }).status).toBe("up-to-date");
  });
  it("newer latest, downloaded, and real mismatch states", () => {
    expect(st({ latestVersion: "0.8.7" })).toMatchObject({ status: "update-available", label: "Update available: 0.8.7" });
    expect(st({ latestVersion: "0.8.7", phase: "ready", downloadedVersion: "0.8.7" }).status).toBe("downloaded");
    expect(st({ latestVersion: "0.8.7", phase: "mismatch", downloadedVersion: "0.8.7" }).status).toBe("mismatch");
    expect(st({ latestVersion: null }).status).toBe("unknown");
    expect(st({ installedVersion: null }).label).toContain("Latest available is 0.8.6");
  });
  it("version compare and changelog cleaning", () => {
    expect(compareVersions("0.8.10", "0.8.6")).toBeGreaterThan(0);
    expect(compareVersions("v0.8.6", "0.8.6")).toBe(0);
    expect(cleanChangelog("## Fixes\n- CORS now allows `PUT`\n- **Settings** save")).toEqual(["Fixes", "CORS now allows PUT", "Settings save"]);
  });
});
