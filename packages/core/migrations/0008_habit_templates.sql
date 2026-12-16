-- Habit templates (prayer, reading, exercise, language, quran, water, sleep,
-- coding) with a JSON config, progress amounts per day, and prayer tracking.
-- App state only, like the rest of the habit tables (migration 0005).
ALTER TABLE habits ADD COLUMN template TEXT;                 -- NULL = custom habit
ALTER TABLE habits ADD COLUMN config TEXT NOT NULL DEFAULT '{}'; -- JSON, see habits.ts HabitConfigSchema
ALTER TABLE habit_days ADD COLUMN value REAL NOT NULL DEFAULT 1;  -- amount logged that day (pages, minutes, glasses…)

CREATE TABLE IF NOT EXISTS prayer_days (
  habit_id TEXT NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  day TEXT NOT NULL,                 -- YYYY-MM-DD in the app time zone
  prayer TEXT NOT NULL,              -- fajr | dhuhr (Jumuah on Friday) | asr | maghrib | isha
  prayed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (habit_id, day, prayer)
);

-- Qada made up so far, per prayer. Owed = missed past days (computed from
-- prayer_days since the habit was created) minus this; never stored as a
-- running counter that could drift from the day records.
CREATE TABLE IF NOT EXISTS prayer_qada (
  habit_id TEXT NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  prayer TEXT NOT NULL,
  made_up INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (habit_id, prayer)
);
