const {
  AttachmentBuilder,
  MessageFlags,
} = require("discord.js");
const { getVerificationTimeline, caseStore } = require("../db/client");
const { getCaseView } = require("../utils/liveUpdate");
const messages = require("../config/messages");
const { isAxexAdmin } = require("../utils/axexAdmin");

const CASE_CODE_PATTERN = /^[1-9]\d{7}$/;
const LEGACY_REFERENCE_PATTERN = /^AX-[A-Z0-9]{8,32}$/;

function validateCaseInput(value) {
  const normalized = String(value ?? "").trim().toUpperCase();
  if (!normalized) return { valid: true, kind: "empty", value: normalized };
  if (CASE_CODE_PATTERN.test(normalized)) {
    return { valid: true, kind: "caseCode", value: normalized };
  }
  if (LEGACY_REFERENCE_PATTERN.test(normalized)) {
    return { valid: true, kind: "legacy", value: normalized };
  }
  return { valid: false, kind: "invalid", value: normalized };
}

async function execute(interaction) {
  if (!(await isAxexAdmin(interaction.guildId, interaction.user.id, interaction.guild.ownerId))) {
    await interaction.reply({
      content: messages.system.verificationLogPermission(),
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const parsedCase = validateCaseInput(interaction.options.getString("reference"));
  if (!parsedCase.valid) {
    await interaction.reply({
      content: messages.system.invalidCaseId(),
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const caseInput = parsedCase.value;
  let referenceId = caseInput;
  let caseLabel = caseInput || null;

  if (parsedCase.kind === "caseCode") {
    let row;
    try {
      row = await caseStore.getByCode(interaction.guildId, caseInput);
    } catch (error) {
      console.error("Could not look up verification Case ID:", error.message);
      await interaction.reply({ content: messages.system.verificationLogUnavailable(), flags: MessageFlags.Ephemeral });
      return;
    }
    if (row) {
      referenceId = row.reference_id || "";
      caseLabel = caseInput;
    }
  }
  const filterUser = interaction.options.getUser?.("user");
  const action =
    String(interaction.options.getString("action") || "")
      .trim()
      .toUpperCase() || null;
  const format = interaction.options.getString("format") || "embed";

  if (format !== "json") {
    let lookup = null;
    if (parsedCase.kind === "caseCode") lookup = { caseCode: caseInput };
    else if (parsedCase.kind === "legacy") lookup = { referenceId: caseInput };
    else if (filterUser && !caseInput) lookup = { userId: filterUser.id };

    if (lookup) {
      let view;
      try {
        view = await getCaseView(interaction.guildId, lookup);
      } catch (error) {
        console.error("Could not load verification case view:", error.message);
        await interaction.reply({ content: messages.system.verificationLogUnavailable(), flags: MessageFlags.Ephemeral });
        return;
      }
      if (view) {
        await interaction.reply({
          embeds: [view.embed],
          components: view.components,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
    }
  }

  if (parsedCase.kind === "caseCode" && !referenceId) {
    await interaction.reply({
      content: messages.system.noMatchingHistory(),
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (!referenceId && !filterUser && !action) {
    await interaction.reply({
      content: messages.system.missingLogFilter(),
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  let events;
  try {
    events = await getVerificationTimeline(interaction.guildId, referenceId || null, {
      userId: filterUser?.id || null,
      action,
    });
  } catch (error) {
    console.error("Could not load verification timeline:", error.message);
    await interaction.reply({ content: messages.system.verificationLogUnavailable(), flags: MessageFlags.Ephemeral });
    return;
  }
  if (!events.length) {
    await interaction.reply({
      content: messages.system.noMatchingHistory(),
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (format === "json") {
    const file = new AttachmentBuilder(
      Buffer.from(
        JSON.stringify(
          {
            referenceId: referenceId || null,
            caseId: caseLabel,
            filters: { userId: filterUser?.id || null, action },
            events: events.map((event) => ({
              ...event,
              username: messages.audit.safe(event.username, "Unknown", 100),
              reason: messages.audit.safe(event.reason, "", 300),
            })),
          },
          null,
          2,
        ),
      ),
      { name: `axex-verification-${caseLabel || "audit"}.json` },
    );
    await interaction.reply({
      content: messages.system.verificationAuditAttached(),
      files: [file],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const first = events[0];
  const last = events[events.length - 1];
  const safe = messages.audit.safe;
  const actions = [...new Set(events.map((event) => safe(event.action)))];
  const reasons = [
    ...new Set(events.map((event) => safe(event.reason, "")).filter(Boolean)),
  ];
  const flaggedEvents = events.filter(
    (event) => event.ip_flagged || event.raid_mode,
  );
  const responseTimes = events
    .map((event) => Number(event.click_ms))
    .filter(Number.isFinite);
  const minResponse = responseTimes.length ? Math.min(...responseTimes) : null;
  const maxResponse = responseTimes.length ? Math.max(...responseTimes) : null;
  const summary = messages.audit.summary({
    referenceId: caseLabel || referenceId,
    first,
    last,
    events,
    flaggedEvents,
    minResponse,
    maxResponse,
    actions,
    reasons,
  });
  const detailEvents = events.slice(0, messages.audit.MOBILE_EVENTS_INLINE);
  await interaction.reply({
    embeds: [summary, ...messages.audit.details(detailEvents)],
    flags: MessageFlags.Ephemeral,
  });
}

module.exports = { execute, validateCaseInput, CASE_CODE_PATTERN, LEGACY_REFERENCE_PATTERN };
