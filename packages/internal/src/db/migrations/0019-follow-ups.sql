ALTER TABLE sessions ADD COLUMN time_zone TEXT;

CREATE TABLE follow_ups (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  plan TEXT NOT NULL,
  due INTEGER NOT NULL,
  delivery TEXT NOT NULL,
  ready INTEGER NOT NULL
);
CREATE INDEX follow_ups_ready ON follow_ups(ready);
CREATE INDEX follow_ups_session ON follow_ups(session_id);

CREATE TRIGGER cancel_private_follow_ups AFTER UPDATE OF shared, archived, deleted_at, cwd, user_id ON sessions
WHEN NEW.shared OR NEW.archived OR NEW.deleted_at IS NOT NULL OR NEW.cwd IS NOT OLD.cwd OR NEW.user_id IS NOT OLD.user_id
BEGIN
  DELETE FROM follow_ups WHERE session_id = NEW.session_id;
END;
