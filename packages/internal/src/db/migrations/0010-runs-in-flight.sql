-- When Pi's current run in a session started; NULL when none runs. A row still set when the server starts is a run the
-- previous process stopped in the middle of: the server picks it up again (ADR 0020).
ALTER TABLE sessions ADD COLUMN run_started_at INTEGER;
