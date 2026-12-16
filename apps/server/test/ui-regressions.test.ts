import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("tablet breakpoint", () => {
  const platform = read("../../web/src/app/platform.tsx");
  it("uses one sidebar breakpoint for init and resize", () => {
    const queries = [...platform.matchAll(/matchMedia\("\(min-width: (\d+)px\)"\)/g)].map((m) => m[1]);
    expect(queries.length).toBeGreaterThan(0);
    expect(new Set(queries).size).toBe(1);
    expect(queries[0]).toBe("768");
  });
});

describe("note body colour", () => {
  const markdown = read("../../web/src/lib/markdown.tsx");
  it("uses the theme foreground token, not a hard-coded pale colour", () => {
    expect(markdown).not.toContain("#d4d7de");
    expect(markdown).toContain("selectable min-w-0 break-words text-[15px] leading-relaxed text-fg");
  });
});

describe("mock AI relative dates", () => {
  const mock = read("../../../tests/lib/mock-ai.mjs");
  it("resolves tomorrow against the prompt's local date, not UTC", () => {
    expect(mock).toContain("addDays(today(system), 1)");
    expect(mock).toMatch(/Today is \\w\+/);
  });
});

describe("notification icon is PNG", () => {
  it("service worker passes a PNG icon+badge, never SVG (Edge toast fallback)", () => {
    const sw = read("../../web/public/sw.js");
    expect(sw).toContain('icon: ICON, badge: BADGE');
    expect(sw).toMatch(/const BADGE = "\/badge-96\.png\?v=/);
    expect(sw).toMatch(/const ICON = "\/icon-192\.png\?v=/);
    expect(sw).not.toMatch(/icon:.*\.svg/);
  });
  it("manifest and favicon reference generated PNG icons", () => {
    const manifest = read("../../web/public/manifest.webmanifest");
    expect(manifest).toContain("/icon-192.png");
    expect(manifest).toContain("/icon-maskable-512.png");
    expect(read("../../web/index.html")).toContain("/favicon-32.png");
    expect(read("../../web/package.json")).toContain("generate-icons.mjs");
  });
});

describe("login viewport anchoring", () => {
  it("never counts the keyboard twice: no visualViewport sizing, no focus scroll shove", () => {
    const login = read("../../web/src/web/Login.tsx");
    const css = read("../../web/src/styles.css");
    const main = read("../../web/android/app/src/main/java/app/omnicore/mobile/MainActivity.java");
    expect(login).not.toContain("window.visualViewport");
    expect(login).not.toContain("--vv-h");
    expect(login).not.toContain("scrollIntoView");
    expect(login).not.toContain("keepVisible");
    expect(css).toContain("justify-content: safe center");
    expect(css).toMatch(/\.login-shell \{[^}]*height: 100%/);
    expect(css).not.toContain("var(--vv-h");
    // Native: IME padding only when adjustResize did not already shrink.
    expect(main).toContain("alreadyResized");
    expect(main).not.toContain("Math.max(bars.bottom, ime.bottom));\n            return");
  });
});

describe("native dialog theme", () => {
  it("splash theme swaps to the real theme; pickers get a clean dialog theme", () => {
    const styles = read("../../web/android/app/src/main/res/values/styles.xml");
    const night = read("../../web/android/app/src/main/res/values-night/styles.xml");
    const main = read("../../web/android/app/src/main/java/app/omnicore/mobile/MainActivity.java");
    // Launch theme must hand over to the real theme, or every native
    // dialog inherits the splash logo as its window background.
    expect(styles).toContain("postSplashScreenTheme");
    expect(main).toContain("SplashScreen.installSplashScreen(this)");
    for (const s of [styles, night]) {
      expect(s).toContain('style name="AppTheme.PickerDialog"');
      expect(s).toContain("android:datePickerDialogTheme");
      expect(s).toContain("android:timePickerDialogTheme");
      expect(s).toContain("android:alertDialogTheme");
      expect(s).toContain("@drawable/dialog_bg");
    }
    // The splash drawable is referenced only by the launch theme.
    expect(styles.match(/@drawable\/splash/g)).toHaveLength(1);
    expect(night).not.toContain("@drawable/splash");
  });
});

describe("full-app audit fixes (v0.8.39)", () => {
  it("notifications: never exact, silent routed quiet, branded small icon", () => {
    const native = read("../../web/src/app/native.ts");
    expect(native).toContain("isExactNotification: false");
    expect(native).toContain("omnicore-quiet");
    expect(native).toContain('smallIcon: "ic_stat_omnicore"');
    expect(read("../../web/capacitor.config.ts")).toContain('smallIcon: "ic_stat_omnicore"');
    expect(read("../../web/android/app/src/main/res/drawable/ic_stat_omnicore.xml")).toContain("<vector");
  });
  it("downloads go through the native bridge in the app, never blob anchors", () => {
    const api = read("../../web/src/lib/api.ts");
    expect(api).toContain("saveToDownloads");
    expect(api.match(/saveBlob\(await res\.blob\(\)/g)?.length).toBeGreaterThanOrEqual(3);
    const settings = read("../../web/src/app/SettingsScreen.tsx");
    expect(settings).toContain('saveBlob(new Blob([keyFile]');
    expect(settings).not.toContain("omnicore-backup-key.json\"; a.click()");
    const plugin = read("../../web/android/app/src/main/java/app/omnicore/mobile/OmniNativePlugin.java");
    expect(plugin).toContain("public void saveToDownloads(PluginCall call)");
  });
  it("location permission declared; login shell has no double safe-area", () => {
    expect(read("../../web/android/app/src/main/AndroidManifest.xml")).toContain("ACCESS_COARSE_LOCATION");
    expect(read("../../web/src/web/Login.tsx")).not.toContain('className="login-shell tg"');
  });
});

describe("custom pickers (v0.8.41)", () => {
  it("no native date/time/datetime inputs or showPicker anywhere in the app", () => {
    for (const f of ["AddSheet", "AntiPro", "CaptureScreen", "HabitScreens", "SettingsScreen", "TaskScreen", "screens"]) {
      const s = read(`../../web/src/app/${f}.tsx`);
      expect(s, f).not.toMatch(/type="(date|time|datetime-local)"/);
      expect(s, f).not.toContain("showPicker");
    }
    const ui = read("../../web/src/app/ui.tsx");
    expect(ui).toContain("export function DateField");
    expect(ui).toContain("export function TimeField");
    expect(ui).toContain("export function DateTimeField");
    // Select popover capped so tablet triggers don't stretch rows into ovals.
    expect(ui).toContain("Math.min(Math.max(r.width, 220), 420,");
  });
});
