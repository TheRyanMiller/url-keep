-- Publishing or revoking a reader link changes what clients show, so it bumps the revision too.
DROP TRIGGER offline_revision_bookmark_update;

CREATE TRIGGER offline_revision_bookmark_update
AFTER UPDATE ON bookmarks
WHEN
  OLD.url IS NOT NEW.url OR OLD.normalized_url IS NOT NEW.normalized_url OR
  OLD.bucket IS NOT NEW.bucket OR OLD.title IS NOT NEW.title OR
  OLD.title_source IS NOT NEW.title_source OR OLD.image_url IS NOT NEW.image_url OR
  OLD.site_name IS NOT NEW.site_name OR OLD.saved_via IS NOT NEW.saved_via OR
  OLD.created_at IS NOT NEW.created_at OR OLD.updated_at IS NOT NEW.updated_at OR
  OLD.share_id IS NOT NEW.share_id OR OLD.share_enabled_at IS NOT NEW.share_enabled_at OR
  OLD.share_revoked_at IS NOT NEW.share_revoked_at
BEGIN
  INSERT INTO offline_sync_state (user_id, revision) VALUES (NEW.user_id, 1)
  ON CONFLICT(user_id) DO UPDATE SET revision = revision + 1;
END;

-- Clients cached their lists before saves carried reader links. Make them fetch once more.
UPDATE offline_sync_state SET revision = revision + 1;
