-- Recently deleted: a meeting is hidden first and removed for good after 30 days or when emptied.
ALTER TABLE meetings ADD COLUMN deleted_at TEXT;
CREATE INDEX IF NOT EXISTS idx_meetings_deleted_at ON meetings(deleted_at);
