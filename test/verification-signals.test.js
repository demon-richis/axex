const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildVerificationSignals,
  profileSignals,
} = require("../src/utils/verificationSignals");

const DAY = 86_400_000;

function makeMember({ ageDays = 30, avatar = "avatar", ...userFields } = {}) {
  const now = Date.now();
  return {
    user: {
      createdTimestamp: now - ageDays * DAY,
      avatar,
      ...userFields,
    },
  };
}

test("critical signals take precedence over every lower level", () => {
  for (const intelligence of [
    { reasons: ["KNOWN_BAD_IP"] },
    { reasons: ["BLOCKLIST_HIT"] },
    { reasons: ["SAME_IP_AS_FLAGGED"] },
  ]) {
    assert.equal(
      buildVerificationSignals({
        member: makeMember(),
        config: {},
        state: {},
        intelligence,
      }).level,
      "critical",
    );
  }
});

test("accounts younger than the configured threshold are high and older accounts default to medium", () => {
  assert.equal(
    buildVerificationSignals({
      member: makeMember({ ageDays: 6 }),
      config: {},
      state: {},
    }).level,
    "high",
  );
  assert.equal(
    buildVerificationSignals({
      member: makeMember({ ageDays: 7 }),
      config: {},
      state: {},
    }).level,
    "medium",
  );
  assert.equal(
    buildVerificationSignals({
      member: makeMember({ ageDays: 30 }),
      config: {},
      state: {},
    }).level,
    "medium",
  );
  assert.equal(
    buildVerificationSignals({
      member: makeMember(),
      config: {},
      state: {},
      intelligence: { reasons: ["FLAGGED_USER_ALT"] },
    }).level,
    "high",
  );
  assert.equal(
    buildVerificationSignals({
      member: makeMember(),
      config: { raid_threshold: 5 },
      state: { raid_mode: true },
      recentJoinCount: 5,
    }).level,
    "high",
  );
  assert.equal(
    buildVerificationSignals({
      member: makeMember({ ageDays: 3, avatar: "custom-avatar" }),
      config: { min_account_age: 7 },
      state: {},
    }).level,
    "high",
  );
  assert.equal(
    buildVerificationSignals({
      member: makeMember(),
      config: {},
      state: {},
      intelligence: { recommendation: "challenge" },
    }).level,
    "medium",
  );
});

test("older accounts default to medium and auto excludes accounts younger than the threshold", () => {
  const older = buildVerificationSignals({
    member: makeMember(),
    config: {},
    state: {},
  });
  assert.equal(older.level, "medium");

  const candidate = buildVerificationSignals({
    member: makeMember({ ageDays: 8, avatarDecorationData: { asset: "decoration" } }),
    config: { auto_verify_enabled: true },
    state: {},
  });
  assert.equal(candidate.level, "auto");
  assert.equal(candidate.autoCandidate, true);
  assert.equal(candidate.profileSignals.avatarDecoration, true);

  const youngCandidate = buildVerificationSignals({
    member: makeMember({ ageDays: 0, avatarDecorationData: { asset: "decoration" } }),
    config: { auto_verify_enabled: true },
    state: {},
  });
  assert.equal(youngCandidate.autoCandidate, true);
  assert.equal(youngCandidate.level, "high");
});

test("Discord profile features are optional and throwing accessors do not crash", () => {
  const user = {};
  Object.defineProperty(user, "avatarDecorationData", {
    get() {
      throw new Error("not supported");
    },
  });
  Object.defineProperty(user, "avatarDecorationURL", {
    get() {
      throw new Error("not supported");
    },
  });
  assert.deepEqual(profileSignals(user), {});
});
