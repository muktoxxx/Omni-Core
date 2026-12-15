# OmniCore Workspace

**Self-hosted notes + tasks + a Telegram bot that keeps reminding you until things are done.**
Your data stays plain Markdown (Obsidian-compatible). The AI runs locally.

![Today in the web app](docs/screenshots/ui/v6-web-2-today.png)

| Telegram Mini App | A task | Settings |
|---|---|---|
| ![Today in Telegram](docs/screenshots/ui/v6-tg-1-today.png) | ![A task, in Telegram](docs/screenshots/ui/v6-tg-4-task.png) | ![Settings](docs/screenshots/ui/v6-web-7-settings.png) |

## What it does

- **Notes and tasks in one place.**
  - Any `- [ ] task` in any note is a task.
  - The web app, Telegram and Obsidian all edit the same `.md` files.
  - Links, backlinks and a graph.
- **Reminders that don't give up.** When a task's time comes you get a Telegram message, and another every 30 min until you tap ✅ Done, say it's partly done, add an update ("waiting for parts") or push it later. Unfinished tasks move to the next day at midnight. Pause everything for a meeting or a holiday.
- **Capture from your phone.** `/todo`, `+ quick task`, notes, voice notes (transcribed, and the tasks you mention are offered for one tap), photos (labels and specs read into a note).
- **Voice capture that understands what's what.** Record a voice note (or type a sentence) in English, Arabic, or both mixed: *"Tomorrow 9am call the ISP, remind me to pay the bill Friday, create a project called Garden, note: gate code 1234"* becomes a task, a reminder, a project and a note — shown as an editable preview, added only when you tap. No API keys needed: on-device speech or typing plus a built-in parser; your local AI model and/or a Whisper server (`STT_*`) make it smarter when configured. Recordings are kept in your vault.
- **Notifications everywhere.** Telegram nagging, Android local notifications (with Done/Snooze in the shade), optional browser Web Push (`VAPID_*`), and an in-app notification center — all sharing quiet hours and lead-time settings.
- **Android widgets, shortcuts, share target.** Today/next-up and quick voice-capture home-screen widgets (refresh on app sync), long-press shortcuts, and share-text-into-capture.
- **Daily-use screens.** Agenda (week view), Focus (top 3 + timer), overdue triage, daily review, habit streaks, natural-language quick add, offline queue, one-tap JSON export + calendar (.ics).
- **Anti-procrastination pack.** Booked start times with if-then triggers, "Starting now?" check-ins, no vague "later" (reason + exact time, shrink to a 2-minute step, park with a review date, or drop it), snooze-debt decisions, earned scroll minutes — and an Android Focus Shield pause screen before distracting apps during focus ([docs/FOCUS_SHIELD.md](docs/FOCUS_SHIELD.md)).
- **Updates.** The app checks GitHub Releases (default `muktoxxx/Omni-Core`, `UPDATE_CHECK_REPO=` turns it off), shows release notes, offers the release APK on Android (never silent install), prompts to reload the PWA, and surfaces Docker/server update instructions. Tagging `vX.Y.Z` attaches the APK to the release automatically.
- **One app on the web and in Telegram.** The same screens and plain words in both: Today, Upcoming, Projects, Notes, Board, Map, search. A welcome guide and a Help page explain everything.
- **Settings in the app.** Reminder rhythm, quiet hours, daily summaries, time zone, light/dark and accent colour, backups, and how to update. No `.env` editing needed for any of these.
- **Delete with Undo.** Tasks, projects (keep or delete their tasks) and notes (moved to the vault's `.trash`).
- **Local AI** (Ollama):
  - "Ask" your notes, with sources;
  - break a task into subtasks;
  - a morning standup and an evening retro.

  Cloud models are off unless you turn them on.
- **Runs on one small Linux box** with Docker. Reach it from anywhere through Cloudflare Tunnel, with no open ports.


## Android app (APK)

The same web app ships as an Android app (Capacitor shell in `apps/web/android/`). It contains
no server address or password: on first launch enter your server URL (your tunnel/domain
`https://…`, or `http://<lan-ip>:3000` at home) and the web password.

- **Get an APK:** GitHub → Actions → *Android APK* → Run workflow → download the
  `omnicore-apk` artifact. No secrets are needed for the debug APK.
- **Signed release APK (optional):** add repo secrets `OMNICORE_KEYSTORE_BASE64`,
  `OMNICORE_KEYSTORE_PASSWORD`, `OMNICORE_KEY_ALIAS`, `OMNICORE_KEY_PASSWORD`
  (see `.github/workflows/android-apk.yml` for how to create the keystore).
- **Build locally:** `npm ci && npm run build && cd apps/web && npx cap sync android &&
  cd android && ./gradlew assembleDebug` (needs JDK 21 + Android SDK 37).
- You can also just open the web app in Chrome and *Install app* (PWA manifest included),
  and Settings → *Download calendar (.ics)* exports dated tasks to any calendar app.

## Quick start (server)

```bash
git clone https://github.com/muktoxxx/Omni-Core.git /opt/omnicore && cd /opt/omnicore
cp .env.example .env      # fill in what you want; anything left empty stays off
docker compose up -d      # first start builds the app (a few minutes)
cat data/api-token        # your web password
```

That's it. To turn something on, edit `.env` and run `docker compose up -d` again:

| You want | Put in `.env` |
|---|---|
| Telegram bot + reminders | `TELEGRAM_BOT_TOKEN`, then `TELEGRAM_ALLOWED_USER_IDS` (the bot tells you your id) |
| Local AI | `COMPOSE_PROFILES=ai` (models download by themselves) |
| Telegram Mini App + phone access, instantly | `COMPOSE_PROFILES=quicktunnel` (no Cloudflare account; the bot sends you the https link) |
| Your own domain, permanent | `COMPOSE_PROFILES=tunnel` + `CLOUDFLARE_TUNNEL_TOKEN` |
| Web app on your home network | `LISTEN=0.0.0.0`, then open `http://<server-ip>:3000` |
| Deploy in Coolify | Build Pack "Docker Compose", compose file `docker-compose.coolify.yml`, set `API_TOKEN` in Coolify (see [docs/DEPLOY.md](docs/DEPLOY.md#4-coolify-vm-with-coolify-installed)) |

Combine extras with commas: `COMPOSE_PROFILES=ai,quicktunnel`.

Folders, permissions, the password and the model downloads are all handled on start. Step-by-step with Cloudflare: [docs/DEPLOY.md](docs/DEPLOY.md).

## Updating

```bash
scripts/update.sh          # shows what's new → backs up the DB → updates → verifies → rolls back if broken
```

(The bare-bones way also works: `git pull && docker compose up -d --build`. You just don't get the backup and automatic rollback.)

It works for a git checkout built on the server (default), for prebuilt GitHub images (`OMNICORE_IMAGE=ghcr.io/muktoxxx/omni-core:edge` — `:latest` exists only after a `vX.Y.Z` tag; by hand: `docker compose pull && docker compose up -d --no-build`), and for plain Node + systemd. The app checks `muktoxxx/Omni-Core` releases by default (`UPDATE_CHECK_REPO=` turns it off) and tells you when a release — including the Android APK — is out. Details: [docs/DEPLOY.md#3-update](docs/DEPLOY.md#3-update).

## Develop

```bash
npm ci                     # Node 22.16+ (24 recommended); no native modules
cp .env.example .env       # API_TOKEN at least
npm run build && npm start # http://127.0.0.1:3000
npm run dev:web            # UI hot reload on :5173
npm run verify             # build + every test suite → PASS/FAIL table in tests/.run/verify/REPORT.md (~4 min)
npm run verify:quick       # build + unit tests (~1 min); runs automatically on `git push`
```

Mocks stand in for Telegram and Ollama, so no real services are needed for any test.

Working with an AI assistant (Claude, Antigravity/Gemini, Cursor…)? It should read **[AGENTS.md](AGENTS.md)** and **[docs/HANDOFF.md](docs/HANDOFF.md)** first. The rules in `.agents/rules/` require it to run `npm run verify` and show the result before calling anything done.

## Docs

| | |
|---|---|
| [docs/GUIDE.md](docs/GUIDE.md) | Using it: Telegram commands, reminders, Markdown syntax, web app, AI |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Install, GitHub setup, updates, backups, troubleshooting |
| [docs/CONFIGURATION.md](docs/CONFIGURATION.md) | Every setting |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How it works inside |
| [docs/API.md](docs/API.md) | HTTP API |
| [docs/PROGRESS.md](docs/PROGRESS.md) · [docs/ROADMAP.md](docs/ROADMAP.md) | What's done · what's next (work diary, sync) |
| [docs/DECISIONS.md](docs/DECISIONS.md) · [CHANGELOG.md](CHANGELOG.md) | Why it's built this way · what changed |
| [TESTING.md](TESTING.md) | Test suites and the latest results |

## Status

v0.8.0 covers the data engine, Telegram + nag engine, web app + Mini App, local AI, and deploy/update tooling.
- **Next**: a work diary (mockups done), then Drive/WebDAV/S3/git sync.
- **Known gaps** (milestones UI, Gantt, filtered list view, `project_index.md`): [docs/PROGRESS.md](docs/PROGRESS.md).

## Credits

Ideas borrowed from the **Obsidian Tasks** plugin (task syntax and recurrence), **Telejournal / Telegram Vault Bot** (chat-first capture), the **Reminder** plugin, **Vikunja** (shared one-tap actions), **Khoj**, **Day One** and **Rosebud** (AI journaling).
