require("dotenv").config();

const { REST, Routes } = require("discord.js");
const commands = require("./commands/definitions");

async function registerCommands(rest, clientId) {
  await rest.put(Routes.applicationCommands(clientId), { body: commands });
  return commands.length;
}

async function deployCommands({
  token = process.env.BOT_TOKEN,
  clientId = process.env.CLIENT_ID,
} = {}) {
  if (!token || !clientId) {
    throw new Error("BOT_TOKEN and CLIENT_ID (or a connected client ID) are required to deploy commands.");
  }
  const rest = new REST({ version: "10" }).setToken(token);
  await registerCommands(rest, clientId);
  console.log(`Slash commands registered globally (${commands.length})`);
  return commands.length;
}

if (require.main === module) {
  deployCommands().catch((error) => {
    console.error("Could not register global slash commands:", error?.code || error?.name || "unknown");
    process.exitCode = 1;
  });
}

module.exports = { deployCommands, registerCommands, commands };
