ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS honeypot_sensitivity TEXT DEFAULT 'medium';

UPDATE guild_config
SET honeypot_sensitivity = 'medium'
WHERE honeypot_sensitivity IS NULL OR honeypot_sensitivity NOT IN ('low', 'medium', 'high');

ALTER TABLE guild_config
  ALTER COLUMN honeypot_sensitivity SET DEFAULT 'medium';
