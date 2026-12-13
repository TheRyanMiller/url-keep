-- Videos play from their source. The server no longer prepares files for devices.
ALTER TABLE instance DROP COLUMN video_policy;
-- Cached manifests still mark videos as downloadable.
UPDATE offline_sync_state SET revision=revision+1 WHERE user_id IN
  (SELECT user_id FROM bookmarks WHERE bucket='videos');
