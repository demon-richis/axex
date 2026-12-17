const test = require("node:test");
const assert = require("node:assert/strict");
const { Collection, PermissionFlagsBits, PermissionsBitField } = require("discord.js");
const { preflight } = require("../src/setup/autoSetup");
const { parsePrefixMessage } = require("../src/prefix/handler");
const messages = require("../src/config/messages/setup");
const { PROMPT_TTL_MS, isPromptExpired } = require("../src/events/channelSetupPrompt");

function guildWithRolePosition(botPosition, topPosition = 10) {
  const roles = new Collection();
  const everyone = { id: "guild-1", position: 0 };
  const botRole = { id: "bot-role", position: botPosition };
  const topRole = { id: "top-role", position: topPosition };
  roles.set(everyone.id, everyone);
  roles.set(botRole.id, botRole);
  roles.set(topRole.id, topRole);
  const permissions = new PermissionsBitField(Object.values(PermissionFlagsBits));
  return {
    id: "guild-1",
    roles: { cache: roles },
    members: { me: { permissions, roles: { highest: botRole } } },
  };
}

test("preflight blocks when Axex highest role is not the top role", async () => {
  await assert.rejects(() => preflight(guildWithRolePosition(5, 10)), (error) => {
    assert.equal(error.code, "BOT_ROLE_NOT_TOP");
    assert.equal(error.botPosition, 5);
    assert.equal(error.topPosition, 10);
    return true;
  });
});

test("prefix parser accepts dollar and bot-mention prefixes", () => {
  assert.deepEqual(parsePrefixMessage("$ignore list", "123"), {
    matched: true, command: "ignore", args: ["list"], mention: false,
  });
  assert.deepEqual(parsePrefixMessage("<@!123> repair", "123"), {
    matched: true, command: "repair", args: [], mention: true,
  });
});

test("setup complete output keeps each summary item on its own line", () => {
  const description = messages.success({
    settings: { guildName: "Test", raidThreshold: 10, raidAge: 30 },
    verifiedRoleId: "v",
    unverifiedRoleId: "u",
    quarantinedRoleId: "q",
    verifyChannelId: "vc",
    quarantineChannelId: "qc",
    logChannelId: "lc",
    channelsUpdated: 3,
    rolesCreated: ["Verified"],
    channelsCreated: ["#verify"],
  }).data.description;
  assert.match(description, /\*\*Created:\*\* `2`\n/);
  assert.match(description, /\*\*Reused:\*\* `0`\n/);
  assert.match(description, /\*\*Raid:\*\* `10\/30s`/);
  assert.doesNotMatch(description, /Created:.* · .*Reused/);
});

test("channel prompts expire after 24 hours", () => {
  const created = 1000;
  assert.equal(PROMPT_TTL_MS, 24 * 60 * 60 * 1000);
  assert.equal(isPromptExpired(created, created + PROMPT_TTL_MS), false);
  assert.equal(isPromptExpired(created, created + PROMPT_TTL_MS + 1), true);
});
