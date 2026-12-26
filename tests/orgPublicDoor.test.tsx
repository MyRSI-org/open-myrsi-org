import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import type { Announcement, BanNotice } from '../types';
import {
    normalizeDoorPayload, answeringChip, arrivalDoorFor, formatPickup, formatRatedAt, formatRating, signInBody, signInFoot,
    stashableDoor, REFUSALS, ARRIVAL_DOOR_KEY,
} from '../components/public/doorCopy';
import { formatPickupMinutes } from '../lib/clientThread';

// =============================================================================
// The org's front door
// =============================================================================
// The real OrgPublicPage → DoorShell → SignInCard / RefusalCard, driven through the DOM against
// the injected projection (`window.__PUBLIC_PAGE__`) and a stubbed `fetch`, never by reading
// source. What is pinned:
//   - one shell, two modes: the band, the hero and the footer render in BOTH; ABOUT / SERVICES /
//     AT A GLANCE / ELSEWHERE are absent with the page off, the card centres, the notices stay;
//   - the answering chip's three states — ANSWERING NOW (ok, the one pulse), NOBODY ON DUTY
//     RIGHT NOW (mute, no pulse), nothing at all for null — and never a number; the BOXED dot
//     shape.
//   - the purpose gates: recruiting draws OPENINGS and no services, no testimonials, no chip;
//     presence draws none of them; client_services draws no openings.
//   - MEMBERS / FOUNDED each only when the server sent a number;
//   - the sign-in card's copy describes the ORG, not a forced layout: `/login` on a
//     published org keeps the ON copy; a recruiting door with no opening does not invite
//     one.
//   - a failed sign-in: the ON page in the OFF shape, the card first under the plate row on
//     every width, the retry button focused.
//   - the arrival door: stashed from the ON page's own controls — `public_page`, or
//     `directory` when the visitor arrived with `?from=directory` — and from nothing else.
//   - the two refusals: ORG OFFLINE and BANNED in the sign-in card's place with the pass's head,
//     the band and footer still around them, no sign-in anywhere; the BANNED body carries Bans'
//     words; a refusal paints at once with no fetch.
//   - the fold's fidelity pins: every eyebrow ONE weight utility, the root an @container with
//     no viewport variant left in the door, the rail capped at 420px below lg, the preview
//     never `min-h-dvh`, the testimonial date as `09 Sep 2955`, the pickup through the client
//     home's one formatter, OPENINGS' `Open` through StatusChip, no sentence below 12px, the
//     BANNED rows honest, the notice without AUTH.

const h = vi.hoisted(() => ({
    logout: vi.fn(),
    rpcAction: vi.fn(),
}));

vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ logout: h.logout }) }));
vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => ({ rpcAction: h.rpcAction }) }));
// The door draws the REAL notice card (the kit OrgNoticeGroup, its own pins in tests/orgNotice.test.tsx), signed by
// the org: `noticeIn` finds a row by its data attribute.
const noticeIn = (root: HTMLElement): HTMLElement => {
    const el = root.querySelector<HTMLElement>('[data-org-notice]');
    if (!el) throw new Error('no notice row in this region');
    return el;
};

const OrgPublicPage = (await import('../components/public/OrgPublicPage')).default;
const DoorShell = (await import('../components/public/DoorShell')).default;
const SignInDoor = (await import('../components/public/SignInDoor')).default;

type Win = Window & { __PUBLIC_PAGE__?: unknown };
const win = window as Win;

const notice = (id: string, title: string) => ({ id, title, body: 'b', type: 'Information', publishDate: '2026-09-20T10:00:00.000Z' });

/** The full projection, as `getPublicPageData` builds it with the page on. */
function onPayload(over: Record<string, unknown> = {}) {
    return {
        enabled: true,
        org: { name: "Jim's Rescue", iconUrl: 'https://cdn.example/icon.png' },
        motto: 'Nobody stays stranded',
        blurb: 'We run crewed medical and recovery flights across Stanton.',
        blurbHtml: '',
        heroImageUrl: '',
        profileImageUrl: '',
        modules: { stats: true, testimonials: true, services: true, links: true },
        links: [{ id: 'l1', label: 'Discord', url: 'https://discord.gg/lyra', icon: 'fa-brands fa-discord' }],
        purpose: 'client_services',
        tags: ['SEARCH & RESCUE', 'PVE', 'STANTON'],
        founded: 2952,
        memberCount: 412,
        answering: true,
        openings: [],
        stats: { medianPickupMinutes: 6, totalCompleted: 1284, avgRatingTimes10: 47, last30Completed: 90 },
        services: [{ name: 'Medical Evac', icon: 'fa-solid fa-kit-medical', description: 'Crewed Cutlass Red to your beacon.' }],
        testimonials: [{ id: 't1', rating: 5, quote: 'They found me in eleven minutes.', serviceType: 'Medical Evac', ratedAt: '2955-09-09' }],
        notices: [notice('n1', 'Longer response times during Invictus')],
        ...over,
    };
}

/** The OFF projection — the six fields and nothing else. */
function offPayload(over: Record<string, unknown> = {}) {
    return {
        enabled: false,
        org: { name: 'Lodestar', iconUrl: 'https://cdn.example/lodestar.png' },
        motto: 'Escort & convoy security',
        heroImageUrl: '',
        profileImageUrl: '',
        notices: [notice('n2', 'Recruitment reopens 01 Oct')],
        ...over,
    };
}

const branding = { name: 'Boot Org', iconUrl: 'https://cdn.example/boot.png' };

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
    h.logout.mockReset();
    h.rpcAction.mockReset();
    delete win.__PUBLIC_PAGE__;
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/');
    // Nothing lazy is fetched unless a test asks for it: a 404 is the public handler's answer
    // for everything it will not serve (the page off, the org gone).
    fetchMock = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({ error: 'not_found' }) }));
    vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
    vi.unstubAllGlobals();
});

const renderDoor = (props: Partial<React.ComponentProps<typeof OrgPublicPage>> = {}) => {
    const onLoginClick = vi.fn();
    const utils = render(<OrgPublicPage onLoginClick={onLoginClick} branding={branding} {...props} />);
    return { ...utils, onLoginClick };
};

const shell = () => screen.getByTestId('door-shell');
const band = () => document.querySelector('header') as HTMLElement;
const footer = () => document.querySelector('footer') as HTMLElement;
const rail = () => screen.getByTestId('door-rail');

/** Every element under the shell, for the class-list sweeps below. */
const everyElement = (root: HTMLElement): HTMLElement[] => [root, ...Array.from(root.querySelectorAll<HTMLElement>('*'))];
const classesOf = (el: HTMLElement): string[] => (typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean) : []);
const BASE_WEIGHT = /^font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black|\[\d+\])$/;
const VIEWPORT_VARIANT = /^(?:sm|md|lg|xl|2xl|max-sm|max-md|max-lg|max-xl|max-2xl):/;
/** No element under the shell carries two base font-weight utilities (the cascade would pick one by emission order). */
const noDoubles = () => {
    const doubled = everyElement(shell()).filter((el) => classesOf(el).filter((c) => BASE_WEIGHT.test(c)).length > 1);
    expect(doubled.map((el) => el.className)).toEqual([]);
};

// ── The words ───────────────────────────────────────────────────────────────────

