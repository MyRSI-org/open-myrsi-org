/**
 * The document head's icon links once an org's branding has landed (DashboardApp's client failsafe), held to what the server
 * writes (api/index.ts): the org's own icon, one link of each kind with no size or type claimed, or, where the org has none or
 * carries a platform stand-in (hasOrgLogo), the MyRSI set (lib/pwaIcons.ts HOUSE_HEAD_ICONS). Every icon and home-screen link
 * is replaced, never only the first, so no 32px favicon is left naming another picture. A head that already says the same is
 * left alone (no refetch, no flash).
 */
import { hasOrgLogo } from './bootSplashMarkup.js';
import { HOUSE_HEAD_ICONS, orgHeadIcons, type HeadIconLink } from './pwaIcons.js';

const ICON_LINKS = 'link[rel~="icon"], link[rel="apple-touch-icon"], link[rel="apple-touch-icon-precomposed"]';

/** The links the head should carry for this icon (the OG favicon, else the branding's icon). */
export function headIconsFor(own: unknown): readonly HeadIconLink[] {
    return typeof own === 'string' && hasOrgLogo(own) ? orgHeadIcons(own) : HOUSE_HEAD_ICONS;
}

const says = (el: Element, want: HeadIconLink): boolean =>
    el.getAttribute('rel') === want.rel
    && el.getAttribute('href') === want.href
    && el.getAttribute('sizes') === (want.sizes ?? null)
    && el.getAttribute('type') === (want.type ?? null);

export function syncHeadIconLinks(doc: Document, own: unknown): void {
    const want = headIconsFor(own);
    const have = Array.from(doc.head.querySelectorAll(ICON_LINKS));
    if (have.length === want.length && have.every((el, i) => says(el, want[i]))) return;
    const before = have[0]?.parentNode === doc.head ? have[0] : null;
    for (const w of want) {
        const el = doc.createElement('link');
        el.setAttribute('rel', w.rel);
        el.setAttribute('href', w.href);
        if (w.sizes) el.setAttribute('sizes', w.sizes);
        if (w.type) el.setAttribute('type', w.type);
        doc.head.insertBefore(el, before);
    }
    for (const el of have) el.remove();
}
