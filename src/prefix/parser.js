const slashCommands = require("../commands/definitions");

class PrefixArgumentError extends Error {
  constructor(message) {
    super(message);
    this.name = "PrefixArgumentError";
  }
}

function tokenize(input) {
  const source = String(input || "");
  const tokens = [];
  let token = "";
  let quote = null;
  let escaped = false;
  let active = false;

  for (const char of source) {
    if (escaped) {
      token += char;
      escaped = false;
      active = true;
      continue;
    }
    if (char === "\\" && quote) {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      else token += char;
      active = true;
      continue;
    }
    if (char === "\"" || char === "'") {
      quote = char;
      active = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (active) tokens.push(token);
      token = "";
      active = false;
      continue;
    }
    token += char;
    active = true;
  }

  if (escaped) token += "\\";
  if (quote) throw new PrefixArgumentError("A quoted value was not closed.");
  if (active) tokens.push(token);
  return tokens;
}

function parseBoolean(value, name) {
  const normalized = String(value).trim().toLowerCase();
  if (["true", "on", "yes"].includes(normalized)) return true;
  if (["false", "off", "no"].includes(normalized)) return false;
  throw new PrefixArgumentError("The " + name + " option must be true, false, on, off, yes, or no.");
}

function findCommandDefinition(entry) {
  return slashCommands.find((command) => command.name === entry.slashName) || null;
}

function selectDefinitions(entry, slashDefinition, action) {
  if (entry.name === "ignore") return action === "list" ? [] : [{ name: "channel", type: 7, required: true }];
  if (!slashDefinition) return [];
  const rootOptions = slashDefinition.options || [];
  if (entry.slashGroup) {
    const group = rootOptions.find((option) => option.name === entry.slashGroup && option.type === 2);
    const sub = group?.options?.find((option) => option.name === action && option.type === 1);
    return sub?.options || [];
  }
  if (entry.slashSubcommand) {
    const sub = rootOptions.find((option) => option.name === entry.slashSubcommand && option.type === 1);
    return sub?.options || [];
  }
  if (action && rootOptions.some((option) => option.type === 1)) {
    const sub = rootOptions.find((option) => option.name === action && option.type === 1);
    if (!sub) throw new PrefixArgumentError("Unknown subcommand \"" + action + "\".");
    return sub.options || [];
  }
  return rootOptions.filter((option) => option.type !== 1 && option.type !== 2);
}

function extractOptionTokens(tokens) {
  const positional = [];
  const named = new Map();
  for (const token of tokens) {
    const separator = token.indexOf("=");
    if (separator > 0) {
      named.set(token.slice(0, separator).trim().toLowerCase(), token.slice(separator + 1));
    } else {
      positional.push(token);
    }
  }
  return { positional, named };
}

function userIdFromValue(value) {
  const text = String(value || "").trim();
  const mention = /^<@!?(\d{17,20})>$/.exec(text);
  if (mention) return mention[1];
  if (/^\d{17,20}$/.test(text)) return text;
  return null;
}

async function resolveUser(value, message, client) {
  const id = userIdFromValue(value);
  if (!id && value == null && message.reference?.messageId) {
    const reference = await message.fetchReference().catch(() => null);
    if (reference?.author && !reference.author.bot) return reference.author;
  }
  if (!id) throw new PrefixArgumentError("Provide a user mention or a 17-20 digit user ID. You can also reply to that user's message.");
  const member = await message.guild.members.fetch(id).catch(() => null);
  if (member?.user) return member.user;
  const user = await client.users.fetch(id).catch(() => null);
  if (user) return user;
  throw new PrefixArgumentError("I couldn't resolve that user. Check the mention or ID and try again.");
}

async function resolveChannel(value, message) {
  const text = String(value || "").trim();
  const mention = /^<#(\d{17,20})>$/.exec(text);
  const id = mention?.[1] || (/^\d{17,20}$/.test(text) ? text : null);
  const channelName = !id && /^#[a-z0-9_-]{1,100}$/i.test(text) ? text.slice(1).toLowerCase() : null;
  if (!id && !channelName) throw new PrefixArgumentError("Provide a channel mention such as <#channel-id> or a channel ID.");
  const channel = id
    ? (message.guild.channels.cache.get(id) || await message.guild.channels.fetch(id).catch(() => null))
    : [...message.guild.channels.cache.values()].find((candidate) => candidate.name?.toLowerCase() === channelName) || null;
  if (!channel) throw new PrefixArgumentError("I couldn't find that channel in this server.");
  return channel;
}

