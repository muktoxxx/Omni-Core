# HTTP API

Everything the web app and Mini App use. Base path `/api`.


Cookie-authenticated writes must send the header `x-omnicore: 1` (CSRF guard); Bearer-token calls don't need it.

Auth: username/password session cookie, main `API_TOKEN` bearer (full), or a scoped API
token bearer (`read` = GET/HEAD only, enforced before routing; `full` = read+write).
Scoped tokens cannot call `/api/account*` and cannot mint a session via `/api/session`.
Passwords are scrypt-hashed; scoped tokens are stored as sha256 and shown once.
A scoped token may carry an expiry (`expiresInDays` or `expiresAt` at creation,
not both; `expiresAt` is an ISO instant, offset forms like `+03:00` accepted and
stored as UTC). Expiry is set at creation only — revoke and recreate to change
it. An expired token is rejected exactly like a revoked one (`401`), and counts
toward the AuthGate throttle like any bad token. Downgrading to a build without
expiry support leaves the column in place but stops enforcing it, so an expired
token would work again until you upgrade or revoke it.
**Read-token minimisation:** a `read` token reads tasks, notes and projects with
structured phone numbers, exact location pins/URLs, Quote No and your name redacted
(freeform phone-like numbers in note text are scrubbed when they look like
numbers; oddly formatted ones can survive), and
`## People` / `## Location` note sections scrubbed. Bulk/sensitive reads return
`403 read_token_scope`: `/api/migration/export`, `/api/export.json`,
`/api/vault-sync/*`, `/api/health`, `/api/habits`, `/api/calendar.ics`,
`/api/captures`, notification/shield endpoints, project
`people|location|work-info|visits`, note ink and task plans. Use a `full` token
or a signed-in session for those (standalone migration/sync needs full).
Login attempts (password and token) share the AuthGate throttle (per-IP + global budget).


