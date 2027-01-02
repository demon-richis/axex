const express = require("express");
const crypto = require("crypto");
const app = express();
app.use(express.json({ limit: "100kb" }));
const { sendLiveUpdate } = require("./liveUpdate");
const { fingerprintPayload } = require("../db/verificationCallbackStore");
const { getListenPort } = require("../config/runtime");
const { withServerTag } = require("./serverTag");
const { createRoleUpdateRetryWorker } = require("./roleUpdateRetryWorker");
const { getPollingConfig } = require("../config/polling");
const { markActivity } = require("./activity");
const { scheduleRoleRetryWakeup } = require("./backgroundPolling");
const { logDeduplicated } = require("./logDeduplicator");
const dbHealth = require("./dbHealth");
const { scheduleDueWakeup } = require("./backgroundPolling");

let server;
let discordClient;
let retryTimer;
let retryWorker;
let honeypotCleanupTimer;
const webhookBuckets = new Map();
const verificationBuckets = new Map();

const { readableHoneypotReason: policyReasonLabel } = require("./verificationPolicy");

function normalizeHoneypotEvidence(payload = {}) {
  const has = (key) => Object.prototype.hasOwnProperty.call(payload, key);
  const numericScore = typeof payload.honeypotScore === "number" ? payload.honeypotScore : Number(payload.honeypotScore);
  return {
    score: has("honeypotScore") && Number.isFinite(numericScore)
      ? Math.max(0, Math.min(100, numericScore))
      : undefined,
    reasons: has("honeypotReasons") && Array.isArray(payload.honeypotReasons)
      ? payload.honeypotReasons
        .filter((item) => typeof item === "string")
        .map((item) => item.trim().slice(0, 40))
        .filter(Boolean)
        .slice(0, 8)
      : undefined,
    band: ["none", "flag", "act"].includes(payload.honeypotBand) ? payload.honeypotBand : undefined,
    shadow: typeof payload.honeypotShadow === "boolean" ? payload.honeypotShadow : undefined,
    effectiveAction: ["flag", "quarantine", "kick", "ban"].includes(payload.honeypotEffectiveAction) ? payload.honeypotEffectiveAction : undefined,
    sensitivity: ["low", "medium", "high"].includes(payload.honeypotSensitivity) ? payload.honeypotSensitivity : undefined,
  };
}

function readableHoneypotReason(code) {
  return policyReasonLabel(code);
}

function honeypotEvidenceLines(evidence) {
  return (evidence?.reasons || []).map(readableHoneypotReason);
}

function scheduleEnqueuedRoleRetry(retryId) {
  if (!retryId) return false;
  markActivity();
  scheduleRoleRetryWakeup(0);
  return true;
}

function roleRetryIntervalMs(env = process.env) {
  return getPollingConfig(env).roleRetryIntervalMs;
}

async function applyRetryRoles(member, retry) {
  const roleCache = member.roles.cache;
  if (retry.remove_role_id && (!roleCache || roleCache.has(retry.remove_role_id))) {
    await member.roles.remove(retry.remove_role_id);
  }
  if (!roleCache || !roleCache.has(retry.target_role_id)) {
    await member.roles.add(retry.target_role_id);
  }
}

async function processRoleUpdateRetries() {
  return retryWorker?.process();
}

app.disable("x-powered-by");

app.get("/health", (_req, res) => {
  res.json({
    status: discordClient?.isReady() ? "ok" : "starting",
    service: "axex-bot-webhook",
    ready: Boolean(discordClient?.isReady()),
    checkedAt: new Date().toISOString(),
  });
});

app.get("/ready", (_req, res) => {
  const ready = Boolean(discordClient?.isReady());
  return res.status(ready ? 200 : 503).json({
    status: ready ? "ready" : "starting",
    service: "axex-bot-webhook",
    ready,
    checkedAt: new Date().toISOString(),
  });
});

