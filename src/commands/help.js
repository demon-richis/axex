const { MessageFlags } = require("discord.js");
const registryModule = require("../prefix/registry");
const { registry, canRun, resolveCommand } = registryModule;
const slashCommands = require("./definitions");
const messages = require("../config/messages/commands");
const E = require("../verification/emojis");

function typeName(type) {
  return ({ 1: "subcommand", 2: "subcommand group", 3: "string", 4: "integer", 5: "boolean", 6: "user", 7: "channel", 8: "role", 9: "mentionable", 10: "number", 11: "attachment" })[type] || "option";
}

function definitionsFor(entry) {
  const command = slashCommands.find((item) => item.name === entry.slashName);
  if (!command) return [];
  const options = command.options || [];
  if (entry.slashGroup) {
    const group = options.find((item) => item.name === entry.slashGroup);
    return group?.options || [];
  }
  if (entry.slashSubcommand) {
    const subcommand = options.find((item) => item.name === entry.slashSubcommand);
    return subcommand ? [subcommand] : [];
  }
  return options;
}

function optionLines(option, depth = 0) {
  const indent = "  ".repeat(depth);
  const kind = typeName(option.type);
  const required = [1, 2].includes(option.type) ? "" : (option.required ? "required" : "optional");
  const requirementLabel = required ? ", " + required : "";
  const choices = option.choices?.length
    ? " · choices: " + option.choices.map((choice) => choice.value).join(", ")
    : "";
  const bounds = option.type === 4 && (option.min_value != null || option.max_value != null)
    ? " · range: " + (option.min_value ?? "—") + " to " + (option.max_value ?? "—")
    : option.type === 3 && (option.min_length != null || option.max_length != null)
      ? " · length: " + (option.min_length ?? "—") + " to " + (option.max_length ?? "—")
      : "";
  const lines = [E.invisible + " " + indent + E.arrow + " " + option.name + " (" + kind + requirementLabel + ")" + bounds + choices];
  for (const child of option.options || []) lines.push(...optionLines(child, depth + 1));
  return lines;
}

function permissionLabel(entry) {
  if (entry.permission === "everyone") return "Everyone";
  if (entry.permission === "owner") return "Server owner only";
  if (entry.permissionMode === "manageGuild") return "Manage Server permission";
  if (entry.permissionMode === "manageGuildAndAdmin") return "Server owner; or Manage Server plus Axex administrator";
  return "Server owner or Axex administrator";
}

async function visibleEntries(guild, user, member, permissionCheck = canRun, memberPermissions = null) {
  const result = [];
  for (const entry of registry) {
    if (await permissionCheck(entry, guild, user, { member, memberPermissions })) result.push(entry);
  }
  return result;
}

function aliasLine(entry) {
  return entry.aliases.length ? " · aliases: " + entry.aliases.map((alias) => "$" + alias).join(", ") : "";
}

function overviewLines(entries) {
  const order = ["Setup", "Verification", "Quarantine & Cases", "Honeypot", "Admin", "Utility"];
  const categories = order.filter((name) => entries.some((entry) => entry.category === name));
  const lines = [];
  for (const category of categories) {
    lines.push(E.invisible + " __**" + category + "**__");
    for (const entry of entries.filter((item) => item.category === category)) {
      lines.push(E.invisible + " " + E.arrow + " " + entry.usage.join(" / ") + aliasLine(entry) + " — " + entry.summary);
    }
  }
  return lines;
}

function categoryLines(entries, category) {
  return entries.filter((entry) => entry.category === category).map((entry) =>
    E.invisible + " " + E.arrow + " " + entry.usage.join(" / ") + aliasLine(entry) + " — " + entry.summary
  );
}

