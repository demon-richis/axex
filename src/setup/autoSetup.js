const {
  ChannelType,
  PermissionFlagsBits,
  PermissionsBitField,
} = require("discord.js");
const {
  getGuildConfig,
  saveGuildConfig,
  savePanelMessageId,
} = require("../db/client");
const embeds = require("../config/messages");
const websiteUrl = require("../utils/websiteUrl");
const { getPortalApiKey } = require("../config/runtime");
const { logRoleHealth } = require("../utils/roleHealth");
const {
  getBotOverwriteTarget,
  applyAxexRestrictions,
  canManageChannel,
  isAxexChannel,
  isIgnoredOrInIgnoredCategory,
  isSupportedGuildChannel,
} = require("./restrictions");

const ROLE_DEFINITIONS = Object.freeze([
  { name: "Verified", color: 0x00ff88, hoist: false },
  { name: "Unverified", color: 0xffa500, hoist: false },
  { name: "Quarantined", color: 0xff0000, hoist: false },
]);
const CHANNEL_NAMES = Object.freeze(["verify", "quarantine", "axex-logs"]);

class SetupError extends Error {
  constructor(completed = [], failed = []) {
    super("Axex setup could not complete.");
    this.name = "SetupError";
    this.completed = completed;
    this.failed = failed;
  }
}

function overwrite(id, allow = [], deny = []) {
  return { id, allow, deny };
}

async function reportProgress(callback, step, status, detail) {
  if (typeof callback !== "function") return;
  try {
    await callback(step, status, detail);
  } catch {
    // A failed UI edit must not interrupt recoverable setup work.
  }
}

async function performStep(callback, step, detail, operation) {
  await reportProgress(callback, step, "running", detail);
  try {
    const result = await operation();
    await reportProgress(callback, step, "success", detail);
    return result;
  } catch (error) {
    await reportProgress(callback, step, "failed", detail);
    throw error;
  }
}

function inspectResources(guild, config = {}) {
  const roleIds = {
    Verified: config.verified_role_id || config.verifiedRoleId,
    Unverified: config.unverified_role_id || config.unverifiedRoleId,
    Quarantined: config.quarantined_role_id || config.quarantinedRoleId,
  };
  const channelIds = {
    verify: config.verify_channel_id || config.verifyChannelId,
    quarantine: config.quarantine_channel_id || config.quarantineChannelId,
    "axex-logs": config.log_channel_id || config.logChannelId,
  };
  const roles = ROLE_DEFINITIONS.map((definition) => {
    const byId = roleIds[definition.name] && guild.roles.cache.get(roleIds[definition.name]);
    if (byId && !byId.managed) return Object.assign(byId, { foundById: true });
    const byName = guild.roles.cache.find((role) => role.name === definition.name && !role.managed);
    return byName ? Object.assign(byName, { foundByName: true }) : null;
  }).filter(Boolean);
  const channels = CHANNEL_NAMES.map((name) => {
    const byId = channelIds[name] && guild.channels.cache.get(channelIds[name]);
    if (byId && byId.type === ChannelType.GuildText) return Object.assign(byId, { foundById: true });
    const byName = guild.channels.cache.find((channel) => channel.name === name && channel.type === ChannelType.GuildText);
    return byName ? Object.assign(byName, { foundByName: true }) : null;
  }).filter(Boolean);
  return { roles, channels, category: null };
}

function requiredPermissionNames() {
  return [
    [PermissionFlagsBits.ManageRoles, "ManageRoles"],
    [PermissionFlagsBits.ManageChannels, "ManageChannels"],
    [PermissionFlagsBits.ViewChannel, "ViewChannel"],
    [PermissionFlagsBits.SendMessages, "SendMessages"],
    [PermissionFlagsBits.EmbedLinks, "EmbedLinks"],
    [PermissionFlagsBits.ReadMessageHistory, "ReadMessageHistory"],
    [PermissionFlagsBits.UseExternalEmojis, "UseExternalEmojis"],
    [PermissionFlagsBits.ManageThreads, "ManageThreads"],
  ];
}

