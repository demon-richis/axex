const { MessageFlags } = require("discord.js");
const commands = require("../commands/handlers");
const embeds = require("../config/messages");
const { createEmbedOnlyInteraction } = require("../prefix/adapter");
const { markActivity } = require("../utils/activity");
const dbHealth = require("../utils/dbHealth");

async function execute(interaction) {
  if (!interaction.isChatInputCommand()) return;
  markActivity();
  if (dbHealth.isDbUnavailable()) {
    await interaction.reply({
      embeds: [embeds.system.databaseUnavailable()],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const command = commands[interaction.commandName];
  if (!command) {
    await interaction.reply({
      embeds: [embeds.setup.commandUnavailable()],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  try {
    await command.execute(createEmbedOnlyInteraction(interaction));
  } catch (error) {
    if (!dbHealth.isDbUnavailable()) throw error;
    const payload = {
      embeds: [embeds.system.databaseUnavailable()],
      ...(!interaction.deferred && !interaction.replied ? { flags: MessageFlags.Ephemeral } : {}),
    };
    if (interaction.deferred || interaction.replied) await interaction.editReply(payload);
    else await interaction.reply(payload);
  }
}

module.exports = { execute, commands };
