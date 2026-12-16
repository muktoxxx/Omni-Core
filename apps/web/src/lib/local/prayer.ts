/**
 * Prayer-time calculation, in code, no external API: the standard solar-position
 * algorithm (sun declination + equation of time, USNO approximation as used by
 * PrayTimes-style calculators). Accuracy is about a minute, which is what every
 * method table rounds to anyway. Times are local wall-clock HH:mm for the given
 * date/coords/UTC offset; the caller supplies the offset for its timezone.
 */

export const PRAYER_KEYS = ["fajr", "dhuhr", "asr", "maghrib", "isha"] as const;
export type PrayerKey = (typeof PRAYER_KEYS)[number];
export const PRAYER_LABELS: Record<PrayerKey, string> = {
  fajr: "Fajr", dhuhr: "Dhuhr", asr: "Asr", maghrib: "Maghrib", isha: "Isha",
};

export const PRAYER_METHODS = {
  "umm-al-qura": { label: "Umm al-Qura (Makkah)", fajrAngle: 18.5, ishaAngle: null, ishaAfterMaghribMin: 90 },
  mwl: { label: "Muslim World League", fajrAngle: 18, ishaAngle: 17, ishaAfterMaghribMin: null },
  isna: { label: "ISNA (North America)", fajrAngle: 15, ishaAngle: 15, ishaAfterMaghribMin: null },
  egypt: { label: "Egyptian General Authority", fajrAngle: 19.5, ishaAngle: 17.5, ishaAfterMaghribMin: null },
  karachi: { label: "Karachi (Hanafi regions)", fajrAngle: 18, ishaAngle: 18, ishaAfterMaghribMin: null },
} as const;
export type PrayerMethod = keyof typeof PRAYER_METHODS;
export type AsrSchool = "shafii" | "hanafi";

/** Preset cities for manual location (coords only; timezone stays the server's). */
export const PRESET_CITIES: { name: string; lat: number; lng: number }[] = [
  { name: "Makkah", lat: 21.4225, lng: 39.8262 },
  { name: "Madinah", lat: 24.4672, lng: 39.6111 },
  { name: "Riyadh", lat: 24.7136, lng: 46.6753 },
  { name: "Jeddah", lat: 21.4858, lng: 39.1925 },
  { name: "Dammam", lat: 26.4207, lng: 50.0888 },
  { name: "Dubai", lat: 25.2048, lng: 55.2708 },
  { name: "Abu Dhabi", lat: 24.4539, lng: 54.3773 },
  { name: "Doha", lat: 25.2854, lng: 51.531 },
  { name: "Kuwait City", lat: 29.3759, lng: 47.9774 },
  { name: "Muscat", lat: 23.588, lng: 58.3829 },
  { name: "Manama", lat: 26.2285, lng: 50.586 },
  { name: "Dhaka", lat: 23.8103, lng: 90.4125 },
  { name: "Chattogram", lat: 22.3569, lng: 91.7832 },
  { name: "Karachi", lat: 24.8608, lng: 67.0011 },
  { name: "Lahore", lat: 31.5204, lng: 74.3587 },
  { name: "Delhi", lat: 28.6139, lng: 77.209 },
  { name: "Kuala Lumpur", lat: 3.139, lng: 101.6869 },
  { name: "Jakarta", lat: -6.2088, lng: 106.8456 },
  { name: "Cairo", lat: 30.0444, lng: 31.2357 },
  { name: "Istanbul", lat: 41.0082, lng: 28.9784 },
  { name: "London", lat: 51.5074, lng: -0.1278 },
  { name: "New York", lat: 40.7128, lng: -74.006 },
  { name: "Toronto", lat: 43.6532, lng: -79.3832 },
  { name: "Sydney", lat: -33.8688, lng: 151.2093 },
];

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
const fixAngle = (a: number) => ((a % 360) + 360) % 360;
const fixHour = (h: number) => ((h % 24) + 24) % 24;

/** Julian day for a calendar date at noon UTC (the algorithm's day anchor). */
function julianDay(y: number, m: number, d: number): number {
  if (m <= 2) { y -= 1; m += 12; }
  const a = Math.floor(y / 100);
  const b = 2 - a + Math.floor(a / 4);
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + d + b - 1524.5;
}

