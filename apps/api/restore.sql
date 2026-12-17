UPDATE instance SET epoch=lower(hex(randomblob(16))),setup_hash=NULL;
DELETE FROM access_tokens;
DELETE FROM account_codes;
DELETE FROM rate_limits;
DELETE FROM x_threads;
UPDATE x_saves SET state='link', next_at=NULL, lease=NULL, attempts=0;
UPDATE users SET x_enabled=0;
UPDATE bookmarks SET share_id=NULL,share_enabled_at=NULL WHERE share_id IS NOT NULL;
UPDATE extraction_jobs SET next_at=0,lease=NULL;
