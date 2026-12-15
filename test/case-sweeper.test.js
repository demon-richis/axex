const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");

const storeCalls = { getByCode: [] };
const rows = [];
let finalStatus = "expired";
const failLookups = new Set();
const caseStore = {
  async claimExpired(options) {
    storeCalls.claimExpired = options;
    return rows;
  },
  async getByCode(guildId, code) {
    storeCalls.getByCode.push({ guildId, code });
    if (failLookups.has(code)) throw new Error("database read failed");
    return { guild_id: guildId, case_code: code, status: finalStatus };
  },
  async getByReference() { return null; },
  async ensureForReference() { return null; },
  async saveState() { return null; },
};
const dbPath = require.resolve("../src/db/client");
const previousDb = require.cache[dbPath];
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    caseStore,
    getGuildConfig: async () => null,
    getVerificationTimeline: async () => [],
  },
  children: [],
  paths: Module._nodeModulePaths(path.dirname(dbPath)),
};
delete require.cache[require.resolve("../src/utils/liveUpdate")];
delete require.cache[require.resolve("../src/utils/caseSweeper")];

const { createCaseSweeper, EXPIRED_ACTION } = require("../src/utils/caseSweeper");

function makeRow(code, overrides = {}) {
  return {
    guild_id: "guild-1",
    user_id: "user-" + code,
    case_code: code,
    reference_id: "AX-" + code,
    log_channel_id: "log-channel",
    log_message_id: "log-message-" + code,
    ...overrides,
  };
}

function makeClient(member) {
  const guild = {
    id: "guild-1",
    name: "Test Server",
    members: {
      async fetch(userId) {
        return userId === member.id ? member : null;
      },
    },
  };
  return {
    guilds: {
      cache: new Map([["guild-1", guild]]),
      async fetch() { return guild; },
    },
  };
}

test("sweeper claims expired rows, updates logged cases, and sends a tagged DM", async () => {
  finalStatus = "expired";
  rows.splice(0, rows.length, makeRow("12345678"), makeRow("12345679", {
    log_channel_id: null,
    log_message_id: null,
  }));
  storeCalls.getByCode.length = 0;
  let updateCalls = 0;
  const sent = [];
  const member = {
    id: "user-12345678",
    async send(payload) { sent.push(payload); },
  };
  const sweeper = createCaseSweeper(makeClient(member), {
    sendLiveUpdate: async (_guild, data) => {
      updateCalls += 1;
      assert.deepEqual(data, {
        logType: "expired",
        caseCode: "12345678",
        referenceId: "AX-12345678",
        userId: "user-12345678",
      });
    },
  });

  const result = await sweeper.sweep();

  assert.equal(result.length, 2);
  assert.deepEqual(storeCalls.claimExpired, { graceSeconds: 120, limit: 50 });
  assert.equal(updateCalls, 1);
  assert.equal(storeCalls.getByCode.length, 1);
  assert.equal(sent.length, 1);
  const payload = sent[0];
  assert.match(payload.embeds[0].data.description, /Verification Expired/);
  const tag = payload.components[0].toJSON().components[0];
  assert.equal(tag.disabled, true);
  assert.equal(tag.label, "- Test Server");
  sweeper.stop();
});

test("never-opened verification cases are marked only and produce no log update or DM", async () => {
  finalStatus = "expired";
  rows.splice(0, rows.length, makeRow("22345678", {
    log_channel_id: null,
    log_message_id: null,
  }));
  storeCalls.getByCode.length = 0;
  let updates = 0;
  let memberFetches = 0;
  const member = {
    id: "user-22345678",
    async send() { throw new Error("never-opened case must not DM"); },
  };
  const guild = makeClient(member).guilds.cache.get("guild-1");
  guild.members.fetch = async () => {
    memberFetches += 1;
    return member;
  };
  const sweeper = createCaseSweeper({ guilds: { cache: new Map([["guild-1", guild]]) } }, {
    sendLiveUpdate: async () => { updates += 1; },
  });

  await sweeper.sweep();

  assert.equal(updates, 0);
  assert.equal(memberFetches, 0);
  assert.equal(storeCalls.getByCode.length, 0);
  sweeper.stop();
});

