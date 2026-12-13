-- The upgrade checks the text hash in TypeScript. Keep the old job until
-- the reader requests new audio or removes the article.
ALTER TABLE narrations ADD COLUMN stale INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0, 1));
