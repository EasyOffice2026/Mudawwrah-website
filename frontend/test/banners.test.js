// Banners on the customer menu: off until the owner switches them on, pictures only, safe links only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bannerLink, bannersOn, visibleBanners } from '../src/lib/banners.js';

const withPicture = { id: 'a', image: { url: 'https://example.com/a.png' } };
const noPicture = { id: 'b', image: null };

test('banners stay hidden until the owner switches them on', () => {
  assert.equal(bannersOn(undefined), false);
  assert.equal(bannersOn({}), false);
  assert.equal(bannersOn({ showBanners: 'false' }), false);
  assert.equal(bannersOn({ showBanners: 'true' }), true);
  assert.deepEqual(visibleBanners([withPicture], { showBanners: 'false' }), []);
});

test('only banners with a picture are shown', () => {
  assert.deepEqual(visibleBanners([withPicture, noPicture], { showBanners: 'true' }), [withPicture]);
  assert.deepEqual(visibleBanners(null, { showBanners: 'true' }), []);
});

test('a banner link opens https addresses in a new tab and this site in the same tab', () => {
  assert.deepEqual(bannerLink('https://www.instagram.com/x'), { href: 'https://www.instagram.com/x', external: true });
  assert.deepEqual(bannerLink(' /r/mdawra '), { href: '/r/mdawra', external: false });
  assert.deepEqual(bannerLink('#menu'), { href: '#menu', external: false });
});

test('anything else is not a link', () => {
  for (const value of ['', null, undefined, 'javascript:alert(1)', 'http://insecure.example', '//evil.example', 'just text']) {
    assert.equal(bannerLink(value), null, String(value));
  }
});
