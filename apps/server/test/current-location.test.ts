import { describe, expect, it } from "vitest";
import {
  bestFix, coordsLabel, geoErrorText, isPoorAccuracy, mapsUrlFor, sampleCurrentLocation, telegramGeo,
  type GeoLike, type LocationFix, type TgLocationManagerLike,
} from "../../web/src/lib/currentLocation.ts";

const fix = (accuracy: number, timestamp = 0, lat = 24.7136, lng = 46.6753): LocationFix =>
  ({ lat, lng, accuracy, timestamp });

function fakeGeo(script: Array<{ fix?: LocationFix; errorCode?: number; delayMs: number }>): GeoLike & { cleared: number[]; options?: unknown } {
  const geo: GeoLike & { cleared: number[]; options?: unknown } = {
    cleared: [],
    watchPosition(success, error, options) {
      geo.options = options;
      for (const step of script) {
        setTimeout(() => {
          if (step.fix) success({ coords: { latitude: step.fix.lat, longitude: step.fix.lng, accuracy: step.fix.accuracy }, timestamp: step.fix.timestamp });
          else error({ code: step.errorCode ?? 2 });
        }, step.delayMs);
      }
      return 7;
    },
    clearWatch(id) { geo.cleared.push(id); },
  };
  return geo;
}

describe("current location capture", () => {
  it("keeps the most accurate fix, not the first or last", () => {
    expect(bestFix([fix(40, 1), fix(8, 2), fix(25, 3)])?.accuracy).toBe(8);
    expect(bestFix([fix(8, 1), fix(8, 2)])?.timestamp).toBe(2);
    expect(bestFix([])).toBeNull();
    expect(bestFix([fix(Number.NaN, 1), fix(20, 2)])?.accuracy).toBe(20);
    expect(bestFix([fix(Number.NaN, 1)])).toBeNull();
  });

  it("builds an exact-coordinate Google Maps link and label", () => {
    expect(mapsUrlFor(fix(8))).toBe("https://www.google.com/maps/search/?api=1&query=24.713600,46.675300");
    expect(coordsLabel(fix(8))).toBe("24.713600, 46.675300");
  });

  it("flags accuracy worse than 30m as poor", () => {
    expect(isPoorAccuracy(fix(30))).toBe(false);
    expect(isPoorAccuracy(fix(31))).toBe(true);
    expect(isPoorAccuracy(fix(Number.NaN))).toBe(true);
    expect(isPoorAccuracy(fix(Number.POSITIVE_INFINITY))).toBe(true);
    // Unknown accuracy is a last resort, beaten by any finite fix.
    expect(bestFix([fix(Number.POSITIVE_INFINITY, 1), fix(40, 2)])?.accuracy).toBe(40);
    expect(bestFix([fix(Number.POSITIVE_INFINITY, 1)])?.accuracy).toBe(Number.POSITIVE_INFINITY);
  });

  it("samples high-accuracy fixes and resolves with the best within the window", async () => {
    const geo = fakeGeo([
      { fix: fix(45, Date.now()), delayMs: 1 },
      { fix: fix(9, Date.now()), delayMs: 5 },
      { fix: fix(20, Date.now()), delayMs: 10 },
    ]);
    const updates: number[] = [];
    const best = await sampleCurrentLocation(geo, { sampleMs: 40, onUpdate: (f) => updates.push(f.accuracy) });
    expect(best.accuracy).toBe(9);
    expect(updates).toEqual([45, 9, 9]);
    expect(geo.options).toMatchObject({ enableHighAccuracy: true, maximumAge: 0 });
    expect(geo.cleared).toEqual([7]);
  });

  it("stops early on a fix of 5m or better", async () => {
    const geo = fakeGeo([{ fix: fix(4, Date.now()), delayMs: 1 }, { fix: fix(2, Date.now()), delayMs: 30 }]);
    const best = await sampleCurrentLocation(geo, { sampleMs: 5_000 });
    expect(best.accuracy).toBe(4);
  });

  it("permission denied rejects with a clear nothing-saved message", async () => {
    const geo = fakeGeo([{ errorCode: 1, delayMs: 1 }]);
    await expect(sampleCurrentLocation(geo, { sampleMs: 40 })).rejects.toThrow(/permission was denied.*Nothing was saved/i);
    expect(geoErrorText(2)).toMatch(/GPS is on.*Nothing was saved/i);
    expect(geoErrorText(3)).toMatch(/timed out.*Nothing was saved/i);
  });

  it("no fix in the window rejects as a timeout; a late error keeps the fix", async () => {
    await expect(sampleCurrentLocation(fakeGeo([]), { sampleMs: 20 })).rejects.toThrow(/timed out/i);
    const geo = fakeGeo([{ fix: fix(12, Date.now()), delayMs: 1 }, { errorCode: 2, delayMs: 5 }]);
    await expect(sampleCurrentLocation(geo, { sampleMs: 40 })).resolves.toMatchObject({ accuracy: 12 });
  });
  it("ignores stale cached fixes and honours abort (sheet close)", async () => {
    const now = 1_000_000;
    const geo = fakeGeo([{ fix: fix(3, now - 60_000), delayMs: 1 }, { fix: fix(18, now), delayMs: 5 }]);
    await expect(sampleCurrentLocation(geo, { sampleMs: 30, now: () => now })).resolves.toMatchObject({ accuracy: 18 });
    const ctl = new AbortController();
    const pending = sampleCurrentLocation(fakeGeo([]), { sampleMs: 5_000, signal: ctl.signal });
    ctl.abort();
    await expect(pending).rejects.toThrow(/timed out/i);
  });
});

