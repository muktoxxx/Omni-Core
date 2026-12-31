# Changelog

## [0.9.29] — 2026-12-31 · Work dashboard gets its own screen
- **Work dashboard:** now its own screen (Projects tab → Work
  dashboard), not a panel inside Projects. Its numbers are buttons —
  tap Waiting, Blocked, Stale, Overdue, Follow-ups due or Cost total
  and the list below filters to those projects; tap again to show all.
- **Project summary:** the Remaining / Done / Inquiries / Updates
  numbers are tappable and jump to that section, and summary counts,
  status filters, actions and follow-up editing are labelled apart.
- **Quote chips:** long quote lists collapse to three chips with a
  "+N more" toggle, on the dashboard and in Project info.

## [0.9.28] — 2026-12-31 · Multiple quote numbers per project
- **Quote No lists and ranges:** a project can carry several quotes —
  write them as a list (AJ-57276, AJ-57277) or a range
  (AJ-57117 to AJ-57121). Every quote gets its own tappable link in
  Project info and on the work dashboard, project search and global
  search find the project by any of its quote numbers, and the
  project summary lists them all.

## [0.9.27] — 2026-12-31 · Dependency security update
- Updated the file-matching libraries used for static file serving
  (glob and minimatch) to patched releases, clearing the advisories
  published on 2026-12-31. No behaviour change.

## [0.9.26] — 2026-12-31 · Work hours, project summary and follow-ups
- **Work / Personal windows:** set work days and hours in Settings.
  Today, habits, Telegram and reminders show Work inside work hours
  and Personal outside; the other side is held, counted, and released
  when its window opens. Prayer and urgent/pinned items always show.
  A Work | Personal | All toggle peeks at the other side, and a
  today-off switch makes the whole day personal.
- **Project summary:** counts, every topic on one line with status
  label, last update, follow-up and stale highlight, a 30-day
  timeline, shareable summary text, standard-topic templates, topic
  cost/material/supplier and dependencies that unblock with a
  reminder when the topic they wait on is done.
- **Follow-ups:** per topic or project, weekly (an update resets the
  clock, so it skips) or on a set date (fires regardless), with
  add-update, snooze and done actions; overdue follow-ups join Today.
- **Work dashboard and contacts:** all work projects with stale,
  waiting, overdue, follow-up and cost totals; copy/share a contact
  or its .vcf card from Project info — people.
- **Project search:** a search bar on Projects filters Work and
  Personal by name, work type, quote number or person, and global
  search shows Projects first (tap opens the project), with Tasks
  and Notes in their own sections. An exact quote number finds its
  project even typed without the dash.
- **Quotation:** tap a Quote No to open that quote. Save the
  quotation sign-in once in Settings → Quotation; it is stored
  encrypted, never shown back and never exported, and the server
  signs in again when the session expires.

## [0.9.25] — 2026-12-29 · Remaining, Updates and Done on the project screen
- A project now reads in one order: **Remaining** (open topics and
  tasks, inquiries included), **Updates**, **Done**, **Ideas**, then
  **Visit reports**, with **Remaining N · Done M** counts at the top.
  Project info (work, location, people) stays below those sections.
- **Updates** is a running log for the whole project: add one from the
  box at the top of the section, newest first, each dated. Edit or
  delete an entry in place; editing keeps its original date. Updates
  live under `## Updates` in the project note, so they sync, export
  and show in Obsidian with the rest of the project. Updates on a
  single topic still live on that topic, unchanged.
- Ticking a topic done moves it to **Done** (collapsed by default)
  with its done date shown; unticking moves it back to Remaining.
  Ticking deletes nothing, and Done now holds every done topic,
  not just the latest few.

## [0.9.24] — 2026-12-28 · Moving and merging no longer lose your data
- **Standalone import/export** now carries everything: doing, blocked
  and cancelled tasks, inquiries with their contact details, subtasks,
  progress, remarks, people, locations, ideas, visit reports and free
  text you wrote in project notes. Exporting and re-importing returns
  the same data instead of quietly dropping parts of it.
- **Drive / snapshot sync merges field by field.** Edits on two devices
  combine instead of one overwriting the other when the devices sync in
  turn; an old snapshot can no longer undo a newer edit, and clearing a
  location, contact or setting on one device now stays cleared on the
  other. When both sides changed the same thing and neither is newer,
  your version stays live and the other is kept as a visible conflict
  copy. Sync one device, then the other — two devices uploading at the
  same moment can still overwrite each other.
- The Drive **snapshot** used for standalone sync is now labelled for
  what it is: it is **not encrypted** and includes contact phone
  numbers, exact locations and health. It is separate from the encrypted Drive backup.
- **Read-only API tokens** can no longer use exports or vault files, or
  read health or habit data, and structured phone numbers and exact
  location pins are hidden from them — they read tasks, notes and
  projects only. (A phone number typed freeform inside a note is
  scrubbed when it looks like a number; oddly formatted ones can still
  show, so keep numbers in contact fields.) Tokens can also be given an
  expiry (30 days, 90 days or 1 year) when you create them; existing
  tokens keep working, and an expiry can't be edited later — revoke and
  recreate to change one.

## [0.9.23] — 2026-12-28 · Section stays on the Projects screen
- A project no longer shows its Work/Personal section inside the
  project. The sections and the ⇄ move button stay on the Projects
  screen, where changing a project's section belongs.

## [0.9.22] — 2026-12-28 · Work type and Quote No in Project info
- **Project info — work** on a Work project now shows **Work type**
  and **Quote No**, editable in place. They are saved as `work_type:`
  and `quote_no:` in the project note.
- Existing `## Systems` / `## References` sections in a project note
  show as Work type / Quote No straight away; the first save moves
  them into the note frontmatter without losing the values. Personal
  projects don't show the work fields.

## [0.9.21] — 2026-12-28 · Personal and Work project sections
- **Projects** is now split into **Work** and **Personal** sections,
  each collapsible and drag-reorderable on its own. Existing projects
  sort themselves once by name: study and personal projects go to
  Personal; client/site and smart-home projects stay in Work. A
  project created without choosing a section (plan import, capture)
  is sorted by its name the same way.
- **New project** asks Work or Personal, defaulting to the section you
  tapped New in. Move a project later with the ⇄ button on its row,
  or from **Project info — section** inside the project.
- The section is saved as `area:` in the project note, so it travels
  with the vault. Inquiry and the quick-add project picker are
  grouped Work first, then Personal; a brand-new project created
  from quick-add lands in Work, and the preview chip says so before
  you save.

## [0.9.20] — 2026-12-27 · Back button stays after adding a task
- **Back** no longer disappears after you add a task inside a project:
  closing the add sheet restores the project's Back button and its
  "Add to …" main action underneath, on desktop, tablet and phone.

## [0.9.19] — 2026-12-27 · Save current location to a project
- **Project info — location** now has **Use current location**: it waits
  up to 15 seconds for the most accurate GPS fix (showing live accuracy
  in metres), then saves it as an exact Google Maps pin. If accuracy is
  worse than ±30 m, or the project already has a location, it asks
  before saving. Denied permission or GPS off saves nothing and says
  what to enable.

## [0.9.18] — 2026-12-26 · Project names with spaces in quick-add
- Project names with spaces now work in quick-add. For a project that
  already exists, type `#project/harbor view` and the whole name is
  taken as the project — the second word no longer becomes the task
  title. The hyphen and underscore forms (`#project/harbor-view`,
  `#project/harbor_view`) match the same project, suggestions keep
  showing while you type the spaced name, and the preview chip shows
  the full project name.
