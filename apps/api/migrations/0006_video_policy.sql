ALTER TABLE instance ADD COLUMN video_policy TEXT;
-- Clients cache the manifest, including the player descriptor.
UPDATE offline_sync_state SET revision=revision+1 WHERE user_id IN
  (SELECT user_id FROM bookmarks WHERE bucket='videos');
