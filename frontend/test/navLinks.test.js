// Who sees which page in the admin sidebar. The server and App.jsx refuse the same pages; this is the menu side.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linksFor } from '../src/admin/navLinks.js';

const pages = (role) => linksFor(role).map((link) => link.to);

test('the daily report is in the owner\'s menu only, never a branch account\'s or other staff\'s', () => {
  assert.ok(pages('ADMIN').includes('daily-report'));
  assert.ok(!pages('BRANCH').includes('daily-report'));
  assert.ok(!pages('STAFF').includes('daily-report'));
});

test('a branch account keeps exactly its order desk', () => {
  assert.deepEqual(pages('BRANCH'), ['orders', 'sold-out', 'closing', 'printing']);
});
