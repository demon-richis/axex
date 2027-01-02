const websiteUrl = require('./websiteUrl');
const { getPortalApiKey } = require('../config/runtime');
const { getPollingConfig } = require('../config/polling');
const dbHealth = require("./dbHealth");

const DEFAULT_SECONDS = 15;

let timer = null;
let clearTimer = clearInterval;
let inFlight = false;
let failing = false;
let stopping = false;

function intervalSeconds(env = process.env) {
  return getPollingConfig(env).outboxPollSeconds;
}

async function pollOutbox() {
  if (stopping || inFlight || dbHealth.isDbUnavailable()) return;
  inFlight = true;
  try {
    const apiKey = getPortalApiKey();
    const response = await fetch(websiteUrl('/api/bot/outbox'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify({ maxJobs: 5 }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
    const result = await response.json().catch(() => ({}));
    if (failing) {
      console.log('[Outbox] Portal reachable again.');
      failing = false;
    }
    if (result.delivered || result.retrying) {
      console.log(
        `[Outbox] delivered=${result.delivered || 0} retrying=${result.retrying || 0}`,
      );
    }
  } catch (error) {
    dbHealth.noteDbError(error);
    if (!failing) {
      console.warn(`[Outbox] Poll failed: ${error.message}`);
      failing = true;
    }
  } finally {
    inFlight = false;
  }
}

function startOutboxPoller(options = {}) {
  if (timer) return timer;
  stopping = false;
  if (
    !process.env.WEBSITE_URL ||
    !getPortalApiKey()
  ) {
    console.warn('[Outbox] WEBSITE_URL or API key missing; poller disabled.');
    return null;
  }
  const seconds = intervalSeconds();
  stopping = false;
  if (!options.managedPolling) {
    clearTimer = options.clearInterval || clearInterval;
    timer = (options.setInterval || setInterval)(
      () => void pollOutbox(),
      Number(options.intervalMs) > 0 ? Number(options.intervalMs) : seconds * 1000,
    );
    timer.unref?.();
    void pollOutbox();
  } else {
    return { managed: true };
  }
  console.log(options.managedPolling
    ? `[Outbox] Poller enabled; active interval ${seconds} second(s), idle maintenance polling`
    : `[Outbox] Poller enabled every ${seconds} second(s)`);
  return timer;
}

function stopOutboxPoller() {
  stopping = true;
  if (timer) clearTimer(timer);
  timer = null;
  return inFlight ? new Promise((resolve) => {
    const wait = () => inFlight ? setTimeout(wait, 10) : resolve();
    wait();
  }) : Promise.resolve();
}

module.exports = { pollOutbox, startOutboxPoller, stopOutboxPoller, intervalSeconds };
