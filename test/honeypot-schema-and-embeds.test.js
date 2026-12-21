const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { EmbedBuilder } = require("discord.js");

const root = path.join(__dirname, "..");

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

function tableDefinition(sql, tableName) {
  const match = sql.match(new RegExp(
    "CREATE TABLE IF NOT EXISTS\\s+" + tableName + "\\s*\\(([\\s\\S]*?)\\n\\);",
    "i",
  ));
  assert.ok(match, "CREATE TABLE definition for " + tableName + " exists");
  return match[1];
}

function columnTypes(definition) {
  const columns = new Map();
  for (const line of definition.split("\n")) {
    const match = line.match(/^\s*([a-z_][a-z0-9_]*)\s+(BIGSERIAL|SERIAL|TEXT\[\]|TEXT|INTEGER|BOOLEAN|TIMESTAMPTZ|JSONB)(?=\s|$)/i);
    if (match) columns.set(match[1], match[2].toUpperCase());
  }
  return columns;
}

function honeypotSchema() {
  return columnTypes(tableDefinition(read("src/db/schema.sql"), "honeypot_events"));
}

test("honeypot_events schema and migration declare the same columns and types", () => {
  const schema = read("src/db/schema.sql");
  const schemaColumns = honeypotSchema();
  const migration = read("src/db/migrations/20261221_honeypot_events.sql");
  const migrationColumns = columnTypes(tableDefinition(migration, "honeypot_events"));

  assert.equal(
    tableDefinition(schema, "honeypot_events"),
    tableDefinition(migration, "honeypot_events"),
    "table columns and CHECK constraints stay aligned",
  );
  const indexStatements = (sql) => {
    const lines = sql.split("\n");
    return lines.map((line, index) =>
      line.startsWith("CREATE INDEX IF NOT EXISTS honeypot_events_")
        ? line.trim() + " " + (lines[index + 1] || "").trim()
        : null,
    ).filter(Boolean);
  };
  assert.deepEqual(indexStatements(schema), indexStatements(migration));
  assert.deepEqual([...schemaColumns], [...migrationColumns]);
  assert.equal(schemaColumns.get("reason_codes"), "TEXT[]");
  assert.equal(schemaColumns.get("appealed_at"), "TIMESTAMPTZ");
  assert.equal(schemaColumns.has("reasons"), false);
  assert.equal(schemaColumns.has("appeal_at"), false);

  for (const indexName of [
    "honeypot_events_guild_created_idx",
    "honeypot_events_cleanup_idx",
    "honeypot_events_user_idx",
  ]) {
    assert.match(schema, new RegExp("CREATE INDEX IF NOT EXISTS " + indexName + "\\b"));
    assert.match(migration, new RegExp("CREATE INDEX IF NOT EXISTS " + indexName + "\\b"));
  }
});

test("schema matches ignored-channel and honeypot guild-config migration columns", () => {
  const schema = read("src/db/schema.sql");
  const ignoredMigration = read("src/db/migrations/20261217_ignored_channels.sql");
  assert.deepEqual(
    [...columnTypes(tableDefinition(schema, "guild_ignored_channels"))],
    [...columnTypes(tableDefinition(ignoredMigration, "guild_ignored_channels"))],
  );

  const guildConfig = tableDefinition(schema, "guild_config");
  assert.match(schema, /ALTER TABLE guild_config\s+ADD COLUMN IF NOT EXISTS honeypot_shadow BOOLEAN DEFAULT TRUE;/i);
  assert.match(schema, /ALTER TABLE guild_config\s+ALTER COLUMN honeypot_shadow SET DEFAULT TRUE;/i);
  assert.match(schema, /UPDATE guild_config\s+SET honeypot_shadow = TRUE WHERE honeypot_shadow IS NULL;/i);
  assert.match(schema, /ALTER TABLE guild_config\s+ADD COLUMN IF NOT EXISTS honeypot_sensitivity TEXT DEFAULT 'medium';/i);
  assert.match(schema, /UPDATE guild_config\s+SET honeypot_sensitivity = 'medium'\s+WHERE honeypot_sensitivity IS NULL OR honeypot_sensitivity NOT IN \('low', 'medium', 'high'\);/i);
  assert.match(schema, /ALTER TABLE guild_config\s+ALTER COLUMN honeypot_sensitivity SET DEFAULT 'medium';/i);
  for (const [name, type, defaultValue, migrationPath] of [
    ["honeypot_shadow", "BOOLEAN", "TRUE", "src/db/migrations/20261219_honeypot_shadow.sql"],
    ["honeypot_sensitivity", "TEXT", "'medium'", "src/db/migrations/20261220_honeypot_sensitivity.sql"],
  ]) {
    assert.match(
      guildConfig,
      new RegExp("\\b" + name + "\\s+" + type + "\\s+DEFAULT\\s+" + defaultValue + "(?=\\s|,)", "i"),
    );
    const migration = read(migrationPath);
    assert.match(
      migration,
      new RegExp("ADD COLUMN IF NOT EXISTS " + name + "\\s+" + type + "\\s+DEFAULT\\s+" + defaultValue, "i"),
    );
  }
});

