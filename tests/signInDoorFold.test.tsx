import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup, act } from '@testing-library/react';
import { publicWindow, type MaintenanceWindow } from '../lib/maintenanceWindow';
import { AnnouncementType, type MaintenanceBootAnswer } from '../types';

// w6-door: the sign-in door puts the sign-in first on a phone. The org is one row, its notices fold to one line that opens
// a kit sheet, MyRSI's window is one line on top that opens the same sheet (with Dismiss), the card's place comes before
// the notices in the DOM, the failed sign-in and the org offline are drawn in the card's place, and the one ring leaving
// the mark is never drawn under Reduce motion.

const h = vi.hoisted(() => ({ logout: vi.fn(), rpcAction: vi.fn() }));
vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ logout: h.logout }) }));
vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => ({ rpcAction: h.rpcAction }) }));

const OrgPublicPage = (await import('../components/public/OrgPublicPage')).default;
const { SIGN_IN_OPENING_HOLD_MS } = await import('../components/public/SignInCard');

type Win = Window & { __PUBLIC_PAGE__?: unknown };
const win = window as Win;

const notice = (id: string, title: string, type: string = AnnouncementType.Information) => ({ id, title, body: `${title} body`, type, publishDate: '2026-11-14T10:00:00.000Z' });

/** The OFF projection, as the server sends it. */
function offPayload(over: Record<string, unknown> = {}) {
    return {
        enabled: false,
        org: { name: 'Meridian Rescue', iconUrl: 'https://cdn.example/mr.png' },
        motto: 'First in, last out',
        heroImageUrl: '',
        profileImageUrl: '',
        notices: [
            notice('n1', 'Hangar maintenance Saturday', AnnouncementType.Warning),
            notice('n2', 'Medical SOP v3 is in the wiki'),
            notice('n3', 'Recruitment reopens 01 Dec'),
            notice('n4', 'New pickup point at Lorville'),
            notice('n5', 'Holiday cover rota is up'),
        ],
        ...over,
    };
}

const branding = { name: 'Boot Org', iconUrl: '' };

const T_CLOSE = Date.parse('2026-11-17T02:00:00.000Z');
const H = 3_600_000;
const stored = (): MaintenanceWindow => ({
    v: 1, id: 'w-1', rev: 1, notice_id: 'n-1', scope: 'platform_wide',
    pause_at: '2026-11-17T01:30:00.000Z', close_at: '2026-11-17T02:00:00.000Z',
    expected_end: '2026-11-17T04:00:00.000Z', first_expected_end: '2026-11-17T04:00:00.000Z',
    paused_at: null, closed_at: null, title: 'Scheduled maintenance', still_works: 'Everything still loads, and emergency messages keep working.',
    update: null, created_at: null, created_by: 'operator-uid',
});
const boot = (nowMs: number): MaintenanceBootAnswer => {
    const w = publicWindow({ maintenance_window: stored() }, nowMs);
    return { on: false, bypass: false, phase: w?.phase ?? 'none', window: w };
};

const renderDoor = (props: Partial<React.ComponentProps<typeof OrgPublicPage>> = {}) => {
    const onLoginClick = vi.fn();
    const utils = render(<OrgPublicPage onLoginClick={onLoginClick} branding={branding} {...props} />);
    return { ...utils, onLoginClick };
};

const follows = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
const classesOf = (el: Element | null) => (el && typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean) : []);
const sheet = () => screen.getByRole('dialog', { name: 'Notices' });

beforeEach(() => {
    delete win.__PUBLIC_PAGE__;
    document.documentElement.removeAttribute('data-motion');
    window.sessionStorage.clear();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute('data-motion');
});

