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
    // No splash drawable anywhere: a splash android:background
    // leaked into text-selection popup windows (giant logo panel over
    // the keyboard). Splash is background colour + icon only, and the
    // window background drawable is pinned to the app colour at runtime.
    expect(styles).not.toContain("@drawable/splash");
    expect(night).not.toContain("@drawable/splash");
    expect(styles).toContain("windowSplashScreenAnimatedIcon");
    expect(main).toContain("window.setBackgroundDrawable(new ColorDrawable(bg))");
    // Selection handles: left/right are mirrors, not identical copies.
    const left = read("../../web/android/app/src/main/res/drawable/text_select_handle_left.xml");
    const right = read("../../web/android/app/src/main/res/drawable/text_select_handle_right.xml");
    expect(left).not.toBe(right);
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

describe("sheet / explain / time-column classes", () => {
  const ui = read("../../web/src/app/ui.tsx");
  it("Sheet focuses once on mount, not on every inline-onClose render", () => {
    expect(ui).toContain("const closeRef = useRef(onClose)");
    expect(ui).toMatch(/Mount\/unmount only[\s\S]{0,200}\}, \[\]\);/);
    expect(ui).not.toContain("}, [onClose]);");
  });
  it("only the top Sheet answers Escape and traps Tab", () => {
    expect(ui).toContain("sheetStack[sheetStack.length - 1] !== id");
    expect(ui).toContain('e.key === "Tab"');
    expect(ui).toContain("sheetStack.splice(i, 1)");
    // Select's Escape closes the listbox only, not the Sheet under it.
    expect(ui).toContain('e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }');
  });
  it("TimeColumns centre once on mount, container-local, no scrollIntoView/refocus", () => {
    const time = ui.slice(ui.indexOf("function TimeColumn"), ui.indexOf("interface FieldProps"));
    expect(time).not.toContain(".scrollIntoView(");
    expect(time).not.toContain(".focus(");
    expect(time).toContain("el.scrollTop +=");
    expect(time).toMatch(/Mount only[\s\S]{0,200}\}, \[\]\);/);
  });
  it("Explain clamps into the viewport and closes on outside/Escape/resize", () => {
    const ex = ui.slice(ui.indexOf("export function Explain"), ui.indexOf("/** Round check box"));
    expect(ex).toContain("window.innerWidth - pop.offsetWidth - 8");
    expect(ex).toContain("max-w-[calc(100vw-16px)]");
    expect(ex).toContain('"pointerdown"');
    expect(ex).toContain('window.addEventListener("keydown", onKey, true)');
    expect(ex).toContain("e.stopPropagation()");
  });
  it("z scale: sheet (40+depth) < palette (50) < select (60) < toast (70)", () => {
    expect(ui).toContain("zIndex: 40 + Math.min(depth, 9)");
    expect(read("../../web/src/web/CommandPalette.tsx")).toContain("z-50");
    expect(ui).toContain("z-[60]");
    expect(ui).toContain("z-[70]");
  });
});

