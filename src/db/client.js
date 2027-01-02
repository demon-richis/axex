require("dotenv").config();

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { neon } = require("@neondatabase/serverless");
const { createVerificationCallbackStore } = require("./verificationCallbackStore");
const { createCaseStore } = require("./caseStore");
const { createBotVerificationStore } = require("./botVerificationStore");
const { createRoleUpdateRetryStore } = require("./roleUpdateRetryStore");
const { VERIFICATION_POLICY_COLUMNS } = require("../utils/verificationPolicy");
const dbHealth = require("../utils/dbHealth");

let sql = null;
let axexAdminsSchemaReady = false;
const guildConfigCache = new Map();
const GUILD_CONFIG_CACHE_MS = 30_000;

function getSql() {
  if (!process.env.DATABASE_URL) {
    throw new Error(
      "DATABASE_URL is missing. Database-backed Axex features are unavailable.",
    );
  }

  if (!sql) sql = neon(process.env.DATABASE_URL);
  return async (strings, ...values) => {
    if (dbHealth.isDbUnavailable()) {
      throw new Error("Database quota backoff is active");
    }
    try {
      const result = await sql(strings, ...values);
      return result;
    } catch (error) {
      dbHealth.noteDbError(error);
      throw error;
    }
  };
}

dbHealth.setProbe(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is missing");
  if (!sql) sql = neon(process.env.DATABASE_URL);
  await sql`SELECT 1`;
});

const verificationCallbackStore = createVerificationCallbackStore(getSql);
const caseStore = createCaseStore(getSql);
const botVerificationStore = createBotVerificationStore(getSql);
const roleUpdateRetryStore = createRoleUpdateRetryStore(getSql);

const REQUIRED_TABLES = [
  "guild_config",
  "quarantine_log",
  "verification_events",
  "verification_callback_receipts",
  "role_update_retries",
  "quarantine_cases",
  "honeypot_events",
  "guild_state",
  "verification_cases",
  "guild_ignored_channels",
  "global_bots",
  "guild_bot_whitelist",
  "bot_verification_log",
  "bot_db_audit",
  "bot_monitor_state",
  "axex_admins",
];

// PostgreSQL migrations can contain semicolons inside strings and dollar-quoted
// PL/pgSQL blocks. Splitting only on top-level semicolons keeps Neon HTTP calls
// to one statement without corrupting those migrations.
function splitSqlStatements(sqlText) {
  const statements = [];
  let start = 0;
  let quote = null;
  let dollarTag = null;
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < sqlText.length; i += 1) {
    const char = sqlText[i];
    const next = sqlText[i + 1];
    if (lineComment) {
      if (char === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === "*" && next === "/") {
        blockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (char === quote) {
        if (sqlText[i + 1] === quote) i += 1;
        else quote = null;
      }
      continue;
    }
    if (dollarTag) {
      if (sqlText.startsWith(dollarTag, i)) {
        i += dollarTag.length - 1;
        dollarTag = null;
      }
      continue;
    }
    if (char === "-" && next === "-") {
      lineComment = true;
      i += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      blockComment = true;
      i += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === "$" ) {
      const match = sqlText.slice(i).match(/^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/);
      if (match) {
        dollarTag = match[0];
        i += dollarTag.length - 1;
        continue;
      }
    }
    if (char === ";") {
      const statement = sqlText.slice(start, i).trim();
      if (statement) statements.push(statement);
      start = i + 1;
    }
  }
  const tail = sqlText.slice(start).trim();
  if (tail) statements.push(tail);
  return statements;
}

