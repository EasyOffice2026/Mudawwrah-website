/**
 * The team's WhatsApp number and hours, with no database: how the number is cleaned, which hours are accepted
 * (the same rules as the WhatsApp bot's teamHours.js), and that the public settings never carry either.
 * Over HTTP against a real database: teamSettingsDb.test.js.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkTeamHours, checkTeamSettings, normalizeTeamNumber, withoutTeamSettings } from '../src/services/teamSettings.js';

test('the number is kept as digits with the country code; an 8-digit number is Kuwaiti', () => {
  assert.deepEqual(normalizeTeamNumber('+965 5555 1234'), { value: '96555551234' });
  assert.deepEqual(normalizeTeamNumber('00965-5555-1234'), { value: '96555551234' });
  assert.deepEqual(normalizeTeamNumber('5555 1234'), { value: '96555551234' });
  assert.deepEqual(normalizeTeamNumber('(965) 5555.1234'), { value: '96555551234' });
  assert.deepEqual(normalizeTeamNumber('+44 7700 900123'), { value: '447700900123' });
});

test('an empty number clears it; letters or a wrong length are refused', () => {
  assert.deepEqual(normalizeTeamNumber(''), { value: '' });
  assert.deepEqual(normalizeTeamNumber('   '), { value: '' });
  assert.deepEqual(normalizeTeamNumber(null), { value: '' });
  for (const bad of ['call 55551234', '5555123', '12345', '1234567890123456', 'abc']) {
    assert.ok(normalizeTeamNumber(bad).error, `${bad} should be refused`);
  }
});

test("team hours the bot can read are accepted as typed (trimmed)", () => {
  for (const good of [
    'Sat-Thu 10:00-23:00, Fri 14:00-23:00',
    '10:00-22:00',
    'Sun-Thu 09:00-17:00, Fri closed',
    'Fri 18:00-02:00',
    '24h',
    'saturday-thursday 9:00-23:30; Friday CLOSED',
    'Sat-Thu 10:00-23:00\nFri 14:00-23:00',
  ]) {
    assert.deepEqual(checkTeamHours(`  ${good}  `), { value: good }, good);
  }
  assert.deepEqual(checkTeamHours(''), { value: '' });
});

test('team hours the bot could not read are refused, saying which part is wrong', () => {
  assert.match(checkTeamHours('Sat - Thu 10:00-23:00').error, /without spaces/);
  assert.match(checkTeamHours('Sat-Thu 10:00-23:00, Fry 14:00-23:00').error, /"Fry 14:00-23:00": unknown day/);
  assert.match(checkTeamHours('Sat-Thu 10am-11pm').error, /10:00-23:00/);
  assert.match(checkTeamHours('Sat-Thu 25:00-23:00').error, /10:00-23:00/);
  assert.match(checkTeamHours('Sat-Mon-Thu 10:00-23:00').error, /unknown day/);
  assert.match(checkTeamHours('x'.repeat(301)).error, /at most 300/);
});

test('only the two team keys can be saved through the team settings, each checked', () => {
  assert.deepEqual(checkTeamSettings({ teamWhatsappNumber: '5555 1234', teamHours: ' 10:00-22:00 ' }), {
    values: { teamWhatsappNumber: '96555551234', teamHours: '10:00-22:00' },
  });
  assert.deepEqual(checkTeamSettings({ teamHours: '' }), { values: { teamHours: '' } });
  assert.match(checkTeamSettings({ deliveryFee: '0' }).error, /not a team setting/);
  assert.match(checkTeamSettings({ teamWhatsappNumber: 'abc' }).error, /country code/);
  assert.match(checkTeamSettings({ teamHours: 'whenever' }).error, /Team hours/);
});

test('the public settings never carry the team number or hours', () => {
  assert.deepEqual(withoutTeamSettings({ isOpen: 'true', teamWhatsappNumber: '96555551234', teamHours: '24h', whatsappNumber: '96522000000' }), {
    isOpen: 'true',
    whatsappNumber: '96522000000',
  });
});
