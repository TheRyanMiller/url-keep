-- Provider details expire. The page's own fields stay on the bookmark.
ALTER TABLE video_metadata ADD COLUMN thumbnail TEXT;
ALTER TABLE video_metadata ADD COLUMN channel TEXT;

CREATE TRIGGER offline_revision_video_metadata
AFTER UPDATE OF thumbnail, channel ON video_metadata
WHEN OLD.thumbnail IS NOT NEW.thumbnail OR OLD.channel IS NOT NEW.channel
BEGIN
  UPDATE offline_sync_state SET revision=revision+1
  WHERE user_id=(SELECT user_id FROM bookmarks WHERE id=NEW.bookmark_id);
END;
