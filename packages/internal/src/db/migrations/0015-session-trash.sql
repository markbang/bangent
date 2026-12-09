-- A deleted session can be restored for a short while (ADR 0035): its row is hidden at once and removed, with its
-- transcript and attachments, when the window closes.
ALTER TABLE sessions ADD COLUMN deleted_at INTEGER;
