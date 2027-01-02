const { MessageFlags } = require("discord.js");
const {
  createQuarantineCase,
  getGuildState,
  logQuarantine,
  logVerificationEvent,
  caseStore,
} = require("../db/client");
const embeds = require("../config/messages");
const { sendLiveUpdate } = require("../utils/liveUpdate");
const { runPreChecks } = require("../utils/memberChecks");
const websiteUrl = require("../utils/websiteUrl");
const { getPortalApiKey } = require("../config/runtime");
const { buildVerificationPolicy } = require("../utils/verificationPolicy");
const { scheduleDueWakeup } = require("../utils/backgroundPolling");
const { buildVerificationSignals } = require("../utils/verificationSignals");
const { analyzeUser } = require("../utils/intelligenceClient");
const { getRecentJoinCount } = require("../utils/raidDetector");

function accountAgeDays(member) {
  return Math.max(
    0,
    Math.floor((Date.now() - member.user.createdTimestamp) / 86_400_000),
  );
}

function stateEnabled(state, snakeCase, camelCase) {
  return Boolean(state?.[snakeCase] ?? state?.[camelCase]);
}

async function fetchChannel(guild, channelId) {
  if (!channelId) return null;
  return (
    guild.channels.cache.get(channelId) ||
    (await guild.channels.fetch(channelId).catch(() => null))
  );
}

async function sendReply(interaction, embed) {
  const payload = { embeds: [embed], components: [] };
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply({ content: "", ...payload }).catch(() => {});
  } else {
    await interaction
      .reply({ ...payload, flags: MessageFlags.Ephemeral })
      .catch(() => {});
  }
}

async function recordAction(member, state, data) {
  const accountAge = data.accountAge ?? accountAgeDays(member);
  const loggedEvent = await logVerificationEvent({
    eventId: data.eventId,
    referenceId: data.referenceId,
    guildId: member.guild.id,
    userId: member.id,
    username: member.user.tag,
    action: data.dbAction || data.action,
    reason: data.reason ?? null,
    clickMs: data.clickMs ?? null,
    accountAge,
    ipFlagged: Boolean(data.ipFlagged),
    raidMode: stateEnabled(state, "raid_mode", "raidMode"),
  });
  await sendLiveUpdate(member.guild, {
    action: data.action,
    logType: data.logType,
    color: data.color,
    member,
    userId: member.id,
    userTag: member.user.tag,
    caseCode: data.caseCode,
    referenceId: data.referenceId,
    attempts: data.attempts,
    ipFlagged: data.ipFlagged,
    vpnDetected: data.vpnDetected,
    honeypot: data.honeypot,
    botDetected: data.botDetected,
    networkSignals: data.networkSignals,
    eventId: loggedEvent?.eventId || data.eventId,
    accountAge,
    clickMs: data.clickMs ?? null,
    reason: data.reason,
    extra: data.extra,
  });
}

