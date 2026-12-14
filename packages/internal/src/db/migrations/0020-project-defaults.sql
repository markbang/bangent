CREATE TABLE project_defaults (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  cwd TEXT NOT NULL,
  body TEXT NOT NULL,
  UNIQUE (user_id, cwd, body)
);
