-- One row per model call Pi recorded in a session file: its numbers, never its text (ADR 0028). A row outlives its session, so
-- deleting a conversation does not rewrite the history of what was spent. `usage_id` is `<entry id>@<entry timestamp>`, which a
-- fork's copy of the entry keeps, so a call counts once however many sessions hold it.
CREATE TABLE IF NOT EXISTS usage (
  usage_id TEXT PRIMARY KEY,
  user_id TEXT,
  session_id TEXT NOT NULL,
  cwd TEXT NOT NULL,
  kind TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  at INTEGER NOT NULL,
  input INTEGER NOT NULL,
  output INTEGER NOT NULL,
  cache_read INTEGER NOT NULL,
  cache_write INTEGER NOT NULL,
  cost REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS usage_user_at ON usage(user_id, at);

-- Sessions whose file was written before usage was recorded: the server reads each once and clears the flag.
ALTER TABLE sessions ADD COLUMN usage_pending INTEGER NOT NULL DEFAULT 0 CHECK (usage_pending IN (0, 1));
UPDATE sessions SET usage_pending = 1 WHERE pi_session_file IS NOT NULL;
