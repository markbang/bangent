ALTER TABLE sessions ADD COLUMN auto_title TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN title_manual INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS attachments (
  attachment_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  media_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(session_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS attachments_session ON attachments(session_id);
