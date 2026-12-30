const test = require("node:test");
const assert = require("node:assert/strict");
const { PermissionFlagsBits, MessageFlags } = require("discord.js");

const slashDefinitions = require("../src/commands/definitions");
const deploy = require("../src/deploy-commands");
const legacySlashDefinitions = require("./fixtures/slash-commands-before-help");
const { registry, resolveCommand, validateRegistry, canRun } = require("../src/prefix/registry");
const parser = require("../src/prefix/parser");
const prefixHandler = require("../src/prefix/handler");
const prefixAdapter = require("../src/prefix/adapter");
const help = require("../src/commands/help");
const commandModules = require("../src/commands/handlers");
const slashHandler = require("../src/interactions/commandHandler");
const legacy = require("../src/prefix/legacy");

const USER_ID = "123456789012345678";
const CHANNEL_ID = "223456789012345678";

function fakeMessage(overrides = {}) {
  const replies = [];
  const channels = new Map([[CHANNEL_ID, { id: CHANNEL_ID, name: "general" }]]);
  const guild = {
    id: "guild-1",
    ownerId: "323456789012345678",
    members: { fetch: async (id) => ({ id, user: { id, bot: false } }) },
    channels: { cache: channels, fetch: async (id) => channels.get(id) || null },
  };
  const message = {
    content: "$ping",
    guild,
    guildId: guild.id,
    member: { permissions: { has: () => false } },
    author: { id: USER_ID, bot: false },
    channel: { id: "channel-1" },
    reference: null,
    mentions: { channels: { first: () => null } },
    reply: async (payload) => { replies.push(payload); return { id: "reply-" + replies.length, edit: async () => {} }; },
    fetchReference: async () => null,
    ...overrides,
  };
  return { message, replies, guild };
}

function fakeClient() {
  return { user: { id: "42" }, users: { fetch: async (id) => ({ id, bot: false }) } };
}

test("registry aliases are globally unique and resolved case-insensitively", () => {
  assert.equal(resolveCommand("PiNg"), resolveCommand("P"));
  assert.equal(resolveCommand("LATENCY").name, "ping");
  assert.equal(resolveCommand("INSTALL").name, "setup");
  assert.equal(resolveCommand("BV").name, "botverify");
  assert.equal(resolveCommand("unknown"), null);
  const entry = (name, aliases) => ({ name, aliases, category: "test", summary: "test", usage: [], examples: [], permission: "everyone", privateOutput: false });
  assert.throws(() => validateRegistry([entry("Alpha", ["A"]), entry("beta", ["ALPHA"])]), /Duplicate/);
  assert.throws(() => validateRegistry([entry("alpha", []), entry("ALPHA", [])]), /Duplicate/);
});

test("every deployed slash command has a registry route and every registry entry resolves", () => {
  for (const command of slashDefinitions) {
    assert.ok(registry.some((entry) => entry.slashName === command.name), "missing registry entry for /" + command.name);
  }
  for (const entry of registry) {
    if (entry.handlerKey === "legacy" || entry.handlerKey === "legacyRepair") {
      assert.equal(typeof legacy.execute, "function", entry.name + " must resolve to legacy handler");
    } else {
      assert.equal(typeof commandModules[entry.handlerKey]?.execute, "function", entry.name + " must resolve to a command module");
    }
  }
});

test("deploy payload preserves all existing command definitions and appends only /help", async () => {
  assert.deepEqual(deploy.commands.filter((command) => command.name !== "help"), legacySlashDefinitions);
  assert.deepEqual(slashDefinitions, deploy.commands);
  const requests = [];
  const count = await deploy.registerCommands({ put: async (route, options) => requests.push({ route, options }) }, "application-id");
  assert.equal(count, deploy.commands.length);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].options.body.filter((command) => command.name !== "help"), legacySlashDefinitions);
  assert.deepEqual(requests[0].options.body, deploy.commands);
  assert.equal(deploy.commands.filter((command) => command.name === "help").length, 1);
  assert.deepEqual(deploy.commands.at(-1), {
    name: "help",
    description: "Browse Axex commands and usage",
    dm_permission: false,
    options: [{ name: "command", type: 3, description: "Show details for a command or alias", required: false, min_length: 1, max_length: 32 }],
  });
});

