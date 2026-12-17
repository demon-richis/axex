CREATE TABLE IF NOT EXISTS guild_ignored_channels (
  guild_id    TEXT NOT NULL,
  channel_id  TEXT NOT NULL,
  added_by    TEXT NOT NULL,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (guild_id, channel_id)
);
