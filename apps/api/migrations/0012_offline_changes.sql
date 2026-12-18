-- Keep just enough history for a phone to catch up in one response. No titles, URLs or
-- article text. Revision numbers still belong to the original per-account counter.
CREATE TABLE offline_changes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  bookmark_id TEXT NOT NULL,
  PRIMARY KEY (user_id, revision)
) WITHOUT ROWID;

-- One operation both advances the revision and records its bookmark. A revision without
-- a row (e.g. an older installation or a change to a whole X thread) forces a full sync.
CREATE VIEW offline_change AS SELECT user_id, bookmark_id FROM offline_changes;
CREATE TRIGGER log_offline_change INSTEAD OF INSERT ON offline_change
WHEN EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id)
BEGIN
  INSERT INTO offline_sync_state (user_id, revision) VALUES (NEW.user_id, 1)
    ON CONFLICT(user_id) DO UPDATE SET revision = revision + 1;
  INSERT INTO offline_changes
    SELECT NEW.user_id, revision, NEW.bookmark_id FROM offline_sync_state WHERE user_id = NEW.user_id;
  DELETE FROM offline_changes WHERE user_id = NEW.user_id AND revision <=
    (SELECT revision - 512 FROM offline_sync_state WHERE user_id = NEW.user_id);
END;

DROP TRIGGER offline_revision_bookmark_insert;
CREATE TRIGGER offline_revision_bookmark_insert AFTER INSERT ON bookmarks BEGIN
  INSERT INTO offline_change VALUES (NEW.user_id, NEW.id);
END;

DROP TRIGGER offline_revision_bookmark_delete;
CREATE TRIGGER offline_revision_bookmark_delete AFTER DELETE ON bookmarks BEGIN
  INSERT INTO offline_change VALUES (OLD.user_id, OLD.id);
END;

DROP TRIGGER offline_revision_bookmark_update;
CREATE TRIGGER offline_revision_bookmark_update AFTER UPDATE ON bookmarks
WHEN OLD.url IS NOT NEW.url OR OLD.normalized_url IS NOT NEW.normalized_url OR
  OLD.bucket IS NOT NEW.bucket OR OLD.title IS NOT NEW.title OR
  OLD.title_source IS NOT NEW.title_source OR OLD.image_url IS NOT NEW.image_url OR
  OLD.site_name IS NOT NEW.site_name OR OLD.saved_via IS NOT NEW.saved_via OR
  OLD.created_at IS NOT NEW.created_at OR OLD.updated_at IS NOT NEW.updated_at OR
  OLD.share_id IS NOT NEW.share_id OR OLD.share_enabled_at IS NOT NEW.share_enabled_at OR
  OLD.share_revoked_at IS NOT NEW.share_revoked_at
BEGIN
  INSERT INTO offline_change VALUES (NEW.user_id, NEW.id);
END;

DROP TRIGGER offline_revision_article_insert;
CREATE TRIGGER offline_revision_article_insert AFTER INSERT ON article_content BEGIN
  INSERT INTO offline_change VALUES (NEW.user_id, NEW.bookmark_id);
END;

DROP TRIGGER offline_revision_article_delete;
CREATE TRIGGER offline_revision_article_delete AFTER DELETE ON article_content BEGIN
  INSERT INTO offline_change VALUES (OLD.user_id, OLD.bookmark_id);
END;

DROP TRIGGER offline_revision_article_update;
CREATE TRIGGER offline_revision_article_update AFTER UPDATE ON article_content
WHEN OLD.id IS NOT NEW.id OR OLD.preview IS NOT NEW.preview OR
  OLD.content_html IS NOT NEW.content_html OR OLD.title IS NOT NEW.title OR
  OLD.word_count IS NOT NEW.word_count OR OLD.author IS NOT NEW.author OR
  OLD.published_date IS NOT NEW.published_date OR OLD.extraction_status IS NOT NEW.extraction_status OR
  OLD.failure_code IS NOT NEW.failure_code OR OLD.extracted_at IS NOT NEW.extracted_at OR
  OLD.content_source IS NOT NEW.content_source OR OLD.updated_at IS NOT NEW.updated_at
BEGIN
  INSERT INTO offline_change VALUES (NEW.user_id, NEW.bookmark_id);
END;

DROP TRIGGER offline_revision_job_insert;
CREATE TRIGGER offline_revision_job_insert AFTER INSERT ON extraction_jobs BEGIN
  INSERT INTO offline_change SELECT user_id, id FROM bookmarks WHERE id = NEW.bookmark_id;
END;

DROP TRIGGER offline_revision_job_delete;
CREATE TRIGGER offline_revision_job_delete AFTER DELETE ON extraction_jobs BEGIN
  INSERT INTO offline_change SELECT user_id, id FROM bookmarks WHERE id = OLD.bookmark_id;
END;

DROP TRIGGER offline_revision_narration_ready;
DROP TRIGGER offline_revision_narration_invalidated;
CREATE TRIGGER offline_revision_narration AFTER UPDATE OF status ON narrations
WHEN (OLD.status = 'ready') != (NEW.status = 'ready')
BEGIN
  INSERT INTO offline_change SELECT user_id, bookmark_id FROM article_content WHERE id = NEW.article_id;
END;

DROP TRIGGER offline_revision_video_metadata;
CREATE TRIGGER offline_revision_video_metadata AFTER UPDATE OF thumbnail, channel ON video_metadata
WHEN OLD.thumbnail IS NOT NEW.thumbnail OR OLD.channel IS NOT NEW.channel
BEGIN
  INSERT INTO offline_change SELECT user_id, id FROM bookmarks WHERE id = NEW.bookmark_id;
END;

DROP TRIGGER x_sync_save;
CREATE TRIGGER x_sync_save AFTER UPDATE OF state, thread_id ON x_saves
WHEN OLD.state IS NOT NEW.state OR OLD.thread_id IS NOT NEW.thread_id
BEGIN
  INSERT INTO offline_change VALUES (NEW.user_id, NEW.bookmark_id);
END;
