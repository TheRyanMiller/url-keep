UPDATE instance SET epoch=lower(hex(randomblob(16))),setup_hash=NULL;
DELETE FROM access_tokens;
DELETE FROM account_codes;
DELETE FROM rate_limits;
UPDATE bookmarks SET share_id=NULL,share_enabled_at=NULL WHERE share_id IS NOT NULL;
UPDATE extraction_jobs SET next_at=0,lease=NULL;
