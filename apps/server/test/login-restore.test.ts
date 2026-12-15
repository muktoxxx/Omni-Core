import { describe, expect, it } from "vitest";
// @ts-expect-error web module, plain TS with no DOM deps
import { classifyLoginFailure, loginFailureMessage, normalizeServerUrl } from "../../web/src/app/connection.ts";

describe("normalizeServerUrl", () => {
  it("keeps explicit scheme, port and trims trailing slashes", () => {
    expect(normalizeServerUrl("http://192.168.8.32:3000/")).toBe("http://192.168.8.32:3000");
    expect(normalizeServerUrl(" https://omni.example.com/// ")).toBe("https://omni.example.com");
  });
  it("adds http for home-network addresses, https for domains", () => {
    expect(normalizeServerUrl("192.168.8.32:3000")).toBe("http://192.168.8.32:3000");
    expect(normalizeServerUrl("10.0.0.5:3000/")).toBe("http://10.0.0.5:3000");
    expect(normalizeServerUrl("172.20.1.2")).toBe("http://172.20.1.2");
    expect(normalizeServerUrl("localhost:3000")).toBe("http://localhost:3000");
    expect(normalizeServerUrl("omni.local:3000")).toBe("http://omni.local:3000");
    expect(normalizeServerUrl("omni.example.com")).toBe("https://omni.example.com");
    expect(normalizeServerUrl("172.32.1.2")).toBe("https://172.32.1.2");
  });
  it("empty stays empty (same-origin browser), garbage is null", () => {
    expect(normalizeServerUrl("")).toBe("");
    expect(normalizeServerUrl("   ")).toBe("");
    expect(normalizeServerUrl("http://")).toBeNull();
  });
});

describe("classifyLoginFailure", () => {
  it("distinguishes unreachable, rejected, rate-limited, bad address", () => {
    expect(classifyLoginFailure(new TypeError("Failed to fetch"))).toBe("unreachable");
    expect(classifyLoginFailure({ status: 401 })).toBe("password-rejected");
    expect(classifyLoginFailure({ status: 403 })).toBe("password-rejected");
    expect(classifyLoginFailure({ status: 429 })).toBe("rate-limited");
    expect(classifyLoginFailure({ status: 0 })).toBe("bad-address");
  });
  it("distinguishes backup missing (scoped storage) from unreadable/cancelled", () => {
    expect(classifyLoginFailure({ code: "backup_missing", message: "No omnicore-connection.json found in Downloads." })).toBe("backup-missing");
    expect(classifyLoginFailure(new Error("No omnicore-connection.json found in Downloads."))).toBe("backup-missing");
    expect(classifyLoginFailure({ code: "backup_unreadable" })).toBe("backup-unreadable");
    expect(classifyLoginFailure({ code: "backup_cancelled" })).toBe("backup-cancelled");
  });
  it("messages name the server and the next step, never claim found when missing", () => {
    expect(loginFailureMessage("unreachable", "http://192.168.8.32:3000")).toContain("192.168.8.32:3000");
    expect(loginFailureMessage("password-rejected", "https://x.example")).toContain("rejected the saved password");
    expect(loginFailureMessage("backup-missing", "")).toContain("pick omnicore-connection.json");
    expect(loginFailureMessage("backup-missing", "")).not.toContain("Found the backup");
  });
});
