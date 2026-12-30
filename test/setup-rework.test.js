const test = require("node:test");
const assert = require("node:assert/strict");
const { Collection, EmbedBuilder, PermissionFlagsBits, PermissionsBitField } = require("discord.js");
const { preflight, setVerificationRolePositions } = require("../src/setup/autoSetup");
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

test("role positioning uses the refreshed bot role position after creating roles", async () => {
  const roleCache = new Collection([
    ["verified", { id: "verified", position: 1 }],
    ["unverified", { id: "unverified", position: 2 }],
    ["quarantined", { id: "quarantined", position: 3 }],
    ["bot", { id: "bot", position: 1 }],
  ]);
  const botHighest = roleCache.get("bot");
  let positions;
  const guild = {
    roles: {
      cache: roleCache,
      async fetch() {
        botHighest.position = 5;
      },
      async setPositions(nextPositions) {
        positions = nextPositions;
        for (const { role, position } of nextPositions)
          roleCache.get(role).position = position;
      },
    },
    members: {
      async fetchMe() {
        return { roles: { highest: botHighest } };
      },
    },
  };

  await setVerificationRolePositions(guild, {
    verified: roleCache.get("verified"),
    unverified: roleCache.get("unverified"),
    quarantined: roleCache.get("quarantined"),
  });

  assert.deepEqual(
    positions.map(({ role, position }) => [role, position]),
    [["quarantined", 4], ["unverified", 3], ["verified", 2]],
  );
});

test("role positioning uses raw Discord hierarchy positions when cached positions diverge", async () => {
  const roleCache = new Collection([
    ["verified", { id: "verified", position: 3, rawPosition: 3 }],
    ["unverified", { id: "unverified", position: 2, rawPosition: 2 }],
    ["quarantined", { id: "quarantined", position: 1, rawPosition: 1 }],
    ["bot", { id: "bot", name: "Axex", position: 17, rawPosition: 14 }],
  ]);
  const botHighest = roleCache.get("bot");
  let positions;
  const guild = {
    roles: {
      cache: roleCache,
      async fetch() {},
      async setPositions(nextPositions) {
        positions = nextPositions;
        for (const { role, position } of nextPositions)
          roleCache.get(role).rawPosition = position;
      },
    },
    members: {
      async fetchMe() {
        return { roles: { highest: botHighest } };
      },
    },
  };

  await setVerificationRolePositions(guild, {
    verified: roleCache.get("verified"),
    unverified: roleCache.get("unverified"),
    quarantined: roleCache.get("quarantined"),
  });

  assert.deepEqual(
    positions.map(({ role, position }) => [role, position]),
    [["quarantined", 13], ["unverified", 12], ["verified", 11]],
  );
});

test("role positioning skips the API call when roles are already in the requested positions", async () => {
  const roleCache = new Collection([
    ["verified", { id: "verified", position: 1 }],
    ["unverified", { id: "unverified", position: 2 }],
    ["quarantined", { id: "quarantined", position: 3 }],
    ["bot", { id: "bot", position: 4 }],
  ]);
  const botHighest = roleCache.get("bot");
  let positionUpdates = 0;
  const guild = {
    roles: {
      cache: roleCache,
      async fetch() {},
      async setPositions() {
        positionUpdates += 1;
      },
    },
    members: {
      async fetchMe() {
        return { roles: { highest: botHighest } };
      },
    },
  };

  await setVerificationRolePositions(guild, {
    verified: roleCache.get("verified"),
    unverified: roleCache.get("unverified"),
    quarantined: roleCache.get("quarantined"),
  });

  assert.equal(positionUpdates, 0);
});

test("role positioning explains when setup roles are above Axex", async () => {
  const roleCache = new Collection([
    ["verified", { id: "verified", name: "Verified", position: 5 }],
    ["unverified", { id: "unverified", name: "Unverified", position: 6 }],
    ["quarantined", { id: "quarantined", name: "Quarantined", position: 7 }],
    ["bot", { id: "bot", name: "Axex", position: 4 }],
  ]);
  const botHighest = roleCache.get("bot");
  let positionUpdates = 0;
  const guild = {
    roles: {
      cache: roleCache,
      async fetch() {},
      async setPositions() {
        positionUpdates += 1;
      },
    },
    members: {
      async fetchMe() {
        return { roles: { highest: botHighest } };
      },
    },
  };

  await assert.rejects(
    () =>
      setVerificationRolePositions(guild, {
        verified: roleCache.get("verified"),
        unverified: roleCache.get("unverified"),
        quarantined: roleCache.get("quarantined"),
      }),
    /Axex's highest role \(Axex, position 4\) must be above Quarantined \(position 7\), Unverified \(position 6\), Verified \(position 5\)/,
  );
  assert.equal(positionUpdates, 0);
});