test("quoted strings, positional arguments, key=value values and shared option definitions parse", async () => {
  const { message, guild } = fakeMessage();
  const client = fakeClient();
  const setup = await parser.parsePrefixArguments(resolveCommand("setup"), "min-age=7 raid-threshold=10 honeypot=on honeypot-shadow=off honeypot-sensitivity=high", message, client);
  assert.deepEqual(setup.values, {
    "min-age": 7,
    "raid-threshold": 10,
    "raid-age": null,
    "raid-timing": null,
    honeypot: true,
    "honeypot-shadow": false,
    "honeypot-sensitivity": "high",
    "vpn-check": null,
    "member-timeout-minutes": null,
    "timeout-reminder-minutes": null,
    "new-account-action": null,
    "suspicious-action": null,
  });
  const event = await parser.parsePrefixArguments(resolveCommand("em"), "on 3", message, client);
  assert.equal(event.values.action, "on");
  assert.equal(event.values.hours, 3);
  const vlog = await parser.parsePrefixArguments(resolveCommand("vlog"), "74633148 action=\"ACCOUNT VERIFIED\" format=json", message, client);
  assert.equal(vlog.values.reference, "74633148");
  assert.equal(vlog.values.action, "ACCOUNT VERIFIED");
  assert.equal(vlog.values.format, "json");
  assert.deepEqual(parser.tokenize("one \"two words\" 'three words'"), ["one", "two words", "three words"]);
  assert.equal(guild.id, "guild-1");
});

test("boolean spellings and choices are validated using definitions", async () => {
  for (const [value, expected] of [["true", true], ["false", false], ["on", true], ["off", false], ["yes", true], ["no", false]]) {
    assert.equal(parser.parseBoolean(value, "flag"), expected);
  }
  const context = fakeMessage();
  const client = fakeClient();
  for (const value of ["true", "false", "on", "off", "yes", "no"]) {
    const result = await parser.parsePrefixArguments(resolveCommand("setup"), "honeypot=" + value, context.message, client);
    assert.equal(result.values.honeypot, ["true", "on", "yes"].includes(value));
  }
  const action = await parser.parsePrefixArguments(resolveCommand("bv"), "set-blocked-action ban", context.message, client);
  assert.equal(action.values.action, "ban");
  await assert.rejects(parser.parsePrefixArguments(resolveCommand("bv"), "set-blocked-action restrict", context.message, client), /must be one of/);
});

test("parser validates integer bounds and emits useful errors", async () => {
  const context = fakeMessage();
  const client = fakeClient();
  await assert.rejects(parser.parsePrefixArguments(resolveCommand("eventmode"), "on 25", context.message, client), /no more than 24/);
  await assert.rejects(parser.parsePrefixArguments(resolveCommand("eventmode"), "on", context.message, client), /hours option is required/);
  await assert.rejects(parser.parsePrefixArguments(resolveCommand("setup"), "min-age=366", context.message, client), /no more than 365/);
  await assert.rejects(parser.parsePrefixArguments(resolveCommand("setup"), "bad-option=true", context.message, client), /Unknown option/);
  await assert.rejects(parser.parsePrefixArguments(resolveCommand("setup"), "min-age=", context.message, client), /cannot be empty/);
  await assert.rejects(Promise.resolve().then(() => parser.tokenize("\"unfinished")), /not closed/);
});

