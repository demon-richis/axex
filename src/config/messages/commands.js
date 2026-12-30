const { EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder } = require("discord.js");
const E = require("../../verification/emojis");
const prefix = require("./prefix");

const FOOTER = "Prefix: $  •  @Axex <command> also works";

function overview(lines) {
  return new EmbedBuilder()
    .setColor(prefix.COLORS.info)
    .setDescription([E.help + " __**Axex Command Guide**__", ...lines].join("\n").slice(0, 4000))
    .setFooter({ text: FOOTER });
}

function category(categoryName, lines) {
  return new EmbedBuilder()
    .setColor(prefix.COLORS.info)
    .setDescription([E.help + " __**" + categoryName + " Commands**__", ...lines].join("\n").slice(0, 4000))
    .setFooter({ text: FOOTER });
}

function detail(entry, lines) {
  return new EmbedBuilder()
    .setColor(prefix.COLORS.info)
    .setDescription([E.help + " __**" + entry.name + " Command**__", ...lines].join("\n").slice(0, 4000))
    .setFooter({ text: FOOTER });
}

function selectMenu(userId, categories) {
  if (!categories.length) return [];
  const menu = new StringSelectMenuBuilder()
    .setCustomId("axex_help_category:" + userId)
    .setPlaceholder("Switch help category")
    .addOptions(categories.map((name) => ({ label: name, value: name })));
  return [new ActionRowBuilder().addComponents(menu)];
}

module.exports = {
  overview,
  category,
  detail,
  selectMenu,
  noCommand: () => prefix.base(prefix.COLORS.warning, E.warning + " __**Command Not Found**__\n" + E.invisible + " That command or alias is not in the Axex registry.\n-# " + E.invisible + " Use $help to browse available commands."),
  selectDenied: () => prefix.base(prefix.COLORS.error, E.protected + " __**Help Menu Restricted**__\n" + E.invisible + " Only the person who opened this help menu can switch its category."),
};