test("role positioning diagnostics include effective permissions and role editability", async () => {
  const roleCache = new Collection([
    ["verified", { id: "verified", name: "Verified", position: 3, managed: false, editable: true }],
    ["unverified", { id: "unverified", name: "Unverified", position: 2, managed: false, editable: true }],
    ["quarantined", { id: "quarantined", name: "Quarantined", position: 1, managed: false, editable: true }],
    ["bot", { id: "bot", name: "Axex", position: 17, rawPosition: 17 }],
  ]);
  const botHighest = roleCache.get("bot");
  const guild = {
    roles: {
      cache: roleCache,
      async fetch() {},
      async setPositions() {
        throw Object.assign(new Error("Missing Permissions"), { code: 50013 });
      },
    },
    members: {
      async fetchMe() {
        return {
          permissions: { has: () => true },
          roles: { highest: botHighest },
        };
      },
    },
  };

  await assert.rejects(
    () =>
      setVerificationRolePositions(guild, {
        verified: roleCache.get("verified"),
        unverified: roleCache.get("unverified"),
        quarantined: roleCache.get("quarantined"),
      }),
    (error) => {
      assert.equal(error.code, 50013);
      assert.match(error.message, /Manage Roles=true, Administrator=true/);
      assert.match(error.message, /Quarantined \(quarantined\): 1 -> 16 \(managed=false, editable=true\)/);
      return true;
    },
  );
});

test("prefix parser accepts dollar and bot-mention prefixes", () => {
  assert.deepEqual(parsePrefixMessage("$ignore list", "123"), {
    matched: true, command: "ignore", argumentString: "list", args: ["list"], mention: false,
  });
  assert.deepEqual(parsePrefixMessage("<@!123> repair", "123"), {
    matched: true, command: "repair", argumentString: "", args: [], mention: true,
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

test("setup message helpers send embeds and payloads without nesting components in embeds", async () => {
  const resources = { roles: [], channels: [] };
  const guild = {
    members: { me: { roles: { highest: { position: 5 } } } },
    roles: {
      cache: new Collection([
        ["role-1", { id: "role-1", name: "Member", position: 1, managed: false }],
      ]),
    },
  };
  const helpers = [
    ["alreadyRunning", messages.alreadyRunning()],
    ["preflightFailure", messages.preflightFailure({ code: "BOT_ROLE_NOT_TOP", botPosition: 5, topPosition: 10, refreshToken: "refresh-token" })],
    ["preflightFailure", messages.preflightFailure({ code: "MISSING_PERMISSIONS", failed: ["Missing permissions"] })],
    ["prefixHelp", messages.prefixHelp()],
    ["prefixUsage", messages.prefixUsage()],
    ["ignoreList", messages.ignoreList()],
    ["ignoreResult", messages.ignoreResult("add", { id: "channel-1" }, true)],
    ["repairResult", messages.repairResult()],
    ["notConfigured", messages.notConfigured()],
    ["channelPromptResult", messages.channelPromptResult({ id: "channel-1" }, "ignore")],
    ["newChannelPrompt", messages.newChannelPrompt({ id: "channel-1", type: 0 })],
    ["reminderTimingInvalid", messages.reminderTimingInvalid()],
    ["channelPromptError", messages.channelPromptError(new Error("Update failed"))],
    ["channelPromptExpired", messages.channelPromptExpired()],
    ["alreadySetup", messages.alreadySetup()],
    ["configureRolesPrompt", messages.configureRolesPrompt("setup-token")],
    ["resourceButtons", messages.resourceButtons("setup-token", "strategy", resources)],
    ["confirmDeleteResources", messages.confirmDeleteResources("setup-token")],
    ["rolesMenu", messages.rolesMenu(guild, "setup-token")],
    ["invalidRoleIds", messages.invalidRoleIds()],
    ["saveRolesFailed", messages.saveRolesFailed()],
    ["roleHierarchyWarn", messages.roleHierarchyWarn()],
    ["cancelled", messages.cancelled()],
    ["confirmationExpired", messages.confirmationExpired()],
    ["notSetupOwner", messages.notSetupOwner()],
    ["permissionDenied", messages.permissionDenied()],
    ["guildOnly", messages.guildOnly()],
    ["commandUnavailable", messages.commandUnavailable()],
    ["existingResources", messages.existingResources(resources)],
    ["progress", messages.progress({})],
    ["failure", messages.failure([], [])],
    ["serverReady", messages.serverReady()],
    ["success", messages.success({})],
    ["settings", messages.settings()],
  ];
  const interaction = {
    sent: [],
    async editReply(payload) {
      this.sent.push(payload);
    },
    async reply(payload) {
      this.sent.push(payload);
    },
  };

  for (const [index, [name, result]] of helpers.entries()) {
    const isMessagePayload = [
      "preflightFailure",
      "configureRolesPrompt",
      "resourceButtons",
      "confirmDeleteResources",
      "rolesMenu",
    ].includes(name);
    assert.equal(result instanceof EmbedBuilder, !isMessagePayload, `${name} return type`);
    const payload = result instanceof EmbedBuilder
      ? { embeds: [result] }
      : name === "resourceButtons"
        ? { embeds: [messages.existingResources(resources)], ...result }
        : result;
    await (index % 2 ? interaction.reply(payload) : interaction.editReply(payload));
  }

  assert.equal(interaction.sent.length, helpers.length);
  for (const payload of interaction.sent) {
    assert.ok(Array.isArray(payload.embeds));
    assert.ok(payload.embeds.every((embed) => !Object.hasOwn(embed, "components")));
  }
  const blocked = interaction.sent[1];
  assert.match(blocked.embeds[0].data.description, /Axex Role Must Be at the Top/);
  assert.match(blocked.components[0].components[0].data.custom_id, /^axex_setup_refresh_/);
});

test("channel prompts expire after 24 hours", () => {
  const created = 1000;
  assert.equal(PROMPT_TTL_MS, 24 * 60 * 60 * 1000);
  assert.equal(isPromptExpired(created, created + PROMPT_TTL_MS), false);
  assert.equal(isPromptExpired(created, created + PROMPT_TTL_MS + 1), true);
});
