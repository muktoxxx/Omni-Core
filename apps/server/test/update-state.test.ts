import { describe, expect, it } from "vitest";
// @ts-expect-error web module, plain TS with no DOM deps
import { appUpdateButton, serverUpdateButton } from "../../web/src/app/updateState.ts";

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
  serverUpdateButton({ busy: false, kind: null, state: "idle", restarting: false, updateAvailable: false, latestVersion: "0.8.5", ...over });

describe("server update button", () => {
  it("walks check → update → updating → restarting → up to date", () => {
    expect(server().label).toBe("Check for server updates");
    expect(server({ updateAvailable: true })).toMatchObject({ label: "Update server to 0.8.5", action: "update" });
    expect(server({ busy: true, kind: "update" })).toMatchObject({ label: "Updating server…", disabled: true });
    expect(server({ busy: true, kind: "update", restarting: true }).label).toBe("Restarting server…");
    expect(server({ state: "uptodate" })).toMatchObject({ label: "Server up to date", disabled: true });
  });
  it("failure offers retry, not a dead end", () => {
    expect(server({ state: "failed", kind: "update" })).toMatchObject({ label: "Retry server update", action: "update" });
    expect(server({ state: "failed", kind: "check" })).toMatchObject({ label: "Check again", action: "check" });
  });
});
