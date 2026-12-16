-- Username/password account + scoped API tokens (0.8.13).
-- App state only: credentials never live in the Markdown vault, and a dedicated
-- table (not the settings key/value store) keeps password hashes out of the
-- Settings API surface and gives tokens proper columns/indexes.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,       -- scrypt$N$r$p$salt$hash (base64url parts)
  session_version INTEGER NOT NULL DEFAULT 1,  -- bumped on password change; old sessions die
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('read', 'full')),
  token_hash TEXT NOT NULL UNIQUE,   -- sha256 hex of the token; plaintext shown once, never stored
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS api_tokens_hash_idx ON api_tokens(token_hash);

-- Server-side auth secrets that must survive restarts but are not settings
-- (e.g. the session-signing secret used when no API_TOKEN/bot token exists).
CREATE TABLE IF NOT EXISTS auth_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
