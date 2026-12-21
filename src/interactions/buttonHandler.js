const { MessageFlags } = require("discord.js");
const { getGuildConfig, caseStore, logVerificationEvent } = require("../db/client");
const { handleVerifyStart } = require("../verification/verifySystem");
const { handleSetupButton, handleRoleSelect } = require("../commands/setup");
const embeds = require("../config/messages");
const logSelectHandler = require("./logSelectHandler");
const { botVerificationStore } = require("../db/client");
const { isAxexAdmin } = require("../utils/axexAdmin");
const { sendLiveUpdate } = require("../utils/liveUpdate");
const { addIgnoredChannel } = require("../db/client");
const { getPortalApiKey } = require("../config/runtime");
const websiteUrl = require("../utils/websiteUrl");
const { applyAxexRestrictions } = require("../setup/restrictions");
const { markEditing, isPromptExpired } = require("../events/channelSetupPrompt");

async function handleHoneypotAppeal(interaction, eventId) {
  const db = require("../db/client");
  const event = await db.getHoneypotEvent(eventId).catch(() => null);
  if (!event || event.guild_id !== interaction.guild?.id || event.user_id !== interaction.user?.id || event.released_at) {
    await interaction.reply({ content: "This appeal is unavailable.", flags: MessageFlags.Ephemeral }); return;
  }
  const appealed = await db.markHoneypotEventAppealed(event.id);
  if (!appealed) { await interaction.reply({ content: "You may submit at most one appeal every 24 hours, and not after release.", flags: MessageFlags.Ephemeral }); return; }
  const config = await getGuildConfig(interaction.guild.id);
  const channel = config?.log_channel_id ? await interaction.guild.channels.fetch(config.log_channel_id).catch(() => null) : null;
  if (channel?.isTextBased()) {
    const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require("discord.js");
    await channel.send({ embeds: [new EmbedBuilder().setColor(0xf59e0b).setTitle("Honeypot Appeal").setDescription(`<@${event.user_id}> appealed honeypot event \`${event.id}\`.
Reasons: ${(event.reason_codes || []).join(", ") || "none"}`)], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("axex_hp_release_" + event.id).setLabel("Release").setStyle(ButtonStyle.Success), new ButtonBuilder().setCustomId("axex_hp_keep_" + event.id).setLabel("Keep").setStyle(ButtonStyle.Secondary))], allowedMentions: { parse: [] } }).catch(() => {});
  }
  await interaction.reply({ content: "Your appeal was sent to the server moderators.", flags: MessageFlags.Ephemeral });
}

function disableHoneypotButtons(message) {
  return message?.edit({
    components: (message.components || []).map((row) => ({
      ...row,
      components: row.components?.map((button) => ({ ...button, disabled: true })),
    })),
  }).catch(() => {});
}

async function updateHoneypotReleaseEmbed(message, details) {
  if (!message?.embeds?.[0]) return;
  const { EmbedBuilder } = require("discord.js");
  const existing = message.embeds[0].description || "";
  const lines = [
    "**Honeypot Release**",
    `Released by: <@${details.moderatorId}>`,
    `Quarantined removed: ${details.quarantinedRemoved ? "Yes" : "No"}`,
    `Unverified assigned: ${details.unverifiedAssigned ? "Yes" : "No"}`,
    `Portal reset: ${details.portalReset ? "OK" : "FAILED — the user may remain locked until the cooldown or lock expires"}`,
    "User must verify again",
  ];
  await message.edit({
    embeds: [EmbedBuilder.from(message.embeds[0]).setDescription(`${existing}\n\n${lines.join("\n")}`)],
  }).catch(() => {});
}

