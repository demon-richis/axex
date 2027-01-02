const { EmbedBuilder } = require("discord.js");
const E = require("../../verification/emojis");

function text(value) {
  return String(value ?? "");
}

module.exports = {
  help: () =>
    `${E.help} __**Verification Help**__\n` +
    `${E.invisible} ${E.link} Open your verification link and sign in with **Discord**.\n` +
    `${E.invisible} ${E.verify} Complete the challenge, then come back here.\n` +
    `-# ${E.invisible} ${E.cooldown} On cooldown? Wait until the retry time shown.\n` +
    `${E.invisible} ${E.help} Administrators: use \`$help\` or \`/help\` to browse all commands.`,
  preparingVerification: () =>
    `${E.loading} Preparing your verification link...`,
  axexRepairUsage: () =>
    new EmbedBuilder()
      .setColor(0xf59e0b)
      .setDescription(
        E.reminder + " __**Repair Required**__\n" +
        E.invisible + " " + E.warning + " Axex needs to be repaired on this server.\n" +
        "-# " + E.invisible + " " + E.arrow + " Run /axex repair or `$repair` to fix the installation. See `$help` or `/help` for all commands.",
      ),
  axexNotConfigured: () =>
    new EmbedBuilder()
      .setColor(0xf59e0b)
      .setDescription(
        E.pending + " __**Axex Not Configured**__\n" +
        E.invisible + " " + E.warning + " Axex isn't set up on this server yet.\n" +
        "-# " + E.invisible + " " + E.arrow + " Run `$setup` or `/setup` before using this command. See `$help` or `/help` for command details.",
      ),
  prefixCommandError: (error = {}) => {
    const databaseCodes = new Set([
      "42703", "42P01", "42704", "42883", "3F000",
      "BOT_DATABASE_SCHEMA_INCOMPLETE",
    ]);
    const isDatabaseError = databaseCodes.has(String(error?.code || ""));
    const detail = isDatabaseError
      ? "The database schema is not up to date. Ask the bot owner to run the database migrations."
      : "The command could not be completed. Please try again later.";
    return new EmbedBuilder()
      .setColor(0xef4444)
      .setDescription(
        E.error + " __**Something Went Wrong**__\n" +
        E.invisible + " " + E.warning + " " + detail + "\n" +
        "-# " + E.invisible + " " + E.reminder + " No internal error details are shown here.",
      );
  },
  verificationServiceNotConfigured: () =>
    new EmbedBuilder()
      .setColor(0xef4444)
      .setDescription(
        `${E.failed} __**Verification Unavailable**__\n` +
          `${E.invisible} ${E.webhook} The verification service is not configured.\n` +
          `${E.invisible} ${E.reminder} Contact a server administrator.`,
      ),
  databaseUnavailable: () =>
    new EmbedBuilder()
      .setColor(0xf59e0b)
      .setDescription(
        `${E.warning} __**Database Temporarily Unavailable**__\n` +
          `${E.invisible} ${E.reminder} The database is temporarily unavailable. Please try again shortly.`,
      ),
  verificationLinkError: () =>
    new EmbedBuilder()
      .setColor(0xef4444)
      .setDescription(
        `${E.failed} __**Verification Link Failed**__\n` +
          `${E.invisible} ${E.warning} Axex couldn't generate your verification link.\n` +
          `${E.invisible} ${E.reminder} Press **Verify** again to retry.`,
      ),
  verificationLinkReady: (verifyUrl) =>
    new EmbedBuilder()
      .setColor(0x57f287)
      .setDescription(
        `${E.verify} __**Verification Link Ready**__\n` +
          `${E.invisible} ${E.link} Your personal link is ready to use.\n` +
          `${E.invisible} ${E.timeout} **Expires in:** \`10 minutes\`\n` +
          `${E.invisible} ${E.arrow} Press **Start Verification** below.\n` +
          `-# ${E.invisible} ${E.protected} Single-use and tied to your account.`,
      ),
  quarantineServerOnly: () =>
    `${E.server} __**Server Only**__\n` +
    `${E.invisible} ${E.quarantine} Quarantine commands only work inside a server.\n` +
    `-# ${E.invisible} ${E.arrow} Run it in a server channel.`,
  manageServerRequired: (action = "manage quarantine cases") =>
    `${E.protected} __**Permission Required**__\n` +
    `${E.invisible} ${E.staff} Only the server owner or an Axex administrator to ${action}.\n` +
    `-# ${E.invisible} ${E.reminder} Ask a server administrator for access.`,
  noActiveQuarantineCase: (userId) =>
    `${E.quarantine} __**No Active Case**__\n` +
    `${E.invisible} ${E.user} <@${userId}> has no active quarantine case.\n` +
    `-# ${E.invisible} ${E.logs} Nothing to release.`,
  quarantineUnavailable: () =>
    `${E.warning} __**Quarantine Unavailable**__\n` +
    `${E.invisible} ${E.user} The member or Axex configuration could not be found.\n` +
    `-# ${E.invisible} ${E.arrow} Check the member is still here and Axex is set up.`,
  quarantineReleased: (userId) =>
    `${E.success} __**Quarantine Released**__\n` +
    `${E.invisible} ${E.user} <@${userId}> has been released.\n` +
    `-# ${E.invisible} ${E.verify} They must complete verification again.`,
  quarantineReleaseFailed: (error) =>
    `${E.failed} __**Release Failed**__\n` +
    `${E.invisible} ${E.warning} The quarantine could not be released.\n` +
    `-# ${E.invisible} ${E.error} ${text(error?.message || error)}`,
  verificationLogPermission: () =>
    `${E.protected} __**Permission Required**__\n` +
    `${E.invisible} ${E.logs} Only the server owner or an Axex administrator to view verification timelines.\n` +
    `-# ${E.invisible} ${E.reminder} Ask a server administrator for access.`,
  invalidCaseId: () =>
    `${E.warning} __**Invalid Case ID**__\n` +
    `${E.invisible} ${E.idCard} That doesn't look like a valid case ID.\n` +
    `-# ${E.invisible} ${E.arrow} Use an 8-digit Case ID or a legacy \`AX-\` reference.`,
  missingLogFilter: () =>
    `${E.warning} __**Filter Required**__\n` +
    `${E.invisible} ${E.scan} Provide a **case ID**, **user**, or **action** to search.\n` +
    `-# ${E.invisible} ${E.arrow} At least one filter is needed.`,
  noMatchingHistory: () =>
    `${E.scan} __**No Matching History**__\n` +
    `${E.invisible} ${E.logs} Nothing matched these filters in this server.\n` +
    `-# ${E.invisible} ${E.reminder} Try a different case, user, or action.`,
  verificationLogUnavailable: () =>
    `${E.warning} __**History Unavailable**__\n` +
    `${E.invisible} ${E.logs} Verification history could not be loaded right now.\n` +
    `-# ${E.invisible} ${E.reminder} Try again shortly; if this continues, contact an administrator.`,
  verificationAuditAttached: () =>
    `${E.logs} __**Audit Attached**__\n` +
    `${E.invisible} ${E.success} Complete verification audit data is attached.`,
};
