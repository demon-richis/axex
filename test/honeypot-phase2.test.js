const test = require('node:test');
const assert = require('node:assert/strict');
const { buildVerificationPolicy, readableHoneypotReason } = require('../src/utils/verificationPolicy');
const logs = require('../src/config/messages/logs');

test('Phase 2 honeypot policy normalizes sensitivity and bounded callback vocabulary', () => {
  assert.equal(buildVerificationPolicy({}).honeypotSensitivity, 'medium');
  assert.equal(buildVerificationPolicy({ honeypot_sensitivity: 'high' }).honeypotSensitivity, 'high');
  assert.equal(buildVerificationPolicy({ honeypot_sensitivity: 'unsafe' }).honeypotSensitivity, 'medium');
  assert.equal(readableHoneypotReason('trap_button_click'), 'Hidden button was clicked');
  assert.equal(readableHoneypotReason('field_filled'), 'Hidden field was filled');
  assert.equal(readableHoneypotReason('BOT_SIGNAL'), 'BOT SIGNAL');
});

test('Phase 2 verification embed renders score, band, sensitivity, effective action, and each reason separately', () => {
  const description = logs.verificationCase({
    caseCode: '12345678',
    userId: 'user-1',
    status: 'quarantined',
    final: { action: 'QUARANTINED', reason: 'trap_field_filled' },
    flags: {
      honeypotScore: 91,
      honeypotBand: 'act',
      honeypotSensitivity: 'high',
      honeypotEffectiveAction: 'ban',
      honeypotShadow: true,
      honeypotReasons: ['trap_field_filled', 'webdriver'],
    },
  }).data.description;
  assert.match(description, /Honeypot score/);
  assert.match(description, /Honeypot band/);
  assert.match(description, /Honeypot sensitivity/);
  assert.match(description, /would have acted: ban/);
  assert.match(description, /Hidden field was filled/);
  assert.match(description, /Automation \(webdriver\) detected/);
});