async function quarantineUser(member, config, reason, options = {}) {
  const accountAge = options.accountAge ?? accountAgeDays(member);
  const clickMs = options.clickMs ?? null;
  const state = options.state || {};
  const roleCache = member.roles.cache;
  if (!roleCache || roleCache.has(config.unverified_role_id)) {
    await member.roles.remove(config.unverified_role_id).catch((error) => {
      void sendLiveUpdate(member.guild, {
        logType: "roleUpdateFailed",
        member,
        referenceId: options.referenceId,
        roleName: "unverified",
        error: error.message,
      });
    });
  }
  if (!roleCache || !roleCache.has(config.quarantined_role_id)) {
    await member.roles.add(config.quarantined_role_id).catch((error) => {
      void sendLiveUpdate(member.guild, {
        logType: "roleUpdateFailed",
        member,
        referenceId: options.referenceId,
        roleName: "quarantined",
        error: error.message,
      });
    });
  }

  const quarantineChannel = await fetchChannel(
    member.guild,
    config.quarantine_channel_id,
  );
  if (quarantineChannel?.isTextBased()) {
    await quarantineChannel
      .send({
        embeds: [embeds.quarantine.quarantineEmbed(member, reason)],
        components: options.honeypotEventId ? [new (require("discord.js").ActionRowBuilder)().addComponents(new (require("discord.js").ButtonBuilder)().setCustomId("axex_hp_appeal_" + options.honeypotEventId).setLabel("Appeal").setStyle(require("discord.js").ButtonStyle.Secondary))] : [],
        allowedMentions: { parse: [] },
      })
      .catch((error) => {
        console.error(
          `Could not notify quarantined member ${member.id}:`,
          error.message,
        );
      });
  }

  await logQuarantine(
    member.guild.id,
    member.id,
    reason,
    clickMs,
    accountAge,
    options.referenceId,
  );
  await createQuarantineCase({
    guildId: member.guild.id,
    userId: member.id,
    username: member.user.tag,
    referenceId: options.referenceId,
    reason,
    clickMs,
    accountAge,
  });
  await recordAction(member, state, {
    action: options.action || "QUARANTINED",
    dbAction: options.dbAction || "QUARANTINED",
    color: options.color || 0xff0000,
    reason,
    clickMs,
    accountAge,
    ipFlagged: options.ipFlagged,
    vpnDetected: options.vpnDetected ?? (reason === "VPN_PROXY_DETECTED"),
    attempts: options.attempts,
    botDetected: options.botDetected,
    networkSignals: options.networkSignals,
    honeypot: options.honeypot,
    caseCode: options.caseCode,
    referenceId: options.referenceId,
    eventId: options.eventId,
    logType:
      options.logType ||
      (reason === "VPN_PROXY_DETECTED" ? "vpnDetected" : "locked"),
  });
}

