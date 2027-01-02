require("dotenv").config();

const { Client, GatewayIntentBits, PermissionFlagsBits } = require("discord.js");
const { initDB, getGuildConfig } = require("./src/db/client");
const { syncAllGuilds: syncGuildPermissions } = require("./src/utils/syncGuilds");
const { upsertGuild, markGuildRemoved, syncAllGuilds: syncBotGuilds, updateGuildHeartbeat } = require("./src/utils/guildSync");
const memberAdd = require("./src/events/guildMemberAdd");
const buttonHandler = require("./src/interactions/buttonHandler");
const commandHandler = require("./src/interactions/commandHandler");
const { deployCommands } = require("./src/deploy-commands");
const { startOutboxPoller, stopOutboxPoller } = require("./src/utils/outboxPoller");
const { startCaseSweeper, stopCaseSweeper } = require("./src/utils/caseSweeper");
const modalHandler = require("./src/interactions/modalHandler");
const E = require("./src/verification/emojis");
const { validateRuntimeEnvironment } = require("./src/config/runtime");
const {
  startWebhookReceiver,
  stopWebhookReceiver,
} = require("./src/utils/webhookReceiver");
const botVerificationMonitor = require("./src/monitoring/botVerificationMonitor");
const { logRoleHealth } = require("./src/utils/roleHealth");
const { createShutdownCoordinator } = require("./src/utils/shutdown");
const prefixHandler = require("./src/prefix/handler");
const embeds = require("./src/config/messages");
const channelSetupPrompt = require("./src/events/channelSetupPrompt");
const { markActivity } = require("./src/utils/activity");
const { createBackgroundPolling } = require("./src/utils/backgroundPolling");
const { getPollingConfig } = require("./src/config/polling");
const dbHealth = require("./src/utils/dbHealth");

function createClient() {
  return new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessages,
      // MessageContent is privileged; enable it in the Developer Portal.
      // Verified bots above 100 servers need Discord approval. Mention-prefixed
      // messages still work without this intent.
      GatewayIntentBits.MessageContent,
    ],
  });
}

function logSuccessEmojiAvailability(client) {
  const match = /^<a?:([^:]+):(\d+)>$/.exec(E.success);
  if (!match) {
    console.warn("[Axex Emoji] E.success is not a valid Discord custom emoji reference.");
    return;
  }

  const [, name, emojiId] = match;
  const sourceGuilds = [];
  const blockedGuilds = [];
  for (const guild of client.guilds.cache.values()) {
    if (guild.emojis.cache.has(emojiId)) sourceGuilds.push(guild.name);
    if (!guild.emojis.cache.has(emojiId) && !guild.members.me?.permissions?.has(PermissionFlagsBits.UseExternalEmojis)) {
      blockedGuilds.push(guild.name);
    }
  }
  if (sourceGuilds.length) {
    console.log(`[Axex Emoji] ${name} is present in ${sourceGuilds.length} joined guild emoji cache(s).`);
  } else {
    console.warn(`[Axex Emoji] ${name} (${emojiId}) was not found in any joined guild emoji cache.`);
  }
  if (blockedGuilds.length) {
    console.warn(`[Axex Emoji] ${name} may not render in ${blockedGuilds.length} guild(s) without Use External Emojis permission.`);
  }
}

function registerBotVerificationMonitors(client, isStopping = () => false, track = (promise) => promise.catch(() => {})) {
  client.on("guildMemberUpdate", (oldMember, newMember) => {
    if (isStopping()) return;
    track(botVerificationMonitor.handleRoleUpdate(oldMember, newMember), "Bot verification role monitor");
  });
  return botVerificationMonitor.start(client);
}

