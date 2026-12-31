
## 0.9.26 Work windows, summary, follow-ups, dashboard, quotation (2026-12-31)
Work/Personal windows (Settings work days/hours, today-off, held reminders, prayer/urgent bypass), project summary + status labels + timeline + templates + topic fields/dependencies/automations, follow-ups, work dashboard, contact copy/share/vcf, quotation Quote No deep link with encrypted sign-in, project search (Projects bar + global Projects/Tasks/Notes, exact quote). Migrations 0021/0022. Device/Telegram/real Drive/real quotation login NOT verified.
# Progress

_Last updated: 2026-12-29 · 0.9.25 project Remaining/Updates/Done (below)._ Update this file whenever you finish, start or drop something.

## 0.9.25 Project screen: Remaining → Updates → Done → Ideas → Visit reports (2026-12-29)
Project screen order owner-approved: Remaining (open tasks + inquiries,
drag order kept) → Updates → Done (collapsible, collapsed by default,
done date shown, untick returns to Remaining, no 30-item cap) → Ideas →
Visit reports; Remaining N · Done M counts in header and section titles;
project info (work/location/people) below. Generic Updates log:
quick-add, dated, newest first, edit (date kept) / delete (confirm),
stored as dated bullets under `## Updates` in the project note
(`packages/core/src/tasks/updates.ts`, `oc-updated` stamp comment +
`^update-` anchor, plain Obsidian bullets read too), so vault
sync/export/Obsidian carry it. Standalone parity (engine CRUD,
vaultFiles/import, managed-section stray preservation); snapshot merge
unions by id, newer stamp wins, stale never reverts, equal-stamp
divergence conflict-copied, delete via `update` tombstone, legacy
snapshot without `updates` never clears. Read-only tokens: updates
endpoint 403 `read_token_scope` and `## Updates` scrubbed from note
bodies (free text can carry phones/pins). Per-topic remarks unchanged.
Tests: core project-updates, server project-updates (standalone +
merge), auth-accounts read-token, E2E project updates + done/reopen.
NOT verified: on-device, Telegram, real Google Drive.

## 0.9.24 Data integrity: round-trip, merge, read tokens (2026-12-28)
Standalone vault export/import round-trips every task status/kind, subtasks,
progress/pinned/snooze/remarks/answer/person-link (sidecar), people/location/
ideas/visits and freeform project-note text + unknown frontmatter
(`noteExtra`/`noteFrontmatterExtra`/`vaultExtra`, also carried by snapshot
merge: gap-fill/union, absent/empty never resets, divergent conflict-copied).
Snapshot merge is per-field three-way (anchors + engine stamps:
title/location/people/habit/qada/prefs/settings, person/health tombstones);
explicit clears travel, stale snapshots cannot revert local edits, qada by max.
Read-only tokens: sensitive/bulk GETs 403 `read_token_scope`, phones/pins/
quote/name redacted, People/Location sections scrubbed; optional token expiry
(migration 0020, `expires_at`). Drive standalone snapshot labelled unencrypted
(not the encrypted Drive backup) in Settings/GUIDE.
Tests: standalone, standalone-roundtrip, sync-merge, auth-accounts (targeted).
NOT verified: on-device, Telegram, real Google Drive, real server migration 0020.

## 0.9.17 Location belongs to the project (2026-12-26)
Person location removed; ## Location (label + maps URL, Open in Maps)
in project info, migration 0017 index, legacy person/inquiry locations
auto-move to project label. Standalone parity.
NOT verified: on-device, Telegram, real server migration 0017.

## 0.9.16 Contact details in project info (2026-12-26)
People under ## People in the project note (migration 0016 index);
inquiry stores inquiry_person_id only, picker in Add/task screens,
Project info section with CRUD + call/WhatsApp. Legacy inquiry contact
fields auto-migrate (deduped, idempotent); standalone parity.
NOT verified: on-device, Telegram, real server migration 0016.

