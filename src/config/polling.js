function boundedNumber(value, fallback, min, max) {
  const parsed = Number(value);
  if (value == null || String(value).trim() === "" || !Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

const MAX_TIMER_MS = 24 * 24 * 60 * 60 * 1000;

function getPollingConfig(env = process.env) {
  return {
    maintenanceIntervalMs: boundedNumber(env.MAINTENANCE_INTERVAL_MS, 900_000, 60_000, MAX_TIMER_MS),
    activeWindowMs: boundedNumber(env.ACTIVE_WINDOW_MS, 600_000, 1_000, MAX_TIMER_MS),
    sweepActiveIntervalMs: boundedNumber(env.SWEEP_ACTIVE_INTERVAL_MS, 60_000, 10_000, MAX_TIMER_MS),
    roleRetryIntervalMs: boundedNumber(env.ROLE_RETRY_INTERVAL_MS, 15_000, 10_000, 60_000),
    outboxPollSeconds: boundedNumber(env.OUTBOX_POLL_SECONDS, 15, 2, 60),
    heartbeatIntervalMs: boundedNumber(env.HEARTBEAT_INTERVAL_MS, 900_000, 60_000, MAX_TIMER_MS),
    dbBackoffMaxMs: boundedNumber(env.DB_BACKOFF_MAX_MS, 1_800_000, 60_000, MAX_TIMER_MS),
  };
}

module.exports = { getPollingConfig, MAX_TIMER_MS };
