const test = require("node:test");
const assert = require("node:assert/strict");
const health = require("../src/utils/dbHealth");
const { clearLogDeduplicator, logDeduplicated } = require("../src/utils/logDeduplicator");

test.afterEach(() => {
  health.resetDbHealth();
  delete process.env.DB_BACKOFF_MAX_MS;
  Date.now = originalNow;
});

const originalNow = Date.now;

test("recognizes quota status, text, and wrapped Neon errors", () => {
  assert.equal(health.isDbQuotaError({ status: 402 }), true);
  assert.equal(health.isDbQuotaError(new Error("NeonDbError: exceeded the quota")), true);
  assert.equal(health.isDbQuotaError({ cause: new Error("exceeded the quota") }), true);
  assert.equal(health.isDbQuotaError(new Error("connection timeout")), false);
});

test("background log deduplication appends repeat counts after ten minutes", () => {
  const originalNow = Date.now;
  const lines = [];
  Date.now = () => 10_000;
  clearLogDeduplicator();
  const logger = { error: (message) => lines.push(message) };
  logDeduplicated(logger, "error", "same", "database error");
  logDeduplicated(logger, "error", "same", "database error");
  logDeduplicated(logger, "error", "same", "database error");
  Date.now = () => 10_000 + 10 * 60_000;
  logDeduplicated(logger, "error", "same", "database error");
  assert.deepEqual(lines, ["database error", "database error (repeated 2 times)"]);
  Date.now = originalNow;
  clearLogDeduplicator();
});

test("quota backoff grows to its cap, skips work, and logs one entry and recovery", async () => {
  process.env.DB_BACKOFF_MAX_MS = "120000";
  let now = 5_000;
  Date.now = () => now;
  const entries = [];
  health.configure({ logger: { error: (line) => entries.push(["error", line]), info: (line) => entries.push(["info", line]) } });
  health.noteDbError({ status: 402 });
  assert.equal(health.retryAt - now, 60_000);
  assert.equal(await health.runProbe(), false);
  now = health.retryAt;
  health.setProbe(async () => { throw new Error("exceeded the quota"); });
  assert.equal(await health.runProbe(), false);
  assert.equal(health.retryAt - now, 120_000);
  now = health.retryAt;
  assert.equal(await health.runProbe(), false);
  assert.equal(health.retryAt - now, 120_000);
  assert.equal(health.failures, 3);
  assert.equal(entries.filter(([level]) => level === "error").length, 1);
  health.setProbe(async () => {});
  now = health.retryAt;
  assert.equal(await health.runProbe(), true);
  assert.equal(health.isDbUnavailable(), false);
  assert.equal(entries.filter(([level]) => level === "info").length, 1);
});
