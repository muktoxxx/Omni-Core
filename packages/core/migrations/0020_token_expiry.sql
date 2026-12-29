-- Optional expiry for scoped API tokens (audit P1-3). NULL = never expires,
-- so existing tokens keep working; findToken treats a past expires_at as dead.
ALTER TABLE api_tokens ADD COLUMN expires_at TEXT;
