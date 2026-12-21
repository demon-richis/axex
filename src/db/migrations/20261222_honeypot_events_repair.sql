-- Repair databases where schema.sql created the legacy honeypot_events shape
-- before the 20261221 migration could create its canonical columns.
ALTER TABLE honeypot_events
  ADD COLUMN IF NOT EXISTS reason_codes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE honeypot_events
  ADD COLUMN IF NOT EXISTS appealed_at TIMESTAMPTZ;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'honeypot_events'
      AND column_name = 'appeal_at'
  ) THEN
    EXECUTE '
      UPDATE honeypot_events
      SET appealed_at = COALESCE(appealed_at, appeal_at)
      WHERE appeal_at IS NOT NULL
    ';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'honeypot_events'
      AND column_name = 'reasons'
  ) THEN
    UPDATE honeypot_events
    SET reason_codes = COALESCE((
      SELECT array_agg(item.value #>> '{}')
      FROM jsonb_array_elements(
        CASE
          WHEN jsonb_typeof(reasons) = 'array' THEN reasons
          ELSE '[]'::jsonb
        END
      ) AS item(value)
    ), ARRAY[]::TEXT[])
    WHERE cardinality(reason_codes) = 0
      AND jsonb_typeof(reasons) = 'array'
      AND NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          CASE
            WHEN jsonb_typeof(reasons) = 'array' THEN reasons
            ELSE '[]'::jsonb
          END
        ) AS item(value)
        WHERE jsonb_typeof(item.value) <> 'string'
      );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS honeypot_events_guild_created_idx
  ON honeypot_events (guild_id, created_at DESC);
CREATE INDEX IF NOT EXISTS honeypot_events_cleanup_idx
  ON honeypot_events (created_at);
CREATE INDEX IF NOT EXISTS honeypot_events_user_idx
  ON honeypot_events (guild_id, user_id, created_at DESC);
