// Current-location capture for project info: sample high-accuracy fixes for
// up to ~15s and keep the most accurate one, instead of saving the first
// rough fix. Pure/injectable so the accuracy logic is unit-testable.

export interface LocationFix {
  lat: number;
  lng: number;
  /** Metres; lower is better. Infinity = device reported no accuracy. */
  accuracy: number;
  timestamp: number;
}

export interface GeoLike {
  watchPosition(
    success: (pos: { coords: { latitude: number; longitude: number; accuracy: number }; timestamp: number }) => void,
    error: (err: { code: number; message?: string }) => void,
    options: { enableHighAccuracy: boolean; maximumAge: number; timeout: number },
  ): number;
  clearWatch(id: number): void;
}

export const SAMPLE_MS = 15_000;
/** Stop early once a fix this good arrives; waiting longer rarely helps. */
export const GOOD_ENOUGH_M = 5;
/** Worse than this needs an explicit user confirm before saving. */
export const POOR_ACCURACY_M = 30;

export function mapsUrlFor(fix: Pick<LocationFix, "lat" | "lng">): string {
  return `https://www.google.com/maps/search/?api=1&query=${fix.lat.toFixed(6)},${fix.lng.toFixed(6)}`;
}

export function coordsLabel(fix: Pick<LocationFix, "lat" | "lng">): string {
  return `${fix.lat.toFixed(6)}, ${fix.lng.toFixed(6)}`;
}

export function isPoorAccuracy(fix: Pick<LocationFix, "accuracy">): boolean {
  return !Number.isFinite(fix.accuracy) || fix.accuracy > POOR_ACCURACY_M;
}

/** Most accurate fix wins; ties go to the newest. Unknown accuracy
 * (Infinity) is kept as a last resort so the pin can still be confirmed,
 * never silently dropped or saved without the poor-accuracy confirm. */
export function bestFix(fixes: LocationFix[]): LocationFix | null {
  let best: LocationFix | null = null;
  for (const f of fixes) {
    if (!Number.isFinite(f.lat) || !Number.isFinite(f.lng) || Number.isNaN(f.accuracy) || f.accuracy < 0) continue;
    if (!best || f.accuracy < best.accuracy || (f.accuracy === best.accuracy && f.timestamp > best.timestamp)) best = f;
  }
  return best;
}

export function geoErrorText(code: number): string {
  if (code === 1) return "Location permission was denied. Allow precise location for OmniCore in system settings, then try again. Nothing was saved.";
  if (code === 2) return "Your device couldn't get a location fix. Check that device location/GPS is on, then try again. Nothing was saved.";
  if (code === 3) return "Getting your location timed out. Move somewhere with a clearer view of the sky and try again. Nothing was saved.";
  if (code === 4) return "Location isn't available in this Telegram version. Update Telegram, or paste a maps link instead. Nothing was saved.";
  if (code === 5) return "Location permission was denied in Telegram. Allow location for OmniCore in Telegram settings, then try again. Nothing was saved.";
  return "Couldn't get your current location. Nothing was saved.";
}

export class GeoCaptureError extends Error {
  code: number;
  constructor(code: number) {
    super(geoErrorText(code));
    this.code = code;
  }
}

/**
 * Watch high-accuracy fixes for up to `sampleMs`, reporting the best-so-far
 * accuracy live via onUpdate, then resolve with the most accurate fix.
 * Rejects with GeoCaptureError on permission/GPS failure when no fix arrived;
 * a late error after at least one fix still resolves with that fix.
 */
export function sampleCurrentLocation(
  geo: GeoLike,
  opts: { sampleMs?: number; goodEnoughM?: number; onUpdate?: (best: LocationFix) => void; signal?: AbortSignal; now?: () => number } = {},
): Promise<LocationFix> {
  const sampleMs = opts.sampleMs ?? SAMPLE_MS;
  const goodEnoughM = opts.goodEnoughM ?? GOOD_ENOUGH_M;
  return new Promise((resolve, reject) => {
    const fixes: LocationFix[] = [];
    const startedAt = (opts.now ?? Date.now)();
    let done = false;
    let watchId = -1; // a provider may call back synchronously, before watchPosition returns
    const finish = (err?: GeoCaptureError) => {
      if (done) return;
      done = true;
      opts.signal?.removeEventListener("abort", onAbort);
      clearTimeout(timer);
      if (watchId >= 0) geo.clearWatch(watchId);
      const best = bestFix(fixes);
      if (best) resolve(best);
      else reject(err ?? new GeoCaptureError(3));
    };
    const onAbort = () => finish(new GeoCaptureError(3));
    if (opts.signal?.aborted) { reject(new GeoCaptureError(3)); return; }
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => finish(), sampleMs);
    watchId = geo.watchPosition(
      (pos) => {
        const fix: LocationFix = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          // null/NaN accuracy (some Telegram/Android fixes) = unknown, not "no fix".
          accuracy: Number.isFinite(pos.coords.accuracy) && pos.coords.accuracy >= 0 ? pos.coords.accuracy : Number.POSITIVE_INFINITY,
          timestamp: pos.timestamp,
        };
        if (fix.timestamp && fix.timestamp < startedAt - 5_000) return; // stale cached fix
        fixes.push(fix);
        const best = bestFix(fixes);
        if (best) opts.onUpdate?.(best);
        if (best && best.accuracy <= goodEnoughM) finish();
      },
      (err) => finish(new GeoCaptureError(err.code)),
      { enableHighAccuracy: true, maximumAge: 0, timeout: sampleMs },
    );
    if (done) geo.clearWatch(watchId); // finished synchronously inside watchPosition
  });
}

export interface TgLocationManagerLike {
  isInited: boolean;
  isLocationAvailable: boolean;
  isAccessGranted: boolean;
  init(cb?: () => void): void;
  getLocation(cb: (data: { latitude: number; longitude: number; horizontal_accuracy?: number | null } | null) => void): void;
}

/**
 * Telegram Mini App (Bot API 8.0+) LocationManager adapted to GeoLike so it
 * feeds the same sampler. Unavailable (old client) is code 4, denied access
 * code 5, granted-but-no-fix code 2 — never conflated. clearWatch stops polling.
 */
export function telegramGeo(lm: TgLocationManagerLike, pollMs = 1_500): GeoLike {
  const stops = new Map<number, () => void>();
  let nextId = 1;
  return {
    watchPosition(success, error) {
      const id = nextId++;
      let stopped = false;
      stops.set(id, () => { stopped = true; });
      const poll = () => {
        if (stopped) return;
        lm.getLocation((d) => {
          if (stopped) return;
          if (d) {
            success({ coords: { latitude: d.latitude, longitude: d.longitude, accuracy: d.horizontal_accuracy ?? Number.POSITIVE_INFINITY }, timestamp: Date.now() });
            setTimeout(poll, pollMs);
          } else {
            error({ code: lm.isAccessGranted ? 2 : 5 });
          }
        });
      };
      const start = () => {
        if (stopped) return;
        if (!lm.isLocationAvailable) { error({ code: 4 }); return; }
        poll();
      };
      if (lm.isInited) start(); else lm.init(start);
      return id;
    },
    clearWatch(id) { stops.get(id)?.(); stops.delete(id); },
  };
}