function slashCommandLabel(entry) {
  if (!entry.slashName) return "No slash equivalent (prefix-only)";
  if (entry.slashGroup) return "/" + entry.slashName + " " + entry.slashGroup + " <subcommand>";
  if (entry.slashSubcommand) return "/" + entry.slashName + " " + entry.slashSubcommand;
  if (entry.prefixSubcommands?.length) return "/" + entry.slashName + " <subcommand>";
  return "/" + entry.slashName;
}

function detailLines(entry) {
  const lines = [
    E.invisible + " " + entry.summary,
    E.invisible + " **Slash:** " + slashCommandLabel(entry),
    E.invisible + " **Aliases:** " + (entry.aliases.length ? entry.aliases.map((alias) => "$" + alias).join(", ") : "None"),
    E.invisible + " **Permission:** " + permissionLabel(entry),
    E.invisible + " **Private result:** " + (entry.privateOutput
      ? (entry.publicSubcommands?.length
        ? "DM for all except: " + entry.publicSubcommands.join(", ") + " (public in configured log channel)"
        : "Sent by DM (public in configured log channel)")
      : "Public in the channel"),
    E.invisible + " __**Usage**__",
    ...entry.usage.map((usage) => E.invisible + " " + E.arrow + " " + usage),
    E.invisible + " __**Options and subcommands**__",
  ];
  const definitions = definitionsFor(entry);
  if (definitions.length) {
    for (const definition of definitions) lines.push(...optionLines(definition));
  } else if (entry.prefixSubcommands?.length) {
    for (const subcommand of entry.prefixSubcommands) {
      lines.push(E.invisible + " " + E.arrow + " " + subcommand + " (subcommand)");
      if (entry.name === "ignore" && ["add", "remove"].includes(subcommand)) {
        lines.push(E.invisible + "   " + E.arrow + " channel (channel, required)");
      }
    }
  } else {
    lines.push(E.invisible + " No additional options.");
  }
  lines.push(E.invisible + " __**Examples**__");
  for (const example of entry.examples) lines.push(E.invisible + " " + E.arrow + " " + example);
  return lines;
}

async function payloadFor(interaction, commandName = null, categoryName = null, permissionCheck = canRun) {
  const entries = await visibleEntries(
    interaction.guild,
    interaction.user,
    interaction.member,
    permissionCheck,
    interaction.memberPermissions,
  );
  if (commandName) {
    const entry = resolveCommand(commandName);
    if (!entry || !entries.some((candidate) => candidate.name === entry.name)) {
      return { embeds: [messages.noCommand()], components: [] };
    }
    return { embeds: [messages.detail(entry, detailLines(entry))], components: [] };
  }

  const order = ["Setup", "Verification", "Quarantine & Cases", "Honeypot", "Admin", "Utility"];
  const categories = order.filter((name) => entries.some((entry) => entry.category === name));
  let embed;
  if (categoryName) {
    if (!categories.includes(categoryName)) return { embeds: [messages.noCommand()], components: [] };
    embed = messages.category(categoryName, categoryLines(entries, categoryName));
  } else {
    embed = messages.overview(overviewLines(entries));
  }
  return { embeds: [embed], components: messages.selectMenu(interaction.user.id, categories) };
}

async function execute(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const target = interaction.options.getString("command");
  const payload = await payloadFor(interaction, target || null);
  await interaction.editReply(payload);
}

async function handleCategory(interaction) {
  const match = /^axex_help_category:(\d{17,20})$/.exec(String(interaction.customId || ""));
  if (!match || !interaction.isStringSelectMenu?.()) return false;
  if (match[1] !== interaction.user.id) {
    await interaction.reply({ embeds: [messages.selectDenied()], flags: MessageFlags.Ephemeral });
    return true;
  }
  const categoryName = interaction.values?.[0] || "";
  const payload = await payloadFor(interaction, null, categoryName);
  await interaction.update(payload);
  return true;
}

module.exports = {
  execute,
  handleCategory,
  payloadFor,
  detailLines,
  optionLines,
  permissionLabel,
  slashCommandLabel,
  typeName,
};
