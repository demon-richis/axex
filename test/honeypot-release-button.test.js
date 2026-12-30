const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const { EmbedBuilder } = require("discord.js");

const originalFetch = global.fetch;
const originalWebsiteUrl = process.env.WEBSITE_URL;
const originalBotToPortalKey = process.env.BOT_TO_PORTAL_KEY;
process.env.WEBSITE_URL = "https://portal.invalid";
process.env.BOT_TO_PORTAL_KEY = "unit-test-key-not-a-secret";

const state = {
  event: { id: 7, guild_id: "guild-1", user_id: "user-1", released_at: null },
  config: { unverified_role_id: "unverified-role", quarantined_role_id: "quarantine-role", member_role_ids: ["member-role"] },
  admins: new Set(["guild-1:moderator-1"]),
  released: [],
};
const dbPath = require.resolve("../src/db/client");
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    botVerificationStore: {},
    addIgnoredChannel() {},
    async getHoneypotEvent() { return state.event; },
    async getGuildConfig() { return state.config; },
    async markHoneypotEventReleased(...args) { state.released.push(args); return state.event; },
    async hasAxexAdmin(guildId, userId) { return state.admins.has(`${guildId}:${userId}`); },
    isAxexAdminsSchemaReady() { return true; },
  },
  children: [],
  paths: Module._nodeModulePaths(path.dirname(dbPath)),
};

const { execute } = require("../src/interactions/buttonHandler");

function makeInteraction(options = {}) {
  const edits = [];
  const roleChanges = [];
  const member = options.member === null ? null : {
    id: "user-1",
    roles: {
      async add(role, reason) {
        roleChanges.push(["add", role, reason]);
        if (options.addError) throw new Error(options.addError);
      },
      async remove(role, reason) {
        roleChanges.push(["remove", role, reason]);
        if (options.removeError) throw new Error(options.removeError);
      },
    },
  };
  const message = {
    embeds: [new EmbedBuilder().setDescription("Original honeypot log")],
    components: [{ components: [{ disabled: false }] }],
    async edit(payload) { edits.push(payload); return this; },
  };
  const interaction = {
    customId: options.customId || "axex_hp_release_7",
    guild: {
      id: "guild-1",
      ownerId: "owner-1",
      members: { async fetch() { if (member === null) throw new Error("left"); return member; } },
    },
    user: { id: "moderator-1" },
    message,
    isButton() { return true; },
    isStringSelectMenu() { return false; },
    async deferReply() {},
    async editReply(payload) { edits.push({ interactionReply: payload }); },
    async reply(payload) { edits.push({ interactionReply: payload }); },
  };
  return { interaction, edits, roleChanges };
}

function replyDescription(edits) {
  const payload = edits.map((edit) => edit.interactionReply).find(Boolean);
  const embed = payload?.embeds?.[0];
  return embed?.toJSON?.().description || embed?.data?.description || "";
}

function reset(options = {}) {
  state.event = { id: 7, guild_id: "guild-1", user_id: "user-1", released_at: null };
  state.config = { unverified_role_id: "unverified-role", quarantined_role_id: "quarantine-role", member_role_ids: ["member-role"] };
  state.admins = new Set(["guild-1:moderator-1"]);
  state.released.length = 0;
  return makeInteraction(options);
}

test("Release assigns only Unverified, then removes Quarantined, never member roles", async () => {
  const requests = [];
  global.fetch = async (url) => { requests.push(String(url)); return new Response("{}", { status: 200 }); };
  const { interaction, roleChanges, edits } = reset();
  await execute(interaction);
  assert.deepEqual(roleChanges.map(([action, role]) => [action, role]), [["add", "unverified-role"], ["remove", "quarantine-role"]]);
  assert.equal(requests[0], "https://portal.invalid/api/bot/honeypot-release");
  assert.equal(state.released.length, 1);
  assert.match(replyDescription(edits), /must verify again/);
  assert.ok(edits.filter((edit) => edit.interactionReply).every((edit) => Array.isArray(edit.interactionReply.embeds)));
  const embedEdit = edits.find((edit) => edit.embeds);
  const description = embedEdit.embeds[0].toJSON().description;
  assert.match(description, /\*\*Quarantined removed:\*\* Yes/);
  assert.match(description, /\*\*Unverified assigned:\*\* Yes/);
  assert.match(description, /\*\*Portal reset:\*\* OK/);
  assert.doesNotMatch(description, /Previous roles are not restored/);
});

