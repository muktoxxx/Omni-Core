-- Voice/text capture, notifications, habits and focus sessions.
-- App state only: tasks/notes/projects themselves still live in the Markdown vault.
CREATE TABLE IF NOT EXISTS captures (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,              -- voice | text | share | telegram
  transcript TEXT NOT NULL,
  audio_path TEXT,                   -- vault-relative path of the kept audio, if any
  actions TEXT NOT NULL DEFAULT '[]',-- JSON: what was understood / applied
  status TEXT NOT NULL DEFAULT 'preview', -- preview | applied | discarded
  created_at TEXT NOT NULL,
  applied_at TEXT
);
CREATE INDEX IF NOT EXISTS captures_created_idx ON captures(created_at);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  keys TEXT NOT NULL,                -- JSON {p256dh, auth}
  label TEXT,
  created_at TEXT NOT NULL,
  last_ok_at TEXT
);

CREATE TABLE IF NOT EXISTS notification_log (
  id TEXT PRIMARY KEY,
  task_id TEXT,
  channel TEXT NOT NULL,             -- web-push | test | telegram | android
  title TEXT NOT NULL,
  body TEXT,
  sent_at TEXT NOT NULL,
  ok INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS notification_log_sent_idx ON notification_log(sent_at);

CREATE TABLE IF NOT EXISTS habits (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS habit_days (
  habit_id TEXT NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  day TEXT NOT NULL,                 -- YYYY-MM-DD in the app time zone
  PRIMARY KEY (habit_id, day)
);

CREATE TABLE IF NOT EXISTS focus_sessions (
  id TEXT PRIMARY KEY,
  task_id TEXT,
  title TEXT NOT NULL,
  minutes INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  completed INTEGER NOT NULL DEFAULT 0
);