describe('the phone fold: the sign-in first, the notices one line', () => {
    it('the org is one row, the notices one line under it, then the card, and only then the notices themselves', () => {
        win.__PUBLIC_PAGE__ = offPayload();
        renderDoor();
        const identity = screen.getByTestId('door-identity');
        const line = within(identity).getByTestId('door-notice-line');
        // One line: the first headline, its kind, how many more; it opens a dialog.
        expect(line).toHaveAttribute('aria-haspopup', 'dialog');
        expect(line).toHaveTextContent('Hangar maintenance Saturday');
        expect(line).toHaveTextContent(/Warning/i);
        expect(line).toHaveTextContent('+4');
        expect(line).not.toHaveTextContent('Medical SOP v3 is in the wiki');
        expect(classesOf(line)).toContain('@min-[48rem]:hidden');
        // The card's place comes before every notice in the DOM; the line (one row) is the only thing of theirs before it.
        const place = document.getElementById('door-card')!;
        expect(place).toContainElement(screen.getByTestId('door-signin-card'));
        expect(follows(line, place)).toBe(true);
        const open = screen.getByTestId('door-notices-open');
        expect(follows(place, open)).toBe(true);
        for (const row of Array.from(document.querySelectorAll('[data-org-notice]'))) expect(follows(place, row)).toBe(true);
        // The notices open beside the card are the wide door's only.
        expect(classesOf(open)).toEqual(expect.arrayContaining(['hidden', '@min-[48rem]:block']));
        // The Discord button is in the card, before any notice row.
        const button = screen.getByRole('button', { name: /Continue with Discord/i });
        expect(place).toContainElement(button);
    });

    it('the line opens the kit sheet with every notice, signed by the org; its close puts it away', () => {
        win.__PUBLIC_PAGE__ = offPayload();
        renderDoor();
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(screen.getByTestId('door-notice-line'));
        const s = sheet();
        expect(s.tagName).toBe('DIALOG');
        for (const t of ['Hangar maintenance Saturday', 'Medical SOP v3 is in the wiki', 'Recruitment reopens 01 Dec', 'New pickup point at Lorville', 'Holiday cover rota is up']) {
            expect(within(s).getByText(t)).toBeInTheDocument();
        }
        expect(within(s).getByText('From Meridian Rescue')).toBeInTheDocument();
        expect(within(s).queryByRole('button', { name: /Show \d+ more/ })).toBeNull();
        // No MyRSI window, no MyRSI block.
        expect(s.querySelector('[data-maintenance-strip]')).toBeNull();
        fireEvent.click(within(s).getByRole('button', { name: /close/i }));
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('no notice: no line, no open notices and no sheet to open', () => {
        win.__PUBLIC_PAGE__ = offPayload({ notices: [] });
        renderDoor();
        expect(screen.queryByTestId('door-notice-line')).toBeNull();
        expect(screen.queryByTestId('door-notices-open')).toBeNull();
        expect(screen.getByRole('button', { name: /Continue with Discord/i })).toBeInTheDocument();
    });

    it('one notice: the line says it with no count', () => {
        win.__PUBLIC_PAGE__ = offPayload({ notices: [notice('n1', 'Medical SOP v3 is in the wiki')] });
        renderDoor();
        const line = screen.getByTestId('door-notice-line');
        expect(line).toHaveTextContent('Medical SOP v3 is in the wiki');
        expect(line).not.toHaveTextContent('+');
    });
});

describe('MyRSI’s window on the sign-in door: one line on top, the same sheet, Dismiss', () => {
    it('heads-up: one line on top of the door opens the sheet with the window’s words and Dismiss, which puts line, strip and block away', () => {
        win.__PUBLIC_PAGE__ = offPayload();
        const now = T_CLOSE - 2 * H;
        renderDoor({ maintenance: boot(now), now });
        // The wide door's strip stays above the door; on a phone it gives way to the door's own line.
        const strip = screen.getByTestId('door-column').firstElementChild!;
        expect(strip).toHaveAttribute('data-maintenance-strip', 'heads-up');
        expect(classesOf(strip)).toContain('max-md:hidden');
        const shell = screen.getByTestId('door-shell');
        const line = shell.querySelector('[data-maintenance-line]') as HTMLElement;
        expect(line).toHaveAttribute('data-maintenance-line', 'heads-up');
        expect(line).toHaveAttribute('aria-haspopup', 'dialog');
        expect(line).toHaveTextContent('Scheduled maintenance');
        expect(line).toHaveTextContent('in 2 h');
        // The line and the strip swap at the one width (the viewport's md), so neither shows with the other.
        expect(classesOf(line)).toContain('md:hidden');
        // On top: before the org and the card.
        expect(follows(line, screen.getByTestId('door-identity'))).toBe(true);
        fireEvent.click(line);
        const s = sheet();
        const block = s.querySelector('[data-maintenance-strip]') as HTMLElement;
        expect(block).toHaveAttribute('data-maintenance-strip', 'heads-up');
        expect(block).toHaveTextContent('Scheduled maintenance');
        expect(block).toHaveTextContent('Everything still loads, and emergency messages keep working.');
        // The same sheet: the window first, the org's notices after it.
        expect(follows(block, within(s).getByText('Hangar maintenance Saturday'))).toBe(true);
        fireEvent.click(within(s).getByRole('button', { name: 'Dismiss' }));
        expect(document.querySelector('[data-maintenance-strip]')).toBeNull();
        expect(document.querySelector('[data-maintenance-line]')).toBeNull();
        // The notices stay in the sheet.
        expect(within(sheet()).getByText('Hangar maintenance Saturday')).toBeInTheDocument();
    });

    it('heads-up with no notice: Dismiss in the sheet leaves nothing to show, so the sheet goes too', () => {
        win.__PUBLIC_PAGE__ = offPayload({ notices: [] });
        const now = T_CLOSE - 2 * H;
        renderDoor({ maintenance: boot(now), now });
        fireEvent.click(document.querySelector('[data-maintenance-line]') as HTMLElement);
        fireEvent.click(within(sheet()).getByRole('button', { name: 'Dismiss' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByRole('button', { name: /Continue with Discord/i })).toBeInTheDocument();
    });

    it('a dismissed heads-up with no notice, then the pause: the line comes back, the sheet never opens unasked', () => {
        win.__PUBLIC_PAGE__ = offPayload({ notices: [] });
        const onLoginClick = vi.fn();
        const before = T_CLOSE - 2 * H;
        const view = render(<OrgPublicPage onLoginClick={onLoginClick} branding={branding} maintenance={boot(before)} now={before} />);
        fireEvent.click(document.querySelector('[data-maintenance-line]') as HTMLElement);
        fireEvent.click(within(sheet()).getByRole('button', { name: 'Dismiss' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        const paused = T_CLOSE - 20 * 60_000;
        view.rerender(<OrgPublicPage onLoginClick={onLoginClick} branding={branding} maintenance={boot(paused)} now={paused} />);
        expect(document.querySelector('[data-maintenance-line]')).toHaveAttribute('data-maintenance-line', 'paused');
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('paused: the line says SAVING PAUSED and the time left; the sheet says what still works and offers no Dismiss', () => {
        win.__PUBLIC_PAGE__ = offPayload();
        const now = T_CLOSE - 20 * 60_000;
        renderDoor({ maintenance: boot(now), now });
        const line = document.querySelector('[data-maintenance-line]') as HTMLElement;
        expect(line).toHaveAttribute('data-maintenance-line', 'paused');
        expect(line).toHaveTextContent(/Saving paused/i);
        expect(line).toHaveTextContent(/left$/);
        fireEvent.click(line);
        const s = sheet();
        expect(s.querySelector('[data-maintenance-strip]')).toHaveAttribute('data-maintenance-strip', 'paused');
        expect(within(s).queryByRole('button', { name: 'Dismiss' })).toBeNull();
    });

    // Review fix: the sheet's Dismiss takes the control that held focus AND the line the sheet would give focus back to. Focus
    // is put on purpose, never left on the page.
    it('heads-up, notices left: Dismiss in the sheet puts focus on the sheet’s notices, never on the page', () => {
        win.__PUBLIC_PAGE__ = offPayload();
        const now = T_CLOSE - 2 * H;
        renderDoor({ maintenance: boot(now), now });
        const line = document.querySelector('[data-maintenance-line]') as HTMLElement;
        line.focus();
        fireEvent.click(line);
        const dismiss = within(sheet()).getByRole('button', { name: 'Dismiss' });
        dismiss.focus();
        fireEvent.click(dismiss);
        expect(sheet()).toBeInTheDocument();
        expect(document.activeElement).not.toBe(document.body);
        const notices = sheet().querySelector('[data-door-sheet-notices]') as HTMLElement;
        expect(document.activeElement).toBe(notices);
        expect(notices).toHaveTextContent('Hangar maintenance Saturday');
    });

    it('heads-up, notices left: after Dismiss, Close puts focus on the sign-in, the line that opened the sheet being gone', () => {
        win.__PUBLIC_PAGE__ = offPayload();
        const now = T_CLOSE - 2 * H;
        renderDoor({ maintenance: boot(now), now });
        const line = document.querySelector('[data-maintenance-line]') as HTMLElement;
        line.focus();
        fireEvent.click(line);
        fireEvent.click(within(sheet()).getByRole('button', { name: 'Dismiss' }));
        const close = within(sheet()).getByRole('button', { name: 'Close' });
        close.focus();
        fireEvent.click(close);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(document.activeElement).not.toBe(document.body);
        expect(document.activeElement).toBe(screen.getByRole('button', { name: /Continue with Discord/i }));
    });

    it('heads-up, no notice: Dismiss takes the sheet and the line, and focus goes to the sign-in', () => {
        win.__PUBLIC_PAGE__ = offPayload({ notices: [] });
        const now = T_CLOSE - 2 * H;
        renderDoor({ maintenance: boot(now), now });
        const line = document.querySelector('[data-maintenance-line]') as HTMLElement;
        line.focus();
        fireEvent.click(line);
        const dismiss = within(sheet()).getByRole('button', { name: 'Dismiss' });
        dismiss.focus();
        fireEvent.click(dismiss);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(document.activeElement).not.toBe(document.body);
        expect(document.activeElement).toBe(screen.getByRole('button', { name: /Continue with Discord/i }));
    });

    it('heads-up, no notice, the org offline: with no way in, focus goes to the refusal whole, never its Sign out', () => {
        win.__PUBLIC_PAGE__ = offPayload({ notices: [] });
        const now = T_CLOSE - 2 * H;
        renderDoor({ maintenance: boot(now), now, refusal: { kind: 'org_offline' } });
        const line = document.querySelector('[data-maintenance-line]') as HTMLElement;
        line.focus();
        fireEvent.click(line);
        fireEvent.click(within(sheet()).getByRole('button', { name: 'Dismiss' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(document.activeElement).not.toBe(document.body);
        expect(document.activeElement).toBe(document.getElementById('door-card'));
        expect(screen.getByRole('button', { name: 'Sign out' })).not.toBe(document.activeElement);
    });

    it('heads-up, no notice, a failed sign-in: focus goes to Try again, past the failure’s own close', () => {
        win.__PUBLIC_PAGE__ = offPayload({ notices: [] });
        const now = T_CLOSE - 2 * H;
        renderDoor({ maintenance: boot(now), now, authError: 'Authentication failed. Please try again.', onDismissAuthError: vi.fn() });
        const line = document.querySelector('[data-maintenance-line]') as HTMLElement;
        line.focus();
        fireEvent.click(line);
        fireEvent.click(within(sheet()).getByRole('button', { name: 'Dismiss' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(document.activeElement).toBe(screen.getByRole('button', { name: /Try again/i }));
    });

    it('the sheet closed while its opener stays: focus goes back to the line that opened it, and the clock never moves focus', () => {
        win.__PUBLIC_PAGE__ = offPayload();
        const before = T_CLOSE - 2 * H;
        const onLoginClick = vi.fn();
        const view = render(<OrgPublicPage onLoginClick={onLoginClick} branding={branding} maintenance={boot(before)} now={before} />);
        const opener = screen.getByTestId('door-notice-line');
        opener.focus();
        fireEvent.click(opener);
        fireEvent.click(within(sheet()).getByRole('button', { name: 'Close' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(document.activeElement).toBe(opener);
        // Focus on the page, the window moves on (heads-up to paused): nothing takes focus unasked.
        opener.blur();
        const paused = T_CLOSE - 20 * 60_000;
        view.rerender(<OrgPublicPage onLoginClick={onLoginClick} branding={branding} maintenance={boot(paused)} now={paused} />);
        expect(document.querySelector('[data-maintenance-line]')).toHaveAttribute('data-maintenance-line', 'paused');
        expect(document.activeElement).toBe(document.body);
    });

    it('the published page keeps the whole strip at every width, and no line', () => {
        win.__PUBLIC_PAGE__ = { ...offPayload(), enabled: true, purpose: 'presence', modules: {}, links: [], tags: [], openings: [] };
        const now = T_CLOSE - 2 * H;
        renderDoor({ maintenance: boot(now), now });
        const strip = screen.getByTestId('door-column').firstElementChild!;
        expect(strip).toHaveAttribute('data-maintenance-strip', 'heads-up');
        expect(classesOf(strip)).not.toContain('max-md:hidden');
        expect(document.querySelector('[data-maintenance-line]')).toBeNull();
    });
});

describe('the card’s other faces, in its place', () => {
    it('sign-in failed: the failure and Try again in the card, the card still before the notices', () => {
        win.__PUBLIC_PAGE__ = offPayload();
        const { onLoginClick } = renderDoor({ authError: 'Authentication failed. Please try again.' });
        const place = document.getElementById('door-card')!;
        const card = within(place).getByTestId('door-signin-card');
        expect(card).toHaveAttribute('data-door-card-shape', 'door');
        expect(within(card).getByTestId('door-auth-error')).toHaveTextContent('Authentication failed. Please try again.');
        const retry = within(card).getByRole('button', { name: /Try again/i });
        expect(follows(place, screen.getByTestId('door-notices-open'))).toBe(true);
        fireEvent.click(retry);
        expect(onLoginClick).toHaveBeenCalledTimes(1);
    });

    it('org offline: the refusal in the card’s place, no way in, the org still one row above it', () => {
        win.__PUBLIC_PAGE__ = offPayload();
        renderDoor({ refusal: { kind: 'org_offline' } });
        const place = document.getElementById('door-card')!;
        expect(within(place).queryByTestId('door-signin-card')).toBeNull();
        expect(place).toHaveTextContent(/offline/i);
        expect(screen.queryByRole('button', { name: /Discord/i })).toBeNull();
        expect(follows(screen.getByTestId('door-identity'), place)).toBe(true);
        expect(screen.getByTestId('door-name')).toHaveTextContent('Meridian Rescue');
    });

    it('pressed: the button keeps its place, says Opening Discord and signs in once', () => {
        win.__PUBLIC_PAGE__ = offPayload();
        const { onLoginClick } = renderDoor();
        const button = screen.getByRole('button', { name: /Continue with Discord/i });
        fireEvent.click(button);
        expect(onLoginClick).toHaveBeenCalledTimes(1);
        expect(button).toHaveTextContent('Opening Discord');
        expect(button).toHaveAttribute('aria-busy', 'true');
        expect(button.tagName).toBe('BUTTON');
        fireEvent.click(button);
        expect(onLoginClick).toHaveBeenCalledTimes(1);
    });

    it('a failure said after the press (the sign-in never left the page) gives the button back as Try again', () => {
        win.__PUBLIC_PAGE__ = offPayload();
        const onLoginClick = vi.fn();
        const view = render(<OrgPublicPage onLoginClick={onLoginClick} branding={branding} />);
        fireEvent.click(screen.getByRole('button', { name: /Continue with Discord/i }));
        expect(screen.getByTestId('door-signin-button')).toHaveTextContent('Opening Discord');
        view.rerender(<OrgPublicPage onLoginClick={onLoginClick} branding={branding} authError="Discord did not answer." />);
        const retry = screen.getByTestId('door-signin-button');
        expect(retry).toHaveTextContent('Try again');
        expect(retry).not.toHaveAttribute('aria-busy');
        fireEvent.click(retry);
        expect(onLoginClick).toHaveBeenCalledTimes(2);
    });

    it('a page that has not left after the hold gives the button back, and a second press signs in again', () => {
        vi.useFakeTimers();
        try {
            win.__PUBLIC_PAGE__ = offPayload();
            const { onLoginClick } = renderDoor();
            const button = screen.getByTestId('door-signin-button');
            fireEvent.click(button);
            expect(button).toHaveTextContent('Opening Discord');
            act(() => { vi.advanceTimersByTime(SIGN_IN_OPENING_HOLD_MS - 1); });
            expect(button).toHaveTextContent('Opening Discord');
            act(() => { vi.advanceTimersByTime(1); });
            expect(button).toHaveTextContent('Continue with Discord');
            expect(button).not.toHaveAttribute('aria-busy');
            fireEvent.click(button);
            expect(onLoginClick).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it('a page brought back from the history gives the button back at once', () => {
        win.__PUBLIC_PAGE__ = offPayload();
        renderDoor();
        const button = screen.getByTestId('door-signin-button');
        fireEvent.click(button);
        expect(button).toHaveTextContent('Opening Discord');
        // A fresh load's pageshow changes nothing; the history's (persisted) does.
        act(() => { window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false })); });
        expect(button).toHaveTextContent('Opening Discord');
        act(() => { window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })); });
        expect(button).toHaveTextContent('Continue with Discord');
    });
});

describe('the rings around the mark (the door’s one moment)', () => {
    it('on arrival one ring leaves the mark, over the rings that stay', () => {
        win.__PUBLIC_PAGE__ = offPayload();
        renderDoor();
        const rings = document.querySelector('[data-door-rings]') as SVGElement;
        expect(rings).toHaveAttribute('data-door-rings', 'arrival');
        expect(rings).toHaveAttribute('aria-hidden', 'true');
        expect(rings.querySelectorAll('circle:not([data-door-ring])')).toHaveLength(10);
        const leaving = rings.querySelector('[data-door-ring="leaving"]')!;
        expect(leaving).not.toBeNull();
        expect(leaving.querySelector('animate[attributeName="r"]')).toHaveAttribute('dur', '900ms');
    });

    it('under the member’s Reduce motion the rings are drawn still: no ring leaves', () => {
        document.documentElement.setAttribute('data-motion', 'reduce');
        win.__PUBLIC_PAGE__ = offPayload();
        renderDoor();
        const rings = document.querySelector('[data-door-rings]') as SVGElement;
        expect(rings).toHaveAttribute('data-door-rings', 'still');
        expect(rings.querySelectorAll('circle')).toHaveLength(10);
        expect(rings.querySelector('[data-door-ring="leaving"]')).toBeNull();
        expect(rings.querySelector('animate')).toBeNull();
    });

    // A box that clips by `overflow: hidden` (or auto, scroll) is one a fragment link and Find in page scroll, and the rings
    // overflow it by hundreds of pixels: Skip to sign in would slide the org under the door's top edge with nothing to scroll
    // it back. jsdom lays nothing out, so the rule is held on what the browser reads: no box from the page down to the
    // sign-in's place, the org's name, its line or the rings may be one that scrolls; the rings are clipped by
    // `overflow-clip`, which is no scroll container.
    const SCROLLS = /^(?:[^:\s]+:)*overflow(?:-[xy])?-(?:hidden|auto|scroll)$/;
    const scrollingBoxesAbove = (el: Element): string[] => {
        const found: string[] = [];
        for (let at: Element | null = el.parentElement; at && at !== document.body; at = at.parentElement) {
            for (const c of classesOf(at)) if (SCROLLS.test(c)) found.push(`${at.getAttribute('data-testid') ?? at.tagName.toLowerCase()} ${c}`);
        }
        return found;
    };
    const banNotice = { banId: 7, reason: 'Repeated no-shows.', expiresAt: null, bannedAt: '2026-09-01T00:00:00.000Z', decidedBy: null, appealStatus: null, canAppeal: true, appealedAt: null, appealDecidedAt: null, declineReason: null };

    it.each([
        ['the split door, a window line and notices', {}],
        ['the org offline', { refusal: { kind: 'org_offline' as const } }],
        ['the ban wall', { refusal: { kind: 'banned' as const, notice: banNotice } }],
    ])('%s: the rings are clipped by a box that never scrolls, so Skip to sign in and Find in page move the window only', (_face, props) => {
        win.__PUBLIC_PAGE__ = offPayload();
        const now = T_CLOSE - 2 * H;
        renderDoor({ maintenance: boot(now), now, ...props });
        const grid = screen.getByTestId('door-sign-in-grid');
        const identity = screen.getByTestId('door-identity');
        const rings = document.querySelector('[data-door-rings]')!;
        expect(grid.tagName).toBe('MAIN');
        // The clip itself: the door's main at every width, the org's section where it holds the rings (a phone).
        expect(classesOf(grid)).toContain('overflow-clip');
        expect(classesOf(identity)).toContain('overflow-clip');
        expect(identity).toContainElement(rings as unknown as HTMLElement);
        // What the skip link names, what Find in page lands on, and the rings: nothing above them scrolls.
        expect(screen.getByRole('link', { name: 'Skip to sign in' })).toHaveAttribute('href', '#door-card');
        const targets: Element[] = [document.getElementById('door-card')!, screen.getByTestId('door-name'), rings];
        const line = screen.queryByTestId('door-notice-line');
        if (line) targets.push(line);
        for (const target of targets) expect(scrollingBoxesAbove(target)).toEqual([]);
    });

    it('under the device’s reduced motion likewise', () => {
        const had = Object.getOwnPropertyDescriptor(window, 'matchMedia');
        Object.defineProperty(window, 'matchMedia', {
            configurable: true,
            writable: true,
            value: (q: string) => ({ matches: q.includes('prefers-reduced-motion'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }),
        });
        try {
            win.__PUBLIC_PAGE__ = offPayload();
            renderDoor();
            expect(document.querySelector('[data-door-rings]')).toHaveAttribute('data-door-rings', 'still');
            expect(document.querySelector('[data-door-ring="leaving"]')).toBeNull();
        } finally {
            if (had) Object.defineProperty(window, 'matchMedia', had);
            else delete (window as unknown as { matchMedia?: unknown }).matchMedia;
        }
    });
});