## 0.9.15 Inquiry + simpler navigation (2026-12-26)
Inquiry kind on tasks (migration 0015; `#inquiry` tag in Markdown):
contact/role/phone/location, date+reminder, More → Inquiry grouped by
project, answered record, convert to task (finding as update) or note.
Excluded from Board/Inbox/Focus/project counts; dated inquiries remind
via the normal nag/local schedule. Server + standalone parity.
Navigation declutter: bottom Today·Projects·Add·Notes·More;
Upcoming/Agenda/Triage/Review tabs in Today, Board/Map tabs in Notes,
Voice in Add, Habits/Focus/Notifications in More. Old routes kept.
Tests: core inquiry 2, standalone inquiry, ui-regressions updated.
Screenshots: your_files/omni-inquiry (standalone seeded, headless).
NOT verified: on-device, Telegram Mini App, real server migration.

## 0.8.36 Drive backup/restore times (2026-12-16)
Settings Drive card shows last backup / last restore (`HH:mm dd-MM-yy`
local, "never" if none) beside Disconnect. `last_restore_at` (migration
0012) is recorded at restore staging; `restore-applied.json` beside the DB
(written by `applyPendingRestore`, per owner, source + times) preserves it
across the DB swap, and `driveStatus` surfaces it for `drive:` restores
even if the restored DB predates the column. Formatter
`backupStamp` in `apps/web/src/lib/format.ts`, unit-tested via server tests.

