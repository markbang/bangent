-- A resumable upload in progress: its bytes are appended to a part file until they reach `size`, then it becomes an attachment
-- with the same id. The row outlives the part file, so a retried final chunk answers with the attachment instead of a 404.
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