- A brand-new spaced project can be created from quick-add with quotes:
  `#project/"new site office"`. It is created with its full name, never
  silently shortened to one word.

## [0.9.17] — 2026-12-26 · Location belongs to the project
- Location is no longer a field on a person. Each project now has its
  own location in **Project info — location**: paste the maps share
  link once, then tap **Open in Maps** whenever you need to go there.
  Inquiry cards show the project location with a maps shortcut.
- Locations you already typed on people or inquiries move into the
  project's location automatically — nothing is lost; add the maps
  link when you have it.

All notable changes. Versions follow [semver](https://semver.org/); the release workflow uses the
section for a tag as the GitHub Release notes.

## [0.9.16] — 2026-12-26 · Contact details in project info
- People now live in **Project info** on each project screen (name,
  role — technician, engineer… — phone/WhatsApp, location), not inside
  each inquiry. Add them once per project; an inquiry just picks who to
  ask, and editing a person updates every inquiry that points at them.
- Contact details you already typed on inquiries move into the
  project's info automatically the first time you open Inquiry or the
  project. Inquiries without a project keep theirs until you put them
  in a project.

## [0.9.15] — 2026-12-26 · Inquiry + simpler navigation
- New Inquiry: things you need to check or ask about later, separate from
  tasks. Add one from the Add button (Task / Inquiry), or tick Inquiry on
  any task. Each inquiry can carry who to ask, their role (technician,
  engineer…), phone/WhatsApp, location, project, and a date/time for a
  meeting reminder. More → Inquiry shows every project's inquiries in
  one place, grouped by project, with call/WhatsApp shortcuts.
- Answer an inquiry with what you found; the record stays under
  "answered". From there, make it a task (the finding is kept as an
  update) or save it as a note.
- Simpler, more professional navigation: bottom bar is now Today ·
  Projects · Add · Notes · More. Upcoming, Agenda, Triage and Review
  live as tabs inside Today; Board and Map as tabs inside Notes; Voice
  is in the Add sheet; Habits, Focus and Notifications live in More.
  Nothing was removed — old links still open the same screens.

## [0.9.14] — 2026-12-25 · Neomorphism with contrast
- The neomorphic look gets its contrast back: a deeper base with cards
  lifted above it, stronger dual shadows, and darker secondary text in
  light mode (brighter in dark), so surfaces and labels read clearly
  instead of washing into the background. Same layout and accents.

## [0.9.13] — 2026-12-25 · Neomorphism look
- Whole app restyled neomorphic: one warm surface in light and dark,
  cards and buttons raised with soft dual shadows, inputs and the
  active tab carved in, pressed buttons sink. Same layout, same
  accent colours, larger corner radius.

## [0.9.12] — 2026-12-23 · Prayer marking works, reminders persist
- Marking a prayer (or Made up for qada) now fills instantly and stays:
  draggable lists were keeping stale row data, so taps looked ignored
  in the app and after using Prayed from the notification.
- Prayer reminders stay in the notification shade until you tap Prayed
  or Open, instead of being swipe-dismissed and lost.

## [0.9.11] — 2026-12-19 · Drag lists into your order
- Project tasks, the projects list, habits, ideas, task steps, board
  columns, Today groups (pinned, needs-attention and later), each
  Upcoming day, untimed Agenda items and Focus lists can be dragged by
  their grip handle into the order you want to finish them. Timed Agenda
  items and prayer times keep clock order. The order is saved and stays
  after refresh and server restart.
- Keyboard: focus a grip handle and use the arrow keys.

## [0.9.10] — 2026-12-18 · Notification actions work from the shade
- Prayer notifications now have a Prayed button that marks the prayer
  without opening the app. Tapping it late, even after midnight, still
  marks the day the reminder belonged to.
- Task Done and Snooze act in place from the notification shade
  instead of opening the app, and if an action cannot complete it
  opens the right screen instead of doing nothing.
- The evening unmarked-prayers reminder simply opens Habits.

## [0.9.9] — 2026-12-17 · Widget settings, one Add habit
- Widgets now open settings when you add them (long-press to
  reconfigure): background, accent color, text size, counts and
  next task on or off, and what tapping the widget opens. Each
  widget keeps its own settings, with a live preview.
- Habits had two Add habit buttons; now there is one.

## [0.9.8] — 2026-12-17 · Voice capture Understand fixed
- Tapping Stop or Understand while recording on Android now
  finishes listening and turns what you said into the preview,
  instead of doing nothing.
- Understand always responds: a preview, or a clear message
  saying what to do next. No more silent taps.

## [0.9.7] — 2026-12-17 · Complete standalone migration
- Importing from your server now brings habits (including prayer
  history and qada), health days and settings onto the device,
  not just projects, tasks and notes.
- Re-importing is safe: nothing duplicates, and changes you made
  on the device are not overwritten.
- The import result reports what arrived in each category.
  Keys and secrets never migrate.

## [0.9.6] — 2026-12-17 · Phone bottom navigation
- On phones, navigation moves to a bottom bar with icons:
  Today, Upcoming, a centre Add button, Notes and More.
- Everything else is organised in the More sheet under
  Plan, Knowledge and System, so nothing is lost.
- Tablet and desktop keep the sidebar exactly as before.

## [0.9.5] — 2026-12-17 · Design polish
- A calmer, more consistent design across phone, tablet and desktop:
  one type scale, aligned headings, and grouped screens that use the
  tablet width in two columns instead of stretching one column wide.
- Habits now opens on your habits, with templates and custom habits
  behind the Add habit button.
- Links and highlights use the right colours in every theme, touch
  targets are full-size on touch screens, and reduced-motion settings
  are respected throughout.

## [0.9.4] — 2026-12-17 · Home-screen widgets fixed
- The Today widget now adds to the home screen correctly and shows your
  next task, counts and upcoming tasks.
- Both widgets use the space properly on phones and tablets, keep their
  actions at the bottom, and say when they need the app opened to refresh
  instead of showing an empty card.

## [0.9.3] — 2026-12-17 · Text selection fix
- Selecting text in the Android app no longer shows a large logo panel
  over the keyboard, and the selection handles sit correctly at the
  edges of the selected text.

## [0.9.2] — 2026-12-17 · Update install fix
- Fixed the Android build so the verified in-app update install path
  ships again.

## [0.9.1] — 2026-12-17 · Standalone hardening
- Standalone sync is safer: edits sync correctly both ways, conflicting
  copies are kept as notes, deletions stay deleted, and a damaged local
  store is preserved for recovery instead of being wiped.
- Ink drawings and visit attachments are kept on the device and in
  backups. AI endpoint errors now say what actually went wrong.
- Dialogs no longer steal focus while typing, Escape closes only the
  top dialog, and colours meet contrast standards in every theme.
- App updates verify the download before installing, downloads never
  overwrite your last good copy, and Focus Shield survives a restart.

## [0.9.0] — 2026-12-17 · Standalone mode
- OmniCore can now run fully on your device, no server needed: tap
  "Use standalone on this device" on the sign-in screen. Tasks, notes,
  projects, habits (including prayer times), reminders, health, focus
  and capture all work offline.
- Import your existing server vault onto the device, then keep both in
  sync two ways — or sync through Google Drive's private app folder.
  If both sides changed the same thing, the other copy is kept and
  reported, never silently lost.
- Optional AI: point the app at any Ollama-compatible endpoint
  (Ollama, LM Studio, llama.cpp server). Quick-add works without AI.
  The server remains available for Telegram control whenever you want it.

## [0.8.41] — 2026-12-17 · Date, time and dropdown pickers
- Date and time fields now open a clean in-app calendar and time
  picker on every device, including tablets — no more distorted
  system dialogs.
- Dropdown lists stay a sensible width on large screens, with rows
  and checkmarks at their proper size.

## [0.8.40] — 2026-12-17 · Reliability and image publishing
- Server image publishing is more reliable, so new server versions are
  available for update promptly after each release.
- General reliability fixes across the app.

## [0.8.39] — 2026-12-16 · Full-app audit fixes
- Android: reminders no longer open system alarm settings, silent
  reminders stay quiet, and notifications show the OmniCore mark.
  Exports, calendar files, visit reports and the backup key file now
  actually save to Downloads in the app. Prayer "use my location"
  works, the back button closes dialogs first, and widgets show a
  proper preview without clipping.
- Easier tapping everywhere: task checkboxes and dialog close buttons
  have full-size touch targets, dialogs keep focus and lock background
  scrolling, searchable dropdowns stay open when the keyboard appears,
  and long error messages are no longer cut off in toasts.
- Notes render readably in light mode, long links wrap instead of
  overflowing, and the sign-in screen is cleaner in a browser.

## [0.8.38] — 2026-12-16 · Native dialog appearance
- Fixed the date and time pickers showing a stretched app logo behind
  the dialog. Pickers and other system dialogs now use a clean dialog
  surface in both light and dark mode.

## [0.8.37] — 2026-12-16 · Sign-in keyboard layout
- Fixed the sign-in card jumping to the top of the screen with a large
  empty area above the keyboard. The card now stays anchored in the
  visible area and scrolls naturally when space is tight.

## [0.8.36] — 2026-12-16 · Drive backup and restore times
- Settings → Encrypted backup (Google Drive) now shows the last backup
  and last restore times beside Disconnect, in local time as
  `HH:mm dd-MM-yy` ("never" until the first one). Both are persisted per
  user: the restore time is recorded when a Drive restore is staged and
  kept in a small record beside the database when the restore is applied
  on restart, so it stays correct even though applying a restore
  replaces the database with the backup's copy. Migration 0012.

## [0.8.35] — 2026-12-16 · Maintenance
- Release notes cleanup.

## [0.8.34] — 2026-12-16 · Android release build
- Android release builds are signed for consistent in-place updates.

## [0.8.33] — 2026-12-16 · Encrypted Google Drive backup
- Google Drive backup (Settings → Updates & system → Encrypted backup
  (Google Drive)): server-side OAuth (authorization code + PKCE, offline
  refresh token encrypted at rest) with only the `drive.appdata` scope, so
  OmniCore sees just its hidden app folder. Uploads the same per-user
  AES-256-GCM vault+DB archive as S3/Sia — Drive only sees ciphertext.
  List + restore (staged, applies on restart) and an opt-in automatic
  schedule (6h/12h/24h/7d; enabling stores the key re-wrapped under the
  server master secret, warned in UI/docs). Needs your OWN Google Cloud
  OAuth Web client entered in Settings or `.env` — nothing pre-configured;
  exact setup (project, Drive API, consent screen, Web client, redirect
  URI, optional Android client + debug/release SHA-1) in
  docs/GOOGLE_DRIVE_BACKUP.md. Works from web and Android (system browser).
  Callback is state-bound (encrypted, expiring, single-use); scoped tokens
  cannot manage backups; other users' files on a shared Google account are
  invisible. Migration 0011.

## [0.8.32] — 2026-12-16 · OpenQuran import + per-user encrypted S3/Sia backup
- OpenQuran → OmniCore: `POST /api/integrations/openquran/reading-events` (session,
  main token, or scoped full token) accepts queued reading events
  `{id, date, minutes, ayahs, pages}` as a single event, `{events:[…]}` or
  a bare array; idempotent by event id, logs to the Quran habit in its
  unit (pages/ayahs/minutes — minutes is a new Quran unit). Same JSON
  imports as a file in Settings → Notes & sync → OpenQuran. Format in
  docs/API.md.
- Encrypted backup to any S3-compatible endpoint, including a self-hosted
  Sia `s3d` gateway (the sia.storage app alone has no public S3 API — the
  Settings card says so plainly). Per user: own target credentials (secret
  encrypted at rest, never shown again) and own random 256-bit private
  key, shown once as a downloadable key file and stored only wrapped
  under that user's backup passphrase — no shared/global key, ready for
  more users later. Vault + database snapshot is AES-256-GCM encrypted
  before upload; test-connection probe; restore downloads + decrypts
  (passphrase or imported key file) into staging and applies on restart,
  keeping a pre-restore snapshot. LAN endpoints allowed with a warning
  (s3d normally lives there); cloud-metadata addresses blocked,
  redirects refused, restore confined to your own object prefix.

## [0.8.31] — 2026-12-16 · Project visit reports + Excel/PDF export
- Projects get a Visit reports section: date, site, who visited, purpose,
  comments (with voice typing), photos/files attached, and a follow-up that
  becomes a real task with a due date so it gets chased. Summary shows visit
  count, open follow-ups and last visit, filterable by site. Visits live
  under `## Visit reports` in the project note (Obsidian-visible), attachments
  in `vault/assets/visits/`.
- Android compile fix: HealthBridge used Jetpack unit getters that the
  platform Health Connect API does not have — now `Energy.getInCalories()`
  (kcal value), `Mass.getInGrams() / 1000`, and
  `OutcomeReceiver<…, HealthConnectException>` for `readRecords`.
- Export for boss or internal use as an Excel sheet (.xlsx, frozen header,
  filters) or PDF; internal adds follow-up status and attachment paths.
  Share sheet on phones, download elsewhere. No new dependency: the XLSX/PDF
  writers are in `apps/server/src/visit-export.ts`.

## [0.8.30] — 2026-12-16 · Android compile fix: Jetpack Credential Manager
- CredentialBridge used framework `android.credentials` password classes
  that are not public API, so the Android build failed to compile. It now
  uses Jetpack `androidx.credentials` (+ Play services provider below
  Android 14): Samsung Pass, Proton Pass, Norton, Google Password Manager
  and any other Credential Manager provider still show in the system
  picker, now on older Android too.

## [0.8.29] — 2026-12-16 · Health sync: Huawei band via Health Connect + Huawei import
- Settings → Health: connect Android Health Connect (14+) and OmniCore reads
  steps, active/total calories, workouts, sleep, heart rate, weight, water
  and distance for the last 14 days, auto-logging Exercise (minutes, or
  steps/kcal if the habit unit says so), Sleep and Water habits. Syncs on
  app open once granted; manual entries are never lowered.
- Huawei band: Huawei Health does not document direct Health Connect sync
  in most regions — use its data-sharing toggle where present (Me →
  Privacy management → Data sharing) or the Health Sync bridge app
  (Huawei Health → Health Connect). Direct Huawei Health Kit needs a
  Huawei developer account + scope approval, so it is not bundled.
- Huawei export import: unzip the Privacy Centre data copy and import a
  JSON file (motion path / daily summary) in Settings → Health.

## [0.8.28] — 2026-12-16 · Habit templates, prayer, plan format, password managers
- Habits: "Add a habit" now starts with templates — Prayer, Reading, Exercise,
  Language, Quran, Water, Sleep, Coding/study — with custom habits below.
  Each logs an amount per day against a target (pages, minutes, glasses,
  hours…) with +1/−1 and amount entry, today-vs-target bar and streaks.
  Reading tracks book name, total pages and progress %.
- Prayer habit: five daily prayers with times calculated on the server from
  your location (GPS, preset city, or manual coordinates; Umm al-Qura default,
  MWL/ISNA/Egypt/Karachi, Shafi'i/Hanafi Asr; Jumuah replaces Dhuhr on
  Fridays). Tap to mark each prayed; after Isha + 60 min unmarked prayers
  prompt in the app and by notification, then become qada — owed counts stay
  visible per prayer until you tap "Made up". Per-prayer reminder and silent
  toggles; the adhan sound is a generated tone (no recorded adhan) played in
  the open app, and the server sends browser/phone notifications at prayer
  time.
- Settings → Notes & sync → Import / Export: download the plan-format example
  and JSON Schema, or copy an AI prompt that generates a valid plan file.
  All three are generated from the plan schema in code, so new fields appear
  automatically. Plan files can now create templated habits
  (`habit.template` + `habit.config`).
- Password managers: sign-in now offers to save your username/password to
  whichever manager you use (Samsung Pass, Proton Pass, Norton, Google, …)
  via Android Credential Manager / the browser Credential Management API,
  with standard autofill hints and WebView autofill enabled as the fallback,
  plus a "Use saved password" button in the Android app.

## [0.8.27] — 2026-12-16 · Prototype-pollution guard
- JSON request bodies containing `__proto__`, `constructor` or `prototype`
  keys anywhere (nested included) are now rejected with 400 on every route,
  closing the CI security-suite failure where such payloads returned 201.

## [0.8.26] — 2026-12-16 · Login anchored above keyboard
- Sign-in card now sizes to the visible viewport (visualViewport) instead of
  100dvh, which does not shrink in Android WebView: the form no longer jumps
  up leaving a void below it when the keyboard opens on phone/tablet.

## [0.8.25] — 2026-12-16 · Faster everywhere, crisper icon
- Capture preview no longer waits out the full 90 s AI timeout on a slow
  local model: after `CAPTURE_AI_TIMEOUT_SECONDS` (25) the instant rule
  parser answers. Background embedding also yields while a chat call runs.
- First load is much lighter: Settings, Notes, Board, Map, Capture, the
  command palette and the ink editor load on first visit, vendor code is
  split into stable cached chunks, and the server now sends gzip/br.
- Polling eased (60 s, 30 s stale) so idle tabs stop hammering the server;
  Settings no longer polls at all.
- API clients sending DELETE/POST with an empty JSON body no longer get a
  400 — empty means `{}`.
- Android launcher uses the vector foreground (crisp at every size, plus a
  monochrome themed icon); web icons gained 16/48 favicons, a 180 px Apple
  touch icon and a monochrome notification badge, all cache-busted, and
  the service worker cache rolls to this version.
- Tablet: the sidebar becomes an icon rail below desktop width, and
  Board/Map/Notes get the full width. Default accent is now navy & brass
  (Blue is still in Settings).

## [0.8.24] — 2026-12-16 · Login layout on phone and tablet
- Sign-in card is centered and readable at phone, tablet, and desktop
  widths, scrolls above the on-screen keyboard, and follows the system
  dark/light theme before sign-in instead of defaulting to light.

## [0.8.23] — 2026-12-16 · Project ideas
- Projects get an Ideas section: capture ideas about the project or its
  topics (optional topic label), search them, pin the important ones,
  edit/delete, and convert an idea into a task in the same project.
- Ideas live as plain bullets under `## Ideas` in the project note, so
  Obsidian sees and can edit them; plain bullets typed there show up too.
- Android widgets redesigned in the navy/brass O4 brand: logo header,
  clear type hierarchy, no emoji, ghost secondary button, larger radii.
- Quick-add can't double-submit (double-tap duplicates), and the notes
  list gets a filter box.
- UX audit fixes: pinned tasks actually show on Today (they were counted
  but invisible), a "Next up" card surfaces today's next timed task,
  Upcoming can show 60 days (the whole CCNA plan), Board/Map no longer
  show two titles.

## [0.8.22] — 2026-12-16 · Update card shows the real latest version
- Settings → Server could say "a newer version is ready" and offer
  "Update server to <the version already running>": the updater helper
  (git/image check) saw the new release while the cached GitHub "latest"
  was still the running version, and the button labelled itself from the
  stale cache.
- A server check now refreshes the GitHub latest release together with
  the helper check, and /api/system refreshes a stale or disagreeing
  GitHub cache before answering, so Latest version is the real latest.
- The update button only names a target version that is actually newer
  than the running one.

## [0.8.21] — 2026-12-16 · Notification toast shows the new logo
- Browser notification toasts now carry a PNG O4 Check O icon/badge.
  Edge/Windows rejects SVG toast icons and fell back to the cached site
  favicon, so toasts still showed the old purple "O".
- PNG icons (192/512/maskable/favicon) are generated at web build time
  from the same geometry as icon.svg; manifest, favicon and apple-touch
  icon use them, with versioned URLs + service-worker cache bump so
  browsers drop the stale favicon.

## [0.8.20] — 2026-12-16 · Logo inside the app too
- The in-app logo (sidebar, login) is now the O4 Check O mark instead of the
  old purple "O" tile; only the launcher/PWA icons had been replaced.
- The violet accent is now the brand navy & brass palette (stored preference
  value unchanged, so existing installs pick it up automatically).

## [0.8.19] — 2026-12-16 · Browser notifications persist
- Web Push now sends with high urgency and a 24-hour TTL (was 1 hour, normal
  urgency): a browser closed or a push service batching delivery no longer
  loses the nag while Telegram keeps it. Per-task topic/tag means a newer
  nag replaces the queued older one.
- Notifications stay on screen until dismissed (`requireInteraction`) and
  re-alert on repeat nags (`renotify`), instead of flashing and vanishing.
- Dropped the SVG notification icon/badge, which Edge/Windows rendering
  rejects and can suppress the toast; the browser's site icon is used.

## [0.8.18] — 2026-12-16 · New OmniCore mark
- New logo (O4 Check O): an ivory O ring with a brass task tick on navy,
  replacing the purple letter tile. Applied to the web/PWA icon, favicon, manifest theme,
  Android adaptive launcher icon, splash/bootstrap artwork and home-screen
  widgets. Flat original geometry, no gradients.

## [0.8.17] — 2026-12-16 · Notifications page knows this device
- The Notifications page now detects this browser's real state (permission +
  live subscription) instead of always showing "Enable browser
  notifications" as the main button. When on, it shows "Browser
  notifications on" with Turn off; when blocked in browser settings it says
  so and re-checks automatically when you return to the tab.
