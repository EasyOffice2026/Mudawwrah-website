import { bannerLink } from '../../lib/banners';
import { localized } from '../../lib/format';

/**
 * The owner's banners under the store header, as a row of wide pictures that scrolls sideways when there
 * is more than one. Shown only when switched on in Admin -> Banners (see lib/banners).
 */
export default function BannerStrip({ banners, lang }) {
  if (!banners?.length) return null;
  const single = banners.length === 1;

  return (
    // scroll-px-3 makes the snap points respect the side padding, so the first banner lines up with the
    // header card and the offers instead of snapping flush against the screen edge.
    <div className={`no-scrollbar mt-4 flex gap-3 px-3 pb-1 ${single ? '' : 'snap-x snap-mandatory scroll-px-3 overflow-x-auto'}`}>
      {banners.map((banner, index) => {
        const title = localized(banner, 'title', lang);
        const link = bannerLink(banner.linkUrl);
        const picture = (
          <>
            <img
              src={banner.image.url}
              alt={title}
              loading={index === 0 ? 'eager' : 'lazy'}
              className="h-full w-full object-cover"
            />
            {title ? (
              <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/60 to-transparent px-3 pb-2 pt-6 text-sm font-extrabold text-white">
                {title}
              </span>
            ) : null}
          </>
        );
        const box = `relative block aspect-[12/5] shrink-0 snap-start overflow-hidden rounded-2xl bg-gray-100 ${
          single ? 'w-full' : 'w-[85%] sm:w-[420px]'
        }`;
        if (!link) return <div key={banner.id} className={box}>{picture}</div>;
        return (
          <a
            key={banner.id}
            href={link.href}
            className={box}
            {...(link.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
          >
            {picture}
          </a>
        );
      })}
    </div>
  );
}
