import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import BootSplash from '../components/shared/BootSplash';
import ErrorBoundary from '../components/utility/ErrorBoundary';
import {
    BOOT_GIVE_UP_MS, BOOT_SLOW_MS, BOOT_SPLASH_ID, BOOT_SPLASH_SCRIPT, MOTION_HEAD_SCRIPT, bootRetryHref, bootSplashMarkup,
} from '../lib/bootSplashMarkup';
import { MOTION_ATTR, MOTION_STORE } from '../lib/motion';
import { APP_VERSION_LABEL } from '../lib/version';

// =============================================================================
// The cold boot's one node: one builder for the server and the browser, React adopts the server's node instead of drawing a
// second, it leaves only when the last wait does, and the waits are honest from navigation start: the line and Try again at 6 s,
// the error state (role=alert, focus on Try again) when the boot read is ended.
// =============================================================================

const node = () => document.getElementById(BOOT_SPLASH_ID) as HTMLElement | null;
const paintServerNode = (over: Partial<Parameters<typeof bootSplashMarkup>[0]> = {}) => {
    document.body.insertAdjacentHTML('beforeend', bootSplashMarkup({ name: "Jim's <Rescue>", iconUrl: '/icon.svg', version: APP_VERSION_LABEL, adopt: true, ...over }));
    return node()!;
};
/** The server's script, run as the document runs it, with the address bar it would navigate. */
const runServerScript = (location: { href: string; replace: (u: string) => void; reload: () => void }) =>
    new Function('location', BOOT_SPLASH_SCRIPT)(location);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    document.documentElement.removeAttribute(MOTION_ATTR);
});
afterEach(() => {
    cleanup();
    act(() => { vi.runOnlyPendingTimers(); });
    vi.useRealTimers();
    node()?.remove();
    document.body.innerHTML = '';
    delete (window as { __BUILD_ID__?: string }).__BUILD_ID__;
});

describe('the markup (lib/bootSplashMarkup.ts)', () => {
    it("a live status with the org's name as it wrote it, escaped, in a <p>; the decoration hidden from assistive tech", () => {
        document.body.innerHTML = bootSplashMarkup({ name: "Jim's <Rescue>", version: 'v16.0.0' });
        const root = node()!;
        expect(root).toHaveAttribute('role', 'status');
        expect(root).toHaveAttribute('aria-live', 'polite');
        expect(root).toHaveAttribute('aria-busy', 'true');
        expect(root.querySelector('.bs-sr')).toHaveTextContent("Loading Jim's <Rescue>");
        expect(root.querySelector('.bs-name')?.tagName).toBe('P');
        expect(root.querySelector('.bs-name')).toHaveTextContent("Jim's <Rescue>");
        expect(root.querySelector('h1, script, img')).toBeNull();
        expect(root.querySelector('.bs-plate')).toHaveAttribute('aria-hidden', 'true');
        expect(root.querySelector('.bs-load')).toHaveAttribute('aria-hidden', 'true');
        expect(root.querySelector('.bs-status')).toHaveTextContent('CONNECTING · v16.0.0');
        expect(root.textContent).not.toMatch(/TERMINAL|Termlink|Uplink|Please stand by/i);
        expect(root.innerHTML).not.toMatch(/scanline|blur\(|drop-shadow|font-weight:900|text-transform:uppercase/);
    });

    it('back from Discord it is signing you in; an org logo sits on the plate, a platform default draws the mark', () => {
        document.body.innerHTML = bootSplashMarkup({ name: 'Lyra', iconUrl: 'https://cdn.example/l.png', version: 'v1', signingIn: true });
        expect(node()!.querySelector('.bs-status')).toHaveTextContent('SIGNING YOU IN · v1');
        expect(node()).toHaveAttribute('data-icon', 'logo');
        expect(node()!.querySelector('img')).toHaveAttribute('src', 'https://cdn.example/l.png');
        for (const iconUrl of ['/icon.svg', '/media/cross-swords.png', '']) {
            document.body.innerHTML = bootSplashMarkup({ name: 'Lyra', iconUrl, version: 'v1' });
            expect(node()).toHaveAttribute('data-icon', 'mark');
            expect(node()!.querySelector('img')).toBeNull();
        }
    });

    // The platform's mark is the MyRSI glyph exactly as the app icon draws it, never the shield it stood in with.
    it('the platform mark is the glyph public/icon.svg draws', async () => {
        const { readFileSync } = await import('node:fs');
        const icon = new DOMParser().parseFromString(readFileSync('public/icon.svg', 'utf8'), 'image/svg+xml');
        const shape = (root: ParentNode) => Array.from(root.querySelectorAll('polygon, polyline')).map((e) => `${e.tagName.toLowerCase()}:${e.getAttribute('points')}`);
        document.body.innerHTML = bootSplashMarkup({ name: 'Lyra', version: 'v1' });
        const mark = node()!.querySelector('.bs-mark')!;
        expect(shape(mark)).toHaveLength(3);
        expect(shape(mark)).toEqual(shape(icon));
        expect(mark.querySelector('g')?.getAttribute('transform')).toBe(icon.querySelector('g')?.getAttribute('transform'));
        expect(mark.querySelector('path')).toBeNull();
    });

    it('only the, and it folds under the device setting and the member\'s Reduce motion', () => {
        const css = bootSplashMarkup({ version: 'v1' });
        expect(css.match(/animation:[a-z-]+ [^;}]*infinite/g)).toEqual(['animation:bs-sweep 1.4s ease-in-out infinite']);
        expect(css).toContain('@media (prefers-reduced-motion:reduce){#__boot_splash__ .bs-bar{animation:none!important}');
        expect(css).toContain(':root[data-motion=reduce] #__boot_splash__ .bs-bar{animation:none!important}');
    });

    it("Try again is the cache-busted reload, without a Discord code already spent", () => {
        const href = bootRetryHref('https://lyra.myrsi.org/ops?code=abc&state=login:n1&tab=2', 1_700_000_000_000);
        const u = new URL(href);
        expect(u.pathname).toBe('/ops');
        expect(u.searchParams.get('tab')).toBe('2');
        expect(u.searchParams.has('code') || u.searchParams.has('state')).toBe(false);
        expect(u.searchParams.get('_r')).toBe((1_700_000_000_000).toString(36));
    });
});