describe("accent contrast + 16px inputs", () => {
  const css = read("../../web/src/styles.css");
  const block = (sel: string) => {
    const m = css.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + " \\{([^}]*)\\}"));
    const out: Record<string, string> = {};
    for (const d of m?.[1].matchAll(/(--tg-[a-z-]+):\s*(#[0-9a-fA-F]{6})/g) ?? []) out[d[1]!] = d[2]!;
    return out;
  };
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  };
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  };
  it("every theme x accent combo passes 4.5:1 for its text pairs", () => {
    for (const dark of [false, true]) {
      for (const accent of [null, "blue", "teal", "violet", "pink"]) {
        const t = {
          ...block(":root"),
          ...(dark ? block(':root[data-theme="dark"]') : {}),
          ...(accent ? block(`:root[data-accent="${accent}"]`) : {}),
          ...(dark && accent ? block(`:root[data-theme="dark"][data-accent="${accent}"]`) : {}),
        };
        const where = `${dark ? "dark" : "light"}/${accent ?? "default"}`;
        // Each accent names its own foreground (no inherited ivory/white).
        if (accent) expect(block(`:root[data-accent="${accent}"]`)["--tg-accent-fg"], where).toBeTruthy();
        expect(ratio(t["--tg-accent-fg"]!, t["--tg-accent"]!), `${where} accent-fg/accent`).toBeGreaterThanOrEqual(4.5);
        expect(ratio(t["--tg-link"]!, t["--tg-accent-soft"]!), `${where} link/soft`).toBeGreaterThanOrEqual(4.5);
        expect(ratio(t["--tg-link"]!, t["--tg-section"]!), `${where} link/section`).toBeGreaterThanOrEqual(4.5);
        expect(ratio(t["--tg-hint"]!, t["--tg-section"]!), `${where} hint/section`).toBeGreaterThanOrEqual(4.5);
        expect(ratio(t["--tg-fg"]!, t["--tg-bg"]!), `${where} fg/bg`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
  it("no text-white on accent anywhere; accent-fg token is mapped", () => {
    expect(css).toContain("--color-accent-fg: var(--tg-accent-fg);");
    for (const f of ["../../web/src/web/CommandPalette.tsx", "../../web/src/web/Breakdown.tsx"])
      expect(read(f), f).not.toContain("text-white");
  });
  it("shared 16px form controls on touch (no focus zoom)", () => {
    expect(css).toMatch(/@media \(pointer: coarse\) \{[^}]*font-size: 16px;/s);
    expect(css).toContain("textarea, select");
  });
});

describe("standalone attrs + palette overflow", () => {
  it("standalone inputs carry name/keyboard/no-mangle attrs and 16px text", () => {
    const s = read("../../web/src/app/StandaloneSection.tsx");
    expect(s).toContain("text-[16px]");
    for (const id of ["sync-server", "sync-token", "drive-client", "ai-url", "ai-model", "ai-key"]) {
      const line = s.split("\n").find((l) => l.includes(`id="${id}"`))!;
      expect(line, id).toContain(`name="${id}"`);
      expect(line, id).toContain("{...noMangle}");
    }
    expect(s.match(/inputMode="url"/g)).toHaveLength(2);
    expect(s).toContain('autoCapitalize: "none"');
  });
  it("palette panel is viewport-capped with internal scroll; selection stays visible", () => {
    const s = read("../../web/src/web/CommandPalette.tsx");
    expect(s).toContain("max-h-[calc(100dvh-64px)]");
    expect(s).toContain("overscroll-contain");
    expect(s).toContain("list.current?.querySelector('[aria-selected=\"true\"]')?.scrollIntoView");
    expect(s).toContain("text-[16px]");
  });
});

describe("android home-screen widgets", () => {
  const base = "../../web/android/app/src/main/";
  const today = read(base + "res/layout/widget_today.xml");
  const quick = read(base + "res/layout/widget_quick_add.xml");
  it("widget layouts use only RemoteViews-inflatable views (no plain View)", () => {
    for (const layout of [today, quick]) {
      expect(layout).not.toMatch(/<View[\s>]/);
      expect(layout).not.toMatch(/<(Space|ScrollView|EditText|WebView)[\s>]/);
      // Flexible middle: content distributes on tablet instead of blank card.
      expect(layout).toContain('android:layout_weight="1"');
    }
  });
  it("both providers are registered with bounded resize and previews", () => {
    const manifest = read(base + "AndroidManifest.xml");
    for (const p of ["TodayWidgetProvider", "QuickAddWidgetProvider"])
      expect(manifest).toContain(`android:name=".${p}"`);
    for (const info of ["res/xml/widget_today_info.xml", "res/xml/widget_quick_add_info.xml"]) {
      const xml = read(base + info);
      expect(xml, info).toContain("android:maxResizeWidth");
      expect(xml, info).toContain("android:previewLayout");
      expect(xml, info).toContain('android:resizeMode="horizontal|vertical"');
    }
  });
  it("stale widget data says refresh, never a false All clear", () => {
    const data = read(base + "java/app/omnicore/mobile/WidgetData.java");
    expect(data).toContain("boolean synced");
    expect(data).toContain("Math.min(8, lines.length())");
    for (const p of ["TodayWidgetProvider.java", "QuickAddWidgetProvider.java"]) {
      const src = read(base + "java/app/omnicore/mobile/" + p);
      expect(src, p).toContain("Open OmniCore to refresh");
      expect(src, p).toContain("onAppWidgetOptionsChanged");
    }
    expect(quick).not.toContain('android:text="All clear"');
  });
});

describe("design tokens and tablet tier (v0.9.5)", () => {
  const css = read("../../web/src/styles.css");
  it("accent-soft token is the soft tint, link token carries brass text", () => {
    expect(css).toContain("--color-accent-soft: var(--tg-accent-soft);");
    expect(css).toContain("--color-link: var(--tg-link);");
    expect(css).not.toContain("--color-accent-soft: var(--tg-link);");
  });
  it("one type scale and radius ladder are defined", () => {
    for (const t of ["--text-caption", "--text-body", "--text-display", "--radius-md"]) expect(css).toContain(t);
  });
  it("tablet is its own tier: two-column grouped screens, capped content", () => {
    expect(css).toContain(".screen-flow");
    expect(css).toMatch(/@media \(min-width: 900px\)/);
    expect(css).toMatch(/max-width: 1279px/);
    expect(read("../../web/src/app/screens.tsx")).toContain("screen-flow");
  });
  it("touch targets, placeholder contrast and reduced motion are whole-class", () => {
    expect(css).toContain('button:not([role="switch"])');
    expect(css).toContain("min-height: 44px");
    expect(css).toContain("input::placeholder { color: var(--tg-hint); opacity: 1; }");
    expect(css).toContain("transition-duration: 0.01ms !important");
  });
});

describe("habits screen order (v0.9.5)", () => {
  const habits = read("../../web/src/app/HabitScreens.tsx");
  it("Your habits first; templates only inside the Add habit sheet", () => {
    expect(habits.indexOf('title="Your habits"')).toBeLessThan(habits.indexOf("<Sheet"));
    expect(habits).toContain('<Sheet title="Add habit"');
    expect(habits).not.toContain("Templates first");
    expect(habits).toContain("Custom habit");
  });
  it("top safe-area never collapses to zero", () => {
    expect(read("../../web/src/styles.css")).toContain("padding-top: max(8px, env(safe-area-inset-top");
  });
});

describe("phone bottom navigation (v0.9.6)", () => {
  const app = read("../../web/src/app/App.tsx");
  const screens = read("../../web/src/app/screens.tsx");
  it("bottom bar replaces top tabs, five icon+label destinations", () => {
    expect(app).toContain("function BottomNav");
    // v0.9.15 declutter: bottom Today·Projects·Add·Notes·More; merged
    // destinations live as tabs inside Today (Upcoming/Agenda/Triage/Review)
    // and Notes (Board/Map), Voice inside Add, Inquiry/Habits/Focus in More.
    expect(app).toContain("function Tabs");
    expect(app).toContain("grid-cols-5");
    for (const label of ['"Today"', '"Projects"', '"Notes"', '"More"', 'aria-label="New task"']) expect(app).toContain(label);
    for (const tab of ['"/upcoming", "Upcoming"', '"/agenda", "Agenda"', '"/triage", "Triage"', '"/review", "Review"', '"/board", "Board"', '"/map", "Map"'])
      expect(app).toContain(tab);
    expect(app).toContain("aria-current");
  });
  it("every secondary destination is grouped in More, none lost", () => {
    for (const group of ['"Check & daily"', '"Find"', '"System"']) expect(screens).toContain(group);
    for (const path of ["/inquiry", "/focus", "/habits", "/notes/daily", "/search", "/notifications", "/settings", "/help"])
      expect(screens).toContain(`"${path}"`);
    expect(app).toContain("MORE_GROUPS");
    expect(screens).toContain("MORE_GROUPS");
  });
  it("safe-area, content padding, keyboard step-aside, sheets above bar", () => {
    expect(app).toContain("pb-[calc(72px+env(safe-area-inset-bottom,0px))]");
    expect(app).toContain("useKeyboardOpen");
    expect(app).toContain("translate-y-full");
    expect(app).toMatch(/BottomNav[\s\S]*?z-30/);
    expect(read("../../web/src/app/ui.tsx")).toContain("40 + Math.min(depth, 9)");
  });
  it("sidebar/tablet unchanged: bottom bar only in the phone branch", () => {
    expect(app).toContain("<Sidebar");
    expect(app.indexOf("<BottomNav")).toBeGreaterThan(app.indexOf("min-h-dvh flex-col"));
  });
});

describe("voice capture Understand never silently no-ops (v0.9.8)", () => {
  const capture = read("../../web/src/app/CaptureScreen.tsx");
  const native = read("../../web/src/app/native.ts");
  const java = read("../../web/android/app/src/main/java/app/omnicore/mobile/OmniNativePlugin.java");
  it("native Stop finishes listening instead of touching only the web recorder", () => {
    expect(capture).toContain("stopNativeSpeech()");
    expect(native).toContain("stopSpeech()");
    expect(java).toContain("public void stopSpeech");
    expect(java).toContain("stopListening()");
  });
  it("Understand is tappable while recording and when empty, with feedback", () => {
    expect(capture).toContain("disabled={busy} onClick={understandClicked}");
    expect(capture).not.toContain("disabled={busy || recording");
    expect(capture).toContain("if (recording) { stopRecording(); return; }");
    expect(capture).toContain("Nothing to understand yet");
  });
  it("timeout and zero-action results surface a specific error", () => {
    expect(capture).toContain("Understanding timed out");
    expect(capture).toContain("couldn't turn that into a task or note");
  });
});

describe("widget settings and duplicate actions (v0.9.9)", () => {
  const base = "../../web/android/app/src/main/";
  it("both widgets declare configure activity + reconfigurable, manifest registers it", () => {
    const manifest = read(base + "AndroidManifest.xml");
    expect(manifest).toContain('android:name=".WidgetConfigActivity"');
    expect(manifest).toContain("android.appwidget.action.APPWIDGET_CONFIGURE");
    for (const info of ["res/xml/widget_today_info.xml", "res/xml/widget_quick_add_info.xml"]) {
      const xml = read(base + info);
      expect(xml, info).toContain('android:configure="app.omnicore.mobile.WidgetConfigActivity"');
      expect(xml, info).toContain('android:widgetFeatures="reconfigurable"');
    }
  });
  it("per-widget prefs cover bg/accent/text size/counts/next/tap and providers apply them", () => {
    const cfg = read(base + "java/app/omnicore/mobile/WidgetConfig.java");
    for (const f of ["bg", "accent", "textSize", "showCounts", "showNext", "tap"])
      expect(cfg).toContain(f);
    expect(cfg).toContain('id + "_"');
    const act = read(base + "java/app/omnicore/mobile/WidgetConfigActivity.java");
    for (const label of ["Widget settings", "Background", "Accent color", "Text size", "Counts", "Next task", "Tap widget opens", "Cancel", "Save"])
      expect(act, label).toContain(label);
    for (const p of ["TodayWidgetProvider.java", "QuickAddWidgetProvider.java"]) {
      const src = read(base + "java/app/omnicore/mobile/" + p);
      expect(src, p).toContain("WidgetConfig.read(ctx, id)");
      expect(src, p).toContain("cfg.tap");
      expect(src, p).toContain("onDeleted");
    }
  });
  it("no screen duplicates its primary action in-page", () => {
    const habits = read("../../web/src/app/HabitScreens.tsx");
    expect(habits.match(/label: "Add habit"/g)).toHaveLength(1);
    expect(habits).not.toContain('className="w-full" onClick={() => setAdding(true)}');
    const screens = read("../../web/src/app/screens.tsx");
    expect(screens).not.toContain('className="mt-2" onClick={() => setAdding(true)}');
  });
});