test("user and channel options accept mentions, IDs, and message replies", async () => {
  const context = fakeMessage();
  const client = fakeClient();
  const byMention = await parser.parsePrefixArguments(resolveCommand("quarantine"), "inspect <@" + USER_ID + ">", context.message, client);
  assert.equal(byMention.values.user.id, USER_ID);
  const byId = await parser.parsePrefixArguments(resolveCommand("quarantine"), "release " + USER_ID, context.message, client);
  assert.equal(byId.values.user.id, USER_ID);
  const replyContext = fakeMessage({
    reference: { messageId: "referenced-message" },
    fetchReference: async () => ({ author: { id: USER_ID, bot: false } }),
  });
  const byReply = await parser.parsePrefixArguments(resolveCommand("quarantine"), "inspect", replyContext.message, client);
  assert.equal(byReply.values.user.id, USER_ID);
  const channel = await parser.parsePrefixArguments(resolveCommand("ignore"), "add <#" + CHANNEL_ID + ">", context.message, client);
  assert.equal(channel.values.channel.id, CHANNEL_ID);
  const channelById = await parser.parsePrefixArguments(resolveCommand("ignore"), "remove " + CHANNEL_ID, context.message, client);
  assert.equal(channelById.values.channel.id, CHANNEL_ID);
  const channelByName = await parser.parsePrefixArguments(resolveCommand("ignore"), "add #general", context.message, client);
  assert.equal(channelByName.values.channel.id, CHANNEL_ID);
});

test("permissions preserve owner, Axex administrator, and Manage Server gates", async () => {
  const ownerOnly = resolveCommand("admin");
  const axexAdmin = resolveCommand("setup");
  const manageGuildOnly = resolveCommand("botverify");
  const guild = { id: "guild-1", ownerId: "323456789012345678" };
  const owner = { id: guild.ownerId };
  const member = { id: USER_ID };
  assert.equal(await canRun(ownerOnly, guild, owner), true);
  assert.equal(await canRun(ownerOnly, guild, member, { isAxexAdmin: async () => true }), false);
  assert.equal(await canRun(axexAdmin, guild, member, { member: { permissions: { has: () => true } }, isAxexAdmin: async () => false }), false);
  assert.equal(await canRun(axexAdmin, guild, member, { member: { permissions: { has: () => true } }, isAxexAdmin: async () => true }), true);
  assert.equal(await canRun(manageGuildOnly, guild, member, { member: { permissions: { has: () => false } } }), false);
  assert.equal(await canRun(manageGuildOnly, guild, member, { member: { permissions: { has: (flag) => flag === PermissionFlagsBits.ManageGuild } } }), true);
  assert.equal(await canRun(manageGuildOnly, guild, member, { memberPermissions: { has: (flag) => flag === PermissionFlagsBits.ManageGuild } }), true);
});

test("prefix commands are blocked in DMs and bot/webhook messages are ignored", async () => {
  prefixHandler.rateState.clear();
  let dispatched = 0;
  const execute = prefixHandler.createPrefixHandler({ permissionCheck: async () => true, dispatch: async () => { dispatched += 1; } });
  const replies = [];
  await execute({ content: "$ping", guild: null, author: { id: USER_ID, bot: false }, reply: async (payload) => replies.push(payload) }, fakeClient());
  assert.equal(dispatched, 0);
  assert.equal(replies.length, 1);
  assert.ok(replies[0].embeds?.length);
  const unknownDmReplies = [];
  await execute({ content: "$not-a-command", guild: null, author: { id: USER_ID, bot: false }, reply: async (payload) => unknownDmReplies.push(payload) }, fakeClient());
  assert.equal(unknownDmReplies.length, 0);
  await execute({ content: "$ping", guild: { id: "g" }, author: { id: USER_ID, bot: true }, reply: async () => { throw new Error("should ignore"); } }, fakeClient());
  await execute({ content: "$ping", guild: { id: "g" }, author: { id: USER_ID, bot: false }, webhookId: "hook", reply: async () => { throw new Error("should ignore"); } }, fakeClient());
  assert.equal(dispatched, 0);
});

