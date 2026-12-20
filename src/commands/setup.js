const { MessageFlags } = require("discord.js");
const { randomUUID } = require("node:crypto");
const { saveMemberRoleIds, getGuildConfig } = require("../db/client");
const embeds = require("../config/messages");
const { isAxexAdmin } = require("../utils/axexAdmin");
const {
  autoSetup,
  inspectResources,
  preflight,
  SetupError,
} = require("../setup/autoSetup");

const pendingSetups = new Map();
const setupLocks = new Map();
const PROGRESS_STEPS = 13;
const PENDING_SETUP_TTL_MS = 10 * 60 * 1000;

function beginPendingSetup(
  guildId,
  userId,
  stage,
  memberRoleIds = [],
  timeoutSeconds = 60,
  settings = {},
) {
  const token = randomUUID();
  pendingSetups.set(token, {
    guildId,
    userId,
    stage,
    memberRoleIds,
    timeoutSeconds,
    settings,
    expiresAt: Date.now() + PENDING_SETUP_TTL_MS,
  });
  return token;
}

function consumePendingSetup(token) {
  const pending = pendingSetups.get(token);
  pendingSetups.delete(token);
  return pending || null;
}

function releaseSetupLock(guildId, token = null) {
  const current = setupLocks.get(guildId);
  if (!current || !token || current.token === token) setupLocks.delete(guildId);
}

function findFieldPath(errors, prefix = "") {
  if (!errors || typeof errors !== "object") return null;
  if (Array.isArray(errors._errors) && errors._errors.length) {
    const code = errors._errors[0]?.code;
    return `${prefix}${code ? `[${code}]` : ""}` || null;
  }
  for (const [key, value] of Object.entries(errors)) {
    if (key === "_errors") continue;
    const path = /^\d+$/.test(key)
      ? `${prefix}[${key}]`
      : prefix
        ? `${prefix}.${key}`
        : key;
    const found = findFieldPath(value, path);
    if (found) return found;
  }
  return null;
}

function getFieldPath(error) {
  const validationErrors = error?.rawError?.errors || error?.errors;
  if (validationErrors) {
    const fieldPath = findFieldPath(validationErrors);
    if (fieldPath) return fieldPath;
  }
  return error?.message?.match(/\n([A-Za-z_][\w.[\]-]*(?:\[[A-Z_]+\])?):/)?.[1] || "unknown";
}

async function runSetup(
  interaction,
  strategy,
  configuredMemberRoleIds,
  timeoutSeconds = 60,
  settings = {},
) {
  const progress = {};
  const updateProgress = async (step, status, detail = "") => {
    progress[step] = { status, detail };
    await interaction
      .editReply({ embeds: [embeds.setup.progress(progress)] })
      .catch(() => {});
  };
  try {
    for (let step = 1; step <= PROGRESS_STEPS; step += 1)
      progress[step] = { status: "pending", detail: "" };
    await interaction.editReply({
      embeds: [embeds.setup.progress(progress)],
      components: [],
    });
    const config = await autoSetup(interaction.guild, {
      strategy,
      memberRoleIds: configuredMemberRoleIds,
      timeoutSeconds,
      onProgress: updateProgress,
      ...settings,
    });
    const responseEmbeds = [
      embeds.setup.success({
        ...config,
        settings: {
          ...settings,
          guildName: interaction.guild.name,
        },
      }),
    ];
    if (!config.hierarchyOk)
      responseEmbeds.push(embeds.setup.roleHierarchyWarn());
    await interaction.editReply({ embeds: responseEmbeds, components: [] });
  } catch (error) {
    const setupError =
      error instanceof SetupError
        ? error
        : new SetupError([], ["Unexpected setup error"]);
    await interaction
      .editReply({
        embeds: [embeds.setup.failure(setupError.completed, setupError.failed)],
        components: [],
      })
      .catch(() => {});
  } finally {
    releaseSetupLock(interaction.guild?.id);
  }
}

async function validatePendingOwner(interaction, token) {
  const pending = pendingSetups.get(token);
  if (
    !pending ||
    pending.guildId !== interaction.guildId ||
    pending.expiresAt <= Date.now()
  ) {
    consumePendingSetup(token);
    await interaction.reply({
      embeds: [embeds.setup.confirmationExpired()],
      flags: MessageFlags.Ephemeral,
    });
    return null;
  }
  if (pending.userId !== interaction.user.id) {
    await interaction.reply({
      embeds: [embeds.setup.notSetupOwner()],
      flags: MessageFlags.Ephemeral,
    });
    return null;
  }
  return pending;
}

