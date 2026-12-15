const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");

const dbPath = require.resolve("../src/db/client");
const neonPath = require.resolve("@neondatabase/serverless");
const previousDb = require.cache[dbPath];
const previousNeon = require.cache[neonPath];
const previousDatabaseUrl = process.env.DATABASE_URL;
let resultRows = [];
let queryError = null;
let lastQuery = "";
const fakeSql = (strings) => {
  lastQuery = strings.join(" ");
  if (queryError) throw queryError;
  return Promise.resolve([...resultRows]);
};
require.cache[neonPath] = {
  id: neonPath,
  filename: neonPath,
  loaded: true,
  exports: { neon: () => fakeSql },
  children: [],
  paths: Module._nodeModulePaths(path.dirname(neonPath)),
};
process.env.DATABASE_URL = "postgres://isolated-test.invalid/db";
delete require.cache[dbPath];
const { getVerificationTimeline } = require("../src/db/client");

function event(eventId) {
  return { event_id: eventId, created_at: new Date(`${eventId}T00:00:00Z`) };
}

test.beforeEach(() => {
  queryError = null;
  lastQuery = "";
  resultRows = [event("2026-06-02"), event("2026-06-01")];
});

test("timeline query limits newest records then returns them chronologically", async () => {
  const events = await getVerificationTimeline("guild-1", "AX-REF", { limit: 2 });
  assert.match(lastQuery, /ORDER BY created_at DESC/);
  assert.deepEqual(events.map((row) => row.event_id), ["2026-06-01", "2026-06-02"]);
});

test("timeline query propagates database errors instead of returning an empty history", async () => {
  queryError = new Error("database unavailable");
  await assert.rejects(getVerificationTimeline("guild-1", "AX-REF"), /database unavailable/);
});

test.after(() => {
  if (previousDb) require.cache[dbPath] = previousDb;
  else delete require.cache[dbPath];
  if (previousNeon) require.cache[neonPath] = previousNeon;
  else delete require.cache[neonPath];
  if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousDatabaseUrl;
});
