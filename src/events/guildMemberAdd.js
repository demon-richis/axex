const {
  getGuildConfig,
  getGuildState,
  setGuildState,
} = require("../db/client");
const { runPreChecks } = require("../utils/memberChecks");
const messages = require("../config/messages");
const {
  RAID_CLEAR,
  clearIfInactive,
  getRecentJoinCount,
  recordJoin,
} = require("../utils/raidDetector");
const { analyzeUser, recordEvent } = require("../utils/intelligenceClient");
const { sendLiveUpdate } = require("../utils/liveUpdate");
const botVerification = require("./botVerification");
const {
  quarantineUser,
  recordAction,
} = require("../verification/verifySystem");
const { markActivity } = require("../utils/activity");

const raidClearTimers = new Map();
const delayedTimers = new Set();
const backgroundOperations = new Set();
let stopping = false;

function trackBackground(promise) {
  const tracked = Promise.resolve(promise).catch((error) => {
    console.error("[GuildMemberAdd] Background operation failed:", error?.code || error?.name || "unknown");
  }).finally(() => backgroundOperations.delete(tracked));
  backgroundOperations.add(tracked);
  return tracked;
}

function eventModeExpired(state) {
  if (!state?.event_mode || !state.event_mode_ends) return false;
  const endsAt = new Date(state.event_mode_ends).getTime();
  return Number.isFinite(endsAt) && endsAt <= Date.now();
}

function scheduleRaidClear(guild) {
  const previousTimer = raidClearTimers.get(guild.id);
  if (previousTimer) clearTimeout(previousTimer);
  const timer = setTimeout(() => {
    raidClearTimers.delete(guild.id);
    trackBackground((async () => {
      if (stopping || !clearIfInactive(guild.id)) return;
      const state = await getGuildState(guild.id);
      if (!state?.raid_mode || stopping) return;
      const updatedState = (await setGuildState(guild.id, {
        raidMode: false,
      })) || { ...state, raid_mode: false };
      const botMember =
        guild.members.me || (await guild.members.fetchMe().catch(() => null));
      if (botMember && !stopping) {
        await recordAction(botMember, updatedState, {
          action: "RAID CLEARED",
          dbAction: "RAID_CLEARED",
          color: 0x00ff88,
          reason: "JOIN_RATE_NORMALIZED",
        });
      }
    })());
  }, RAID_CLEAR);
  raidClearTimers.set(guild.id, timer);
}

async function processJoinAfterRole(member, config) {
  const { guild } = member;
  let intelligenceResult = null;
  try {
    const intel = await analyzeUser(member);
    const accountAgeDays = Number.isFinite(member.user?.createdTimestamp)
      ? Math.max(0, (Date.now() - member.user.createdTimestamp) / 86_400_000)
      : null;
    await recordEvent(member.id, guild.id, "JOIN", {
      metadata: {
        accountAgeDays,
        avatar: member.user?.avatar || null,
      },
    });
    if (intel) {
      console.log(
        `[Axex Intelligence] ${member.user.tag} → Score: ${intel.riskScore} | Level: ${intel.riskLevel} | Action: ${intel.recommendation}`,
      );
    }
    intelligenceResult = intel;
  } catch (error) {
    console.warn(
      `[Axex Intelligence] background analysis failed for ${member.id}:`,
      error.message,
    );
  }

  if (intelligenceResult?.recommendation === "block") {
    await quarantineUser(member, config, "INTELLIGENCE_BLOCK", {
      state: await getGuildState(guild.id),
      action: "INTELLIGENCE BLOCKED",
      dbAction: "INTELLIGENCE_BLOCKED",
      color: 0xff0000,
    });
    return;
  }

  if (intelligenceResult?.recommendation === "queue") {
    await quarantineUser(member, config, "INTELLIGENCE_RECOMMENDATION_REVIEW", {
      state: await getGuildState(guild.id),
      action: "INTELLIGENCE REVIEW",
      dbAction: "INTELLIGENCE_REVIEW",
      color: 0xffa500,
    });
    return;
  }

  let state = await getGuildState(guild.id);
  if (eventModeExpired(state)) {
    state = (await setGuildState(guild.id, {
      eventMode: false,
      eventModeEnds: null,
    })) || { ...state, event_mode: false, event_mode_ends: null };
    await recordAction(member, state, {
      action: "EVENT MODE OFF",
      dbAction: "EVENT_MODE_OFF",
      color: 0xffd700,
      reason: "AUTO_EXPIRED",
    });
  }
  const raidThreshold = config.raid_threshold || 10;
  const raidDetected = recordJoin(guild.id, raidThreshold);
  if (raidDetected && !state.raid_mode) {
    state = (await setGuildState(guild.id, { raidMode: true })) || {
      ...state,
      raid_mode: true,
    };
    await recordAction(member, state, {
      action: "RAID DETECTED",
      dbAction: "RAID_DETECTED",
      color: 0xff0000,
      reason: "JOIN_THRESHOLD_EXCEEDED",
      extra: `${getRecentJoinCount(guild.id)} joins in 30 seconds`,
    });
  }
  scheduleRaidClear(guild);
}

async function execute(member) {
  if (stopping) return;
  markActivity();
  const { guild } = member;
  if (member.user?.bot) {
    await botVerification.execute(member);
    return;
  }
  const check = await runPreChecks(member);
  if (check.skip) {
    if (check.reason === "OWNER") {
      const config = await getGuildConfig(guild.id).catch(() => null);
      if (config?.verified_role_id)
        await member.roles.add(config.verified_role_id).catch(() => {});
    }
    return;
  }
  const config = check.config;

  // Critical path: assign access-control role immediately after Discord emits the join.
  let roleError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await member.roles.add(config.unverified_role_id);
      roleError = null;
      break;
    } catch (error) {
      roleError = error;
    }
  }
  if (roleError) {
    console.error(
      `Could not add Unverified role to ${guild.id}/${member.id}:`,
      roleError.message,
    );
    await sendLiveUpdate(guild, {
      logType: "unverifiedRoleFailed",
      member,
      roleName: "Unverified",
      stage: "guildMemberAdd",
      error: roleError.message,
    });
  }
  const verifyChannel = guild.channels.cache.get(config.verify_channel_id);
  if (verifyChannel) {
    trackBackground((async () => {
      const ping = await verifyChannel.send(messages.memberChecks.joinPing(member.id));
      if (ping && !stopping) {
        const timer = setTimeout(() => {
          delayedTimers.delete(timer);
          if (!stopping) trackBackground(ping.delete());
        }, 8_000);
        timer.unref?.();
        delayedTimers.add(timer);
      }
    })());
  }

  // Intelligence, raid detection, and audit writes must never delay role assignment.
  trackBackground(processJoinAfterRole(member, config));
}

function stop() {
  stopping = true;
  for (const timer of raidClearTimers.values()) clearTimeout(timer);
  raidClearTimers.clear();
  for (const timer of delayedTimers) clearTimeout(timer);
  delayedTimers.clear();
  return Promise.allSettled([...backgroundOperations]);
}

module.exports = { execute, stop };
