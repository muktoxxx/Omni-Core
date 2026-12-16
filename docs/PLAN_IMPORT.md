# Plan import

Import a whole plan — a project, dated tasks with booked start times, a habit,
a weekly goal and notes — from one JSON file, instead of typing tasks one by one.

**In the app:** Settings → Notes & sync → *Import / Export* → choose the `.json` file.
That section also downloads a generated **example plan** and **JSON Schema**, and copies an
**AI prompt** you can paste into any AI chat to generate a plan file — all three are generated
from the plan schema in code, so they always match what import accepts. You get a
preview (what is new, what already exists) and nothing is written until you tap
**Add … tasks**.

**Re-importing is safe.** A task is skipped when a task with the same title
already exists in the same project, an existing habit/note is left alone, and
edits you made after the first import are never overwritten. Booked start times
that are already in the past at import time are skipped (the task is still
added) and reported in the result.

## Format (`omnicore-plan`, version 1)

```json
{
  "kind": "omnicore-plan",
  "version": 1,
  "name": "CCNA in 32 study days",
  "description": "Optional, shown nowhere yet — for humans reading the file.",
  "timezone": "Asia/Riyadh",
  "project": { "name": "CCNA 200-301" },
  "weeklyGoal": { "label": "CCNA lessons finished", "target": 12, "unit": "lessons/week" },
  "habit": { "name": "CCNA study / Anki" },
  "tasks": [
    {
      "title": "CCNA Day 1: Network Devices + lab",
      "dueDate": "2026-12-16",
      "dueTime": "21:30",
      "priority": 2,
      "tags": ["ccna", "lesson"],
      "bookedStart": {
        "date": "2026-12-16",
        "time": "19:00",
        "timezone": "Asia/Riyadh",
        "sessionMinutes": 50,
        "trigger": "After dinner, phone on Focus Shield",
        "firstStep": "Open the Day 1 video and Packet Tracer"
      },
      "note": "Note template stored as the task's first update…"
    }
  ],
  "notes": [
    { "title": "CCNA plan — how this works", "content": "# How this works\n…" }
  ]
}
```

Field rules:

| Field | Notes |
|---|---|
| `kind` / `version` | Must be `"omnicore-plan"` / `1`. |
| `timezone` | IANA name. Default for booked starts; each `bookedStart` may override it. Falls back to the server `TIMEZONE`. |
| `project.name` | Created as `projects/<slug>.md` if missing; tasks land in that note. A task may set its own `project` name to go elsewhere. |
| `weeklyGoal` | Stored per project (`planWeeklyGoal:<slug>` in the settings table). There is no weekly-goal screen yet — put the target in a weekly-review task/note too if you want to see it. |
| `habit.name` | Created if no habit with that name exists. |
| `habit.template` / `habit.config` | Optional template (`prayer`, `reading`, `exercise`, `language`, `quran`, `water`, `sleep`, `coding`) and its settings (e.g. `dailyTarget`, `bookName`/`totalPages`, prayer `lat`/`lng`/`method`/`asrSchool`). The downloaded example shows a prayer habit; the schema lists every config field. |
| `tasks[].title` | Plain text. No `#tags`, `!p1`, `📅` etc. inside the title — use the fields (titles become Markdown task lines, where those tokens mean metadata). Duplicate title+project inside one file is rejected. |
| `tasks[].dueDate` / `dueTime` | `YYYY-MM-DD` / `HH:mm`, real calendar values. |
| `tasks[].priority` | 1 (highest) – 4. |
| `tasks[].tags` | Letters, numbers, `_`, `/`, `-`. |
| `tasks[].bookedStart.sessionMinutes` | One of 5, 10, 25, 50 (the focus-session lengths). |
| `tasks[].note` | Stored as the task's first update (remark), e.g. a note template. |
| `notes[]` | Created under `inbox/<slug>.md`; skipped if that file already exists. |
| Limits | ≤ 500 tasks, ≤ 50 notes, ≤ 2 MB file. Unknown fields are rejected so typos fail loudly. |

API (same auth as everything else): `POST /api/plan/preview` and
`POST /api/plan/import`, body = the plan JSON itself.

## Making your own plan

Anything that can write JSON can generate a plan: a script, a spreadsheet
export, or an AI chat ("write an omnicore-plan v1 JSON file, 2 tasks a day,
Fridays off, booked start 19:00 Asia/Riyadh…"). Edit dates/times in the file
before importing if the schedule does not fit — after import, edit tasks in
the app as usual.

## Notes, Obsidian and the SD card

OmniCore's vault is plain Markdown, so the same folder can be an Obsidian
vault. The vault lives on the server (the VM): check `VAULT_PATH` in `.env`
(in Docker it is `/vault`, bind-mounted from the compose file — confirm that
mount points at the folder you think it does before syncing anything).

To also keep it on a phone SD card: run Syncthing on the VM and on the phone,
share **only the vault folder** (not the database/`data/` folder — SQLite must
not be synced while the app is running), and point Obsidian on the phone at
the synced folder on the SD card. OmniCore watches the vault, so edits made in
Obsidian are picked up; keep one editor at a time per note to avoid sync
conflicts, and let Syncthing finish before editing the same note on the other
side. Back up the vault folder before the first sync.