test("rate limit permits five commands, notifies once, and enforces heavy cooldown", () => {
  prefixHandler.rateState.clear();
  const message = { guild: { id: "guild-1" }, author: { id: USER_ID } };
  const ping = resolveCommand("ping");
  for (let i = 0; i < 5; i += 1) assert.deepEqual(prefixHandler.checkRateLimit(message, ping, 1000 + i), { allowed: true, notify: false });
  assert.deepEqual(prefixHandler.checkRateLimit(message, ping, 1005), { allowed: false, notify: true });
  assert.deepEqual(prefixHandler.checkRateLimit(message, ping, 1006), { allowed: false, notify: false });
  assert.deepEqual(prefixHandler.checkRateLimit(message, ping, 11000), { allowed: true, notify: false });

  prefixHandler.rateState.clear();
  const setup = resolveCommand("setup");
  assert.equal(prefixHandler.checkRateLimit(message, setup, 20000).allowed, true);
  assert.deepEqual(prefixHandler.checkRateLimit(message, setup, 20500), { allowed: false, notify: true });
  assert.deepEqual(prefixHandler.checkRateLimit(message, setup, 20600), { allowed: false, notify: false });
  assert.equal(prefixHandler.checkRateLimit(message, setup, 22000).allowed, true);
});

test("unknown dollar commands are silent while mention commands suggest close matches", async () => {
  prefixHandler.rateState.clear();
  const execute = prefixHandler.createPrefixHandler({ permissionCheck: async () => true, dispatch: async () => {} });
  const dollar = fakeMessage({ content: "$evntmode" });
  await execute(dollar.message, fakeClient());
  assert.equal(dollar.replies.length, 0);
  const mention = fakeMessage({ content: "<@42> evntmode" });
  await execute(mention.message, fakeClient());
  assert.equal(mention.replies.length, 1);
  assert.ok(mention.replies[0].embeds[0].data.description.includes("Did you mean $eventmode"));
  assert.ok(mention.replies[0].embeds[0].data.description.includes("$help"));
});

test("private output policy routes only the requested result types to DMs", () => {
  assert.equal(prefixHandler.isPrivateOutput(resolveCommand("quarantine"), "list"), true);
  assert.equal(prefixHandler.isPrivateOutput(resolveCommand("quarantine"), "inspect"), true);
  assert.equal(prefixHandler.isPrivateOutput(resolveCommand("quarantine"), "release"), false);
  assert.equal(prefixHandler.isPrivateOutput(resolveCommand("vlog")), true);
  assert.equal(prefixHandler.isPrivateOutput(resolveCommand("settings")), true);
  assert.equal(prefixHandler.isPrivateOutput(resolveCommand("admin"), "list"), true);
  assert.equal(prefixHandler.isPrivateOutput(resolveCommand("admin"), "add"), false);
  assert.equal(prefixHandler.isPrivateOutput(resolveCommand("botverify"), "config"), true);
  assert.equal(prefixHandler.isPrivateOutput(resolveCommand("botverify"), "whitelist-list"), true);
  assert.equal(prefixHandler.isPrivateOutput(resolveCommand("botverify"), "enable"), false);
  assert.equal(prefixHandler.isPrivateOutput(resolveCommand("honeypot"), "recent"), true);
  assert.equal(prefixHandler.isPrivateOutput(resolveCommand("honeypot"), "stats"), false);
});

function prefixInteractionContext({ dmFails = false, logChannel = false, entry = resolveCommand("settings") } = {}) {
  const dms = [];
  const channelReplies = [];
  const message = {
    guild: { id: "guild-1", ownerId: "323456789012345678" },
    author: {
      id: USER_ID,
      send: async (payload) => {
        if (dmFails) throw new Error("DM closed");
        dms.push(payload);
        return { id: "dm-1", edit: async (next) => dms.push(next) };
      },
    },
    member: {},
    channel: { id: logChannel ? "log-channel" : "channel-1" },
    reply: async (payload) => { channelReplies.push(payload); return { id: "public-" + channelReplies.length }; },
  };
  const interaction = prefixAdapter.createPrefixInteraction({
    message,
    client: fakeClient(),
    entry,
    parsed: { values: {}, subcommand: null, subcommandGroup: null },
    privateOutput: true,
    getGuildConfigFn: async () => ({ log_channel_id: logChannel ? "log-channel" : "configured-log" }),
  });
  return { interaction, dms, channelReplies };
}

