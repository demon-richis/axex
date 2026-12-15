const { MessageFlags } = require('discord.js');
const { getGuildState, logVerificationEvent, setGuildState } = require('../db/client');
const embeds = require('../config/messages');
const { sendLiveUpdate } = require('../utils/liveUpdate');
const { isAxexAdmin } = require('../utils/axexAdmin');

async function executeDeferred(interaction) {
  if (!interaction.guild) {
    await interaction.editReply({ embeds: [embeds.eventMode.guildOnly()] });
    return;
  }
  if (!(await isAxexAdmin(interaction.guild.id, interaction.user.id, interaction.guild.ownerId))) {
    await interaction.editReply({ embeds: [embeds.eventMode.permissionDenied()] });
    return;
  }

  const action = interaction.options.getString('action', true);
  const hours = interaction.options.getInteger('hours');
  if (action === 'on' && (!Number.isInteger(hours) || hours < 1 || hours > 24)) {
    await interaction.editReply({ embeds: [embeds.eventMode.invalidHours()] });
    return;
  }

  const updates = action === 'on'
    ? { eventMode: true, eventModeEnds: new Date(Date.now() + hours * 3_600_000) }
    : { eventMode: false, eventModeEnds: null };
  const state = await setGuildState(interaction.guild.id, updates);
  if (!state) {
    await interaction.editReply({ embeds: [embeds.eventMode.storageFailure()] });
    return;
  }

  const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
  if (member) {
    const eventAction = action === 'on' ? 'EVENT MODE ON' : 'EVENT MODE OFF';
    const reason = action === 'on' ? `AUTO_DISABLE_${hours}H` : 'MANUAL_DISABLE';
    await logVerificationEvent({
      guildId: interaction.guild.id,
      userId: member.id,
      username: member.user.tag,
      action: action === 'on' ? 'EVENT_MODE_ON' : 'EVENT_MODE_OFF',
      reason,
      accountAge: null,
      clickMs: null,
      ipFlagged: false,
      raidMode: Boolean(state.raid_mode)
    });
    await sendLiveUpdate(interaction.guild, {
      action: eventAction,
      color: 0xFFD700,
      member,
      reason
    });
  }

  await interaction.editReply({ embeds: [action === 'on' ? embeds.eventMode.enabled(hours) : embeds.eventMode.disabled()] });
}

async function execute(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    await executeDeferred(interaction);
  } catch (error) {
    console.error("[EventMode] Request failed:", error?.code || error?.name || "unknown");
    await interaction.editReply({ embeds: [embeds.eventMode.storageFailure()] }).catch(() => {});
  }
}

module.exports = { execute };
