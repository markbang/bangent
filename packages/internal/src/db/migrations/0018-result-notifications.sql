ALTER TABLE sessions ADD COLUMN notify_at INTEGER;
ALTER TABLE sessions ADD COLUMN notify_until INTEGER;
CREATE INDEX sessions_notification_due ON sessions(notify_at) WHERE notify_at IS NOT NULL;
