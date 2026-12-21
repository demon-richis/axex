const { EmbedBuilder } = require("discord.js");
const E = require("../../verification/emojis");

const COLORS = { info: 0x5865f2, warning: 0xf59e0b, error: 0xef4444, success: 0x57f287 };

function base(color, description) {
  return new EmbedBuilder().setColor(color).setDescription(description);
}

function text(value) {
  const lines = String(value ?? "").split(/\r?\n/).filter((line) => line.length);
  const description = [E.help + " __**Axex**__", ...lines.map((line) => E.invisible + " " + line)].join("\n").slice(0, 4000);
  return base(COLORS.info, description);
}

module.exports = {
  COLORS,
  base,
  text,
  usageError: (entry, reason) => base(COLORS.warning, [
    E.warning + " __**Invalid Command Usage**__",
    E.invisible + " " + String(reason || "Check the command arguments."),
    ...(entry?.usage || []).map((usage) => E.invisible + " " + E.arrow + " " + usage),
    entry?.examples?.[0] ? E.invisible + " " + E.help + " Example: " + entry.examples[0] : null,
    "-# " + E.invisible + " Use $help " + (entry?.name || "") + " for full options.",
  ].filter(Boolean).join("\n")),
  permissionDenied: () => base(COLORS.error, E.protected + " __**Permission Required**__\n" + E.invisible + " " + E.staff + " You do not have permission to run this command.\n-# " + E.invisible + " Ask a server owner or Axex administrator."),
  guildOnly: () => base(COLORS.error, E.server + " __**Server Only**__\n" + E.invisible + " " + E.warning + " Prefix commands only work inside a server."),
  unknownCommand: (name, suggestion) => base(COLORS.warning, E.help + " __**Unknown Command**__\n" + E.invisible + " " + E.warning + " I don't recognize " + String(name).slice(0, 40) + "." + (suggestion ? "\n" + E.invisible + " " + E.arrow + " Did you mean $" + suggestion + "?" : "") + "\n-# " + E.invisible + " Use $help to see available commands."),
  cooldown: () => base(COLORS.warning, E.cooldown + " __**Command Cooldown**__\n" + E.invisible + " Please slow down and try again when the cooldown ends."),
  sentToDms: () => base(COLORS.success, E.success + " __**Sent to Your DMs**__\n" + E.invisible + " " + E.link + " Check your direct messages for the command result."),
  dmUnavailable: () => base(COLORS.warning, E.warning + " __**Open Your DMs**__\n" + E.invisible + " " + E.user + " I couldn't send the private result. Enable direct messages from server members and run the command again."),
};
