-- Google Drive encrypted backup (0.8.33), one profile PER USER. The same
-- per-user backup key/archive as S3 (backup_profiles); Drive only ever
-- sees ciphertext in the app's hidden appDataFolder. client_secret_enc,
-- refresh_token_enc and auto_key_enc are AES-256-GCM under the server
-- master secret (BACKUP_SECRETS_KEY / API_TOKEN / session secret).
-- auto_key_enc exists ONLY when the user opts into scheduled backups:
-- it is their raw backup key re-wrapped under the server master secret
-- so the timer can run without a passphrase prompt (UI warns plainly).
CREATE TABLE IF NOT EXISTS drive_backup_profiles (
  owner TEXT PRIMARY KEY,
  client_id TEXT NOT NULL DEFAULT '',
  client_secret_enc TEXT NOT NULL DEFAULT '',
  redirect_uri TEXT NOT NULL DEFAULT '',
  refresh_token_enc TEXT NOT NULL DEFAULT '',
  connected_at TEXT,
  auto_enabled INTEGER NOT NULL DEFAULT 0,
  auto_interval_hours INTEGER NOT NULL DEFAULT 24,
  auto_key_enc TEXT NOT NULL DEFAULT '',
  last_backup_at TEXT,
  last_file_id TEXT,
  last_file_name TEXT,
  last_auto_attempt_at TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL
);
-- Single-use OAuth state nonces (state itself is encrypted + expiring;
-- consuming the nonce here makes a replayed callback fail).
CREATE TABLE IF NOT EXISTS drive_oauth_nonces (
  nonce TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
