const { MessageFlags } = require("discord.js");
const {
  getGuildConfig,
  getQuarantineCase,
  getQuarantineCases,
  logVerificationEvent,
  resolveQuarantineCase,
} = require("../db/client");
const messages = require("../config/messages");
const { getPortalApiKey } = require("../config/runtime");
const websiteUrl = require("../utils/websiteUrl");
const { isAxexAdmin } = require("../utils/axexAdmin");

async function executeDeferred(interaction) {
  if (!interaction.guild) {
    await interaction.editReply({
      content: messages.system.quarantineServerOnly(),
    });
    return;
  }
  let allowed;
  try {
    allowed = await isAxexAdmin(
      interaction.guild.id,
      interaction.user.id,
      interaction.guild.ownerId,
    );
  } catch (error) {
    console.error("[Quarantine] Admin check failed:", error instanceof Error ? error.message : "unknown error");
    await interaction.editReply({
      content: "Axex administrator check is unavailable. Try again later.",
    });
    return;
  }
  if (!allowed) {
    await interaction.editReply({
      content: "Only the server owner or an Axex administrator can manage quarantines.",
    });
    return;
  }

  const subcommand = interaction.options.getSubcommand();
  if (subcommand === "list") {
    const cases = await getQuarantineCases(interaction.guild.id);
    await interaction.editReply({
      embeds: [messages.quarantine.activeCases(cases)],
    });
    return;
  }

  const user = interaction.options.getUser("user", true);
  const item = await getQuarantineCase(interaction.guild.id, user.id);
  if (!item) {
    await interaction.editReply({
      content: messages.system.noActiveQuarantineCase(user.id),
    });
    return;
  }

  if (subcommand === "inspect") {
    await interaction.editReply({
      embeds: [messages.quarantine.caseDetails(item)],
    });
    return;
  }

  if (subcommand === "release") {
    const member = await interaction.guild.members
      .fetch(user.id)
      .catch(() => null);
    const config = await getGuildConfig(interaction.guild.id);
    if (!member || !config?.setup_done) {
      await interaction.editReply({
        content: messages.system.quarantineUnavailable(),
      });
      return;
    }
    try {
      const portalResponse = await fetch(websiteUrl("/api/bot/release"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": getPortalApiKey(),
        },
        body: JSON.stringify({
          guildId: interaction.guild.id,
          userId: member.id,
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (!portalResponse.ok) {
        throw new Error(`Portal release failed (HTTP ${portalResponse.status})`);
      }
      await member.roles.remove(config.quarantined_role_id);
      await member.roles.add(config.unverified_role_id);
      await resolveQuarantineCase(
        item.id,
        interaction.user.id,
        "released",
        "Released by administrator",
      );
      await logVerificationEvent({
        referenceId: item.reference_id,
        guildId: interaction.guild.id,
        userId: member.id,
        username: member.user.tag,
        action: "QUARANTINE_RELEASED",
        reason: `Released by ${interaction.user.tag}`,
        accountAge: item.account_age,
      });
      await interaction.editReply({
        content: messages.system.quarantineReleased(member.id),
      });
    } catch (error) {
      await interaction.editReply({
        content: messages.system.quarantineReleaseFailed(error),
      });
    }
  }
}

async function execute(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    await executeDeferred(interaction);
  } catch (error) {
    console.error("[Quarantine] Request failed:", error?.code || error?.name || "unknown");
    await interaction.editReply({ content: messages.system.quarantineUnavailable() }).catch(() => {});
  }
}

module.exports = { execute };
