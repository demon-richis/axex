const { MessageFlags } = require("discord.js");
const { getCaseSection } = require("../utils/liveUpdate");
const messages = require("../config/messages");
const prefixMessages = require("../config/messages/prefix");
const { isAxexAdmin } = require("../utils/axexAdmin");

const VALID_SECTIONS = new Set(["intelligence", "user", "details", "timeline", "network", "errors"]);

function setDmMenuIds(components, guildId, caseCode) {
  for (const row of components || []) {
    for (const component of row.components || []) {
      const id = component.data?.custom_id || component.customId || "";
      if (/^vlog(?::|dm:)/.test(id) && typeof component.setCustomId === "function") {
        component.setCustomId("vlogdm:" + guildId + ":" + caseCode);
      }
    }
  }
  return components;
}

async function execute(interaction) {
  if (!interaction.isStringSelectMenu()) return;
  const customId = String(interaction.customId || "");
  const dmMatch = /^vlogdm:(\d{17,20}):([1-9]\d{7})$/.exec(customId);
  const guildMatch = /^vlog:([1-9]\d{7})$/.exec(customId);
  if (!dmMatch && !guildMatch) return;

  const guildId = dmMatch?.[1] || interaction.guildId;
  const caseCode = dmMatch?.[2] || guildMatch?.[1];
  let guild = interaction.guild || null;
  if (!guild && guildId && interaction.client?.guilds?.fetch) {
    guild = await interaction.client.guilds.fetch(guildId).catch(() => null);
  }
  if (!guild || !guildId) {
    await interaction.reply({ embeds: [prefixMessages.text("This log menu is only available inside its server.")], flags: MessageFlags.Ephemeral });
    return;
  }
  if (!(await isAxexAdmin(guildId, interaction.user.id, guild.ownerId))) {
    await interaction.reply({ embeds: [prefixMessages.text("You need Manage Server permission and Axex administrator access to view this verification log.")], flags: MessageFlags.Ephemeral });
    return;
  }

  const section = interaction.values?.[0];
  if (!VALID_SECTIONS.has(section)) {
    await interaction.reply({ embeds: [prefixMessages.text("That log section is not available.")], flags: MessageFlags.Ephemeral });
    return;
  }

  const isDmView = Boolean(dmMatch);
  const fromEphemeralView = interaction.message?.flags?.has(MessageFlags.Ephemeral);
  if (isDmView || fromEphemeralView) await interaction.deferUpdate();
  else await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const editTarget = isDmView
    ? (payload) => interaction.message.edit(payload)
    : (payload) => interaction.editReply(payload);

  try {
    const result = await getCaseSection(guildId, caseCode, section);
    if (!result) {
      await editTarget({ embeds: [prefixMessages.text("That case ID was not found in this server.")] });
      return;
    }
    if (!isDmView && !fromEphemeralView && result.menuExpired) {
      await interaction.editReply({ embeds: [messages.logs.menuExpired(caseCode)], allowedMentions: { parse: [] } });
      return;
    }
    const components = isDmView ? setDmMenuIds(result.components, guildId, caseCode) : result.components;
    await editTarget({
      embeds: [result.embed],
      ...((isDmView || fromEphemeralView) ? { components } : {}),
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    console.error("[LogSelect] Could not load verification case:", error?.code || error?.name || "unknown");
    await editTarget({ embeds: [prefixMessages.text("The verification log could not be loaded. Try again shortly.")] }).catch(() => {});
  }
}

module.exports = { execute, VALID_SECTIONS, setDmMenuIds };
