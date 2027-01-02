const WINDOW_MS = 10 * 60_000;
const recent = new Map();

function logDeduplicated(logger, level, key, message, ...args) {
  const now = Date.now();
  const previous = recent.get(key);
  if (previous && now - previous.loggedAt < WINDOW_MS) {
    previous.repeats += 1;
    return false;
  }
  const suffix = previous?.repeats ? ` (repeated ${previous.repeats} times)` : "";
  recent.set(key, { loggedAt: now, repeats: 0 });
  if (recent.size > 1_000) recent.delete(recent.keys().next().value);
  logger[level](`${message}${suffix}`, ...args);
  return true;
}

function clearLogDeduplicator() {
  recent.clear();
}

module.exports = { logDeduplicated, clearLogDeduplicator, WINDOW_MS };
