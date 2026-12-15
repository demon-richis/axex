-- Durable claims prevent overlapping bot workers from applying the same
-- Discord role update. Expired leases remain reclaimable after worker loss.
ALTER TABLE role_update_retries
  ADD COLUMN IF NOT EXISTS claim_token TEXT,
  ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS role_update_retries_lease_idx
  ON role_update_retries (status, lease_until);
