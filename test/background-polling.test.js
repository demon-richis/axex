const test = require("node:test");
const assert = require("node:assert/strict");
const { createBackgroundPolling, scheduleDueWakeup, scheduleRoleRetryWakeup } = require("../src/utils/backgroundPolling");
const { markActivity, isActive, resetActivity } = require("../src/utils/activity");
const health = require("../src/utils/dbHealth");
const { scheduleEnqueuedRoleRetry } = require("../src/utils/webhookReceiver");

class FakeTimers {
  constructor() {
    this.now = 10;
    this.nextId = 1;
    this.tasks = new Map();
  }
  add(callback, delay, repeat) {
    const timer = {
      id: this.nextId++,
      callback,
      delay,
      repeat,
      nextAt: this.now + delay,
      unref() {},
    };
    this.tasks.set(timer.id, timer);
    return timer;
  }
  setInterval = (callback, delay) => this.add(callback, delay, true);
  setTimeout = (callback, delay) => this.add(callback, delay, false);
  clearInterval = (timer) => this.tasks.delete(timer?.id);
  clearTimeout = (timer) => this.tasks.delete(timer?.id);
  intervalDelays() {
    return [...this.tasks.values()].filter((timer) => timer.repeat).map((timer) => timer.delay);
  }
  timeoutDelays() {
    return [...this.tasks.values()].filter((timer) => !timer.repeat).map((timer) => timer.delay);
  }
  async fire(timer) {
    if (!timer || !this.tasks.has(timer.id)) return;
    this.now = Math.max(this.now, timer.nextAt);
    if (timer.repeat) timer.nextAt += timer.delay;
    else this.tasks.delete(timer.id);
    timer.callback();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  }
  async flush() {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function config() {
  return {
    maintenanceIntervalMs: 90_000,
    activeWindowMs: 600_000,
    sweepActiveIntervalMs: 60_000,
    roleRetryIntervalMs: 15_000,
    outboxPollSeconds: 15,
    heartbeatIntervalMs: 90_000,
    dbBackoffMaxMs: 1_800_000,
  };
}

test.afterEach(() => {
  health.resetDbHealth();
  resetActivity();
});

test("idle mode uses one maintenance timer and runs all jobs sequentially", async () => {
  const timers = new FakeTimers();
  const order = [];
  let releaseSweep;
  let sweepCount = 0;
  const polling = createBackgroundPolling({
    config: config(),
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    now: () => timers.now,
    sweep: async () => {
      sweepCount += 1;
      order.push("sweep");
      if (sweepCount === 2) await new Promise((resolve) => { releaseSweep = resolve; });
    },
    processRetries: async () => order.push("retries"),
    heartbeat: async () => order.push("heartbeat"),
    pollOutbox: async () => order.push("outbox"),
    cleanup: async () => order.push("cleanup"),
  });
  polling.start();
  await polling.inFlight;
  assert.deepEqual(timers.intervalDelays(), [90_000]);
  assert.deepEqual(order, ["sweep", "retries", "heartbeat", "outbox", "cleanup"]);

  order.length = 0;
  const tick = polling.runAll();
  await timers.flush();
  assert.deepEqual(order, ["sweep"]);
  const duplicateTick = polling.runAll();
  assert.equal(tick, duplicateTick, "maintenance runs do not overlap");
  releaseSweep();
  await tick;
  assert.deepEqual(order, ["sweep", "retries", "heartbeat", "outbox", "cleanup"]);
  await polling.stop();
});

test("activity switches to active intervals for its window, then returns to idle", async () => {
  const timers = new FakeTimers();
  const polling = createBackgroundPolling({
    config: config(),
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    now: () => timers.now,
    sweep: async () => {},
  });
  polling.start();
  await polling.inFlight;
  markActivity(timers.now);
  assert.equal(isActive(timers.now, config().activeWindowMs), true);
  assert.deepEqual(timers.intervalDelays().sort((a, b) => a - b), [15_000, 15_000, 60_000, 60_000]);
  timers.now += config().activeWindowMs;
  const activeCheck = [...timers.tasks.values()].filter((timer) => timer.repeat && timer.delay === 60_000).at(-1);
  await timers.fire(activeCheck);
  assert.equal(isActive(timers.now, config().activeWindowMs), false);
  assert.deepEqual(timers.intervalDelays(), [90_000]);
  await polling.stop();
});

test("due-time and role retry wakeups fire while idle and are cleared on stop", async () => {
  const timers = new FakeTimers();
  const calls = [];
  scheduleDueWakeup("member-timeout-test", timers.now + 5_000, "memberTimeout");
  scheduleDueWakeup("review-timeout-test", timers.now + 6_000, "reviewTimeout");
  const polling = createBackgroundPolling({
    config: config(),
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    now: () => timers.now,
    sweep: async () => {},
    sweepMemberTimeouts: async () => calls.push("member timeout"),
    sweepReviewTimeouts: async () => calls.push("review timeout"),
    processRetries: async () => calls.push("retry"),
  });
  polling.start();
  await polling.inFlight;
  calls.length = 0;
  scheduleRoleRetryWakeup(5_000);
  const due = [...timers.tasks.values()].find((timer) => !timer.repeat && timer.delay === 10_000);
  const reviewDue = [...timers.tasks.values()].find((timer) => !timer.repeat && timer.delay === 11_000);
  const retry = [...timers.tasks.values()].find((timer) => !timer.repeat && timer.delay === 5_000);
  await timers.fire(retry);
  await timers.fire(due);
  await timers.fire(reviewDue);
  assert.deepEqual(calls, ["retry", "member timeout", "review timeout"]);
  scheduleDueWakeup("pending-stop-test", timers.now + 300_000, "reviewTimeout");
  assert.ok(timers.timeoutDelays().length);
  await polling.stop();
  assert.equal(timers.tasks.size, 0);
});

test("enqueuing a role retry marks activity and kicks the worker immediately", async () => {
  const timers = new FakeTimers();
  const calls = [];
  const polling = createBackgroundPolling({
    config: config(),
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    now: () => timers.now,
    sweep: async () => {},
    processRetries: async () => calls.push("retry"),
  });
  polling.start();
  await polling.inFlight;
  calls.length = 0;
  assert.equal(scheduleEnqueuedRoleRetry(123), true);
  assert.equal(isActive(), true);
  const kick = [...timers.tasks.values()].find((timer) => !timer.repeat && timer.delay === 0);
  await timers.fire(kick);
  assert.deepEqual(calls, ["retry"]);
  assert.equal(scheduleEnqueuedRoleRetry(null), false);
  await polling.stop();
});

test("startup performs one catch-up pass across all maintenance jobs", async () => {
  const timers = new FakeTimers();
  const calls = [];
  const polling = createBackgroundPolling({
    config: config(),
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    now: () => timers.now,
    sweep: async () => calls.push("sweep"),
    processRetries: async () => calls.push("retries"),
    heartbeat: async () => calls.push("heartbeat"),
    pollOutbox: async () => calls.push("outbox"),
    cleanup: async () => calls.push("cleanup"),
  });
  polling.start();
  await polling.inFlight;
  assert.deepEqual(calls, ["sweep", "retries", "heartbeat", "outbox", "cleanup"]);
  await polling.stop();
});

test("quota backoff skips maintenance jobs until one successful probe", async () => {
  const timers = new FakeTimers();
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  health.noteDbError({ status: 402 }, now);
  const calls = [];
  health.setProbe(async () => calls.push("probe"));
  const polling = createBackgroundPolling({
    config: config(),
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    now: () => timers.now,
    sweep: async () => calls.push("sweep"),
  });
  polling.start();
  await polling.inFlight;
  assert.deepEqual(calls, []);
  now = health.retryAt;
  await polling.runAll();
  assert.deepEqual(calls, ["probe", "sweep"]);
  assert.equal(health.isDbUnavailable(), false);
  await polling.stop();
  Date.now = originalNow;
});