test("sweeper does not send an expiry DM when a completion callback already finalized the case", async () => {
  rows.splice(0, rows.length, makeRow("32345678"));
  finalStatus = "verified";
  let updates = 0;
  let sends = 0;
  const member = {
    id: "user-32345678",
    async send() { sends += 1; },
  };
  const sweeper = createCaseSweeper(makeClient(member), {
    sendLiveUpdate: async () => { updates += 1; },
  });

  await sweeper.sweep();

  assert.equal(updates, 1);
  assert.equal(sends, 0);
  assert.deepEqual(storeCalls.getByCode.at(-1), {
    guildId: "guild-1",
    code: "32345678",
  });
  sweeper.stop();
});

test("one expired-case database read failure does not abort later cases", async () => {
  rows.splice(0, rows.length, makeRow("72345678"), makeRow("72345679"));
  failLookups.add("72345678");
  finalStatus = "expired";
  const sent = [];
  const guild = {
    id: "guild-1",
    name: "Test Server",
    members: { async fetch(userId) { return { async send() { sent.push(userId); } }; } },
  };
  const sweeper = createCaseSweeper({ guilds: { cache: new Map([["guild-1", guild]]) } }, {
    sendLiveUpdate: async () => {},
  });
  try {
    await sweeper.sweep();
    assert.deepEqual(sent, ["user-72345679"]);
  } finally {
    failLookups.clear();
    await sweeper.stop();
  }
});

test.after(() => {
  if (previousDb) require.cache[dbPath] = previousDb;
  else delete require.cache[dbPath];
  delete require.cache[require.resolve("../src/utils/liveUpdate")];
  delete require.cache[require.resolve("../src/utils/caseSweeper")];
});