- Opening the page re-saves this browser's subscription server-side, healing
  rotated endpoints and stale rows; the service worker re-subscribes on
  `pushsubscriptionchange`. Subscriptions made under an old VAPID key are
  replaced on Enable and pruned server-side on 401/403.
- The page warns when subscribed but the channel setting, pause, or quiet
  hours currently keep browser alerts silent.

## [0.8.16] — 2026-12-16 · Release image builds again
- Docker build no longer runs Node under QEMU arm64 emulation (which died
  with SIGILL, exit 132, in `npm ci`): the build stage runs natively on the
  build platform, runtime dependencies are installed for the target
  architecture, and the base image is Node 24 LTS.

## [0.8.15] — 2026-12-16 · Voice capture actually understands
- Fixed "used Voice, clicked Understand, nothing happened": recorder
  callbacks captured the empty transcript from when recording started, so
  the heard words were lost and Understand stayed disabled. The live
  transcript now fills the text box as you speak, Understand enables with
  voice/audio present, and errors show inline (not just a toast) with the
  specific cause: mic permission, no microphone, insecure page, blocked
  speech recognition, or no server transcriber.

## [0.8.14] — 2026-12-16 · Browser notifications actually nag
- Browser notifications now receive the same nags, booked-start prompts and
  focus check-ins as Telegram (respecting notification channels, quiet hours
  and pause), instead of only the test button. Works with no Telegram at all.
