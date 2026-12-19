const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DEFAULT_VERIFICATION_POLICY,
  buildVerificationPolicy,
} = require("../src/utils/verificationPolicy");

test("legacy guild settings map to the policy contract", () => {
  assert.deepEqual(buildVerificationPolicy({
    min_account_age: 14,
    verify_timeout: 120,
    vpn_check_enabled: false,
    honeypot_enabled: false,
    new_account_action: "strict",
    suspicious_action: "quarantine",
  }), {
    ...DEFAULT_VERIFICATION_POLICY,
    newAccountDays: 14,
    verifyTimeoutSeconds: 120,
    vpnAction: "allow",
    honeypotAction: "flag",
    newAccountAction: "review_flag",
    raidAction: "force_review_new_accounts",
  });
});

test("missing legacy settings preserve current verification behavior", () => {
  assert.deepEqual(buildVerificationPolicy({}), DEFAULT_VERIFICATION_POLICY);
});

test("honeypot shadow defaults true and only accepts booleans", () => {
  assert.equal(DEFAULT_VERIFICATION_POLICY.honeypotShadow, true);
  assert.equal(buildVerificationPolicy({ honeypot_shadow: false }).honeypotShadow, false);
  assert.equal(buildVerificationPolicy({ honeypotShadow: true }).honeypotShadow, true);
  assert.equal(buildVerificationPolicy({ honeypot_shadow: "false" }).honeypotShadow, true);
});

test("missing X0.2 columns preserve policy defaults while legacy settings still apply", () => {
  assert.deepEqual(buildVerificationPolicy({
    min_account_age: 21,
    verify_timeout: 90,
    vpn_check_enabled: false,
  }), {
    ...DEFAULT_VERIFICATION_POLICY,
    newAccountDays: 21,
    verifyTimeoutSeconds: 90,
    vpnAction: "allow",
  });
});

test("persisted verification policy columns map to the policy contract", () => {
  assert.deepEqual(buildVerificationPolicy({
    max_attempts: 6,
    cooldown_seconds: "60 / 3600",
    review_enabled: true,
    review_timeout_hours: 48,
    network_fail_mode: "open",
    auto_verify_enabled: true,
  }), {
    ...DEFAULT_VERIFICATION_POLICY,
    maxAttempts: 6,
    cooldownsSeconds: [60, 3600],
    reviewEnabled: true,
    reviewTimeoutHours: 48,
    networkFailMode: "open_flag",
    autoVerifyEnabled: true,
  });
});

test("full persisted policy columns override legacy settings with validated values", () => {
  assert.deepEqual(buildVerificationPolicy({
    cooldown_seconds: "180 / 10800",
    cooldown_seconds_1: 30,
    cooldown_seconds_2: 900,
    vpn_action: "challenge",
    honeypot_action: "ban",
    new_account_days: 14,
    new_account_action: "block",
    raid_action: "stricter_attempts",
    captcha_provider: "auto",
    orbit_difficulty: "extreme",
    vpn_check_enabled: true,
    honeypot_enabled: true,
    min_account_age: 7,
    suspicious_action: "flag",
  }), {
    ...DEFAULT_VERIFICATION_POLICY,
    cooldownsSeconds: [30, 900],
    vpnAction: "challenge",
    honeypotAction: "ban",
    newAccountDays: 14,
    newAccountAction: "block",
    raidAction: "stricter_attempts",
    captchaProvider: "auto",
    orbitDifficulty: "extreme",
  });
});

test("invalid or absent full policy columns preserve compatible defaults", () => {
  assert.deepEqual(buildVerificationPolicy({
    cooldown_seconds_1: null,
    cooldown_seconds_2: null,
    vpn_action: "invalid",
    honeypot_action: "invalid",
    new_account_days: null,
    raid_action: "invalid",
    captcha_provider: "invalid",
    orbit_difficulty: "invalid",
    min_account_age: 21,
    cooldown_seconds: "60 / 3600",
  }), {
    ...DEFAULT_VERIFICATION_POLICY,
    cooldownsSeconds: [60, 3600],
    newAccountDays: 21,
  });
});

test("policy bounds prevent unsafe legacy values", () => {
  const policy = buildVerificationPolicy({ min_account_age: 9999, verify_timeout: 1 });
  assert.equal(policy.newAccountDays, 365);
  assert.equal(policy.verifyTimeoutSeconds, 15);
});

test("member verification timeout defaults off and accepts bounded persisted values", () => {
  assert.equal(DEFAULT_VERIFICATION_POLICY.memberTimeoutMinutes, 0);
  assert.equal(DEFAULT_VERIFICATION_POLICY.timeoutReminderMinutes, 30);
  assert.deepEqual(
    {
      memberTimeoutMinutes: buildVerificationPolicy({
        verification_timeout_minutes: 90,
        verification_reminder_minutes: 45,
      }).memberTimeoutMinutes,
      timeoutReminderMinutes: buildVerificationPolicy({
        verification_timeout_minutes: 90,
        verification_reminder_minutes: 45,
      }).timeoutReminderMinutes,
    },
    { memberTimeoutMinutes: 90, timeoutReminderMinutes: 45 },
  );
  assert.equal(
    buildVerificationPolicy({ verification_timeout_minutes: 99_999 }).memberTimeoutMinutes,
    10_080,
  );
});

test("settings embed exposes all mapped policy controls", () => {
  const embeds = require("../src/config/messages");
  const description = embeds.setup.settings({
    max_attempts: 2,
    cooldown_seconds: "60 / 3600",
    vpn_check_enabled: false,
    honeypot_enabled: true,
    min_account_age: 14,
    new_account_action: "strict",
    verify_timeout: 120,
    review_enabled: true,
    suspicious_action: "quarantine",
    auto_verify_enabled: true,
    member_role_ids: ["role-1"],
  }).data.description;
  for (const expected of ["Attempts", "Cooldowns", "VPN action", "Honeypot", "New account", "Verify timeout", "Member timeout", "Review", "Raid action", "Auto verify", "Member roles"]) {
    assert.match(description, new RegExp(expected));
  }
});

test("networkFailMode only ever sends values the portal accepts (closed | open_flag)", () => {
  // The DB stores 'open'/'closed'; the portal's zod enum is ['closed', 'open_flag']. 'open' must be translated.
  assert.equal(buildVerificationPolicy({ network_fail_mode: "open" }).networkFailMode, "open_flag");
  assert.equal(buildVerificationPolicy({ network_fail_mode: "open_flag" }).networkFailMode, "open_flag");
  assert.equal(buildVerificationPolicy({ network_fail_mode: "closed" }).networkFailMode, "closed");
  assert.equal(buildVerificationPolicy({ network_fail_mode: "weird" }).networkFailMode, "closed");
  assert.equal(buildVerificationPolicy({}).networkFailMode, "closed");
});

test("startup policy-schema check warns when a new migration column is missing", async () => {
  const { checkVerificationPolicySchema } = require("../src/db/client");
  const warnings = [];
  const query = async () => [{ column_name: "max_attempts" }];
  const ready = await checkVerificationPolicySchema(query, {
    warn(message) { warnings.push(message); },
  });
  assert.equal(ready, false);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /cooldown_seconds_1/);
  assert.match(warnings[0], /captcha_provider/);
});
