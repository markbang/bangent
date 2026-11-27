CREATE TABLE IF NOT EXISTS pi_sessions (
  session_id TEXT PRIMARY KEY,
  pi_session_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(session_id) ON DELETE CASCADE
);
