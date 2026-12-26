/**
 * The org's front door, read by the browser (`GET /api/public?resource=page`, unauthenticated, no session needed).
 *
 * A visitor's document carries the page already (`window.__PUBLIC_PAGE__`, api/index.ts). A document that carried the session
 * cookie does not, so when the boot answers a ban, or no member (a dead cookie), the read starts at that moment
 * (SessionContext) and the door takes it over when its code has drawn, instead of starting its own a step later. Imports
 * nothing: it sits in the shell's code, the door in its own.
 */
interface EarlyRead { readonly at: number; readonly answer: Promise<unknown> }

/** A read nobody took in this long is the door's to ask again. */
export const EARLY_PAGE_MAX_AGE_MS = 15_000;

/** How long the door's splash stands for the page; then the OFF door on the boot branding, which wears the page when it lands. */
export const PAGE_WAIT_MS = 3_000;

let early: EarlyRead | null = null;

async function readPublicPage(slug: string): Promise<unknown> {
    try {
        const res = await fetch(`/api/public?resource=page&slug=${encodeURIComponent(slug)}`, { credentials: 'same-origin' });
        return res.ok ? await res.json() : null;
    } catch {
        return null;
    }
}

export function publicPageSlug(): string {
    return typeof window === 'undefined' ? '' : window.location.hostname.split('.')[0] || '';
}

/** Start the read now where the document carried no page. The page's first boot answer calls it, and nothing else does. */
export function startPublicPageRead(): void {
    if (typeof window === 'undefined' || (window as unknown as { __PUBLIC_PAGE__?: unknown }).__PUBLIC_PAGE__) return;
    early = { at: Date.now(), answer: readPublicPage(publicPageSlug()) };
}

/** The read under way, taken once, or the door's own. `null` when the server has no page to give. */
export function takePublicPageRead(slug: string): Promise<unknown> {
    const taken = early;
    early = null;
    return taken && Date.now() - taken.at < EARLY_PAGE_MAX_AGE_MS ? taken.answer : readPublicPage(slug);
}
