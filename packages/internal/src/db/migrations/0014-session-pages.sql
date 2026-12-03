-- The rail reads one page of sessions at a time: newest first, within one project or all of them, live or archived. The tie
-- breaker is `session_id`, so a page cursor is a row value the index can seek.
CREATE INDEX IF NOT EXISTS sessions_user_archived_updated
  ON sessions(user_id, archived, updated_at DESC, created_at DESC, session_id DESC)
  WHERE cwd IS NOT NULL;

CREATE INDEX IF NOT EXISTS sessions_user_cwd_archived_updated
  ON sessions(user_id, cwd, archived, updated_at DESC, created_at DESC, session_id DESC)
  WHERE cwd IS NOT NULL;

-- The per-project counts and the archived count, read without touching the table.
CREATE INDEX IF NOT EXISTS sessions_user_counts
  ON sessions(user_id, archived, prompted, cwd)
  WHERE cwd IS NOT NULL;