describe('the door’s words and reads (doorCopy)', () => {
    it('reads the projection defensively: the OFF shape keeps four fields (no image link), the ON shape defaults an unknown purpose and caps tags at six', () => {
        const off = normalizeDoorPayload(offPayload({ blurb: 'leaked?', tags: ['x'], heroImageUrl: 'https://cdn.example/banner.png', profileImageUrl: 'https://cdn.example/plate.png' }));
        expect(off).not.toBeNull();
        expect(Object.keys(off!).sort()).toEqual(['enabled', 'motto', 'notices', 'org']);
        const on = normalizeDoorPayload(onPayload({ purpose: 'plan_tier', tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g', ''], answering: 3 }));
        expect(on!.purpose).toBe('client_services');
        expect(on!.tags).toHaveLength(6);
        // A count where a word belongs is not a boolean, so it draws nothing.
        expect(on!.answering).toBeNull();
        // The org's consent bit and its referral policy are nobody's business on the door — not even modelled.
        const stray = normalizeDoorPayload(onPayload({ listed: true, referral: true })) as unknown as Record<string, unknown>;
        expect('listed' in stray).toBe(false);
        expect('referral' in stray).toBe(false);
        expect(normalizeDoorPayload(null)).toBeNull();
        expect(normalizeDoorPayload({ enabled: true })).toBeNull();
        // The legacy SSR key still feeds the notices.
        expect(normalizeDoorPayload(offPayload({ notices: undefined, announcements: [notice('a', 'A')] }))!.notices).toHaveLength(1);
    });

    it('the answering word: true ⇒ ANSWERING NOW with the pulse, false ⇒ NOBODY ON DUTY RIGHT NOW without, null ⇒ no chip', () => {
        expect(answeringChip(true)).toEqual({ label: 'Answering now', tone: 'ok', pulse: true });
        expect(answeringChip(false)).toEqual({ label: 'Nobody on duty right now', tone: 'neutral', pulse: false });
        expect(answeringChip(null)).toBeNull();
        expect(answeringChip(undefined)).toBeNull();
    });

    it('The pickup is the client home’s ONE spelling — a dash for no median, `6 min`, and never a rounded `2h` above an hour', () => {
        expect(formatPickup(null)).toBe('·');
        expect(formatPickup(undefined)).toBe('·');
        expect(formatPickup(-1)).toBe('·');
        expect(formatPickup(6)).toBe('6 min');
        expect(formatPickup(90)).toBe('1 h 30 min');
        expect(formatPickup(125)).toBe('2 h 5 min');
        expect(formatPickup(120)).toBe('2 h');
        // The same function the client home's cards read: one number on both sides of sign-in.
        for (const n of [6, 59.6, 90, 125]) expect(formatPickup(n)).toBe(formatPickupMinutes(n));
        expect(formatRating(0)).toBe('·');
        expect(formatRating(47)).toBe('4.7');
    });

    it('The testimonial date reads `09 Sep 2955` from the projection’s `YYYY-MM-DD` — the calendar day it names, never shifted; junk drops the date', () => {
        expect(formatRatedAt('2955-09-09')).toBe('09 Sep 2955');
        expect(formatRatedAt('2026-01-31')).toBe('31 Jan 2026');
        expect(formatRatedAt('2026-13-01')).toBe('');
        expect(formatRatedAt('soon')).toBe('');
        expect(formatRatedAt('')).toBe('');
        expect(formatRatedAt(null)).toBe('');
        // A full timestamp still reads as a day.
        expect(formatRatedAt('2026-09-20T12:00:00.000Z')).toMatch(/^\d{2} Sep 2026$/);
    });

    it('names the arrival door from the address: ?from=directory is the directory, anything else the page', () => {
        expect(arrivalDoorFor('?from=directory')).toBe('directory');
        expect(arrivalDoorFor('?from=elsewhere')).toBe('public_page');
        expect(arrivalDoorFor('')).toBe('public_page');
    });

    it('A door is stashable only from the ON page (or the directory’s address) — never from /login, never from the OFF card', () => {
        expect(stashableDoor({ arrived: 'public_page', enabled: true, forceOff: false })).toBe('public_page');
        expect(stashableDoor({ arrived: 'public_page', enabled: false, forceOff: false })).toBeNull();
        expect(stashableDoor({ arrived: 'public_page', enabled: true, forceOff: true })).toBeNull();
        expect(stashableDoor({ arrived: 'directory', enabled: true, forceOff: false })).toBe('directory');
        expect(stashableDoor({ arrived: 'directory', enabled: false, forceOff: false })).toBe('directory');
        expect(stashableDoor({ arrived: 'directory', enabled: true, forceOff: true })).toBeNull();
    });

    it('The sign-in copy describes the ORG — its switch and, for a recruiter, whether an opening is actually on offer', () => {
        // The private page carries v15's card word for word, whatever the purpose: never "already inside".
        for (const purpose of ['client_services', 'recruiting', 'presence', 'both'] as const) {
            expect(signInBody({ enabled: false, purpose })).toBe('Sign in with Discord to submit a service request, join the org, or access restricted areas.');
        }
        expect(signInBody({ enabled: true, purpose: 'client_services' })).toBe('Clients sign in to file and track a request. Members sign in to reach the ops deck.');
        expect(signInBody({ enabled: true, purpose: 'recruiting', hasOpenings: true })).toBe('Sign in to apply for an opening. Members sign in to reach the ops deck.');
        expect(signInBody({ enabled: true, purpose: 'recruiting', hasOpenings: false })).toBe('Members sign in to reach the ops deck.');
        expect(signInBody({ enabled: true, purpose: 'recruiting' })).not.toMatch(/apply/);
        expect(signInBody({ enabled: true, purpose: 'both', hasOpenings: true })).toMatch(/or to apply for an opening/);
        expect(signInBody({ enabled: true, purpose: 'both', hasOpenings: false })).toBe('Clients sign in to file and track a request. Members sign in to reach the ops deck.');
        expect(signInBody({ enabled: true, purpose: 'presence' })).not.toMatch(/Clients/);
        // One foot for both: the first-timer line; never "ask for a link" (the visitor already holds it).
        expect(signInFoot()).toBe('First time here? After Discord you’ll link your RSI handle. Takes about a minute.');
    });

    it('Every refusal names who can fix it and carries a title; the BANNED rows promise only what the notice carries', () => {
        for (const r of Object.values(REFUSALS)) {
            expect(r.who.length).toBeGreaterThan(0);
            expect(r.title.length).toBeGreaterThan(0);
        }
        expect(REFUSALS.org_unlisted.who).toMatch(/Nobody/);
        // The notice carries a reason and a duration; no date, no officer.
        const banned = `${REFUSALS.banned.what} ${REFUSALS.banned.do} ${REFUSALS.banned.who}`;
        expect(banned).not.toMatch(/officer/i);
        expect(banned).not.toMatch(/\bdate\b/i);
        expect(banned).not.toMatch(/delete/i);
        expect(REFUSALS.banned.what).toMatch(/reason/);
        expect(REFUSALS.banned.do).toMatch(/appeal once/);
        expect(REFUSALS.banned.title).toBe('Access Revoked');
    });
});

// ── One shell, two modes ────────────────────────────────────────────────────────

describe('one shell, two modes', () => {
    it('ON: the band with anchors and the chip, the hero, the plate + motto + MEMBERS/FOUNDED, the left column and the rail, the footer', () => {
        win.__PUBLIC_PAGE__ = onPayload();
        renderDoor();
        expect(shell()).toHaveAttribute('data-door-mode', 'on');
        expect(band()).toBeInTheDocument();
        expect(screen.getByTestId('door-band-name')).toHaveTextContent("Jim's Rescue");
        expect(screen.getByTestId('door-anchors')).toBeInTheDocument();
        expect(within(screen.getByTestId('door-anchors')).getByRole('link', { name: 'About' })).toHaveAttribute('href', '#about');
        expect(within(screen.getByTestId('door-anchors')).getByRole('link', { name: 'Services' })).toHaveAttribute('href', '#services');
        expect(within(screen.getByTestId('door-anchors')).getByRole('link', { name: 'Notices' })).toHaveAttribute('href', '#notices');
        expect(screen.getByTestId('door-hero')).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 1, name: "Jim's Rescue" })).toBeInTheDocument();
        expect(screen.getByTestId('door-motto')).toHaveTextContent('Nobody stays stranded');
        expect(screen.getByTestId('door-stat-members')).toHaveTextContent('412');
        expect(screen.getByTestId('door-stat-founded')).toHaveTextContent('2952');
        // The left column
        const main = screen.getByTestId('door-main');
        expect(within(main).getByRole('heading', { name: 'About' })).toBeInTheDocument();
        expect(within(main).getByText(/crewed medical and recovery flights/)).toBeInTheDocument();
        expect(within(screen.getByTestId('door-tags')).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['SEARCH & RESCUE', 'PVE', 'STANTON']);
        expect(noticeIn(main)).toHaveTextContent('Longer response times during Invictus');
        expect(within(main).getByRole('heading', { name: 'Services' })).toBeInTheDocument();
        expect(within(main).getByRole('heading', { level: 3, name: 'Medical Evac' })).toBeInTheDocument();
        expect(within(main).getByRole('button', { name: /Sign in to request/i })).toBeInTheDocument();
        expect(within(main).getByRole('heading', { name: 'What clients say' })).toBeInTheDocument();
        expect(within(main).getByText(/They found me in eleven minutes/)).toBeInTheDocument();
        // The attribution date as the canvas draws it (the mono label uppercases it), never ISO.
        expect(screen.getByTestId('door-testimonial-attribution')).toHaveTextContent('· Verified client · 09 Sep 2955');
        expect(main.textContent).not.toMatch(/2955-09-09/);
        // The rail: the card, AT A GLANCE (three rows, no "awake right now"), ELSEWHERE
        expect(within(rail()).getByTestId('door-signin-card')).toBeInTheDocument();
        const stats = within(rail()).getByTestId('door-stats');
        expect(within(stats).getByTestId('door-stat-pickup')).toHaveTextContent('6 min');
        expect(within(stats).getByTestId('door-stat-completed')).toHaveTextContent('1,284');
        expect(within(stats).getByTestId('door-stat-rating')).toHaveTextContent('4.7');
        expect(stats.textContent).not.toMatch(/awake/i);
        expect(within(rail()).getByRole('link', { name: /Discord/ })).toHaveAttribute('href', 'https://discord.gg/lyra');
        // The footer
        expect(footer()).toHaveTextContent(/Powered by My RSI Org/i);
        // The hosted service's terms bind nobody here.
        expect(within(footer()).queryByRole('link', { name: /Terms|Privacy/i })).toBeNull();
        // Nothing was fetched: the projection carried every card's rows.
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('OFF: the sign-in door, never the page: the org’s mark, name and motto beside the card, the Login Screen notices after it (one line under the org on a phone), the footer; no band, banner, hero plate, stats or section', () => {
        win.__PUBLIC_PAGE__ = offPayload({ heroImageUrl: 'https://cdn.example/banner.png', profileImageUrl: 'https://cdn.example/plate.png' });
        renderDoor();
        expect(shell()).toHaveAttribute('data-door-face', 'sign-in');
        expect(shell()).toHaveAttribute('data-door-mode', 'off');
        expect(screen.getByTestId('door-sign-in-grid')).toHaveAttribute('data-door-layout', 'split');
        // The split is the door's own container query, not the attribute alone: the root is the container and the grid takes
        // its two tracks at 48rem, each minmax(0, ..) so a long one-word name cannot widen its track and clip the card.
        expect(classesOf(shell())).toContain('@container');
        expect(classesOf(screen.getByTestId('door-sign-in-grid'))).toContain('@min-[48rem]:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]');
        // None of the public page: no band, no banner (even one the projection carries), no hero plate, no stats, no section.
        expect(band()).toBeNull();
        for (const id of ['door-band-row', 'door-band-signin', 'door-hero', 'door-plate-row', 'door-plate-hero', 'door-hero-stats', 'door-anchors', 'door-answering', 'door-main', 'door-body', 'door-rail']) {
            expect(screen.queryByTestId(id)).toBeNull();
        }
        expect(document.querySelector('img[src="https://cdn.example/banner.png"], img[src="https://cdn.example/plate.png"]')).toBeNull();
        expect(screen.queryByRole('heading', { name: 'About' })).toBeNull();
        expect(screen.queryByRole('heading', { name: 'Services' })).toBeNull();
        // The org: its branding mark, its name as the one h1, its motto.
        const identity = screen.getByTestId('door-identity');
        const mark = within(identity).getByTestId('door-plate-mark');
        expect(mark).toHaveAttribute('data-plate', 'image');
        expect(mark.querySelector('img')).toHaveAttribute('src', 'https://cdn.example/lodestar.png');
        expect(classesOf(mark).some((c) => c.startsWith('bg-linear'))).toBe(false);
        expect(within(identity).getByRole('heading', { level: 1, name: 'Lodestar' })).toBeInTheDocument();
        expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
        expect(within(identity).getByTestId('door-motto')).toHaveTextContent('Escort & convoy security');
        // The way in: the card at 420px, the private-page words, Discord the one button; the notices after it in the DOM
        // (open under the org on a wide door), and on a phone their one line under the org.
        const column = screen.getByTestId('door-card-column');
        expect(classesOf(column)).toContain('max-w-[420px]');
        const card = within(column).getByTestId('door-signin-card');
        expect(card).toHaveAttribute('data-door-card-mode', 'off');
        expect(screen.getAllByRole('button', { name: /Discord/i })).toHaveLength(1);
        const notices = within(screen.getByTestId('door-notices-open')).getByTestId('door-notices');
        expect(card.compareDocumentPosition(notices) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(within(identity).getByTestId('door-notice-line')).toHaveTextContent('Recruitment reopens 01 Oct');
        expect(noticeIn(notices)).toHaveTextContent('Recruitment reopens 01 Oct');
        expect(footer()).toHaveTextContent(/Powered by My RSI Org/i);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('OFF: with no mark the shield on the brand tile, and with no motto no motto line', () => {
        win.__PUBLIC_PAGE__ = offPayload({ org: { name: 'Lodestar', iconUrl: '' }, motto: '' });
        renderDoor();
        expect(screen.getByTestId('door-plate-mark')).toHaveAttribute('data-plate', 'glyph');
        expect(classesOf(screen.getByTestId('door-plate-mark'))).toContain('bg-linear-160');
        expect(screen.queryByTestId('door-motto')).toBeNull();
    });

    it('OFF: the sign-in door is the org’s own ground root, light or dark, and never touches <body>', () => {
        win.__PUBLIC_PAGE__ = offPayload();
        renderDoor({ theme: { accent: '#d94f5c', surface: 'light' } });
        expect(shell()).toHaveAttribute('data-door-face', 'sign-in');
        expect(shell()).toHaveAttribute('data-ground', 'light');
        expect(shell().style.getPropertyValue('--sf-brand')).toMatch(/^oklch\(/);
        expect(document.body.hasAttribute('data-ground')).toBe(false);
    });

    it('OFF: in a preview frame the sign-in door carries the strip, draws its sign-in inert and takes the frame’s height', () => {
        render(<SignInDoor payload={normalizeDoorPayload(offPayload())!} preview />);
        expect(screen.getByTestId('door-preview-strip')).toBeInTheDocument();
        expect(screen.getByTestId('door-signin-card')).toHaveTextContent('Continue with Discord');
        expect(screen.queryByRole('button', { name: /Discord/i })).toBeNull();
        expect(classesOf(shell())).not.toContain('min-h-dvh');
    });

    it('A failed sign-in is on the sign-in door before and after a published page lands, in the page’s words; dismissed, the page', async () => {
        let land = (_: unknown) => undefined as void;
        fetchMock.mockImplementation(() => new Promise((resolve) => { land = resolve; }));
        const view = renderDoor({ authError: 'Add this address to the Discord app.' });
        expect(shell()).toHaveAttribute('data-door-face', 'sign-in');
        expect(screen.getByTestId('door-signin-card')).toHaveAttribute('data-door-card-mode', 'off');
        await act(async () => { land({ ok: true, status: 200, json: async () => onPayload() }); });
        await waitFor(() => expect(screen.getByTestId('door-name')).toHaveTextContent("Jim's Rescue"));
        expect(shell()).toHaveAttribute('data-door-face', 'sign-in');
        expect(screen.getByTestId('door-auth-error')).toHaveTextContent('Add this address to the Discord app.');
        // The card's words describe the org: its page is published, so never "private".
        expect(screen.getByTestId('door-signin-card')).toHaveAttribute('data-door-card-mode', 'on');
        view.rerender(<OrgPublicPage onLoginClick={vi.fn()} branding={branding} authError={null} />);
        expect(shell()).toHaveAttribute('data-door-mode', 'on');
        expect(screen.queryByTestId('door-identity')).toBeNull();
    });

    it('ON: a published page is the page, never the sign-in door', () => {
        win.__PUBLIC_PAGE__ = onPayload();
        renderDoor();
        expect(shell()).toHaveAttribute('data-door-mode', 'on');
        expect(shell()).not.toHaveAttribute('data-door-face', 'sign-in');
        expect(screen.queryByTestId('door-identity')).toBeNull();
        expect(screen.getByTestId('door-band-row')).toBeInTheDocument();
        expect(screen.getByTestId('door-hero')).toBeInTheDocument();
    });

    it('with nothing injected it fetches the projection; a 404 falls back to the OFF door from the boot branding', async () => {
        renderDoor();
        await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/public?resource=page&slug='), expect.anything()));
        await waitFor(() => expect(screen.getByTestId('door-shell')).toHaveAttribute('data-door-mode', 'off'));
        expect(shell()).toHaveAttribute('data-door-face', 'sign-in');
        expect(screen.getByTestId('door-name')).toHaveTextContent('Boot Org');
        expect(screen.getByTestId('door-signin-card')).toBeInTheDocument();
    });

    it('with nothing injected and no answer yet the boot splash stands, 3 s at most; then the OFF door on the boot branding, which wears the page when it lands', async () => {
        vi.useFakeTimers();
        try {
            let land = (_: unknown) => undefined as void;
            fetchMock.mockImplementation(() => new Promise((resolve) => { land = resolve; }));
            renderDoor();
            // The boot's one node (lib/bootSplashMarkup.ts): the org's name as a <p>, never an h1 (the page owns the one h1).
            const splash = () => document.querySelector('[data-boot-splash]');
            expect(splash()).not.toBeNull();
            expect(splash()!.querySelector('.bs-name')).toHaveTextContent('Boot Org');
            expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
            await act(async () => { await vi.advanceTimersByTimeAsync(2_999); });
            expect(splash()).not.toBeNull();
            await act(async () => { await vi.advanceTimersByTimeAsync(1); });
            expect(splash()).toBeNull();
            expect(shell()).toHaveAttribute('data-door-mode', 'off');
            expect(shell()).toHaveAttribute('data-door-face', 'sign-in');
            expect(screen.getByTestId('door-name')).toHaveTextContent('Boot Org');
            expect(within(screen.getByTestId('door-signin-card')).getAllByRole('button').length).toBeGreaterThan(0);
            await act(async () => { land({ ok: true, status: 200, json: async () => onPayload() }); await vi.advanceTimersByTimeAsync(0); });
            expect(shell()).toHaveAttribute('data-door-mode', 'on');
            expect(screen.queryByTestId('door-identity')).toBeNull();
            expect(screen.getByTestId('door-band-name')).toHaveTextContent("Jim's Rescue");
            expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('resource=page'))).toHaveLength(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('a failed sign-in with nothing injected says so at once, and its dismissal never takes the door back to the splash', async () => {
        fetchMock.mockImplementation(() => new Promise(() => undefined));
        const view = renderDoor({ authError: 'Add this address to the Discord app.' });
        expect(screen.getByTestId('door-signin-card')).toHaveTextContent('Add this address to the Discord app.');
        expect(shell()).toHaveAttribute('data-door-face', 'sign-in');
        expect(screen.getByTestId('door-name')).toHaveTextContent('Boot Org');
        view.rerender(<OrgPublicPage onLoginClick={vi.fn()} branding={branding} authError={null} />);
        expect(screen.getByTestId('door-signin-card')).toBeInTheDocument();
        expect(screen.queryByText('Loading')).toBeNull();
    });

    it('with nothing injected and the server answering, it renders whatever the projection says', async () => {
        fetchMock.mockImplementation(async (url: string) => (
            url.includes('resource=page')
                ? { ok: true, status: 200, json: async () => onPayload({ answering: false }) }
                : { ok: false, status: 404, json: async () => ({}) }
        ));
        renderDoor();
        await waitFor(() => expect(screen.getByTestId('door-shell')).toHaveAttribute('data-door-mode', 'on'));
        expect(screen.getAllByTestId('door-answering')[0]).toHaveTextContent(/Nobody on duty right now/i);
    });
});

// ── The fold's fidelity pins (lens F) ──────────────────────────────────────────

describe('the pass’s density, pinned where jsdom can see it', () => {
    it('No element on the door carries two base font-weight utilities — every eyebrow is ONE weight, decided by the kit', () => {
        win.__PUBLIC_PAGE__ = onPayload({ purpose: 'both', openings: [{ id: 'o1', title: 'Pilot', department: 'Ops' }] });
        const page = renderDoor();
        noDoubles();
        // The section eyebrows, the notices eyebrow and the sign-in eyebrow are bold, and only bold.
        for (const name of ['About', 'Services', 'Openings', 'What clients say', 'At a glance', 'Elsewhere', "From Jim's Rescue", 'Sign in']) {
            const heading = screen.getByRole('heading', { name });
            expect(classesOf(heading)).toContain('font-bold');
            expect(classesOf(heading)).not.toContain('font-medium');
        }
        // The footer's POWERED BY is the one label the canvas draws at 400 — one utility, too.
        expect(classesOf(within(footer()).getByText(/Powered by/i))).toContain('font-normal');
        page.unmount();

        // The auth-error eyebrow, and the refusal name and the ban's labels, likewise.
        renderDoor({ authError: 'Discord rejected the redirect URI.' });
        noDoubles();
        expect(classesOf(screen.getByText('Login failed'))).toContain('font-bold');
        expect(classesOf(screen.getByText('Login failed'))).not.toContain('font-medium');
    });

    it('The shell root is an @container and no viewport-prefixed utility remains anywhere in the door', () => {
        win.__PUBLIC_PAGE__ = onPayload({ purpose: 'both', openings: [{ id: 'o1', title: 'Pilot', department: 'Ops' }] });
        renderDoor();
        expect(classesOf(shell())).toContain('@container');
        const viewportBound = everyElement(shell()).flatMap((el) => classesOf(el).filter((c) => VIEWPORT_VARIANT.test(c)));
        expect(viewportBound).toEqual([]);
        expect(classesOf(screen.getByTestId('door-body'))).toContain('@min-[64rem]:grid-cols-[minmax(0,1.95fr)_minmax(0,1fr)]');
        expect(classesOf(screen.getByTestId('door-hero'))).toContain('@min-[40rem]:h-[214px]');
        expect(classesOf(screen.getByTestId('door-anchors'))).toContain('@min-[48rem]:flex');
    });

    it('The answering chip is the BOXED dot — border, tint and the disc — and the disc pulses only for Answering now', () => {
        win.__PUBLIC_PAGE__ = onPayload({ answering: true });
        const first = renderDoor();
        for (const chip of screen.getAllByTestId('door-answering')) {
            const cls = classesOf(chip);
            expect(cls).toContain('border');
            expect(cls).toContain('bg-ok/10');
            expect(cls).toContain('border-ok/30');
            expect(cls).toContain('[&>span:first-child]:animate-pulse-live');
            // The disc is the first child, in the tone hue, ahead of the word.
            const disc = chip.firstElementChild as HTMLElement;
            expect(disc.tagName).toBe('SPAN');
            expect(disc).toHaveAttribute('aria-hidden', 'true');
            expect(classesOf(disc)).toContain('rounded-full');
        }
        first.unmount();

        win.__PUBLIC_PAGE__ = onPayload({ answering: false });
        renderDoor();
        const chip = screen.getAllByTestId('door-answering')[0];
        expect(classesOf(chip)).toContain('border');
        expect(classesOf(chip)).toContain('rounded-[5px]');
        expect(classesOf(chip)).not.toContain('[&>span:first-child]:animate-pulse-live');
    });

    it('The page owns the document height and the preview does not; the rail is capped at 420px until lg', () => {
        win.__PUBLIC_PAGE__ = onPayload();
        const page = renderDoor();
        expect(classesOf(shell())).toContain('min-h-dvh');
        const aside = classesOf(rail());
        expect(aside).toContain('max-w-[420px]');
        expect(aside).toContain('mx-auto');
        expect(aside).toContain('@min-[64rem]:max-w-none');
        page.unmount();

        const payload = normalizeDoorPayload(onPayload())!;
        render(<DoorShell payload={payload} slug="lyra" preview />);
        expect(classesOf(screen.getByTestId('door-shell'))).not.toContain('min-h-dvh');
        expect(screen.getByTestId('door-preview-strip')).toHaveTextContent(/Preview · what a visitor sees/i);
        // The preview's sign-in is drawn inert: no button anywhere, nothing to click.
        expect(screen.queryByRole('button', { name: /Discord/i })).toBeNull();
        expect(screen.getByTestId('door-signin-button').tagName).toBe('SPAN');
    });

    it('OPENINGS’ `Open` is the registered status word, drawn through StatusChip', () => {
        win.__PUBLIC_PAGE__ = onPayload({ purpose: 'recruiting', openings: [{ id: 'o1', title: 'Cutlass Red pilot', department: 'Medical' }] });
        renderDoor();
        const row = within(screen.getByTestId('door-openings')).getByRole('listitem');
        const open = within(row).getByText('Open');
        expect(open.closest('[data-status]')).toHaveAttribute('data-status', 'Open');
        expect(classesOf(open.closest('[data-status]') as HTMLElement)).toContain('text-ok');
    });

    it('Nothing read as a sentence goes below 12px — the foot is text-xs', () => {
        win.__PUBLIC_PAGE__ = onPayload();
        renderDoor();
        for (const id of ['door-signin-foot']) {
            const cls = classesOf(screen.getByTestId(id));
            expect(cls).toContain('text-xs');
            expect(cls.some((c) => /^text-\[1[01](?:\.\d+)?px\]$/.test(c))).toBe(false);
        }
    });

    it('The door signs every notice with the org, on and off, and never prints a member even if a payload carried one', () => {
        for (const payload of [onPayload(), offPayload()]) {
            win.__PUBLIC_PAGE__ = payload;
            const door = renderDoor();
            const row = noticeIn(screen.getByTestId('door-notices'));
            expect(row.querySelector('[data-signed-line]')?.textContent).toMatch(/^Posted \S/);
            expect(row.textContent).not.toMatch(/Posted by/);
            expect(row.textContent).not.toMatch(/AUTH/);
            door.unmount();
        }
        // A projection that (wrongly) carried an author still prints the org's name, never the member's.
        const leaky = { ...notice('n9', 'Longer response times'), author: 'Mira Sovik', audience: ['Login Screen'], expiryDate: new Date(Date.now() + 3 * 3_600_000).toISOString() } as unknown as Announcement;
        win.__PUBLIC_PAGE__ = onPayload({ notices: [leaky] });
        renderDoor();
        const row = noticeIn(screen.getByTestId('door-notices'));
        expect(row.querySelector('[data-signed-line]')?.textContent).toMatch(/^Posted \S/);
        expect(row.textContent).not.toMatch(/Posted by|Jim's Rescue/);
        expect(row).toHaveTextContent(/Up until/);
        expect(row.textContent).not.toMatch(/Mira Sovik/);
        expect(row.textContent).not.toMatch(/EXPIRES/);
    });
});

// ── The chip ────────────────────────────────────────────────────────────────────

describe('the answering chip (1e — a word, never a number)', () => {
    it('true ⇒ ANSWERING NOW in ok with the pulse', () => {
        win.__PUBLIC_PAGE__ = onPayload({ answering: true });
        renderDoor();
        const chips = screen.getAllByTestId('door-answering');
        // Drawn once for the band and once for the plate row (phone), the same word both times.
        expect(chips.length).toBeGreaterThan(0);
        for (const chip of chips) {
            expect(chip).toHaveTextContent(/Answering now/i);
            expect(chip).toHaveAttribute('data-answering', 'true');
            expect(chip.className).toMatch(/text-ok/);
            expect(chip.className).toMatch(/animate-pulse-live/);
        }
    });

    it('false ⇒ NOBODY ON DUTY RIGHT NOW, mute, no pulse', () => {
        win.__PUBLIC_PAGE__ = onPayload({ answering: false });
        renderDoor();
        const chip = screen.getAllByTestId('door-answering')[0];
        expect(chip).toHaveTextContent(/Nobody on duty right now/i);
        expect(chip).toHaveAttribute('data-answering', 'false');
        expect(chip.className).toMatch(/text-mute/);
        expect(chip.className).not.toMatch(/animate-pulse-live/);
    });

    it('null ⇒ no chip at all, and no number anywhere on the page', () => {
        win.__PUBLIC_PAGE__ = onPayload({ answering: null, memberCount: null, founded: null });
        const { container } = renderDoor();
        expect(screen.queryByTestId('door-answering')).toBeNull();
        expect(container.textContent).not.toMatch(/on duty/i);
        expect(container.textContent).not.toMatch(/awake/i);
    });
});

// ── The purpose ───────────────────────────────────────────────────

describe('what the purpose governs', () => {
    const openings = [{ id: 'o1', title: 'Cutlass Red pilot', department: 'Medical' }, { id: 'o2', title: 'Dispatcher', department: 'Ops' }];

    it('recruiting: OPENINGS with SIGN IN TO APPLY; no services, no testimonials, no chip, no services anchor', () => {
        win.__PUBLIC_PAGE__ = onPayload({ purpose: 'recruiting', openings, answering: true });
        renderDoor();
        const main = screen.getByTestId('door-main');
        expect(within(main).getByRole('heading', { name: 'Openings' })).toBeInTheDocument();
        expect(within(screen.getByTestId('door-openings')).getAllByRole('listitem')).toHaveLength(2);
        expect(within(main).getByText('Cutlass Red pilot')).toBeInTheDocument();
        expect(within(main).getByRole('button', { name: /Sign in to apply/i })).toBeInTheDocument();
        expect(within(main).queryByRole('heading', { name: 'Services' })).toBeNull();
        expect(within(main).queryByRole('heading', { name: 'What clients say' })).toBeNull();
        expect(screen.queryByTestId('door-answering')).toBeNull();
        const anchors = screen.getByTestId('door-anchors');
        expect(within(anchors).queryByRole('link', { name: 'Services' })).toBeNull();
        expect(within(anchors).getByRole('link', { name: 'Openings' })).toHaveAttribute('href', '#openings');
        // The rail still carries the glance and the links: every mode renders them.
        expect(screen.getByTestId('door-stats')).toBeInTheDocument();
        expect(screen.getByTestId('door-links')).toBeInTheDocument();
        // With an opening on the page, the card invites the application.
        expect(screen.getByTestId('door-signin-body')).toHaveTextContent('Sign in to apply for an opening. Members sign in to reach the ops deck.');
    });

    it('Recruiting with no Open posting draws no OPENINGS — and the card does not invite an application the page shows no way into', () => {
        win.__PUBLIC_PAGE__ = onPayload({ purpose: 'recruiting', openings: [], answering: true });
        renderDoor();
        expect(screen.queryByRole('heading', { name: 'Openings' })).toBeNull();
        expect(screen.queryByRole('button', { name: /Sign in to apply/i })).toBeNull();
        expect(screen.getByTestId('door-signin-body')).toHaveTextContent('Members sign in to reach the ops deck.');
        expect(screen.getByTestId('door-signin-body').textContent).not.toMatch(/apply/i);
    });

    it('both: services, testimonials, openings and the chip all render', () => {
        win.__PUBLIC_PAGE__ = onPayload({ purpose: 'both', openings, answering: true });
        renderDoor();
        const main = screen.getByTestId('door-main');
        expect(within(main).getByRole('heading', { name: 'Services' })).toBeInTheDocument();
        expect(within(main).getByRole('heading', { name: 'Openings' })).toBeInTheDocument();
        expect(within(main).getByRole('heading', { name: 'What clients say' })).toBeInTheDocument();
        expect(screen.getAllByTestId('door-answering').length).toBeGreaterThan(0);
        expect(screen.getByTestId('door-signin-body')).toHaveTextContent(/or to apply/);
    });

    it('both with no Open posting: the card speaks of requests only', () => {
        win.__PUBLIC_PAGE__ = onPayload({ purpose: 'both', openings: [], answering: true });
        renderDoor();
        expect(screen.getByTestId('door-signin-body')).toHaveTextContent('Clients sign in to file and track a request. Members sign in to reach the ops deck.');
        expect(screen.getByTestId('door-signin-body').textContent).not.toMatch(/apply/i);
    });

    it('presence: about, notices and the rail only', () => {
        win.__PUBLIC_PAGE__ = onPayload({ purpose: 'presence', openings, answering: true });
        renderDoor();
        const main = screen.getByTestId('door-main');
        expect(within(main).getByRole('heading', { name: 'About' })).toBeInTheDocument();
        expect(noticeIn(main)).toBeInTheDocument();
        expect(within(main).queryByRole('heading', { name: 'Services' })).toBeNull();
        expect(within(main).queryByRole('heading', { name: 'Openings' })).toBeNull();
        expect(within(main).queryByRole('heading', { name: 'What clients say' })).toBeNull();
        expect(screen.queryByTestId('door-answering')).toBeNull();
        expect(screen.getByTestId('door-signin-body')).toHaveTextContent('Members sign in to reach the ops deck.');
    });

    it('client_services: no OPENINGS even when the server sent rows it should not have', () => {
        win.__PUBLIC_PAGE__ = onPayload({ purpose: 'client_services', openings });
        renderDoor();
        expect(screen.queryByRole('heading', { name: 'Openings' })).toBeNull();
        expect(screen.queryByText('Cutlass Red pilot')).toBeNull();
    });

    it('a module switched off removes its card whatever the purpose (stats, links, services, testimonials)', () => {
        win.__PUBLIC_PAGE__ = onPayload({ modules: { stats: false, testimonials: false, services: false, links: false } });
        renderDoor();
        expect(screen.queryByRole('heading', { name: 'Services' })).toBeNull();
        expect(screen.queryByRole('heading', { name: 'What clients say' })).toBeNull();
        expect(screen.queryByTestId('door-stats')).toBeNull();
        expect(screen.queryByTestId('door-links')).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

// ── The plate's two stats ───────────────────────────────────────────────────────

describe('MEMBERS and FOUNDED (each only when present)', () => {
    it('both null ⇒ no stats block; one present ⇒ only that one', () => {
        win.__PUBLIC_PAGE__ = onPayload({ memberCount: null, founded: null });
        const first = renderDoor();
        expect(screen.queryByTestId('door-hero-stats')).toBeNull();
        first.unmount();

        win.__PUBLIC_PAGE__ = onPayload({ memberCount: null, founded: 2952 });
        renderDoor();
        expect(screen.getByTestId('door-hero-stats')).toBeInTheDocument();
        expect(screen.queryByTestId('door-stat-members')).toBeNull();
        expect(screen.getByTestId('door-stat-founded')).toHaveTextContent('2952');
    });

    it('the median pickup reads a dash when the server has no honest number, and the home’s spelling above an hour', () => {
        win.__PUBLIC_PAGE__ = onPayload({ stats: { medianPickupMinutes: null, totalCompleted: 3, avgRatingTimes10: 0, last30Completed: 1 } });
        const first = renderDoor();
        expect(screen.getByTestId('door-stat-pickup')).toHaveTextContent('·');
        expect(screen.getByTestId('door-stat-rating')).toHaveTextContent('·');
        first.unmount();

        win.__PUBLIC_PAGE__ = onPayload({ stats: { medianPickupMinutes: 90, totalCompleted: 3, avgRatingTimes10: 0, last30Completed: 1 } });
        renderDoor();
        expect(screen.getByTestId('door-stat-pickup')).toHaveTextContent('1 h 30 min');
        expect(screen.getByTestId('door-stat-pickup').textContent).not.toMatch(/2h/);
    });
});

// ── The sign-in card ────────────────────────────────────────────────────────────

describe('the sign-in card (the LoginView auth error, carried)', () => {
    it('ON: the client_services body and the first-timer foot; the button reads CONTINUE WITH DISCORD', () => {
        win.__PUBLIC_PAGE__ = onPayload();
        renderDoor();
        const card = screen.getByTestId('door-signin-card');
        expect(card).toHaveAttribute('data-door-card-mode', 'on');
        expect(within(card).getByTestId('door-signin-body')).toHaveTextContent('Clients sign in to file and track a request. Members sign in to reach the ops deck.');
        expect(within(card).getByTestId('door-signin-foot')).toHaveTextContent(/link your RSI handle/);
        expect(within(card).getByRole('button', { name: /Continue with Discord/i })).toBeInTheDocument();
        expect(within(card).queryByRole('link', { name: 'Terms' })).toBeNull();
    });

    it('OFF: the private-page body is v15’s sign-in sentence and the foot is the first-timer line, never "ask for a link"', () => {
        win.__PUBLIC_PAGE__ = offPayload();
        renderDoor();
        const card = screen.getByTestId('door-signin-card');
        expect(card).toHaveAttribute('data-door-card-mode', 'off');
        expect(within(card).getByTestId('door-signin-body')).toHaveTextContent('Sign in with Discord to submit a service request, join the org, or access restricted areas.');
        expect(within(card).getByTestId('door-signin-foot')).toHaveTextContent(/link your RSI handle/);
        expect(card.textContent).not.toMatch(/already inside|ask them for a link|not listed/i);
    });

    it('/login forces the OFF SHAPE on a page that is ON — no anchors, no left column — but the card keeps the ORG’s copy: never "private", never "not listed"', () => {
        win.__PUBLIC_PAGE__ = onPayload({ listed: true });
        renderDoor({ forceOff: true });
        expect(shell()).toHaveAttribute('data-door-mode', 'off');
        expect(screen.queryByTestId('door-anchors')).toBeNull();
        expect(screen.queryByTestId('door-main')).toBeNull();
        expect(screen.queryByTestId('door-answering')).toBeNull();
        const card = screen.getByTestId('door-signin-card');
        expect(card).toHaveAttribute('data-door-card-mode', 'on');
        expect(within(card).getByTestId('door-signin-body')).toHaveTextContent('Clients sign in to file and track a request. Members sign in to reach the ops deck.');
        expect(within(card).getByTestId('door-signin-foot')).toHaveTextContent(/link your RSI handle/);
        expect(card.textContent).not.toMatch(/private/i);
        expect(card.textContent).not.toMatch(/not listed/i);
        // The notices still ride along under the card.
        expect(noticeIn(rail())).toBeInTheDocument();
    });

    it('A failed sign-in at a published org is the sign-in door, whatever the document carried, in the page’s words: the card leads the way in, the retry button takes focus, and dismissing restores the page', () => {
        win.__PUBLIC_PAGE__ = onPayload();
        const onDismissAuthError = vi.fn();
        const { onLoginClick, rerender } = renderDoor({ authError: 'Discord rejected the redirect URI.', onDismissAuthError });
        // The face comes from the failure, never from the page having been injected (the same door as with nothing in hand).
        expect(shell()).toHaveAttribute('data-door-face', 'sign-in');
        for (const id of ['door-band-row', 'door-hero', 'door-plate-row', 'door-main', 'door-anchors', 'door-answering']) expect(screen.queryByTestId(id)).toBeNull();
        for (const id of ['about', 'services', 'openings', 'testimonials']) expect(document.getElementById(id)).toBeNull();
        expect(screen.getByTestId('door-name')).toHaveTextContent("Jim's Rescue");
        const column = screen.getByTestId('door-card-column');
        const card = screen.getByTestId('door-signin-card');
        // The org's ON copy stays.
        expect(card).toHaveAttribute('data-door-card-mode', 'on');
        // DOM order: the card first in the way in, the notices after it.
        expect(column.firstElementChild).toContainElement(card);
        expect(card.compareDocumentPosition(screen.getByTestId('door-notices')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        // The error, in the card, with TRY AGAIN focused.
        const err = within(card).getByTestId('door-auth-error');
        expect(err).toHaveAttribute('role', 'alert');
        expect(err).toHaveTextContent(/Login failed/i);
        expect(err).toHaveTextContent('Discord rejected the redirect URI.');
        expect(within(card).queryByRole('button', { name: /Continue with Discord/i })).toBeNull();
        const retry = within(card).getByRole('button', { name: /Try again/i });
        expect(document.activeElement).toBe(retry);
        fireEvent.click(within(err).getByRole('button', { name: 'Dismiss' }));
        expect(onDismissAuthError).toHaveBeenCalledTimes(1);
        fireEvent.click(retry);
        expect(onDismissAuthError).toHaveBeenCalledTimes(2);
        expect(onLoginClick).toHaveBeenCalledTimes(1);
        // The retry is still the page's own control: it stashes the page.
        expect(window.sessionStorage.getItem(ARRIVAL_DOOR_KEY)).toBe('public_page');
        // Cleared, the ON page returns whole.
        rerender(<OrgPublicPage onLoginClick={onLoginClick} branding={branding} authError={null} onDismissAuthError={onDismissAuthError} />);
        expect(shell()).toHaveAttribute('data-door-mode', 'on');
        expect(shell()).not.toHaveAttribute('data-door-face', 'sign-in');
        expect(screen.getByTestId('door-main')).toBeInTheDocument();
        expect(screen.queryByTestId('door-auth-error')).toBeNull();
    });
});

// ── The arrival door ─────────────────────────────────────────────────────

describe('the arrival door is stashed before login()', () => {
    it('every sign-in on the ON page stashes public_page: the band, the card, SIGN IN TO REQUEST', () => {
        win.__PUBLIC_PAGE__ = onPayload();
        const { onLoginClick } = renderDoor();
        expect(window.sessionStorage.getItem(ARRIVAL_DOOR_KEY)).toBeNull();

        fireEvent.click(screen.getByTestId('door-band-signin'));
        expect(window.sessionStorage.getItem(ARRIVAL_DOOR_KEY)).toBe('public_page');
        expect(onLoginClick).toHaveBeenCalledTimes(1);

        window.sessionStorage.clear();
        fireEvent.click(screen.getByTestId('door-signin-button'));
        expect(window.sessionStorage.getItem(ARRIVAL_DOOR_KEY)).toBe('public_page');
        expect(onLoginClick).toHaveBeenCalledTimes(2);

        window.sessionStorage.clear();
        fireEvent.click(screen.getByRole('button', { name: /Sign in to request/i }));
        expect(window.sessionStorage.getItem(ARRIVAL_DOOR_KEY)).toBe('public_page');
        expect(onLoginClick).toHaveBeenCalledTimes(3);
    });

    it('a visitor who arrived with ?from=directory stashes directory', () => {
        window.history.replaceState({}, '', '/?from=directory');
        win.__PUBLIC_PAGE__ = onPayload();
        renderDoor();
        fireEvent.click(screen.getByTestId('door-signin-button'));
        expect(window.sessionStorage.getItem(ARRIVAL_DOOR_KEY)).toBe('directory');
    });

    it('The sign-in door of a private org stashes NOTHING — nobody came through a public page — and its one button signs in', () => {
        win.__PUBLIC_PAGE__ = offPayload();
        const { onLoginClick } = renderDoor();
        expect(screen.queryByTestId('door-band-signin')).toBeNull();
        fireEvent.click(screen.getByTestId('door-signin-button'));
        expect(window.sessionStorage.getItem(ARRIVAL_DOOR_KEY)).toBeNull();
        expect(onLoginClick).toHaveBeenCalledTimes(1);
    });

    it('/login (the internal bypass) stashes NOTHING, even on a published org', () => {
        win.__PUBLIC_PAGE__ = onPayload();
        const { onLoginClick } = renderDoor({ forceOff: true });
        fireEvent.click(screen.getByTestId('door-signin-button'));
        expect(window.sessionStorage.getItem(ARRIVAL_DOOR_KEY)).toBeNull();
        expect(onLoginClick).toHaveBeenCalledTimes(1);
    });

    it('the lazy services card (fetched when the projection did not carry rows) wires its button the same way', async () => {
        fetchMock.mockImplementation(async (url: string) => (
            url.includes('resource=services')
                ? { ok: true, status: 200, json: async () => ({ items: [{ name: 'Escort', icon: '', color: '', description: 'Two fighters.' }] }) }
                : { ok: false, status: 404, json: async () => ({}) }
        ));
        win.__PUBLIC_PAGE__ = onPayload({ services: undefined });
        const { onLoginClick } = renderDoor();
        const btn = await screen.findByRole('button', { name: /Sign in to request/i });
        expect(screen.getByText('Escort')).toBeInTheDocument();
        fireEvent.click(btn);
        expect(window.sessionStorage.getItem(ARRIVAL_DOOR_KEY)).toBe('public_page');
        expect(onLoginClick).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('resource=services'), expect.anything());
    });
});

// ── The refusals ────────────────────────────────────────────────────────

describe('when the door does not open', () => {
    const banNotice: BanNotice = {
        banId: 7,
        reason: 'Repeated no-shows on accepted contracts.',
        expiresAt: null,
        bannedAt: '2026-09-01T00:00:00.000Z',
        decidedBy: null,
        appealStatus: null,
        canAppeal: true,
        appealedAt: null,
        appealDecidedAt: null,
        declineReason: null,
    };

    it('ORG OFFLINE with nothing injected paints AT ONCE from the boot branding, with no fetch: the refusal in the card’s place — the glyph box, the eyebrow, the title, the three rows — the band and the footer, no sign-in anywhere', () => {
        renderDoor({ refusal: { kind: 'org_offline' } });
        // Synchronous: the shell is there on the first render, and nothing was asked of the server.
        expect(screen.getByTestId('door-shell')).toBeInTheDocument();
        expect(fetchMock).not.toHaveBeenCalled();
        // A suspended org's page is never served, so the refusal stands on the sign-in door, in the card's 420px.
        expect(shell()).toHaveAttribute('data-door-face', 'sign-in');
        expect(screen.getByTestId('door-name')).toHaveTextContent('Boot Org');
        expect(screen.queryByTestId('door-hero')).toBeNull();
        expect(within(screen.getByTestId('door-card-column')).getByTestId('door-refusal-card')).toBeInTheDocument();
        expect(classesOf(screen.getByTestId('door-card-column'))).toContain('max-w-[420px]');
        const card = screen.getByTestId('door-refusal-card');
        expect(card).toHaveAttribute('data-refusal', 'org_offline');
        expect(within(card).getByTestId('door-refusal-glyph')).toBeInTheDocument();
        expect(classesOf(within(card).getByTestId('door-refusal-glyph'))).toContain('size-11');
        expect(within(card).getByTestId('door-refusal-name')).toHaveTextContent(/Org offline/i);
        expect(within(card).getByRole('heading', { name: REFUSALS.org_offline.title })).toBeInTheDocument();
        expect(classesOf(within(card).getByTestId('door-refusal-title'))).toContain('text-[19px]');
        expect(card).toHaveTextContent(REFUSALS.org_offline.what);
        expect(card).toHaveTextContent(REFUSALS.org_offline.do);
        expect(card).toHaveTextContent(REFUSALS.org_offline.who);
        expect(card).toHaveTextContent(/What happened/i);
        expect(card).toHaveTextContent(/What you can do/i);
        expect(card).toHaveTextContent(/Who can fix it/i);
        // The sign-in card is REPLACED, not joined; nothing on the page signs in.
        expect(screen.queryByTestId('door-signin-card')).toBeNull();
        expect(screen.queryByTestId('door-band-signin')).toBeNull();
        expect(screen.queryByRole('button', { name: /Discord/i })).toBeNull();
        expect(screen.queryByTestId('door-answering')).toBeNull();
        expect(footer()).toHaveTextContent(/Powered by My RSI Org/i);
        // The one action SuspendedView offered: clear a stale local session.
        fireEvent.click(within(card).getByRole('button', { name: /Sign out/i }));
        expect(h.logout).toHaveBeenCalledTimes(1);
    });

    it('ORG OFFLINE with the SSR’s OFF projection injected wears it (the org’s own name), still with no fetch', () => {
        win.__PUBLIC_PAGE__ = offPayload();
        renderDoor({ refusal: { kind: 'org_offline' } });
        expect(screen.getByTestId('door-name')).toHaveTextContent('Lodestar');
        expect(screen.getByTestId('door-refusal-card')).toHaveAttribute('data-refusal', 'org_offline');
        expect(fetchMock).not.toHaveBeenCalled();
        // Only the ban wall widens the slot; the offline refusal is a card, in the card's 420px, beside the org.
        expect(screen.getByTestId('door-sign-in-grid')).toHaveAttribute('data-door-layout', 'split');
        expect(classesOf(screen.getByTestId('door-card-column'))).toContain('max-w-[420px]');
    });

    it('BANNED with nothing injected (a document that carried the session cookie): the wall paints at once on the sign-in door, on the boot branding, then wears the org’s name when the page lands, staying on the sign-in door; an appeal being written is not lost', async () => {
        let land = (_: unknown) => undefined as void;
        fetchMock.mockImplementation(() => new Promise((resolve) => { land = resolve; }));
        renderDoor({ refusal: { kind: 'banned', notice: banNotice } });
        expect(shell()).toHaveAttribute('data-door-face', 'sign-in');
        expect(screen.getByTestId('door-name')).toHaveTextContent('Boot Org');
        // The wall takes the one column at its 1,080px, the org's name above it.
        expect(screen.getByTestId('door-sign-in-grid')).toHaveAttribute('data-door-layout', 'wall');
        expect(classesOf(screen.getByTestId('door-sign-in-grid')).some((c) => c.startsWith('@min-[48rem]:grid-cols-'))).toBe(false);
        expect(classesOf(screen.getByTestId('door-card-column'))).toContain('max-w-[1080px]');
        expect(screen.queryByTestId('door-signin-card')).toBeNull();
        expect(screen.queryByRole('button', { name: /Discord/i })).toBeNull();
        const body = screen.getByTestId('door-banned-body');
        expect(body).toHaveTextContent('Repeated no-shows on accepted contracts.');
        expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([expect.stringContaining('/api/public?resource=page&slug=')]);
        fireEvent.click(within(body).getByRole('button', { name: /Appeal this ban/i }));
        fireEvent.change(within(body).getByLabelText(/Your appeal/i), { target: { value: 'I was stranded myself.' } });
        land({ ok: true, status: 200, json: async () => onPayload() });
        await waitFor(() => expect(screen.getByTestId('door-name')).toHaveTextContent("Jim's Rescue"));
        // The org's name and notices, never the page: the face does not jump under the reader, and the words typed are still there.
        expect(shell()).toHaveAttribute('data-door-face', 'sign-in');
        expect(shell()).toHaveAttribute('data-door-mode', 'off');
        expect(screen.queryByTestId('door-main')).toBeNull();
        expect(screen.queryByTestId('door-hero')).toBeNull();
        expect(within(screen.getByTestId('door-banned-body')).getByLabelText(/Your appeal/i)).toHaveValue('I was stranded myself.');
        expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('resource=page'))).toHaveLength(1);
    });

    it('BANNED where the page cannot be read keeps the boot branding', async () => {
        renderDoor({ refusal: { kind: 'banned', notice: banNotice } });
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        await Promise.resolve();
        expect(screen.getByTestId('door-name')).toHaveTextContent('Boot Org');
        expect(screen.getByTestId('door-banned-body')).toBeInTheDocument();
    });

    it('BANNED at a published org (the page injected): the wall on the sign-in door, as with nothing injected: what happened, the facts, the routes', () => {
        win.__PUBLIC_PAGE__ = onPayload();
        renderDoor({ refusal: { kind: 'banned', notice: banNotice } });
        // The org's name and colour still round it, and none of the page beside a refusal.
        expect(shell()).toHaveAttribute('data-door-face', 'sign-in');
        expect(screen.getByTestId('door-name')).toHaveTextContent("Jim's Rescue");
        for (const id of ['door-band-row', 'door-hero', 'door-plate-row', 'door-main', 'door-answering']) expect(screen.queryByTestId(id)).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
        const card = screen.getByTestId('door-refusal-card');
        expect(card).toHaveAttribute('data-refusal', 'banned');
        expect(within(card).getByTestId('ban-wall-kind')).toHaveTextContent("Org ban · Jim's Rescue");
        expect(within(card).getByRole('heading', { name: "Jim's Rescue has locked you out." })).toBeInTheDocument();
        noDoubles();
        const body = within(card).getByTestId('door-banned-body');
        expect(body).toHaveTextContent('Repeated no-shows on accepted contracts.');
        expect(body).toHaveTextContent('Permanent. This ban has no end date.');
        expect(screen.queryByTestId('door-signin-card')).toBeNull();
        expect(screen.queryByTestId('door-band-signin')).toBeNull();
        // 16b draws the wall across the door's one column, not in the sign-in card's 420px.
        expect(screen.getByTestId('door-sign-in-grid')).toHaveAttribute('data-door-layout', 'wall');
        expect(classesOf(screen.getByTestId('door-card-column'))).toContain('max-w-[1080px]');
        expect(classesOf(screen.getByTestId('door-card-column'))).not.toContain('max-w-[420px]');
        // The three routes, and no fourth (16c): appeal once, delete the account, sign out.
        expect(within(body).getAllByRole('button').map((b) => b.getAttribute('data-route')).filter(Boolean)).toEqual(['appeal', 'delete', 'signout']);
        // The appeal: one, self-scoped, through ban:submit_appeal.
        fireEvent.click(within(body).getByRole('button', { name: /Appeal this ban/i }));
        const ta = within(body).getByLabelText(/Your appeal/i);
        fireEvent.change(ta, { target: { value: 'I was stranded myself.' } });
        h.rpcAction.mockResolvedValueOnce({});
        fireEvent.click(within(body).getByRole('button', { name: /Submit appeal/i }));
        return waitFor(() => {
            expect(h.rpcAction).toHaveBeenCalledWith('ban:submit_appeal', { statement: 'I was stranded myself.' });
            expect(body).toHaveTextContent('Your appeal is open.');
            expect(body).toHaveTextContent(/Appeal submitted/);
            expect(within(body).queryByRole('button', { name: /Appeal this ban/i })).toBeNull();
        });
    });

    it('BANNED with a declined appeal shows the reason the decider gave and that the decision is final; none when none came', () => {
        win.__PUBLIC_PAGE__ = offPayload();
        const declined = { ...banNotice, canAppeal: false, appealStatus: 'rejected' as const, appealDecidedAt: '2026-09-10T00:00:00.000Z', declineReason: 'The ops log shows the abuse continued.' };
        const { unmount } = renderDoor({ refusal: { kind: 'banned', notice: declined } });
        const body = screen.getByTestId('door-banned-body');
        expect(body).toHaveTextContent(/Appeal declined/);
        expect(body).toHaveTextContent('The decision is final.');
        expect(within(body).getByTestId('door-appeal-decline-reason')).toHaveTextContent('The ops log shows the abuse continued.');
        unmount();
        renderDoor({ refusal: { kind: 'banned', notice: { ...declined, declineReason: null } } });
        expect(within(screen.getByTestId('door-banned-body')).queryByTestId('door-appeal-decline-reason')).toBeNull();
    });

    it('BANNED with an expiry counts down in words; sign out calls logout', () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-09-21T12:00:00.000Z'));
            win.__PUBLIC_PAGE__ = offPayload();
            renderDoor({ refusal: { kind: 'banned', notice: { ...banNotice, expiresAt: '2026-09-21T13:30:05.000Z', canAppeal: false, appealStatus: 'rejected' } } });
            const body = screen.getByTestId('door-banned-body');
            expect(within(body).getByTestId('ban-wall-clock')).toHaveTextContent('1 hour, 30 minutes left on this org’s clock.');
            act(() => { vi.advanceTimersByTime(60_000); });
            expect(within(body).getByTestId('ban-wall-clock')).toHaveTextContent('1 hour, 29 minutes left');
            expect(body).toHaveTextContent(/Appeal declined/);
            expect(within(body).queryByRole('button', { name: /Appeal this ban/i })).toBeNull();
            fireEvent.click(within(body).getByRole('button', { name: /Sign out/i }));
            expect(h.logout).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });
});
