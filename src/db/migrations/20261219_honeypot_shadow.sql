ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS honeypot_shadow BOOLEAN DEFAULT TRUE;

UPDATE guild_config
SET honeypot_shadow = TRUE
WHERE honeypot_shadow IS NULL;

ALTER TABLE guild_config
  ALTER COLUMN honeypot_shadow SET DEFAULT TRUE;