describe("the server's script, before the app's code has run", () => {
    it('at 6 s from navigation start the line and Try again, not before; Try again reloads to the same address the app would', () => {
        const root = paintServerNode();
        const location = { href: 'https://lyra.myrsi.org/?code=abc&state=s&x=1', replace: vi.fn(), reload: vi.fn() };
        runServerScript(location);
        vi.advanceTimersByTime(BOOT_SLOW_MS - 1);
        expect(root).toHaveAttribute('data-state', 'loading');
        vi.advanceTimersByTime(1);
        expect(root).toHaveAttribute('data-state', 'slow');
        expect(root).toHaveAttribute('role', 'status');
        expect(root.querySelector('.bs-slow')).toHaveTextContent('This is taking longer than usual.');
        (root.querySelector('.bs-slow [data-boot-retry]') as HTMLButtonElement).click();
        expect(location.replace).toHaveBeenCalledWith(bootRetryHref(location.href, Date.now()));
        expect(root).toHaveAttribute('data-boot-wired');
    });

    it('a logo that fails to load falls back to the mark', () => {
        const root = paintServerNode({ iconUrl: 'https://cdn.example/broken.png' });
        runServerScript({ href: 'https://lyra.myrsi.org/', replace: vi.fn(), reload: vi.fn() });
        expect(root).toHaveAttribute('data-icon', 'logo');
        root.querySelector('img')!.dispatchEvent(new Event('error'));
        expect(root).toHaveAttribute('data-icon', 'mark');
    });

    it("the member's own Reduce motion is on <html> before the stylesheets", () => {
        window.localStorage.setItem(MOTION_STORE, 'reduce');
        new Function(MOTION_HEAD_SCRIPT)();
        expect(document.documentElement).toHaveAttribute(MOTION_ATTR, 'reduce');
        document.documentElement.removeAttribute(MOTION_ATTR);
        window.localStorage.removeItem(MOTION_STORE);
        new Function(MOTION_HEAD_SCRIPT)();
        expect(document.documentElement).not.toHaveAttribute(MOTION_ATTR);
    });
});