async function preflight(guild) {
  const me = await getBotMember(guild);
  if (!me?.permissions || !me.roles?.highest) {
    const error = new SetupError([], ["Axex bot member could not be loaded"]);
    error.code = "BOT_MEMBER_UNAVAILABLE";
    throw error;
  }
  const missing = requiredPermissionNames()
    .filter(([permission]) => !me.permissions.has(permission))
    .map(([, name]) => name);
  if (missing.length) {
    const error = new SetupError([], [`Missing bot permissions: ${missing.join(", ")}`]);
    error.code = "MISSING_PERMISSIONS";
    error.missingPermissions = missing;
    throw error;
  }
  const topRole = guild.roles.cache.sort((a, b) => b.position - a.position).first();
  if (topRole && me.roles.highest.id !== topRole.id) {
    const error = new SetupError([], [
      `Axex's highest role is not at the top (current position ${me.roles.highest.position}; top position ${topRole.position})`,
    ]);
    error.code = "BOT_ROLE_NOT_TOP";
    error.botPosition = me.roles.highest.position;
    error.topPosition = topRole.position;
    throw error;
  }
  return { me, botHighest: me.roles.highest, topRole };
}

async function getBotMember(guild) {
  return guild.members.me || (await guild.members.fetchMe().catch(() => null));
}

function hierarchyStatus(guild, botMember, roles = []) {
  const botHighest = botMember?.roles.highest;
  const topRole = guild.roles.cache.sort((a, b) => b.position - a.position).first();
  const rolesCorrectlyPositioned = Boolean(
    botHighest &&
      roles.every(
        (role, index) =>
          (typeof role.comparePositionTo === "function"
            ? role.comparePositionTo(botHighest) < 0
            : role.position < botHighest.position) &&
          role.position === botHighest.position - 1 - index,
      ),
  );
  return {
    hierarchyOk: Boolean(botHighest && botHighest.id === topRole?.id && rolesCorrectlyPositioned),
    botHighest,
  };
}

function hierarchyPosition(role) {
  return Number.isFinite(role?.rawPosition) ? role.rawPosition : role?.position;
}

async function setVerificationRolePositions(guild, roles) {
  await guild.roles.fetch();
  const botMember = await guild.members.fetchMe();
  const botHighest = botMember.roles.highest;
  if (!botHighest) throw new Error("Axex has no highest role to position verification roles below");
  const target = [roles.quarantined, roles.unverified, roles.verified]
    .filter(Boolean)
    .map((role) => guild.roles.cache.get(role.id) || role);
  if (target.length !== 3) throw new Error("All verification roles are required for hierarchy placement");
  const botPosition = hierarchyPosition(botHighest);
  const positions = target.map((role, index) => ({ role: role.id, position: botPosition - 1 - index }));
  const unmanageableRoles = target.filter((role) =>
    typeof role.comparePositionTo === "function"
      ? role.comparePositionTo(botHighest) >= 0
      : hierarchyPosition(role) >= botPosition,
  );
  if (unmanageableRoles.length) {
    throw new Error(
      `Axex's highest role (${botHighest.name}, position ${botHighest.position}) must be above ${unmanageableRoles.map((role) => `${role.name} (position ${role.position})`).join(", ")}.`,
    );
  }
  const alreadyPositioned = target.every(
    (role, index) => hierarchyPosition(role) === positions[index].position,
  );
  if (alreadyPositioned || positions.some(({ position }) => position < 1))
    return botMember;

  try {
    await guild.roles.setPositions(positions, { reason: "Axex setup: place verification roles below bot" });
  } catch (error) {
    const rolePositions = target
      .map(
        (role, index) =>
          `${role.name} (${role.id}): ${role.position} -> ${positions[index].position} (managed=${role.managed}, editable=${role.editable})`,
      )
      .join(", ");
    const hasManageRoles = botMember.permissions?.has?.(PermissionFlagsBits.ManageRoles) || false;
    const hasAdministrator = botMember.permissions?.has?.(PermissionFlagsBits.Administrator) || false;
    const diagnostic = new Error(
      `Discord rejected role positioning. Axex highest role: ${botHighest.name} (${botHighest.id}, position ${botHighest.position}, raw ${botHighest.rawPosition}); Manage Roles=${hasManageRoles}, Administrator=${hasAdministrator}; target roles: ${rolePositions}. ${error.message || "Missing permissions"}`,
    );
    diagnostic.code = error.code;
    throw diagnostic;
  }
  guild.roles.cache.forEach((role) => {
    const entry = positions.find((item) => item.role === role.id);
    if (entry) role.position = entry.position;
  });
  const valid = target.every((role, index) => hierarchyPosition(guild.roles.cache.get(role.id)) === botPosition - 1 - index);
  if (!valid) throw new Error("Verification roles were not placed contiguously below Axex");
  return botMember;
}

