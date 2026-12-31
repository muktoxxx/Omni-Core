# Handoff — read this second (after AGENTS.md)

The state of the project for whoever works on it next (a person, Claude, Antigravity/Gemini,
Cursor…). **Update it at the end of every work session** (`/handoff` workflow).

_Last updated: 2026-12-29 (0.9.25 project screen Remaining → Updates → Done → Ideas → Visit reports, Remaining/Done counts, Done collapsed with done dates, generic dated Updates log under ## Updates in the project note with standalone parity, snapshot-merge stamp/tombstone and read-token gating. Uncommitted at handoff; device/Telegram/real Drive NOT verified.) · previously 2026-12-28 (0.9.24 data-integrity: standalone vault round-trip +
per-field snapshot merge with engine stamps/anchors, read-token minimisation +
token expiry (migration 0020), Drive snapshot labelled unencrypted vs encrypted
backup. Uncommitted at handoff; targeted suites standalone/roundtrip/sync-merge/
auth-accounts run by the integrator — see PROGRESS. Device/Telegram/real Drive
NOT verified.) · previously 2026-12-15 (updater stuck-rebuild fix on branch `iggy/updater-stuck-rebuild`, not pushed; anti-procrastination pack, see PROGRESS) · previously 2026-12-12 · version 0.8.0 · PR #1 merged to `main` by the owner (workflow files uploaded by the owner); Dependabot PRs #2–#9 reviewed and merged; Dependabot reconfigured to one grouped monthly PR per ecosystem (security updates still immediate)._

## Where things stand

0.7 adds voice capture (understand → preview → apply; `packages/core/src/capture/`,
`apps/server/src/capture.ts`), notifications (`apps/server/src/notify.ts`), daily-use
APIs (`apps/server/src/daily.ts`, migration 0005), Android widgets/shortcuts/share/
local notifications (`apps/web/android/`, `apps/web/src/app/native.ts`), PWA service
worker + Web Push, and a GitHub-Releases update system that attaches the APK on version
tags. Optional env: `STT_*` (transcription), `VAPID_*` (browser push); signing secrets
unchanged. Device-only behaviour (widgets, shade actions, on-device speech) still needs
a real phone + a GitHub Actions run to verify. The workflow files were uploaded by the owner (automation account has no
`workflows` permission). Android APK workflow runs on `main`: SDK/Node/resource
failures fixed 2026-12-12 (setup-android `tools` package, Node 24 for
Capacitor CLI 9, escaped apostrophes in strings.xml, commit `d91f5d8`);
Gradle dexing/packaging and on-phone behaviour still unverified.

