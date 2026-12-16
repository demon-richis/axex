const test = require('node:test');
const assert = require('node:assert/strict');

const E = require('../src/verification/emojis');
const { buildPanel } = require('../src/config/messages/verify');

const expectedCustomEmojis = {
  support: '<:Axex_Support:1581579869639409704>',
  admin: '<:Axex_Admin:1581589407071215677>',
  staff: '<:Axex_Staff:1581592825169059912>',
  antiNuke: '<:Anti_Nuke:1581594604455723099>',
  verify: '<:Axex_Verify:1581603755085013003>',
  antiRaid: '<:Anti_Raid:1581605351898222663>',
  idCard: '<:Axex_ID:1581728981374210199>',
  webhook: '<:Axex_Webhook:1581729594673991882>',
  vpn: '<:Axex_Vpn:1581730312524796024>',
  timeout: '<:Axex_Timeout:1581734407658803270>',
  role: '<:Axex_Role:1581734995989635244>',
  newAccount: '<:Axex_New_Account:1581735390870765670>',
  logs: '<:Axex_Logs:1581735953062690846>',
  kick: '<:Axex_Kick:1581736656011001947>',
  honeypot: '<:Axex_Honeypot:1581737506511134790>',
  channel: '<:Axex_Channel:1581738015599108187>',
  ban: '<:Axex_Ban:1581738671705555024>',
  warning: '<:Axex_Warning:1581739046873473086>',
  success: '<:Axex_Success:1581739368790622399>',
  server: '<:Axex_Server:1582353288375050341>',
  quarantine: '<:Axex_Quarantine:1582354651192365247>',
  help: '<:Axex_Help:1582355100045680783>',
  failed: '<:Axex_Failed:1582355774368121006>',
  cooldown: '<:Axex_Cooldown:1582357109025148938>',
  arrow: '<:Axex_Arrow:1582357531345424384>',
  user: '<:Axex_User:1582358001032106164>',
  loading: '<a:Axex_Loading:1582359118755274904>',
  link: '<:Axex_Link:1582359646398582926>',
  creation: '<:Axex_Create:1582360258184216636>',
  owner: '<:Axex_Owner:1582360871949312061>',
  bot: '<:Axex_Bot:1582361538038202471>',
  protected: '<:Axex_Protected:1582362421367152752>',
  reminder: '<:Axex_Reminder:1582363120679129159>',
  scan: '<:Axex_Scan:1582363957899829380>',
  captcha: '<:Axex_Captcha:1582782941916958762>',
  pending: '<:Axex_Panding:1582372695729774592>',
  unverified: '<:Axex_Unverified:1582374587214077992>',
  suspicious: '<:Axex_Suspicious:1582382895115542618>',
  verified: '<:Axex_Verified:1582390076405448716>',
  invisible: '<:axex_invisible:1555969322902495283>',
};

test('AxeX emoji catalog uses all supplied custom emoji names and IDs', () => {
  for (const [key, value] of Object.entries(expectedCustomEmojis)) {
    assert.equal(E[key], value, `Unexpected custom emoji for E.${key}`);
  }
});

test('compatibility aliases resolve to the updated custom emoji references', () => {
  assert.equal(E.memberjoined, E.user);
  assert.equal(E.id, E.idCard);
  assert.equal(E.error, E.warning);
  assert.equal(E.unsuccessful, E.failed);
  assert.equal(E.verify, expectedCustomEmojis.verify);
  assert.equal(E.pending, expectedCustomEmojis.pending);
  assert.equal(E.unverified, expectedCustomEmojis.unverified);
  assert.equal(E.suspicious, expectedCustomEmojis.suspicious);
  assert.equal(E.verified, expectedCustomEmojis.verified);
  assert.match(E.loading, /^<a:Axex_Loading:\d+>$/);
});

test('verification panel uses AxeX custom emojis and preserves its buttons', () => {
  const panel = buildPanel('AxeX QA Lab');
  const description = panel.embeds[0].toJSON().description;

  assert.ok(description.includes(E.captcha));
  assert.ok(description.includes(E.reminder));
  assert.ok(description.includes(E.invisible));
  assert.ok(description.includes(E.arrow));
  assert.match(description, /<:Axex_Captcha:\d+>/);
  assert.ok(description.includes('Verification Required'));
  assert.ok(description.includes('AxeX QA Lab'));

  const buttons = panel.components[0].components.map((button) => button.toJSON());
  assert.deepEqual(buttons.map((button) => button.label), ['Verify', 'Help']);
  assert.deepEqual(buttons.map((button) => button.custom_id), [
    'axex_verify_start',
    'axex_help',
  ]);
});
