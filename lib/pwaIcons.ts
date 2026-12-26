/**
 * The MyRSI app icons (public/, made from the owner's media kit: the blue gradient tile and the stacked glyph) and what the
 * manifest (api/query.ts handleManifest) and the document head (index.html, api/index.ts) say about them. Imports nothing: the
 * server and the browser both read it.
 *
 * The rounded tile is the 'any' icon; the full-bleed tile, its glyph inside the maskable safe zone, is the 'maskable' one and
 * iOS's home-screen icon (iOS rounds its own corners). An org's own icon is offered as 'any' only: nobody drew it for a mask,
 * so a launcher never crops it.
 */
export const HOUSE_ICON_SVG = '/icon.svg';
export const HOUSE_ICON_192 = '/icon-192.png';
export const HOUSE_ICON_512 = '/icon-512.png';
export const HOUSE_ICON_MASKABLE_512 = '/icon-maskable-512.png';
export const HOUSE_APPLE_TOUCH_ICON = '/apple-touch-icon.png';
export const HOUSE_FAVICON_32 = '/favicon-32.png';
export const HOUSE_FAVICON_48 = '/favicon-48.png';

export interface ManifestIcon {
    src: string;
    sizes: string;
    type: string;
    purpose: 'any' | 'maskable';
}

const HOUSE_SVG_ANY: ManifestIcon = { src: HOUSE_ICON_SVG, sizes: 'any', type: 'image/svg+xml', purpose: 'any' };

/** The house set: the rounded tile at 192 and 512 and as SVG for 'any', the full-bleed tile for 'maskable'. */
export const HOUSE_MANIFEST_ICONS: readonly ManifestIcon[] = Object.freeze([
    { src: HOUSE_ICON_192, sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: HOUSE_ICON_512, sizes: '512x512', type: 'image/png', purpose: 'any' },
    HOUSE_SVG_ANY,
    { src: HOUSE_ICON_MASKABLE_512, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
]);

/**
 * The manifest's icons: the house set where the org has no icon of its own, else the org's icon as 'any' alone (an SVG at any
 * size, a raster at 192 and 512). An org's icon on another host may fail the browser's install check (CORS, a dead link), so
 * the house SVG stands behind it, as 'any' too.
 */
export function manifestIcons(own: { src: string; type: string } | null): ManifestIcon[] {
    if (!own) return HOUSE_MANIFEST_ICONS.map((i) => ({ ...i }));
    if (own.type === 'image/svg+xml') return [{ src: own.src, sizes: 'any', type: own.type, purpose: 'any' }];
    return [
        { src: own.src, sizes: '192x192', type: own.type, purpose: 'any' },
        { src: own.src, sizes: '512x512', type: own.type, purpose: 'any' },
        ...(own.src.startsWith('/') ? [] : [{ ...HOUSE_SVG_ANY }]),
    ];
}

/** The icon a shortcut carries: the org's, else the house 192. */
export function shortcutIcon(own: { src: string; type: string } | null): { src: string; sizes: string; type: string } {
    if (!own) return { src: HOUSE_ICON_192, sizes: '192x192', type: 'image/png' };
    return { src: own.src, sizes: own.type === 'image/svg+xml' ? 'any' : '192x192', type: own.type };
}

/** One icon link of the document head. */
export interface HeadIconLink {
    rel: 'icon' | 'apple-touch-icon';
    href: string;
    sizes?: string;
    type?: string;
}

/** The head's icon links with no org icon: the favicons, the SVG for a browser that takes one, and the home-screen PNG. */
export const HOUSE_HEAD_ICONS: readonly HeadIconLink[] = Object.freeze([
    { rel: 'icon', href: HOUSE_FAVICON_32, sizes: '32x32', type: 'image/png' },
    { rel: 'icon', href: HOUSE_FAVICON_48, sizes: '48x48', type: 'image/png' },
    { rel: 'icon', href: HOUSE_ICON_SVG, type: 'image/svg+xml' },
    { rel: 'apple-touch-icon', href: HOUSE_APPLE_TOUCH_ICON, sizes: '180x180' },
]);

/** An org's own icon in the head: one link of each kind, no size or type claimed (nobody measured it). */
export const orgHeadIcons = (href: string): HeadIconLink[] => [{ rel: 'icon', href }, { rel: 'apple-touch-icon', href }];

/** The house set as the server writes it into the document (api/index.ts); index.html carries the same four. */
export const HOUSE_HEAD_ICON_LINKS = HOUSE_HEAD_ICONS
    .map((l) => `<link rel="${l.rel}" href="${l.href}"${l.sizes ? ` sizes="${l.sizes}"` : ''}${l.type ? ` type="${l.type}"` : ''}>`)
    .join('\n');

/** A launcher's label holds about this many characters before it cuts the name itself. */
export const SHORT_NAME_MAX = 12;

/**
 * The manifest's short_name: the whole name when it fits, else as many whole words as fit, with no separator left hanging at
 * the end. A first word longer than the limit is cut at the limit.
 */
export function shortNameOf(name: string): string {
    const whole = name.trim().replace(/\s+/g, ' ');
    const len = (s: string) => Array.from(s).length;
    if (len(whole) <= SHORT_NAME_MAX) return whole;
    let fit = '';
    for (const word of whole.split(' ')) {
        const next = fit ? `${fit} ${word}` : word;
        if (len(next) > SHORT_NAME_MAX) break;
        fit = next;
    }
    fit = fit.replace(/[\s\-–—:;,.&|/·]+$/u, '');
    return fit || Array.from(whole).slice(0, SHORT_NAME_MAX).join('').trim();
}
