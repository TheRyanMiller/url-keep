-- One checkpoint per save. This clock is independent of the library manifest.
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