- VAPID keys are generated automatically on first start into
  `data/vapid.json` (0600) — no manual generator or `.env` step. Just tap
  Enable browser notifications on each device and allow permission.
  `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` in `.env` still win when set.

## [0.8.13] — 2026-12-16 · Username/password sign-in and scoped API tokens
- Sign in as yourself with a username and password (scrypt-hashed, salted,
  constant-time check, same throttling as token guessing). First setup asks
  for your current API token to prove the server is yours — an unauthenticated
  stranger cannot claim the account on an install that has a token. Changing
  your password signs out every other session.
- API token sign-in stays as a secondary option ("Use API token instead") for
  migration and Android connection restore. In the Android app, username/
  password login keeps a signed session token on the device, never the password.
- Settings → Account: change password, create named API tokens (read-only or
  full, shown once, stored hashed, list with last-used, revoke), and rotate
  the main API token. Read-only tokens can never write; scoped tokens cannot
  manage accounts or other tokens. Rotating the main token kills the old one
  and all sessions immediately; if `API_TOKEN` is set in `.env`, the app says
  plainly that it must be removed there or it returns on restart.

## [0.8.12] — 2026-12-16 · Error messages say what actually happened
- A task made only of tokens ("#project/personal") no longer fails with
  "Couldn't save it. Check the connection". The New task box validates
  inline ("Add a task title — #project/personal only sets the project")
  and disables Add until there is a real title.
