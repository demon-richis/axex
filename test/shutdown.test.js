const test = require("node:test");
const assert = require("node:assert/strict");
const { createShutdownCoordinator } = require("../src/utils/shutdown");

test("shutdown drains started work before closing and repeated signals share one drain", async () => {
  let release;
  let drains = 0;
  let closes = 0;
  const operation = new Promise((resolve) => { release = resolve; });
  const shutdown = createShutdownCoordinator({
    drain: async () => { drains += 1; await operation; },
    close: () => { closes += 1; },
  });
  const first = shutdown();
  const second = shutdown();
  assert.equal(first, second);
  assert.equal(drains, 0, "drain begins asynchronously once");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(drains, 1);
  assert.equal(closes, 0);
  release();
  await first;
  assert.equal(closes, 1);
});

test("shutdown timeout closes resources without waiting forever", async () => {
  const logs = [];
  let closes = 0;
  const shutdown = createShutdownCoordinator({
    drain: () => new Promise(() => {}),
    close: () => { closes += 1; },
    timeoutMs: 10,
    logger: { error: (...args) => logs.push(args) },
  });
  await shutdown();
  assert.equal(closes, 1);
  assert.match(logs[0][0], /drain timed out/);
  assert.match(logs[0][0], /reclaimable/);
});

test("drain errors are reported and resources still close", async () => {
  const logs = [];
  let closes = 0;
  const shutdown = createShutdownCoordinator({
    drain: async () => { throw Object.assign(new Error("sensitive detail"), { code: "DB_DOWN" }); },
    close: () => { closes += 1; },
    logger: { error: (...args) => logs.push(args) },
  });
  await shutdown();
  assert.equal(closes, 1);
  assert.deepEqual(logs, [["[Axex] Shutdown drain failed:", "DB_DOWN"]]);
});
