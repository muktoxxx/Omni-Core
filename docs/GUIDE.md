# OmniCore user guide

How to use each part of OmniCore day to day. Setup and updates are in [DEPLOY.md](DEPLOY.md); every setting is in [CONFIGURATION.md](CONFIGURATION.md).

## Telegram setup

1. Create a bot with **@BotFather**, put the token in `TELEGRAM_BOT_TOKEN`.
2. Start the server and message your bot. It replies with your numeric id; put that in
   `TELEGRAM_ALLOWED_USER_IDS` (comma-separate several) and restart.
3. Long polling is the default, and it works from behind NAT with no tunnel. For webhooks, set
   `TELEGRAM_WEBHOOK_URL` (see *Cloudflare* below).

**Buttons:** `/start` puts four buttons under the message box: 📋 Today · ➕ New task · 📁 Projects · ☰ Menu.
- **➕ New task**: type the title. A card appears where you tap the date (Today / Tomorrow / +3 days / none), a time, the priority and the project (or ➕ New project), then ✅ Save. Shortcuts you type (`!p1 @tomorrow 18:00`) are already filled in.
- **📁 Projects**: every project with done/total. Tap one to see its open tasks (tap a task to mark it done) and ➕ Add task. ➕ New project creates `projects/<name>.md`. Sending just `#project/name` opens that project, or offers to create it.
- **☰ Menu**: today's counts, 🔍 Search, 🤖 Ask, 🌅 Standup, ⌨️ Typing shortcuts, and 📱 Open the app when there's an https address (`quicktunnel` or `tunnel` + `PUBLIC_URL`).

Everything can also be typed:

| You send | What happens |
|---|---|
| `/todo Replace UPS battery !p1 @today 18:00 #homelab` | Task appended to today's daily note, reply with action buttons |
| `+ Buy SFP modules @tomorrow` | Same: a message starting with `+` is a task |
| `/note Router Ideas` ⏎ `Use VLAN 30 for IoT` | `inbox/router-ideas.md` (appends if it exists) |
| any other text | `- 14:05 text` under `## Log` in today's daily note |
| photo / voice / audio / video / file | saved to `vault/attachments/YYYY-MM/`, embedded in the log |
| `/today` | overdue · due today · pinned, with one-tap ✅ buttons |
| `/project homelab` | progress bar, overdue, blockers + latest remarks, next up, with buttons |
| `/project` · `#project/emo` | project list with buttons · open or create the `emo` project |
| `/search vlan` | matching projects, tasks and notes with snippets |
| `/ask what's blocking the VLAN migration?` | answer from your notes with sources (AI) |
| `/standup` · `/retro` | summary of the day, also saved to the daily note (AI, template fallback) |
| voice note (with `STT_BASE_URL`) | transcript in the log + "I heard 2 tasks" with **✅ Add all** |
| photo (with a vision model) | `inbox/<title>.md` with the text and specs it read |

### Reminder buttons

