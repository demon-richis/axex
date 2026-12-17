const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ChannelType,
  PermissionFlagsBits,
} = require("discord.js");
const { getGuildConfig, isIgnoredChannel } = require("../db/client");
const { isAxexChannel, isIgnoredOrInIgnoredCategory, isSupportedGuildChannel } = require("../setup/restrictions");
const E = require("../verification/emojis");

const editingChannels = new Set();
const promptedAt = new Map();
const GRACE_MS = 5000;
const PROMPT_TTL_MS = 24 * 60 * 60 * 1000;

function isPromptExpired(createdTimestamp, now = Date.now()) {
  return now - createdTimestamp > PROMPT_TTL_MS;
}

function hasAxexDeny(channel, config) {
  return [config.unverified_role_id, config.quarantined_role_id].filter(Boolean).every((id) => channel.permissionOverwrites.cache?.get(id)?.deny?.has?.(PermissionFlagsBits.ViewChannel));
}

function overwritesChanged(oldChannel, channel) {
  const serialize = (value) => [...(value?.cache?.values?.() || [])]
    .map((item) => `${item.id}:${item.allow?.bitfield || 0}:${item.deny?.bitfield || 0}`)
    .sort()
    .join("|");
  return serialize(oldChannel?.permissionOverwrites) !== serialize(channel?.permissionOverwrites);
}

async function promptChannel(channel, reason = "created", oldChannel = null) {
  if (!isSupportedGuildChannel(channel) || channel.isThread?.() || isAxexChannel(channel)) return false;
  if (reason === "updated" && !overwritesChanged(oldChannel, channel)) return false;
  const config = await getGuildConfig(channel.guild.id);
  if (!config?.setup_done || await isIgnoredOrInIgnoredCategory(channel.guild, channel)) return false;
  if (reason === "updated" && hasAxexDeny(channel, config)) return false;
  if (editingChannels.has(channel.id) || Date.now() - (promptedAt.get(channel.id) || 0) < PROMPT_TTL_MS) return false;
  const logChannel = channel.guild.channels.cache.get(config.log_channel_id);
  if (!logChannel?.send) return false;
  promptedAt.set(channel.id, Date.now());
  const embed = new EmbedBuilder().setColor(0xffa500).setDescription(
    `${E.warning} __**New Channel Needs Axex Restrictions**__\n${E.invisible} ${E.channel} **Channel:** <#${channel.id}>\n${E.invisible} ${E.scan} **Type:** \`${channel.type}\`\n${E.invisible} ${E.reminder} Apply Axex's Unverified and Quarantined visibility rules or ignore this channel.`,
  );
  await logChannel.send({ embeds: [embed], components: [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`axex_chan_setup_${channel.id}`).setLabel("Setup").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`axex_chan_ignore_${channel.id}`).setLabel("Ignore").setStyle(ButtonStyle.Secondary),
  )] });
  return true;
}

function markEditing(channelId) {
  editingChannels.add(channelId);
  setTimeout(() => editingChannels.delete(channelId), GRACE_MS).unref?.();
}

module.exports = {
  editingChannels,
  promptedAt,
  promptChannel,
  overwritesChanged,
  markEditing,
  PROMPT_TTL_MS,
  isPromptExpired,
};
