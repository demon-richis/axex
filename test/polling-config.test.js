const test = require("node:test");
const assert = require("node:assert/strict");
const { getPollingConfig, MAX_TIMER_MS } = require("../src/config/polling");

test("polling environment defaults are centralized", () => {
  assert.deepEqual(getPollingConfig({}), {
    maintenanceIntervalMs: 900_000,
    activeWindowMs: 600_000,
    sweepActiveIntervalMs: 60_000,
    roleRetryIntervalMs: 15_000,
    outboxPollSeconds: 15,
    heartbeatIntervalMs: 900_000,
    dbBackoffMaxMs: 1_800_000,
  });
});

test("polling environment values clamp at each supported minimum and maximum", () => {
  assert.deepEqual(getPollingConfig({
    MAINTENANCE_INTERVAL_MS: "1",
    ACTIVE_WINDOW_MS: "0",
    SWEEP_ACTIVE_INTERVAL_MS: "1",
    ROLE_RETRY_INTERVAL_MS: "1",
    OUTBOX_POLL_SECONDS: "1",
    HEARTBEAT_INTERVAL_MS: "1",
    DB_BACKOFF_MAX_MS: "1",
  }), {
    maintenanceIntervalMs: 60_000,
    activeWindowMs: 1_000,
    sweepActiveIntervalMs: 10_000,
    roleRetryIntervalMs: 10_000,
    outboxPollSeconds: 2,
    heartbeatIntervalMs: 60_000,
    dbBackoffMaxMs: 60_000,
  });
  assert.deepEqual(getPollingConfig({
    MAINTENANCE_INTERVAL_MS: String(MAX_TIMER_MS * 2),
    ACTIVE_WINDOW_MS: String(MAX_TIMER_MS * 2),
    SWEEP_ACTIVE_INTERVAL_MS: String(MAX_TIMER_MS * 2),
    ROLE_RETRY_INTERVAL_MS: "900000",
    OUTBOX_POLL_SECONDS: "900",
    HEARTBEAT_INTERVAL_MS: String(MAX_TIMER_MS * 2),
    DB_BACKOFF_MAX_MS: String(MAX_TIMER_MS * 2),
  }), {
    maintenanceIntervalMs: MAX_TIMER_MS,
    activeWindowMs: MAX_TIMER_MS,
    sweepActiveIntervalMs: MAX_TIMER_MS,
    roleRetryIntervalMs: 60_000,
    outboxPollSeconds: 60,
    heartbeatIntervalMs: MAX_TIMER_MS,
    dbBackoffMaxMs: MAX_TIMER_MS,
  });
});
