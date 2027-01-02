const test = require("node:test");
const assert = require("node:assert/strict");
const { createRoleUpdateRetryWorker } = require("../src/utils/roleUpdateRetryWorker");
const { clearLogDeduplicator } = require("../src/utils/logDeduplicator");

function clientFor(member) {
  const guild = { members: { async fetch() { return member; } } };
  return { isReady: () => true, guilds: { async fetch() { return guild; } } };
}

test("Discord role failure is scheduled and a later successful retry is acknowledged", async () => {
  let row = { id: 1, guild_id: "g", user_id: "u", attempt_count: 0, claim_token: "claim-1" };
  let claims = 0;
  const calls = [];
  const member = { user: { tag: "user" }, roles: { cache: new Set(), async add() { if (calls.push("role"), calls.filter((item) => item === "role").length === 1) throw new Error("Discord unavailable"); } } };
  const store = {
    async getPendingRoleUpdateRetries() { claims += 1; return row ? [{ ...row }] : []; },
    async failRoleUpdateRetry(id, token) { calls.push(["fail", id, token]); row = { ...row, attempt_count: 1, claim_token: "claim-2" }; return true; },
    async completeRoleUpdateRetry(id, token) { calls.push(["complete", id, token]); row = null; return true; },
  };
  const worker = createRoleUpdateRetryWorker({ client: clientFor(member), store, applyRoles: async (current, retry) => {
    if (!current.roles.cache.has("verified")) await current.roles.add("verified");
    calls.push(["applied", retry.claim_token]);
  }, afterSuccess: async () => calls.push("success") });
  await worker.process();
  await worker.process();
  assert.equal(claims, 2);
  const transitions = calls.filter((item) => Array.isArray(item) && ["fail", "complete"].includes(item[0]));
  assert.deepEqual(transitions.map((item) => item[0]), ["fail", "complete"]);
  assert.ok(calls.includes("success"));
});

test("acknowledgement and retry scheduling database failures leave the lease reclaimable", async () => {
  clearLogDeduplicator();
  const logs = [];
  const worker = createRoleUpdateRetryWorker({
    client: clientFor({ roles: { cache: new Set(), async add() {} } }),
    store: {
      async getPendingRoleUpdateRetries() { return [{ id: 9, guild_id: "g", user_id: "u", attempt_count: 1, claim_token: "claim" }]; },
      async completeRoleUpdateRetry() { throw Object.assign(new Error("db down"), { code: "DB_DOWN" }); },
      async failRoleUpdateRetry() { throw Object.assign(new Error("db down"), { code: "DB_DOWN" }); },
    },
    applyRoles: async () => {},
    logger: { error: (...args) => logs.push(args), warn() {} },
  });
  await worker.process();
  assert.equal(logs.length, 2);
  assert.deepEqual(logs.map((entry) => entry.at(-1).code), ["DB_DOWN", "DB_DOWN"]);
});

test("failed role retries schedule the next run using the persisted backoff delay", async () => {
  const delays = [];
  const worker = createRoleUpdateRetryWorker({
    client: clientFor({ roles: { cache: new Set(), async add() { throw new Error("Discord unavailable"); } } }),
    store: {
      async getPendingRoleUpdateRetries() {
        return [{ id: 11, guild_id: "g", user_id: "u", attempt_count: 0, claim_token: "claim" }];
      },
      async failRoleUpdateRetry() { return true; },
    },
    applyRoles: async (member) => member.roles.add("verified"),
    onRetryScheduled: (delayMs) => delays.push(delayMs),
  });
  await worker.process();
  assert.deepEqual(delays, [30_000]);
});

test("stopping a worker prevents later claims and waits for its active pass", async () => {
  let release;
  let claims = 0;
  const started = new Promise((resolve) => { release = resolve; });
  const worker = createRoleUpdateRetryWorker({
    client: clientFor({ roles: { cache: new Set(), async add() {} } }),
    store: { async getPendingRoleUpdateRetries() { claims += 1; await started; return []; } },
    applyRoles: async () => {},
  });
  const processing = worker.process();
  await new Promise((resolve) => setImmediate(resolve));
  const stopping = worker.stop();
  assert.equal(worker.stopping, true);
  assert.equal(await worker.process(), undefined);
  release();
  await Promise.all([processing, stopping]);
  assert.equal(claims, 1);
});
