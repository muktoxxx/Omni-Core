import { describe, expect, it } from "vitest";
import { AuthGate, AuthThrottle } from "../src/security.js";

const T0 = 1_700_000_000_000;

describe("AuthThrottle", () => {
  it("locks after maxFailures and does not extend or clear the lock on further failures", () => {
    const t = new AuthThrottle(3, 60_000, 15 * 60_000);
    t.fail("1.2.3.4", T0);
    t.fail("1.2.3.4", T0 + 1);
    expect(t.isLocked("1.2.3.4", T0 + 2)).toBe(false);
    t.fail("1.2.3.4", T0 + 2);
    expect(t.isLocked("1.2.3.4", T0 + 3)).toBe(true);
    // A failure after the window but during the lock must not clear it early…
    t.fail("1.2.3.4", T0 + 61_000);
    expect(t.isLocked("1.2.3.4", T0 + 61_001)).toBe(true);
    // …nor extend it past the original lock expiry.
    expect(t.isLocked("1.2.3.4", T0 + 2 + 15 * 60_000 + 1)).toBe(false);
  });
});

describe("AuthGate", () => {
  it("per-IP lock is absolute, even for correct credentials", () => {
    const gate = new AuthGate();
    for (let i = 0; i < 10; i++) gate.fail("203.0.113.7", T0 + i);
    expect(gate.ipLocked("203.0.113.7", T0 + 11)).toBe(true);
    expect(gate.ipLocked("10.0.0.1", T0 + 11)).toBe(false);
  });

  it("global lock: sessions and known-good token IPs pass, fresh-IP guesses get no oracle", () => {
    const gate = new AuthGate();
    gate.succeed("10.0.0.1", T0); // owner authenticated recently from this IP
    // Distributed guessing: 50 failures from rotating IPs exhaust the budget.
    for (let i = 0; i < 50; i++) gate.fail(`198.51.100.${i + 1}`, T0 + 1000 + i);
    expect(gate.globalLocked(T0 + 2000)).toBe(true);
    // Owner is not locked out: existing session, or correct token from known IP.
    expect(gate.bypassesGlobalLock("10.0.0.1", "session", T0 + 2000)).toBe(true);
    expect(gate.bypassesGlobalLock("10.0.0.1", "token", T0 + 2000)).toBe(true);
    // A fresh IP gets no oracle: correct token and wrong guess are both refused.
    expect(gate.bypassesGlobalLock("198.51.100.250", "token", T0 + 2000)).toBe(false);
    expect(gate.bypassesGlobalLock("198.51.100.250", "none", T0 + 2000)).toBe(false);
    // Known-good status expires (short window here so the global lock is
    // still active when it lapses).
    const shortGate = new AuthGate(1000);
    shortGate.succeed("10.0.0.1", T0);
    for (let i = 0; i < 50; i++) shortGate.fail(`198.51.100.${i + 1}`, T0 + 500 + i);
    expect(shortGate.bypassesGlobalLock("10.0.0.1", "token", T0 + 900)).toBe(true);
    expect(shortGate.bypassesGlobalLock("10.0.0.1", "token", T0 + 1500)).toBe(false);
  });

  it("global lock expires on schedule even under continued attack", () => {
    const gate = new AuthGate();
    for (let i = 0; i < 50; i++) gate.fail(`198.51.100.${i + 1}`, T0 + i);
    expect(gate.globalLocked(T0 + 100)).toBe(true);
    for (let i = 0; i < 50; i++) gate.fail(`192.0.2.${i + 1}`, T0 + 60_000 + i);
    expect(gate.globalLocked(T0 + 49 + 5 * 60_000 + 1)).toBe(false);
  });

  it("without a global lock everything may proceed to credential checks", () => {
    const gate = new AuthGate();
    gate.fail("198.51.100.1", T0);
    expect(gate.bypassesGlobalLock("198.51.100.2", "none", T0)).toBe(true);
  });
});

import { hasDangerousKey } from "../src/http.js";

describe("hasDangerousKey (prototype pollution guard)", () => {
  it("rejects dangerous keys at any depth, in objects and arrays", () => {
    expect(hasDangerousKey(JSON.parse('{"__proto__":{"polluted":true}}'))).toBe(true);
    expect(hasDangerousKey(JSON.parse('{"a":{"constructor":{"prototype":{}}}}'))).toBe(true);
    expect(hasDangerousKey({ a: [{ prototype: 1 }] })).toBe(true);
    expect(hasDangerousKey({ constructor: "x" })).toBe(true);
  });
  it("allows ordinary bodies, including the words as values", () => {
    expect(hasDangerousKey({ text: "__proto__ constructor prototype", nested: { a: [1, "x", null] } })).toBe(false);
    expect(hasDangerousKey({})).toBe(false);
    expect(hasDangerousKey("constructor")).toBe(false);
    expect(hasDangerousKey(null)).toBe(false);
  });
});