/** Sun declination (degrees) and equation of time (hours) for a Julian day. */
function sunPosition(jd: number): { declination: number; equation: number } {
  const d = jd - 2451545.0;
  const g = fixAngle(357.529 + 0.98560028 * d);
  const q = fixAngle(280.459 + 0.98564736 * d);
  const l = fixAngle(q + 1.915 * Math.sin(rad(g)) + 0.02 * Math.sin(rad(2 * g)));
  const e = 23.439 - 0.00000036 * d;
  const ra = fixHour(deg(Math.atan2(Math.cos(rad(e)) * Math.sin(rad(l)), Math.cos(rad(l)))) / 15);
  const declination = deg(Math.asin(Math.sin(rad(e)) * Math.sin(rad(l))));
  const equation = q / 15 - ra;
  return { declination, equation };
}

export interface PrayerTimes {
  /** HH:mm local wall clock, rounded to the nearest minute. */
  fajr: string; sunrise: string; dhuhr: string; asr: string; maghrib: string; isha: string;
  /** Minutes since local midnight (unrounded order is the same). */
  minutes: Record<PrayerKey | "sunrise", number>;
  isFriday: boolean;
}

const fmt = (hours: number): string => {
  const total = Math.round(fixHour(hours) * 60) % (24 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};

/**
 * Prayer times for `date` (YYYY-MM-DD) at lat/lng, `tzOffsetHours` east of UTC
 * (e.g. 3 for Asia/Riyadh). High latitudes where the sun never reaches the
 * Fajr/Isha angle fall back to the angle-based portion of the night.
 */
export function prayerTimes(
  date: string, lat: number, lng: number, tzOffsetHours: number,
  method: PrayerMethod = "umm-al-qura", asrSchool: AsrSchool = "shafii",
): PrayerTimes {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const jd = julianDay(y, m, d) - lng / (15 * 24);
  const { declination, equation } = sunPosition(jd);
  const noon = fixHour(12 - equation); // solar noon in "sun time" hours
  const toLocal = (sunHours: number) => fixHour(sunHours + tzOffsetHours - lng / 15);

  // Hour angle (hours from solar noon) at which the sun is `angle` below horizon.
  const hourAngle = (angle: number): number => {
    const cosH = (-Math.sin(rad(angle)) - Math.sin(rad(declination)) * Math.sin(rad(lat))) /
      (Math.cos(rad(declination)) * Math.cos(rad(lat)));
    if (cosH < -1 || cosH > 1) return Number.NaN; // sun never gets there today
    return deg(Math.acos(cosH)) / 15;
  };
  const asrAngle = -deg(Math.atan(1 / ((asrSchool === "hanafi" ? 2 : 1) + Math.tan(rad(Math.abs(lat - declination))))));

  const cfg = PRAYER_METHODS[method];
  let fajr = noon - hourAngle(cfg.fajrAngle);
  let sunrise = noon - hourAngle(0.833);
  let sunset = noon + hourAngle(0.833);
  let isha = cfg.ishaAfterMaghribMin !== null
    ? sunset + cfg.ishaAfterMaghribMin / 60
    : noon + hourAngle(cfg.ishaAngle!);
  const asr = noon + hourAngle(asrAngle);

  if (Number.isNaN(sunrise) || Number.isNaN(sunset)) {
    // Polar day/night: clamp to a 12h day around solar noon so the UI still works.
    sunrise = noon - 6; sunset = noon + 6;
  }
  const night = fixHour(sunrise - sunset); // sunset -> sunrise span
  if (Number.isNaN(fajr)) fajr = sunrise - (cfg.fajrAngle / 60) * night;
  if (Number.isNaN(isha)) isha = sunset + ((cfg.ishaAngle ?? 18) / 60) * night;

  const local = {
    fajr: toLocal(fajr), sunrise: toLocal(sunrise), dhuhr: toLocal(noon),
    asr: toLocal(asr), maghrib: toLocal(sunset), isha: toLocal(isha),
  };
  return {
    fajr: fmt(local.fajr), sunrise: fmt(local.sunrise), dhuhr: fmt(local.dhuhr),
    asr: fmt(local.asr), maghrib: fmt(local.maghrib), isha: fmt(local.isha),
    minutes: Object.fromEntries(Object.entries(local).map(([k, v]) => [k, Math.round(v * 60)])) as PrayerTimes["minutes"],
    isFriday: new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 5,
  };
}

/** UTC offset (hours, fractional allowed) of an IANA timezone on a date, via Intl. */
export function tzOffsetHours(timeZone: string, date: string): number {
  const noonUtc = new Date(`${date}T12:00:00Z`);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(noonUtc).map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
  return (asUtc - noonUtc.getTime()) / 3_600_000;
}
