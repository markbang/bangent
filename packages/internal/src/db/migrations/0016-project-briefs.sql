CREATE TABLE project_briefs (
  user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  cwd TEXT NOT NULL,
  revision TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (user_id, cwd)
);
