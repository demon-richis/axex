const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { intervalSeconds } = require("../src/utils/outboxPoller");
const { roleRetryIntervalMs } = require("../src/utils/webhookReceiver");

test("bot polling cadences have safe defaults and hard upper/lower bounds", () => {
  assert.equal(intervalSeconds({}), 5);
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

test("deployment documentation names Portal ownership and excludes external keepalive schedules", () => {
  const docs = fs.readFileSync("CATALYST_DEPLOYMENT.md", "utf8");
  assert.match(docs, /Portal owns `\/api\/bot\/outbox`/);
  assert.match(docs, /does not schedule keepalive requests/);
  assert.match(docs, /No Catalyst cron job is required/);
});