async function handleHoneypotAction(interaction, eventId, action) {
  const db = require("../db/client");
  const allowed = interaction.guild && await isAxexAdmin(interaction.guild.id, interaction.user.id, interaction.guild.ownerId);
  if (!allowed) {
    await interaction.reply({ content: "Only the server owner or an Axex administrator may manage honeypot actions.", flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const event = await db.getHoneypotEvent(eventId).catch(() => null);
  if (!event || event.guild_id !== interaction.guild.id || event.released_at) {
    await interaction.editReply("This honeypot event is stale or already released."); return;
  }
  if (action === "keep") {
    await disableHoneypotButtons(interaction.message);
    await interaction.editReply("Honeypot quarantine kept."); return;
  }

  const config = await getGuildConfig(interaction.guild.id);
  const member = await interaction.guild.members.fetch(event.user_id).catch(() => null);
  const message = interaction.message;
  if (!member) {
    let portalReset = true;
    try {
      const response = await fetch(websiteUrl("/api/bot/honeypot-release"), {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": getPortalApiKey() },
        body: JSON.stringify({ guildId: interaction.guild.id, userId: event.user_id }),
        signal: AbortSignal.timeout(5000),
      });
      portalReset = response.ok;
    } catch {
      portalReset = false;
    }
    await db.markHoneypotEventReleased(event.id, interaction.user.id, "Released by administrator");
    await updateHoneypotReleaseEmbed(message, {
      moderatorId: interaction.user.id,
      quarantinedRemoved: true,
      unverifiedAssigned: true,
      portalReset,
    });
    await disableHoneypotButtons(message);
    await interaction.editReply(portalReset
      ? "The user has left the server. The honeypot event was released and the portal state was reset."
      : "The user has left the server. The event was released, but the portal reset failed; the user may remain locked until the cooldown or lock expires.");
    return;
  }

  if (!config?.unverified_role_id) {
    await interaction.editReply("Release failed: the Unverified role is not configured. Quarantined was left in place; fix the configuration and retry.");
    return;
  }

  try {
    await member.roles.add(config.unverified_role_id, "Honeypot quarantine release");
  } catch (error) {
    await interaction.editReply(`Release failed: could not assign Unverified (${error.message}). Quarantined was left in place; fix the role hierarchy or permissions and retry.`);
    return;
  }

  try {
    await member.roles.remove(config.quarantined_role_id, "Honeypot quarantine release");
  } catch (error) {
    await interaction.editReply(`Release failed: Unverified was assigned, but Quarantined could not be removed (${error.message}). The event was not released; fix the role hierarchy or permissions and retry.`);
    return;
  }

  let portalReset = false;
  try {
    const response = await fetch(websiteUrl("/api/bot/honeypot-release"), {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": getPortalApiKey() },
      body: JSON.stringify({ guildId: interaction.guild.id, userId: event.user_id }),
      signal: AbortSignal.timeout(5000),
    });
    portalReset = response.ok;
  } catch {
    portalReset = false;
  }

  await db.markHoneypotEventReleased(event.id, interaction.user.id, "Released by administrator");
  await updateHoneypotReleaseEmbed(message, {
    moderatorId: interaction.user.id,
    quarantinedRemoved: true,
    unverifiedAssigned: true,
    portalReset,
  });
  await disableHoneypotButtons(message);
  await interaction.editReply(portalReset
    ? "Honeypot quarantine released. Unverified was assigned; the user must verify again."
    : "Honeypot quarantine released, but the portal reset failed. The user must verify again and may remain locked until the cooldown or lock expires.");
}
async function execute(interaction) {
  const appeal = /^axex_hp_appeal_(\d+)$/.exec(interaction.customId || "");
  if (interaction.isButton() && appeal) { await handleHoneypotAppeal(interaction, appeal[1]); return; }
  const honeypot = /^(?:axex_hp_(release|keep))_(\d+)$/.exec(interaction.customId || "");
  if (interaction.isButton() && honeypot) { await handleHoneypotAction(interaction, honeypot[2], honeypot[1]); return; }
  if (interaction.isStringSelectMenu() && /^vlog:[1-9][0-9]{7}$/.test(interaction.customId)) {
    await logSelectHandler.execute(interaction);
    return;
  }

  if (
    interaction.isStringSelectMenu() &&
    interaction.customId.startsWith("axex_setup_roles_")
  ) {
    await handleRoleSelect(interaction);
    return;
  }

  const manualReview = /^axex_review:(approve|deny|ban):([1-9][0-9]{7})$/.exec(
    interaction.customId || "",
  );
  if (interaction.isButton() && manualReview) {
    try {
      const allowed = interaction.guild && await isAxexAdmin(
        interaction.guild.id,
        interaction.user.id,
        interaction.guild.ownerId,
      );
      if (!allowed) {
        await interaction.reply({
          content: "Only the server owner or an Axex administrator may review this case.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const action = manualReview[1];
      const caseCode = manualReview[2];
      const row = await caseStore.getByCode(interaction.guild.id, caseCode);
      if (!row || row.status !== "pending_review") {
        await interaction.editReply("This review case is stale or already resolved.");
        return;
      }
      const member = await interaction.guild.members.fetch(row.user_id).catch(() => null);
      const config = await getGuildConfig(interaction.guild.id);
      if (!member || !config?.setup_done) {
        await interaction.editReply("The member or verification roles are unavailable.");
        return;
      }
      const { createReviewWorkflow, updatePortalReview } = require("../utils/reviewWorkflow");
      const { quarantineUser } = require("../verification/verifySystem");
      const { flagAccount } = require("../utils/intelligenceClient");
      const workflow = createReviewWorkflow({
        caseStore,
        quarantineMember: quarantineUser,
        approveMember: async (target, guildConfig) => {
          if (!guildConfig.verified_role_id || !guildConfig.unverified_role_id) {
            throw new Error("Verification roles are not configured");
          }
          const remove = [guildConfig.unverified_role_id, guildConfig.quarantined_role_id]
            .filter(Boolean);
          if (remove.length) await target.roles.remove(remove, "Axex manual review approval");
          await target.roles.add(guildConfig.verified_role_id, "Axex manual review approval");
        },
        banMember: (target, reason) => target.ban({ reason }),
        updatePortal: updatePortalReview,
        flagAccount,
        sendLiveUpdate: (guild, data) => sendLiveUpdate(guild, data),
        logAction: (data) => logVerificationEvent({
          ...data,
          username: member.user.tag,
          accountAge: require("../verification/verifySystem").accountAgeDays(member),
        }),
      });
      const result = await workflow.apply({
        guild: interaction.guild,
        member,
        config,
        caseRow: row,
        action,
        actorId: interaction.user.id,
        actorTag: interaction.user.tag,
      });
      if (!result.resolved) {
        await interaction.editReply("Another administrator already resolved this case.");
        return;
      }
      const completedAction = {
        approve: "approved",
        deny: "denied",
        ban: "banned",
      }[action];
      await interaction.editReply(`Case ${caseCode} was ${completedAction} by ${interaction.user.tag}.`);
    } catch (error) {
      console.error("[Verification Review] Action failed:", error.message);
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply("This review action could not be completed. The case remains available for review.").catch(() => {});
      } else {
        await interaction.reply({
          content: "This review action could not be completed.",
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
    }
    return;
  }

  const review = /^axex_botverify:(approve|deny):([1-9][0-9]{7})$/.exec(interaction.customId || "");
  if (interaction.isButton() && review) {
    try {
      const action = review[1];
      const caseCode = review[2];
      const allowed = interaction.guild && await isAxexAdmin(
        interaction.guild.id,
        interaction.user.id,
        interaction.guild.ownerId,
      );
      if (!allowed) {
        await interaction.reply({ content: "Only the server owner or an Axex administrator may review this bot.", flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const row = await botVerificationStore.getLogByCase(interaction.guild.id, caseCode);
      if (!row || !["unverified", "impersonation_suspect"].includes(row.result)) {
        await interaction.editReply("This bot-verification case is stale or already resolved.");
        return;
      }
      const member = await interaction.guild.members.fetch(row.bot_id).catch(() => null);
      if (action === "approve") {
        if (member?.roles?.highest && row.original_permissions) await member.roles.highest.setPermissions(BigInt(row.original_permissions), "Axex bot verification approval");
        await botVerificationStore.whitelist(interaction.guild.id, row.bot_id, interaction.user.id);
        await botVerificationStore.markAction(row.id, "approved");
        await interaction.editReply("Bot approved and added to the server whitelist.");
      } else {
        if (member) await member.kick("Axex bot verification denial").catch(() => {});
        await botVerificationStore.markAction(row.id, "denied");
        await interaction.editReply("Bot denied and removed from the server.");
      }
    } catch (error) {
      console.error("[Bot Verification] Admin action failed:", error instanceof Error ? error.message : "unknown error");
      if (interaction.deferred || interaction.replied) await interaction.editReply("This bot-verification action could not be completed.").catch(() => {});
      else await interaction.reply({ content: "This bot-verification action could not be completed.", flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    return;
  }

  const channelPrompt = /^axex_chan_(setup|ignore)_(\d+)$/.exec(interaction.customId || "");
  if (interaction.isButton() && channelPrompt) {
    const allowed = interaction.guild && await isAxexAdmin(interaction.guild.id, interaction.user.id, interaction.guild.ownerId);
    if (!allowed) {
      await interaction.reply({ embeds: [embeds.setup.permissionDenied()], flags: MessageFlags.Ephemeral });
      return;
    }
    if (isPromptExpired(interaction.message?.createdTimestamp || Date.now())) {
      await interaction.update({ embeds: [embeds.setup.channelPromptExpired()], components: [] });
      return;
    }
    const channel = interaction.guild.channels.cache.get(channelPrompt[2]);
    const config = await getGuildConfig(interaction.guild.id);
    try {
      if (!channel || !config?.setup_done) throw new Error("The channel or Axex configuration is unavailable");
      if (channelPrompt[1] === "ignore") {
        await addIgnoredChannel(interaction.guild.id, channel.id, interaction.user.id);
      } else {
        markEditing(channel.id);
        await applyAxexRestrictions(channel, {
          unverifiedRoleId: config.unverified_role_id,
          quarantinedRoleId: config.quarantined_role_id,
          reason: "Axex channel prompt setup",
        });
      }
      await interaction.update({ embeds: [embeds.setup.channelPromptResult(channel, channelPrompt[1])], components: [] });
    } catch (error) {
      await interaction.update({ embeds: [embeds.setup.channelPromptError(error)], components: [] });
    }
    return;
  }

  if (!interaction.isButton() || !interaction.customId.startsWith("axex_"))
    return;

  if (interaction.customId.startsWith("axex_setup_")) {
    await handleSetupButton(interaction);
    return;
  }

  if (interaction.customId === "axex_help") {
    await interaction.reply({
      content: embeds.system.help(),
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.customId === "axex_verify_start") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    if (!interaction.guild) {
      await interaction.editReply({ embeds: [embeds.replies.guildOnly()] });
      return;
    }

    const ownerId = interaction.guild.ownerId;
    const userId = interaction.user?.id;
    if (typeof ownerId === "string" && ownerId && userId === ownerId) {
      await interaction.editReply(embeds.memberChecks.ownerSkipped());
      return;
    }

    let member = interaction.member;
    if (
      !member?.user ||
      member.user.id !== userId ||
      member.guild?.id !== interaction.guild.id ||
      typeof member.roles?.cache?.has !== "function"
    ) {
      try {
        member = await interaction.guild.members.fetch(userId);
      } catch {
        member = null;
      }
    }
    if (
      !member?.user ||
      member.user.id !== userId ||
      member.guild?.id !== interaction.guild.id ||
      typeof member.roles?.cache?.has !== "function"
    ) {
      await interaction.editReply({
        embeds: [embeds.system.verificationLinkError()],
      });
      return;
    }

    const config = await getGuildConfig(interaction.guild.id);
    if (!config?.setup_done) {
      await interaction.editReply({ embeds: [embeds.replies.notConfigured()] });
      return;
    }

    await interaction.editReply({
      content: embeds.system.preparingVerification(),
    });
    await handleVerifyStart(interaction, config, { member });
    return;
  }

  if (!interaction.guild) {
    await interaction.reply({
      embeds: [embeds.replies.guildOnly()],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const config = await getGuildConfig(interaction.guild.id);
  if (!config?.setup_done) {
    await interaction.reply({
      embeds: [embeds.replies.notConfigured()],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
}

module.exports = { execute, handleHoneypotAction, handleHoneypotAppeal };