app.use("/webhook", (req, res, next) => {
  if (!validateKey(req, res)) return;
  markActivity();
  req.webhookAuthenticated = true;
  const guildId = String(req.body?.guildId || "unknown").trim() || "unknown";
  const now = Date.now();
  const current = webhookBuckets.get(guildId);
  const bucket =
    !current || now - current.startedAt >= 60_000
      ? { startedAt: now, count: 0 }
      : current;
  bucket.count += 1;
  webhookBuckets.set(guildId, bucket);
  if (webhookBuckets.size > 10_000) {
    for (const [key, value] of webhookBuckets) {
      if (now - value.startedAt > 120_000) webhookBuckets.delete(key);
    }
  }
  if (bucket.count > 30) {
    const retryAfter = Math.max(
      1,
      Math.ceil((60_000 - (now - bucket.startedAt)) / 1000),
    );
    return res.status(429).set("Retry-After", String(retryAfter)).json({
      received: false,
      error: "Rate limit exceeded",
      retryAfterSeconds: retryAfter,
    });
  }
  return next();
});

function validateKey(req, res) {
  const configuredKeys = [process.env.PORTAL_TO_BOT_KEY, process.env.AXEX_BOT_API_KEY]
    .map((value) => value?.trim())
    .filter(Boolean);
  const providedKey = String(req.headers["x-api-key"] || "").trim();
  const providedBuffer = Buffer.from(providedKey);
  const valid = configuredKeys.some((configuredKey) => {
    const expectedBuffer = Buffer.from(configuredKey);
    return (
      expectedBuffer.length === providedBuffer.length &&
      crypto.timingSafeEqual(expectedBuffer, providedBuffer)
    );
  });
  console.log("[WebhookReceiver] Authentication:", {
    accepted: valid,
    configured: configuredKeys.length > 0,
    headerPresent: Boolean(providedKey),
  });
  if (!valid) {
    res.status(401).json({ error: "Unauthorized" });
    return false;
  }
  return true;
}

app.post("/webhook/intelligence-event", async (req, res) => {
  const { guildId, userId, referenceId, source, result } = req.body || {};
  if (!guildId || !userId || !result || typeof result !== "object") {
    return res
      .status(400)
      .json({ received: false, error: "Invalid intelligence event" });
  }

  try {
    if (!discordClient) {
      return res
        .status(503)
        .json({ received: false, error: "Discord client is not initialized" });
    }
    const guild = await discordClient.guilds
      .fetch(String(guildId))
      .catch(() => null);
    if (!guild)
      return res
        .status(404)
        .json({ received: false, error: "Guild not found" });
    const member = await guild.members.fetch(String(userId)).catch(() => null);
    if (!member)
      return res
        .status(404)
        .json({ received: false, error: "Member not found" });

    await sendLiveUpdate(guild, {
      logType: "intelligenceAnalysis",
      member,
      referenceId,
      source: String(source || "verification portal").slice(0, 80),
      result: {
        riskScore: Number.isFinite(Number(result.riskScore))
          ? Number(result.riskScore)
          : null,
        riskLevel: String(result.riskLevel || "unknown").slice(0, 40),
        recommendation: String(result.recommendation || "unknown").slice(0, 40),
        confidence: String(result.confidence || "unknown").slice(0, 40),
        reasons: Array.isArray(result.reasons)
          ? result.reasons
              .map((reason) => String(reason).slice(0, 100))
              .slice(0, 5)
          : [],
      },
    });
    return res.json({ received: true });
  } catch (error) {
    console.error("[WebhookReceiver] Intelligence event error:", error.message);
    return res
      .status(500)
      .json({ received: false, error: "Intelligence event processing failed" });
  }
});