async function execute(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    await executeDeferred(interaction);
  } catch (error) {
    console.error("[Setup] Request failed:", error?.code || error?.name || "unknown");
    await interaction.editReply({ embeds: [embeds.setup.failure([], [error?.message || "Setup could not be started."]) ] }).catch(() => {});
  }
}

async function executeDeferred(interaction) {
  if (!interaction.guild) {
    await interaction.editReply({ embeds: [embeds.setup.guildOnly()] });
    return;
  }
  if (!(await isAxexAdmin(interaction.guild.id, interaction.user.id, interaction.guild.ownerId))) {
    await interaction.editReply({ embeds: [embeds.setup.permissionDenied()] });
    return;
  }

  const earlyMemberTimeout = interaction.options.getInteger("member-timeout-minutes") ?? 0;
  const earlyReminder = interaction.options.getInteger("timeout-reminder-minutes") ?? 30;
  if (earlyMemberTimeout > 0 && earlyReminder >= earlyMemberTimeout) {
    await interaction.editReply({ content: "The reminder must be sent before the member timeout." });
    return;
  }

  if (setupLocks.has(interaction.guild.id)) {
    await interaction.editReply({ embeds: [embeds.setup.alreadyRunning()] });
    return;
  }
  try {
    await preflight(interaction.guild);
  } catch (error) {
    if (error.code === "BOT_ROLE_NOT_TOP") {
      const refreshToken = beginPendingSetup(interaction.guild.id, interaction.user.id, "preflight", [], 60, {});
      setupLocks.set(interaction.guild.id, { userId: interaction.user.id, token: refreshToken });
      error.refreshToken = refreshToken;
    }
    try {
      await interaction.editReply(embeds.setup.preflightFailure(error));
    } catch (sendError) {
      console.error("[Setup] Preflight message failed:", {
        code: sendError?.code || "unknown",
        fieldPath: getFieldPath(sendError),
      });
    }
    return;
  }

  const timeoutSeconds = 60;
  const minAge = interaction.options.getInteger("min-age") ?? 7;
  const raidThreshold = interaction.options.getInteger("raid-threshold") ?? 10;
  const raidAge = interaction.options.getInteger("raid-age") ?? 30;
  const raidTiming = interaction.options.getInteger("raid-timing") ?? 2500;
  const honeypot = interaction.options.getBoolean("honeypot") ?? true;
  const honeypotShadow = interaction.options.getBoolean("honeypot-shadow") ?? true;
  const honeypotSensitivity = interaction.options.getString("honeypot-sensitivity") ?? "medium";
  const vpnCheck = interaction.options.getBoolean("vpn-check") ?? true;
  const memberTimeoutMinutes =
    interaction.options.getInteger("member-timeout-minutes") ?? 0;
  const timeoutReminderMinutes =
    interaction.options.getInteger("timeout-reminder-minutes") ?? 30;
  const newAccountAction =
    interaction.options.getString("new-account-action") ?? "warn";
  const suspiciousAction =
    interaction.options.getString("suspicious-action") ?? "flag";

  if (
    memberTimeoutMinutes > 0 &&
    timeoutReminderMinutes >= memberTimeoutMinutes
  ) {
    await interaction.editReply({
      content: "The reminder must be sent before the member timeout.",
    });
    return;
  }

  const settings = {
    minAge,
    raidThreshold,
    raidAge,
    raidTiming,
    honeypot,
    honeypotShadow,
    honeypotSensitivity,
    vpnCheck,
    memberTimeoutMinutes,
    timeoutReminderMinutes,
    newAccountAction,
    suspiciousAction,
  };

  const token = beginPendingSetup(
    interaction.guild.id,
    interaction.user.id,
    "roles",
    [],
    timeoutSeconds,
    settings,
  );
  setupLocks.set(interaction.guild.id, { userId: interaction.user.id, token });
  const lockTimer = setTimeout(() => {
    if (setupLocks.get(interaction.guild.id)?.token === token) {
      setupLocks.delete(interaction.guild.id);
      pendingSetups.delete(token);
    }
  }, PENDING_SETUP_TTL_MS);
  lockTimer.unref?.();
  await interaction.editReply(embeds.setup.configureRolesPrompt(token));
}

