-- Anti-procrastination pack ("phone + later"): planned starts, snooze debt,
-- booked start sessions with check-ins, earned scroll minutes, shield attempts.
-- App state only: tasks themselves still live in the Markdown vault.
CREATE TABLE IF NOT EXISTS task_plans (
  task_id TEXT PRIMARY KEY,
  start_at TEXT,                    -- ISO instant of the booked start, null = none
  session_minutes INTEGER NOT NULL DEFAULT 25,
  trigger_text TEXT,                -- if-then cue: "After Fajr", "After coffee"…
  first_step TEXT,                  -- <2-minute first physical step
  stop_note TEXT,                   -- where you stopped + exact next action
  snooze_count INTEGER NOT NULL DEFAULT 0,
  parked_until TEXT,                -- ISO date the task is parked until (review date)
  park_reason TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS snooze_events (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  choice TEXT NOT NULL,             -- reschedule | shrink | park | drop
  new_start_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS snooze_events_task_idx ON snooze_events(task_id, created_at);

CREATE TABLE IF NOT EXISTS start_prompts (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  scheduled_for TEXT NOT NULL,      -- ISO instant the booked start fires
  state TEXT NOT NULL DEFAULT 'pending', -- pending | prompted | started | rescheduled | shrunk | missed
  prompt_count INTEGER NOT NULL DEFAULT 0,
  last_prompt_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(task_id, scheduled_for)
);
CREATE INDEX IF NOT EXISTS start_prompts_due_idx ON start_prompts(state, scheduled_for);

-- Focus sessions gain an outcome + stop note + earned scroll minutes.
ALTER TABLE focus_sessions ADD COLUMN outcome TEXT;        -- done | partial | stuck
ALTER TABLE focus_sessions ADD COLUMN stop_note TEXT;
ALTER TABLE focus_sessions ADD COLUMN earned_minutes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE focus_sessions ADD COLUMN state TEXT NOT NULL DEFAULT 'done'; -- active | done
ALTER TABLE focus_sessions ADD COLUMN checkin_prompted_at TEXT;

CREATE TABLE IF NOT EXISTS scroll_ledger (
  id TEXT PRIMARY KEY,
  delta INTEGER NOT NULL,           -- +earned / -spent scroll minutes
  reason TEXT NOT NULL,             -- focus | task-done | shield-pass | adjust
  task_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS scroll_ledger_created_idx ON scroll_ledger(created_at);

CREATE TABLE IF NOT EXISTS shield_attempts (
  id TEXT PRIMARY KEY,
  package_name TEXT NOT NULL,
  app_label TEXT,
  action TEXT NOT NULL,             -- back-to-task | opened-anyway | hard-blocked | emergency-exit
  task_title TEXT,
  earned_spent INTEGER NOT NULL DEFAULT 0,
  attempted_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS shield_attempts_at_idx ON shield_attempts(attempted_at);
