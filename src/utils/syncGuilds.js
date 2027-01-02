const { PermissionsBitField } = require('discord.js');
const { getGuildConfig, savePanelMessageId } = require('../db/client');
const messages = require('../config/messages');
const dbHealth = require("./dbHealth");
const { logDeduplicated } = require("./logDeduplicator");

// Alias flags can share a bit value; normalize to unique canonical permission names.
const ALL_PERMISSION_NAMES = [
  ...new Set(
    Object.values(PermissionsBitField.Flags).map(
      (flag) => new PermissionsBitField(flag).toArray()[0],
    ),
  ),
];

// Reconcile only AxeX-managed principals; preserve staff/custom role overwrites.
async function applyManagedOverwrites(channel, rules) {
  for (const rule of rules) {
    const allowed = new Set(new PermissionsBitField(rule.allow).toArray());
    const denied = new Set(new PermissionsBitField(rule.deny).toArray());
    const options = {};
    for (const permission of ALL_PERMISSION_NAMES) {
      options[permission] = allowed.has(permission) ? true : denied.has(permission) ? false : null;
    }
    await channel.permissionOverwrites.edit(
      rule.id,
      options,
      "AxeX startup permission sync; preserve unrelated roles",
    );
  }
}

async function syncAllGuilds(client) {
  if (dbHealth.isDbUnavailable()) return;
  console.log(`[Axex] Syncing permissions for ${client.guilds.cache.size} servers...`);

  for (const [, guild] of client.guilds.cache) {
    try {
      const config = await getGuildConfig(guild.id);
      if (!config?.setup_done) continue;

      const verifyChannel = guild.channels.cache.get(config.verify_channel_id);
      const quarantineChannel = guild.channels.cache.get(config.quarantine_channel_id);
      const logChannel = guild.channels.cache.get(config.log_channel_id);

      const unverifiedRole = guild.roles.cache.get(config.unverified_role_id);
      const verifiedRole = guild.roles.cache.get(config.verified_role_id);
      const quarantinedRole = guild.roles.cache.get(config.quarantined_role_id);
      const botRole = guild.members.me?.roles.botRole || guild.roles.cache.get(guild.client.user.id);

      if (!verifyChannel || !unverifiedRole || !verifiedRole || !quarantinedRole || !botRole) continue;

      await applyManagedOverwrites(verifyChannel, [
        { id: guild.roles.everyone, deny: [PermissionsBitField.Flags.ViewChannel] },
        {
          id: unverifiedRole.id,
          allow: [
            PermissionsBitField.Flags.ViewChannel,
            PermissionsBitField.Flags.ReadMessageHistory,
          ],
          deny: [
            PermissionsBitField.Flags.SendMessages,
            PermissionsBitField.Flags.CreatePublicThreads,
            PermissionsBitField.Flags.CreatePrivateThreads,
            PermissionsBitField.Flags.AddReactions,
          ],
        },
        { id: verifiedRole.id, deny: [PermissionsBitField.Flags.ViewChannel] },
        { id: quarantinedRole.id, deny: [PermissionsBitField.Flags.ViewChannel] },
        {
          id: botRole.id,
          allow: [
            PermissionsBitField.Flags.ViewChannel,
            PermissionsBitField.Flags.SendMessages,
            PermissionsBitField.Flags.UseExternalEmojis,
          ],
        },
      ]);

      if (quarantineChannel) {
        await applyManagedOverwrites(quarantineChannel, [
          { id: guild.roles.everyone, deny: [PermissionsBitField.Flags.ViewChannel] },
          {
            id: quarantinedRole.id,
            allow: [
              PermissionsBitField.Flags.ViewChannel,
              PermissionsBitField.Flags.ReadMessageHistory,
              PermissionsBitField.Flags.CreatePrivateThreads,
              PermissionsBitField.Flags.SendMessagesInThreads,
            ],
            deny: [PermissionsBitField.Flags.SendMessages],
          },
          { id: unverifiedRole.id, deny: [PermissionsBitField.Flags.ViewChannel] },
          { id: verifiedRole.id, deny: [PermissionsBitField.Flags.ViewChannel] },
          {
            id: botRole.id,
            allow: [
              PermissionsBitField.Flags.ViewChannel,
              PermissionsBitField.Flags.SendMessages,
              PermissionsBitField.Flags.ManageThreads,
            ],
          },
        ]);
      }

      if (logChannel) {
        await applyManagedOverwrites(logChannel, [
          { id: guild.roles.everyone, deny: [PermissionsBitField.Flags.ViewChannel] },
          {
            id: botRole.id,
            allow: [
              PermissionsBitField.Flags.ViewChannel,
              PermissionsBitField.Flags.SendMessages,
              PermissionsBitField.Flags.ReadMessageHistory,
            ],
          },
        ]);
      }

      if (verifyChannel) {
        try {
          const existingMessage = config.panel_message_id
            ? await verifyChannel.messages.fetch(config.panel_message_id).catch(() => null)
            : null;

          const hasPanel = existingMessage?.components?.some((row) =>
            row.components?.some((component) => component.customId === "axex_verify_start"),
          );
          if (!hasPanel) {
            const panel = await verifyChannel.send(messages.verify.permanentPanel(guild.name));
            await savePanelMessageId(guild.id, panel.id);
            console.log(`[Axex] Sent missing verify panel in ${guild.name}`);
          }
        } catch (error) {

          logDeduplicated(console, "error", "guild-permission-sync:panel", "[Axex] Panel refresh failed:", error.message);

        }
      }

      console.log(`[Axex] Synced: ${guild.name}`);
    } catch (err) {
      logDeduplicated(console, "error", "guild-permission-sync:guild", `[Axex] Sync failed for ${guild.id}:`, err.message);
    }
  }

  console.log('[Axex] Sync complete.');
}

module.exports = { syncAllGuilds };
