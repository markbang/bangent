ALTER TABLE sessions ADD COLUMN cwd TEXT;
ALTER TABLE sessions ADD COLUMN pi_session_file TEXT;
ALTER TABLE sessions ADD COLUMN prompted INTEGER NOT NULL DEFAULT 0;
UPDATE sessions SET prompted = 1 WHERE messages <> '[]';
ALTER TABLE sessions DROP COLUMN messages;
ALTER TABLE sessions DROP COLUMN model;
DROP TABLE IF EXISTS events;
DROP TABLE IF EXISTS runs;