async function deleteResources(resources, completed, failed) {
  for (const channel of resources.channels.filter((item) => item.foundById)) {
    try {
      await channel.delete(
        "Axex setup: administrator selected delete and recreate",
      );
      completed.push(`Removed #${channel.name}`);
    } catch (error) {
      failed.push(`Could not remove #${channel.name} (${error.code || "unknown"}: ${error.message || "Missing permissions"})`);
    }
  }
  for (const role of resources.roles.filter((item) => item.foundById)) {
    try {
      await role.delete(
        "Axex setup: administrator selected delete and recreate",
      );
      completed.push(`Removed ${role.name}`);
    } catch (error) {
      failed.push(`Could not remove ${role.name} (${error.code || "unknown"}: ${error.message || "Missing permissions"})`);
    }
  }
  if (failed.length) throw new SetupError(completed, failed);
}

async function ensureRole(
  guild,
  definition,
  existingRole,
  stats,
  completed,
  failed,
) {
  try {
    if (existingRole) {
      stats.rolesCreated.push(`${definition.name} (existing)`);
      completed.push(`Configured ${definition.name}`);
      return existingRole;
    }
    const role = await guild.roles.create({
      name: definition.name,
      color: definition.color,
      hoist: definition.hoist,
      reason: "Axex setup: create verification role",
    });
    stats.rolesCreated.push(definition.name);
    completed.push(`Created ${definition.name}`);
    return role;
  } catch (error) {
    failed.push(`Could not configure ${definition.name}`);
    throw new SetupError(completed, failed);
  }
}

async function ensureChannel(
  guild,
  name,
  permissionOverwrites,
  existingChannel,
  stats,
  completed,
  failed,
) {
  try {
    if (existingChannel) {
      for (const rule of permissionOverwrites) {
        const overwriteOptions = {};
        for (const permission of new PermissionsBitField(rule.allow).toArray())
          overwriteOptions[permission] = true;
        for (const permission of new PermissionsBitField(rule.deny).toArray())
          overwriteOptions[permission] = false;
        await existingChannel.permissionOverwrites.edit(
          rule.id,
          overwriteOptions,
          "Axex setup: configure channel permissions",
        );
      }
      stats.channelsCreated.push(`#${name} (existing)`);
      completed.push(`Configured #${name}`);
      return existingChannel;
    }
    const channel = await guild.channels.create({
      name,
      type: ChannelType.GuildText,
      permissionOverwrites,
      reason: "Axex setup: create security channel",
    });
    stats.channelsCreated.push(`#${name}`);
    completed.push(`Created #${name}`);
    return channel;
  } catch (error) {
    failed.push(`Could not configure #${name}`);
    throw new SetupError(completed, failed);
  }
}

