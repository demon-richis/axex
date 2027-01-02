const embeds = require("../config/messages");
const prefixMessages = require("../config/messages/prefix");
const { registry, resolveCommand, canRun } = require("./registry");
const { PrefixArgumentError, parsePrefixArguments } = require("./parser");
const { createPrefixInteraction } = require("./adapter");
const commandHandlers = require("../commands/handlers");
const legacy = require("./legacy");
const { markActivity } = require("../utils/activity");
const dbHealth = require("../utils/dbHealth");

const PREFIX = "$";
const WINDOW_MS = 10_000;
const MAX_COMMANDS = 5;
const HEAVY_COOLDOWN_MS = 2_000;
const rateState = new Map();

function parsePrefixMessage(content, botUserId) {
  const source = String(content || "");
  const mention = botUserId ? new RegExp("^<@!?" + botUserId + ">\\s*", "i") : null;
  if (mention?.test(source)) {
    const body = source.replace(mention, "").trim();
    const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(body);
    return {
      matched: true, command: match?.[1]?.toLowerCase() || "",
      argumentString: match?.[2] || "", args: body.split(/\s+/).slice(1).filter(Boolean), mention: true,
    };
  }
  if (!source.startsWith(PREFIX)) return { matched: false, command: "", argumentString: "", args: [], mention: false };
  const body = source.slice(PREFIX.length).trim();
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(body);
  return {
    matched: true, command: match?.[1]?.toLowerCase() || "",
    argumentString: match?.[2] || "", args: body.split(/\s+/).slice(1).filter(Boolean), mention: false,
  };
}

function editDistance(left, right) {
  const a = String(left).toLowerCase();
  const b = String(right).toLowerCase();
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const old = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = old;
    }
  }
  return row[b.length];
}

function findSuggestion(query, entries = registry) {
  const candidates = entries.flatMap((entry) => [entry.name, ...entry.aliases].map((alias) => ({ alias, entry })));
  const ranked = candidates
    .map((candidate) => ({ ...candidate, distance: editDistance(query, candidate.alias) }))
    .filter((candidate) => candidate.distance <= 2)
    .sort((a, b) => a.distance - b.distance || a.alias.localeCompare(b.alias));
  return ranked[0]?.entry.name || null;
}

function isPrivateOutput(entry, subcommand) {
  return Boolean(entry.privateOutput && !entry.publicSubcommands?.includes(subcommand));
}

function checkRateLimit(message, entry, now = Date.now()) {
  const key = message.author.id;
  const state = rateState.get(key) || { timestamps: [], lastHeavy: 0, blockedUntil: 0 };
  if (state.blockedUntil > now) return { allowed: false, notify: false };
  state.timestamps = state.timestamps.filter((time) => now - time < WINDOW_MS);

  if (state.timestamps.length >= MAX_COMMANDS) {
    state.blockedUntil = (state.timestamps[0] || now) + WINDOW_MS;
    rateState.set(key, state);
    return { allowed: false, notify: true };
  }
  if (entry.heavy && state.lastHeavy && now - state.lastHeavy < HEAVY_COOLDOWN_MS) {
    state.blockedUntil = state.lastHeavy + HEAVY_COOLDOWN_MS;
    rateState.set(key, state);
    return { allowed: false, notify: true };
  }

  state.timestamps.push(now);
  if (entry.heavy) state.lastHeavy = now;
  rateState.set(key, state);
  return { allowed: true, notify: false };
}

function createPrefixHandler(options = {}) {
  const permissionCheck = options.permissionCheck || canRun;
  const dispatch = options.dispatch || defaultDispatch;

  return async function execute(message, client) {
    if (!message || message.author?.bot || message.webhookId) return;
    const parsedMessage = parsePrefixMessage(message.content || "", client.user?.id);
    if (!parsedMessage.matched) return;

    const entry = parsedMessage.command ? resolveCommand(parsedMessage.command) : null;
    if (!message.guild) {
      if (parsedMessage.mention && !parsedMessage.command) {
        await message.reply({ embeds: [embeds.setup.prefixHelp()] }).catch(() => {});
      } else if (entry) {
        await message.reply({ embeds: [prefixMessages.guildOnly()] }).catch(() => {});
      } else if (parsedMessage.mention && parsedMessage.command) {
        const suggestion = findSuggestion(parsedMessage.command);
        await message.reply({ embeds: [prefixMessages.unknownCommand(parsedMessage.command, suggestion)] }).catch(() => {});
      }
      return;
    }
    if (!parsedMessage.command) {
      await message.reply({ embeds: [embeds.setup.prefixHelp()] }).catch(() => {});
      return;
    }

    if (!entry) {
      if (parsedMessage.mention) {
        const suggestion = findSuggestion(parsedMessage.command);
        await message.reply({ embeds: [prefixMessages.unknownCommand(parsedMessage.command, suggestion)] }).catch(() => {});
      }
      return;
    }
    markActivity();
    if (dbHealth.isDbUnavailable()) {
      await message.reply({ embeds: [embeds.system.databaseUnavailable()] }).catch(() => {});
      return;
    }

    const allowed = await permissionCheck(entry, message.guild, message.author, { member: message.member });
    if (!allowed) {
      await message.reply({ embeds: [prefixMessages.permissionDenied()] }).catch(() => {});
      return;
    }

    const limit = checkRateLimit(message, entry, options.now?.() ?? Date.now());
    if (!limit.allowed) {
      if (limit.notify) await message.reply({ embeds: [prefixMessages.cooldown()] }).catch(() => {});
      return;
    }

    let parsed;
    try {
      parsed = await parsePrefixArguments(entry, parsedMessage.argumentString, message, client);
    } catch (error) {
      if (error instanceof PrefixArgumentError || error?.name === "PrefixArgumentError") {
        await message.reply({ embeds: [prefixMessages.usageError(entry, error.message)] }).catch(() => {});
        return;
      }
      throw error;
    }

    try {
      await dispatch(entry, message, client, parsed);
    } catch (error) {
      if (dbHealth.isDbUnavailable()) {
        await message.reply({ embeds: [embeds.system.databaseUnavailable()] }).catch(() => {});
        return;
      }
      console.error("[Prefix] Command failed:", error?.code || error?.name || "unknown");
      await message.reply({ embeds: [embeds.system.prefixCommandError(error)] }).catch(() => {});
    }
  };
}

async function defaultDispatch(entry, message, client, parsed, adapterOptions = {}) {
  const interaction = createPrefixInteraction({
    message,
    client,
    entry,
    parsed,
    privateOutput: isPrivateOutput(entry, parsed.subcommand),
    getGuildConfigFn: adapterOptions.getGuildConfigFn,
  });
  if (entry.handlerKey === "legacy" || entry.handlerKey === "legacyRepair") {
    await legacy.execute(entry, interaction);
    return;
  }
  const handler = commandHandlers[entry.handlerKey];
  if (!handler?.execute) throw new Error("Prefix command handler is not registered.");
  await handler.execute(interaction);
}

const execute = createPrefixHandler();

module.exports = {
  PREFIX,
  parsePrefixMessage,
  editDistance,
  findSuggestion,
  isPrivateOutput,
  checkRateLimit,
  createPrefixHandler,
  defaultDispatch,
  rateState,
  execute,
};
