const { getPollingConfig } = require("../config/polling");

let lastActivityAt = 0;
const listeners = new Set();

function markActivity(now = Date.now()) {
  lastActivityAt = Number(now);
  for (const listener of listeners) listener(lastActivityAt);
}

function isActive(now = Date.now(), activeWindowMs = getPollingConfig().activeWindowMs) {
  return lastActivityAt > 0 && Number(now) - lastActivityAt < activeWindowMs;
}

function onActivity(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function resetActivity() {
  lastActivityAt = 0;
}

module.exports = { markActivity, isActive, onActivity, resetActivity };