test("expiry is mark-only and the unref'd 60-second sweeper prevents overlapping runs", async () => {
  assert.equal(EXPIRED_ACTION, "mark");
  let scheduled;
  let intervalMs = null;
  let unrefCalled = false;
  let clearCalled = false;
  let claimCalls = 0;
  let releaseClaim;
  let resolveStarted;
  const started = new Promise((resolve) => { resolveStarted = resolve; });
  const sweeper = createCaseSweeper({ guilds: { cache: new Map() } }, {
    claimExpired: async () => {
      claimCalls += 1;
      resolveStarted();
      return new Promise((resolve) => { releaseClaim = resolve; });
    },
    sendLiveUpdate: async () => {},
    setInterval(callback, ms) {
      scheduled = callback;
      intervalMs = ms;
      return { unref() { unrefCalled = true; } };
    },
    clearInterval() { clearCalled = true; },
  });

  sweeper.start();
  await started;
  assert.equal(intervalMs, 60_000);
  assert.equal(unrefCalled, true);
  await sweeper.sweep();
  assert.equal(claimCalls, 1, "overlapping sweeps must not claim rows twice");

  releaseClaim([]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(typeof scheduled, "function");
  sweeper.stop();
  assert.equal(clearCalled, true);
});



test("menu expiry disables once, retries failed edits, and marks deleted messages", async () => {
  const dueRows = [makeRow("42345678", { id: "row-1" }), makeRow("42345679", { id: "row-2" })];
  const edits = new Map();
  const marked = [];
  let clock = 1000;
  const sweeper = createCaseSweeper({ guilds: { cache: new Map([["guild-1", {}]]) } }, {
    claimExpired: async () => [],
    listMenuExpiry: async () => dueRows,
    markMenuDisabled: async (id) => { marked.push(id); },
    disableCaseMenu: async (_guild, row) => {
      edits.set(row.id, (edits.get(row.id) || 0) + 1);
      if (row.case_code === "42345678" && edits.get(row.id) === 1) return "failed";
      return row.case_code === "42345679" ? "missing" : "disabled";
    },
    now: () => clock,
    menuCheckEveryMs: 100,
  });

  await sweeper.sweep();
  assert.deepEqual(marked, [dueRows[1].id]);
  await sweeper.sweep();
  assert.equal(edits.get(dueRows[0].id), 1, "expiry lookup must be throttled");
  clock += 100;
  await sweeper.sweep();
  assert.equal(edits.get(dueRows[0].id), 2, "failed edit is retried");
  assert.equal(edits.get(dueRows[1].id), 2);
  assert.deepEqual(marked, [dueRows[1].id, dueRows[0].id, dueRows[1].id]);
  sweeper.stop();
});

test("menu expiry is skipped when only claimExpired is injected", async () => {
  let claims = 0;
  const sweeper = createCaseSweeper({ guilds: { cache: new Map() } }, {
    claimExpired: async () => { claims += 1; return []; },
  });
  await sweeper.sweep();
  assert.equal(claims, 1);
  sweeper.stop();
});

test("one menu row failure is isolated and later rows still update", async () => {
  const dueRows = [
    makeRow("62345678", { id: "menu-first" }),
    makeRow("62345679", { id: "menu-second" }),
    makeRow("62345680", { id: "menu-third" }),
  ];
  const marked = [];
  const sweeper = createCaseSweeper({ guilds: { cache: new Map([ ["guild-1", {}] ]) } }, {
    claimExpired: async () => [],
    listMenuExpiry: async () => dueRows,
    markMenuDisabled: async (id) => {
      marked.push(id);
      if (id === "menu-third") throw new Error("database update failed");
      return id === "menu-second" ? null : { id };
    },
    disableCaseMenu: async (_guild, row) => {
      if (row.id === "menu-first") throw new Error("Discord edit failed");
      return "disabled";
    },
    menuCheckEveryMs: 0,
  });
  await sweeper.sweepMenus();
  assert.deepEqual(marked, ["menu-second", "menu-third"]);
  await sweeper.stop();
});

test("review timeout quarantines once and resolves the case buttons", async () => {
  const member = {
    id: "user-review",
    user: { tag: "review-user#0001" },
    async send() {},
  };
  const guild = makeClient(member).guilds.cache.get("guild-1");
  const reviewRow = makeRow("52345678", { id: 52, user_id: member.id });
  const calls = [];
  const sweeper = createCaseSweeper(
    { guilds: { cache: new Map([["guild-1", guild]]) } },
    {
      claimExpired: async () => [],
      claimReviewTimeouts: async () => [reviewRow],
      finishReviewAction: async (input) => {
        calls.push(["finish", input]);
        return reviewRow;
      },
      releaseReviewAction: async (...input) => calls.push(["release", ...input]),
      updatePortalReview: async (...input) => calls.push(["portal", ...input]),
      getGuildConfig: async () => ({
        setup_done: true,
        unverified_role_id: "unverified",
        quarantined_role_id: "quarantined",
      }),
      quarantineMember: async (...input) => calls.push(["quarantine", ...input]),
      logReviewAction: async (...input) => calls.push(["audit", ...input]),
      sendLiveUpdate: async (_guild, data) => calls.push(["log", data]),
    },
  );

  const result = await sweeper.sweepReviewTimeouts();

  assert.equal(result.length, 1);
  assert.ok(calls.some(([name]) => name === "quarantine"));
  assert.ok(calls.some(([name]) => name === "portal"));
  assert.ok(calls.some(([name, data]) => name === "log" && data.logType === "reviewResolved"));
  assert.ok(calls.some(([name, data]) => name === "finish" && data.action === "timeout"));
  assert.equal(calls.some(([name]) => name === "release"), false);
  sweeper.stop();
});

test("member timeout sends the reminder before kicking the unfinished member", async () => {
  const actions = [];
  const member = {
    id: "user-member-timeout",
    user: { tag: "timeout-user#0001" },
    async send(payload) { actions.push(["reminder", payload]); },
    async kick(reason) { actions.push(["kick", reason]); },
  };
  const sweeper = createCaseSweeper(makeClient(member), {
    claimExpired: async () => [],
    claimVerificationReminders: async () => [
      {
        id: 71,
        guild_id: "guild-1",
        user_id: member.id,
        summary: { memberTimeout: { timeoutMinutes: 15, reminderMinutes: 10 } },
      },
    ],
    finishVerificationReminder: async (_id, sent) => actions.push(["reminderSaved", sent]),
    claimMemberVerificationTimeouts: async () => [
      { id: 72, guild_id: "guild-1", user_id: member.id, reference_id: "AX-TIMEOUT" },
    ],
    finishMemberVerificationTimeout: async (id) => {
      actions.push(["finished", id]);
      return { id };
    },
    releaseMemberVerificationTimeout: async (...args) => actions.push(["released", ...args]),
    logReviewAction: async (event) => actions.push(["audit", event.action]),
  });

  const result = await sweeper.sweepMemberTimeouts();

  assert.equal(result.reminders.length, 1);
  assert.equal(result.timeouts.length, 1);
  assert.equal(actions[0][0], "reminder");
  assert.match(actions[0][1].content, /kicked in 5 minutes/);
  assert.equal(actions[1][0], "reminderSaved");
  assert.deepEqual(actions[2], [
    "kick",
    "Verification was not completed before the configured timeout",
  ]);
  assert.deepEqual(actions[3], ["finished", 72]);
  assert.deepEqual(actions[4], ["audit", "VERIFICATION_TIMEOUT_KICK"]);
  sweeper.stop();
});
