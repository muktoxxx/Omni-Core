# Decisions

Short records of choices that aren't obvious from the code. Newest last. Add one when you choose
between real alternatives, so the next person (or AI) doesn't undo it by accident.

### D1 · Markdown is the source of truth (Phase 1)
SQLite is an index. Every write goes file-first through `TaskService` under a per-file lock, then re-indexes.
**Why:** Obsidian parity and data ownership; the DB can always be rebuilt.
**Cost:** writes are slower than a DB update, and concurrent external edits need the lock + re-locate logic.

### D2 · Block anchors for task identity
Each task line gets `^oc-xxxxxxxx` (Obsidian's own block-id syntax). Line number + checksum is the fallback.
**Why:** tasks survive edits, moves and reordering; Obsidian shows no junk.

### D3 · Obsidian Tasks syntax (`📅 🔁 ✅ !pN`)
**Why:** the vault stays compatible with the most popular Obsidian task plugin.

### D4 · `node:sqlite` instead of better-sqlite3
**Why:** better-sqlite3 failed to install on Windows (it needs a native build toolchain). Node's built-in SQLite has no native modules.
**Cost:** Node ≥ 22.16, and an ExperimentalWarning filtered in entry points. Drizzle is used through a small session shim (`db/sqlite.ts`).

### D5 · Vite + React instead of Next.js (Phase 3)
**Why:**
- The app is a single-page app behind auth, served by the same Fastify process. There's no SSR or SEO need.
- It means one process, one port, a strict CSP with no inline scripts, and the Telegram Mini App on the same origin.

### D6 · d3-force instead of @xyflow/react for the graph
**Why:** a note graph is a force layout, not an editable node diagram. d3-force is smaller and gave a better layout.

### D7 · Built-in timers are the default scheduler; BullMQ is optional (Phase 5)
**Why:**
- It's a single-instance app. The in-process scheduler runs the same jobs and is what every test suite covers.
- The BullMQ path couldn't be tested (no Redis in the test environment), so compose moved Redis behind a `redis` profile.

### D8 · Stateless nag engine
The next reminder is computed from the task + `reminders_log` on each tick.
**Why:** restarts, missed ticks and file edits can't cause duplicate or stuck reminders.

### D9 · Cookie sessions + CSRF header; Bearer token for scripts (Phase 3)
- HMAC-signed stateless cookie, keyed from `API_TOKEN` and the bot token, so rotating either logs everyone out.
- Cookie writes need `x-omnicore: 1`.
- Mini App sessions only via Telegram `initData` validation for allow-listed ids.

### D10 · Local AI first; cloud off by default (Phase 4)
`CLOUD_MODE=off` by default. Embeddings and reminder wording are always local.
**Why:** notes are personal, and a 3B local model is good enough for summaries and extraction.
**Cost:** slower answers on CPU.

### D11 · Model output is untrusted
**Rule:** model output is never rendered as HTML, never acted on without a tap or click, and titles are flattened by `cleanTitle()`.
**Why:** notes can contain prompt injections ("ignore previous instructions…"), and Ask has no write path by design.

### D12 · sqlite-vec for vectors, with a JS fallback
**Why:** the spec asked for sqlite-vec. It's fast and lives in the same DB file. The fallback keeps search working on platforms where the extension can't load. Extension loading is disabled again after load.

### D13 · Version on /health only for local callers (Phase 5)
**Why:**
- `update.sh` and Docker's healthcheck need the running commit.
- The Mini App hostname bypasses Cloudflare Access, so the public internet shouldn't learn the exact version.
- A request counts as public if it carries `cf-connecting-ip` / `x-forwarded-for` or comes from a non-private address.

### D14 · Updates: git pull + rebuild by default; GHCR images optional (Phase 5)
**Why:**
- Building from the checkout works without a registry and keeps the server's code inspectable.
- Images are faster and suit small hosts (multi-arch amd64/arm64).
- Both modes back up the DB first and roll back automatically. The DB is restored only if the new version actually started, since that's the only case where migrations could have run.

### D15 · The app runs unprivileged; it sets up its own folders (revised in 0.5.1)
The container starts as root; `privileges.ts` creates and chowns `data/` and `vault/`, then setuid to `PUID`/`PGID` or the owner of `vault/` (1000 if Docker just created it).
**Why:** least privilege without any host-side setup. 0.5.0 used compose `user:` plus `install.sh` to chown, and that needed a script before the first `docker compose up`. It's done in Node rather than a shell entrypoint, so it doesn't depend on `setpriv`/`chown` being in the base image, and one-off `docker compose exec … backup.js` commands drop root the same way.

### D16 · Telegram updates are serialised; AI work runs in the background
grammY handles updates one at a time.
**Why:** long AI jobs (transcription, Ask) run as background promises, so reminder buttons stay responsive while a model is busy.

### D17 · One way to deploy: `.env` + `docker compose up -d` (0.5.1)
Extras are switched on with `COMPOSE_PROFILES` in `.env`; the app works out the rest: bundled service URLs, AI off when nothing is configured, a generated web password (`data/api-token`), and Ollama model downloads.
**Why:** the user asked for "whatever I enable in env, it runs." Every extra step (install script, `--profile` flags, `ollama pull`, generating a token, chown) was a place to get stuck. The password is written to a 0600 file, never logged.

### D18 · Telegram: buttons first, typing optional (0.5.2)
The bot keeps a persistent reply keyboard and edits one message as you navigate (menu → projects → project) instead of sending new ones. A new task is a draft card stored in `ai_pending` (kind `draft`, 2-day expiry), so it survives a restart. Prompts ("What needs doing?") wait 15 minutes for the next plain message; any command cancels them.
**Why:** the user found the command list "too basic, not interactive"; projects couldn't be created from Telegram at all.

### D19 · Quick tunnel for the Mini App (0.5.2)
Telegram Mini Apps need https. `quicktunnel` runs cloudflared without an account; the app polls cloudflared's metrics `/quicktunnel` endpoint (only `*.trycloudflare.com` hostnames are accepted) and updates the menu button.
**Trade-off:** no Cloudflare Access in front and a changing address, so it's documented as the quick start, with `tunnel` on your own domain as the permanent setup.

### D20 · One app, one look (0.6)
The web app and the Mini App are the same React screens (`apps/web/src/app/`) in Paper (mockup B), light by default with a matching dark theme. Layout adapts (sidebar ≥ 1000 px, tabs below / in Telegram); actions go through `usePrimary`/`useBack`, which become Telegram's native buttons in the Mini App.
**Why:** the user found two different designs confusing and both "too basic". Two codebases also drifted (features on one side only, e.g. remarks were hard to find in the Mini App).

### D21 · Settings live in the database (0.6)
`settings` table, overriding `.env`; read before the config is parsed at start-up (`withStoredSettings`). Read-at-start settings are applied by restarting the process (Docker's `restart: unless-stopped` brings it back).
**Why:** changing reminder rhythm or quiet hours shouldn't need SSH. Restarting is simpler and safer than making every timer reconfigurable live.

### D22 · Delete = remove the lines, Undo = put them back (0.6)
Deleting a task removes its line and everything indented under it; the block is kept in memory for 15 minutes for Undo, and the index's "graveyard" restores the same task id (so updates and reminder history come back). Notes go to `.trash/` (Obsidian's convention), never erased.
**Why:** file-first means the file is the truth; a soft-delete flag would leave the task visible in Obsidian.

### D23 · Capture always previews, parser always available (0.7)
Voice/text capture proposes structured actions (task/reminder/project/note/log) and applies
nothing until the user confirms an editable preview. Understanding uses the configured AI
model when present (strict validation of every field) and falls back to a deterministic
English/Arabic rule parser, so capture works with `AI_PROVIDER=none` and no keys.
Transcription is pluggable in the same spirit: client transcript first, then optional
Whisper API (`STT_*`), then optional local command (`STT_COMMAND`, no shell). Recordings
and transcripts are kept in the vault for audit.
**Why:** model output is untrusted and often unavailable; a capture button that fails
without keys or silently creates wrong tasks would not be used daily.

### D24 · Polite notifications beside Telegram nagging (0.7)
Android local notifications and optional Web Push (VAPID) share quiet hours, pause and
lead-time settings with the Telegram engine instead of running their own rules. Widget
data is written by the app on sync (SharedPreferences), so widgets are as fresh as the
last sync and need no server credentials on the home screen.
**Why:** three channels with three rule sets would fight; one set of preferences keeps
"quiet" meaning quiet everywhere.

### D25 · Anti-procrastination pack: friction, not prison (Unreleased)
Booked starts, if-then triggers, reason-required deferral and snooze debt live in app
state (migration 0006), not in task lines — Obsidian syntax stays clean and the vault
remains the truth for tasks. The Android Focus Shield detects the foreground app with
UsageStatsManager polling from a foreground service during sessions only, plus an
overlay pause activity, instead of an AccessibilityService: it sees package names only,
never screen content, at the cost of ~1s detection latency and a possible brief flash.
Earned scroll minutes are a server ledger reconciled from the phone's local deduction;
the balance never goes negative. Old snooze actions stay for API compatibility, but
new UI flows never offer vague deferral.
**Why:** the owner's two causes are phone distraction and "later"; the pack adds friction
to both without surveillance, money stakes, or locking the owner out of their own phone.

### D26 · Username/password + scoped tokens beside the main token (0.8.13)
The owner signs in with a username/password; the main API token remains the
full-access integration credential, and named scoped tokens (read/full) are
for giving access away. Passwords are scrypt (node:crypto, no new dependency)
in a dedicated `users` table (migration 0007) — not the settings store, so
hashes never sit behind the Settings API. Scoped tokens are stored as sha256
(high-entropy, shown once). First-user creation requires the main token (or an
existing session); the only tokenless path is open loopback mode, which is
already fully open to whoever can reach it and closes behind the new account.
Sessions carry username + `session_version`; a password change bumps the
version and kills old sessions (cookie and Android bearer alike — Android
keeps the signed session token, never the password). Rotating the main token
writes `data/api-token` and swaps it in immediately; when `API_TOKEN` came
from `.env` the UI says it must be removed there or it returns on restart,
rather than pretending rotation stuck. Scoped tokens — even full ones —
cannot do account admin or mint sessions.
**Why:** a token fine to hand to an agent is not a login for a person, and a
read-only grant should be revocable without rotating the owner's own access.

## D27 — Per-user private backup keys; S3 via user-run s3d (0.8.32)
Encrypted backup keys are per user, never shared: each user generates a
random 256-bit key, exports it once as a key file, and the server stores
it only wrapped under that user's backup passphrase (scrypt+AES-256-GCM).
A database copy alone therefore decrypts nobody's backups, and adding
users later needs no re-keying. S3 secrets are encrypted at rest under a
server master (`BACKUP_SECRETS_KEY` else API_TOKEN/session secret).
Sia's hosted app exposes no public S3 API, so the honest route is a
user-run `s3d` gateway (usually LAN): private endpoints are allowed with
a UI warning, cloud-metadata addresses are always blocked, redirects
refused. Restore stages + applies on restart rather than swapping the
live DB under a running server.

## Standalone local-first mode (0.9.0)
The web app gained a local engine (`apps/web/src/lib/local/`) answering the
same API surface on-device; `oc-mode=standalone` routes `req()` to it.
State is one JSON document in localStorage; notes/projects render to
Obsidian Markdown for vault sync. Sync: Google Drive appData snapshot
(merge, newest-wins, conflicts reported) and Omni server vault-sync
(two-way, conflict copies). Server stays optional for Telegram control.
AI is an Ollama-compatible endpoint config; native llama.cpp with a
downloadable Qwen2.5-1.5B GGUF is a later phase (not bundled/faked).

## Inquiry is a task kind, not a new entity (0.9.15)
An inquiry reuses the task row/line (`kind='inquiry'`, `#inquiry` tag so
Obsidian and vault sync carry it) instead of a separate table: project,
date/time, reminders, search and conversion then come for free.
Contact/role/phone/location/answer are DB-only columns (standalone:
state fields) — they do not round-trip through Markdown, so a vault
sync to a fresh server keeps the inquiry + date but not who/where.
Answered = status done + answer record; converting to a task flips the
kind back and keeps the finding as an update. Undated inquiries are
excluded from Today/Inbox/Board/Focus/project counts so check-later
items never crowd task lists; dated ones remind like tasks (meeting).

## Contact details are project info, not inquiry fields (0.9.16)
Owner correction: who/role/phone/location belong to the project, not to
each inquiry/topic. People live under `## People` in the project note
(Markdown source of truth, Obsidian-visible, vault-syncs), indexed into
`project_people` (migration 0016) for card resolution. An inquiry stores
only `inquiry_person_id`; the picked person must belong to the inquiry's
project. Legacy per-inquiry contact columns migrate into `## People`
(deduped) on first Inquiry/project read, then clear; no-project
inquiries keep legacy fields until assigned a project. Standalone:
`people[]` on the local project, same migration in state normalize,
`## People` in vault export/import.

## Location belongs to the project, not a person (0.9.17)
Owner correction: no location on a person. Project location is
`## Location` in the project note (`- [label](maps-url)`), indexed into
`projects.location_label/location_url` (migration 0017). Legacy person
📍 lines and inquiry locations migrate into the project label (nothing
dropped), then person lines are rewritten without 📍. URLs are
http(s)-only, validated with a real reason. Standalone: `location` on
the local project, same normalize migration, `## Location` vault
export/import.
Migration merge (gggy grill fix): every distinct legacy value is kept
(exact dedupe, order kept, no truncation; SQL 0017 merges all person +
inquiry locations, note/standalone merge the same way). A bare http(s)
value becomes the maps URL if none is set, else stays a label
component. URLs with credentials/spaces/over 500 chars are rejected;
brackets are percent-encoded so the Markdown link round-trips.
Old clients still sending a person/inquiry location get it converted
to the project location (server + standalone), never dropped.
Downgrade is forward-only: an older version shows no location; the
`## Location` section stays human-readable and re-upgrade recovers it.
Caps: label growth cap 10000 / URL 500 on every edit path (API,
standalone; UI imposes no maxLength). Core merge never truncates, so
a merged legacy label over 10000 re-saves unchanged (e.g. fixing only
the maps URL) or shrinks; only growth beyond max(10000, current
length) is rejected with the existing value kept, never sliced.
There is no second sanity bound above the growth cap (API/standalone
accept an unchanged label of any size; the UI omits an unchanged
label/url on save, omitted = preserve, so it need not travel at all).
Two URLs: the maps URL field wins; a different bare URL in the label
(or a second URL component in a merged label) is kept as a label
component and rendered as its own bullet under ## Location — never
overwritten or dropped (exact-duplicate URLs dedupe).
Omitted label/url on save preserves the existing field (label-only
save keeps the maps URL, server = standalone); explicit null clears
that field. Clear is final: legacy person/inquiry locations migrate
before the clear is applied, the note section is rewritten without
the cleared field, DB columns are set after the reindex, and later
reindexes merge cleared note + cleared DB (standalone: vault export
carries no ## Location, re-import stays cleared; importing an older
vault file that still has the section re-adds it, as with any sync
of older data; server parity: an older synced project note that
still carries ## Location likewise re-adds it on reindex — there is
no location tombstone, clearing again in the app is the escape).
Hand edits: extra bullets and ###
subsections under `## Location` are preserved as label components on
read/save; an explicit label clear (or full clear) removes them with
the rest of the section and they do not resurrect on reindex
(label-only clear keeps the maps URL);
empty/malformed sections never null the indexed location (indexer
merges note + DB); near-miss headings (### Location, ## Locations:)
are read and normalised on save. Accepted limits: renaming the
heading to something else (e.g. ## Place) leaves that section
untouched and the indexed location showing — edits there are not
read; hand-deleting location lines does not clear it (clear in the
app). SQL 0017 promotes a lone bare URL to location_url itself; a URL
among several merged values promotes everywhere it is read: inquiry
cards and project stats promote on read, the indexer promotes into
the DB on any project-note reindex (section or not), project
location read/save and Make-note promote, standalone normalize/PUT
promote. Backup carries the label either way.