test("every honeypot_events column referenced in client queries exists in schema.sql", () => {
  const client = read("src/db/client.js");
  const tick = String.fromCharCode(96);
  const sqlTemplates = [...client.matchAll(new RegExp(tick + "([\\s\\S]*?)" + tick, "g"))]
    .map((match) => match[1])
    .filter((sql) => /\bhoneypot_events\b/i.test(sql))
    .join("\n");
  assert.ok(sqlTemplates.length, "honeypot_events SQL queries are present");

  const candidates = [
    "id", "guild_id", "user_id", "case_id", "reference_id", "score", "band",
    "sensitivity", "shadow", "action_taken", "would_have_acted", "reason_codes",
    "released_by", "created_at", "released_at", "appealed_at",
  ];
  const schemaColumns = honeypotSchema();
  const referenced = candidates.filter((column) =>
    new RegExp("\\b" + column + "\\b", "i").test(sqlTemplates),
  );
  assert.ok(referenced.length);
  for (const column of referenced) {
    assert.ok(schemaColumns.has(column), "client.js references missing honeypot_events." + column);
  }
  assert.match(sqlTemplates, /reason_codes/i);
  assert.match(sqlTemplates, /appealed_at/i);
});

test("repair migration is idempotent and preserves legacy columns", () => {
  const repair = read("src/db/migrations/20261222_honeypot_events_repair.sql");
  assert.match(repair, /ADD COLUMN IF NOT EXISTS reason_codes TEXT\[\]/i);
  assert.match(repair, /ADD COLUMN IF NOT EXISTS appealed_at TIMESTAMPTZ/i);
  assert.match(repair, /column_name = 'appeal_at'/i);
  assert.match(repair, /column_name = 'reasons'/i);
  assert.match(repair, /jsonb_typeof\(reasons\) = 'array'/i);
  assert.doesNotMatch(repair, /\bDROP\s+COLUMN\b/i);
});

const honeypotMessages = require("../src/config/messages/honeypot");
const setupMessages = require("../src/config/messages/setup");
const systemMessages = require("../src/config/messages/system");

test("honeypot, setup and prefix message helpers return embeds", () => {
  const helpers = [
    honeypotMessages.usage(),
    honeypotMessages.appealUnavailable(),
    honeypotMessages.appealLimitReached(),
    honeypotMessages.appealSent(),
    honeypotMessages.appealNotice({ id: 9, user_id: "user-1", reason_codes: ["trap_button_click"] }),
    honeypotMessages.actionPermissionDenied(),
    honeypotMessages.eventUnavailable(),
    honeypotMessages.kept(),
    honeypotMessages.releaseResult({ portalReset: false }),
    honeypotMessages.unverifiedRoleMissing(),
    honeypotMessages.unverifiedRoleAssignFailed(),
    honeypotMessages.quarantinedRoleRemoveFailed(),
    setupMessages.newChannelPrompt({ id: "channel-1", type: 0 }),
    setupMessages.reminderTimingInvalid(),
    setupMessages.channelPromptError(new Error("internal detail")),
    systemMessages.axexNotConfigured(),
    systemMessages.axexRepairUsage(),
    systemMessages.prefixCommandError(),
    systemMessages.prefixCommandError({ code: "42703" }),
  ];
  for (const helper of helpers) assert.ok(helper instanceof EmbedBuilder);

  const databaseError = systemMessages.prefixCommandError({ code: "42703" }).data.description;
  assert.match(databaseError, /database schema is not up to date/i);
  assert.doesNotMatch(databaseError, /42703/);
});

test("honeypot, ignore, repair and prefix paths do not use plain reply content", () => {
  const prefix = read("src/prefix/handler.js");
  assert.doesNotMatch(prefix, /message\.reply\(\s*["']/);
  assert.doesNotMatch(prefix, /\bcontent\s*:/);
  assert.doesNotMatch(prefix, /\bcontent\s*:/);

  const setupCommand = read("src/commands/setup.js");
  const repairCommand = read("src/commands/axex.js");
  assert.doesNotMatch(setupCommand, /\bcontent\s*:/);
  assert.doesNotMatch(repairCommand, /\bcontent\s*:/);

  const buttonHandler = read("src/interactions/buttonHandler.js");
  const start = buttonHandler.indexOf("async function handleHoneypotAppeal");
  const end = buttonHandler.indexOf("async function execute", start);
  assert.ok(start >= 0 && end > start);
  const honeypotPaths = buttonHandler.slice(start, end);
  assert.doesNotMatch(honeypotPaths, /\bcontent\s*:/);
  assert.doesNotMatch(honeypotPaths, /interaction\.editReply\(\s*["']/);

  const channelPrompt = read("src/events/channelSetupPrompt.js");
  assert.match(channelPrompt, /embeds\.setup\.newChannelPrompt\(channel\)/);
  assert.doesNotMatch(channelPrompt, /new EmbedBuilder/);

  const entrypoint = read("index.js");
  assert.match(entrypoint, /prefixCommandError\(error\)/);
  assert.match(entrypoint, /error\?\.code/);

  const entrypoint = read("index.js");
  assert.match(entrypoint, /prefixCommandError\(error\)/);
  assert.match(entrypoint, /error\?\.code/);
});
