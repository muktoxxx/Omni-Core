# Focus Shield (Android)

Focus Shield puts a pause screen in front of the apps you choose while a focus
session is running. Opening a shielded app shows your current task and a short
breathing countdown before you decide: **Back to task**, or **Open anyway** for
five minutes. It is friction, not a prison — it makes the unconscious
open-and-scroll a conscious choice, and it always lets you through in the end
(except hard mode, below, which you opt into per session).

Android only. On web / Telegram the shield reports itself unavailable and
nothing is blocked.

## One-time setup on your phone

Android does not let any app block another app with a normal permission popup.
Two special accesses have to be granted by hand in Settings; OmniCore's setup
screen deep-links to both (`openShieldPermission`), but the manual route is:

1. **Usage access** — lets OmniCore see *which app just opened* (package name
   only). Settings → Apps → Special app access → **Usage access** → OmniCore →
   Allow usage access. (On some phones: Settings → Security & privacy →
   More privacy settings → Usage access.)
2. **Display over other apps** — lets the pause screen appear in front of the
   shielded app. Settings → Apps → Special app access → **Display over other
   apps** → OmniCore → Allow.
3. **Battery (recommended)** — some phones kill background services
   aggressively. Settings → Apps → OmniCore → Battery → **Unrestricted**
   (wording varies: "Don't optimise" / "Allow background activity"). The shield
   only runs during a session, so this costs nothing the rest of the day.
4. Pick your shielded apps in OmniCore, then start a focus session. A quiet
   ongoing notification ("Focus session running") shows while the shield is
   guarding; it disappears when the session ends.

If either permission is missing, starting a session fails with a clear message
instead of silently not guarding, and the status screen shows which one is
missing.

## How a pause works

- **Earned minutes available:** 10-second breathing countdown, then
  *Open anyway for 5 minutes* spends up to 5 of your earned scroll minutes
  (earned minutes are passed in when the session starts; the balance is kept
  on the phone and the spend is recorded in the attempt log). The pass lasts
  5 minutes for that app; if you are still in it when the pass expires, the
  pause screen comes back.
- **No earned minutes:** the wait is 30 seconds and you must type why you are
  opening the app before *Open anyway* enables. The intention text is **not**
  stored or synced — typing it is the point, not recording it.
- **Back to task** (and the Android Back button) returns to OmniCore, never
  straight back into the shielded app.
- **Hard mode** (chosen per session): no *Open anyway* at all. Shielded apps
  bounce to the pause screen until the session ends. The emergency exit is
  typing the exact phrase **`I choose to stop`** — that ends the whole
  session, then opens the app. It is logged as an emergency exit.

## What is never blocked

Whatever you pick, these always stay reachable, and they are filtered out of
the picker and the shielded list: OmniCore itself, the phone dialer and
in-call screen (calls are never blocked), messages, Settings, the home-screen
launcher, the keyboard, and core system UI. You can always reach Settings to
turn the shield's permissions off.

## Privacy

- The shield reads **package names of foreground-app changes only**, during a
  session you started. It never reads screen content, notifications, messages,
  or what you do inside any app. There is no accessibility service.
- The guard service runs **only while a session is active** and stops itself
  when the session ends — no always-on monitoring.
- The **attempt log** lives on the phone (app-private storage, newest 500
  entries). Each entry is: app package name, app label, time, what happened
  (`paused`, `back_to_task`, `opened_earned`, `opened_intention`,
  `hard_blocked`, `emergency_exit`), the session's task title, and earned
  minutes spent. The web app may sync it to **your own** OmniCore server so
  your stats survive; nothing goes to any third party. You can clear it from
  the app at any time.
- Your shielded-app list and session state also stay on the phone.

## Limits, honestly

- **A brief flash is possible.** Detection polls roughly every 900 ms, so a
  shielded app may be visible for up to about a second before the pause screen
  covers it. This is inherent to how Android lets non-system apps do this.
- **OEM battery killers.** Some manufacturers (Xiaomi, Oppo/Realme, Vivo,
  Samsung's sleeping-apps list…) may kill the guard mid-session despite the
  foreground notification. The battery step above helps; if the shield stops
  mid-session on your phone, check [dontkillmyapp.com](https://dontkillmyapp.com)
  for your brand's extra toggle. If the system restarts the service, it resumes
  guarding for the rest of the session.
- **It can be switched off.** Revoking usage access or overlay in Settings, or
  force-stopping OmniCore, disables the shield. That is by design: you own the
  phone. Hard mode raises the cost of quitting to typing a sentence; it cannot
  (and should not) make quitting impossible.
- **Other escape hatches exist** (a second user profile, the browser version
  of a shielded service, another device). Shield the browser too if that is
  your loophole — but note the always-allowed list still keeps calls,
  messages and Settings reachable.
- **Play Store policy:** `PACKAGE_USAGE_STATS`, `SYSTEM_ALERT_WINDOW` and the
  `specialUse` foreground-service type are all policy-sensitive on Google Play
  and need a declaration video/justification (a user-started focus/blocking
  feature is a recognised use, but review can still push back). OmniCore is
  sideloaded/self-hosted today, so this only matters if it is ever listed.

## For developers

- Native: `ShieldPlugin` (Capacitor bridge, plugin name `FocusShield`),
  `ShieldService` (foreground service, `specialUse`, ~900 ms
  `UsageStatsManager` polling, session-only), `ShieldActivity` (translucent,
  `singleInstance`, excluded from Recents), `ShieldStore` (state + attempt log
  in SharedPreferences, always-allowed resolution).
- Web bridge: `apps/web/src/app/shieldNative.ts` — typed, with an unavailable
  fallback off-Android. `startShieldSession` rejects with code
  `SHIELD_PERMISSION_MISSING` when a permission is missing; everything else
  degrades quietly.
- Permissions declared in the manifest: `PACKAGE_USAGE_STATS`,
  `SYSTEM_ALERT_WINDOW`, `FOREGROUND_SERVICE`,
  `FOREGROUND_SERVICE_SPECIAL_USE`, plus `<queries>` for launcher/home/dialer
  visibility (Android 11+ package visibility).