describe("telegram LocationManager adapter + unknown accuracy", () => {
  const lm = (over: Partial<TgLocationManagerLike>): TgLocationManagerLike => ({
    isInited: true, isLocationAvailable: true, isAccessGranted: true,
    init(cb) { cb?.(); }, getLocation(cb) { cb(null); }, ...over,
  });

  it("unavailable, denied and granted-but-no-fix are distinct errors", async () => {
    await expect(sampleCurrentLocation(telegramGeo(lm({ isLocationAvailable: false })), { sampleMs: 40 }))
      .rejects.toThrow(/isn't available in this Telegram version.*Nothing was saved/i);
    await expect(sampleCurrentLocation(telegramGeo(lm({ isAccessGranted: false })), { sampleMs: 40 }))
      .rejects.toThrow(/denied in Telegram.*Telegram settings.*Nothing was saved/i);
    await expect(sampleCurrentLocation(telegramGeo(lm({})), { sampleMs: 40 }))
      .rejects.toThrow(/couldn't get a location fix.*Nothing was saved/i);
  });

  it("null horizontal_accuracy keeps the pin as unknown-accuracy, not dropped", async () => {
    const geo = telegramGeo(lm({ getLocation(cb) { cb({ latitude: 24.7136, longitude: 46.6753, horizontal_accuracy: null }); } }), 5);
    const best = await sampleCurrentLocation(geo, { sampleMs: 30 });
    expect(best.accuracy).toBe(Number.POSITIVE_INFINITY);
    expect(isPoorAccuracy(best)).toBe(true); // routes to the confirm, never auto-saves
    // Same for a web fix reporting NaN accuracy.
    const web = fakeGeo([{ fix: fix(Number.NaN, Date.now()), delayMs: 1 }]);
    await expect(sampleCurrentLocation(web, { sampleMs: 30 })).resolves.toMatchObject({ accuracy: Number.POSITIVE_INFINITY });
  });

  it("a poor-only window resolves the poor fix for the confirm path", async () => {
    const geo = fakeGeo([{ fix: fix(85, Date.now()), delayMs: 1 }]);
    const best = await sampleCurrentLocation(geo, { sampleMs: 30 });
    expect(best.accuracy).toBe(85);
    expect(isPoorAccuracy(best)).toBe(true);
  });

  it("abort (sheet close) stops Telegram polling via clearWatch", async () => {
    let polls = 0;
    const geo = telegramGeo(lm({ getLocation(cb) { polls++; cb({ latitude: 1, longitude: 2, horizontal_accuracy: 50 }); } }), 5);
    const ctl = new AbortController();
    const pending = sampleCurrentLocation(geo, { sampleMs: 5_000, signal: ctl.signal });
    await new Promise((r) => setTimeout(r, 20));
    ctl.abort();
    await expect(pending).resolves.toMatchObject({ accuracy: 50 });
    const atAbort = polls;
    await new Promise((r) => setTimeout(r, 25));
    expect(polls).toBe(atAbort);
  });
});
