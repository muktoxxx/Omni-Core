# HTTP API

Everything the web app and Mini App use. Base path `/api`.


Cookie-authenticated writes must send the header `x-omnicore: 1` (CSRF guard); Bearer-token calls don't need it.

Auth: username/password session cookie, main `API_TOKEN` bearer (full), or a scoped API
token bearer (`read` = GET/HEAD only, enforced before routing; `full` = read+write).
Scoped tokens cannot call `/api/account*` and cannot mint a session via `/api/session`.
Passwords are scrypt-hashed; scoped tokens are stored as sha256 and shown once.
Login attempts (password and token) share the AuthGate throttle (per-IP + global budget).


| Method | Path | |
|---|---|---|
| POST | `/api/session` · `/api/session/telegram` · `/api/logout`, GET `/api/me` | `{token}` (main token only) / `{initData}` → session cookie; `/me` also reports `hasUser` |
| POST | `/api/session/password` | `{username, password}` → session cookie + `sessionToken` (Android bearer); unknown user = wrong password (same body/timing) |
| POST | `/api/setup/user` | first account only: `{username, password, token}` — main token required unless open loopback install; 409 once a user exists |
| GET | `/api/account` | `{username, hasUser, mainTokenSource, tokens[]}` (no plaintext; session/main-token only) |
| POST | `/api/account/user` · `/api/account/password` | create first user (signed in) · change password `{currentPassword, newPassword}` (kills other sessions) |
| POST/DELETE | `/api/account/tokens`, `/api/account/tokens/:id` | create named scoped token `{name, scope: read\|full}` (plaintext once) · revoke |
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
| GET/POST | `/api/version` · `/api/version/check` | current vs latest GitHub release (incl. APK asset) · check now |

Project ideas: `GET/POST /api/projects/:slug/ideas` (`?q=` search), `PATCH/DELETE /api/projects/:slug/ideas/:id`, `POST /api/projects/:slug/ideas/:id/convert` (idea → task). Stored under `## Ideas` in the project note.

Project visit reports: `GET/POST /api/projects/:slug/visits` (`?site=` filter; response includes `summary` with total/open follow-ups/last visit/sites), `PATCH/DELETE /api/projects/:slug/visits/:id`, `POST /api/projects/:slug/visits/:id/attachments` (`{filename, contentBase64}`, photos/PDF/Office/text/CSV, ≤10 MB, stored in `vault/assets/visits/`), `GET /api/projects/:slug/visits/:id/attachment?path=` (only files attached to that visit), `GET /api/projects/:slug/visits/export?format=xlsx|pdf&audience=boss|internal&site=` (Excel sheet or PDF; internal adds follow-up status + attachment paths). Stored under `## Visit reports` in the project note; a follow-up creates a project task with the due date.
