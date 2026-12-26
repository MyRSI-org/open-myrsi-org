import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { APP_VERSION_LABEL } from '../../lib/version';
import { canViewTransition, prefersReducedMotion, withViewTransition } from '../../lib/motion';
import { documentGround } from '../../lib/ground';
import {
    BOOT_SLOW_MS, BOOT_SPLASH_ID, bootReportLine, bootRetryHref, bootSplashMarkup, bootStateAttrs, hasOrgLogo, removeBootSplash,
    type BootSplashState,
} from '../../lib/bootSplashMarkup';

// Branding fields the splash needs: subset of BrandingConfig, kept minimal so
// it can be satisfied by the SSR-injected window.__BRANDING__ JSON.
export interface BootSplashBranding {
    name?: string;
    iconUrl?: string;
}

interface BootSplashProps {
    /** The org's branding as the app holds it; the server's (window.__BRANDING__) fills what it does not. */
    branding?: BootSplashBranding;
    /** The boot read was ended (contexts/SessionContext.tsx bootError): the node says it could not reach the org. */
    failed?: boolean;
    /**
     * The cold boot's own wait (App's while the dashboard's code loads, DashboardApp's gate): the line comes BOOT_SLOW_MS from
     * navigation start. Any other wait drawn by React (a screen's code in an open tab) is timed from its own mount. The server's
     * node is only ever the cold boot's, so it always runs from navigation start.
     */
    cold?: boolean;
}

declare global {
    interface Window {
        __BRANDING__?: BootSplashBranding;
    }
}

const getGlobalBranding = (): BootSplashBranding =>
    (typeof window !== 'undefined' && window.__BRANDING__) ? window.__BRANDING__ : {};

// Field by field: a name that has loaded while its icon is still the data seed must not shadow the server's logo.
const resolveBranding = (provided?: BootSplashBranding): BootSplashBranding => {
    const global = getGlobalBranding();
    return {
        name: provided?.name || global.name,
        iconUrl: hasOrgLogo(provided?.iconUrl) ? provided.iconUrl : global.iconUrl,
    };
};

const buildId = (): string | undefined => {
    const id = typeof window !== 'undefined' ? (window as { __BUILD_ID__?: unknown }).__BUILD_ID__ : undefined;
    return typeof id === 'string' ? id : undefined;
};

/** The node the server painted, adopted rather than redrawn. */
const serverNode = (): HTMLElement | null => {
    if (typeof document === 'undefined') return null;
    const el = document.getElementById(BOOT_SPLASH_ID);
    return el?.hasAttribute('data-boot-ssr') ? el : null;
};

/** Milliseconds since navigation start: the cold boot's waits are the visitor's, not this component's. */
const sinceNavigation = (): number => (typeof performance !== 'undefined' ? performance.now() : 0);

// Every mounted BootSplash holds the server's node; it leaves only when none is left after the commit (App's wait, the door's
// and DashboardApp's gate hand over to each other in one commit, so the node is never removed between them).
let holders = 0;
let leaving: ReturnType<typeof setTimeout> | null = null;
function hold(): void {
    holders += 1;
    if (leaving) { clearTimeout(leaving); leaving = null; }
}
function release(): void {
    holders -= 1;
    if (holders > 0) return;
    leaving = setTimeout(() => {
        leaving = null;
        if (holders === 0) leaveBootSplash(document);
    }, 0);
}

/** The sidebar brand row's mark, when it is drawn on screen (not a closed drawer, not a door with no shell). */
export function arrivalMarkOnScreen(doc: Document): boolean {
    const el = doc.querySelector('[data-arrival-mark]');
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const w = doc.defaultView?.innerWidth ?? 0;
    const h = doc.defaultView?.innerHeight ?? 0;
    return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < w && r.top < h;
}

/**
 * Signature touch 03, the arrival: the cold boot's splash hands its mark to the sidebar's brand row (one View Transition,
 * `arrival`; the names in styles/surfaces.css). Where there is no brand row on screen (the door, a phone's closed drawer) it
 * fades as before, and under either Reduce motion it goes at once, the shell painted in place.
 */
export function leaveBootSplash(doc: Document): void {
    if (doc.getElementById(BOOT_SPLASH_ID) && canViewTransition() && arrivalMarkOnScreen(doc)) {
        withViewTransition(() => removeBootSplash(doc, false), { kind: 'arrival' });
        return;
    }
    removeBootSplash(doc, !prefersReducedMotion());
}

function retry(): void {
    try { window.location.replace(bootRetryHref(window.location.href, Date.now())); } catch { window.location.reload(); }
}

