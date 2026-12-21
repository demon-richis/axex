const { EmbedBuilder } = require("discord.js");
const E = require("../../verification/emojis");
function stats(row = {}, config = {}) {
  const acted = Number(row.acted || 0);
  const released = Number(row.released || 0);
  const precision = acted ? (1 - released / acted).toFixed(3) : "n/a";
  const reasons = (row.topReasons || []).map((item) => `${E.invisible} ${item.reason}: **${item.count}**`).join("\n") || `${E.invisible} none`;
  const mode = config?.honeypot_shadow === false ? "Enforcing" : "Shadow";
  return new EmbedBuilder().setColor(0xf59e0b).setDescription(
    `${E.honeypot} __**Honeypot Statistics — 30 days**__\n` +
    `${E.invisible} Total triggers: **${row.total || 0}**\n${E.invisible} Shadow-mode triggers: **${row.shadowed || 0}**\n${E.invisible} Flagged: **${row.flagged || 0}**\n${E.invisible} Acted: **${acted}**\n${E.invisible} Released: **${released}**\n${E.invisible} Estimated precision: **${precision}**\n` +
    `${E.invisible} Top reasons:\n${reasons}\n${E.invisible} Current mode: **${mode}** · sensitivity **${config?.honeypot_sensitivity || "medium"}**`
  ).setTimestamp();
}
function recent(rows = []) {
  const lines = rows.slice(0, 10).map((row) => { const reason = Array.isArray(row.reason_codes) ? row.reason_codes[0] || "none" : "none"; const action = row.action_taken === "none" ? `would have acted: ${row.would_have_acted || "none"}` : row.action_taken; return `${E.invisible} <t:${Math.floor(new Date(row.created_at).getTime() / 1000)}:R> <@${row.user_id}> · score **${row.score ?? 0}** · **${row.band}** · ${action} · ${reason}`; });
  return new EmbedBuilder().setColor(0xf59e0b).setDescription(`${E.honeypot} __**Recent Honeypot Events**__\n${lines.join("\n") || `${E.invisible} No honeypot events recorded.`}`).setTimestamp();
}
function releaseLines(details = {}) {
  const rolesChanged = details.rolesChanged !== false;
  return [
    "**Honeypot Release**",
    `Released by: <@${details.moderatorId}>`,
    `Quarantined removed: ${rolesChanged ? "Yes" : "N/A (user left the server)"}`,
    `Unverified assigned: ${rolesChanged ? "Yes" : "N/A (user left the server)"}`,
    `Portal reset: ${details.portalReset ? "OK" : "FAILED — the user may remain locked until the cooldown or lock expires"}`,
    "User must verify again",
  ];
}

module.exports = { stats, recent, releaseLines };