| Method | Path | |
|---|---|---|
| POST | `/api/session` · `/api/session/telegram` · `/api/logout`, GET `/api/me` | `{token}` (main token only) / `{initData}` → session cookie; `/me` also reports `hasUser` |
| POST | `/api/session/password` | `{username, password}` → session cookie + `sessionToken` (Android bearer); unknown user = wrong password (same body/timing) |
| POST | `/api/setup/user` | first account only: `{username, password, token}` — main token required unless open loopback install; 409 once a user exists |
| GET | `/api/account` | `{username, hasUser, mainTokenSource, tokens[]}` incl. `expiresAt` (no plaintext; session/main-token only) |
| POST | `/api/account/user` · `/api/account/password` | create first user (signed in) · change password `{currentPassword, newPassword}` (kills other sessions) |
| POST/DELETE | `/api/account/tokens`, `/api/account/tokens/:id` | create named scoped token `{name, scope: read\|full, expiresInDays?, expiresAt?}` (plaintext once; expiry must be future) · revoke |
| POST | `/api/account/rotate-main-token` | new main token (once), old invalid immediately, written to `data/api-token`; `envOverride: true` warns `.env` API_TOKEN must be removed |
| GET | `/api/today/board`, `/api/upcoming?days=`, `/api/inbox`, `/api/board`, `/api/search?q=` | UI views |
| GET | `/api/tasks/:id/detail` | task + subtasks, remarks, nudge history, source line |
| POST | `/api/parse` | `{ text }` → preview of what quick-add will create |
| GET/PUT | `/api/notes/:id` | PUT `{ content, checksum }` (409 if the file changed) |
| POST | `/api/notes`, `/api/log` | new note · append to today's daily note |
| POST | `/api/notes/:id/ink` | save stylus ink `{ inkId?, pngBase64, doc }` → `vault/assets/ink/<id>.png` + `.json` (strokes), embeds the PNG in the note; PNG ≤ 8 MB, strokes bounded |
| GET | `/api/notes/:id/ink/:inkId` · `…/png` | editable stroke document · rendered PNG (only for ink embedded in that note) |
| GET | `/api/ai/status` | models, cloud mode, index stats, which features are available |
| POST | `/api/ai/ask` | `{ q }` → `{ answer, sources, cited }` |
| GET | `/api/search/semantic?q=` | related passages |
| POST | `/api/tasks/:id/breakdown` · `/api/tasks/:id/subtasks` | suggest · `{ titles }` write nested subtasks |
| POST | `/api/ai/digest` · `/api/ai/reindex` | `{ kind: standup\|retro }` · re-embed now |
| GET | `/api/today` | overdue / dueToday / pinned / completed |
| GET | `/api/tasks?status=ready,blocked&project=&tag=&dueBefore=&minRollover=` | |
| POST | `/api/tasks` | `{ text, notePath?, projectSlug?, status? }` |
| PATCH | `/api/tasks/:id` | `{ status?, title?, priority?, dueDate?, dueTime?, pinned? }` |
| POST | `/api/tasks/:id/actions/:action` | `done start p25 p50 p75 snooze1h tomorrow mute reopen` |
| POST | `/api/tasks/:id/remarks` | `{ text }` |
| GET | `/api/notes`, `/api/notes/by-path?path=`, `/api/projects`, `/api/graph` | |
| POST | `/api/vault/reindex` | full rescan |
| GET | `/api/migration/export` | standalone migration bundle: full habits (days/prayer/qada), health days, settings/prefs, non-secret AI/Drive config; no keys or secrets |
| GET | `/api/vault-sync/list` | syncable vault files `{ files: [{ path, hash, mtime, size }], skipped }` (sha256; notes + attachments ≤ 10 MB; hidden folders excluded) |
| GET | `/api/vault-sync/file?path=` | one file `{ path, hash, mtime, size, contentBase64 }` |
| PUT | `/api/vault-sync/file` | `{ path, contentBase64, baseHash }` upload; `baseHash` is the hash the client based its decision on (`null` = believed new), 409 when the server file moved on. No delete endpoint: sync never deletes |
| GET | `/api/capture/status` | which transcription/understanding paths are configured |
| POST | `/api/capture/understand` | `{ text? \| transcript? \| audioBase64?+audioMime?, source? }` → preview actions (nothing applied) |
| POST | `/api/capture/apply` | `{ captureId, actions }` (edited preview) → created items; 409 if already applied |
| GET | `/api/captures` | recent captures with transcripts |
| GET | `/api/notifications` · `/api/notifications/schedule` | center (overdue/due/upcoming/history) · Android local-notification plan |
| GET/POST | `/api/notifications/vapid` · `/subscribe` · `/unsubscribe` · `/test` | Web Push setup + test |
| GET | `/api/agenda?days=` · `/api/focus` · `/api/triage` · `/api/review` | daily-use views |
| POST | `/api/focus/session` | `{ title, minutes, completed, taskId? }` |
| GET/POST/DELETE | `/api/habits`, `/api/habits/:id/tick` | habits (templates + custom), streaks |
| POST/PUT | `/api/habits/:id/log`, `/api/habits/:id` | log an amount today; update name/config |
| POST | `/api/habits/:id/prayer`, `/api/habits/:id/qada/clear` | mark a prayer prayed; clear one qada |
| GET | `/api/plan/format`, `/api/plan/example.json`, `/api/plan/schema.json` | plan format generated from the schema (example + JSON Schema + AI prompt) |
| GET | `/api/export.json` · `/api/calendar.ics` | one-tap export · calendar file |
| POST | `/api/integrations/openquran/reading-events` | OpenQuran reading queue -> Quran habit (see below) |
| GET/PUT | `/api/backup/s3` | your encrypted-backup target (per user; secret never returned) |
| POST | `/api/backup/s3/test` · `/key` · `/key/import` · `/run` · `/restore` | probe target · generate your private key (shown once) · import key file · encrypted backup · staged restore (applies on restart) |
| GET/PUT | `/api/backup/drive` | your Google Drive backup setup (per user; client secret/refresh token never returned) |
| POST | `/api/backup/drive/connect` · `/disconnect` · `/run` · `/restore` | OAuth connect URL (PKCE, appDataFolder scope) · revoke+disconnect · encrypted backup · staged restore |
| GET | `/api/backup/drive/files` | your Drive backups in the hidden app folder |
| PUT | `/api/backup/drive/auto` | automatic backup schedule `{enabled, intervalHours, passphrase}` |
| GET | `/api/backup/drive/callback` | Google OAuth redirect target (public; encrypted single-use state) |
| GET/POST | `/api/version` · `/api/version/check` | current vs latest GitHub release (incl. APK asset) · check now |

Manual list order (drag reorder): `POST /api/reorder` `{scope, order}` for scoped task lists (`board:<status>`, `today:pinned|attention|later`, `upcoming:<date>`, `agenda:overdue|<date>`, `focus`, `inbox`), `POST /api/projects/reorder`, `POST /api/projects/:slug/reorder` (its open tasks), `POST /api/projects/:slug/ideas/reorder`, `POST /api/habits/reorder`, `POST /api/tasks/:id/subtasks/reorder`. `order` is the full new id list; a stale list is refused with 400.

Project updates: `GET/POST /api/projects/:slug/updates`, `PATCH/DELETE /api/projects/:slug/updates/:id` (`{text}`, max 2000). Dated entries, newest first, stored under `## Updates` in the project note. Read-only tokens cannot read them (free text can carry phone numbers or exact pins), same as visit reports.