/** A node's state, as the server's markup writes it; the error also says when, and takes focus to Try again. */
function applyState(node: HTMLElement, state: BootSplashState): void {
    if (node.getAttribute('data-state') === state) return;
    for (const [k, v] of Object.entries(bootStateAttrs(state))) node.setAttribute(k, v);
    if (state !== 'error') return;
    const report = node.querySelector('[data-boot-report]');
    if (report) report.textContent = bootReportLine(APP_VERSION_LABEL, buildId(), new Date());
    node.querySelector<HTMLButtonElement>('.bs-err [data-boot-retry]')?.focus();
}

/**
 * The cold boot's one node. Where the server painted it, this draws nothing and drives that node: the line at BOOT_SLOW_MS from
 * navigation start, the error state when the boot read was ended. Where no server painted it (dev, the plain document, a
 * screen's code loading in an open tab) it draws the same markup itself, its line BOOT_SLOW_MS from navigation start for the
 * cold boot (`cold`) and from its own mount for any other wait. Used by App's and DashboardApp's waits, the door's and the
 * wizards'; the server's node leaves when the last of them does.
 */
const BootSplash: React.FC<BootSplashProps> = ({ branding, failed, cold }) => {
    const [adopted] = useState(serverNode);
    // Where the line's clock starts: navigation for the cold boot, this wait's own mount for one that began in an open tab.
    const [startedAt] = useState(() => (adopted || cold ? 0 : sinceNavigation()));
    const [slow, setSlow] = useState(() => sinceNavigation() - startedAt >= BOOT_SLOW_MS);
    const [iconFailed, setIconFailed] = useState(false);
    const hostRef = useRef<HTMLDivElement>(null);
    const state: BootSplashState = failed ? 'error' : slow ? 'slow' : 'loading';

    useLayoutEffect(() => {
        if (!adopted) return undefined;
        hold();
        return release;
    }, [adopted]);

    useEffect(() => {
        if (slow) return undefined;
        const timer = setTimeout(() => setSlow(true), Math.max(0, BOOT_SLOW_MS - (sinceNavigation() - startedAt)));
        return () => clearTimeout(timer);
    }, [slow, startedAt]);

    // The adopted node: Try again and a broken logo, wired while mounted unless the server's script already wired them.
    useEffect(() => {
        if (!adopted || adopted.hasAttribute('data-boot-wired')) return undefined;
        const img = adopted.querySelector('img');
        const onClick = (e: Event) => { if ((e.target as Element | null)?.closest?.('[data-boot-retry]')) retry(); };
        const onLogoError = () => adopted.setAttribute('data-icon', 'mark');
        adopted.addEventListener('click', onClick);
        img?.addEventListener('error', onLogoError);
        return () => {
            adopted.removeEventListener('click', onClick);
            img?.removeEventListener('error', onLogoError);
        };
    }, [adopted]);

    // …and held to this state.
    useEffect(() => {
        if (adopted) applyState(adopted, state);
    }, [adopted, state]);

    // The drawn node: its markup carries the state; the error also needs its time and the focus.
    useEffect(() => {
        const node = hostRef.current?.firstElementChild as HTMLElement | null;
        if (!node || state !== 'error') return;
        node.removeAttribute('data-state');
        applyState(node, 'error');
    }, [state]);

    // A logo that fails to load falls back to the mark (error does not bubble: caught on the way down).
    const onIconError = useCallback((e: Event) => { if ((e.target as Element | null)?.tagName === 'IMG') setIconFailed(true); }, []);
    useEffect(() => {
        const host = hostRef.current;
        if (!host) return undefined;
        host.addEventListener('error', onIconError, true);
        return () => host.removeEventListener('error', onIconError, true);
    }, [onIconError]);

    if (adopted) return null;

    const resolved = resolveBranding(branding);
    const markup = bootSplashMarkup({
        name: resolved.name,
        iconUrl: iconFailed ? undefined : resolved.iconUrl,
        version: APP_VERSION_LABEL,
        build: buildId(),
        signingIn: typeof window !== 'undefined' && /[?&]code=/.test(window.location.search),
        surfaceRoot: true,
        // Its own root, so it names the ground the body wears (a wizard's code loading in a member's light tab is drawn light).
        ground: documentGround(),
        state,
    });
    return (
        <div
            ref={hostRef}
            style={{ display: 'contents' }}
            onClick={(e) => { if ((e.target as Element).closest('[data-boot-retry]')) retry(); }}
            // eslint-disable-next-line @eslint-react/dom-no-dangerously-set-innerhtml -- the one builder the server paints with: every value escaped, no script
            dangerouslySetInnerHTML={{ __html: markup }}
        />
    );
};

/** Remove the server's node now (a page that is not the dashboard's, a crash page that must be seen). */
export const dismissSSRSplash = (): void => removeBootSplash();

export default BootSplash;
