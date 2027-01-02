const { logDeduplicated } = require("./logDeduplicator");
const dbHealth = require("./dbHealth");

function createRoleUpdateRetryWorker({ client, store, logger = console, afterSuccess = async () => {}, applyRoles, onRetryScheduled = () => {} }) {
  let stopping = false;
  let inFlight = null;

  async function process() {
    if (stopping || !client?.isReady() || dbHealth.isDbUnavailable()) return;
    if (inFlight) return inFlight;
    inFlight = run();
    try { return await inFlight; } finally { inFlight = null; }
  }

  async function run() {
    let rows;
    try {
      rows = await store.getPendingRoleUpdateRetries(25);
    } catch (error) {
      logDeduplicated(logger, "error", "role-retry:claim", "[WebhookReceiver] Could not claim role update retries:", error?.code || error?.name || "unknown");
      return;
    }
    for (const retry of rows) {
      if (stopping || dbHealth.isDbUnavailable()) break;
      let member;
      try {
        const guild = await client.guilds.fetch(retry.guild_id).catch(() => null);
        member = guild && await guild.members.fetch(retry.user_id).catch(() => null);
        if (!member) throw new Error("Member or guild is unavailable");
        await applyRoles(member, retry);
        const acknowledged = await store.completeRoleUpdateRetry(retry.id, retry.claim_token, retry.reference_id);
        if (!acknowledged) {
          logger.warn("[WebhookReceiver] Role retry claim is no longer owned", { retryId: retry.id });
          continue;
        }
      } catch (error) {
        try {
          const retryPending = await store.failRoleUpdateRetry(retry.id, retry.claim_token, error?.message, retry.attempt_count);
          if (retryPending) {
            const attempts = Number(retry.attempt_count || 0) + 1;
            onRetryScheduled(Math.min(300, 15 * 2 ** Math.min(attempts, 4)) * 1000);
          }
        } catch (databaseError) {
          logDeduplicated(logger, "error", "role-retry:schedule-failed", "[WebhookReceiver] Could not schedule role retry; lease will expire", {
            retryId: retry.id,
            code: databaseError?.code || databaseError?.name || "unknown",
          });
        }
        logDeduplicated(logger, "error", "role-retry:failed", "[WebhookReceiver] Role update retry failed", {
          retryId: retry.id,
          attempt: Number(retry.attempt_count || 0) + 1,
          code: error?.code || error?.name || "unknown",
        });
        continue;
      }
      try {
        await afterSuccess(member, retry);
      } catch (error) {
        logger.warn("[WebhookReceiver] Retry succeeded but a secondary log update failed", {
          retryId: retry.id,
          code: error?.code || error?.name || "unknown",
        });
      }
    }
  }

  return {
    process,
    stop() {
      stopping = true;
      return inFlight || Promise.resolve();
    },
    get stopping() { return stopping; },
  };
}

module.exports = { createRoleUpdateRetryWorker };