test("private prefix output is delivered by DM with only a channel receipt", async () => {
  const context = prefixInteractionContext();
  await context.interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await context.interaction.editReply({ content: "PRIVATE CASE DETAILS" });
  assert.equal(context.dms.length, 1);
  assert.match(context.dms[0].embeds[0].data.description, /PRIVATE CASE DETAILS/);
  assert.equal(context.dms[0].content, undefined);
  assert.equal(context.dms[0].flags, undefined);
  assert.equal(context.channelReplies.length, 1);
  assert.match(context.channelReplies[0].embeds[0].data.description, /Sent to Your DMs/);
  assert.doesNotMatch(context.channelReplies[0].embeds[0].data.description, /PRIVATE CASE DETAILS/);
});

test("DM failure falls back to a short channel embed without leaking private output", async () => {
  const context = prefixInteractionContext({ dmFails: true });
  await context.interaction.editReply({ content: "PRIVATE CASE DETAILS" });
  assert.equal(context.dms.length, 0);
  assert.equal(context.channelReplies.length, 1);
  assert.match(context.channelReplies[0].embeds[0].data.description, /Open Your DMs/);
  assert.doesNotMatch(context.channelReplies[0].embeds[0].data.description, /PRIVATE CASE DETAILS/);
});

test("configured log channel is the explicit public-output exception", async () => {
  const context = prefixInteractionContext({ logChannel: true });
  await context.interaction.editReply({ content: "PRIVATE CASE DETAILS" });
  assert.equal(context.dms.length, 0);
  assert.equal(context.channelReplies.length, 1);
  assert.match(context.channelReplies[0].embeds[0].data.description, /PRIVATE CASE DETAILS/);
});

test("each slash-backed prefix route invokes the same module with equivalent option arguments", async () => {
  const entries = registry.filter((entry) => entry.slashName && entry.handlerKey !== "legacyRepair");
  const user = { id: USER_ID, bot: false };
  const member = { id: USER_ID, permissions: { has: () => true } };
  const channel = { id: CHANNEL_ID, name: "general" };
  const client = fakeClient();

  for (const entry of entries) {
    let subcommand = entry.slashSubcommand || null;
    let subcommandGroup = entry.slashGroup || null;
    if (entry.name === "quarantine") subcommand = "inspect";
    if (entry.name === "botverify") subcommand = "set-blocked-action";
    if (entry.name === "admin") {
      subcommand = "add";
      subcommandGroup = "admin";
    }

    const definition = parser.findCommandDefinition(entry);
    const optionDefinitions = parser.selectDefinitions(entry, definition, subcommand);
    const values = {};
    for (const option of optionDefinitions) {
      if (option.type === 3) {
        values[option.name] = option.choices?.[0]?.value ??
          (option.name === "reference" ? "74633148" : option.name === "command" ? "ping" : "VERIFIED");
      } else if (option.type === 4) {
        values[option.name] = option.min_value ?? 3;
      } else if (option.type === 5) {
        values[option.name] = true;
      } else if (option.type === 6) {
        values[option.name] = user;
      } else if (option.type === 7) {
        values[option.name] = channel;
      }
    }

    const parsed = { subcommand, subcommandGroup, values };
    const commandModule = commandModules[entry.handlerKey];
    const originalExecute = commandModule.execute;
    const snapshots = [];
    const snapshot = (interaction) => ({
      commandName: interaction.commandName,
      guild: interaction.guild,
      guildId: interaction.guildId,
      user: interaction.user,
      member: interaction.member,
      channel: interaction.channel,
      subcommand: interaction.options.getSubcommand(false),
      subcommandGroup: interaction.options.getSubcommandGroup(false),
      options: optionDefinitions.map((option) => {
        const getter = option.type === 3 ? "getString"
          : option.type === 4 ? "getInteger"
          : option.type === 5 ? "getBoolean"
          : option.type === 6 ? "getUser"
          : option.type === 7 ? "getChannel"
          : null;
        return [option.name, getter ? interaction.options[getter](option.name) : null];
      }),
    });

    commandModule.execute = async (interaction) => snapshots.push(snapshot(interaction));
    try {
      const { message } = fakeMessage({ author: user, member, channel });
      const slashInteraction = {
        commandName: entry.slashName,
        guild: message.guild,
        guildId: message.guild.id,
        user,
        member,
        channel,
        client,
        isChatInputCommand: () => true,
        options: {
          getString: (name) => values[name] ?? null,
          getInteger: (name) => values[name] ?? null,
          getBoolean: (name) => values[name] ?? null,
          getUser: (name) => values[name] ?? null,
          getChannel: (name) => values[name] ?? null,
          getSubcommand: () => subcommand,
          getSubcommandGroup: () => subcommandGroup,
        },
      };
      await slashHandler.execute(slashInteraction);
      await prefixHandler.defaultDispatch(entry, message, client, parsed, {
        getGuildConfigFn: async () => ({ log_channel_id: channel.id }),
      });
      assert.equal(snapshots.length, 2, entry.name + " should dispatch through both paths");
      assert.deepEqual(snapshots[0], snapshots[1], entry.name + " should pass equal command arguments");
    } finally {
      commandModule.execute = originalExecute;
    }
  }
});

