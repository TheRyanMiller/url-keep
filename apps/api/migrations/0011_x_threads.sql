-- The original bookmark remains the authority for titles, links and deletion.
-- A thread is a private, expiring cache shared by saves in one account.
ALTER TABLE users ADD COLUMN x_enabled INTEGER NOT NULL DEFAULT 0 CHECK(x_enabled IN (0,1));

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
  PRIMARY KEY(user_id,post_id,thread_id,quoted),
  FOREIGN KEY(user_id,thread_id) REFERENCES x_threads(user_id,id) ON DELETE CASCADE
);
CREATE INDEX x_article_id ON x_members(user_id,article_id) WHERE article_id IS NOT NULL;
CREATE INDEX x_members_thread ON x_members(thread_id);

-- Null next_at means no work is queued. A lease is valid only until the next attempt.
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
CREATE TRIGGER x_sync_save AFTER UPDATE OF state,thread_id ON x_saves
WHEN OLD.state IS NOT NEW.state OR OLD.thread_id IS NOT NEW.thread_id
BEGIN
  UPDATE offline_sync_state SET revision=revision+1 WHERE user_id=NEW.user_id;
END;
CREATE TRIGGER x_sync_setting AFTER UPDATE OF x_enabled ON users
WHEN OLD.x_enabled IS NOT NEW.x_enabled
BEGIN
  INSERT INTO offline_sync_state(user_id,revision) VALUES(NEW.id,1)
    ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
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
