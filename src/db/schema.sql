CREATE TABLE IF NOT EXISTS guild_config (
  guild_id              TEXT PRIMARY KEY,
  verify_channel_id     TEXT,
  quarantine_channel_id TEXT,
  log_channel_id        TEXT,
  verified_role_id      TEXT,
  unverified_role_id    TEXT,
  quarantined_role_id   TEXT,
  member_role_ids       TEXT[] DEFAULT '{}'::TEXT[],
  verify_timeout        INTEGER DEFAULT 60,
  verification_timeout_minutes INTEGER DEFAULT 0,
  verification_reminder_minutes INTEGER DEFAULT 30,
  min_account_age       INTEGER DEFAULT 7,
  raid_threshold        INTEGER DEFAULT 10,
  raid_age              INTEGER DEFAULT 30,
  raid_timing           INTEGER DEFAULT 2500,
  honeypot_enabled      BOOLEAN DEFAULT TRUE,
  honeypot_shadow       BOOLEAN DEFAULT TRUE,
  honeypot_sensitivity   TEXT DEFAULT 'medium',
  vpn_check_enabled     BOOLEAN DEFAULT TRUE,
  new_account_action    TEXT DEFAULT 'warn',
  suspicious_action     TEXT DEFAULT 'flag',
  panel_message_id      TEXT,
  setup_done            BOOLEAN DEFAULT FALSE,
  created_at            TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS member_role_ids TEXT[] DEFAULT '{}'::TEXT[];

ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS verify_timeout INTEGER DEFAULT 60;

ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS verification_timeout_minutes INTEGER DEFAULT 0;

ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS verification_reminder_minutes INTEGER DEFAULT 30;

ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS min_account_age INTEGER DEFAULT 7;

ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS raid_threshold INTEGER DEFAULT 10;

ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS raid_age INTEGER DEFAULT 30;

ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS raid_timing INTEGER DEFAULT 2500;

ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS honeypot_enabled BOOLEAN DEFAULT TRUE;

ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS honeypot_shadow BOOLEAN DEFAULT TRUE;

UPDATE guild_config SET honeypot_shadow = TRUE WHERE honeypot_shadow IS NULL;

ALTER TABLE guild_config
  ALTER COLUMN honeypot_shadow SET DEFAULT TRUE;

ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS honeypot_sensitivity TEXT DEFAULT 'medium';

UPDATE guild_config
SET honeypot_sensitivity = 'medium'
WHERE honeypot_sensitivity IS NULL OR honeypot_sensitivity NOT IN ('low', 'medium', 'high');

ALTER TABLE guild_config
  ALTER COLUMN honeypot_sensitivity SET DEFAULT 'medium';

ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS vpn_check_enabled BOOLEAN DEFAULT TRUE;

ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS new_account_action TEXT DEFAULT 'warn';

ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS suspicious_action TEXT DEFAULT 'flag';

ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS panel_message_id TEXT;

CREATE TABLE IF NOT EXISTS quarantine_log (
  id          SERIAL PRIMARY KEY,
  reference_id TEXT,
  guild_id    TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  reason      TEXT NOT NULL,
  click_ms    INTEGER,
  account_age INTEGER,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE quarantine_log ADD COLUMN IF NOT EXISTS reference_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS quarantine_log_reference_unique_idx
  ON quarantine_log (reference_id) WHERE reference_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS verification_events (
  id           SERIAL PRIMARY KEY,
  event_id     TEXT UNIQUE,
  reference_id TEXT,
  guild_id     TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  username     TEXT NOT NULL,
  action       TEXT NOT NULL,
  reason       TEXT,
  click_ms     INTEGER,
  account_age  INTEGER,
  ip_flagged   BOOLEAN DEFAULT FALSE,
  raid_mode    BOOLEAN DEFAULT FALSE,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE verification_events ADD COLUMN IF NOT EXISTS event_id TEXT;
ALTER TABLE verification_events ADD COLUMN IF NOT EXISTS reference_id TEXT;
CREATE INDEX IF NOT EXISTS verification_events_reference_idx ON verification_events (guild_id, reference_id, created_at DESC);

CREATE TABLE IF NOT EXISTS verification_callback_receipts (
  reference_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  passed BOOLEAN NOT NULL,
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processing', 'retryable', 'completed')),
  claim_id TEXT NOT NULL,
  lease_until TIMESTAMPTZ,
  attempt_count INTEGER NOT NULL DEFAULT 1,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS role_update_retries (
  id              SERIAL PRIMARY KEY,
  guild_id        TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  reference_id    TEXT,
  target_role_id  TEXT NOT NULL,
  remove_role_id  TEXT,
  attempt_count   INTEGER DEFAULT 0,
  next_attempt_at TIMESTAMPTZ DEFAULT NOW(),
  status          TEXT DEFAULT 'pending',
  claim_token     TEXT,
  lease_until     TIMESTAMPTZ,
  last_error      TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE role_update_retries
  ADD COLUMN IF NOT EXISTS claim_token TEXT,
  ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS role_update_retries_pending_idx
  ON role_update_retries (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS role_update_retries_lease_idx
  ON role_update_retries (status, lease_until);

CREATE TABLE IF NOT EXISTS quarantine_cases (
  id             SERIAL PRIMARY KEY,
  guild_id       TEXT NOT NULL,
  user_id        TEXT NOT NULL,
  username       TEXT NOT NULL,
  reference_id   TEXT,
  reason         TEXT NOT NULL,
  click_ms       INTEGER,
  account_age    INTEGER,
  status         TEXT DEFAULT 'active' NOT NULL,
  moderator_id   TEXT,
  moderator_note TEXT,
  created_at     TIMESTAMPTZ DEFAULT NOW(),
  updated_at     TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS quarantine_cases_active_idx
  ON quarantine_cases (guild_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS quarantine_cases_user_idx
  ON quarantine_cases (guild_id, user_id, status);

CREATE TABLE IF NOT EXISTS guild_state (
  guild_id        TEXT PRIMARY KEY,
  raid_mode       BOOLEAN DEFAULT FALSE,
  event_mode      BOOLEAN DEFAULT FALSE,
  event_mode_ends TIMESTAMPTZ,
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS webhook_url TEXT;

CREATE TABLE IF NOT EXISTS verification_cases (
  id               SERIAL PRIMARY KEY,
  guild_id         TEXT NOT NULL,
  user_id          TEXT NOT NULL,
  case_code        TEXT NOT NULL,
  reference_id     TEXT,
  token_expires_at TIMESTAMPTZ,
  status           TEXT NOT NULL DEFAULT 'in_progress',
  log_channel_id   TEXT,
  log_message_id   TEXT,
  summary          JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS verification_cases_guild_code_idx
  ON verification_cases (guild_id, case_code);

CREATE UNIQUE INDEX IF NOT EXISTS verification_cases_guild_reference_idx
  ON verification_cases (guild_id, reference_id) WHERE reference_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS verification_cases_open_idx
  ON verification_cases (status, token_expires_at);

CREATE INDEX IF NOT EXISTS verification_cases_user_idx
  ON verification_cases (guild_id, user_id, created_at DESC);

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

CREATE INDEX IF NOT EXISTS verification_cases_menu_idx
  ON verification_cases (created_at)
  WHERE log_message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS guild_ignored_channels (
  guild_id    TEXT NOT NULL,
  channel_id  TEXT NOT NULL,
  added_by    TEXT NOT NULL,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (guild_id, channel_id)
);

CREATE SCHEMA IF NOT EXISTS dashboard; CREATE TABLE IF NOT EXISTS dashboard.bot_guilds (guild_id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT, owner_id TEXT NOT NULL, member_count INTEGER NOT NULL DEFAULT 0, installed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), removed_at TIMESTAMPTZ);
