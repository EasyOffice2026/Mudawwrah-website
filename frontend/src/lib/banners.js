/**
 * Banners on the customer menu. They show only when the owner switches them on (setting showBanners), so
 * banners saved earlier (or the sample one from the first set-up) never appear unannounced.
 */
export const bannersOn = (settings) => settings?.showBanners === 'true';

/** Only banners with a picture are shown: a banner without one would be an empty box on the menu. */
export const visibleBanners = (banners, settings) =>
  bannersOn(settings) && Array.isArray(banners) ? banners.filter((banner) => banner?.image?.url) : [];

/**
 * Where tapping a banner goes: a full https address opens in a new tab, an address on this site
 * ("/track/...", "#menu") stays in the tab, anything else (empty, "javascript:", plain text) is not a link.
 */
export const bannerLink = (linkUrl) => {
  const value = (linkUrl || '').trim();
  if (/^https:\/\/[^\s]+$/i.test(value)) return { href: value, external: true };
  if (/^(\/(?!\/)|#)[^\s]*$/.test(value)) return { href: value, external: false };
  return null;
};