- Central client error mapping (`apps/web/src/lib/errors.ts`): server
  validation/conflict messages are shown as-is, signed-out / refused /
  not-found / rate-limit / server errors get plain actionable words, and
  only a real network failure is described as a connection problem.
  Raw fetch/JSON exception text never reaches the UI; a non-JSON reply
  (proxy/login page) is named as such. A global unhandled-rejection
  toast means async handlers that forgot a catch no longer fail silently.
- Every server error body now carries a human `message` next to its
  machine `error` code (validation, 401/403/404/409/413/429/500, AI
  disabled, note conflict); Zod issues are humanized ("Text is required").
- Silent failures fixed across Daily/Habits/Notifications, Projects,
  Notes, Settings (backup, downloads, pause, plan import, vault sync)
  and Focus logging: they toast the real reason via the central mapper.

## [0.8.11] — 2026-12-16 · Normal text-selection handles
- Selecting text in inputs/notes showed giant teal handles and magnifier.
  Root cause: the NoActionBar theme set no colorAccent, so AppCompat's
  default teal tinted its oversized handle drawables in the WebView.
  Theme now sets the app accent and small own handle drawables (24dp);
  selection stays available in fields and note bodies, app chrome stays
  non-selectable.

## [0.8.10] — 2026-12-16 · Selection blob root fix, tablet and notes fixes
- Text selection is now off across the whole app UI, not just nav/buttons.
  Long-pressing a card still started Android WebView selection, whose
  handles/magnifier rendered as giant blobs covering the screen (the
  v0.8.2 fix only recoloured the highlight). Selection stays available in
  form fields, editable areas, code blocks, and note bodies, with a
  `selectstart`/`contextmenu` guard as a second line for WebViews that
  ignore `user-select: none`.
- Tablet layout no longer flips on resize: the sidebar breakpoint was
  768px on first render but 1000px in the resize listener, so 768-999px
  windows (tablets) changed layout when the window moved. One 768px
  breakpoint now, evaluated on mount.
- Note bodies are readable in light mode: the markdown renderer used a
  hard-coded pale colour (1.44:1 on light backgrounds); it uses the
  theme foreground token now.

## [0.8.9] — 2026-12-15 · Dependency and platform updates
- Docker image now builds/runs on Node 26 LTS (`node:26-trixie-slim`;
  Node 25 was end-of-life) and the updater helper on Alpine 3.25
  (3.20 was end-of-life). Minimum Node for local development is now 24,
  matching Capacitor CLI and react-router requirements.
- Android: AGP 9.5.3, Gradle 9.9.4, google-services 4.6.0,
  androidx.webkit 1.18.0, and `targetSdkVersion` (37) is now applied
  explicitly in the app module.
- npm dependencies updated within their declared ranges (fastify,
  ioredis, vite, lucide-react, tsx, @types/react,
  @fontsource-variable/inter, plus transitives). The deprecated
  `node-abort-controller` remains only as a transitive dependency of
  BullMQ; Redis stays on `redis:7-alpine` until the optional
  Redis/BullMQ scheduler path is tested against Redis 8.

## [0.8.8] — 2026-12-15 · Login restore after reinstall fixed
- Restore after uninstall/reinstall works: Android scoped storage hides the
  previous install's Downloads file from the reinstalled app, so the direct
  read found nothing, the fields stayed empty, and the error wrongly said
  "Found the backup but sign-in failed". Restore now opens the file picker
  to choose `omnicore-connection.json` in Downloads (picking grants access),
  fills the server and password fields visibly, and keeps them filled on
  failure so Sign in can be retried.
- Login/restore errors are specific: server unreachable at the address,
  saved password rejected, backup missing/unreadable/not picked, rate
  limited. Server addresses are normalized: bare home-network addresses
  (`192.168.x.x:3000`) get `http://`, bare domains get `https://`, trailing
  slashes trimmed.
- Connection backup writes replace the previous Downloads copy instead of
  piling up duplicates, and restore reads the newest copy.

## [0.8.7] — 2026-12-15 · Settings organized, sidebar fixed, task ink, clear update status
- Tablet sidebar no longer repeats: the app shell is fixed-height with its own
  scrolling content area, and nav is grouped Main / Daily / Workspace with
  Settings and Help pinned at the bottom.
- Settings is organized into section tabs (You & your time, Reminders, Daily
  summaries, Focus, Look, Notes & sync, Updates & system): one section at a
  time, no unbalanced columns or empty gaps.
- Notes explains itself: projects and daily notes are notes in folders,
  Obsidian notes arrive via vault sync, Edit changes text, Draw sketches.
- Draw now works on an individual task too: the sketch embeds under that
  task's line in its note, so Obsidian shows it with the task.
- Android app update card shows Installed app version (from the APK itself),
  Latest available, and one Status line. Installed equals latest means
  "Up to date" with no signature-mismatch warning; mismatch only appears
  when a downloaded newer APK really is signed differently. Changelog notes
  render as clean lines, no raw markdown.

## [0.8.6] — 2026-12-15 · Settings save from the Android app fixed
- CORS now allows PUT/PATCH/DELETE: `@fastify/cors` defaulted to GET,HEAD,POST, so the
  Android app's settings save (PUT /api/settings) and vault-sync upload failed their
  preflight and looked like "couldn't connect to server" while everything else loaded.
  Applies after the server is updated to this version.
