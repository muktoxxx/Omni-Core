-- OpenQuran -> OmniCore import (0.8.32): one row per imported queue event.
-- The event id is the idempotency key: re-sending a queue (offline retry,
-- file re-import) never double-logs the Quran habit.
CREATE TABLE IF NOT EXISTS integration_events (
  id TEXT PRIMARY KEY,               -- sender's event id, e.g. OpenQuran queue id
  source TEXT NOT NULL,              -- 'openquran'
  habit_id TEXT NOT NULL,
  day TEXT NOT NULL,                 -- YYYY-MM-DD the reading happened
  minutes REAL,
  ayahs REAL,
  pages REAL,
  amount REAL NOT NULL,              -- amount logged, in the habit's unit
  unit TEXT NOT NULL,                -- pages | ayahs | minutes
  created_at TEXT NOT NULL
);

-- Encrypted S3-compatible backup (0.8.32), one profile PER USER: each user
-- has their own target credentials and their own private encryption key.
-- There is no shared/global backup key. key_wrap is the user's random
-- 256-bit backup key wrapped (AES-256-GCM) under a key derived from the
-- user's own backup passphrase (scrypt); the raw key is shown once at
-- generation for export and is never stored in plaintext. secret_enc is
-- the S3 secret encrypted at rest under a server master secret
-- (BACKUP_SECRETS_KEY, else API_TOKEN / session secret).
CREATE TABLE IF NOT EXISTS backup_profiles (
  owner TEXT PRIMARY KEY,            -- username, 'tg:<id>', or 'owner' (main token / open mode)
  endpoint TEXT NOT NULL DEFAULT '',
  bucket TEXT NOT NULL DEFAULT '',
  region TEXT NOT NULL DEFAULT 'us-east-1',
  prefix TEXT NOT NULL DEFAULT '',
  access_key TEXT NOT NULL DEFAULT '',
  secret_enc TEXT NOT NULL DEFAULT '',
  key_id TEXT,                       -- fingerprint of the user's backup key
  key_wrap TEXT,                     -- JSON {salt,iv,tag,data} passphrase-wrapped key
  last_backup_at TEXT,
  last_backup_object TEXT,
  last_test_at TEXT,
  updated_at TEXT NOT NULL
);
