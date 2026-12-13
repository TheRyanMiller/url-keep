-- Pending enrichment survives a restart. Never mark videos as article extractions.
CREATE TABLE video_metadata (
  bookmark_id TEXT PRIMARY KEY REFERENCES bookmarks(id) ON DELETE CASCADE,
  next_at INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX due_video_metadata ON video_metadata(next_at);

CREATE TRIGGER video_added AFTER INSERT ON bookmarks WHEN NEW.bucket='videos'
BEGIN
  INSERT INTO video_metadata(bookmark_id) VALUES(NEW.id);
END;
