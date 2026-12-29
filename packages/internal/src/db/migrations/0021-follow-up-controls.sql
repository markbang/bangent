ALTER TABLE follow_ups ADD COLUMN paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1));
ALTER TABLE follow_ups ADD COLUMN version TEXT NOT NULL DEFAULT '';
ALTER TABLE follow_ups ADD COLUMN prepared INTEGER NOT NULL DEFAULT 0 CHECK (prepared IN (0, 1));

-- An old watch may be between its Pi append and the SQLite receipt.
UPDATE follow_ups SET version = lower(hex(randomblob(16))), prepared = json_extract(plan, '$.kind') = 'ci_until_green';
