require("dotenv").config();

const { REST, Routes, PermissionFlagsBits } = require("discord.js");

const commands = [
  {
    name: "bot-verification",
    description: "Manage Axex bot verification",
    default_member_permissions: PermissionFlagsBits.ManageGuild.toString(),
    dm_permission: false,
    options: [
      { name: "config", type: 1, description: "View bot verification configuration" },
      { name: "enable", type: 1, description: "Enable bot verification" },
      { name: "disable", type: 1, description: "Disable bot verification" },
      { name: "set-unverified-action", type: 1, description: "Set action for unverified bots", options: [{ name: "action", type: 3, required: true, description: "Action", choices: [{ name: "alert", value: "alert" }, { name: "restrict", value: "restrict" }, { name: "kick", value: "kick" }] }] },
      { name: "set-blocked-action", type: 1, description: "Set action for blocked bots", options: [{ name: "action", type: 3, required: true, description: "Action", choices: [{ name: "alert", value: "alert" }, { name: "kick", value: "kick" }, { name: "ban", value: "ban" }] }] },
      { name: "whitelist-list", type: 1, description: "List approved bots" },
      { name: "whitelist-remove", type: 1, description: "Remove an approved bot", options: [{ name: "bot", type: 3, required: true, description: "17-20 digit bot ID", min_length: 17, max_length: 20 }] },
    ],
  },
  {
    name: "ping",
    description: "Test whether Axex is responding",
  },
  {
    name: "setup",
    description: "Configure Axex verification system for this server",
    default_member_permissions: PermissionFlagsBits.ManageGuild.toString(),
    dm_permission: false,
    options: [
      {
        name: "min-age",
        description: "Minimum account age in days (default: 7)",
        type: 4,
        required: false,
        min_value: 0,
        max_value: 365,
      },
      {
        name: "raid-threshold",
        description: "Joins per 30s to trigger raid mode (default: 10)",
        type: 4,
        required: false,
        min_value: 3,
        max_value: 50,
      },
      {
        name: "raid-age",
        description:
          "Account age requirement during raid mode in days (default: 30)",
        type: 4,
        required: false,
        min_value: 0,
        max_value: 365,
      },
      {
        name: "raid-timing",
        description:
          "Minimum click speed during raid mode in ms (default: 2500)",
        type: 4,
        required: false,
        min_value: 1000,
        max_value: 5000,
      },
      {
        name: "honeypot",
        description: "Enable honeypot button (default: true)",
        type: 5,
        required: false,
      },
      {
        name: "honeypot-shadow",
        description: "Log honeypot evidence without acting on it (default: true)",
        type: 5,
        required: false,
      },
      {
        name: "honeypot-sensitivity",
        description: "Honeypot detection sensitivity (default: medium)",
        type: 3,
        required: false,
        choices: [
          { name: "Low", value: "low" },
          { name: "Medium", value: "medium" },
          { name: "High", value: "high" },
        ],
      },
      {
        name: "vpn-check",
        description: "Enable VPN/proxy detection (default: true)",
        type: 5,
        required: false,
      },
      {
        name: "member-timeout-minutes",
        description: "Kick unfinished verifications after this many minutes (0 disables)",
        type: 4,
        required: false,
        min_value: 0,
        max_value: 10080,
      },
      {
        name: "timeout-reminder-minutes",
        description: "Send the reminder this many minutes after verification starts",
        type: 4,
        required: false,
        min_value: 1,
        max_value: 10079,
      },
      {
        name: "new-account-action",
        description: "Action for accounts below min-age (default: warn)",
        type: 3,
        required: false,
        choices: [
          { name: "warn", value: "warn" },
          { name: "strict", value: "strict" },
          { name: "block", value: "block" },
        ],
      },
      {
        name: "suspicious-action",
        description: "Action for suspicious timing (default: flag)",
        type: 3,
        required: false,
        choices: [
          { name: "flag", value: "flag" },
          { name: "quarantine", value: "quarantine" },
        ],
      },
    ],
  },
  {
    name: "eventmode",
    description: "Enable or disable event mode (disables account age check)",
    default_member_permissions: PermissionFlagsBits.ManageGuild.toString(),
    dm_permission: false,
    options: [
      {
        name: "action",
        type: 3,
        description: "Enable or disable event mode",
        required: true,
        choices: [
          { name: "on", value: "on" },
          { name: "off", value: "off" },
        ],
      },
      {
        name: "hours",
        type: 4,
        description: "Auto-disable after this many hours (1-24)",
        required: false,
        min_value: 1,
        max_value: 24,
      },
    ],
  },
  {
    name: "quarantine",
    description: "Manage quarantined members and cases",
    dm_permission: false,
    options: [
      { name: "list", type: 1, description: "List active quarantine cases" },
      {
        name: "inspect",
        type: 1,
        description: "Inspect a member's quarantine case",
        options: [
          {
            name: "user",
            type: 6,
            description: "Member to inspect",
            required: true,
          },
        ],
      },
      {
        name: "release",
        type: 1,
        description: "Release a member and require verification again",
        options: [
          {
            name: "user",
            type: 6,
            description: "Member to release",
            required: true,
          },
        ],
      },
    ],
  },
  {
    name: "axex",
    description: "Manage and repair Axex security installation",
    default_member_permissions: PermissionFlagsBits.ManageGuild.toString(),
    dm_permission: false,
    options: [
      {
        name: "settings",
        type: 1,
        description: "View effective verification policy settings",
      },
      {
        name: "repair",
        type: 1,
        description:
          "Repair missing Axex roles, channels, permissions, and panel",
      },
      {
        name: "admin",
        type: 2,
        description: "Manage server-scoped Axex administrators (owner only)",
        options: [
          {
            name: "add",
            type: 1,
            description: "Add an Axex administrator",
            options: [
              {
                name: "user",
                type: 6,
                description: "User to add",
                required: true,
              },
            ],
          },
          {
            name: "remove",
            type: 1,
            description: "Remove an Axex administrator",
            options: [
              {
                name: "user",
                type: 6,
                description: "User to remove",
                required: true,
              },
            ],
          },
          {
            name: "list",
            type: 1,
            description: "List Axex administrators",
          },
        ],
      },
    ],
  },
  {
    name: "verification-log",
    description: "View the complete verification timeline for a case ID",
    default_member_permissions: PermissionFlagsBits.ManageGuild.toString(),
    dm_permission: false,
    options: [
      {
        name: "reference",
        description: "8-digit Case ID or legacy AX- reference",
        type: 3,
        required: false,
        min_length: 8,
        max_length: 35,
      },
      {
        name: "user",
        description: "Filter events for a Discord user",
        type: 6,
        required: false,
      },
      {
        name: "action",
        description: "Filter by event action, such as VERIFIED",
        type: 3,
        required: false,
        max_length: 80,
      },
      {
        name: "format",
        description: "Choose an embed report or complete JSON export",
        type: 3,
        required: false,
        choices: [
          { name: "Detailed embeds", value: "embed" },
          { name: "JSON export", value: "json" },
        ],
      },
    ],
  },
];

async function deployCommands({
  token = process.env.BOT_TOKEN,
  clientId = process.env.CLIENT_ID,
} = {}) {
  if (!token || !clientId) {
    throw new Error("BOT_TOKEN and CLIENT_ID (or a connected client ID) are required to deploy commands.");
  }

  const rest = new REST({ version: "10" }).setToken(token);
  await rest.put(Routes.applicationCommands(clientId), { body: commands });
  console.log(`Slash commands registered globally (${commands.length})`);
  return commands.length;
}

if (require.main === module) {
  deployCommands().catch((error) => {
    console.error("Could not register global slash commands:", error);
    process.exitCode = 1;
  });
}

module.exports = { deployCommands, commands };
