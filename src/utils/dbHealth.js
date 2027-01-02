const { getPollingConfig } = require("../config/polling");

let active = false;
let retryAt = 0;
let failures = 0;
let probeInFlight = false;
let probeErrorRecorded = false;
let probe = null;
let logger = console;

function isDbQuotaError(error) {
  const seen = new Set();
  let current = error;
  while (current && !seen.has(current)) {
    seen.add(current);
    if (Number(current.status ?? current.statusCode ?? current.response?.status) === 402) return true;
    if (/exceeded the quota/i.test(String(current.message || ""))) return true;
    current = current.cause || current.originalError || current.error;
  }
  return false;
}

function noteDbError(error, now = Date.now()) {
  if (!isDbQuotaError(error)) return false;
  const wasActive = active;
  if (wasActive && !probeInFlight) return true;
  const config = getPollingConfig();
  failures += 1;
  const delay = Math.min(config.dbBackoffMaxMs, 60_000 * (2 ** (failures - 1)));
  active = true;
  retryAt = now + delay;
  if (probeInFlight) probeErrorRecorded = true;
  if (!wasActive && logger && typeof logger.error === "function") {
    logger.error(`[DBHealth] Quota exceeded; background DB work paused until ${new Date(retryAt).toISOString()}`);
  }
  return true;
}

function noteDbSuccess() {
  if (!active || !probeInFlight) return;
  active = false;
  retryAt = 0;
  failures = 0;
  probeInFlight = false;
  probeErrorRecorded = false;
  if (logger && typeof logger.info === "function") logger.info("[DBHealth] Database quota probe succeeded; background DB work resumed.");
}

function isDbUnavailable() {
  return active;
}

async function runProbe() {
  if (!active || Date.now() < retryAt || probeInFlight || typeof probe !== "function") return false;
  probeInFlight = true;
  probeErrorRecorded = false;
  try {
    await probe();
    noteDbSuccess();
    return !active;
  } catch (error) {
    if (isDbQuotaError(error) && !probeErrorRecorded) noteDbError(error);
    probeInFlight = false;
    probeErrorRecorded = false;
    return false;
  }
}

function setProbe(callback) {
  probe = callback;
}

function configure(options = {}) {
  if (options.logger) logger = options.logger;
}

function resetDbHealth() {
  active = false;
  retryAt = 0;
  failures = 0;
  probeInFlight = false;
  probeErrorRecorded = false;
  probe = null;
  logger = console;
}

module.exports = {
  isDbQuotaError,
  noteDbError,
  noteDbSuccess,
  isDbUnavailable,
  runProbe,
  setProbe,
  configure,
  resetDbHealth,
  get retryAt() { return retryAt; },
  get failures() { return failures; },
  get probing() { return probeInFlight; },
};
