const embeds = require("../config/messages");
const { getGuildConfig } = require("../db/client");

function normalizePayload(payload, { dropFlags = false } = {}) {
  if (typeof payload === "string") {
    return {
      embeds: [embeds.prefix.text(payload)],
      ...(dropFlags ? { allowedMentions: { parse: [] } } : {}),
    };
  }
  if (!payload || typeof payload !== "object") return payload;
  const normalized = { ...payload };
  if (typeof normalized.content === "string" && normalized.content.length) {
    const text = normalized.content;
    delete normalized.content;
    normalized.embeds = [...(normalized.embeds || []), embeds.prefix.text(text)];
  } else if (Object.prototype.hasOwnProperty.call(normalized, "content")) {
    delete normalized.content;
  }
  if (dropFlags) delete normalized.flags;
  if (dropFlags && !normalized.allowedMentions) normalized.allowedMentions = { parse: [] };
  return normalized;
}

function createEmbedOnlyInteraction(interaction) {
  return new Proxy(interaction, {
    get(target, property, receiver) {
      if (["reply", "editReply", "followUp", "update"].includes(property) && typeof target[property] === "function") {
        return (payload, ...args) => target[property](normalizePayload(payload), ...args);
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function mapPrivateVlogComponents(payload, guildId, entry) {
  if (entry?.name !== "vlog" || !guildId || !Array.isArray(payload?.components)) return payload;
  for (const row of payload.components) {
    for (const component of row.components || []) {
      const id = component.data?.custom_id || component.customId;
      const match = /^vlog:([1-9]\d{7})$/.exec(String(id || ""));
      if (match && typeof component.setCustomId === "function") {
        component.setCustomId("vlogdm:" + guildId + ":" + match[1]);
      }
    }
  }
  return payload;
}

function createPrefixInteraction({ message, client, entry, parsed, privateOutput = false, getGuildConfigFn = getGuildConfig }) {
  let responseMessage = null;
  let deferred = false;
  let replied = false;
  let outputMode = null;
  let dmFailure = false;
  let receiptSent = false;
  const guild = message.guild;
  const optionValues = parsed.values || {};

  async function send(payload, followUp = false) {
    let normalized = normalizePayload(payload, { dropFlags: true });
    if (privateOutput && outputMode == null) {
      const config = await getGuildConfigFn(guild.id).catch(() => null);
      outputMode = config?.log_channel_id === message.channel.id ? "channel" : "dm";
    }
    if (privateOutput && outputMode === "dm") {
      normalized = mapPrivateVlogComponents(normalized, guild.id, entry);
    }
    if (privateOutput && outputMode === "dm") {
      if (dmFailure) return responseMessage;
      if (!responseMessage) {
        try {
          responseMessage = await message.author.send(normalized);
          if (!receiptSent) {
            receiptSent = true;
            await message.reply({ embeds: [embeds.prefix.sentToDms()] }).catch(() => {});
          }
        } catch {
          dmFailure = true;
          responseMessage = await message.reply({ embeds: [embeds.prefix.dmUnavailable()] }).catch(() => null);
        }
        replied = true;
        return responseMessage;
      }
      if (!followUp && typeof responseMessage.edit === "function") {
        await responseMessage.edit(normalized);
        return responseMessage;
      }
      return message.author.send(normalized);
    }

    if (responseMessage && !followUp && typeof responseMessage.edit === "function") {
      await responseMessage.edit(normalized);
    } else {
      responseMessage = await message.reply(normalized);
    }
    replied = true;
    return responseMessage;
  }

  const options = {
    getString(name, required = false) {
      const value = optionValues[name];
      if (value == null && required) throw new Error("Required option " + name + " was not provided.");
      return value == null ? null : String(value);
    },
    getInteger(name, required = false) {
      const value = optionValues[name];
      if (value == null && required) throw new Error("Required option " + name + " was not provided.");
      return value == null ? null : Number(value);
    },
    getBoolean(name, required = false) {
      const value = optionValues[name];
      if (value == null && required) throw new Error("Required option " + name + " was not provided.");
      return value == null ? null : Boolean(value);
    },
    getUser(name, required = false) {
      const value = optionValues[name];
      if (value == null && required) throw new Error("Required option " + name + " was not provided.");
      return value || null;
    },
    getChannel(name, required = false) {
      const value = optionValues[name];
      if (value == null && required) throw new Error("Required option " + name + " was not provided.");
      return value || null;
    },
    getSubcommand(required = true) {
      if (!parsed.subcommand && required) throw new Error("A subcommand is required.");
      return parsed.subcommand || null;
    },
    getSubcommandGroup(required = true) {
      if (!parsed.subcommandGroup && required) throw new Error("A subcommand group is required.");
      return parsed.subcommandGroup || null;
    },
  };

  return {
    guild,
    guildId: guild.id,
    user: message.author,
    member: message.member,
    channel: message.channel,
    client,
    commandName: entry.slashName || entry.name,
    options,
    inGuild: () => true,
    isChatInputCommand: () => true,
    deferReply: async () => {
      deferred = true;
      return null;
    },
    reply: async (payload) => send(payload),
    editReply: async (payload) => send(payload),
    followUp: async (payload) => send(payload, true),
    fetchReply: async () => responseMessage,
    get deferred() { return deferred; },
    get replied() { return replied; },
  };
}

module.exports = {
  normalizePayload,
  createEmbedOnlyInteraction,
  createPrefixInteraction,
  mapPrivateVlogComponents,
};
