const crypto = require("crypto");

const MAX_ATTEMPTS = 5;
const LEASE_SECONDS = 120;

function createRoleUpdateRetryStore(getSql, options = {}) {
  const newToken = options.newToken || (() => crypto.randomUUID());
  const logger = options.logger || console;

  return {
    async claim(limit = 25) {
      const token = newToken();
      const rows = await getSql()`
        WITH due AS (
          SELECT id FROM role_update_retries
          WHERE (status = 'pending' AND next_attempt_at <= NOW())
             OR (status = 'claimed' AND lease_until <= NOW())
          ORDER BY next_attempt_at ASC, id ASC
          LIMIT ${Math.min(100, Math.max(1, Number(limit) || 25))}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE role_update_retries AS retry
        SET status = 'claimed', claim_token = ${token},
            lease_until = NOW() + ${LEASE_SECONDS} * INTERVAL '1 second',
            updated_at = NOW()
        FROM due
        WHERE retry.id = due.id
        RETURNING retry.*
      `;
      return rows.map((row) => ({ ...row, claim_token: token }));
    },

    async complete(id, claimToken, referenceId = null) {
      const rows = await getSql()`
        WITH completed_retry AS (
          UPDATE role_update_retries
          SET status = 'completed', claim_token = NULL, lease_until = NULL,
              updated_at = NOW()
          WHERE id = ${id} AND status = 'claimed'
            AND claim_token = ${claimToken} AND lease_until > NOW()
          RETURNING id, reference_id
        ), completed_callback AS (
          UPDATE verification_callback_receipts AS receipt
          SET status = 'completed', lease_until = NULL, last_error = NULL,
              completed_at = NOW(), updated_at = NOW()
          FROM completed_retry AS retry
          WHERE receipt.reference_id = COALESCE(${referenceId}, retry.reference_id)
            AND receipt.status = 'retryable'
          RETURNING receipt.reference_id
        )
        SELECT id FROM completed_retry
      `;
      return rows.length === 1;
    },

    async fail(id, claimToken, error, attemptCount) {
      const attempts = Number(attemptCount || 0) + 1;
      const terminal = attempts >= MAX_ATTEMPTS;
      const delaySeconds = Math.min(300, 15 * 2 ** Math.min(attempts, 4));
      const rows = await getSql()`
        UPDATE role_update_retries
        SET attempt_count = ${attempts}, status = ${terminal ? "failed" : "pending"},
            claim_token = NULL, lease_until = NULL,
            next_attempt_at = NOW() + ${delaySeconds} * INTERVAL '1 second',
            last_error = ${String(error || "Role update failed").slice(0, 500)},
            updated_at = NOW()
        WHERE id = ${id} AND status = 'claimed'
          AND claim_token = ${claimToken} AND lease_until > NOW()
        RETURNING id, status, attempt_count
      `;
      if (rows[0]?.status === "failed") {
        logger.error("[WebhookReceiver] Role update retry exhausted", {
          retryId: id,
          attempts: rows[0].attempt_count,
          reason: String(error || "Role update failed").slice(0, 120),
        });
      }
      return rows[0]?.status === "pending";
    },

    async reconcileReference(referenceId) {
      const rows = await getSql()`
        UPDATE role_update_retries
        SET status = 'completed', claim_token = NULL, lease_until = NULL,
            updated_at = NOW()
        WHERE reference_id = ${referenceId} AND status IN ('pending', 'claimed')
        RETURNING id
      `;
      return rows.length;
    },
  };
}

module.exports = { createRoleUpdateRetryStore, MAX_ATTEMPTS, LEASE_SECONDS };