## 0.8.33 Encrypted Google Drive backup (2026-12-16)
`apps/server/src/drive-backup.ts`, migration 0011 (`drive_backup_profiles`,
`drive_oauth_nonces`): server-side OAuth+PKCE, `drive.appdata` scope only,
same per-user encrypted archive as S3, upload/list/restore + opt-in auto
schedule (hourly due-check in index.ts). User's own Google Cloud Web client
via Settings/.env; setup in docs/GOOGLE_DRIVE_BACKUP.md. Mock-Google tests
cover the full flow; real Google account NOT verified (needs owner's client).

## 0.8.32 OpenQuran import + encrypted S3/Sia backup (2026-12-16)
OpenQuran queue events (`POST /api/integrations/openquran/reading-events`, scoped-full
token ok, idempotent by event id, migration 0010 `integration_events`) log to
the Quran habit in its unit (pages/ayahs/minutes); same JSON imports in
Settings → Notes & sync. Encrypted backup (`apps/server/src/s3-backup.ts`,
`backup_profiles`): per-user S3 target + own private 256-bit key (shown once
as key file, stored passphrase-wrapped only, no shared key), SigV4 path-style
client for s3d/MinIO/any S3, AES-256-GCM vault+DB archive, test probe,
staged restore applied at startup with pre-restore snapshot, metadata-IP
SSRF block + LAN warn. Tests: server integrations-backup (7) + e2e check.
NOT verified: real s3d/Sia account, screenshots/device, >256MB vaults
(in-memory cap), scheduled backups (manual only).

## 0.8.31 visit reports (2026-12-16)
Project Visit reports section (date/site/who/purpose/comments + voice typing,
photo/file attachments in `vault/assets/visits/`, follow-up → project task
with due date, summary + site filter), stored under `## Visit reports` in the
project note. Boss/internal Excel (.xlsx) + PDF export/share, dependency-free
writers in `apps/server/src/visit-export.ts` (XLSX opened in LibreOffice in
testing; PDF text is Latin-only, non-Latin becomes "?"). HealthBridge Android
compile fix (platform unit getters + HealthConnectException). Tests: core
visits (2), server visits API/export (4), e2e visit check. NOT verified:
on-device UI/voice/attachment picker, Android compile (CI), screenshots.

## 0.8.13 auth upgrade (2026-12-16)
Username/password sign-in (scrypt, migration 0007 `users`/`api_tokens`/`auth_meta`),
first-user setup guarded by the main token, session-version invalidation on
password change, named scoped tokens (read-only enforced in the auth hook,
sha256 at rest, shown once, revoke + last-used), main-token rotation writing
`data/api-token` with honest `.env`-override warning, Settings → Account,
login screen modes (password / API token / create account), Android keeps a
signed session bearer instead of the password. Unit tests
`apps/server/test/auth-accounts.test.ts` (9) + 2 security-suite checks.
NOT verified: on-device Android login/restore, screenshots.

## 0.8.2 fixes (2026-12-15)
Updater: writable DOCKER_CONFIG in helper + update.sh (host config/plugins
linked in), compose probed once with standalone docker-compose fallback,
clear preflight error with one-time helper-rebuild command instead of a
docker --help dump; backup/stop/restore via plain docker exec/stop/run on
omnicore_app (compose only as fallback). Regression tests: compose-plugin
missing with/without standalone (failed before: "backup failed", pass after).
Android selection: solid ::selection tint, native textColorHighlight both
modes, textZoom pinned, chrome non-selectable. NOT verified: real VM/helper
container, on-device selection (no Docker/SDK/device here).
One-time: a checkout predating 0.8.2 must git pull once (or rebuild helper)
before in-app Update can use the fix; backup runs from the old checkout.

## 0.8.1 fixes (2026-12-15)
Android edge-to-edge status/nav bars: insets padding (incl. keyboard), theme-aware
bar icon contrast via `OmniNative.setSystemBars` (persisted for cold start),
Paper colors/styles for pre-load. Tablet layout: sidebar from 768px, scrollable
nav + pinned footer, wider content column, two-column Settings, persistent tab
bar. Bug hunt fixes: re-booked start prompts, pro-rata scroll earning, later-debt
validation order, shield sync chunking + local-day counts, Telegram prompt
isolation, updater `.env` parsing/backup/rollback, Coolify env passthrough.
NOT verified: on-device Android (no SDK/emulator here; CI APK + phone check
needed), visual screenshots (no headless browser in this environment).

## Updater stuck-rebuild fix (2026-12-15, branch iggy/updater-stuck-rebuild, not pushed)
`scripts/update.sh` no longer exits "already up to date" when the checkout/image
is current but the running app is behind or not answering: `--check` reports a
rebuild (exit 10) and update backs up, then rebuilds/recreates and health-checks
the current commit/image. Stubbed docker/curl + real-git tests in
`apps/server/test/updater.test.ts`. Real VM/container behaviour NOT verified.

## Anti-procrastination pack (2026-12-15, branch iggy/anti-procrastination)
Booked starts + if-then triggers, no-naked-later with snooze debt, start/check-in
prompts, earned scroll bank, tomorrow preview, Android Focus Shield
(`docs/FOCUS_SHIELD.md`). Server/web/Telegram verified by unit tests + live API
exercise; shield native code compile/resource-checked, on-phone behaviour NOT
verified. Not pushed; deployment needs owner approval + backup first.

## 0.7 daily-use expansion (2026-12-12)

Voice/text capture with understanding + editable preview (EN/AR rule parser, AI when
configured, pluggable transcription), Android widgets/shortcuts/share target/local
notifications, Web Push + notification center, GitHub update check with release APKs,
agenda/focus/triage/review/habits, offline queue, PWA service worker, JSON/calendar
export. Verified: build, core 128 + server 83 unit tests, e2e 58/58, security 26/26,
AI 25/25, live local deployment exercised. NOT verified: real Android device
(widgets/notifications/speech), GitHub Actions APK run, live Web Push delivery.

CI hardening after PR #1: fastify 5.12.9, native fetch for grammY
(node-fetch CVE-2026-146588), honest npm-audit check (inconclusive ≠ 0;
one justified allowlist entry), AuthGate global-lock design (owner not
DoS-locked, no fresh-IP oracle), flake hardening in the security suite.
Verified: core 128 + server 88 unit, e2e 58/58, security 26/26 (UTC +
America/New_York), AI 25/25. Local npm audit inconclusive (registry policy);
CI enforces it.

Deploy hardening (2026-12-12): Coolify compose file, env-driven
`TRUST_PROXY` (default false), hardened `install.sh`, expanded
`.env.example`, corrected GHCR/public-repo docs. NOT verified: live
Coolify/Proxmox VM deployment.

## Status by phase

| Phase | What | Status |
|---|---|---|
| 1 | Data engine: vault watcher, Markdown ⇄ SQLite task sync, anchors, rollover, recurrence | ✅ done |
| 2 | Telegram bot, nag engine, Cloudflare Tunnel, capture (text, voice, photo, files) | ✅ done |
| 3 | Web app (Midnight) + Telegram Mini App (Paper), sessions, CSP | ✅ done |
| 4 | Local AI: Ask (RAG), related search, breakdown, voice → tasks, photo → note, standup/retro, varied reminders | ✅ done (mock-tested; real-model quality untested) |
| 5 | Deploy & handoff: one-step `.env` + `docker compose up -d` deploy (0.5.1), update script with backup + rollback, CI, GHCR images, version/update check, docs | ✅ done |
| 6 | **Work diary** (designed, see ROADMAP) | ⏳ next |
| 7 | Cloud/Drive sync (spec §3.7) | ⏳ planned |

## Feature checklist against the spec

| Spec | Feature | State | Tests |
|---|---|---|---|
| 3.1 | Flat `.md` vault, YAML frontmatter | ✅ | core unit, e2e |
| 3.1 | `[[links]]`, `[[Note#Heading]]`, backlinks | ✅ | core unit, api |
| 3.1 | Graph view | ✅ d3-force (not @xyflow, see DECISIONS) | screenshots |
| 3.1 | Checkbox ⇄ DB two-way sync, exact-line write-back | ✅ | core unit, e2e, security |
| 3.2 | Projects → tasks → subtasks | ✅ | e2e |
| 3.2 | **Milestones** | ⚠️ schema only, no UI/API | — |
| 3.2 | Kanban (Backlog/Ready/In progress/Blocked/Done) with drag-and-drop | ✅ | api, screenshots |
| 3.2 | **List/table view with multi-filters** | ⚠️ Upcoming/Inbox lists only | — |
| 3.2 | **Gantt / roadmap** | ❌ not built | — |
| 3.2 | **Auto `project_index.md`** | ❌ not built | — |
| 3.3 | Nag FSM: overdue / partial / remark, escalation, snooze buttons | ✅ | core unit, e2e |
| 3.3 | Redis + BullMQ scheduler | ⚠️ built, **not tested** (built-in timers are default and tested) | — |
| 3.4 | Today view, overdue, pinned, daily note | ✅ | api, e2e |
| 3.4 | Midnight rollover + rollover_count + escalation styling | ✅ | core unit, e2e |
| 3.5 | Telegram /todo /note /today /project /search /log /ask /standup /retro, inline buttons | ✅ | server unit, e2e |
| 3.5 | Voice note → transcript → tasks (confirm) | ✅ | server unit, ai-e2e |
| 3.5 | Photo → note via vision model | ✅ | server unit, ai-e2e |
| 3.6 | Local Ollama + cloud fallback (opt-in) | ✅ | core unit, ai-e2e |
| 3.6 | sqlite-vec RAG, natural-language search over notes and tasks | ✅ | core unit, ai-e2e |
| 3.6 | Task decomposition | ✅ | core/server unit, ai-e2e |
| 3.6 | Daily standup / evening retro | ✅ | core/server unit, ai-e2e |
| 3.7 | **Google Drive / WebDAV / S3 / git auto-commit sync** | ❌ not built (DB backups exist) | — |
| 3.8 | Cloudflare Tunnel + Access guidance | ✅ docs + compose profile | not exercised |
| — | Web app: Today, Upcoming, Inbox, Board, Notes (tree, editor, conflict-safe save), Graph, ⌘K | ✅ | api, screenshots |
| — | Telegram Mini App: Today, Upcoming, Projects, task detail, add, breakdown | ✅ | api, screenshots |
| — | Install script, update script (docker/image/node), backup/restore, rollback | ✅ | deploy test (see TESTING.md) |
| — | GitHub Actions CI + GHCR release images, in-app update notice | ✅ | actionlint; not run on GitHub yet |

## Test totals (2026-11-12)

core unit 95 · server unit 45 · E2E 56 · security 26 · AI E2E 25 · deploy/update flow 9 scenarios. Details: [TESTING.md](../TESTING.md).

## Known gaps and risks

- **Real models**: answer quality with `llama3.2:3b` / `nomic-embed-text`, and real Whisper and vision, haven't been checked here. Only the plumbing is tested.
- **BullMQ/Redis path** is untested; it's off by default now (compose `redis` profile).
- **Image-mode updates** (`OMNICORE_IMAGE` + GHCR) weren't run end-to-end: no registry was reachable from the test sandbox. The build, docker and node modes were.
- **Remarks, snoozes and reminder history live only in SQLite.** Back the DB up (`npm run backup`, which `update.sh` does automatically).
- **Telegram and Cloudflare** were tested against mocks, not the live services.
- **Windows/macOS Docker bind mounts** need `VAULT_POLLING=true` (not exercised).