async function handleVerifyStart(interaction, config, options = {}) {
  const member = options.member || interaction.member;
  const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
  } = require("discord.js");

  if (
    !member?.user ||
    member.user.id !== interaction.user?.id ||
    member.guild?.id !== interaction.guildId ||
    typeof member.roles?.cache?.has !== "function"
  ) {
    await interaction.editReply({
      content: "",
      embeds: [embeds.system.verificationLinkError()],
    });
    return;
  }

  const check = await runPreChecks(member);
  if (check.skip) {
    if (check.reason === "BOT") return;
    if (check.reason === "OWNER") {
      await interaction.editReply({ content: "", ...embeds.memberChecks.ownerSkipped() });
      return;
    }
    if (check.reason === "VERIFIED") {
      await interaction.editReply({ content: "", ...embeds.memberChecks.alreadyVerified() });
      return;
    }
    if (check.reason === "QUARANTINED") {
      await interaction.editReply({ content: "", ...embeds.memberChecks.alreadyQuarantined() });
      return;
    }
    return;
  }

  const WEBSITE_URL = process.env.WEBSITE_URL;
  const WEBSITE_API_KEY = getPortalApiKey();

  if (!WEBSITE_URL || !WEBSITE_API_KEY) {
    console.error("[Verify] WEBSITE_URL or a bot-to-portal API key is not configured.");
    await interaction.editReply({
      content: "",
      embeds: [
        embeds.replies.genericError
          ? embeds.replies.genericError()
          : embeds.system.verificationServiceNotConfigured(),
      ],
    });
    return;
  }

  let intelligence = null;
  try {
    intelligence = await analyzeUser(member);
  } catch (error) {
    console.warn("[Verify] Optional intelligence analysis failed:", error.message);
  }
  const guildState = await getGuildState(member.guild.id).catch((error) => {
    console.warn("[Verify] Could not load raid state:", error.message);
    return null;
  });
  const verificationSignals = buildVerificationSignals({
    member,
    config,
    state: guildState,
    intelligence,
    recentJoinCount: getRecentJoinCount(member.guild.id),
  });
  const verificationPolicy = buildVerificationPolicy(config);
  const timeoutEnabled = verificationPolicy.memberTimeoutMinutes > 0;
  let timeoutLinkExpiry = new Date(
    Date.now() +
      (timeoutEnabled
        ? verificationPolicy.memberTimeoutMinutes
        : 10) *
        60_000,
  );
  const memberTimeout = timeoutEnabled
    ? {
        timeoutMinutes: verificationPolicy.memberTimeoutMinutes,
        reminderMinutes: verificationPolicy.timeoutReminderMinutes,
      }
    : null;

  // Reuse a pending portal token where possible, while keeping a durable bot-side case.
  let token = null;
  let referenceId = null;
  let caseCode = null;
  let caseRow = null;
  try {
    const pendingRes = await fetch(
      websiteUrl(
        "/api/verify/pending?userId=" + member.id + "&guildId=" + interaction.guildId,
      ),
      {
        headers: { "x-api-key": WEBSITE_API_KEY },
        signal: AbortSignal.timeout(5000),
      },
    );
    console.log("[Verify] Pending check status:", pendingRes.status);
    if (pendingRes.ok) {
      const data = await pendingRes.json();
      if (data?.locked) {
        await interaction.editReply({
          content: "",
          embeds: [
            embeds.replies.attemptsExhausted(
              data.attempts || 3,
              data.failureReason,
            ),
          ],
        });
        return;
      }
      if (
        data?.cooldownUntil &&
        new Date(data.cooldownUntil).getTime() > Date.now()
      ) {
        referenceId = data.referenceId || null;
        await interaction.editReply({
          content: "",
          embeds: [
            embeds.replies.retryCooldown(
              data.attempts || 1,
              data.cooldownUntil,
              data.failureReason,
            ),
          ],
        });
        return;
      }
      token = data?.token || null;
      referenceId = data?.referenceId || null;
      caseCode = data?.caseCode || null;
      if (timeoutEnabled && token) {
        const existingCase = referenceId
          ? await caseStore.getByReference(interaction.guildId, referenceId)
          : null;
        const startedAt = existingCase?.created_at
          ? new Date(existingCase.created_at).getTime()
          : Date.now();
        const deadline = new Date(
          startedAt + verificationPolicy.memberTimeoutMinutes * 60_000,
        );
        const currentExpiry = data?.expiresAt
          ? new Date(data.expiresAt).getTime()
          : 0;
        if (currentExpiry < deadline.getTime()) {
          timeoutLinkExpiry = deadline;
          token = null;
          referenceId = null;
          caseCode = null;
        }
      }
      if (token && referenceId) {
        caseRow = await caseStore.ensureForReference({
          guildId: member.guild.id,
          userId: member.id,
          referenceId,
          tokenExpiresAt: data?.expiresAt ? new Date(data.expiresAt) : new Date(Date.now() + 10 * 60 * 1000),
        });
        if (caseRow) {
          caseRow = await caseStore.attachToken(caseRow.id, {
            referenceId,
            tokenExpiresAt: data?.expiresAt ? new Date(data.expiresAt) : new Date(Date.now() + 10 * 60 * 1000),
            caseCode,
          });
          caseCode = caseRow?.case_code || caseCode;
        }
      }
    } else {
      console.error("[Verify] Pending check returned " + pendingRes.status);
    }
  } catch (err) {
    token = null;
    referenceId = null;
    caseCode = null;
    caseRow = null;
    console.error("[Verify] Pending check failed:", err?.name || "unknown");
  }

  // Reserve the case ID before the portal creates the token so both systems
  // store the same eight-digit server-scoped identifier.
  if (!token) {
    let reserved = null;
    const newToken = require("crypto").randomUUID();
    try {
      reserved = await caseStore.reserve({
        guildId: member.guild.id,
        userId: member.id,
      });
      let created = null;
      const retryDeadline = Date.now() + 12_000;
      for (let attempt = 0; attempt < 5 && Date.now() < retryDeadline; attempt += 1) {
        const timeoutMs = Math.min(5_000, retryDeadline - Date.now());
        const createRes = await fetch(websiteUrl("/api/bot/token"), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": WEBSITE_API_KEY,
          },
          body: JSON.stringify({
            token: newToken,
            userId: member.id,
            guildId: interaction.guildId,
            guildName: interaction.guild.name,
            guildMemberCount: interaction.guild.memberCount,
            expiresAt: timeoutLinkExpiry.toISOString(),
            caseCode: reserved.case_code,
            policy: verificationPolicy,
            level: verificationSignals.level,
            autoCandidate: verificationSignals.autoCandidate,
            profileSignals: verificationSignals.profileSignals,
            riskSignals: verificationSignals.riskSignals,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        console.log("[Verify] Token create status:", createRes.status);
        created = await createRes.json().catch(() => ({}));
        if (createRes.ok) {
          token = created?.token || newToken;
          referenceId = created?.referenceId || null;
          caseCode = created?.caseCode || reserved.case_code;
          const expiresAt = created?.expiresAt
            ? new Date(created.expiresAt)
            : timeoutLinkExpiry;

          if (created?.reused && referenceId) {
            const existing = await caseStore.ensureForReference({
              guildId: member.guild.id,
              userId: member.id,
              referenceId,
              tokenExpiresAt: expiresAt,
            });
            await caseStore.discard(reserved.id);
            caseRow = existing
              ? await caseStore.attachToken(existing.id, {
                  referenceId,
                  tokenExpiresAt: expiresAt,
                  caseCode,
                  memberTimeout,
                })
              : null;
          } else {
            caseRow = await caseStore.attachToken(reserved.id, {
              referenceId,
              tokenExpiresAt: expiresAt,
              caseCode,
              memberTimeout,
            });
          }
          caseCode = caseRow?.case_code || caseCode;
          break;
        }

        if (createRes.status === 409 && created?.error === "case_code_conflict") {
          reserved = await caseStore.reassignCode(reserved.id);
          if (reserved) continue;
        }
        console.error("[Verify] Token create request rejected:", createRes.status);
        break;
      }
      if (!token) await caseStore.discard(reserved.id);
    } catch (err) {
      token = null;
      referenceId = null;
      caseCode = null;
      caseRow = null;
      if (reserved?.id) await caseStore.discard(reserved.id).catch(() => {});
      console.error("[Verify] Token create failed:", err?.name || "unknown");
      await sendLiveUpdate(member.guild, {
        logType: "serviceError",
        member,
        stage: "token_create",
        error: "Token creation request failed",
      });
    }
  }

  if (!token) {
    console.error("[Verify] Could not obtain a verification token");
    await interaction.editReply({
      content: "",
      embeds: [embeds.system.verificationLinkError()],
    });
    await sendLiveUpdate(member.guild, {
      logType: "serviceError",
      member,
      stage: "verification_link",
      error: "Could not obtain token",
    });
    return;
  }

  const caseStartedAt = caseRow?.created_at
    ? new Date(caseRow.created_at).getTime()
    : Date.now();
  if (timeoutEnabled) {
    if (verificationPolicy.timeoutReminderMinutes > 0) {
      scheduleDueWakeup(
        `member-reminder:${member.guild.id}:${member.id}`,
        caseStartedAt + verificationPolicy.timeoutReminderMinutes * 60_000,
        "memberTimeout",
      );
    }
    scheduleDueWakeup(
      `member-timeout:${member.guild.id}:${member.id}`,
      caseStartedAt + verificationPolicy.memberTimeoutMinutes * 60_000,
      "memberTimeout",
    );
  }
  if (caseRow?.id) {
    scheduleDueWakeup(
      `menu-expiry:${caseRow.id}`,
      caseStartedAt + 24 * 60 * 60_000,
      "menuExpiry",
    );
    if (caseRow.token_expires_at) {
      scheduleDueWakeup(
        `case-expiry:${caseRow.id}`,
        new Date(caseRow.token_expires_at).getTime() + 120_000,
        "caseExpiry",
      );
    }
  }

  const verifyURL = websiteUrl(`/verify?token=${encodeURIComponent(token)}`);
  console.log("[Verify] Verification link prepared");
  void logVerificationEvent({
    referenceId,
    guildId: member.guild.id,
    userId: member.id,
    username: member.user.tag,
    action: "VERIFICATION_LINK_CREATED",
    reason: "Verification link issued",
    accountAge: accountAgeDays(member),
  });

  await interaction.editReply({
    content: "",
    embeds: [embeds.system.verificationLinkReady(verifyURL)],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setLabel("Start Verification")
          .setStyle(ButtonStyle.Link)
          .setURL(verifyURL)
          .setEmoji("🔐"),
      ),
    ],
  });
}

module.exports = {
  accountAgeDays,
  handleVerifyStart,
  quarantineUser,
  recordAction,
};