- Settings save network error now says what to do: update the server if the app
  otherwise loads, check it's running if nothing loads.

## [0.8.5] — 2026-12-15 · Settings updates, segregated
- Settings → Updates split into Android app, Server, Changelog, Status, Backups cards.
- One dynamic button per update section: check, download with progress, install,
  install; server check, update, updating/restarting, up to date, retry.
- Changelog collapsed by default; latest release notes expand inline, history on GitHub.

## [0.8.4] — 2026-12-15 · Plan import, CCNA plan, ink notes
- Plan import (Settings): preview/idempotent JSON plans; bundled CCNA example.
- Stylus ink notes: pressure/tilt canvas, palm rejection, PNG+strokes in vault.
- Vault sync: SAF Obsidian folder (SD/internal) two-way hash sync, conflict copies, no auto-delete.
- Custom dropdowns replace native selects; name autosave + clearer save errors.

## [0.8.3] — 2026-12-15 · In-app Android updates, login backup

### Added
- **Android updates download inside the app** (Settings → App & updates): progress bar, no browser, then the system installer asks you to confirm. The app verifies the update package before installation and guides the user through any required steps. Downloaded APKs are deleted on next launch.
- **Login survives updates and reinstalls.** Server address + password are mirrored to native storage and restored if WebView storage is lost; "Back up login to Downloads" / "Restore login from Downloads" (`omnicore-connection.json`, contains your password) covers uninstall-then-install.

## [0.8.2] — 2026-12-15 · Updater compose fix, text-selection fix

### Fixed
- **Settings → Update no longer dies with "backup failed" and a `docker --help` dump.** That log meant `docker compose` was unusable inside the updater helper (plugin discovery depended on the host home mounted read-only at `/host-home`). The helper and `scripts/update.sh` now give docker a writable `DOCKER_CONFIG` (host config/plugins linked in), probe compose once and fall back to standalone `docker-compose`, and fail before touching anything with a clear message plus the one-time helper-rebuild command when neither exists. Database backup, stop and restore now go through plain `docker exec/stop/run` on the app container, so they do not depend on compose at all. Note: a server whose checkout predates this fix must `git pull` once (or rebuild the helper) before the in-app Update can use it, because the backup step runs from the old checkout.
- **Android text selection no longer covers the screen with giant accent-coloured blobs.** Selection now uses a solid theme tint with readable text (was a translucent `color-mix` accent that WebView turned into oversized handles/magnifier), the native theme sets a sane selection highlight colour in light and dark, WebView text zoom is pinned, and nav/buttons are not selectable while content, inputs and logs still are.

## [0.8.1] — 2026-12-15 · Android status bar, tablet layout, bug fixes

### Fixed
- **Android status bar is readable again.** The app drew under the status/nav bars with white icons on the light background. Content is now padded by the system-bar insets (keyboard included), the bar area matches the app background, and icon contrast follows the in-app theme (dark icons in light theme, light in dark), including on cold start.
- **Tablet/desktop layout.** Sidebar layout now starts at tablet width (768px) instead of 1000px, the sidebar nav scrolls with a pinned footer instead of being cut off, content uses a wider column, Settings sections sit in two columns on wide screens, and the phone tab bar no longer vanishes on secondary screens like Settings.
- **Booked starts:** re-booking the same start time re-arms its prompt (it silently never fired); past start times are rejected; editing a parked task's session length no longer drops its review date; dropping a task cancels its pending prompt.
- **Focus Top 3:** tapping a task no longer completes it and makes it vanish. The circle is now a rank number, each row has a labelled Start button, and the focusing task stays in the list highlighted. Done circles elsewhere now offer Undo.
- **Focus/scroll bank:** check-in earns scroll minutes for time actually spent (instant check-in no longer mints the full session), one active session per task, finished tasks can't start sessions, and the Focus screen timer now logs completed sessions.
- **Later/debt:** an invalid later choice no longer records snooze debt before being rejected; park review dates must be real dates.
- **Shield sync** no longer wedges past 200 attempts or on long titles (chunked, truncated, kept on-phone if sync fails). Shield "today" counts use your local day, not UTC.
- **Telegram prompts:** one blocked chat no longer makes everyone else get re-prompted every minute; prompt ticks can't overlap.
- **Updater:** host `scripts/update.sh` now parses `.env` inline comments (the shipped `PORT=3000  # …` broke every host run); backups are attempted whenever a database exists even if health checks fail; image-mode rebuild rollback uses the previous image instead of redeploying the same one and restoring the DB; being ahead of upstream with a stale running app now rebuilds; explicit `--ref` to an older tag works.
- **Coolify:** all settings pass through from Coolify environment variables, `API_TOKEN` is enforced as required, and empty pass-through values mean "app default" instead of invalid/disabled.
- Sheets/modals scroll within the viewport with safe-area padding; the update banner and primary button no longer overlap the gesture bar.

- **Updater no longer gets stuck on "already up to date" while the old build is still running.** `scripts/update.sh` now checks the running app, not just the checkout/image: if the checkout (or pulled image) is current but `/health` answers with a different commit, no commit, or not at all, **Check for updates** reports a rebuild is available and **Update now** backs up the database first, then rebuilds/recreates the app from the current checkout/image and waits for it to answer with that commit.

## [0.8.0] — 2026-12-15 · Anti-procrastination pack: booked starts, no naked later, phone Focus Shield

- **Anti-procrastination pack ("phone + later")**: booked start times with session length (5/10/25/50) and if-then triggers ("After Fajr…"), separate from due dates; "Starting now?" prompts on Telegram with Start / Shrink / Reschedule and escalation for ignored prompts (quiet hours respected); no naked later — deferring requires a reason plus an exact new start, a 2-minute first step started now, parking with a review date, or dropping it, in the app and Telegram; snooze debt counted per task with a forced decision at the configured threshold; Start now gives a deterministic <2-minute first step (no AI needed) and begins a focus session; end-of-session check-in (done/partial/stuck + stop note) earns scroll minutes; tomorrow preview in Daily review (booked starts, deferral debt, parked reviews, shield attempts); Settings → Focus & anti-procrastination. **Phone Focus Shield** (Android): pick distracting apps, a pause screen (task, breathing countdown, Back to task / Open anyway) appears before them during focus sessions, earned scroll minutes buy 5-minute passes, no earned minutes means a longer wait + typed intention, optional hard mode with typed-phrase emergency exit, attempt log synced to your server. Package names only, on-device detection, calls/messages/Settings never blocked — see `docs/FOCUS_SHIELD.md` for permission setup and limits. Migration `0006_anti_procrastination.sql` (app state only; tasks stay in the vault). Old snooze actions/API remain for compatibility; new flows don't offer vague snooze.

- **Deploy**: dedicated `docker-compose.coolify.yml` for Coolify (named volumes, no published host port, `API_TOKEN` required, no updater helper); `TRUST_PROXY` is now env-driven and defaults to **false** in the stock compose file — set `TRUST_PROXY=true` in `.env` only behind Cloudflare Tunnel/quicktunnel or another proxy you control (existing tunnel installs: add it, or client IPs/auth throttling will see only the tunnel); `scripts/install.sh` checks Docker daemon/port conflicts and respects `OMNICORE_IMAGE` (pull + `--no-build`); `.env.example` documents the VM/Coolify settings; docs corrected (public repo, GHCR `:edge` until the first `vX.Y.Z` tag — no `:latest` yet).

