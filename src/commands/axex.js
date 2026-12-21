const { MessageFlags } = require("discord.js");
const { getGuildConfig } = require("../db/client");
const { autoSetup, SetupError } = require("../setup/autoSetup");
const embeds = require("../config/messages");
const axexAdmin = require("./axexAdmin");
const { isAxexAdmin } = require("../utils/axexAdmin");

async function repair(interaction) {
  if (!interaction.guild) {
    await interaction.editReply({ embeds: [embeds.setup.guildOnly()] });
    return;
  }
  if (!(await isAxexAdmin(interaction.guild.id, interaction.user.id, interaction.guild.ownerId))) {
    await interaction.editReply({ embeds: [embeds.setup.permissionDenied()] });
    return;
  }

  const current = await getGuildConfig(interaction.guild.id);
  if (!current?.setup_done) {
    await interaction.editReply({
      embeds: [embeds.system.axexNotConfigured()],
    });
    return;
  }

  try {
    const config = await autoSetup(interaction.guild, {
      strategy: "use-existing",
      memberRoleIds: current.member_role_ids || [],
      timeoutSeconds: current.verify_timeout ?? 60,
      minAge: current.min_account_age ?? 7,
      raidThreshold: current.raid_threshold ?? 10,
      raidAge: current.raid_age ?? 30,
      raidTiming: current.raid_timing ?? 2500,
      honeypot: current.honeypot_enabled ?? true,
      honeypotShadow: current.honeypot_shadow ?? true,
      honeypotSensitivity: current.honeypot_sensitivity || "medium",
      vpnCheck: current.vpn_check_enabled ?? true,
      newAccountAction: current.new_account_action ?? "warn",
      suspiciousAction: current.suspicious_action ?? "flag",
    });
    const responseEmbeds = [
      embeds.setup.success({
        ...config,
        settings: {
          guildName: interaction.guild.name,
          timeout: config.verifyTimeout,
          minAge: config.minAccountAge,
          raidThreshold: config.raidThreshold,
          honeypot: config.honeypot,
          honeypotShadow: config.honeypotShadow,
          honeypotSensitivity: config.honeypotSensitivity,
          vpnCheck: config.vpnCheck,
        },
      }),
    ];
    if (!config.hierarchyOk)
      responseEmbeds.push(embeds.setup.roleHierarchyWarn());
    await interaction.editReply({ embeds: responseEmbeds });
  } catch (error) {
    const setupError =
      error instanceof SetupError
        ? error
        : new SetupError([], ["Unexpected repair error"]);
    await interaction.editReply({
      embeds: [embeds.setup.failure(setupError.completed, setupError.failed)],
    });
  }
}

async function execute(interaction) {
  if (interaction.options.getSubcommandGroup?.(false) === "admin") {
    await axexAdmin.execute(interaction);
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    await executeDeferred(interaction);
  } catch (error) {
    console.error("[Axex] Request failed:", error?.code || error?.name || "unknown");
    await interaction.editReply({ embeds: [embeds.system.axexNotConfigured()] }).catch(() => {});
  }
}

async function executeDeferred(interaction) {
  const subcommand = interaction.options.getSubcommand();
  if (subcommand === "settings") {
    if (!(await isAxexAdmin(interaction.guild.id, interaction.user.id, interaction.guild.ownerId))) {
      await interaction.editReply({ embeds: [embeds.setup.permissionDenied()] });
      return;
    }
    const config = await getGuildConfig(interaction.guild.id);
    if (!config?.setup_done) {
      await interaction.editReply({ embeds: [embeds.system.axexNotConfigured()] });
      return;
    }
    await interaction.editReply({ embeds: [embeds.setup.settings(config)] });
    return;
  }
  if (subcommand === "repair")
    return repair(interaction);
  await interaction.editReply({ embeds: [embeds.system.axexRepairUsage()] });
}

module.exports = { execute };
