const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { intervalSeconds } = require("../src/utils/outboxPoller");
const { roleRetryIntervalMs } = require("../src/utils/webhookReceiver");

test("bot polling cadences have safe defaults and hard upper/lower bounds", () => {
  assert.equal(intervalSeconds({}), 15);
  assert.equal(intervalSeconds({ OUTBOX_POLL_SECONDS: "1" }), 2);
  assert.equal(intervalSeconds({ OUTBOX_POLL_SECONDS: "900" }), 60);
  assert.equal(roleRetryIntervalMs({}), 15_000);
  assert.equal(roleRetryIntervalMs({ ROLE_RETRY_INTERVAL_MS: "1" }), 10_000);
  assert.equal(roleRetryIntervalMs({ ROLE_RETRY_INTERVAL_MS: "900000" }), 60_000);
});

test("outbox polling is disabled without endpoint or directional key configuration", () => {
  const names = ["WEBSITE_URL", "BOT_TO_PORTAL_KEY", "AXEX_BOT_API_KEY", "WEBSITE_API_KEY"];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  try {
    assert.equal(require("../src/utils/outboxPoller").startOutboxPoller(), null);
  } finally {
    for (const name of names) {
      if (previous.get(name) === undefined) delete process.env[name];
      else process.env[name] = previous.get(name);
    }
  }
});

test("outbox poller preserves interval injection without making a real request", async () => {
  const names = ["WEBSITE_URL", "BOT_TO_PORTAL_KEY", "AXEX_BOT_API_KEY", "WEBSITE_API_KEY"];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  const originalFetch = global.fetch;
  let intervalMs;
  process.env.WEBSITE_URL = "https://portal.example.invalid";
  process.env.BOT_TO_PORTAL_KEY = "x".repeat(40);
  delete process.env.AXEX_BOT_API_KEY;
  delete process.env.WEBSITE_API_KEY;
  global.fetch = async () => ({ ok: true, async json() { return {}; } });
  try {
    const poller = require("../src/utils/outboxPoller");
    poller.startOutboxPoller({
      intervalMs: 1_234,
      setInterval(_callback, ms) {
        intervalMs = ms;
        return { unref() {} };
      },
      clearInterval() {},
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(intervalMs, 1_234);
    await poller.stopOutboxPoller();
  } finally {
    global.fetch = originalFetch;
    for (const name of names) {
      if (previous.get(name) === undefined) delete process.env[name];
      else process.env[name] = previous.get(name);
    }
  }
});

test("deployment documentation names Portal ownership and excludes external keepalive schedules", () => {
  const docs = fs.readFileSync("CATALYST_DEPLOYMENT.md", "utf8");
  assert.match(docs, /Portal owns `\/api\/bot\/outbox`/);
  assert.match(docs, /does not schedule keepalive requests/);
  assert.match(docs, /No Catalyst cron job is required/);
});
