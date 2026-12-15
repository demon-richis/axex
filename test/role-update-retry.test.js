const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { PGlite } = require("@electric-sql/pglite");
const { createRoleUpdateRetryStore } = require("../src/db/roleUpdateRetryStore");
const { applyRetryRoles } = require("../src/utils/webhookReceiver");

function sqlTag(database) {
  return async (strings, ...values) => {
    let text = strings[0];
    for (let i = 0; i < values.length; i += 1) text += `$${i + 1}${strings[i + 1]}`;
    return (await database.query(text, values)).rows;
  };
}

async function setup() {
  const db = new PGlite();
  await db.exec(fs.readFileSync("src/db/schema.sql", "utf8"));
  const migration = fs.readFileSync("src/db/migrations/20261215_role_update_retry_claims.sql", "utf8");
  await db.exec(migration);
  await db.exec(migration);
  await db.query(`INSERT INTO role_update_retries (guild_id,user_id,target_role_id) VALUES ('g','u','verified')`);
  return { db, store: createRoleUpdateRetryStore(() => sqlTag(db), { newToken: (() => { let i = 0; return () => `claim-${++i}`; })(), logger: { error() {} } }) };
}

test("concurrent workers atomically claim a due retry once", async () => {
  const { db, store } = await setup();
  const [first, second] = await Promise.all([store.claim(1), store.claim(1)]);
  assert.equal(first.length + second.length, 1);
  assert.equal((first[0] || second[0]).status, "claimed");
  await db.close();
});

test("expired claims are reclaimable and stale workers cannot acknowledge", async () => {
  const { db, store } = await setup();
  const [oldClaim] = await store.claim(1);
  await db.query("UPDATE role_update_retries SET lease_until = NOW() - INTERVAL '1 second' WHERE id = $1", [oldClaim.id]);
  const [newClaim] = await store.claim(1);
  assert.notEqual(newClaim.claim_token, oldClaim.claim_token);
  assert.equal(await store.complete(oldClaim.id, oldClaim.claim_token), false);
  assert.equal(await store.complete(newClaim.id, newClaim.claim_token), true);
  await db.close();
});

test("successful retry acknowledgement atomically reconciles its callback receipt", async () => {
  const { db, store } = await setup();
  await db.query("UPDATE role_update_retries SET reference_id='ref-1' WHERE id=1");
  await db.query(`INSERT INTO verification_callback_receipts
    (reference_id,guild_id,user_id,passed,payload_hash,status,claim_id)
    VALUES ('ref-1','g','u',true,'hash','retryable','callback-claim')`);
  const [claim] = await store.claim(1);
  assert.equal(await store.complete(claim.id, claim.claim_token, claim.reference_id), true);
  const receipt = (await db.query("SELECT status,completed_at FROM verification_callback_receipts WHERE reference_id='ref-1'")).rows[0];
  assert.equal(receipt.status, "completed");
  assert.ok(receipt.completed_at);
  await db.close();
});

test("failed role operations return to bounded backoff and terminal retries remain visible", async () => {
  const { db, store } = await setup();
  let [claim] = await store.claim(1);
  assert.equal(await store.fail(claim.id, claim.claim_token, "Discord unavailable", 0), true);
  let row = (await db.query("SELECT status,attempt_count,next_attempt_at,last_error FROM role_update_retries WHERE id=$1", [claim.id])).rows[0];
  assert.equal(row.status, "pending");
  assert.equal(row.attempt_count, 1);
  assert.match(row.last_error, /Discord unavailable/);
  await db.query("UPDATE role_update_retries SET next_attempt_at=NOW(), attempt_count=4 WHERE id=$1", [claim.id]);
  [claim] = await store.claim(1);
  assert.equal(await store.fail(claim.id, claim.claim_token, "still unavailable", 4), false);
  row = (await db.query("SELECT status,attempt_count FROM role_update_retries WHERE id=$1", [claim.id])).rows[0];
  assert.deepEqual(row, { status: "failed", attempt_count: 5 });
  await db.close();
});

test("claim database failures reject instead of appearing as an empty queue", async () => {
  const store = createRoleUpdateRetryStore(() => { throw new Error("database unavailable"); });
  await assert.rejects(store.claim(5), /database unavailable/);
});

test("already-correct roles are treated idempotently without Discord mutations", async () => {
  const mutations = [];
  const member = {
    roles: {
      cache: new Set(["verified"]),
      async add(role) { mutations.push(["add", role]); },
      async remove(role) { mutations.push(["remove", role]); },
    },
  };
  await applyRetryRoles(member, { remove_role_id: "unverified", target_role_id: "verified" });
  assert.deepEqual(mutations, []);
});
