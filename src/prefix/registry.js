const registry = [
  {
    name: "setup", aliases: ["install"], category: "Setup",
    summary: "Configure Axex roles, channels, and verification policy.",
    usage: ["$setup [option=value ...]"],
    examples: ["$setup", "$setup min-age=7 raid-threshold=10 honeypot=true", "$setup honeypot-sensitivity=high vpn-check=off"],
    permission: "admin", permissionMode: "manageGuildAndAdmin", privateOutput: false, slashName: "setup", handlerKey: "setup", heavy: true,
  },
  {
    name: "repair", aliases: ["fix"], category: "Setup",
    summary: "Run the legacy prefix repair flow; it differs from /axex repair.",
    usage: ["$repair"],
    examples: ["$repair"],
    permission: "admin", privateOutput: false, slashName: "axex", slashSubcommand: "repair", handlerKey: "legacyRepair", heavy: true,
  },
  {
    name: "ping", aliases: ["p", "latency"], category: "Utility",
    summary: "Show Axex response and WebSocket latency.",
    usage: ["$ping"],
    examples: ["$ping", "$latency"],
    permission: "everyone", privateOutput: false, slashName: "ping", handlerKey: "ping",
  },
  {
    name: "eventmode", aliases: ["event", "em"], category: "Setup",
    summary: "Temporarily enable or disable event mode.",
    usage: ["$eventmode on <hours>", "$eventmode off"],
    examples: ["$eventmode on 3", "$eventmode off"],
    permission: "admin", permissionMode: "manageGuildAndAdmin", privateOutput: false, slashName: "eventmode", handlerKey: "eventmode",
  },
  {
    name: "quarantine", aliases: ["q"], category: "Quarantine & Cases",
    summary: "List, inspect, or release quarantined members.",
    usage: ["$quarantine list", "$quarantine inspect <user>", "$quarantine release <user>"],
    examples: ["$quarantine list", "$q inspect @member", "$quarantine release 123456789012345678"],
    permission: "admin", privateOutput: true, publicSubcommands: ["release"], slashName: "quarantine",
    prefixSubcommands: ["list", "inspect", "release"], handlerKey: "quarantine",
  },
  {
    name: "vlog", aliases: ["log", "case", "vl"], category: "Quarantine & Cases",
    summary: "View a verification case timeline or export its audit data.",
    usage: ["$vlog <case-id> [user=@member] [action=VERIFIED] [format=embed|json]"],
    examples: ["$vlog 74633148", "$vlog 74633148 user=@member action=VERIFIED", "$vlog 74633148 format=json"],
    permission: "admin", permissionMode: "manageGuildAndAdmin", privateOutput: true, slashName: "verification-log", handlerKey: "verificationLog", heavy: true,
  },
  {
    name: "settings", aliases: ["policy", "config"], category: "Admin",
    summary: "Show the server's effective verification policy.",
    usage: ["$settings"],
    examples: ["$settings", "$policy"],
    permission: "admin", permissionMode: "manageGuildAndAdmin", privateOutput: true, slashName: "axex", slashSubcommand: "settings", handlerKey: "axex",
  },
  {
    name: "admin", aliases: ["admins"], category: "Admin",
    summary: "Manage the server's Axex administrator allowlist (server owner only).",
    usage: ["$admin add <user>", "$admin remove <user>", "$admin list"],
    examples: ["$admin add @member", "$admin remove 123456789012345678", "$admin list"],
    permission: "owner", privateOutput: true, publicSubcommands: ["add", "remove"], slashName: "axex", slashGroup: "admin",
    prefixSubcommands: ["add", "remove", "list"], handlerKey: "axex",
  },
  {
    name: "botverify", aliases: ["bv"], category: "Verification",
    summary: "Configure bot verification and the approved-bot whitelist.",
    usage: ["$botverify config", "$botverify enable|disable", "$botverify set-unverified-action <alert|restrict|kick>", "$botverify set-blocked-action <alert|kick|ban>", "$botverify whitelist-list", "$botverify whitelist-remove <bot-id>"],
    examples: ["$botverify config", "$botverify enable", "$botverify set-unverified-action restrict", "$botverify whitelist-remove 123456789012345678"],
    permission: "admin", permissionMode: "manageGuild", privateOutput: true,
    publicSubcommands: ["enable", "disable", "set-unverified-action", "set-blocked-action", "whitelist-remove"],
    slashName: "bot-verification", prefixSubcommands: ["config", "enable", "disable", "set-unverified-action", "set-blocked-action", "whitelist-list", "whitelist-remove"], handlerKey: "botVerification",
  },
  {
    name: "ignore", aliases: ["ign"], category: "Admin",
    summary: "Add, remove, or list channels excluded from Axex restrictions.",
    usage: ["$ignore add <#channel|channel-id>", "$ignore remove <#channel|channel-id>", "$ignore list"],
    examples: ["$ignore add #announcements", "$ign remove 123456789012345678", "$ignore list"],
    permission: "admin", privateOutput: false, slashName: null,
    prefixSubcommands: ["add", "remove", "list"], handlerKey: "legacy",
  },
  {
    name: "honeypot", aliases: ["hp"], category: "Honeypot",
    summary: "View honeypot activity statistics or recent events.",
    usage: ["$honeypot stats", "$honeypot recent"],
    examples: ["$honeypot stats", "$hp recent"],
    permission: "admin", privateOutput: true, publicSubcommands: ["stats"], slashName: null,
    prefixSubcommands: ["stats", "recent"], handlerKey: "legacy",
  },
  {
    name: "help", aliases: ["h", "commands", "cmds"], category: "Utility",
    summary: "Browse available Axex commands, aliases, options, and permissions.",
    usage: ["$help", "$help <command-or-alias>"],
    examples: ["$help", "$help setup", "$help bv"],
    permission: "everyone", privateOutput: false, slashName: "help", handlerKey: "help",
  },
];

