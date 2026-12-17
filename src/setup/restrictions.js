const {
  ChannelType,
  PermissionFlagsBits,
  PermissionsBitField,
} = require("discord.js");
const { isIgnoredChannel } = require("../db/client");

const AXEX_CHANNEL_NAMES = new Set(["verify", "quarantine", "axex-logs"]);
const GUILD_CHANNEL_TYPES = new Set([
  ChannelType.GuildText,
  ChannelType.GuildVoice,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildStageVoice,
  ChannelType.GuildForum,
  ChannelType.GuildCategory,
]);

function getBotOverwriteTarget(guild) {
  return guild.members.me?.roles?.botRole?.id || guild.client?.user?.id;
}

function isAxexChannel(channel, config = {}) {
  return new Set([
    config.verify_channel_id,
    config.quarantine_channel_id,
    config.log_channel_id,
  ]).has(channel.id) || AXEX_CHANNEL_NAMES.has(channel.name);
}

async function isIgnoredOrInIgnoredCategory(guild, channel) {
  if (await isIgnoredChannel(guild.id, channel.id)) return true;
  return Boolean(
    channel.parentId && (await isIgnoredChannel(guild.id, channel.parentId)),
  );
}

function restrictionRules(roleIds) {
  return roleIds.filter(Boolean).map((id) => ({
    id,
    deny: [PermissionFlagsBits.ViewChannel],
  }));
}

async function applyAxexRestrictions(channel, {
  unverifiedRoleId,
  quarantinedRoleId,
  reason = "Axex channel restriction",
} = {}) {
  if (!channel?.permissionOverwrites?.edit) {
    throw new Error("Channel does not support permission overwrites");
  }
  for (const rule of restrictionRules([unverifiedRoleId, quarantinedRoleId])) {
    await channel.permissionOverwrites.edit(
      rule.id,
      { ViewChannel: false },
      { reason },
    );
  }
  return true;
}

function canManageChannel(channel, me) {
  const permissions = channel.permissionsFor?.(me);
  return Boolean(
    permissions?.has(PermissionFlagsBits.ViewChannel) &&
      permissions.has(PermissionFlagsBits.ManageRoles),
  );
}

function isSupportedGuildChannel(channel) {
  return Boolean(channel && GUILD_CHANNEL_TYPES.has(channel.type));
}

module.exports = {
  AXEX_CHANNEL_NAMES,
  getBotOverwriteTarget,
  isAxexChannel,
  isIgnoredOrInIgnoredCategory,
  applyAxexRestrictions,
  canManageChannel,
  isSupportedGuildChannel,
};
