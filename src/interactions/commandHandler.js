const { MessageFlags } = require("discord.js");
const commands = require("../commands/handlers");
const embeds = require("../config/messages");
const { createEmbedOnlyInteraction } = require("../prefix/adapter");

async function execute(interaction) {
  if (!interaction.isChatInputCommand()) return;
  const command = commands[interaction.commandName];
  if (!command) {
    await interaction.reply({
      embeds: [embeds.setup.commandUnavailable()],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  await command.execute(createEmbedOnlyInteraction(interaction));
}

module.exports = { execute, commands };
