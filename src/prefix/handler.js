const { MessageFlags } = require("discord.js");
const {
  addIgnoredChannel,
  removeIgnoredChannel,
  listIgnoredChannels,
  getGuildConfig,
  getHoneypotStats,
  getRecentHoneypotEvents,
} = require("../db/client");
const { isAxexAdmin } = require("../utils/axexAdmin");
const { autoSetup, preflight, SetupError } = require("../setup/autoSetup");
const embeds = require("../config/messages");

const PREFIX = "$";

function parsePrefixMessage(content, botUserId) {
  const mention = botUserId ? new RegExp(`^<@!?${botUserId}>\\s*`, "i") : null;
  if (mention?.test(content)) {
    const body = content.replace(mention, "").trim();
    return { matched: true, command: body.split(/\s+/)[0]?.toLowerCase() || "", args: body.split(/\s+/).slice(1).filter(Boolean), mention: true };
  }
  if (!content.startsWith(PREFIX)) return { matched: false, command: "", args: [], mention: false };
  const body = content.slice(PREFIX.length).trim();
  return { matched: true, command: body.split(/\s+/)[0]?.toLowerCase() || "", args: body.split(/\s+/).slice(1).filter(Boolean), mention: false };
}

function ownerOrAdmin(message) {
  return isAxexAdmin(message.guild.id, message.author.id, message.guild.ownerId);
}

async function execute(message, client) {
  if (!message.guild || message.author?.bot) return;
  const parsed = parsePrefixMessage(message.content || "", client.user?.id);
  if (!parsed.matched) return;
  if (!parsed.command) {
    await message.reply({ embeds: [embeds.setup.prefixHelp()] }).catch(() => {});
    return;
  }
  if (!(await ownerOrAdmin(message))) {
    await message.reply({ embeds: [embeds.setup.permissionDenied()] }).catch(() => {});
    return;
  }
  if (parsed.command === "honeypot") {
    const subcommand = parsed.args[0];
    if (subcommand === "stats") {
      const row = await getHoneypotStats(message.guild.id);
      const config = await getGuildConfig(message.guild.id);
      await message.reply({ embeds: [embeds.honeypot.stats(row, config)] }).catch(() => {});
      return;
    }
    if (subcommand === "recent") {
      const rows = await getRecentHoneypotEvents(message.guild.id, 10);
      await message.reply({ embeds: [embeds.honeypot.recent(rows)] }).catch(() => {});
      return;
    }
    await message.reply("Usage: $honeypot stats | $honeypot recent").catch(() => {});
    return;
  }
  if (parsed.command === "ignore") {
    const action = parsed.args[0];
    if (action === "list") {
      const rows = await listIgnoredChannels(message.guild.id);
      await message.reply({ embeds: [embeds.setup.ignoreList(rows)] }).catch(() => {});
      return;
    }
    const channel = message.mentions.channels.first();
    if (!channel || !["add", "remove"].includes(action)) {
      await message.reply({ embeds: [embeds.setup.prefixUsage()] }).catch(() => {});
      return;
    }
    const changed = action === "add"
      ? await addIgnoredChannel(message.guild.id, channel.id, message.author.id)
      : await removeIgnoredChannel(message.guild.id, channel.id);
    await message.reply({ embeds: [embeds.setup.ignoreResult(action, channel, changed)] }).catch(() => {});
    return;
  }
  if (parsed.command === "repair") {
    const config = await getGuildConfig(message.guild.id);
    if (!config?.setup_done) {
      await message.reply({ embeds: [embeds.setup.notConfigured()] }).catch(() => {});
      return;
    }
    try {
      await preflight(message.guild);
      const result = await autoSetup(message.guild, {
        strategy: "use-existing",
        memberRoleIds: config.member_role_ids || [],
        minAge: config.min_account_age,
        raidThreshold: config.raid_threshold,
        raidAge: config.raid_age,
        raidTiming: config.raid_timing,
        honeypot: config.honeypot_enabled,
        vpnCheck: config.vpn_check_enabled,
      });
      await message.reply({ embeds: [embeds.setup.repairResult(result)] }).catch(() => {});
    } catch (error) {
      const setupError = error instanceof SetupError ? error : new SetupError([], [error.message || "Repair failed"]);
      await message.reply({ embeds: [embeds.setup.failure(setupError.completed, [...setupError.failed, "Run $repair again after fixing the issue."])] }).catch(() => {});
    }
  }
}

module.exports = { PREFIX, parsePrefixMessage, execute };
