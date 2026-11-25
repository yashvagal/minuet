-- Second copy of the activity log inside the encrypted database. Rows can only be added:
-- the triggers refuse any change or removal, so the log file can be checked and rebuilt from here.
CREATE TABLE IF NOT EXISTS activity_log (
    seq INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    event TEXT NOT NULL,
    detail TEXT NOT NULL,
    prev TEXT NOT NULL,
    hash TEXT NOT NULL UNIQUE
);

CREATE TRIGGER IF NOT EXISTS activity_log_no_update
BEFORE UPDATE ON activity_log
BEGIN
    SELECT RAISE(ABORT, 'The activity log can only be added to');
END;

CREATE TRIGGER IF NOT EXISTS activity_log_no_delete
BEFORE DELETE ON activity_log
BEGIN
    SELECT RAISE(ABORT, 'The activity log can only be added to');
END;