async function start() {
  const runtime = validateRuntimeEnvironment();
  const client = createClient();
  let shuttingDown = false;
  let stopBotVerificationMonitor = () => {};
  let stopBackgroundPolling = () => {};
  const activeOperations = new Set();

  function trackOperation(promise, label, onError = null) {
    const tracked = Promise.resolve(promise).catch(async (error) => {
      console.error(`[Axex] ${label} failed:`, error?.code || error?.name || "unknown");
      if (onError) await Promise.resolve(onError(error)).catch(() => {});
    }).finally(() => activeOperations.delete(tracked));
    activeOperations.add(tracked);
    return tracked;
  }

  // Bind the HTTP listener before Discord login. Catalyst requires the process to
  // listen on its assigned port during startup, even while Discord is connecting.
  startWebhookReceiver(client, runtime.listenPort, { managedPolling: true });

  client.on("guildCreate", (guild) => {
    if (shuttingDown) return;
    trackOperation(upsertGuild(guild), "guildCreate sync");
  });
  client.on("guildUpdate", (_oldGuild, guild) => {
    if (shuttingDown) return;
    trackOperation(upsertGuild(guild), "guildUpdate sync");
  });
  client.on("guildDelete", (guild) => {
    if (shuttingDown) return;
    trackOperation(markGuildRemoved(guild.id), "guildDelete sync");
  });
  client.on("guildMemberAdd", (member) => {
    if (shuttingDown) return;
    trackOperation(memberAdd.execute(member, client), "guildMemberAdd");
  });
  client.on("guildMemberRemove", () => {
    if (!shuttingDown) markActivity();
  });
  client.on("messageCreate", (message) => {
    if (shuttingDown) return;
    trackOperation(
      prefixHandler.execute(message, client),
      "Prefix command",
      (error) => message.reply({
        embeds: [dbHealth.isDbUnavailable()
          ? embeds.system.databaseUnavailable()
          : embeds.system.prefixCommandError(error)],
      }).catch(() => {}),
    );
  });
  client.on("channelCreate", (channel) => {
    if (shuttingDown) return;
    trackOperation(channelSetupPrompt.promptChannel(channel, "created"), "Channel setup prompt");
  });
  client.on("channelUpdate", (_oldChannel, channel) => {
    if (shuttingDown) return;
    trackOperation(channelSetupPrompt.promptChannel(channel, "updated", _oldChannel), "Channel update prompt");
  });
  stopBotVerificationMonitor = registerBotVerificationMonitors(client, () => shuttingDown, trackOperation);
  client.on("interactionCreate", (interaction) => {
    if (shuttingDown) return;
    markActivity();
    if (interaction.isButton() || interaction.isStringSelectMenu()) {
      trackOperation(buttonHandler.execute(interaction, client), "Button interaction");
    } else if (interaction.isModalSubmit()) {
      trackOperation(modalHandler.execute(interaction, client), "Modal interaction");
    } else if (interaction.isChatInputCommand()) {
      trackOperation(commandHandler.execute(interaction, client), "Command interaction");
    }
  });

  client.once("ready", async () => {
    try {
      await deployCommands({ clientId: client.user.id });
    } catch (error) {
      console.error("[Axex] Slash-command deployment failed; continuing startup:", error);
    }

    try {
      if (!(await initDB())) throw new Error("Database schema initialization failed");
      await syncBotGuilds(client);
      await Promise.all(
        [...client.guilds.cache.values()].map(async (guild) => {
          const config = await getGuildConfig(guild.id).catch(() => null);
          if (config?.setup_done) await logRoleHealth(guild, config, "startup");
        }),
      );
      await syncGuildPermissions(client);
      const sweeper = startCaseSweeper(client, { disableTimer: true, runImmediately: false });
      logSuccessEmojiAvailability(client);
      const outboxAvailable = Boolean(startOutboxPoller({ managedPolling: true }));
      const db = require("./src/db/client");
      const polling = createBackgroundPolling({
        config: getPollingConfig(),
        sweep: () => sweeper.sweep(),
        sweepMenus: () => sweeper.sweepMenus(),
        sweepReviewTimeouts: () => sweeper.sweepReviewTimeouts(),
        sweepMemberTimeouts: () => sweeper.sweepMemberTimeouts(),
        processRetries: () => require("./src/utils/webhookReceiver").processRoleUpdateRetries(),
        heartbeat: () => updateGuildHeartbeat(client),
        pollOutbox: outboxAvailable
          ? () => require("./src/utils/outboxPoller").pollOutbox()
          : null,
        cleanup: ({ due }) => due ? db.cleanupHoneypotEvents(90) : undefined,
      });
      stopBackgroundPolling = () => polling.stop();
      polling.start();
      console.log(`Axex online — ${client.user.tag}`);
      console.log(`Serving ${client.guilds.cache.size} server(s)`);
    } catch (error) {
      console.error("[Axex] Startup initialization failed:", error);
      await shutdown(1);
    }
  });

  const performShutdown = createShutdownCoordinator({
    timeoutMs: 25_000,
    drain: async () => {
      const waits = [
        stopOutboxPoller(),
        stopCaseSweeper(),
        stopWebhookReceiver(),
        Promise.resolve(stopBotVerificationMonitor()),
        Promise.resolve(stopBackgroundPolling()),
        memberAdd.stop(),
      ];
      waits.push(Promise.allSettled([...activeOperations]));
      const results = await Promise.allSettled(waits);
      const rejected = results.filter((result) => result.status === "rejected");
      if (rejected.length) throw new Error(`${rejected.length} shutdown drain operation(s) failed`);
    },
    close: () => client.destroy(),
  });

  function shutdown(exitCode = 0) {
    shuttingDown = true;
    console.log(`[Axex] Shutting down (exit ${exitCode})`);
    const promise = performShutdown();
    if (exitCode) process.exitCode = exitCode;
    return promise;
  }

  process.on("SIGTERM", () => void shutdown(0));
  process.on("SIGINT", () => void shutdown(0));
  process.on("unhandledRejection", (error) => console.error("[Axex] Unhandled promise rejection:", error));
  process.on("uncaughtException", (error) => {
    console.error("[Axex] Uncaught exception:", error);
    void shutdown(1);
  });

  try {
    await client.login(process.env.BOT_TOKEN);
  } catch (error) {
    await shutdown(1);
    throw error;
  }
  return { client, shutdown };
}

if (require.main === module) {
  start().catch((error) => {
    console.error("[Axex] Fatal startup error:", error);
    process.exitCode = 1;
  });
}

module.exports = { createClient, start, registerBotVerificationMonitors };