app.post("/webhook/verify-result", async (req, res) => {
  const payload = req.body || {};
  const {
    guildId,
    userId,
    referenceId,
    passed,
    vpnDetected,
    botDetected,
    honeypotTriggered,
    honeypotAction,
    flagged,
    vpnType,
    caseCode,
    accountAgeDays: payloadAccountAgeDays,
    clickMs,
    flagReason,
    failureReason,
    attempts,
    cooldownUntil,
    locked,
    reviewRequired,
    reviewTimeoutHours,
    level,
  } = payload;
  const honeypotEvidence = normalizeHoneypotEvidence(payload);
  const normalizedGuildId = String(guildId || "").trim();
  const normalizedUserId = String(userId || "").trim();
  const normalizedReferenceId = String(referenceId || "").trim() || null;
  const networkSignals = [];
  if (vpnDetected) {
    networkSignals.push(vpnType
      ? "VPN/proxy detected (" + String(vpnType).slice(0, 30) + ")"
      : "VPN/proxy detected");
  }
  if (botDetected) networkSignals.push("Automated-client signal");
  if (honeypotTriggered) networkSignals.push("Honeypot triggered");
  if (flagged) networkSignals.push("Network flagged");
  if (!normalizedGuildId || !normalizedUserId || typeof passed !== "boolean") {
    return res.status(400).json({
      received: false,
      error: "Invalid verification result payload",
      code: "INVALID_VERIFY_RESULT",
      referenceId: normalizedReferenceId,
    });
  }
  if (!/^AX-(?:[A-F0-9]{8}|[A-F0-9]{32})$/.test(normalizedReferenceId || "")) {
    return res.status(400).json({
      received: false,
      error: "A valid verification reference is required",
      code: "INVALID_REFERENCE_ID",
    });
  }
  if (
    reviewRequired === true &&
    (passed !== false ||
      level !== "high" ||
      !Number.isInteger(Number(reviewTimeoutHours)) ||
      Number(reviewTimeoutHours) < 1 ||
      Number(reviewTimeoutHours) > 168 ||
      !/^[1-9][0-9]{7}$/.test(String(caseCode || ""))
    )
  ) {
    return res.status(400).json({
      received: false,
      error: "Invalid manual review callback",
      code: "INVALID_REVIEW_CALLBACK",
      referenceId: normalizedReferenceId,
    });
  }

  const verificationKey = `${normalizedGuildId}:${normalizedUserId}`;
  let callbackClaimId = null;
  let retryClaim;
  const now = Date.now();
  const currentVerification = verificationBuckets.get(verificationKey);
  const verificationBucket =
    !currentVerification || now - currentVerification.startedAt >= 600_000
      ? { startedAt: now, count: 0 }
      : currentVerification;
  verificationBucket.count += 1;
  verificationBuckets.set(verificationKey, verificationBucket);
  if (verificationBuckets.size > 20_000) {
    for (const [key, value] of verificationBuckets) {
      if (now - value.startedAt > 1_200_000) verificationBuckets.delete(key);
    }
  }
  if (verificationBucket.count > 10) {
    return res.status(429).json({
      received: false,
      error: "Verification activity limit exceeded",
      code: "USER_VERIFICATION_RATE_LIMIT",
      retryAfterSeconds: Math.ceil(
        (600_000 - (now - verificationBucket.startedAt)) / 1000,
      ),
      referenceId: normalizedReferenceId,
    });
  }

  try {
    if (!discordClient) {
      console.error("[WebhookReceiver] Discord client is not initialized");
      return res
        .status(503)
        .json({ received: false, error: "Discord client is not initialized" });
    }
    const guild = await discordClient.guilds
      .fetch(normalizedGuildId)
      .catch(() => null);
    if (!guild)
      return res.status(404).json({
        received: false,
        error: "Guild not found",
        code: "GUILD_NOT_FOUND",
        referenceId: normalizedReferenceId,
      });

    const member = await guild.members
      .fetch(normalizedUserId)
      .catch(() => null);
    if (!member)
      return res.status(404).json({
        received: false,
        error: "Member not found",
        code: "MEMBER_NOT_FOUND",
        referenceId: normalizedReferenceId,
      });

    const {
      getGuildConfig,
      getGuildState,
      logVerificationEvent,
      claimVerificationCallback,
      completeVerificationCallback,
      retryVerificationCallback,
      completeRoleUpdateRetriesForReference,
      insertHoneypotEvent,
      updateHoneypotEvent,
    } = require("../db/client");
    const {
      accountAgeDays,
      quarantineUser,
      recordAction,
    } = require("../verification/verifySystem");
    const { recordEvent } = require("./intelligenceClient");
    const embeds = require("../config/messages");

    const accountAge =
      payloadAccountAgeDays !== null &&
      payloadAccountAgeDays !== undefined &&
      Number.isFinite(Number(payloadAccountAgeDays))
        ? Math.max(0, Math.floor(Number(payloadAccountAgeDays)))
        : accountAgeDays(member);

    const config = await getGuildConfig(normalizedGuildId);
    const hasHoneypotV2Field = [
      "honeypotScore",
      "honeypotReasons",
      "honeypotBand",
      "honeypotShadow",
      "honeypotEffectiveAction",
      "honeypotSensitivity",
    ].some((key) => Object.prototype.hasOwnProperty.call(payload, key));
    const honeypotShadow = hasHoneypotV2Field
      ? honeypotEvidence.shadow ?? config?.honeypot_shadow ?? true
      : false;
    const configuredHoneypotAction = ["flag", "quarantine", "kick", "ban"].includes(honeypotAction) ? honeypotAction : "quarantine";
    const honeypotEffectiveAction = honeypotEvidence.effectiveAction || configuredHoneypotAction;
    const honeypotSensitivity = honeypotEvidence.sensitivity || config?.honeypot_sensitivity || "medium";
    const state = await getGuildState(normalizedGuildId);
    if (!config)
      return res.status(404).json({
        received: false,
        error: "Guild is not configured",
        code: "GUILD_NOT_CONFIGURED",
        referenceId: normalizedReferenceId,
      });

    let claim;
    try {
      claim = await claimVerificationCallback({
        referenceId: normalizedReferenceId,
        guildId: normalizedGuildId,
        userId: normalizedUserId,
        passed,
        payloadHash: fingerprintPayload(payload),
      });
    } catch (error) {
      console.error(
        "[WebhookReceiver] Could not claim verification callback:",
        error instanceof Error ? error.message : "unknown error",
      );
      return res.status(503).json({
        received: false,
        error: "Verification callback storage is unavailable",
        code: "CALLBACK_STORE_UNAVAILABLE",
        referenceId: normalizedReferenceId,
      });
    }
    if (claim.state === "completed") {
      return res.json({
        received: true,
        passed: claim.passed,
        idempotent: true,
      });
    }
    if (claim.state === "conflict") {
      return res.status(409).json({
        received: false,
        error: "Verification reference does not match this callback",
        code: "CALLBACK_REFERENCE_CONFLICT",
        referenceId: normalizedReferenceId,
      });
    }
    if (claim.state === "in_progress") {
      return res.status(409).json({
        received: false,
        error: "Verification callback is already being processed",
        code: "CALLBACK_IN_PROGRESS",
        referenceId: normalizedReferenceId,
      });
    }
    if (claim.state !== "claimed" || !claim.claimId) {
      return res.status(503).json({
        received: false,
        error: "Verification callback could not be claimed",
        code: "CALLBACK_CLAIM_FAILED",
        referenceId: normalizedReferenceId,
      });
    }
    callbackClaimId = claim.claimId;
    let honeypotEvent = null;
    if (honeypotEvidence.band && honeypotEvidence.band !== "none") {
      honeypotEvent = typeof insertHoneypotEvent === "function" ? await insertHoneypotEvent({
        guildId: normalizedGuildId,
        userId: normalizedUserId,
        caseId: caseCode || null,
        referenceId: normalizedReferenceId,
        score: honeypotEvidence.score,
        band: honeypotEvidence.band,
        sensitivity: honeypotSensitivity,
        shadow: honeypotShadow,
        actionTaken: honeypotShadow ? "none" : (honeypotEvidence.band === "act" ? honeypotEffectiveAction : "flag"),
        wouldHaveActed: honeypotEffectiveAction,
        reasonCodes: honeypotEvidence.reasons || [],
      }) : null;
    }
    retryClaim = async (reason) => {
      if (!callbackClaimId) return;
      const currentClaimId = callbackClaimId;
      callbackClaimId = null;
      const released = await retryVerificationCallback(
        normalizedReferenceId,
        currentClaimId,
        reason,
      );
      if (!released) {
        console.error(
          "[WebhookReceiver] Could not release verification callback claim:",
          normalizedReferenceId,
        );
      }
    };

    await logVerificationEvent({
      eventId: `CALLBACK-${normalizedReferenceId}`,
      referenceId: normalizedReferenceId,
      guildId: normalizedGuildId,
      userId: normalizedUserId,
      username: member.user.tag,
      action: passed ? "CALLBACK_RECEIVED_PASSED" : "CALLBACK_RECEIVED_FAILED",
      reason:
        flagReason ||
        failureReason ||
        (passed ? "VERIFIED" : "VERIFICATION_FAILED"),
      accountAge,
    });
    if (!passed) {
      if (reviewRequired === true) {
        if (!config.unverified_role_id) {
          throw new Error("Unverified role is not configured for manual review");
        }
        const roleCache = member.roles.cache;
        if (config.verified_role_id && (!roleCache || roleCache.has(config.verified_role_id))) {
          await member.roles.remove(config.verified_role_id);
        }
        if (config.unverified_role_id && (!roleCache || !roleCache.has(config.unverified_role_id))) {
          await member.roles.add(config.unverified_role_id);
        }
        const message = await sendLiveUpdate(guild, {
          logType: "reviewPending",
          member,
          referenceId: normalizedReferenceId,
          caseCode,
          accountAge,
          reason: flagReason || "High-risk verification requires review",
          level,
          review: { timeoutHours: Number(reviewTimeoutHours) },
        });
        if (!message) throw new Error("Could not create the manual review case log");
        scheduleDueWakeup(
          `review-timeout:${normalizedGuildId}:${normalizedReferenceId}`,
          Date.now() + Number(reviewTimeoutHours) * 60 * 60_000,
          "reviewTimeout",
        );
        await logVerificationEvent({
          eventId: `REVIEW-PENDING-${normalizedReferenceId}`,
          referenceId: normalizedReferenceId,
          guildId: normalizedGuildId,
          userId: normalizedUserId,
          username: member.user.tag,
          action: "VERIFICATION_REVIEW_PENDING",
          reason: flagReason || "High-risk verification requires review",
          accountAge,
        });
        await member
          .send(
            withServerTag(guild, {
              content:
                "Your verification challenge is complete, but an Axex administrator must review your account before access is granted. Case ID: " +
                String(caseCode || normalizedReferenceId),
            }),
          )
          .catch((error) => {
            console.error("[WebhookReceiver] Could not send review-pending DM:", error.message);
          });
        const completed = await completeVerificationCallback(
          normalizedReferenceId,
          callbackClaimId,
        );
        callbackClaimId = null;
        if (!completed) throw new Error("Could not complete manual review callback receipt");
        return res.json({ received: true, passed: false, reviewPending: true });
      }
      const reason = vpnDetected
        ? "VPN_PROXY_DETECTED"
        : flagReason || failureReason || "VERIFICATION_FAILED";
      const terminal = Boolean(vpnDetected || locked || (attempts ?? 0) >= 3);
      const failureOptions = {
        state,
        action: vpnDetected
          ? "VPN BLOCKED"
          : terminal
            ? "VERIFICATION LOCKED"
            : "VERIFICATION FAILED",
        dbAction: vpnDetected
          ? "VPN_BLOCKED"
          : terminal
            ? "VERIFICATION_LOCKED"
            : "VERIFICATION_FAILED",
        color: vpnDetected ? 0x9b59b6 : 0xff0000,
        ipFlagged: Boolean(flagged),
        vpnDetected: Boolean(vpnDetected),
        botDetected: Boolean(botDetected),
        honeypot: Boolean(honeypotTriggered),
        honeypotAction: configuredHoneypotAction,
        honeypotScore: honeypotEvidence.score,
        honeypotBand: honeypotEvidence.band,
        honeypotReasons: honeypotEvidence.reasons,
        honeypotShadow,
        honeypotEffectiveAction,
        honeypotSensitivity,
        honeypotEventId: honeypotEvent?.id,
        networkSignals,
        attempts: Number.isFinite(Number(attempts)) ? Number(attempts) : null,
        caseCode,
        accountAge,
        clickMs,
        logType: vpnDetected
          ? "vpnDetected"
          : terminal
            ? "locked"
            : "wrongAnswer",
        referenceId: normalizedReferenceId,
        eventId: `VERIFY-${normalizedReferenceId}`,
      };
      if (terminal) {
        const effectiveAction = honeypotTriggered ? (failureOptions.honeypotEffectiveAction || failureOptions.honeypotAction) : "quarantine";
        const action = honeypotTriggered && honeypotShadow ? "quarantine" : effectiveAction;
        const shadowReason = honeypotTriggered && honeypotShadow
          ? `would have acted: ${effectiveAction}`
          : null;
        const actionReason = shadowReason ? `${reason}; ${shadowReason}` : reason;
        if (action === "kick" || action === "ban") {
          try {
            if (typeof member[action] !== "function") throw new Error(`Member cannot ${action}`);
            await member[action](reason);
            await recordAction(member, state, {
              action: action.toUpperCase(),
              dbAction: action.toUpperCase(),
              color: 0xff0000,
              reason: actionReason,
              accountAge,
              ipFlagged: Boolean(flagged),
              botDetected: Boolean(botDetected),
              honeypot: Boolean(honeypotTriggered),
              attempts: failureOptions.attempts,
              caseCode,
              referenceId: normalizedReferenceId,
              eventId: `VERIFY-${normalizedReferenceId}`,
              logType: "locked",
            });
          } catch (error) {
            console.error(`[WebhookReceiver] Could not ${action} honeypot member:`, error.message);
            await quarantineUser(member, config, actionReason, failureOptions);
          }
        } else {
          await quarantineUser(member, config, actionReason, failureOptions);
        }
      } else {
        await sendLiveUpdate(member.guild, {
          action: "VERIFICATION FAILED",
          logType: "wrongAnswer",
          member,
          referenceId: normalizedReferenceId,
          caseCode,
          accountAge,
          attempts: failureOptions.attempts,
          reason: honeypotTriggered && honeypotShadow
            ? `${reason}; would have acted: ${failureOptions.honeypotEffectiveAction || failureOptions.honeypotAction}`
            : reason,
          ipFlagged: Boolean(flagged),
          vpnDetected: Boolean(vpnDetected),
          botDetected: Boolean(botDetected),
          honeypot: Boolean(honeypotTriggered),
          honeypotScore: honeypotEvidence.score,
          honeypotBand: honeypotEvidence.band,
          honeypotReasons: honeypotEvidence.reasons,
          honeypotShadow,
          honeypotEventId: honeypotEvent?.id,
          networkSignals,
          eventId: `VERIFY-${normalizedReferenceId}`,
        });
      }
      if (honeypotEvent && !honeypotShadow && typeof updateHoneypotEvent === "function") await updateHoneypotEvent(normalizedReferenceId, { actionTaken: terminal ? (honeypotEffectiveAction || "quarantine") : "flag" });
      const completed = await completeVerificationCallback(
        normalizedReferenceId,
        callbackClaimId,
      );
      callbackClaimId = null;
      if (!completed) throw new Error("Could not complete verification callback receipt");
      await member
        .send(withServerTag(guild, {
          embeds: [
            terminal
              ? embeds.replies.verificationLocked(attempts ?? 3, reason)
              : embeds.replies.verificationFailed(
                  reason,
                  attempts ?? 1,
                  cooldownUntil,
                ),
          ],
        }))
        .catch(() => {});
      await recordEvent(normalizedUserId, normalizedGuildId, "VERIFY_FAIL", {
        clickMs,
        metadata: {
          reason,
          vpnDetected: Boolean(vpnDetected),
          attempts: attempts ?? 1,
          terminal,
          quarantined: terminal,
          referenceId,
        },
      }).catch(() => {});
      return res.json({ received: true, passed: false, terminal });
    }

    // Passed — give verified role, remove unverified.
    if (!config.verified_role_id || !config.unverified_role_id) {
      const message = "Guild verification roles are not configured";
      await logVerificationEvent({
        eventId: `ROLE-CONFIG-${normalizedReferenceId}`,
        referenceId: normalizedReferenceId,
        guildId: normalizedGuildId,
        userId: normalizedUserId,
        username: member.user.tag,
        action: "VERIFICATION_ROLE_UPDATE_FAILED",
        reason: message,
        accountAge,
      });
      await retryClaim(message);
      return res.status(500).json({
        received: false,
        error: message,
        code: "ROLE_CONFIGURATION_MISSING",
        referenceId: normalizedReferenceId,
      });
    }
    try {
      const roleCache = member.roles.cache;
      if (!roleCache || roleCache.has(config.unverified_role_id)) {
        await member.roles.remove(config.unverified_role_id);
      }
      if (config.quarantined_role_id && (!roleCache || roleCache.has(config.quarantined_role_id))) {
        await member.roles.remove(config.quarantined_role_id);
      }
      if (!roleCache || !roleCache.has(config.verified_role_id)) {
        await member.roles.add(config.verified_role_id);
      }
      await member.fetch().catch(() => member);
      const retriesCleared = await completeRoleUpdateRetriesForReference(
        normalizedReferenceId,
      );
      if (!retriesCleared) throw new Error("Could not reconcile pending role update retries");
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Discord role update failed";
      console.error(
        "[WebhookReceiver] Could not update verification roles:",
        message,
      );
      await logVerificationEvent({
        eventId: `ROLE-FAILED-${normalizedReferenceId}`,
        referenceId: normalizedReferenceId,
        guildId: normalizedGuildId,
        userId: normalizedUserId,
        username: member.user.tag,
        action: "VERIFICATION_ROLE_UPDATE_FAILED",
        reason: message.slice(0, 500),
        accountAge,
      });
      await sendLiveUpdate(member.guild, {
        logType: "roleUpdateFailed",
        member,
        referenceId: normalizedReferenceId,
        roleName: "verified",
        error: message,
      });
      const { createRoleUpdateRetry } = require("../db/client");
      const retryId = await createRoleUpdateRetry({
        guildId: normalizedGuildId,
        userId: normalizedUserId,
        referenceId: normalizedReferenceId,
        targetRoleId: config.verified_role_id,
        removeRoleId: config.unverified_role_id,
        error: message,
      });
      scheduleEnqueuedRoleRetry(retryId);
      await retryClaim(message);
      return res.status(502).json({
        received: false,
        error: "Discord role update failed",
        code: "ROLE_UPDATE_FAILED",
        detail: message.slice(0, 300),
        referenceId: normalizedReferenceId,
      });
    }

    await recordAction(member, state, {
      action: "VERIFIED",
      dbAction: "VERIFIED",
      color: 0x57f287,
      reason: "WEB_VERIFICATION_PASSED",
      clickMs,
      accountAge,
      logType: "verified",
      referenceId: normalizedReferenceId,
      caseCode,
      attempts: Number.isFinite(Number(attempts)) ? Number(attempts) : null,
      ipFlagged: Boolean(flagged),
      vpnDetected: Boolean(vpnDetected),
      botDetected: Boolean(botDetected),
      honeypot: Boolean(honeypotTriggered),
      honeypotScore: honeypotEvidence.score,
      honeypotBand: honeypotEvidence.band,
      honeypotReasons: honeypotEvidence.reasons,
      honeypotShadow,
      honeypotEffectiveAction,
      honeypotSensitivity,
      networkSignals,
      eventId: `VERIFY-${normalizedReferenceId}`,
    });
    const completed = await completeVerificationCallback(
      normalizedReferenceId,
      callbackClaimId,
    );
    callbackClaimId = null;
    if (!completed) throw new Error("Could not complete verification callback receipt");
    await member.send(withServerTag(guild, {
      embeds: [embeds.replies.success(guild.name)],
    })).catch(() => {});
    try {
      await recordEvent(normalizedUserId, normalizedGuildId, "VERIFY_SUCCESS", {
        clickMs,
        metadata: { accountAgeDays: accountAge, referenceId: normalizedReferenceId },
      });
    } catch {}
    return res.json({ received: true, passed: true });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Webhook processing failed";
    console.error("[WebhookReceiver] Error:", message);
    if (callbackClaimId && retryClaim) {
      try {
        await retryClaim(message);
      } catch (releaseError) {
        console.error(
          "[WebhookReceiver] Could not release callback claim:",
          releaseError instanceof Error ? releaseError.message : "unknown error",
        );
      }
    }
    try {
      const { logVerificationEvent } = require("../db/client");
      await logVerificationEvent({
        eventId: `CALLBACK-ERROR-${normalizedReferenceId}`,
        referenceId: normalizedReferenceId,
        guildId: normalizedGuildId,
        userId: normalizedUserId,
        username: "unknown",
        action: "CALLBACK_PROCESSING_FAILED",
        reason: message.slice(0, 500),
      });
    } catch (logError) {
      console.error(
        "[WebhookReceiver] Could not write processing failure event:",
        logError.message,
      );
    }
    if (!res.headersSent) {
      res.status(500).json({
        received: false,
        error: "Webhook processing failed",
        code: "CALLBACK_PROCESSING_FAILED",
        detail: message.slice(0, 300),
        referenceId: normalizedReferenceId,
      });
    }
  }
});

