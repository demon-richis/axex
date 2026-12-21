CREATE TABLE IF NOT EXISTS honeypot_events (
  id BIGSERIAL PRIMARY KEY,
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  reference_id TEXT NOT NULL UNIQUE,
  case_id TEXT,
  score INTEGER NOT NULL DEFAULT 0,
  sensitivity TEXT NOT NULL DEFAULT 'medium' CHECK (sensitivity IN ('low', 'medium', 'high')),
  shadow BOOLEAN NOT NULL DEFAULT TRUE,
  band TEXT NOT NULL CHECK (band IN ('flag', 'act')),
  action_taken TEXT NOT NULL DEFAULT 'none' CHECK (action_taken IN ('none', 'flag', 'quarantine', 'kick', 'ban')),
  would_have_acted TEXT CHECK (would_have_acted IS NULL OR would_have_acted IN ('flag', 'quarantine', 'kick', 'ban')),
  reason_codes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  released_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  released_at TIMESTAMPTZ,
  appealed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS honeypot_events_guild_created_idx
  ON honeypot_events (guild_id, created_at DESC);
CREATE INDEX IF NOT EXISTS honeypot_events_cleanup_idx
  ON honeypot_events (created_at);
CREATE INDEX IF NOT EXISTS honeypot_events_user_idx
  ON honeypot_events (guild_id, user_id, created_at DESC);