CI hardening (2026-12-12, after PR #1's security step failed with gated logs):
fastify 5.12.8 → 5.12.9 (advisories published 2026-12-11), @fastify/static → 10.1.12 (CVE-2026-130811), glob → 14.0.9 (CVE-2026-144291), plus within-range production dependency updates (`npm update --omit=dev` equivalent of audit fix); grammY now
uses Node native fetch (`telegramFetch` in `apps/server/src/telegram/bot.ts`)
so node-fetch's unpatched CVE-2026-146588 path is never exercised — the audit
check allowlists that one advisory with a review date and verifies the
mitigation is present; an inconclusive `npm audit` now warns locally and
fails in CI instead of silently reading as 0. Auth throttling is an
`AuthGate` (`apps/server/src/security.ts`): per-IP lock is absolute, the
global failure budget blocks fresh-IP guessing (no oracle) but honours
sessions and correct tokens from IPs with a recent successful login, so a
distributed attack cannot lock the owner out.



OmniCore is built, tested and running on the owner's server.

- **What it is**: self-hosted notes + tasks. A Telegram bot keeps reminding you until things are done. Local AI. Markdown files (Obsidian-compatible) are the source of truth.
- **One app** for the web and the Telegram Mini App (Paper design), with a Settings page, delete with Undo, plain words, and a welcome guide.
- **Deployed**:
  - on the owner's Linux box at `~/app`, with Docker Compose and Cloudflare Tunnel to their domain;
  - `PUBLIC_URL` turns on the Mini App;
  - the bot is configured with their Telegram id.
- **Repo**: public GitHub repo (`muktoxxx/Omni-Core`). CI runs the tests. Tagging `vX.Y.Z` publishes a GitHub Release (notes from `CHANGELOG.md`, APK attached); GHCR `:edge` tracks `main`, `:latest`/semver only after a tag (none pushed yet).

### Verified (2026-11-15: `npm run verify` + browser walkthrough; Docker 2026-11-14)
| Check | Result |
|---|---|
| typecheck + web build | PASS |
| unit tests | core 116 · server 75 (+8 web-logic tests) |
| E2E features (mock Telegram) | 58/58 |
| security | 26/26 |
| AI end-to-end (mock model server) | 25/25 |
| browser walkthrough (web desktop + Mini App phone) | 23/23, no page errors |
| Docker image builds and starts healthy | PASS |
| pre-push hook blocks a push with a type error; leftover files detected | tested by hand |
| lists → separate tasks (web, phone, Telegram `+`, `/todo`, New task card, API) | unit 18 + E2E 2 + browser by hand (2026-11-15) |
| Update button: real Docker, helper + app + git remote; check (up to date / newer), update (new commit running, files still owned by the user), broken build rolled back with the error shown, helper updates itself | tested by hand 2026-11-15, with a **stand-in** helper image (see below) |

### NOT verified (be careful here)
- **Real model quality**: the AI tests use a mock model server; real Ollama models were not judged.
- **Real Telegram clients** (phone and desktop apps): tested against a mock Bot API and a Telegram SDK stand-in.
- **Redis/BullMQ scheduler** (`redis` extra): built, never tested. The built-in timers are the default.
- **Prebuilt GHCR image mode** of `update.sh`, and the GitHub Actions workflows running on GitHub itself.
- Cloudflare `quicktunnel`: the address pickup was tested with a stand-in, not the real cloudflared.
- **The real updater image** (`docker/updater/Dockerfile`, Alpine): the sandbox couldn't reach Docker Hub or the Alpine mirror, so the tests used an image with the same tools (git, curl, bash, docker CLI + compose, setpriv) taken from Ubuntu. Same script, same flow. On the first real server run, check `docker logs omnicore_updater` says "ready", and that **Check for updates** works. Fetching over SSH from a private repo (the real server) was not tested; a local git remote was.

### Known problems / lessons
- **The server must be a git clone and updated with git.** Copying a zip over it once left deleted files behind and broke the Docker build (`TaskDrawer.tsx` errors). `npm run verify` now flags untracked source files.
- In Telegram, prompts ("What needs doing?") take the **next** message; a command cancels them. Tested, but watch for user confusion.
- `PUBLIC_URL` needs `https://`. It's fixed up automatically now, but the Mini App only appears with https.

## How to work on it

```bash
npm ci                   # also installs the git pre-push hook (.githooks/)
npm run verify:quick     # baseline before you change anything (~1 min)
# … make one small change …
npm run verify:quick     # after each step
npm run verify           # before you say you're done (~4 min); add -- --browser for UI, -- --docker for Docker
```

The rules for AI assistants are in `AGENTS.md`, `GEMINI.md` and `.agents/rules/`. Step-by-step workflows are in `.agents/workflows/`: `/verify`, `/feature`, `/fix`, `/release`, `/deploy`, `/handoff`.

## What to build next (owner's priorities, in order)

1. **Work diary** (Phase 6, designed and mocked up, not built). The owner says where they went and what work they did each day; the app summarises it, organised by date and calendar. The spec and mockups are in `docs/ROADMAP.md` ("Next: Phase 6"), plus the "OmniCore Work Diary mockups" design canvas in the owner's claude.ai artifacts. Mostly work-related; sync is fine.
2. **Sync** (Phase 7): git auto-commit/push of the vault first, then WebDAV/S3 backups.
3. **Spec gaps**: milestones, Gantt/roadmap view, filtered list view, `project_index.md`, remarks written into notes.
4. Real-model check: run with a real Ollama (`COMPOSE_PROFILES=ai`) and judge Ask/standup quality; maybe a 7–8B model.

## Session log
- **2026-12-19 (0.9.11 drag reorder everywhere)**: manual order for project tasks (tasks.sort_order + project-note lines when contiguous), projects/habits (sort_order), ideas + subtasks (note lines), and scoped task lists via task_orders (board columns, today pinned/attention/later, upcoming:<date>, agenda overdue/<date> untimed, focus, inbox); migrations 0013+0014. Generic DraggableList grip (touch/mouse/keyboard) in app screens; Board drops on a card to insert at that position. Standalone parity via state.orders + array reorder. Timed agenda/prayer/done/history stay time/recency ordered. NOT verified: on-device drag feel, screenshots.
- **2026-12-16 (0.8.33 Google Drive encrypted backup)**: migration 0011; `drive-backup.ts` server OAuth+PKCE (`drive.appdata` only, refresh token + client secret encrypted at rest, encrypted single-use state callback), same per-user archive as S3, upload/list/restore staged-on-restart, opt-in auto schedule 6h-7d (key re-wrapped under server master secret, warned). Owner next: Google Cloud setup per docs/GOOGLE_DRIVE_BACKUP.md (project, Drive API, consent+test user/publish, Web client + redirect URI), enter client in Settings, Connect, first backup. NOT verified: real Google account, Android system-browser round trip, screenshots.
- **2026-12-16 (0.8.32 OpenQuran import + encrypted S3/Sia backup)**: migration 0010 (`integration_events`, `backup_profiles`); `POST /api/integrations/openquran/reading-events` idempotent by event id → Quran habit unit (pages/ayahs/minutes), Settings file import; per-user private backup keys (shown once, passphrase-wrapped at rest, no shared key), SigV4 S3 client for self-hosted s3d/any S3 (sia.storage app has no public S3 API — UI/docs say so), AES-256-GCM vault+DB archive, staged restore on restart, metadata SSRF block + LAN warn. Owner next: run s3d, save target + generate key + save key file, test + first backup. NOT verified: real s3d/Sia, device/screenshots.
- **2026-12-16 (0.8.28 habit templates + prayer + plan format + password managers)**: migration 0008 (habits.template/config JSON, habit_days.value, prayer_days, prayer_qada); `apps/server/src/habits.ts` + `prayer.ts` (solar calc, Umm al-Qura/MWL/ISNA/Egypt/Karachi, Shafi'i/Hanafi, Jumuah Friday, qada derived from missed past days, per-prayer reminder/silent, Isha+60 unmarked prompt in UI + web push + Android schedule); templates grid first in Habits, custom below, generic amount logging, reading book progress; plan schema habit gains template+config, example/schema/AI-prompt generated from zod (`GET /api/plan/format|example.json|schema.json`, AGENTS rule 12); login autofill: standard hints + name attrs, WebView importantForAutofill/saveFormData, Android Credential Manager bridge (`CredentialBridge.java`, API 34+, manager-agnostic) + web Credential Management API, "Use saved password". Adhan = generated WebAudio tone (licence-clean), no upload. NOT verified: Android compile/device (no SDK here) incl. Credential Manager prompt + GPS, browser save prompt, screenshots.
- **2026-12-16 (0.8.13 auth upgrade)**: username/password login (scrypt, migration 0007), first-user setup requires main token (open-loopback exception documented in DECISIONS D26), scoped read/full API tokens (sha256, shown once, revoke, read-only enforced in auth hook, no account admin), main-token rotation (immediate, writes data/api-token, warns when .env API_TOKEN must be removed), Settings → Account, login modes, Android session-bearer. Owner first setup: login screen → Create account → username/password + current API token; or token sign-in → Settings → Account. NOT verified: device Android login/restore, screenshots.
- **2026-12-15 (0.8.6 CORS PUT fix)**: Settings save from Android app failed "couldn't connect to server" — @fastify/cors default methods GET,HEAD,POST blocked PUT /api/settings + PUT /api/vault-sync/file preflight from https://localhost. Explicit methods list in http.ts, preflight regression test, clearer save network error. Fix applies once server updated to 0.8.6.
- **2026-12-15 (0.8.5 Settings updates segregated)**: Settings update area split into Android app / Server / Changelog / Status / Backups cards, one dynamic button each (pure state logic in `apps/web/src/app/updateState.ts`, unit-tested), changelog collapsed, log tail collapsible. NOT verified: screenshots/device.
- **2026-12-15 (0.8.3 in-app APK update)**: native download (GitHub https only, progress events) + FileProvider installer + REQUEST_INSTALL_PACKAGES flow; signing-cert pre-check vs installed app, mismatch → guided Downloads backup (APK + omnicore-connection.json) → uninstall → tap APK → restore login; connection mirrored to native SharedPreferences, restored on launch, cleared on sign-out; downloaded APKs cleaned on launch. Signing: workflow already supports OMNICORE_KEYSTORE_* secrets (debug APK per-runner key is why updates failed); setup documented in DEPLOY.md, owner must add secrets + one guided reinstall. NOT verified: Android compile/device (no SDK here).
- **2026-12-15 (0.8.2 updater compose + selection)**: `docker --help` dump + "backup failed" root cause: compose unusable in helper (plugin discovery under read-only /host-home). Fix: writable DOCKER_CONFIG (host config linked), compose probe + standalone fallback, preflight die with helper-rebuild command, backup/stop/restore via docker exec/stop/run on omnicore_app. Selection blobs: solid ::selection, native textColorHighlight, textZoom 100, chrome user-select none. Tests 10/10 updater. NOT verified: VM/device. One-time manual git pull/helper rebuild needed on pre-0.8.2 checkouts.
- **2026-12-15 (0.8.1 status bar + tablet + bug hunt)**: Android bars fixed natively (insets padding incl. IME, `setSystemBars` bridge, persisted theme, colors/values-night); sidebar breakpoint 768px, scrollable nav/pinned footer, 920px content, two-column Settings, persistent tabs; antipro/updater/Coolify/Telegram-prompt bugs fixed with regression tests (see CHANGELOG 0.8.1). Version 0.8.1 (versionCode 801). NOT verified: device Android behaviour, screenshots (no browser here). Known remaining from the hunt: pack "off" settings don't hide UI/arm shield, web check-in/stop-note UI missing, shield sync not idempotent server-side.
- **2026-12-15 (updater stuck-state fix, branch `iggy/updater-stuck-rebuild`, NOT pushed)**: `scripts/update.sh` exited "already up to date" whenever the checkout matched upstream (git mode) or the pulled image was unchanged (image mode), without checking the running app — so a container still on the old build could never be rebuilt from Settings → Update. Now both modes verify the running app (git: `/health` sha must match HEAD; image: container must be on the pulled image and answering) and otherwise fall through to the normal path: `--check` exits 10 ("a rebuild is available"), update backs up first (when the app answers), rebuilds/recreates from the current checkout/image, and waits for health at that commit. A rebuild preserves the previous rollback pointer (`prev-commit`/`prev-backup`/`prev-image`). Covered by stubbed docker/curl + real-git tests in `apps/server/test/updater.test.ts` (failed before, pass after). NOT verified: real VM/container behaviour. Note: this does not explain the earlier "backup failed — nothing changed" report; that cause is still unconfirmed (in git mode the backup runs before checkout).
- **2026-11-15 (Claude)**: lists typed as `1. … 2. …` / one per line become separate tasks; Settings → Update button via the optional `updater` helper (Docker-tested with a stand-in image, see NOT verified).
- **2026-11-11 → 11-14 (Claude)**: phases 1–5, then 0.5.1 one-step deploy, 0.5.2 button-driven Telegram + quick tunnel, 0.5.3 Mini App suggestions, 0.6.0 one app + settings + delete + plain words; `npm run verify`, pre-push hook, Antigravity rules and workflows.

- **2026-12-12 (deploy hardening)**: `docker-compose.coolify.yml` added
  (named volumes, expose-only, `API_TOKEN` required, no updater);
  stock compose `TRUST_PROXY` now env-driven, default false (tunnel users
  must set `TRUST_PROXY=true` in `.env`); `install.sh` checks daemon/port
  and respects `OMNICORE_IMAGE`; `.env.example`/DEPLOY/README corrected
  (public repo, `:edge` vs `:latest`). NOT verified: live Coolify deploy,
  Proxmox VM deploy, Docker image build in the audit environment (no daemon).

- **2026-12-31 (0.9.26)**: work/personal windows, project summary/status/timeline/templates/dependencies, follow-ups, dashboard, contact share, quotation encrypted sign-in, project search; migrations 0021/0022. NOT verified: device, Telegram live, real Drive, real quotation login (owner enters credentials in Settings).