test("missing Unverified leaves Quarantined in place and keeps the event active", async () => {
  const { interaction, roleChanges, edits } = reset();
  state.config.unverified_role_id = null;
  await execute(interaction);
  assert.deepEqual(roleChanges, []);
  assert.deepEqual(state.released, []);
  assert.match(replyDescription(edits), /Unverified role is not configured/);
});

test("Unverified assignment failure leaves Quarantined in place and keeps the event active", async () => {
  const { interaction, roleChanges, edits } = reset({ addError: "missing permission" });
  await execute(interaction);
  assert.deepEqual(roleChanges.map(([action, role]) => [action, role]), [["add", "unverified-role"]]);
  assert.deepEqual(state.released, []);
  assert.match(replyDescription(edits), /could not assign the Unverified role/);
});

test("portal reset failure still releases Discord quarantine and warns in the log", async () => {
  global.fetch = async () => new Response("{}", { status: 503 });
  const { interaction, roleChanges, edits } = reset();
  await execute(interaction);
  assert.deepEqual(roleChanges.map(([action, role]) => [action, role]), [["add", "unverified-role"], ["remove", "quarantine-role"]]);
  assert.equal(state.released.length, 1);
  const embedEdit = edits.find((edit) => edit.embeds);
  assert.match(embedEdit.embeds[0].toJSON().description, /\*\*Portal reset:\*\* FAILED/);
  assert.match(replyDescription(edits), /Portal reset failed/);
});

test("a departed user is marked released without Discord role work", async () => {
  global.fetch = async () => new Response("{}", { status: 200 });
  const { interaction, edits, roleChanges } = reset({ member: null });
  await execute(interaction);
  assert.deepEqual(roleChanges, []);
  assert.equal(state.released.length, 1);
  const embedEdit = edits.find((edit) => edit.embeds);
  const description = embedEdit.embeds[0].toJSON().description;
  assert.match(description, /\*\*Quarantined removed:\*\* N\/A \(user left the server\)/);
  assert.match(description, /\*\*Unverified assigned:\*\* N\/A \(user left the server\)/);
  assert.doesNotMatch(description, /\*\*Quarantined removed:\*\* Yes/);
  assert.doesNotMatch(description, /\*\*Unverified assigned:\*\* Yes/);
  assert.match(replyDescription(edits), /left the server/);
});

test("appeal-generated Release uses the same safe handler", async () => {
  global.fetch = async () => new Response("{}", { status: 200 });
  const { interaction, roleChanges } = reset({ customId: "axex_hp_release_7" });
  await execute(interaction);
  assert.deepEqual(roleChanges.map(([action, role]) => [action, role]), [["add", "unverified-role"], ["remove", "quarantine-role"]]);
  assert.equal(state.released.length, 1);
});

test("non-admin cannot release", async () => {
  const { interaction, edits, roleChanges } = reset();
  state.admins.clear();
  await execute(interaction);
  assert.deepEqual(roleChanges, []);
  assert.match(replyDescription(edits), /Only the server owner or an Axex administrator/);
});

test.after(() => {
  global.fetch = originalFetch;
  if (originalWebsiteUrl === undefined) delete process.env.WEBSITE_URL;
  else process.env.WEBSITE_URL = originalWebsiteUrl;
  if (originalBotToPortalKey === undefined) delete process.env.BOT_TO_PORTAL_KEY;
  else process.env.BOT_TO_PORTAL_KEY = originalBotToPortalKey;
});