Project ideas: `GET/POST /api/projects/:slug/ideas` (`?q=` search), `PATCH/DELETE /api/projects/:slug/ideas/:id`, `POST /api/projects/:slug/ideas/:id/convert` (idea → task). Stored under `## Ideas` in the project note.

Project visit reports: `GET/POST /api/projects/:slug/visits` (`?site=` filter; response includes `summary` with total/open follow-ups/last visit/sites), `PATCH/DELETE /api/projects/:slug/visits/:id`, `POST /api/projects/:slug/visits/:id/attachments` (`{filename, contentBase64}`, photos/PDF/Office/text/CSV, ≤10 MB, stored in `vault/assets/visits/`), `GET /api/projects/:slug/visits/:id/attachment?path=` (only files attached to that visit), `GET /api/projects/:slug/visits/export?format=xlsx|pdf&audience=boss|internal&site=` (Excel sheet or PDF; internal adds follow-up status + attachment paths). Stored under `## Visit reports` in the project note; a follow-up creates a project task with the due date.

## OpenQuran import

`POST /api/integrations/openquran/reading-events` (alias `.../events`)
with `Authorization: Bearer <token>` and `x-omnicore: 1` accepts a single event,
`{ "events": [...] }`, or a bare array (max 1000). Auth: session, main
token, or a scoped **full** token (give OpenQuran its own; read-only is
refused). The same JSON can be imported as a file in Settings → Notes &
sync → OpenQuran.

```json
{ "events": [
  { "id": "day-2026-12-16", "date": "2026-12-16", "minutes": 20, "seconds": 30, "ayahs": 40, "page_count": 2, "surah_range": "2:1-2:25" }
] }
```

`id` is required and is the idempotency key: re-sending a queue (offline
retry, file re-import) reports `duplicates` and never double-logs.
`date` is the reading day (`YYYY-MM-DD`, not future; OpenQuran sends one
event per day). `seconds` adds to `minutes`; `page_count` is `pages`;
`surah_range` is accepted and ignored for the habit log. Extra fields are
ignored. The amount logged follows the Quran habit's unit — `pages`,
`ayahs` or `minutes` (habit created as pages/target 2 when absent); an
event missing that unit is returned in `skipped` with a reason, never
converted from another unit. Response:
`{ accepted_ids, acked_ids, habitId, unit, imported, duplicates, skipped: [{id, reason}], habits }`
— `accepted_ids`/`acked_ids` are the ids OpenQuran may clear from its
queue (imported plus already-seen duplicates; skipped ids stay queued).

## Encrypted S3 / Sia backup

Per user, no shared key: each user saves their own S3-compatible target
(endpoint/access/secret/bucket/region/prefix; secret stored encrypted at
rest, never returned) and generates their own random 256-bit private key.
The raw key is returned **once** by `POST /api/backup/s3/key` as a key
file to save offline; at rest it exists only wrapped under a key derived
from that user's backup passphrase (scrypt + AES-256-GCM).
`POST /api/backup/s3/run { passphrase }` archives vault + a consistent
`data/app.db` snapshot (tar.gz), encrypts with AES-256-GCM before upload,
and stores it under `omnicore/user-<hash>/` in the bucket.
`POST /api/backup/s3/restore { passphrase | keyFile, object? }` downloads
+ decrypts into staging (object must be inside your own prefix); the
restore applies on the next server restart, keeping the previous DB as a
pre-restore snapshot. Scoped tokens cannot manage backups.

Sia note: the hosted sia.storage app exposes no public S3 endpoint.
Run the self-hosted **s3d** S3 gateway against your Sia account and use
its endpoint (usually LAN — allowed with a warning; cloud-metadata
addresses are always blocked, redirects refused).


## 0.9.26 additions
Work window settings (`workWindowEnabled`, `workStart`, `workEnd`, `workDays`, `workTodayOff`) drive Today/habits/reminders; prayer and urgent/pinned bypass. Follow-ups: `PUT|DELETE /api/tasks/:id/follow-up`, `POST …/snooze`, same under `/api/projects/:slug/`. Topics: `PUT /api/tasks/:id/topic`, `POST /api/projects/:slug/template`, `GET /api/dashboard/work` (read-token gated; cost/supplier scrubbed). Quotation: `GET|PUT|DELETE /api/quotation/settings` (password write-only, encrypted, never exported), `POST /api/quotation/open {quoteNo}` returns the quote URL; read-token gated. Project search: Projects screen search bar filters Work/Personal by name/work type/quote number/person; `GET /api/search?q=` returns `projects` (exact quote number first, dash optional) alongside separate `tasks` and `notes`; Telegram `/search` shows a Projects section too.
