// Who sees which page in the admin sidebar. The server and App.jsx refuse the same pages; this is the menu side.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CALL_CENTER_HOME, canOpen, linksFor } from '../src/admin/navLinks.js';

const pages = (role) => linksFor(role).map((link) => link.to);

test('the daily report is in the owner\'s menu only, never a branch account\'s or other staff\'s', () => {
  assert.ok(pages('ADMIN').includes('daily-report'));
  assert.ok(!pages('BRANCH').includes('daily-report'));
  assert.ok(!pages('STAFF').includes('daily-report'));
});

test('a branch account keeps exactly its order desk', () => {
  assert.deepEqual(pages('BRANCH'), ['orders', 'sold-out', 'closing', 'printing']);
});

test('the call centre gets its inbox and the orders, nothing else', () => {
  assert.deepEqual(pages('CALL_CENTER'), ['orders', 'whatsapp-orders', 'inbox']);
  assert.ok(canOpen('CALL_CENTER', CALL_CENTER_HOME), 'it lands on a page it may open');
  for (const page of ['', 'menu', 'media', 'banners', 'promotions', 'reports', 'feedback', 'settings', 'users', 'sold-out', 'closing', 'printing', 'zones', 'daily-report']) {
    assert.ok(!canOpen('CALL_CENTER', page), `not ${page || 'the dashboard'}`);
  }
});

test('adding the call centre changed no other role\'s menu', () => {
  assert.deepEqual(pages('STAFF'), ['', 'reports', 'menu', 'orders', 'whatsapp-orders', 'inbox', 'sold-out', 'closing', 'media', 'banners', 'promotions', 'feedback', 'printing', 'settings']);
  assert.equal(pages('ADMIN').length, pages('STAFF').length + 3);
  assert.ok(!pages('BRANCH').includes('inbox'));
});