`✅ Done` · `🌗 Partly done` (25/50/75%, just started, or 🗑 Delete task) · `💬 Update` (your next message is saved on the task; no need to use Telegram's reply) ·
`⏱ In 1 hour` · `🌅 Tomorrow` (moves the date to the "Tomorrow means" time, written to the file) · `🔕 Quiet today`

## Nag engine

Every `NAG_TICK_SECONDS` it re-derives each open task's state from the task + `reminders_log`
(stateless, so restarts never duplicate or lose reminders):

| State | When | Default cadence |
|---|---|---|
| **overdue** | due time passed, no progress | every 30 min |
| **partial** | `[/]`, progress set, or some subtasks done | every 60 min, shows % and n/m subtasks |
| **remark** | a remark was added, or `[!]` blocked | every 120 min, quotes the last remark |

- p1 tasks, and tasks rolled over 3+ times, each halve the interval (minimum 10 min).
- Any action (remark, partial, snooze) resets the timer. When a snooze or mute ends, the next ping
  goes out right away.
- Quiet hours (`23:00-07:00`) hold pings, which resume when the window ends.
- Tasks with a date but no time are due at `NAG_DEFAULT_DUE_TIME`. Backlog tasks never nag.
- At most `NAG_MAX_PER_TICK` per tick, most urgent first. A morning digest goes out at `DIGEST_TIME`.

## Markdown syntax

```
- [ ] Title !p1 🔁 every week 📅 2026-11-12 14:00 #tag #project/homelab ✅ 2026-11-11 ^oc-xxxxxxxx
```

| Checkbox | Status | | Token | Meaning |
|---|---|---|---|---|
| `[ ]` | ready / backlog | | `!p1`–`!p4` | priority |
| `[/]` | in progress | | `📅 date [HH:mm]` | due (quick-add: `@today` `@tomorrow` `@+3d`) |
| `[!]` | blocked | | `🔁 every …` | recurrence (see below) |
| `[x]` | done | | `✅ date` | completion date (written automatically) |
| `[-]` | cancelled | | `#project/slug` | assigns a project; or `project:` in frontmatter |

**Recurrence** (compatible with the Obsidian Tasks plugin): `every day`, `every 3 days`, `every week`,
`every 2 weeks`, `every month`, `every year`, `every weekday` (skips `WEEKEND_DAYS`, Fri+Sat by default),
`every monday, thursday`, plus `… when done` to count from completion. Completing a recurring task
inserts the next occurrence above it.

## How sync works

- The **markdown file is the source of truth.** The DB holds the index plus state that markdown can't
  express: remarks, progress, snoozes, rollover count, pinned, backlog vs ready.
- Each task line gets an Obsidian block anchor (`^oc-…`) for stable identity across edits and moves.
  Turn this off with `TASK_ANCHORS=false`.
- API and Telegram changes edit only that one line, via an atomic temp file + rename, and keep CRLF line endings.
- If the line can't be found, the API returns **409**, re-indexes, and the bot says "try again".
- **Device vault sync (Android app):** Settings → Vault sync lets you pick the Obsidian folder on
  that phone or tablet (SD card included; Android grants access to that one folder only). It syncs
  two-way with the server vault when the app opens, returns to the front, or when you tap **Sync now**,
  so notes written in Obsidian on one device reach the server and then your other devices. Notes and
  attachments up to 10 MB sync; hidden folders such as `.obsidian` stay on the device. If the same file
  was edited in two places, the newer edit keeps the name and the other version is kept next to it as
  `name.conflict-<timestamp>.md` on both sides, never silently overwritten. Sync never deletes a file:
  a deletion on one side is reported in Settings and the remaining copy is left for you to remove.
- **Standalone mode** (no server, everything on the device): Settings → Standalone can
  migrate from your server, sync two-way Markdown with it, export/import a snapshot
  file, or sync a snapshot through Google Drive. The Drive **snapshot**
  (`omnicore-standalone.json` in Drive's private app folder) is **not encrypted** and
  includes contacts, exact locations and health — it is a sync copy, not the
  encrypted Drive backup in Settings, and the two are labelled separately. Snapshot
  merges are field by field: edits on two devices combine, an explicit clear stays
  cleared, an old snapshot cannot undo a newer edit, and a version that loses a
  merge is kept as a visible conflict copy. Sync one device, then the other:
  two devices uploading at the same moment can still overwrite each other,
  because the snapshot file itself is replaced whole.
- **Rollover:** at 23:59:59 local, open tasks due today or earlier move to tomorrow and get `rollover_cnt += 1`.
  The new date is written to the file, and a catch-up pass runs on startup.

## The app (web and Telegram Mini App)

Screenshots: [`screenshots/ui/`](screenshots/ui/) (`v6-*`).

It's **one app**: the same screens, words and colours on the web and in Telegram. On a computer you get a sidebar; on a phone and in Telegram, five tabs (Today · Projects · Add · Notes · More). The screen's main action (New task, ✓ Done, Add to …) is Telegram's big bottom button in the Mini App and a button at the bottom on the web.

- **Today**: *Needs you now* (time has come, partly done or waiting), *Later today*, done, and a link to today's note.
- **Upcoming** (tab inside Today, with Agenda / Triage / Review): the next two weeks, then tasks with no date (those never remind you).
- **Projects**: split into **Work** and **Personal** sections (tap a heading to collapse it, drag the grip to reorder inside a section). New project asks Work or Personal, defaulting to the section you tapped New in; move one later with the ⇄ button or a long-press on its row. The section is `area:` in the project note. A brand-new project from quick-add (`#project/…`) lands in Work — the preview chip says so. Open a project and it reads in one order: **Remaining** (open topics and tasks, inquiries included), **Updates**, **Done**, **Ideas**, then **Visit reports**, with **Remaining N · Done M** counts at the top; project info (work, location, people) is below. Tick a topic done and it moves to **Done** (collapsed until you tap it) with its done date; untick it and it moves back to Remaining — ticking deletes nothing. **Updates** is a dated log for the whole project: type in the box, tap **Add**, newest first; edit or delete an entry in place (editing keeps its date). Updates live under `## Updates` in the project note, so they sync and export with the vault. Updates on a single topic still live on that topic. Delete a project from its screen (keep or delete its tasks). A Work project's **Project info — work** shows its **Work type** and **Quote No** (edit them there; they are `work_type:` / `quote_no:` in the project note, and old `## Systems` / `## References` sections show there until first save).
- **A task**: rename it, pick the day, time and priority, add steps (or let the AI suggest them), write updates, and see in one sentence what the reminders will do next. *Partly done*, *Later* (1 hour / tomorrow / quiet today), pin, delete.
- **Notes** (Board and Map are tabs inside Notes): edit/delete notes, drag tasks between *Someday · To do · Doing · Waiting · Done* on the Board, see note links on the Map.
- **Inquiry** (More → Inquiry): things to check or ask about later, separate from tasks. Add one from **Add → Inquiry** (or tick *Inquiry* on any task) and pick who to ask from the project's people. Contact details (name, role — technician, engineer… — phone/WhatsApp) live in **Project info**; the project's own location (paste the maps link or tap **Use current location** to save an accurate GPS pin, then **Open in Maps**) is in **Project info — location** on the project screen, not inside the inquiry; add a date/time if you have a meeting (you'll be reminded then; no date = it just waits). More → Inquiry shows all projects' inquiries grouped by project, with call/WhatsApp shortcuts. Answer with what you found — the record stays under *answered* — then **Make task** (finding kept as an update) or **Make note**.
- **More**: Inquiry, Habits, Focus, Search (and Ask, with AI), Today's note, Notifications, Settings, Help & guide. Voice & quick add is in the **Add** sheet.
- **Settings**: everything in [Settings](#settings) below.
- First visit shows a three-step welcome; **Help & guide** has the full explanation, including what every word means.

**Words** (the files keep their own syntax): Someday = no plan yet, no reminders · To do · Doing = started or partly done · Waiting = stuck, you added an update · Done · *Update* = a note about what's happening (it was called "remark").

**Delete & undo**: deleting a task removes its line (and its steps) from the note; *Undo* puts it back exactly, for 15 minutes. A deleted note or project note goes to the vault's `.trash/` folder, which Obsidian shows too.

The quick-add box understands `!p1`, `@tomorrow 10:00`, `#tag` and `#project/slug`, suggests them as you type and previews them as chips. Project names with spaces work too: `#project/harbor view` (existing project), `#project/harbor-view` or `#project/harbor_view`, and `#project/"new site office"` to create a new spaced project with its full name.

**Ink drawings**: open a note and tap **Draw** to sketch with a stylus (pressure and tilt shape the line; **Pen only** ignores touch so your palm does not draw). Pen, highlighter, eraser, colours, sizes, undo and clear are in the toolbar. Saving puts a picture plus the editable strokes in `assets/ink/` in your vault and embeds the picture in the note, so Obsidian shows it too; **Edit ink** under the picture reopens the same drawing.

Editing a note checks the file's checksum first. If Obsidian changed the file in the meantime, the save is refused rather than overwriting it.

**Habits** (More → Habits): add from a template — Prayer, Reading, Exercise, Language,
Quran, Water, Sleep, Coding/study — or make a custom tick habit below them. Templated
habits log an amount a day (pages, minutes, glasses, hours) against a target with +1/−1
or a typed amount; Reading also tracks the book and your progress through it. The
**Prayer** habit calculates the five prayer times on your server from a location you set
(GPS, a preset city, or coordinates; Umm al-Qura by default, MWL/ISNA/Egypt/Karachi,
Shafi'i/Hanafi Asr; Jumuah replaces Dhuhr on Fridays). Tap each prayer when prayed.
After Isha + 1 hour, unmarked prayers prompt you; anything still unmarked the next day
becomes **qada**, listed per prayer until you tap *Made up*. Each prayer has its own
reminder and silent toggle. The adhan sound is a generated tone (not a recording) that
plays while the app is open; browser/phone notifications fire at prayer time regardless.

**Plan files** (Settings → Notes & sync → Import / Export): import a JSON plan (project,
dated tasks, booked starts, a habit — templates included — and notes), download a
generated example plan or JSON Schema, or copy an AI prompt that makes any AI chat write
a valid plan file for you. See [PLAN_IMPORT.md](PLAN_IMPORT.md).

**Telegram Mini App** (`/tg`):
- It signs in automatically with Telegram's signed `initData`. Only user ids in `TELEGRAM_ALLOWED_USER_IDS` are accepted.
- Telegram's header and buttons are painted to match the app's theme.
- To enable it: set `PUBLIC_URL=https://your-host` (or use the `quicktunnel` extra) and restart. The bot then sets its menu button to **Open**, and reminders get an **📱 Open in app** button.

## Settings

Settings → saved in the database and they **override `.env`**. *Reset* on a setting goes back to `.env` / the default.

| Group | Settings |
|---|---|
| You & your time | Your name · Time zone · Week starts on · Weekend days · Clock (24h / 12h) |
| Reminders | Pause all (1 hour / until tomorrow / a week) · Remind me at (tasks with only a date) · how often when not started / partly done / after an update · Quiet hours · "Tomorrow" means |
| Daily summaries | Morning summary on/off + time · Evening review on/off + time |
| Look | Theme (light / dark / automatic) · Accent colour · Open the app on |
| App & updates | Version and the update command · Telegram / Mini App / AI status · Back up now |

Reminder and time settings are read when the app starts, so they show *Waiting for a restart*; **Apply now** restarts the app (about 5 seconds in Docker). The rest apply immediately.

Sessions and sign-in:
- **Username + password** is the everyday sign-in. First time: on the login screen choose
  *First time? Create your account*, pick a username/password, and paste your current API
  token once to prove the server is yours (`cat data/api-token`, or `API_TOKEN` in `.env`).
  Or sign in with the token and create the account in **Settings → Account**. A stranger
  cannot claim the account first on a server that has a token.
- **Password managers**: after a username/password sign-in (or account creation) the app
  offers to save the login to whichever password manager you use — Samsung Pass, Proton
  Pass, Norton, Google Password Manager, etc. — through Android Credential Manager
  (Android 14+) or the browser's Credential Management API, with standard autofill hints
  as the fallback. The Android login screen also has *Use saved password*. Note the saved
  entry belongs to the app (package `app.omnicore.mobile`) / the web origin you signed in
  from; sharing one entry between the app and your server's domain additionally needs a
  Digital Asset Links file (`/.well-known/assetlinks.json` on your domain naming the app
  package and your signing-certificate SHA-256) — without it, save once in each place.
- **API token** sign-in stays under *Use API token instead* (migration, Android restore).
  In the Android app, username/password login stores a signed session token on the phone,
  never your password; it lasts 30 days and dies when you change your password.
- Both use an HttpOnly signed cookie: 30 days for the web app, 12 h for the Mini App.
  Changing your password signs out every other session. Rotating the main token or the
  bot token logs everyone out.
- **Settings → Account → API tokens**: create named tokens for scripts or other
  people/agents — *read-only* or *full*. Read-only tokens can read tasks, notes and
  projects but never change anything, and they cannot see phone numbers, exact
  location pins, health or habit data, exports or vault files (keep phone numbers
  in contact fields: a number typed freeform in a note is hidden only when it
  looks like a number). Full tokens can read
  and write everything except account/token and backup settings. Either kind can be
  given an expiry (30 days, 90 days or 1 year) or none — never is the default,
  and expiry can't be edited later, so revoke and recreate to change it. Shown once, stored hashed,
  revocable any time, with last-used and expiry times. Scoped tokens cannot manage
  accounts.
- **Rotate main token** (same screen) replaces the main API token immediately and saves
  the new one to `data/api-token`. If `API_TOKEN` is set in `.env`, remove it there too,
  or the old value returns on restart — the app warns you when that applies.
- Scripts use `Authorization: Bearer <token>` (main or scoped).

## AI (local first)

Everything runs on local models through [Ollama](https://ollama.com) by default:

```bash
ollama pull llama3.2:3b         # chat: Ask, breakdown, voice → tasks, standup/retro
ollama pull nomic-embed-text    # embeddings for the semantic index
ollama pull llama3.2-vision     # optional: photos → notes (set AI_VISION_MODEL)
```

With Docker, put `COMPOSE_PROFILES=ai` in `.env` and run `docker compose up -d`. That starts Ollama next to the app, connects the app to it, and downloads `AI_CHAT_MODEL`, `AI_EMBEDDING_MODEL` and `AI_VISION_MODEL` if they're missing (watch `docker compose logs -f omnicore-app`; `AI_AUTO_PULL=false` turns that off). The `ollama pull` commands above are only for Ollama you run yourself. If Ollama already runs on the host, set `OLLAMA_BASE_URL=http://host.docker.internal:11434` instead.

The AI buttons stay hidden until the model server answers. The sidebar shows the AI status, and hovering it shows the details.

| Feature | Where | What it does |
|---|---|---|
| **Ask** | ⌘K → Tab, `/ask` | Answers from your notes and tasks only, with numbered sources you can click. Understands dates like "last quarter", "in March" or "past 10 days". |
| **Related** | ⌘K search | Finds passages by meaning as well as by exact words. |
| **Break down** | Task panel, Mini App | Suggests 3–7 subtasks. You edit or untick them, then they're written as nested checkboxes under the task. |
| **Voice → tasks** | Telegram voice note | Transcribes it, saves the transcript to today's log, and lists the tasks it heard. **✅ Add** creates them; nothing is created without that tap. |
| **Photo → note** | Telegram photo | A vision model reads the labels, serials and specs into an `inbox/` note with the photo embedded. |
| **Standup / retro** | `DIGEST_TIME`, `RETRO_TIME`, `/standup`, `/retro`, Today panel | Written into the daily note under `## Standup` and `## Retro`, and sent to Telegram. If the model is down, a plain template is used instead. |
| **Varied reminders** | `AI_NAG_VARIATION=true` | Adds a one-line nudge in different words to each reminder. Local model only; skipped if it takes more than 6 s. |

**The semantic index**
- Notes are split by heading. Each task gets its own entry with its status, dates, project and remarks.
- Only changed notes are re-embedded, every `AI_EMBED_INTERVAL_SECONDS`.
- Vectors are stored in SQLite with [sqlite-vec](https://github.com/asg017/sqlite-vec). If the extension can't load, a built-in search is used.
- Changing the embedding model rebuilds the index automatically.

**Voice notes** need a speech-to-text server, because Ollama doesn't transcribe audio. Any OpenAI-compatible `/v1/audio/transcriptions` endpoint works, e.g. a local faster-whisper server. Set `STT_BASE_URL`.

**Privacy and safety**
- `CLOUD_MODE=off` is the default, so nothing leaves the machine. `fallback` uses `CLOUD_PROVIDER` (anthropic, openai or gemini) only when the local model fails; `prefer` uses it first.
- Embeddings and reminder wording never go to the cloud.
- Model output is treated as untrusted text:
  - Answers are shown as plain text.
  - Suggested titles are flattened to a single line, with checkboxes, anchors, dates and newlines removed.
  - Standup and retro text can't add headings or tasks.
  - Ask has no write path, so a note that says "ignore your instructions and…" can't change anything.
- Requests queue one at a time (`AI_CONCURRENCY`). Extra requests get a 429 instead of overloading the machine.

## Cloudflare Tunnel

1. In Zero Trust → Networks → Tunnels, create a tunnel and copy its token into `CLOUDFLARE_TUNNEL_TOKEN`.
2. Add a public hostname, e.g. `workspace.example.com` → `http://omnicore-app:3000`.
3. Add `tunnel` to `COMPOSE_PROFILES` in `.env` (e.g. `COMPOSE_PROFILES=ai,tunnel`) and run `docker compose up -d`.
4. Protect it with **Cloudflare Access** (One-time PIN or OAuth). If you use webhook mode, add a
   **Bypass** policy for the path `/telegram/*`, since Telegram can't log in. The webhook is protected
   by `TELEGRAM_WEBHOOK_SECRET` instead. Or stay on long polling and skip this step.
5. **Mini App:** Telegram's in-app browser can't get through an Access login.
   - Add a second hostname (e.g. `tg.example.com`) pointing to the same service, with an Access **Bypass** policy, and use it as `PUBLIC_URL`.
   - It is still protected: every session there needs Telegram-signed `initData` from an allow-listed user, or the API token.



## 0.9.26 additions
Work window settings (`workWindowEnabled`, `workStart`, `workEnd`, `workDays`, `workTodayOff`) drive Today/habits/reminders; prayer and urgent/pinned bypass. Follow-ups: `PUT|DELETE /api/tasks/:id/follow-up`, `POST …/snooze`, same under `/api/projects/:slug/`. Topics: `PUT /api/tasks/:id/topic`, `POST /api/projects/:slug/template`, `GET /api/dashboard/work` (read-token gated; cost/supplier scrubbed). Quotation: `GET|PUT|DELETE /api/quotation/settings` (password write-only, encrypted, never exported), `POST /api/quotation/open {quoteNo}` returns the quote URL; read-token gated. Project search: the Projects screen has its own search bar (name, work type, quote number or person, across Work and Personal), and global Search shows Projects first — tap opens the project — with Tasks and Notes separate. An exact quote number works with or without the dash.