async function applyMigrations(database) {
  await database("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  const appliedRows = await database("SELECT version FROM schema_migrations ORDER BY version");
  const applied = new Set(appliedRows.map((row) => row.version));
  const migrationDir = path.join(__dirname, "migrations");
  const files = fs.readdirSync(migrationDir)
    .filter((file) => /^\d{8}_.+\.sql$/.test(file))
    .sort();
  for (const file of files) {
    const version = file.replace(/\.sql$/, "");
    if (applied.has(version)) continue;
    const statements = splitSqlStatements(fs.readFileSync(path.join(migrationDir, file), "utf8"));
    for (const statement of statements) await database(statement);
    await database(`INSERT INTO schema_migrations (version) VALUES ('${version}')`);
    console.log(`[Axex] Applied database migration ${version} (${file})`);
  }
}

async function verifyDatabaseSchema(database = getSql()) {
  const rows = await database(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ANY(ARRAY[${REQUIRED_TABLES.map((table) => `'${table}'`).join(", ")}])`);
  const present = new Set(rows.map((row) => row.table_name));
  const missing = REQUIRED_TABLES.filter((table) => !present.has(table));
  if (missing.length) {
    const error = new Error("BOT_DATABASE_SCHEMA_INCOMPLETE");
    error.code = "BOT_DATABASE_SCHEMA_INCOMPLETE";
    throw error;
  }
  return true;
}

async function claimVerificationCallback(data) {
  return verificationCallbackStore.claim(data);
}

async function completeVerificationCallback(referenceId, claimId) {
  return verificationCallbackStore.complete(referenceId, claimId);
}

async function retryVerificationCallback(referenceId, claimId, error) {
  return verificationCallbackStore.retryable(referenceId, claimId, error);
}

async function completeVerificationCallbackAfterRoleRetry(referenceId) {
  return verificationCallbackStore.completeAfterRoleRetry(referenceId);
}

async function completeRoleUpdateRetriesForReference(referenceId) {
  try {
    await roleUpdateRetryStore.reconcileReference(referenceId);
    return true;
  } catch (error) {
    console.error(
      `Could not reconcile role update retries for reference ${referenceId}:`,
      error.message,
    );
    return false;
  }
}

async function initDB() {
  try {
    const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
    const database = getSql();
    for (const statement of splitSqlStatements(schema)) await database(statement);
    await applyMigrations(database);
    await verifyDatabaseSchema(database);
    await checkVerificationPolicySchema();
    await checkAxexAdminsSchema();
    console.log("NeonDB connected and schema initialized");
    return true;
  } catch (error) {
    console.error("Could not initialize NeonDB schema:", error.message);
    return false;
  }
}

async function checkAxexAdminsSchema(query = getSql(), logger = console) {
  try {
    const rows = await query`
      SELECT to_regclass('public.axex_admins') AS table_name
    `;
    axexAdminsSchemaReady = Boolean(rows[0]?.table_name);
    if (!axexAdminsSchemaReady) {
      logger.warn("[Axex] Migration 20261123_axex_admins.sql is pending; Axex administrator controls are disabled.");
    }
    return axexAdminsSchemaReady;
  } catch (_error) {
    axexAdminsSchemaReady = false;
    logger.warn("[Axex] Could not inspect the Axex administrator schema; administrator controls are disabled.");
    return false;
  }
}

function isAxexAdminsSchemaReady() {
  return axexAdminsSchemaReady;
}

function requireAxexAdminsSchema() {
  if (!axexAdminsSchemaReady) {
    const error = new Error("Axex administrator migration is not applied");
    error.code = "AXEX_ADMIN_SCHEMA_NOT_READY";
    throw error;
  }
}

async function hasAxexAdmin(guildId, userId) {
  if (!axexAdminsSchemaReady) return false;
  const rows = await getSql()`
    SELECT 1 FROM axex_admins WHERE guild_id = ${guildId} AND user_id = ${userId}
    LIMIT 1
  `;
  return Boolean(rows[0]);
}

async function listAxexAdmins(guildId) {
  requireAxexAdminsSchema();
  return getSql()`
    SELECT guild_id, user_id, added_by, created_at
    FROM axex_admins
    WHERE guild_id = ${guildId}
    ORDER BY created_at ASC, user_id ASC
  `;
}

async function addAxexAdmin(guildId, userId, addedBy) {
  requireAxexAdminsSchema();
  const rows = await getSql()`
    INSERT INTO axex_admins (guild_id, user_id, added_by)
    VALUES (${guildId}, ${userId}, ${addedBy})
    ON CONFLICT (guild_id, user_id) DO NOTHING
    RETURNING user_id
  `;
  return Boolean(rows[0]);
}

async function removeAxexAdmin(guildId, userId) {
  requireAxexAdminsSchema();
  const rows = await getSql()`
    DELETE FROM axex_admins
    WHERE guild_id = ${guildId} AND user_id = ${userId}
    RETURNING user_id
  `;
  return Boolean(rows[0]);
}

async function checkVerificationPolicySchema(query = getSql(), logger = console) {
  try {
    const rows = await query`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'guild_config'
        AND column_name IN ('max_attempts', 'cooldown_seconds', 'review_enabled',
          'cooldown_seconds_1', 'cooldown_seconds_2', 'review_timeout_hours',
          'network_fail_mode', 'auto_verify_enabled', 'vpn_action',
          'honeypot_action', 'honeypot_shadow', 'honeypot_sensitivity', 'new_account_days', 'new_account_action',
          'verification_timeout_minutes', 'verification_reminder_minutes',
          'raid_action', 'captcha_provider', 'orbit_difficulty')
    `;
    const present = new Set(rows.map((row) => row.column_name));
    const missing = VERIFICATION_POLICY_COLUMNS.filter((column) => !present.has(column));
    if (missing.length > 0) {
      logger.warn(
        `[Axex] Verification policy migration pending; using legacy defaults for missing columns: ${missing.join(", ")}`,
      );
      return false;
    }
    return true;
  } catch (_error) {
    logger.warn("[Axex] Could not inspect verification policy schema; using legacy defaults.");
    return false;
  }
}

async function getGuildConfig(guildId) {
  const cached = guildConfigCache.get(guildId);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  try {
    const rows =
      await getSql()`SELECT * FROM guild_config WHERE guild_id = ${guildId}`;
    const value = rows[0] || null;
    guildConfigCache.set(guildId, {
      value,
      expiresAt: Date.now() + GUILD_CONFIG_CACHE_MS,
    });
    return value;
  } catch (error) {
    console.error(
      `Could not load configuration for guild ${guildId}:`,
      error.message,
    );
    return null;
  }
}

async function saveGuildConfig(config) {
  try {
    await getSql()`
      INSERT INTO guild_config (
        guild_id, verify_channel_id, quarantine_channel_id,
        log_channel_id, verified_role_id, unverified_role_id,
        quarantined_role_id, member_role_ids, verify_timeout,
        min_account_age, raid_threshold, raid_age, raid_timing,
        honeypot_enabled, honeypot_shadow, honeypot_sensitivity, vpn_check_enabled, new_account_action,
        suspicious_action, webhook_url, setup_done,
        verification_timeout_minutes, verification_reminder_minutes
      ) VALUES (
        ${config.guildId}, ${config.verifyChannelId}, ${config.quarantineChannelId},
        ${config.logChannelId}, ${config.verifiedRoleId}, ${config.unverifiedRoleId},
        ${config.quarantinedRoleId}, ${config.memberRoleIds || []}, ${config.verifyTimeout ?? 60},
        ${config.minAccountAge ?? 7}, ${config.raidThreshold ?? 10}, ${config.raidAge ?? 30},
        ${config.raidTiming ?? 2500}, ${config.honeypot ?? true}, ${config.honeypotShadow ?? true}, ${config.honeypotSensitivity ?? "medium"}, ${config.vpnCheck ?? true},
        ${config.newAccountAction ?? "warn"}, ${config.suspiciousAction ?? "flag"},
        ${config.webhookUrl ?? null}, true,
        ${config.memberTimeoutMinutes ?? 0}, ${config.timeoutReminderMinutes ?? 30}
      )
      ON CONFLICT (guild_id) DO UPDATE SET
        verify_channel_id      = EXCLUDED.verify_channel_id,
        quarantine_channel_id  = EXCLUDED.quarantine_channel_id,
        log_channel_id         = EXCLUDED.log_channel_id,
        verified_role_id       = EXCLUDED.verified_role_id,
        unverified_role_id     = EXCLUDED.unverified_role_id,
        quarantined_role_id    = EXCLUDED.quarantined_role_id,
        member_role_ids        = EXCLUDED.member_role_ids,
        verify_timeout         = EXCLUDED.verify_timeout,
        min_account_age        = EXCLUDED.min_account_age,
        raid_threshold         = EXCLUDED.raid_threshold,
        raid_age               = EXCLUDED.raid_age,
        raid_timing            = EXCLUDED.raid_timing,
        honeypot_enabled       = EXCLUDED.honeypot_enabled,
        honeypot_shadow        = EXCLUDED.honeypot_shadow,
        vpn_check_enabled      = EXCLUDED.vpn_check_enabled,
        new_account_action     = EXCLUDED.new_account_action,
        suspicious_action      = EXCLUDED.suspicious_action,
        webhook_url            = EXCLUDED.webhook_url,
        verification_timeout_minutes = EXCLUDED.verification_timeout_minutes,
        verification_reminder_minutes = EXCLUDED.verification_reminder_minutes,
        setup_done             = true
    `;
    guildConfigCache.delete(config.guildId);
    return true;
  } catch (error) {
    console.error(
      `Could not save configuration for guild ${config.guildId}:`,
      error.message,
    );
    return false;
  }
}

async function savePanelMessageId(guildId, messageId) {
  try {
    await getSql()`
      UPDATE guild_config SET panel_message_id = ${messageId} WHERE guild_id = ${guildId}
    `;
    return true;
  } catch (error) {
    console.error(
      `Could not save verification panel for guild ${guildId}:`,
      error.message,
    );
    return false;
  }
}

async function getWebhookUrl(guildId) {
  try {
    const rows = await getSql()`
      SELECT webhook_url FROM guild_config WHERE guild_id = ${guildId}
    `;
    return rows[0]?.webhook_url || null;
  } catch (error) {
    console.error(
      `Could not fetch webhook URL for guild ${guildId}:`,
      error.message,
    );
    return null;
  }
}

async function saveMemberRoleIds(guildId, memberRoleIds) {
  try {
    await getSql()`
      INSERT INTO guild_config (guild_id, member_role_ids)
      VALUES (${guildId}, ${memberRoleIds})
      ON CONFLICT (guild_id) DO UPDATE SET
        member_role_ids = EXCLUDED.member_role_ids
    `;
    return true;
  } catch (error) {
    console.error(
      `Could not save member roles for guild ${guildId}:`,
      error.message,
    );
    return false;
  }
}

async function logQuarantine(
  guildId,
  userId,
  reason,
  clickMs,
  accountAge,
  referenceId = null,
) {
  try {
    await getSql()`
      INSERT INTO quarantine_log
        (reference_id, guild_id, user_id, reason, click_ms, account_age)
      VALUES
        (${referenceId}, ${guildId}, ${userId}, ${reason}, ${clickMs}, ${accountAge})
      ON CONFLICT (reference_id) WHERE reference_id IS NOT NULL DO NOTHING
    `;
    return true;
  } catch (error) {
    console.error(
      `Could not write security log for guild ${guildId}:`,
      error.message,
    );
    return false;
  }
}

async function logVerificationEvent(data) {
  const eventId =
    data.eventId || `EV-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;
  try {
    await getSql()`
      INSERT INTO verification_events
        (event_id, reference_id, guild_id, user_id, username, action, reason, click_ms, account_age, ip_flagged, raid_mode)
      VALUES
        (${eventId}, ${data.referenceId ?? null}, ${data.guildId}, ${data.userId}, ${data.username}, ${data.action},
         ${data.reason ?? null}, ${data.clickMs ?? null}, ${data.accountAge ?? null},
         ${Boolean(data.ipFlagged)}, ${Boolean(data.raidMode)})
    `;
    return { eventId };
  } catch (error) {
    console.error(
      `Could not write verification event for guild ${data.guildId}:`,
      error.message,
    );
    return { eventId, failed: true };
  }
}

async function getVerificationTimeline(
  guildId,
  referenceId = null,
  filters = {},
) {
  try {
    const rows = await getSql()`
      SELECT event_id, reference_id, guild_id, user_id, username, action, reason,
             click_ms, account_age, ip_flagged, raid_mode, created_at
      FROM verification_events
      WHERE guild_id = ${guildId}
        AND (${referenceId}::text IS NULL OR reference_id = ${referenceId})
        AND (${filters.userId ?? null}::text IS NULL OR user_id = ${filters.userId ?? null})
        AND (${filters.action ?? null}::text IS NULL OR action = ${filters.action ?? null})
      ORDER BY created_at DESC
      LIMIT ${Math.min(100, Math.max(1, Number(filters.limit) || 100))}
    `;
    return rows.reverse();
  } catch (error) {
    console.error(
      `Could not load verification timeline for guild ${guildId}:`,
      error.message,
    );
    throw error;
  }
}

async function createRoleUpdateRetry(data) {
  try {
    const rows = await getSql()`
      INSERT INTO role_update_retries
        (guild_id, user_id, reference_id, target_role_id, remove_role_id, last_error)
      VALUES
        (${data.guildId}, ${data.userId}, ${data.referenceId ?? null}, ${data.targetRoleId},
         ${data.removeRoleId ?? null}, ${String(data.error || "Role update failed").slice(0, 500)})
      RETURNING id
    `;
    return rows[0]?.id ?? null;
  } catch (error) {
    console.error(
      `Could not queue role update for guild ${data.guildId}:`,
      error.message,
    );
    return null;
  }
}

async function getPendingRoleUpdateRetries(limit = 25) {
  return roleUpdateRetryStore.claim(limit);
}

async function completeRoleUpdateRetry(id, claimToken, referenceId = null) {
  return roleUpdateRetryStore.complete(id, claimToken, referenceId);
}

async function failRoleUpdateRetry(id, claimToken, error, attemptCount) {
  return roleUpdateRetryStore.fail(id, claimToken, error, attemptCount);
}

async function insertHoneypotEvent(data) {
  try {
    const rows = await getSql()`
      INSERT INTO honeypot_events
        (guild_id, user_id, case_id, reference_id, score, band, sensitivity, shadow, action_taken, would_have_acted, reason_codes)
      VALUES
        (${data.guildId}, ${data.userId}, ${data.caseId || null}, ${data.referenceId}, ${Number(data.score) || 0}, ${data.band}, ${data.sensitivity || "medium"}, ${data.shadow !== false}, ${data.actionTaken || "none"},
         ${data.wouldHaveActed || null}, ${Array.isArray(data.reasonCodes) ? data.reasonCodes.slice(0, 8) : []})
      ON CONFLICT (reference_id) DO NOTHING
      RETURNING id, guild_id, user_id, reference_id, band, action_taken, would_have_acted, reason_codes, created_at, released_at, appealed_at
    `;
    if (rows[0]) return rows[0];
    const existing = await getSql()`SELECT * FROM honeypot_events WHERE reference_id = ${data.referenceId} LIMIT 1`;
    return existing[0] || null;
  } catch (error) {
    console.error(`Could not write honeypot event for ${data.guildId}/${data.userId}:`, error.message);
    return null;
  }
}

async function updateHoneypotEvent(referenceId, updates = {}) {
  try {
    const rows = await getSql()`
      UPDATE honeypot_events
      SET action_taken = COALESCE(${updates.actionTaken ?? null}, action_taken),
          would_have_acted = COALESCE(${updates.wouldHaveActed ?? null}, would_have_acted)
      WHERE reference_id = ${referenceId}
      RETURNING *
    `;
    return rows[0] || null;
  } catch (error) {
    console.error(`Could not update honeypot event ${referenceId}:`, error.message);
    return null;
  }
}

async function getHoneypotEvent(eventId) {
  const rows = await getSql()`SELECT * FROM honeypot_events WHERE id = ${eventId} LIMIT 1`;
  return rows[0] || null;
}

async function markHoneypotEventReleased(eventId, moderatorId, note = null) {
  const rows = await getSql()`
    UPDATE honeypot_events SET released_at = COALESCE(released_at, NOW()), released_by = COALESCE(released_by, ${moderatorId || null})
    WHERE id = ${eventId} AND released_at IS NULL
    RETURNING *
  `;
  return rows[0] || null;
}

async function markHoneypotEventAppealed(eventId) {
  const rows = await getSql()`
    UPDATE honeypot_events SET appealed_at = COALESCE(appealed_at, NOW())
    WHERE id = ${eventId} AND appealed_at IS NULL AND released_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM honeypot_events prior
        WHERE prior.guild_id = honeypot_events.guild_id AND prior.user_id = honeypot_events.user_id
          AND prior.appealed_at IS NOT NULL AND prior.appealed_at >= NOW() - INTERVAL '24 hours'
      )
    RETURNING *
  `;
  return rows[0] || null;
}

async function getHoneypotStats(guildId, sinceDays = 30) {
  const rows = await getSql()`
    SELECT COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE band = 'flag')::int AS flagged,
      COUNT(*) FILTER (WHERE band = 'act')::int AS acted,
      COUNT(*) FILTER (WHERE shadow = TRUE)::int AS shadowed,
      COUNT(*) FILTER (WHERE released_at IS NOT NULL)::int AS released,
      COUNT(*) FILTER (WHERE appealed_at IS NOT NULL)::int AS appealed
    FROM honeypot_events
    WHERE guild_id = ${guildId} AND created_at >= NOW() - ${Math.max(1, Number(sinceDays) || 30)} * INTERVAL '1 day'
  `;
  const reasons = await getSql()`
    SELECT reason, COUNT(*)::int AS count FROM (SELECT unnest(reason_codes) AS reason FROM honeypot_events WHERE guild_id = ${guildId} AND created_at >= NOW() - ${Math.max(1, Number(sinceDays) || 30)} * INTERVAL '1 day') reasons
    GROUP BY reason ORDER BY count DESC, reason ASC LIMIT 3
  `;
  return { ...(rows[0] || { total: 0, flagged: 0, acted: 0, shadowed: 0, released: 0, appealed: 0 }), topReasons: reasons };
}

async function getRecentHoneypotEvents(guildId, limit = 10) {
  return getSql()`
    SELECT * FROM honeypot_events WHERE guild_id = ${guildId}
    ORDER BY created_at DESC LIMIT ${Math.min(50, Math.max(1, Number(limit) || 10))}
  `;
}

async function cleanupHoneypotEvents(days = 90) {
  const rows = await getSql()`
    DELETE FROM honeypot_events WHERE created_at < NOW() - ${Math.max(1, Number(days) || 90)} * INTERVAL '1 day'
    RETURNING id
  `;
  return rows.length;
}

async function createQuarantineCase(data) {
  try {
    const existing = await getSql()`
      SELECT id FROM quarantine_cases
      WHERE guild_id = ${data.guildId} AND user_id = ${data.userId} AND status = 'active'
      ORDER BY created_at DESC LIMIT 1
    `;
    if (existing[0]?.id) {
      await getSql()`
        UPDATE quarantine_cases SET reason = ${data.reason}, reference_id = ${data.referenceId ?? null},
          click_ms = ${data.clickMs ?? null}, account_age = ${data.accountAge ?? null}, updated_at = NOW()
        WHERE id = ${existing[0].id}
      `;
      return existing[0].id;
    }
    const rows = await getSql()`
      INSERT INTO quarantine_cases
        (guild_id, user_id, username, reference_id, reason, click_ms, account_age)
      VALUES
        (${data.guildId}, ${data.userId}, ${data.username}, ${data.referenceId ?? null}, ${data.reason},
         ${data.clickMs ?? null}, ${data.accountAge ?? null})
      RETURNING id
    `;
    return rows[0]?.id ?? null;
  } catch (error) {
    console.error(
      `Could not create quarantine case for ${data.guildId}/${data.userId}:`,
      error.message,
    );
    return null;
  }
}

async function getQuarantineCases(guildId, status = "active") {
  try {
    return await getSql()`
      SELECT * FROM quarantine_cases
      WHERE guild_id = ${guildId} AND status = ${status}
      ORDER BY created_at DESC LIMIT 100
    `;
  } catch (error) {
    console.error(
      `Could not load quarantine cases for guild ${guildId}:`,
      error.message,
    );
    return [];
  }
}

async function getQuarantineCase(guildId, userId) {
  try {
    const rows = await getSql()`
      SELECT * FROM quarantine_cases
      WHERE guild_id = ${guildId} AND user_id = ${userId} AND status = 'active'
      ORDER BY created_at DESC LIMIT 1
    `;
    return rows[0] || null;
  } catch (error) {
    console.error(
      `Could not load quarantine case for ${guildId}/${userId}:`,
      error.message,
    );
    return null;
  }
}

async function resolveQuarantineCase(
  id,
  moderatorId,
  status = "released",
  note = null,
) {
  try {
    await getSql()`
      UPDATE quarantine_cases
      SET status = ${status}, moderator_id = ${moderatorId}, moderator_note = ${note}, updated_at = NOW()
      WHERE id = ${id}
    `;
    return true;
  } catch (error) {
    console.error(`Could not resolve quarantine case ${id}:`, error.message);
    return false;
  }
}

function defaultGuildState() {
  return { raid_mode: false, event_mode: false, event_mode_ends: null };
}

async function getGuildState(guildId) {
  try {
    const rows =
      await getSql()`SELECT * FROM guild_state WHERE guild_id = ${guildId}`;
    return rows[0] || defaultGuildState();
  } catch (error) {
    console.error(`Could not load state for guild ${guildId}:`, error.message);
    return defaultGuildState();
  }
}

async function setGuildState(guildId, updates) {
  try {
    const current = await getGuildState(guildId);
    const raidMode = updates.raidMode ?? current.raid_mode ?? false;
    const eventMode = updates.eventMode ?? current.event_mode ?? false;
    const eventModeEnds = Object.hasOwn(updates, "eventModeEnds")
      ? updates.eventModeEnds
      : (current.event_mode_ends ?? null);
    await getSql()`
      INSERT INTO guild_state (guild_id, raid_mode, event_mode, event_mode_ends, updated_at)
      VALUES (${guildId}, ${raidMode}, ${eventMode}, ${eventModeEnds}, NOW())
      ON CONFLICT (guild_id) DO UPDATE SET
        raid_mode = EXCLUDED.raid_mode,
        event_mode = EXCLUDED.event_mode,
        event_mode_ends = EXCLUDED.event_mode_ends,
        updated_at = NOW()
    `;
    return {
      raid_mode: raidMode,
      event_mode: eventMode,
      event_mode_ends: eventModeEnds,
    };
  } catch (error) {
    console.error(`Could not save state for guild ${guildId}:`, error.message);
    return null;
  }
}

async function addIgnoredChannel(guildId, channelId, addedBy) {
  const rows = await getSql()`
    INSERT INTO guild_ignored_channels (guild_id, channel_id, added_by)
    VALUES (${guildId}, ${channelId}, ${addedBy})
    ON CONFLICT (guild_id, channel_id) DO NOTHING
    RETURNING channel_id
  `;
  return Boolean(rows[0]);
}

async function removeIgnoredChannel(guildId, channelId) {
  const rows = await getSql()`
    DELETE FROM guild_ignored_channels
    WHERE guild_id = ${guildId} AND channel_id = ${channelId}
    RETURNING channel_id
  `;
  return Boolean(rows[0]);
}

async function listIgnoredChannels(guildId) {
  return getSql()`
    SELECT guild_id, channel_id, added_by, created_at
    FROM guild_ignored_channels
    WHERE guild_id = ${guildId}
    ORDER BY created_at ASC, channel_id ASC
  `;
}

async function isIgnoredChannel(guildId, channelId) {
  const rows = await getSql()`
    SELECT 1 FROM guild_ignored_channels
    WHERE guild_id = ${guildId} AND channel_id = ${channelId}
    LIMIT 1
  `;
  return Boolean(rows[0]);
}

module.exports = {
  getSql,
  initDB,
  checkVerificationPolicySchema,
  checkAxexAdminsSchema,
  isAxexAdminsSchemaReady,
  hasAxexAdmin,
  listAxexAdmins,
  addAxexAdmin,
  removeAxexAdmin,
  caseStore,
  getGuildConfig,
  saveGuildConfig,
  saveMemberRoleIds,
  savePanelMessageId,
  getWebhookUrl,
  logQuarantine,
  logVerificationEvent,
  claimVerificationCallback,
  completeVerificationCallback,
  retryVerificationCallback,
  completeVerificationCallbackAfterRoleRetry,
  completeRoleUpdateRetriesForReference,
  getVerificationTimeline,
  createRoleUpdateRetry,
  getPendingRoleUpdateRetries,
  completeRoleUpdateRetry,
  failRoleUpdateRetry,
  createQuarantineCase,
  insertHoneypotEvent,
  updateHoneypotEvent,
  getHoneypotEvent,
  markHoneypotEventReleased,
  markHoneypotEventAppealed,
  getHoneypotStats,
  getRecentHoneypotEvents,
  cleanupHoneypotEvents,
  getQuarantineCases,
  getQuarantineCase,
  resolveQuarantineCase,
  getGuildState,
  setGuildState,
  addIgnoredChannel,
  removeIgnoredChannel,
  listIgnoredChannels,
  isIgnoredChannel,
  botVerificationStore,
  splitSqlStatements,
  applyMigrations,
  verifyDatabaseSchema,
};
