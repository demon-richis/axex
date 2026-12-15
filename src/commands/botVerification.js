const { MessageFlags } = require("discord.js");
const { getGuildConfig, botVerificationStore } = require("../db/client");
const { getBotVerificationConfig } = require("../verification/botVerification");
const messages = require("../config/messages/botVerification");

const ID = /^\d{17,20}$/;

async function executeDeferred(interaction) {
  if (!interaction.guild) {
    await interaction.editReply({ embeds: [messages.reply("This command is only available in a server.")] });
    return;
  }
  const sub = interaction.options.getSubcommand();
  const guildId = interaction.guild.id;
  if (sub === "config") {
    const config = getBotVerificationConfig(await getGuildConfig(guildId));
    await interaction.editReply({ embeds: [messages.config(config)] });
    return;
  }
  if (sub === "enable" || sub === "disable") {
    await botVerificationStore.setEnabled(guildId, sub === "enable");
    await interaction.editReply({ embeds: [messages.reply(`Bot verification ${sub}d.`)] });
    return;
  }
  if (sub === "set-unverified-action" || sub === "set-blocked-action") {
    const value = interaction.options.getString("action", true);
    const allowed = sub === "set-unverified-action" ? ["alert", "restrict", "kick"] : ["alert", "kick", "ban"];
    if (!allowed.includes(value)) {
      await interaction.editReply({ embeds: [messages.reply("Invalid action.")] });
      return;
    }
    await (sub === "set-unverified-action"
      ? botVerificationStore.setUnverifiedAction(guildId, value)
      : botVerificationStore.setBlockedAction(guildId, value));
    await interaction.editReply({ embeds: [messages.reply(`Saved ${value}.`)] });
    return;
  }
  const bot = interaction.options.getString("bot");
  if (bot && !ID.test(bot)) {
    await interaction.editReply({ embeds: [messages.reply("Bot ID must be 17 to 20 digits.")] });
    return;
  }
  if (sub === "whitelist-list") {
    const rows = await botVerificationStore.listWhitelist(guildId);
    await interaction.editReply({ embeds: [messages.reply(rows.map((row) => `${row.bot_id} · ${row.approved_by}`).join("\n") || "No whitelisted bots.")] });
    return;
  }
  if (sub === "whitelist-remove") {
    await botVerificationStore.removeWhitelist(guildId, bot);
    await interaction.editReply({ embeds: [messages.reply("Bot removed from the whitelist.")] });
    return;
  }
  await interaction.editReply({ embeds: [messages.reply("Unknown bot verification action.")] });
}

async function execute(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    await executeDeferred(interaction);
  } catch (error) {
    console.error("[BotVerification] Request failed:", error?.code || error?.name || "unknown");
    await interaction.editReply({ embeds: [messages.reply("Bot verification storage is unavailable. Try again later.")] }).catch(() => {});
  }
}

module.exports = { execute };