test("slash and prefix routes resolve the same underlying command modules", () => {
  for (const entry of registry.filter((item) => item.slashName && item.handlerKey !== "legacyRepair")) {
    assert.strictEqual(commandModules[entry.handlerKey], slashHandler.commands[entry.slashName]);
  }
});

test("help overview and detail are generated from registry and shared command definitions", async () => {
  const ownerGuild = { id: "guild-1", ownerId: USER_ID };
  const owner = { id: USER_ID };
  const interaction = { guild: ownerGuild, user: owner, member: {} };
  const overview = await help.payloadFor(interaction, null, null, async () => true);
  const description = overview.embeds[0].data.description;
  for (const category of ["Setup", "Verification", "Quarantine & Cases", "Honeypot", "Admin", "Utility"]) assert.ok(description.includes(category));
  assert.ok(description.includes("$ping"));
  assert.ok(description.includes("$p"));
  assert.ok(description.includes("$help"));
  assert.ok(overview.components.length);
  assert.equal(overview.components[0].components[0].data.custom_id, "axex_help_category:" + USER_ID);

  const detail = await help.payloadFor(interaction, "setup", null, async () => true);
  const detailText = detail.embeds[0].data.description;
  assert.match(detailText, /min-age/);
  assert.match(detailText, /integer/);
  assert.match(detailText, /honeypot-sensitivity/);
  assert.match(detailText, /low, medium, high/);
  assert.match(detailText, /Aliases:/);
  assert.match(detailText, /Examples/);
  assert.match(detailText, /Permission:/);
  assert.match(detailText, /\*\*Slash:\*\* \/setup/);
  const prefixOnlyDetail = await help.payloadFor(interaction, "ign", null, async () => true);
  assert.match(prefixOnlyDetail.embeds[0].data.description, /prefix-only/);
  assert.match(prefixOnlyDetail.embeds[0].data.description, /channel \(channel, required\)/);

  const hidden = await help.payloadFor({ guild: { id: "g", ownerId: "owner" }, user: { id: USER_ID }, member: {} }, "admin", null, async (entry) => entry.permission !== "owner");
  assert.match(hidden.embeds[0].data.description, /Command Not Found/);
});

