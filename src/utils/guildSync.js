const { getSql } = require("../db/client");
const { getPollingConfig } = require("../config/polling");
const { logDeduplicated } = require("./logDeduplicator");
const dbHealth = require("./dbHealth");

function guildRecord(guild) {
  return {
    guild_id: String(guild.id),
    name: guild.name,
    icon: guild.icon ?? null,
    owner_id: String(guild.ownerId ?? guild.ownerID ?? ""),
    member_count: Number(guild.memberCount ?? 0),
  };
}

function createGuildSync(sqlProvider) {
  async function upsertGuild(guild) {
    if (dbHealth.isDbUnavailable()) return false;
    try {
      const record = guildRecord(guild);
      await sqlProvider()`
        INSERT INTO dashboard.bot_guilds (guild_id, name, icon, owner_id, member_count, last_seen_at, removed_at)
        VALUES (${record.guild_id}, ${record.name}, ${record.icon}, ${record.owner_id}, ${record.member_count}, NOW(), NULL)
        ON CONFLICT (guild_id) DO UPDATE SET
          name = EXCLUDED.name, icon = EXCLUDED.icon, owner_id = EXCLUDED.owner_id,
          member_count = EXCLUDED.member_count, last_seen_at = NOW(), removed_at = NULL
      `;
      return true;
    } catch (error) {
      logDeduplicated(console, "error", "guild-sync:upsert", `[Axex] Could not sync guild ${guild?.id ?? "unknown"}:`, error.message);
      return false;
    }
  }

  async function markGuildRemoved(guildId) {
    if (dbHealth.isDbUnavailable()) return false;
    try {
      await sqlProvider()`
        UPDATE dashboard.bot_guilds SET removed_at = NOW()
        WHERE guild_id = ${String(guildId)}
      `;
      return true;
    } catch (error) {
      logDeduplicated(console, "error", "guild-sync:remove", `[Axex] Could not mark guild ${guildId} removed:`, error.message);
      return false;
    }
  }

  async function syncAllGuilds(client) {
    if (dbHealth.isDbUnavailable()) return false;
    try {
      const records = [...client.guilds.cache.values()].map(guildRecord);
      if (!records.length) return true;
      await sqlProvider()`
        INSERT INTO dashboard.bot_guilds (guild_id, name, icon, owner_id, member_count, last_seen_at, removed_at)
        SELECT guild_id, name, icon, owner_id, member_count, NOW(), NULL
        FROM jsonb_to_recordset(${JSON.stringify(records)}::jsonb)
          AS guild(guild_id TEXT, name TEXT, icon TEXT, owner_id TEXT, member_count INTEGER)
        ON CONFLICT (guild_id) DO UPDATE SET
          name = EXCLUDED.name, icon = EXCLUDED.icon, owner_id = EXCLUDED.owner_id,
          member_count = EXCLUDED.member_count, last_seen_at = NOW(), removed_at = NULL
      `;
      console.log(`[Axex] Synced metadata for ${records.length} joined guild(s).`);
      return true;
    } catch (error) {
      logDeduplicated(console, "error", "guild-sync:all", "[Axex] Could not sync joined guilds:", error.message);
      return false;
    }
  }

  let lastHeartbeatAt = 0;
  async function updateGuildHeartbeat(client, force = false) {
    if (dbHealth.isDbUnavailable()) return false;
    if (!force && Date.now() - lastHeartbeatAt < getPollingConfig().heartbeatIntervalMs) return false;
    const guildIds = [...client.guilds.cache.keys()].map(String);
    if (!guildIds.length) return true;
    lastHeartbeatAt = Date.now();
    try {
      await sqlProvider()`
        UPDATE dashboard.bot_guilds SET last_seen_at = NOW(), removed_at = NULL
        WHERE guild_id = ANY(${guildIds})
      `;
      return true;
    } catch (error) {
      logDeduplicated(console, "error", "guild-sync:heartbeat", "[Axex] Guild heartbeat failed:", error.message);
      return false;
    }
  }

  function startGuildHeartbeat(client, options = {}) {
    let stopping = false;
    let inFlight = null;
    const timer = options.managedPolling ? null : (options.setInterval || setInterval)(() => {
      if (stopping || inFlight) return;
      inFlight = updateGuildHeartbeat(client).finally(() => { inFlight = null; });
    }, getPollingConfig().heartbeatIntervalMs);
    timer?.unref?.();
    const stop = () => {
      stopping = true;
      if (timer) (options.clearInterval || clearInterval)(timer);
      return inFlight || Promise.resolve();
    };
    stop.unrefCalled = Boolean(timer?.unrefCalled);
    return stop;
  }

  return { upsertGuild, markGuildRemoved, syncAllGuilds, startGuildHeartbeat, updateGuildHeartbeat };
}

const production = createGuildSync(getSql);
module.exports = { ...production, createGuildSync };
