/**
 * The call centre's reach, read straight from the route table (no database): the two rules that let CALL_CENTER in
 * sit only on order reads and on the support inbox, and no order change ever uses them. The end-to-end version is
 * callCenter.test.js (needs a throwaway database).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('../src/routes/index.js', import.meta.url), 'utf8')
  .split(/\r?\n/)
  .filter((line) => /^\s*(scoped|router)\.(get|post|put|patch|delete)\(/.test(line));
const auth = readFileSync(new URL('../src/middleware/auth.js', import.meta.url), 'utf8');
const using = (rule) => routes.filter((line) => new RegExp(`\\b${rule}\\b`).test(line));
const pathOf = (line) => /\(\s*'([^']+)'/.exec(line)[1];

test('order reads are the only routes open to the call centre through requireOrderView', () => {
  const lines = using('requireOrderView');
  assert.deepEqual(lines.map((line) => `${/\.(\w+)\(/.exec(line)[1]} ${pathOf(line)}`).sort(), [
    'get /orders',
    'get /orders/:id',
    'get /orders/feed',
    'get /orders/stream',
  ]);
});

test('requireInbox sits on the support inbox and complaints only, and not on the bot\'s own copy endpoint', () => {
  const paths = using('requireInbox').map(pathOf);
  assert.equal(paths.length, 7);
  for (const path of paths) assert.match(path, /^\/support\/(threads|complaints)/);
  assert.ok(!paths.includes('/support/log'));
});

test('every order change stays with the order desk or stricter', () => {
  const changes = routes.filter((line) => /\.(post|put|patch|delete)\(\s*'\/orders\/:id\//.test(line));
  assert.ok(changes.length >= 5, 'status, refund, reprint, driver and Foodics are all found');
  for (const line of changes) assert.doesNotMatch(line, /requireOrderView|requireInbox/, line.trim());
});

test('CALL_CENTER is named only in the two reading rules', () => {
  const rules = auth.split(/\r?\n/).filter((line) => line.includes("'CALL_CENTER'"));
  assert.equal(rules.length, 2);
  assert.ok(rules.some((line) => line.startsWith('export const requireOrderView')));
  assert.ok(rules.some((line) => line.startsWith('export const requireInbox')));
});
