const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

function tableDefinition(sql, tableName) {
  const escaped = tableName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = sql.match(new RegExp(
    `CREATE TABLE IF NOT EXISTS\\s+${escaped}\\s*\\(([\\s\\S]*?)\\n\\);`,
    "i",
  ));
  assert.ok(match, `CREATE TABLE definition for ${tableName} exists`);
  return match[1];
}

function columnTypes(definition) {
  const columns = new Map();
  for (const line of definition.split("\n")) {
    const match = line.match(/^\\s*([a-z_][a-z0-9_]*)\\s+(BIGSERIAL|SERIAL|TEXT\\[\\]|TEXT|INTEGER|BOOLEAN|TIMESTAMPTZ|JSONB)\\b/i);
    if (match) columns.set(match[1], match[2].toUpperCase());
  }
  return columns;
}

function honeypotSchema() {
  const schema = read("src/db/schema.sql");
  return columnTypes(tableDefinition(schema, "honeypot_events"));
}

test("honeypot_events schema and migration declare the same columns and types", () => {
  const schemaColumns = honeypotSchema();
  const migration = read("src/db/migrations/20261221_honeypot_events.sql");
  const migrationColumns = columnTypes(tableDefinition(migration, "honeypot_events"));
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
    assert.match(read("src/db/schema.sql"), new RegExp(`CREATE INDEX IF NOT EXISTS ${indexName}\\b`));
    assert.match(migration, new RegExp(`CREATE INDEX IF NOT EXISTS ${indexName}\\b`));
  }
});

test("schema matches the ignored-channel and honeypot guild-config migration columns", () => {
  const schema = read("src/db/schema.sql");
  const ignoredMigration = read("src/db/migrations/20261217_ignored_channels.sql");
  assert.deepEqual(
    [...columnTypes(tableDefinition(schema, "guild_ignored_channels"))],
    [...columnTypes(tableDefinition(ignoredMigration, "guild_ignored_channels"))],
  );

  const guildConfig = tableDefinition(schema, "guild_config");
  for (const [name, type, defaultValue] of [
    ["honeypot_shadow", "BOOLEAN", "TRUE"],
    ["honeypot_sensitivity", "TEXT", "'medium'"],
  ]) {
    assert.match(guildConfig, new RegExp(`\\b${name}\\s+${type}\\s+DEFAULT\\s+${defaultValue.replace(/[.*+?^${}()|[\]\\]/g, "\\\\$&")}\\b`, "i"));
    const migrationPath = name === "honeypot_shadow"
      ? "src/db/migrations/20261219_honeypot_shadow.sql"
      : "src/db/migrations/20261220_honeypot_sensitivity.sql";
    const migration = read(migrationPath);
    assert.match(migration, new RegExp(`ADD COLUMN IF NOT EXISTS ${name} ${type} DEFAULT ${defaultValue.replace(/[.*+?^${}()|[\]\\]/g, "\\\\$&")}`, "i"));
  }
});

test("every honeypot_events column referenced by client queries exists in schema.sql", () => {
  const client = read("src/db/client.js");
  const sqlTemplates = [...client.matchAll(/`([\\s\\S]*?)`/g)]
    .map((match) => match[1])
    .filter((sql) => /\\bhoneypot_events\\b/i.test(sql))
    .join("\n");
  assert.ok(sqlTemplates.length, "honeypot_events SQL queries are present");

  const candidateColumns = [
    "id", "guild_id", "user_id", "case_id", "reference_id", "score", "band",
    "sensitivity", "shadow", "action_taken", "would_have_acted", "reason_codes",
    "released_by", "created_at", "released_at", "appealed_at",
  ];
  const schemaColumns = honeypotSchema();
  const referenced = candidateColumns.filter((column) =>
    new RegExp(`\\b${column}\\b`, "i").test(sqlTemplates),
  );
  assert.ok(referenced.length);
  for (const column of referenced) {
    assert.ok(schemaColumns.has(column), `client.js references missing honeypot_events.${column}`);
  }
  assert.match(sqlTemplates, /reason_codes/i);
  assert.match(sqlTemplates, /appealed_at/i);
});

test("honeypot repair migration is guarded, repeatable, and preserves legacy columns", () => {
  const repair = read("src/db/migrations/20261222_honeypot_events_repair.sql");
  assert.match(repair, /ADD COLUMN IF NOT EXISTS reason_codes TEXT\[\]/i);
  assert.match(repair, /ADD COLUMN IF NOT EXISTS appealed_at TIMESTAMPTZ/i);
  assert.match(repair, /column_name = 'appeal_at'/i);
  assert.match(repair, /column_name = 'reasons'/i);
  assert.match(repair, /jsonb_typeof\(reasons\) = 'array'/i);
  assert.doesNotMatch(repair, /\\bDROP\\s+COLUMN\\b/i);
});