describe('React adopts the server\'s node', () => {
    it('draws nothing of its own: one node, the one the server painted', () => {
        const painted = paintServerNode();
        const { container } = render(<BootSplash branding={{ name: 'Other' }} />);
        expect(container).toBeEmptyDOMElement();
        expect(document.querySelectorAll('[data-boot-splash]')).toHaveLength(1);
        expect(node()).toBe(painted);
    });

    it('the node stays while one wait hands over to the next in a commit, and leaves after the last (a short fade)', () => {
        const painted = paintServerNode();
        const { rerender, unmount } = render(<BootSplash key="app" />);
        rerender(<BootSplash key="dashboard" />);
        act(() => { vi.advanceTimersByTime(1_000); });
        expect(node()).toBe(painted);
        unmount();
        act(() => { vi.advanceTimersByTime(0); });
        expect(painted).toHaveAttribute('data-leaving');
        act(() => { vi.advanceTimersByTime(200); });
        expect(node()).toBeNull();
    });

    it("under the member's Reduce motion it leaves at once, with no fade", () => {
        document.documentElement.setAttribute(MOTION_ATTR, 'reduce');
        paintServerNode();
        const { unmount } = render(<BootSplash />);
        unmount();
        act(() => { vi.advanceTimersByTime(0); });
        expect(node()).toBeNull();
    });

    it('the line comes at 6 s from navigation start, however late the app arrived', () => {
        const root = paintServerNode();
        act(() => { vi.advanceTimersByTime(4_000); });
        render(<BootSplash />);
        act(() => { vi.advanceTimersByTime(BOOT_SLOW_MS - 4_000 - 1); });
        expect(root).toHaveAttribute('data-state', 'loading');
        act(() => { vi.advanceTimersByTime(1); });
        expect(root).toHaveAttribute('data-state', 'slow');
    });

    it('the boot read ended: the same node becomes the error, an alert with the focus on Try again and the copyable line', () => {
        (window as { __BUILD_ID__?: string }).__BUILD_ID__ = 'b-7f3';
        const root = paintServerNode();
        const { rerender } = render(<BootSplash />);
        act(() => { vi.advanceTimersByTime(BOOT_GIVE_UP_MS); });
        rerender(<BootSplash failed />);
        expect(node()).toBe(root);
        expect(root).toHaveAttribute('data-state', 'error');
        expect(root).toHaveAttribute('role', 'alert');
        expect(root).toHaveAttribute('aria-busy', 'false');
        expect(root.querySelector('.bs-err-title')).toHaveTextContent("We couldn't reach Jim's <Rescue>.");
        expect(root.querySelector('.bs-err')).toHaveTextContent('Nothing was changed. Check your connection and try again.');
        expect(document.activeElement).toBe(root.querySelector('.bs-err [data-boot-retry]'));
        expect(root.querySelector('[data-boot-report]')!.textContent).toMatch(new RegExp(`^${APP_VERSION_LABEL.replace(/\./g, '\\.')} · build b-7f3 · \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} UTC$`));
    });
});

describe('where no server painted it, React draws the same node', () => {
    it('a console root of its own; the line at 6 s; the error with the focus on Try again', () => {
        render(<BootSplash branding={{ name: 'Lyra Rescue' }} />);
        const drawn = () => node()!;
        expect(drawn()).toHaveAttribute('data-surface', 'console');
        expect(screen.getByRole('status')).toHaveTextContent('Loading Lyra Rescue');
        expect(drawn()).toHaveAttribute('data-state', 'loading');
        act(() => { vi.advanceTimersByTime(BOOT_SLOW_MS); });
        expect(drawn()).toHaveAttribute('data-state', 'slow');
        cleanup();
        render(<BootSplash branding={{ name: 'Lyra Rescue' }} failed />);
        expect(screen.getByRole('alert')).toBe(drawn());
        expect(document.activeElement).toBe(drawn().querySelector('.bs-err [data-boot-retry]'));
    });

    it("a wait that began in an open tab (a screen's code) is timed from its own mount; the cold boot's from navigation start", () => {
        act(() => { vi.advanceTimersByTime(30_000); });
        render(<BootSplash branding={{ name: 'Lyra Rescue' }} />);
        expect(node()).toHaveAttribute('data-state', 'loading');
        act(() => { vi.advanceTimersByTime(BOOT_SLOW_MS - 1); });
        expect(node()).toHaveAttribute('data-state', 'loading');
        act(() => { vi.advanceTimersByTime(1); });
        expect(node()).toHaveAttribute('data-state', 'slow');
        cleanup();
        render(<BootSplash branding={{ name: 'Lyra Rescue' }} cold />);
        expect(node()).toHaveAttribute('data-state', 'slow');
    });

    it("the server's node is the cold boot's: adopted late, it keeps navigation start's clock", () => {
        act(() => { vi.advanceTimersByTime(30_000); });
        const root = paintServerNode();
        render(<BootSplash />);
        expect(root).toHaveAttribute('data-state', 'slow');
    });
});

describe('a crash before the shell painted', () => {
    it('the root boundary takes the node away, so the crash page is seen', () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        paintServerNode();
        const Boom = () => { throw new Error('boom'); };
        render(<ErrorBoundary root><Boom /></ErrorBoundary>);
        expect(node()).toBeNull();
        vi.restoreAllMocks();
    });
});