async function positionQuarantinedRole(
  quarantinedRole,
  botHighest,
  completed,
  failed,
) {
  if (!botHighest || quarantinedRole.position < botHighest.position) return;
  try {
    await quarantinedRole.setPosition(Math.max(1, botHighest.position - 1));
    completed.push("Positioned Quarantined below Axex");
  } catch (error) {
    failed.push("Could not position Quarantined below Axex");
    throw new SetupError(completed, failed);
  }
}

async function hideExistingChannels(guild, roleIds, memberRoleIds, excludedChannelIds, completed, failed, warnings = [], onProgress) {
  const me = guild.members.me;
  let updated = 0;
  let processed = 0;
  const skipped = [];
  const categories = [...guild.channels.cache.values()].filter((channel) => channel.type === ChannelType.GuildCategory);
  const children = new Set(categories.flatMap((category) => [...guild.channels.cache.values()].filter((channel) => channel.parentId === category.id && channel.permissionsLocked).map((channel) => channel.id)));
  for (const channel of [...categories, ...guild.channels.cache.values()]) {
    if (!isSupportedGuildChannel(channel) || channel.isThread?.() || excludedChannelIds.has(channel.id) || isAxexChannel(channel) || children.has(channel.id)) continue;
    if (await isIgnoredOrInIgnoredCategory(guild, channel)) continue;
    if (!canManageChannel(channel, me)) { skipped.push({ channelId: channel.id, name: channel.name, reason: "Axex cannot manage permissions here", code: "MISSING_ACCESS" }); continue; }
    try {
      await applyAxexRestrictions(channel, { unverifiedRoleId: roleIds[0], quarantinedRoleId: roleIds[1], reason: "Axex setup: restrict unverified or quarantined access" });
      const memberAllows = (memberRoleIds || []).filter((id) => channel.permissionOverwrites.cache?.get(id)?.allow?.has?.(PermissionFlagsBits.ViewChannel));
      if (memberAllows.length) warnings.push(`${channel.name}: a selected member role explicitly allows ViewChannel`);
      updated += 1;
    } catch (error) {
      skipped.push({ channelId: channel.id, name: channel.name, reason: error.code === 50013 ? "Missing Permissions" : (error.message || "Permission update failed"), code: error.code || "UNKNOWN" });
      console.error(`[Axex Setup] Channel ${channel.id} failed (${error.code || "UNKNOWN"}): ${error.message}`);
    }
    processed += 1;
    if (processed % 10 === 0) await reportProgress(onProgress, 9, "running", `Processed ${processed} channels`);
  }
  completed.push(`Restricted ${updated} existing channels`);
  return { updated, skipped };
}