async function handleSetupButton(interaction) {
  const match =
    /^axex_setup_(start|refresh|reconfigure|cancel|use|create|delete|delete_confirm)_([0-9a-f-]{36})$/.exec(
      interaction.customId,
    );
  if (!match) return false;
  const [, action, token] = match;
  const pending = await validatePendingOwner(interaction, token);
  if (!pending) return true;

  if (action === "start" && pending.stage === "roles") {
    await interaction.update(embeds.setup.rolesMenu(interaction.guild, token));
    return true;
  }

  if (action === "refresh" && pending.stage === "preflight") {
    try {
      await preflight(interaction.guild);
      consumePendingSetup(token);
      const nextToken = beginPendingSetup(interaction.guild.id, interaction.user.id, "roles", [], pending.timeoutSeconds, pending.settings);
      setupLocks.set(interaction.guild.id, { userId: interaction.user.id, token: nextToken });
      await interaction.update(embeds.setup.configureRolesPrompt(nextToken));
    } catch (error) {
      error.refreshToken = token;
      await interaction.update(embeds.setup.preflightFailure(error));
    }
    return true;
  }

  if (action === "cancel") {
    consumePendingSetup(token);
    releaseSetupLock(interaction.guild?.id, token);
    await interaction.update({
      embeds: [embeds.setup.cancelled()],
      components: [],
    });
    return true;
  }
  if (action === "reconfigure" && pending.stage === "confirm") {
    const { memberRoleIds } = consumePendingSetup(token);
    const resources = inspectResources(interaction.guild, await getGuildConfig(interaction.guild.id) || {});
    const choiceToken = beginPendingSetup(
      interaction.guild.id,
      interaction.user.id,
      "strategy",
      memberRoleIds,
      pending.timeoutSeconds,
      pending.settings,
    );
    await interaction.update({
      embeds: [embeds.setup.existingResources(resources)],
      ...embeds.setup.resourceButtons(choiceToken, "strategy", resources),
    });
    return true;
  }
  if (action === "delete" && pending.stage === "strategy") {
    pendingSetups.set(token, { ...pending, stage: "delete-confirm" });
    await interaction.update(embeds.setup.confirmDeleteResources(token));
    return true;
  }
  if (
    ((action === "use" || action === "create") &&
      pending.stage === "strategy") ||
    (action === "delete_confirm" && pending.stage === "delete-confirm")
  ) {
    const { memberRoleIds } = consumePendingSetup(token);
    await interaction.deferUpdate();
    if (!(await saveMemberRoleIds(interaction.guild.id, memberRoleIds))) {
      await interaction.editReply({
        embeds: [embeds.setup.saveRolesFailed()],
        components: [],
      });
      return true;
    }
    await runSetup(
      interaction,
      action === "delete_confirm" ? "delete-recreate" : "use-existing",
      memberRoleIds,
      pending.timeoutSeconds,
      pending.settings,
    );
    return true;
  }

  consumePendingSetup(token);
  releaseSetupLock(interaction.guild.id, token);
  await interaction.update({
    embeds: [embeds.setup.confirmationExpired()],
    components: [],
  });
  return true;
}

async function handleRoleSelect(interaction) {
  const match = /^axex_setup_roles_([0-9a-f-]{36})$/.exec(interaction.customId);
  if (!match || !interaction.guild) return false;
  const [, token] = match;
  const pending = await validatePendingOwner(interaction, token);
  if (!pending || pending.stage !== "roles") return true;
  const memberRoleIds = interaction.values.filter((roleId) => {
    const role = interaction.guild.roles.cache.get(roleId);
    return role && !role.managed && role.id !== interaction.guild.id;
  });
  if (!memberRoleIds.length) {
    await interaction.update({
      embeds: [embeds.setup.invalidRoleIds()],
      components: [],
    });
    consumePendingSetup(token);
    return true;
  }
  consumePendingSetup(token);
  const resources = inspectResources(interaction.guild, await getGuildConfig(interaction.guild.id) || {});
  const choiceToken = beginPendingSetup(
    interaction.guild.id,
    interaction.user.id,
    "strategy",
    memberRoleIds,
    pending.timeoutSeconds,
    pending.settings,
  );
  await interaction.update({
    embeds: [embeds.setup.existingResources(resources)],
    ...embeds.setup.resourceButtons(choiceToken, "strategy", resources),
  });
  return true;
}

module.exports = {
  execute,
  handleSetupButton,
  handleRoleSelect,
  beginPendingSetup,
  runSetup,
  inspectResources,
  releaseSetupLock,
  setupLocks,
};