- **Security**: fastify updated to 5.12.9, @fastify/static to 10.1.12, glob to 14.0.9, and other production dependencies refreshed within their declared ranges (advisories published Nov–Dec 2026); Telegram bot now uses Node's native fetch instead of node-fetch (CVE-2026-146588, no fixed release); a distributed password-guessing attack can no longer lock the owner out — existing sessions and logins from recently-used networks keep working while fresh-IP guessing stays throttled.

## [0.7.0] — 2026-12-12 · Voice capture, notifications, widgets, daily use

- **Voice & quick add**: record or type in English/Arabic (mixed works); tasks, reminders, projects, notes and log entries are extracted with dates, times, priority, project, tags and recurrence, shown as an editable preview, and applied only on tap. Works with no keys and `AI_PROVIDER=none` (on-device speech + built-in parser); optional Whisper API (`STT_BASE_URL`/`STT_API_KEY`/`STT_MODEL`) or local command (`STT_COMMAND`) transcribes uploads; the AI model is used when configured, always validated, always with parser fallback. Original transcript + recording kept in the vault.
- **Notifications**: Android local notifications with Done/Snooze actions, optional Web Push (`VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`/`VAPID_SUBJECT`), in-app center (overdue/due/upcoming/history), lead-time + channel settings, test button. Telegram unchanged.
- **Android**: Today and Quick-add home-screen widgets, app shortcuts, share target, `omnicore://` deep links, on-device speech recognition.
- **Daily use**: agenda week view, focus top-3 + timer, overdue triage, daily review, habit streaks, offline write queue, JSON export, PWA service worker (offline shell + push + update prompt).
- **Updates**: GitHub release check defaults to `muktoxxx/Omni-Core` (empty `UPDATE_CHECK_REPO` = off), manual check, release notes, APK download prompt, Docker instructions; version tags attach the APK to the GitHub Release.
- Calendar (.ics) export, Capacitor Android shell, PWA manifest, CI hardening, and validation fixes from the daily-use branch are included.


