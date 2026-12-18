-- The server supports exactly one database format.
PRAGMA user_version = 1;

CREATE TABLE instance (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  id TEXT NOT NULL,
  epoch TEXT NOT NULL,
  setup_hash TEXT
);
INSERT INTO instance VALUES (1, lower(hex(randomblob(16))), lower(hex(randomblob(16))), NULL);

-- Accounts and access
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  owner INTEGER NOT NULL DEFAULT 0 CHECK(owner IN (0,1)),
  max_bookmarks INTEGER NOT NULL DEFAULT 25000,
  max_bytes INTEGER NOT NULL DEFAULT 536870912,
  stored_bytes INTEGER NOT NULL DEFAULT 0 CHECK(stored_bytes >= 0)
);
CREATE UNIQUE INDEX one_owner ON users(owner) WHERE owner = 1;

CREATE TABLE access_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT,
  kind TEXT NOT NULL CHECK(kind IN ('web','device','read','save')),
  expires_at TEXT NOT NULL
);
CREATE INDEX idx_access_tokens_user_active
  ON access_tokens(user_id, revoked_at, created_at DESC);
CREATE INDEX token_expiration ON access_tokens(expires_at);

CREATE TABLE account_codes (
  email TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('invite','recover')),
  hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL
);

CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);
CREATE INDEX rate_limit_expiry ON rate_limits(reset_at);

-- Library
CREATE TABLE bookmarks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  normalized_url TEXT NOT NULL,
  bucket TEXT NOT NULL CHECK (bucket IN ('reading', 'videos')),
  title TEXT NOT NULL,
  title_source TEXT NOT NULL CHECK (title_source IN ('fallback', 'client', 'user')),
  image_url TEXT,
  site_name TEXT,
  share_id TEXT UNIQUE,
  share_enabled_at TEXT,
  share_revoked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  saved_via TEXT NOT NULL
    CHECK (saved_via IN ('web', 'mobile_web', 'extension', 'ios_share')),
  UNIQUE(user_id, id),
  UNIQUE(user_id, normalized_url)
);
CREATE INDEX idx_bookmarks_user_created
  ON bookmarks(user_id, created_at DESC, id DESC);
CREATE INDEX idx_bookmarks_user_bucket_created
  ON bookmarks(user_id, bucket, created_at DESC, id DESC);