function startWebhookReceiver(client, configuredPort, options = {}) {
  if (!client)
    throw new Error("Discord client is required to start the webhook receiver");
  discordClient = client;
  if (server) return server;
  const db = require("../db/client");
  retryWorker = createRoleUpdateRetryWorker({
    client,
    store: db,
    applyRoles: applyRetryRoles,
    afterSuccess: async (member, retry) => {
      await db.logVerificationEvent({
        eventId: `ROLE-RETRY-${retry.id}`,
        referenceId: retry.reference_id,
        guildId: retry.guild_id,
        userId: retry.user_id,
        username: member.user.tag,
        action: "VERIFIED_ROLE_UPDATE_RETRIED",
        reason: `Role update succeeded after ${Number(retry.attempt_count || 0) + 1} attempt(s)`,
      });
      await sendLiveUpdate(member.guild, {
        logType: "roleUpdateRetried",
        member,
        referenceId: retry.reference_id,
        roleName: "verified",
      });
    },
    onRetryScheduled: (delayMs) => scheduleRoleRetryWakeup(delayMs),
  });
  const PORT = configuredPort || getListenPort();
  server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`[Axex] Webhook receiver listening on port ${PORT}`);
  });
  server.on("error", (error) => {
    logDeduplicated(console, "error", "webhook:server-error", "[Axex] Webhook receiver failed:", error.message);
  });
  if (!options.managedPolling) {
    const retryIntervalMs = roleRetryIntervalMs();
    retryTimer = setInterval(() => {
      if (!dbHealth.isDbUnavailable()) void processRoleUpdateRetries().catch((error) => {
        logDeduplicated(console, "error", "webhook:retry-poll", "[WebhookReceiver] Role retry poll failed:", error.message);
      });
    }, retryIntervalMs);
    honeypotCleanupTimer = setInterval(() => {
      if (!dbHealth.isDbUnavailable()) void db.cleanupHoneypotEvents(90).catch((error) => {
        logDeduplicated(console, "error", "webhook:honeypot-cleanup", "[Axex] Honeypot cleanup failed:", error.message);
      });
    }, 24 * 60 * 60 * 1000);
    honeypotCleanupTimer.unref?.();
    retryTimer.unref?.();
    void processRoleUpdateRetries();
  }
  return server;
}

async function stopWebhookReceiver() {
  const workerDrain = retryWorker?.stop() || Promise.resolve();
  if (retryTimer) {
    clearInterval(retryTimer);
    retryTimer = null;
  }
  if (honeypotCleanupTimer) { clearInterval(honeypotCleanupTimer); honeypotCleanupTimer = null; }
  const closingServer = server;
  server = null;
  const closePromise = closingServer
    ? new Promise((resolve) => closingServer.close((error) => {
        if (error) console.error("[WebhookReceiver] HTTP server close failed:", error.message);
        resolve();
      }))
    : Promise.resolve();
  await Promise.all([closePromise, workerDrain]);
  discordClient = null;
  retryWorker = null;
}

module.exports = { app, startWebhookReceiver, stopWebhookReceiver, processRoleUpdateRetries, applyRetryRoles, roleRetryIntervalMs, normalizeHoneypotEvidence, readableHoneypotReason, honeypotEvidenceLines, scheduleEnqueuedRoleRetry };