async function autoSetup(guild, options = {}) {
  const completed = [];
  const failed = [];
  const warnings = [];
  const stats = {
    rolesCreated: [],
    channelsCreated: [],
    channelsUpdated: 0,
    hierarchyOk: false,
  };
  let currentStep = 1;
  const progress = options.onProgress;
  let botMember;
  let botHighest;
  try {
    const preflightResult = await preflight(guild);
    botMember = preflightResult.me;
    botHighest = preflightResult.botHighest;
    let resources = inspectResources(guild, await getGuildConfig(guild.id) || {});
    await performStep(
      progress,
      1,
      "Bot permissions and role hierarchy",
      async () => {
        const roleCheck = hierarchyStatus(guild, botMember, []);
        stats.hierarchyOk = roleCheck.hierarchyOk;
        const unmanageableRole = resources.roles.find(
          (role) => role.position >= botHighest.position,
        );
        if (unmanageableRole) {
          failed.push(
            `Role hierarchy prevents configuring ${unmanageableRole.name}`,
          );
          throw new SetupError(completed, failed);
        }
        return true;
      },
    );

    currentStep = 2;
    await performStep(
      progress,
      2,
      options.strategy === "delete-recreate"
        ? "Deleting resources after explicit administrator confirmation"
        : "No existing resources deleted",
      async () => {
        if (options.strategy === "delete-recreate") {
          await deleteResources(resources, completed, failed);
          resources = inspectResources(guild);
        }
      },
    );

    const roleByName = new Map(
      resources.roles.map((role) => [role.name, role]),
    );
    currentStep = 3;
    const verifiedRole = await performStep(
      progress,
      3,
      roleByName.has("Verified")
        ? "Verified role reused and configured"
        : "Verified role created",
      () =>
        ensureRole(
          guild,
          ROLE_DEFINITIONS[0],
          roleByName.get("Verified"),
          stats,
          completed,
          failed,
        ),
    );
    currentStep = 4;
    const unverifiedRole = await performStep(
      progress,
      4,
      roleByName.has("Unverified")
        ? "Unverified role reused and configured"
        : "Unverified role created",
      () =>
        ensureRole(
          guild,
          ROLE_DEFINITIONS[1],
          roleByName.get("Unverified"),
          stats,
          completed,
          failed,
        ),
    );
    currentStep = 5;
    const quarantinedRole = await performStep(
      progress,
      5,
      roleByName.has("Quarantined")
        ? "Quarantined role reused and configured"
        : "Quarantined role created",
      async () => {
        const role = await ensureRole(
          guild,
          ROLE_DEFINITIONS[2],
          roleByName.get("Quarantined"),
          stats,
          completed,
          failed,
        );
        botMember = await setVerificationRolePositions(guild, {
          verified: verifiedRole,
          unverified: unverifiedRole,
          quarantined: role,
        });
        stats.hierarchyOk = hierarchyStatus(guild, botMember, [role, unverifiedRole, verifiedRole]).hierarchyOk;
        return role;
      },
    );

    const botPermissionId = getBotOverwriteTarget(guild);
    const everyoneId = guild.roles.everyone.id;
    const channelByName = new Map(
      resources.channels.map((channel) => [channel.name, channel]),
    );
    currentStep = 6;
    const verifyChannel = await performStep(
      progress,
      6,
      channelByName.has("verify")
        ? "#verify reused and configured"
        : "#verify created",
      () =>
        ensureChannel(
          guild,
          "verify",
          [
            overwrite(everyoneId, [], [PermissionFlagsBits.ViewChannel]),
            overwrite(
              unverifiedRole.id,
              [
                PermissionFlagsBits.ViewChannel,
                PermissionFlagsBits.ReadMessageHistory,
              ],
              [
                PermissionFlagsBits.SendMessages,
                PermissionFlagsBits.CreatePublicThreads,
                PermissionFlagsBits.CreatePrivateThreads,
                PermissionFlagsBits.AddReactions,
              ],
            ),
            overwrite(verifiedRole.id, [], [PermissionFlagsBits.ViewChannel]),
            overwrite(
              quarantinedRole.id,
              [],
              [PermissionFlagsBits.ViewChannel],
            ),
            overwrite(botPermissionId, [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.ReadMessageHistory,
              PermissionFlagsBits.UseExternalEmojis,
            ]),
          ],
          channelByName.get("verify"),
          stats,
          completed,
          failed,
        ),
    );
    currentStep = 7;
    const quarantineChannel = await performStep(
      progress,
      7,
      channelByName.has("quarantine")
        ? "#quarantine reused and configured"
        : "#quarantine created",
      () =>
        ensureChannel(
          guild,
          "quarantine",
          [
            overwrite(everyoneId, [], [PermissionFlagsBits.ViewChannel]),
            overwrite(
              quarantinedRole.id,
              [
                PermissionFlagsBits.ViewChannel,
                PermissionFlagsBits.ReadMessageHistory,
                PermissionFlagsBits.CreatePrivateThreads,
                PermissionFlagsBits.SendMessagesInThreads,
              ],
              [PermissionFlagsBits.SendMessages],
            ),
            overwrite(unverifiedRole.id, [], [PermissionFlagsBits.ViewChannel]),
            overwrite(verifiedRole.id, [], [PermissionFlagsBits.ViewChannel]),
            overwrite(botPermissionId, [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.ManageThreads,
            ]),
          ],
          channelByName.get("quarantine"),
          stats,
          completed,
          failed,
        ),
    );
    currentStep = 8;
    const logChannel = await performStep(
      progress,
      8,
      channelByName.has("axex-logs")
        ? "#axex-logs reused and configured"
        : "#axex-logs created",
      () =>
        ensureChannel(
          guild,
          "axex-logs",
          [
            overwrite(everyoneId, [], [PermissionFlagsBits.ViewChannel]),
            overwrite(botPermissionId, [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.ReadMessageHistory,
            ]),
          ],
          channelByName.get("axex-logs"),
          stats,
          completed,
          failed,
        ),
    );

    const roleIdsToRestrict = [unverifiedRole.id, quarantinedRole.id];
    const excludedIds = new Set([
      verifyChannel.id,
      quarantineChannel.id,
      logChannel.id,
    ]);
    currentStep = 9;
    stats.channelsUpdated = await performStep(
      progress,
      9,
      "Channel visibility restrictions applied",
      async () => {
        const result = await hideExistingChannels(guild, roleIdsToRestrict, options.memberRoleIds || [], excludedIds, completed, failed, warnings, progress);
        stats.channelsSkipped = result.skipped;
        return result.updated;
      },
    );

    // Logging is sent directly by the bot to axex-logs; no Discord webhook is created.
    const webhookUrl = null;

    const config = {
      guildId: guild.id,
      verifyChannelId: verifyChannel.id,
      quarantineChannelId: quarantineChannel.id,
      logChannelId: logChannel.id,
      verifiedRoleId: verifiedRole.id,
      unverifiedRoleId: unverifiedRole.id,
      quarantinedRoleId: quarantinedRole.id,
      memberRoleIds: [...new Set(options.memberRoleIds || [])],
      verifyTimeout: options.timeoutSeconds || 60,
      minAccountAge: options.minAge ?? 7,
      raidThreshold: options.raidThreshold ?? 10,
      raidAge: options.raidAge ?? 30,
      raidTiming: options.raidTiming ?? 2500,
      honeypot: options.honeypot ?? true,
      honeypotShadow: options.honeypotShadow ?? true,
      honeypotSensitivity: options.honeypotSensitivity || "medium",
      vpnCheck: options.vpnCheck ?? true,
      newAccountAction: options.newAccountAction || "warn",
      suspiciousAction: options.suspiciousAction || "flag",
      memberTimeoutMinutes: options.memberTimeoutMinutes ?? 0,
      timeoutReminderMinutes: options.timeoutReminderMinutes ?? 30,
      webhookUrl: webhookUrl,
    };
    currentStep = 10;
    await performStep(
      progress,
      10,
      "Database configuration saved",
      async () => {
        if (!(await saveGuildConfig(config))) {
          failed.push("Could not save Axex configuration");
          throw new SetupError(completed, failed);
        }
        completed.push("Saved Axex server configuration");
      },
    );

    let portalRegistrationStatus = "warning";
    currentStep = 11;
    await reportProgress(
      progress,
      11,
      "running",
      "Registering server with the verification portal",
    );
    try {
      const registerRes = await fetch(websiteUrl("/api/guild/register"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": getPortalApiKey(),
        },
        body: JSON.stringify({
          guildId: guild.id,
          guildName: guild.name,
          guildIcon: guild.icon || null,
          memberCount: guild.memberCount,
          webhookUrl: null,
          logChannelId: logChannel.id,
          verifiedRoleId: verifiedRole.id,
          quarantineRoleId: quarantinedRole.id,
          honeypotSensitivity: options.honeypotSensitivity || "medium",
        }),
      });
      if (!registerRes.ok) throw new Error("registration rejected");
      portalRegistrationStatus = "registered";
      completed.push("Registered with Axex verification portal");
      await reportProgress(
        progress,
        11,
        "success",
        "Portal registration confirmed",
      );
    } catch {
      warnings.push("Verification portal registration did not complete");
      await reportProgress(
        progress,
        11,
        "warning",
        "Registration unavailable; bot setup can continue",
      );
    }

    currentStep = 12;
    let panelStatus = "reused";
    await performStep(progress, 12, "Verification panel", async () => {
      const savedConfig = await getGuildConfig(guild.id);
      let existingPanel = savedConfig?.panel_message_id
        ? await verifyChannel.messages
            .fetch(savedConfig.panel_message_id)
            .catch(() => null)
        : null;
      if (!existingPanel) {
        const recentMessages = await verifyChannel.messages
          .fetch({ limit: 50 })
          .catch(() => null);
        existingPanel = [...(recentMessages?.values?.() || [])].find(
          (message) =>
            message.components?.some((row) =>
              row.components?.some(
                (component) => component.customId === "axex_verify_start",
              ),
            ),
        );
      }
      if (!existingPanel) {
        const { permanentPanel } = require("../config/messages/verify");
        const panelMsg = await verifyChannel.send(permanentPanel(guild.name));
        if (!(await savePanelMessageId(guild.id, panelMsg.id))) {
          failed.push("Could not save verification panel reference");
          throw new SetupError(completed, failed);
        }
        panelStatus = "created";
        completed.push("Sent verification panel");
      } else {
        completed.push("Verification panel already present");
      }
    });

    currentStep = 13;
    await performStep(
      progress,
      13,
      "Configured resource IDs and final status validated",
      async () => {
        const valid = [
          [guild.roles.cache.get(config.verifiedRoleId), "Verified"],
          [guild.roles.cache.get(config.unverifiedRoleId), "Unverified"],
          [guild.roles.cache.get(config.quarantinedRoleId), "Quarantined"],
          [guild.channels.cache.get(config.verifyChannelId), "verify"],
          [guild.channels.cache.get(config.quarantineChannelId), "quarantine"],
          [guild.channels.cache.get(config.logChannelId), "axex-logs"],
        ].every(([resource, expectedName]) => resource?.name === expectedName);
        if (!valid) {
          failed.push("Final resource ID validation failed");
          throw new SetupError(completed, failed);
        }
        const roleHealth = await logRoleHealth(guild, config, "setup");
        await logChannel.send({
          embeds: [
            embeds.setup.success({
              ...stats,
              ...config,
              portalRegistrationStatus,
              panelStatus,
              settings: {
                guildName: guild.name,
                timeout: config.verifyTimeout,
                minAge: config.minAccountAge,
                raidThreshold: config.raidThreshold,
                honeypot: config.honeypot,
                honeypotShadow: config.honeypotShadow,
                honeypotSensitivity: config.honeypotSensitivity,
                vpnCheck: config.vpnCheck,
              },
            }),
          ],
        });
        if (!stats.hierarchyOk)
          await logChannel.send({ embeds: [embeds.setup.roleHierarchyWarn()] });
        if (!roleHealth.ok) {
          await logChannel.send({
            content: `[Axex Health] ${roleHealth.issues.join("; ")}`,
            allowedMentions: { parse: [] },
          });
        }
      },
    );
    if (failed.length) throw new SetupError(completed, failed);
    return {
      ...config,
      ...stats,
      completed,
      warnings,
      portalRegistrationStatus,
      panelStatus,
      channelsSkipped: stats.channelsSkipped || [],
    };
  } catch (error) {
    await reportProgress(
      progress,
      currentStep,
      "failed",
      "Operation could not be confirmed",
    );
    if (error instanceof SetupError) throw error;
    console.error(`[Axex Setup] Unexpected error (${error?.code || "UNKNOWN"}): ${error?.message || error}`);
    failed.push(`Unexpected setup error (${error?.code || "UNKNOWN"}: ${error?.message || "unknown reason"})`);
    throw new SetupError(completed, failed);
  }
}

module.exports = {
  autoSetup,
  inspectResources,
  preflight,
  setVerificationRolePositions,
  SetupError,
};
