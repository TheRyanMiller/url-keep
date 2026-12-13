-- Marks copies that hold only what a paywall or sign-up wall showed.
ALTER TABLE article_content ADD COLUMN preview INTEGER NOT NULL DEFAULT 0 CHECK (preview IN (0, 1));