function validateRegistry(entries = registry) {
  const aliases = new Map();
  const validPermissions = new Set(["everyone", "admin", "owner"]);
  for (const entry of entries) {
    if (!entry || typeof entry.name !== "string" || !entry.name.trim()) {
      throw new Error("Every prefix registry entry needs a command name.");
    }
    if (!Array.isArray(entry.aliases) || !Array.isArray(entry.usage) || !Array.isArray(entry.examples)) {
      throw new Error("Registry entry " + entry.name + " must define aliases, usage, and examples arrays.");
    }
    if (!validPermissions.has(entry.permission) || typeof entry.privateOutput !== "boolean") {
      throw new Error("Registry entry " + entry.name + " has invalid permission or privacy metadata.");
    }
    for (const value of [entry.name, ...entry.aliases]) {
      const normalized = String(value).trim().toLowerCase();
      if (!normalized) throw new Error("Blank command alias in registry entry " + entry.name);
      if (aliases.has(normalized)) {
        throw new Error("Duplicate prefix command or alias \"" + normalized + "\" in " + aliases.get(normalized) + " and " + entry.name);
      }
      aliases.set(normalized, entry.name);
    }
  }
  return aliases;
}

const aliasMap = validateRegistry();

function resolveCommand(name) {
  const normalized = String(name || "").trim().toLowerCase();
  const canonical = aliasMap.get(normalized);
  return canonical ? registry.find((entry) => entry.name === canonical) || null : null;
}

async function canRun(entry, guild, user, options = {}) {
  if (!guild || !user?.id) return false;
  if (entry.permission === "everyone") return true;
  if (entry.permission === "owner") return user.id === guild.ownerId;
  if (user.id === guild.ownerId) return true;
  if (entry.permissionMode === "manageGuild" || entry.permissionMode === "manageGuildAndAdmin") {
    const { PermissionFlagsBits } = require("discord.js");
    const canManage = Boolean(options.memberPermissions?.has?.(PermissionFlagsBits.ManageGuild) ||
      options.member?.permissions?.has?.(PermissionFlagsBits.ManageGuild) ||
      user?.permissions?.has?.(PermissionFlagsBits.ManageGuild));
    if (!canManage) return false;
    if (entry.permissionMode === "manageGuild") return true;
  }
  const authorize = options.isAxexAdmin || require("../utils/axexAdmin").isAxexAdmin;
  return Boolean(await authorize(guild.id, user.id, guild.ownerId));
}

function visibleCategories(entries = registry) {
  return [...new Set(entries.map((entry) => entry.category))];
}

module.exports = { registry, aliasMap, validateRegistry, resolveCommand, canRun, visibleCategories };
