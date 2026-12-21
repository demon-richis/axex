const { EmbedBuilder } = require("discord.js");
const E = require("../../verification/emojis");

function message(title, icon, lines = [], color = 0xf59e0b) {
  return new EmbedBuilder()
    .setColor(color)
    .setDescription(
      [icon + " __**" + title + "**__"]
        .concat(lines.map((line) => E.invisible + " " + line))
        .join("\n"),
    )
    .setTimestamp();
}

function stats(row = {}, config = {}) {
  const acted = Number(row.acted || 0);
  const released = Number(row.released || 0);
  const precision = acted ? (1 - released / acted).toFixed(3) : "n/a";
  const reasons = (row.topReasons || [])
    .map((item) => E.invisible + " " + item.reason + ": **" + item.count + "**")
    .join("\n") || E.invisible + " none";
  const mode = config?.honeypot_shadow === false ? "Enforcing" : "Shadow";

  return new EmbedBuilder().setColor(0xf59e0b).setDescription(
    E.honeypot + " __**Honeypot Statistics — 30 days**__\n" +
    E.invisible + " Total triggers: **" + (row.total || 0) + "**\n" +
    E.invisible + " Shadow-mode triggers: **" + (row.shadowed || 0) + "**\n" +
    E.invisible + " Flagged: **" + (row.flagged || 0) + "**\n" +
    E.invisible + " Acted: **" + acted + "**\n" +
    E.invisible + " Released: **" + released + "**\n" +
    E.invisible + " Estimated precision: **" + precision + "**\n" +
    E.invisible + " Top reasons:\n" + reasons + "\n" +
    E.invisible + " Current mode: **" + mode + "** · sensitivity **" +
    (config?.honeypot_sensitivity || "medium") + "**",
  ).setTimestamp();
}

function recent(rows = []) {
  const lines = rows.slice(0, 10).map((row) => {
    const reason = Array.isArray(row.reason_codes) ? row.reason_codes[0] || "none" : "none";
    const action = row.action_taken === "none"
      ? "would have acted: " + (row.would_have_acted || "none")
      : row.action_taken;
    return E.invisible + " <t:" + Math.floor(new Date(row.created_at).getTime() / 1000) +
      ":R> <@" + row.user_id + "> · score **" + (row.score ?? 0) + "** · **" +
      row.band + "** · " + action + " · " + reason;
  });
  return new EmbedBuilder()
    .setColor(0xf59e0b)
    .setDescription(
      E.honeypot + " __**Recent Honeypot Events**__\n" +
      (lines.join("\n") || E.invisible + " No honeypot events recorded."),
    )
    .setTimestamp();
}

function usage() {
  return message("Honeypot Commands", E.help, [
    E.arrow + " Usage: **$honeypot stats** or **$honeypot recent**",
    E.logs + " View statistics for the last 30 days or the 10 most recent events.",
    E.help + " Use **$help honeypot** or **/help** for aliases and full command details.",
  ]);
}

function appealUnavailable() {
  return message("Appeal Unavailable", E.warning, [
    "This appeal is unavailable or has already been released.",
  ], 0xef4444);
}

function appealLimitReached() {
  return message("Appeal Already Submitted", E.warning, [
    "You may submit one appeal every 24 hours, and only before release.",
  ]);
}

function appealSent() {
  return message("Appeal Submitted", E.success, [
    "Your appeal was sent to the server moderators.",
    E.reminder + " A moderator will review the request.",
  ], 0x57f287);
}

function appealNotice(event = {}) {
  const reasons = Array.isArray(event.reason_codes) && event.reason_codes.length
    ? event.reason_codes.slice(0, 8).join(", ")
    : "none recorded";
  return message("Honeypot Appeal", E.honeypot, [
    E.user + " <@" + (event.user_id || "0") + "> appealed honeypot event #" +
      (event.id ?? "unknown") + ".",
    E.warning + " **Reasons:** " + reasons,
  ]);
}

function actionPermissionDenied() {
  return message("Permission Required", E.protected, [
    E.staff + " Only the server owner or an Axex administrator may manage honeypot actions.",
  ], 0xef4444);
}

function eventUnavailable() {
  return message("Honeypot Event Unavailable", E.warning, [
    "This event is stale or has already been released.",
  ]);
}

function kept() {
  return message("Quarantine Kept", E.protected, [
    "The quarantine remains in place.",
  ]);
}

function releaseResult({ userLeft = false, portalReset = false } = {}) {
  const lines = userLeft
    ? [
        "The user has left the server. The event was released.",
        portalReset
          ? E.success + " Portal state was reset."
          : E.warning + " Portal reset failed; the user may remain locked until the cooldown or lock expires.",
      ]
    : [
        "Honeypot quarantine released. Unverified was assigned; the user must verify again.",
        ...(!portalReset
          ? [E.warning + " Portal reset failed; the user may remain locked until the cooldown or lock expires."]
          : []),
      ];

  return message(
    portalReset ? "Honeypot Quarantine Released" : "Honeypot Quarantine Released — Follow-up Needed",
    portalReset ? E.success : E.warning,
    lines,
    portalReset ? 0x57f287 : 0xf59e0b,
  );
}

function unverifiedRoleMissing() {
  return message("Release Could Not Complete", E.warning, [
    "The Unverified role is not configured. Quarantined was left in place.",
    E.reminder + " Fix the server configuration, then retry.",
  ], 0xef4444);
}

function unverifiedRoleAssignFailed() {
  return message("Release Could Not Complete", E.warning, [
    "Axex could not assign the Unverified role. Quarantined was left in place.",
    E.reminder + " Check role hierarchy and permissions, then retry.",
  ], 0xef4444);
}

function quarantinedRoleRemoveFailed() {
  return message("Release Could Not Complete", E.warning, [
    "Unverified was assigned, but Quarantined could not be removed. The event remains active.",
    E.reminder + " Check role hierarchy and permissions, then retry.",
  ], 0xef4444);
}

function releaseLines(details = {}) {
  const rolesChanged = details.rolesChanged !== false;
  return [
    E.invisible + " " + E.honeypot + " __**Honeypot Release**__",
    E.invisible + " " + E.staff + " **Released by:** <@" + details.moderatorId + ">",
    E.invisible + " " + E.quarantine + " **Quarantined removed:** " +
      (rolesChanged ? "Yes" : "N/A (user left the server)"),
    E.invisible + " " + E.role + " **Unverified assigned:** " +
      (rolesChanged ? "Yes" : "N/A (user left the server)"),
    E.invisible + " " + (details.portalReset ? E.success : E.warning) +
      " **Portal reset:** " +
      (details.portalReset ? "OK" : "FAILED — the user may remain locked until the cooldown or lock expires"),
    "-# " + E.invisible + " " + E.verify + " User must verify again",
  ];
}

module.exports = {
  stats,
  recent,
  usage,
  appealUnavailable,
  appealLimitReached,
  appealSent,
  appealNotice,
  actionPermissionDenied,
  eventUnavailable,
  kept,
  releaseResult,
  unverifiedRoleMissing,
  unverifiedRoleAssignFailed,
  quarantinedRoleRemoveFailed,
  releaseLines,
};
