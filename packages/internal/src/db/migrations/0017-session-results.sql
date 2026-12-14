ALTER TABLE sessions ADD COLUMN result_id TEXT;
ALTER TABLE sessions ADD COLUMN result_outcome TEXT CHECK (result_outcome IN ('reply', 'error'));