CREATE TABLE article_content (
  id TEXT PRIMARY KEY,
  bookmark_id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  content_html TEXT,
  word_count INTEGER NOT NULL DEFAULT 0 CHECK (word_count >= 0),
  author TEXT,
  published_date TEXT,
  extraction_status TEXT NOT NULL
    CHECK (extraction_status IN ('pending', 'complete', 'failed', 'skipped')),
  failure_code TEXT,
  extracted_at TEXT,
  content_source TEXT CHECK (content_source IN ('client', 'server')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  preview INTEGER NOT NULL DEFAULT 0 CHECK (preview IN (0, 1)),
  FOREIGN KEY(user_id, bookmark_id) REFERENCES bookmarks(user_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_article_content_user_status
  ON article_content(user_id, extraction_status);

CREATE TABLE extraction_jobs (
  bookmark_id TEXT PRIMARY KEY REFERENCES bookmarks(id) ON DELETE CASCADE,
  force INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL,
  lease TEXT
);
CREATE INDEX extraction_due ON extraction_jobs(next_at);

-- Account lifecycle and storage limits
CREATE TRIGGER consume_signup AFTER INSERT ON users
BEGIN
  DELETE FROM account_codes WHERE email = NEW.email;
  UPDATE instance SET setup_hash = NULL;
END;

CREATE TRIGGER revoke_credentials AFTER UPDATE OF password_hash ON users
WHEN OLD.password_hash != NEW.password_hash
BEGIN
  DELETE FROM access_tokens WHERE user_id = NEW.id;
  DELETE FROM account_codes WHERE email = NEW.email;
END;

CREATE TRIGGER remove_account BEFORE DELETE ON users
BEGIN
  DELETE FROM bookmarks WHERE user_id = OLD.id;
  DELETE FROM account_codes WHERE email = OLD.email;
END;

CREATE TRIGGER bookmark_limit AFTER INSERT ON bookmarks
WHEN (SELECT count(*) FROM bookmarks WHERE user_id = NEW.user_id) > (SELECT max_bookmarks FROM users WHERE id = NEW.user_id)
BEGIN
  SELECT raise(ABORT, 'library_limit');
END;

CREATE TRIGGER article_bytes_insert AFTER INSERT ON article_content
BEGIN
  UPDATE users SET stored_bytes = stored_bytes + coalesce(length(CAST(NEW.content_html AS BLOB)),0) WHERE id = NEW.user_id;
END;

CREATE TRIGGER article_bytes_update AFTER UPDATE OF content_html ON article_content
BEGIN
  UPDATE users SET stored_bytes = stored_bytes + coalesce(length(CAST(NEW.content_html AS BLOB)),0) - coalesce(length(CAST(OLD.content_html AS BLOB)),0) WHERE id = NEW.user_id;
END;

CREATE TRIGGER article_bytes_delete AFTER DELETE ON article_content
BEGIN
  UPDATE users SET stored_bytes = stored_bytes - coalesce(length(CAST(OLD.content_html AS BLOB)),0) WHERE id = OLD.user_id;
END;

CREATE TRIGGER article_limit AFTER UPDATE OF stored_bytes ON users
WHEN NEW.stored_bytes > NEW.max_bytes AND NEW.stored_bytes > OLD.stored_bytes
BEGIN
  SELECT raise(ABORT, 'library_limit');
END;

-- Replacing a reader copy revokes its public link.
CREATE TRIGGER revoke_share_on_article_insert
AFTER INSERT ON article_content
BEGIN
  UPDATE bookmarks
  SET share_id = NULL, share_enabled_at = NULL,
      share_revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE id = NEW.bookmark_id AND user_id = NEW.user_id AND share_id IS NOT NULL;
END;

CREATE TRIGGER revoke_share_on_article_update
AFTER UPDATE ON article_content
WHEN
  OLD.content_html IS NOT NEW.content_html OR OLD.title IS NOT NEW.title OR
  OLD.word_count IS NOT NEW.word_count OR OLD.author IS NOT NEW.author OR
  OLD.published_date IS NOT NEW.published_date OR
  OLD.extraction_status IS NOT NEW.extraction_status OR
  OLD.failure_code IS NOT NEW.failure_code OR
  OLD.extracted_at IS NOT NEW.extracted_at OR OLD.content_source IS NOT NEW.content_source
BEGIN
  UPDATE bookmarks
  SET share_id = NULL, share_enabled_at = NULL,
      share_revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE id = NEW.bookmark_id AND user_id = NEW.user_id AND share_id IS NOT NULL;
END;

CREATE TRIGGER revoke_share_on_article_delete
AFTER DELETE ON article_content
BEGIN
  UPDATE bookmarks
  SET share_id = NULL, share_enabled_at = NULL,
      share_revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE id = OLD.bookmark_id AND user_id = OLD.user_id AND share_id IS NOT NULL;
END;

-- A successful capture satisfies any pending extraction.
CREATE TRIGGER finish_extraction AFTER INSERT ON article_content
WHEN NEW.extraction_status = 'complete'
BEGIN
  DELETE FROM extraction_jobs WHERE bookmark_id = NEW.bookmark_id;
END;

CREATE TRIGGER finish_extraction_update AFTER UPDATE ON article_content
WHEN NEW.extraction_status = 'complete'
BEGIN
  DELETE FROM extraction_jobs WHERE bookmark_id = NEW.bookmark_id;
END;

-- Narration
CREATE TABLE narrations (
  id TEXT PRIMARY KEY,
  article_id TEXT NOT NULL UNIQUE REFERENCES article_content(id) ON DELETE CASCADE,
  service_job_id TEXT NOT NULL UNIQUE,
  text_sha256 TEXT NOT NULL
    CHECK (length(text_sha256) = 64 AND text_sha256 NOT GLOB '*[^0-9a-f]*'),
  status TEXT NOT NULL CHECK (status IN ('pending', 'ready', 'failed')),
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count IN (0, 1)),
  engine_fingerprint TEXT,
  error_code TEXT CHECK (
    error_code IS NULL OR error_code IN (
      'source_mismatch', 'invalid_service_output', 'input_mismatch',
      'encoder_failed', 'storage_full', 'file_too_large', 'generation_failed',
      'storage_io', 'worker_interrupted', 'audio_missing'
    )
  ),
  audio_sha256 TEXT CHECK (
    audio_sha256 IS NULL
    OR (length(audio_sha256) = 64 AND audio_sha256 NOT GLOB '*[^0-9a-f]*')
  ),
  byte_size INTEGER CHECK (byte_size IS NULL OR byte_size > 0),
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT,
  CHECK (
    (status = 'ready'
      AND engine_fingerprint IS NOT NULL
      AND error_code IS NULL
      AND audio_sha256 IS NOT NULL
      AND byte_size IS NOT NULL
      AND duration_ms IS NOT NULL
      AND finished_at IS NOT NULL)
    OR
    (status != 'ready'
      AND audio_sha256 IS NULL
      AND byte_size IS NULL
      AND duration_ms IS NULL)
  ),
  CHECK (
    (status = 'failed' AND error_code IS NOT NULL AND finished_at IS NOT NULL)
    OR (status != 'failed' AND error_code IS NULL)
  ),
  CHECK (
    (status = 'pending' AND finished_at IS NULL)
    OR (status IN ('ready', 'failed') AND finished_at IS NOT NULL)
  )
);
CREATE INDEX idx_narrations_status_updated
  ON narrations(status, updated_at);

CREATE TABLE narration_cleanup_jobs (
  service_job_id TEXT PRIMARY KEY,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_narration_cleanup_jobs_due
  ON narration_cleanup_jobs(next_attempt_at, service_job_id);

CREATE TRIGGER enqueue_narration_cleanup_before_delete
BEFORE DELETE ON narrations
BEGIN
  INSERT INTO narration_cleanup_jobs(
    service_job_id, attempt_count, next_attempt_at, created_at
  )
  VALUES (OLD.service_job_id, 0,
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(service_job_id) DO NOTHING;
END;

-- Video metadata expires independently of the saved page.
CREATE TABLE video_metadata (
  bookmark_id TEXT PRIMARY KEY REFERENCES bookmarks(id) ON DELETE CASCADE,
  next_at INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  thumbnail TEXT,
  channel TEXT
);
CREATE INDEX due_video_metadata ON video_metadata(next_at);

CREATE TRIGGER video_added AFTER INSERT ON bookmarks WHEN NEW.bucket='videos'
BEGIN
  INSERT INTO video_metadata(bookmark_id) VALUES(NEW.id);
END;

-- Playback positions have a separate sync clock.
CREATE TABLE watch_state (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  bookmark_id TEXT UNIQUE NOT NULL,
  user_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  duration INTEGER NOT NULL,
  watched INTEGER NOT NULL,
  FOREIGN KEY(user_id,bookmark_id) REFERENCES bookmarks(user_id,id) ON DELETE CASCADE
);
CREATE INDEX watch_updates ON watch_state(user_id,sequence);

-- X threads are private, expiring caches shared by saves in one account.
CREATE TABLE x_threads (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  name TEXT NOT NULL,
  handle TEXT NOT NULL,
  post_count INTEGER NOT NULL,
  article_words INTEGER,
  partial INTEGER NOT NULL,
  checked_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_attempt INTEGER NOT NULL,
  body TEXT NOT NULL,
  UNIQUE(user_id,id)
);
CREATE INDEX x_expiry ON x_threads(expires_at);

CREATE TABLE x_members (
  user_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  post_id TEXT NOT NULL,
  article_id TEXT,
  quoted INTEGER NOT NULL DEFAULT 0,
  post_number INTEGER CHECK(post_number BETWEEN 1 AND 100),
  PRIMARY KEY(user_id,post_id,thread_id,quoted),
  FOREIGN KEY(user_id,thread_id) REFERENCES x_threads(user_id,id) ON DELETE CASCADE
);
CREATE INDEX x_article_id ON x_members(user_id,article_id) WHERE article_id IS NOT NULL;
CREATE INDEX x_members_thread ON x_members(thread_id);

-- Null next_at means no work is queued. A lease lasts until the next attempt.
CREATE TABLE x_saves (
  bookmark_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  post_id TEXT NOT NULL,
  article_ref TEXT,
  thread_id TEXT REFERENCES x_threads(id) ON DELETE SET NULL,
  state TEXT NOT NULL DEFAULT 'link' CHECK(state IN ('link','loading','ready','unavailable','error','quota')),
  next_at INTEGER,
  lease TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY(user_id,bookmark_id) REFERENCES bookmarks(user_id,id) ON DELETE CASCADE
);
CREATE INDEX x_saves_account ON x_saves(user_id,post_id);
CREATE INDEX x_saves_group ON x_saves(thread_id);
CREATE INDEX x_saves_queue ON x_saves(next_at) WHERE next_at IS NOT NULL;

CREATE TRIGGER x_check_owner BEFORE UPDATE OF thread_id ON x_saves
WHEN NEW.thread_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM x_threads WHERE id=NEW.thread_id AND user_id=NEW.user_id
)
BEGIN
  SELECT RAISE(ABORT, 'invalid_thread');
END;

CREATE TRIGGER x_remove_last_save AFTER DELETE ON x_saves
WHEN OLD.thread_id IS NOT NULL
BEGIN
  DELETE FROM x_threads WHERE id=OLD.thread_id AND
    NOT EXISTS(SELECT 1 FROM x_saves WHERE thread_id=OLD.thread_id);
END;

CREATE TRIGGER x_charge_insert AFTER INSERT ON x_threads
BEGIN
  UPDATE users SET stored_bytes=stored_bytes+length(CAST(NEW.body AS BLOB)) WHERE id=NEW.user_id;
END;

CREATE TRIGGER x_charge_update AFTER UPDATE OF body ON x_threads
BEGIN
  UPDATE users SET stored_bytes=stored_bytes+length(CAST(NEW.body AS BLOB))-length(CAST(OLD.body AS BLOB))
    WHERE id=NEW.user_id;
  UPDATE offline_sync_state SET revision=revision+1 WHERE user_id=NEW.user_id;
END;

CREATE TRIGGER x_charge_delete AFTER DELETE ON x_threads
BEGIN
  UPDATE users SET stored_bytes=stored_bytes-length(CAST(OLD.body AS BLOB)) WHERE id=OLD.user_id;
END;

-- Track the last 512 changes per account without keeping any deleted content.
CREATE TABLE offline_sync_state (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 0)
);

CREATE TABLE offline_changes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  bookmark_id TEXT NOT NULL,
  PRIMARY KEY (user_id, revision)
) WITHOUT ROWID;

-- A single insert advances the revision and records its bookmark.
-- A revision without a row (e.g. a shared thread update) requires a full sync.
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

CREATE TRIGGER offline_revision_bookmark_insert AFTER INSERT ON bookmarks BEGIN
  INSERT INTO offline_change VALUES (NEW.user_id, NEW.id);
END;

CREATE TRIGGER offline_revision_bookmark_delete AFTER DELETE ON bookmarks BEGIN
  INSERT INTO offline_change VALUES (OLD.user_id, OLD.id);
END;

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

CREATE TRIGGER offline_revision_article_insert AFTER INSERT ON article_content BEGIN
  INSERT INTO offline_change VALUES (NEW.user_id, NEW.bookmark_id);
END;

CREATE TRIGGER offline_revision_article_delete AFTER DELETE ON article_content BEGIN
  INSERT INTO offline_change VALUES (OLD.user_id, OLD.bookmark_id);
END;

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

CREATE TRIGGER offline_revision_job_insert AFTER INSERT ON extraction_jobs BEGIN
  INSERT INTO offline_change SELECT user_id, id FROM bookmarks WHERE id = NEW.bookmark_id;
END;

CREATE TRIGGER offline_revision_job_delete AFTER DELETE ON extraction_jobs BEGIN
  INSERT INTO offline_change SELECT user_id, id FROM bookmarks WHERE id = OLD.bookmark_id;
END;

CREATE TRIGGER offline_revision_narration AFTER UPDATE OF status ON narrations
WHEN (OLD.status = 'ready') != (NEW.status = 'ready')
BEGIN
  INSERT INTO offline_change SELECT user_id, bookmark_id FROM article_content WHERE id = NEW.article_id;
END;

CREATE TRIGGER offline_revision_video_metadata AFTER UPDATE OF thumbnail, channel ON video_metadata
WHEN OLD.thumbnail IS NOT NEW.thumbnail OR OLD.channel IS NOT NEW.channel
BEGIN
  INSERT INTO offline_change SELECT user_id, id FROM bookmarks WHERE id = NEW.bookmark_id;
END;

CREATE TRIGGER x_sync_save AFTER UPDATE OF state, thread_id ON x_saves
WHEN OLD.state IS NOT NEW.state OR OLD.thread_id IS NOT NEW.thread_id
BEGIN
  INSERT INTO offline_change VALUES (NEW.user_id, NEW.bookmark_id);
END;
