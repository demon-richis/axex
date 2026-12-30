const {
  addIgnoredChannel,
  removeIgnoredChannel,
  listIgnoredChannels,
  getGuildConfig,
  getHoneypotStats,
  getRecentHoneypotEvents,
} = require("../db/client");
const { autoSetup, preflight, SetupError } = require("../setup/autoSetup");
const embeds = require("../config/messages");

async function execute(entry, interaction) {
  const guildId = interaction.guild.id;
  const subcommand = interaction.options.getSubcommand();

  if (entry.name === "ignore") {
    if (subcommand === "list") {
      const rows = await listIgnoredChannels(guildId);
      await interaction.editReply({ embeds: [embeds.setup.ignoreList(rows)] });
      return;
    }
    const channel = interaction.options.getChannel("channel", true);
    const changed = subcommand === "add"
      ? await addIgnoredChannel(guildId, channel.id, interaction.user.id)
      : await removeIgnoredChannel(guildId, channel.id);
    await interaction.editReply({ embeds: [embeds.setup.ignoreResult(subcommand, channel, changed)] });
    return;
  }

  if (entry.name === "honeypot") {
    if (subcommand === "stats") {
      const row = await getHoneypotStats(guildId);
      const config = await getGuildConfig(guildId);
      await interaction.editReply({ embeds: [embeds.honeypot.stats(row, config)] });
      return;
    }
    if (subcommand === "recent") {
      const rows = await getRecentHoneypotEvents(guildId, 10);
      await interaction.editReply({ embeds: [embeds.honeypot.recent(rows)] });
      return;
    }
    return;
  }

  if (entry.name === "repair") {
    const config = await getGuildConfig(guildId);
    if (!config?.setup_done) {
      await interaction.editReply({ embeds: [embeds.setup.notConfigured()] });
      return;
    }
    try {
      await preflight(interaction.guild);
      const result = await autoSetup(interaction.guild, {
        strategy: "use-existing",
        memberRoleIds: config.member_role_ids || [],
        minAge: config.min_account_age,
        raidThreshold: config.raid_threshold,
        raidAge: config.raid_age,
        raidTiming: config.raid_timing,
        honeypot: config.honeypot_enabled,
        vpnCheck: config.vpn_check_enabled,
      });
      await interaction.editReply({ embeds: [embeds.setup.repairResult(result)] });
    } catch (error) {
      const setupError = error instanceof SetupError ? error : new SetupError([], [error.message || "Repair failed"]);
      await interaction.editReply({
        embeds: [embeds.setup.failure(setupError.completed, [...setupError.failed, "Run $repair again after fixing the issue."])],
      });
    }
  }
}

module.exports = { execute };