async function castOption(definition, raw, message, client) {
  if (definition.type === 5) return parseBoolean(raw, definition.name);
  if (definition.type === 4) {
    const value = Number(raw);
    if (!Number.isInteger(value)) throw new PrefixArgumentError("The " + definition.name + " option must be a whole number.");
    if (definition.min_value != null && value < definition.min_value) throw new PrefixArgumentError(definition.name + " must be at least " + definition.min_value + ".");
    if (definition.max_value != null && value > definition.max_value) throw new PrefixArgumentError(definition.name + " must be no more than " + definition.max_value + ".");
    return value;
  }
  if (definition.type === 6) return resolveUser(raw, message, client);
  if (definition.type === 7) return resolveChannel(raw, message);
  const value = String(raw);
  if (definition.min_length != null && value.length < definition.min_length) throw new PrefixArgumentError(definition.name + " must be at least " + definition.min_length + " characters.");
  if (definition.max_length != null && value.length > definition.max_length) throw new PrefixArgumentError(definition.name + " must be no more than " + definition.max_length + " characters.");
  if (definition.choices?.length) {
    const choice = definition.choices.find((item) => String(item.value).toLowerCase() === value.toLowerCase() || item.name.toLowerCase() === value.toLowerCase());
    if (!choice) throw new PrefixArgumentError(definition.name + " must be one of: " + definition.choices.map((item) => item.value).join(", ") + ".");
    return choice.value;
  }
  return value;
}

async function parsePrefixArguments(entry, input, message, client) {
  const tokens = Array.isArray(input) ? input.slice() : tokenize(input);
  let subcommand = entry.slashSubcommand || null;
  let subcommandGroup = entry.slashGroup || null;
  let remaining = tokens.slice();

  if (entry.prefixSubcommands) {
    const actionIndex = remaining.findIndex((token) => !token.includes("="));
    if (actionIndex < 0) throw new PrefixArgumentError("Choose a subcommand: " + entry.prefixSubcommands.join(", ") + ".");
    subcommand = remaining[actionIndex].toLowerCase();
    if (!entry.prefixSubcommands.includes(subcommand)) {
      throw new PrefixArgumentError("Unknown subcommand \"" + remaining[actionIndex] + "\". Use: " + entry.prefixSubcommands.join(", ") + ".");
    }
    remaining.splice(actionIndex, 1);
  }

  if (entry.name === "admin") subcommandGroup = "admin";
  const slashDefinition = findCommandDefinition(entry);
  const optionDefinitions = selectDefinitions(entry, slashDefinition, subcommand);
  const parsed = extractOptionTokens(remaining);
  const definitionsByName = new Map(optionDefinitions.map((definition) => [definition.name.toLowerCase(), definition]));
  const unknownKeys = [...parsed.named.keys()].filter((name) => !definitionsByName.has(name));
  if (unknownKeys.length) throw new PrefixArgumentError("Unknown option \"" + unknownKeys[0] + "\". Use the exact slash-option name.");

  const rawValues = new Map();
  const positionalIndex = Math.min(parsed.positional.length, optionDefinitions.length);
  if (parsed.positional.length > optionDefinitions.length) {
    throw new PrefixArgumentError("Too many positional arguments. Use key=value for optional arguments.");
  }
  for (let index = 0; index < positionalIndex; index += 1) {
    rawValues.set(optionDefinitions[index].name.toLowerCase(), parsed.positional[index]);
  }
  for (const [key, value] of parsed.named) rawValues.set(key, value);

  const values = {};
  for (const definition of optionDefinitions) {
    const key = definition.name.toLowerCase();
    const raw = rawValues.has(key) ? rawValues.get(key) : null;
    if (definition.type === 6 && raw == null && message.reference?.messageId) {
      values[definition.name] = await resolveUser(null, message, client);
      continue;
    }
    if (raw == null) {
      if (definition.required) throw new PrefixArgumentError("Missing required option: " + definition.name + ".");
      values[definition.name] = null;
      continue;
    }
    if (raw === "") throw new PrefixArgumentError("The " + definition.name + " option cannot be empty.");
    values[definition.name] = await castOption(definition, raw, message, client);
  }

  if (entry.name === "eventmode" && values.action === "on" && values.hours == null) {
    throw new PrefixArgumentError("The hours option is required when enabling event mode.");
  }

  return { subcommand, subcommandGroup, values };
}

module.exports = {
  PrefixArgumentError, tokenize, parseBoolean, parsePrefixArguments,
  findCommandDefinition, selectDefinitions, resolveUser, resolveChannel,
};