- **Lists become separate tasks.** Type or paste `1. Buy milk 2. Call ISP`, `1 milk 2 eggs`, `1.milk 2.eggs`, a bulleted list, or one task per line, and each item is its own task instead of one long task. Each keeps its own `@date`, `!priority` and `#tags`. Works in the web app and Mini App (a preview shows "Adds 3 separate tasks" before saving; Undo removes all of them), with `+ …` and `/todo …` in Telegram, and in the ➕ New task card (its date, time, priority and project fill in what an item didn't say). A `…:` header line is dropped. Numbers must run 1, 2, 3, so "Buy 2 apples" or "1 hour meeting" stay one task. API: `POST /api/tasks/many`; `/api/parse` returns `items`.
- **Update button in Settings → App & updates.** **Check for updates** and **Update now** (asks first), with progress, the result and "Show details" (the update log). It runs `scripts/update.sh` for you (backup first, health check, automatic rollback) through a small optional helper container: add `updater` to `COMPOSE_PROFILES` in `.env`, then `docker compose up -d` once. Without it, Settings shows the command as before and says how to turn the button on. The helper uses the Docker socket (so it controls Docker on that machine) and your home folder read-only (for git's SSH key or credentials); it works as the checkout's owner so `git pull` keeps working for you.
- For contributors and AI assistants:
  - `npm run verify` builds, runs every suite and checks the repo for stray files, then writes a PASS/FAIL report. `--browser` adds the click-through walkthrough; `--docker` builds the image and checks it starts.
  - `git push` runs `verify:quick` first (`.githooks/pre-push`, installed by `npm ci`).
  - Antigravity/Gemini rules (`GEMINI.md`, `.agents/rules/`) and workflows (`.agents/workflows/`).
  - `docs/HANDOFF.md`: the current state, what's verified, what's next.
- `*.zip` is ignored by git.

## [0.6.0] — 2026-11-13 · One app, settings, delete, plain words

**In short:** the web app and the Telegram Mini App are now the same app, in one calm "Paper" design, with everyday words and explanations built in. You can change reminders, quiet hours, summaries, time zone and the look from a **Settings** page instead of `.env`, delete things with **Undo**, and the Telegram bot works with buttons instead of commands. Deploying is now `cp .env.example .env` → `docker compose up -d`.

This release also includes everything from 0.5.1–0.5.3 (listed below), so it's the one to install if you're on 0.5.0.

### Highlights
- **One app, one look.** Same screens and words on the web and in Telegram: a sidebar on a computer, tabs (Today · Upcoming · Projects · More) on a phone and in Telegram. Light by default, a matching dark theme, four accent colours.
- **Settings page.**
  - You & your time: name, time zone, week start, weekend days, clock.
  - Reminders: **pause all** (1 hour / until tomorrow / a week), default time, how often (not started / partly done / after an update), quiet hours, what "Tomorrow" means.
  - Daily summaries: morning and evening on/off and times.
  - Look: theme, accent, start screen.
  - App & updates: version and the update command, Telegram/Mini App/AI status, **Back up now**.
  - Saved in the database, overriding `.env`. Settings read at start-up show "waiting for a restart"; **Apply now** restarts the app (≈5 s in Docker).
- **Delete with Undo**: tasks (with their steps), projects (keep or delete their tasks) and notes (moved to the vault's `.trash/`, never erased). In Telegram too: 🌗 Partly done → 🗑 Delete task → confirm → ↩️ Undo.
- **Plain words**: Someday · To do · Doing · Waiting · Done, *Update* (was "remark"), *Partly done*, *Later*, *Needs you now*. Each task says in one sentence what its reminders will do next; (?) buttons explain things in place.
- **Welcome guide** on first visit and a **Help & guide** page: how it works, what the words mean, where things are, and how reminders work, with your own settings.
- **One task screen** for web and Telegram: rename; date, time and priority; steps (or AI break-down); updates; reminder history; the file it lives in.
- **Telegram is button-driven** (0.5.2): a keyboard under the message box (📋 Today · ➕ New task · 📁 Projects · ☰ Menu); a new-task card where you tap date, time, priority and project; create and open projects from Telegram. Buttons renamed to 🌗 Partly done · 💬 Update · ⏱ In 1 hour · 🌅 Tomorrow · 🔕 Quiet today.
- **New task suggests as you type** (0.5.3): `@` dates, `!` priority, `#` projects and tags, numbers → times, `every` → repeats, plus one-tap chips.

### Fixed
- **Updates (remarks) in Telegram** were only saved if you used Telegram's swipe-to-reply; now the next message after 💬 Update is saved. In the app, updates have a visible Save button.
- An invalid `PUBLIC_URL` (e.g. missing `https://`) stopped the app; it's now fixed up or ignored with a warning (0.5.2).
- Building from a working copy could skip compiling (`*.tsbuildinfo` now in `.dockerignore`); `update.sh` treats a closed prompt as "no" (0.5.1).

### Deploying & upgrading
- **New install:** `git clone …` → `cp .env.example .env` → fill in what you want → `docker compose up -d` → `cat data/api-token` for the web password (0.5.1).
- **Extras from `.env`:** `COMPOSE_PROFILES=ai,tunnel` (also `quicktunnel`, `redis`). The app finds the bundled Ollama/Redis itself, downloads missing AI models, creates its folders with the right owner, and makes a password if `API_TOKEN` is empty.
- **`quicktunnel`** (0.5.2): an instant `https://….trycloudflare.com` address for the Mini App, no Cloudflare account; the bot sends you the link. `LISTEN=0.0.0.0` opens the web app to your home network.
- **From 0.5.0:** `scripts/update.sh` (or `git pull && docker compose up -d --build`). The database migration (`0004_settings`) runs by itself. Your `.env` keeps working; `.env.example` is now much shorter, and every setting is listed in `docs/CONFIGURATION.md`. Settings you change in the app override `.env`.

### For developers
- Web: `apps/web/src/app/` holds the shared screens; `usePrimary` / `useBack` map to Telegram's native buttons in the Mini App. The old separate web/Mini App screens are gone. UI rules are in `AGENTS.md`.
- API:
  - `GET /api/prefs`
  - `GET/PUT /api/settings`, `POST /api/settings/restart`
  - `POST /api/reminders/pause`
  - `GET /api/system`
  - `POST /api/backup`
  - `DELETE /api/tasks/:id`, `DELETE /api/projects/:slug?keepTasks=`, `DELETE /api/notes/:id`
  - `POST /api/undo`
  - `GET/POST /api/projects/:slug` / `/api/projects`
  - `GET /api/suggest`
- Tests: core 98 · server 71 · E2E 56 · security 26 · AI 25, plus the browser walkthrough `demo/peek-app.mjs` (23 checks, web + Mini App). Details in `TESTING.md`.

## [0.5.3] — 2026-11-12 · Mini App: Paper look, suggestions, projects

- **Matches mockup B (Paper)**: its own palette instead of Telegram's theme colours. Light by default, with a matching "Paper night"; the ☀️ button cycles light → night → follow Telegram, and the choice is remembered. Telegram's header, background and main button are painted to match.
- **New task suggests as you type**: `@` dates (plus a date picker), `!` priorities, `#` your projects and tags (or a new project), numbers → times (`9` → 09:00 / 21:00), `every` → repeats. Chips under the box (Date · Time · Priority · Project · Repeat) start each one with a tap. A live "Saved as" line shows how it will be read.
- **Projects**: open one to see open and done tasks, add to it ("Add to <project>"), and create new projects from the Projects tab.
- API: `GET /api/projects/:slug`, `POST /api/projects`, `GET /api/suggest`. Tasks added to a project that has its own note go into that note.
- Walkthrough test `demo/peek-tg2.mjs` (14 checks) and screenshots in `docs/screenshots/ui/miniapp-*.png`.

## [0.5.2] — 2026-11-12 · Buttons everywhere, quick tunnel

- **Telegram is button-driven.**
  - `/start` shows a keyboard under the message box (📋 Today · ➕ New task · 📁 Projects · ☰ Menu) and a menu with today's status.
  - **➕ New task** asks for the title, then shows a card: tap the date, time, priority and project, then ✅ Save. Typed shortcuts (`!p1 @tomorrow 18:00`) prefill the card.
  - **Projects** can be created from Telegram (`projects/<name>.md`), from the menu, the task card, `/project <name>` or a lone `#project/name` message. A project's screen lists its open tasks (tap = done) and has ➕ Add task.
  - 🔍 Search, 🤖 Ask and 🌅 Standup from the menu. New `/menu` and `/new` commands; a shorter `/help`.
- **`quicktunnel` extra:** a free `https://….trycloudflare.com` address without a Cloudflare account. The app picks it up, sets the Mini App button and sends you the link (again whenever it changes).
- **`LISTEN=0.0.0.0`** opens the web app to your local network.
- Core: `TaskService.createProject()`.

## [0.5.1] — 2026-11-12 · One-step deploy

- **Deploy is now `cp .env.example .env` → `docker compose up -d`.** No install script, flags or host setup needed.
  - Extras switch on from `.env`: `COMPOSE_PROFILES=ai,tunnel` (also `redis`). The app finds the bundled Ollama/Redis by itself; with no model server configured, AI is quietly off.
  - With Ollama, missing models download on first start (`AI_AUTO_PULL`, default on).
  - No `API_TOKEN`? A random password is created in `data/api-token` (0600, never logged).
  - The app creates `data/` and `vault/`, gives them to `PUID`/`PGID` or the owner of `vault/`, and drops root. Backups run via `docker compose exec` are no longer root-owned.
  - `.env.example` is now short: just the settings you'd change. The full list is in docs/CONFIGURATION.md.
- `scripts/install.sh` is now an optional shortcut for the same steps.
- Fixes:
  - `.dockerignore` excludes `*.tsbuildinfo`, so building from a working copy no longer skips compiling;
  - `update.sh` treats a closed stdin at its prompt as "no" instead of failing.

## [0.5.0] — 2026-11-12 · Deploy, updates, handoff

- **Install and update scripts.**
  - `scripts/install.sh`: first-run setup.
  - `scripts/update.sh`: shows the changes, backs up the DB, updates (docker / image / node mode), checks health, and rolls back automatically, including the DB if migrations ran. Also `--check`, `--ref`, `--rollback`.
- **Backups**: `backup.js` takes online SQLite snapshots, can list and restore them (with an integrity check), and keeps the newest 20.
- **Version**: shown in `/health` (local callers only) and `/api/version`. An optional GitHub release check (`UPDATE_CHECK_REPO`) shows "Update available" in the app and sends a one-time Telegram message.
- **GitHub Actions**: CI runs all suites and a Docker smoke test. Tags publish multi-arch images to GHCR and create a GitHub Release.
- **Docker**:
  - The container runs as a non-root user (`PUID`/`PGID`) and has a healthcheck.
  - Redis is now an opt-in `redis` profile; the built-in scheduler is the default.
- **Docs**: AGENTS.md, ARCHITECTURE, PROGRESS, ROADMAP, DECISIONS, DEPLOY, a generated CONFIGURATION reference, GUIDE and API.
- **Fixes**: `.gitignore` no longer hides `packages/core/src/vault/`; `update.sh` tolerates moved tags.

## [0.4.0] — 2026-11-12 · Local AI

- Ask your notes (RAG with sources and date ranges), related search in ⌘K, task breakdown, voice note → tasks (confirm to add), photo → note, morning standup and evening retro, varied reminder wording.
- Ollama or any OpenAI-compatible server locally; Anthropic/OpenAI/Gemini only with `CLOUD_MODE`.
- sqlite-vec semantic index with a JS fallback; it re-embeds only changed notes and backs off while the model is down.
- AI features are shown only when the model server answers.

## [0.3.0] — 2026-11-12 · Web app and Telegram Mini App

- Web app: Today, task drawer, Upcoming, Inbox, Board (drag and drop), Notes (tree, editor, backlinks, conflict-safe save), Graph, ⌘K, quick-add with live parsing.
- Telegram Mini App: Today, Upcoming, Projects, task detail and actions, add; follows the Telegram theme.
- Signed session cookies, a CSRF header, Telegram `initData` sign-in, and a strict CSP.

## [0.2.0] — 2026-11-11 · Telegram and the nag engine

- Telegram bot: `/todo`, `/note`, `/today`, `/project`, `/search`, `/log`, capture of photos, voice and files, and inline action buttons.
- The nag engine (overdue / partial / remark) with escalation, snooze, quiet hours, and p1 / rollover acceleration.
- Cloudflare Tunnel compose profile; webhook mode.

## [0.1.0] — 2026-11-11 · Data engine

- Markdown vault ⇄ SQLite sync with block anchors, exact-line write-back, the watcher, the midnight rollover, recurrence, and Obsidian Tasks syntax.
