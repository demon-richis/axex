const test = require("node:test");
const assert = require("node:assert/strict");
const health = require("../src/utils/dbHealth");
const { execute, commands } = require("../src/interactions/commandHandler");
const buttonHandler = require("../src/interactions/buttonHandler");

test.afterEach(() => health.resetDbHealth());

test("commands get the unavailable embed during quota backoff and execute normally when healthy", async () => {
  const previous = commands.ping.execute;
  let runs = 0;
  commands.ping.execute = async () => { runs += 1; };
  const makeInteraction = () => ({
    commandName: "ping",
    isChatInputCommand: () => true,
    replies: [],
    async reply(payload) { this.replies.push(payload); },
  });
  try {
    health.noteDbError({ status: 402 });
    const unavailable = makeInteraction();
    await execute(unavailable);
    assert.equal(unavailable.replies.length, 1);
    assert.match(unavailable.replies[0].embeds[0].data.description, /database is temporarily unavailable/i);
    assert.equal(runs, 0);

    const button = {
      customId: "unknown-action",
      deferred: false,
      replied: false,
      replies: [],
      isStringSelectMenu: () => true,
      isButton: () => false,
      async reply(payload) { this.replies.push(payload); this.replied = true; },
    };
    await buttonHandler.execute(button);
    assert.equal(button.replies.length, 1);
    assert.match(button.replies[0].embeds[0].data.description, /database is temporarily unavailable/i);

    health.resetDbHealth();
    const healthy = makeInteraction();
    await execute(healthy);
    assert.equal(runs, 1);
    assert.equal(healthy.replies.length, 0);
  } finally {
    commands.ping.execute = previous;
  }
});