test("slash embed adapter preserves ephemeral flags while prefix adapter strips them", () => {
  const payload = { content: "A text reply", flags: MessageFlags.Ephemeral };
  const slash = prefixAdapter.normalizePayload(payload);
  const prefix = prefixAdapter.normalizePayload(payload, { dropFlags: true });
  assert.equal(slash.flags, MessageFlags.Ephemeral);
  assert.equal(slash.content, undefined);
  assert.equal(prefix.flags, undefined);
  assert.equal(prefix.content, undefined);
  assert.ok(slash.embeds[0]);
  assert.ok(prefix.embeds[0]);
});


test("prefix interaction adapter exposes the same typed arguments command modules use for slash interactions", () => {
  const member = { id: USER_ID };
  const channel = { id: CHANNEL_ID };
  const parsed = {
    subcommand: "set-unverified-action",
    subcommandGroup: null,
    values: { action: "restrict", "min-age": 7, honeypot: false, user: member, channel },
  };
  const context = fakeMessage();
  const adapted = prefixAdapter.createPrefixInteraction({
    message: context.message,
    client: fakeClient(),
    entry: resolveCommand("botverify"),
    parsed,
    privateOutput: false,
  });
  const slashOptions = {
    getString: (name) => ({ action: "restrict" })[name] ?? null,
    getInteger: (name) => ({ "min-age": 7 })[name] ?? null,
    getBoolean: (name) => ({ honeypot: false })[name] ?? null,
    getUser: (name) => ({ user: member })[name] ?? null,
    getChannel: (name) => ({ channel })[name] ?? null,
    getSubcommand: () => "set-unverified-action",
  };
  assert.equal(adapted.options.getString("action"), slashOptions.getString("action"));
  assert.equal(adapted.options.getInteger("min-age"), slashOptions.getInteger("min-age"));
  assert.equal(adapted.options.getBoolean("honeypot"), slashOptions.getBoolean("honeypot"));
  assert.strictEqual(adapted.options.getUser("user"), slashOptions.getUser("user"));
  assert.strictEqual(adapted.options.getChannel("channel"), slashOptions.getChannel("channel"));
  assert.equal(adapted.options.getSubcommand(), slashOptions.getSubcommand());
});

test("help category selector is restricted to the user who opened it", async () => {
  const replies = [];
  const handled = await help.handleCategory({
    customId: "axex_help_category:" + USER_ID,
    user: { id: "423456789012345678" },
    isStringSelectMenu: () => true,
    reply: async (payload) => replies.push(payload),
  });
  assert.equal(handled, true);
  assert.equal(replies.length, 1);
  assert.ok(replies[0].embeds?.length);
  assert.match(replies[0].embeds[0].data.description, /Help Menu Restricted/);
});


test("private verification-log menus receive guild-scoped DM custom IDs", async () => {
  const context = prefixInteractionContext({ entry: resolveCommand("vlog") });
  const component = {
    data: { custom_id: "vlog:74633148" },
    setCustomId(value) { this.data.custom_id = value; },
  };
  await context.interaction.editReply({ components: [{ components: [component] }] });
  assert.equal(context.dms.length, 1);
  assert.equal(component.data.custom_id, "vlogdm:guild-1:74633148");
  assert.equal(context.channelReplies.length, 1);
  assert.match(context.channelReplies[0].embeds[0].data.description, /Sent to Your DMs/);
});

test("verification-log menu IDs remain guild-scoped when using the log-channel exception", async () => {
  const context = prefixInteractionContext({ logChannel: true, entry: resolveCommand("vlog") });
  const component = {
    data: { custom_id: "vlog:74633148" },
    setCustomId(value) { this.data.custom_id = value; },
  };
  await context.interaction.editReply({ components: [{ components: [component] }] });
  assert.equal(context.dms.length, 0);
  assert.equal(context.channelReplies.length, 1);
  assert.equal(component.data.custom_id, "vlog:74633148");
});
