-- A resumable upload in progress: its bytes are appended to a part file until they reach `size`, then the part file becomes an
-- attachment with the same id and this row is removed. A retried final chunk finds the finished attachment by that id.
CREATE TABLE IF NOT EXISTS attachment_uploads (
  upload_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  media_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(session_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS attachment_uploads_session ON attachment_uploads(session_id);
CREATE INDEX IF NOT EXISTS attachment_uploads_created_at ON attachment_uploads(created_at);
