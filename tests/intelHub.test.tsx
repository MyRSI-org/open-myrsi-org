import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react';

// =============================================================================
// The Intelligence hub as the situation room. The watch board page leads with the worst live bulletin this reader was sent,
// its window running down; the other live ones and the open advisories beside it; This week from the Index's own figures; the
// watchlist. Owed work is the Review queue's: the hub keeps one line, an officer's waiting count. Every rule below fails if
// it is undone: the hero's pick and its window, Reduce motion (nothing moves, the minutes still change), nothing withheld
// named or counted, the waiting line for intel:verify alone, the desk's reads never made here, This week never a 0 it could
// not read, and the order the phone stacks it in.
// =============================================================================

const h = vi.hoisted(() => ({
    answers: {} as Record<string, unknown>,
    fail: {} as Record<string, number>,
    calls: [] as string[],
    rpc: vi.fn(),
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.calls.push(q);
            const key = q.split('&')[0];
            if (h.fail[key] !== undefined) throw Object.assign(new Error('nope'), { status: h.fail[key] });
            const a = h.answers[key];
            return typeof a === 'function' ? (a as (q: string) => unknown)(q) : a;
        },
    },
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [{ level: 0, name: 'Unrestricted' }, { level: 3, name: 'Confidential' }] }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => String(iso ?? ''), { date: (iso?: string | null) => `D:${String(iso ?? '').slice(0, 10)}`, time: () => '19:35', prefs: {} });
    return { useFormatDate: () => fmt, useAuth: () => ({ hasPermission: () => true }) };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn() }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-member-chip="">{person?.name}</span>,
    MemberAvatar: () => null,
}));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: { intel: { enabled: true } } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn() }) }));

import WatchBoard from '../components/views/intel/WatchBoard';
import { SubjectChipGateContext } from '../components/shared/ui/surface/subjectChipGate';
import { worstFirst, waitingLine } from '../components/views/intel/hub/hubModel';
import type { FiguresRead } from '../components/views/intel/hub/HubPanels';
import type { IntelAdvisoryRow, IntelBulletinRow } from '../lib/intelReads';
import { MOTION_ATTR } from '../lib/motion';
import { railWhen } from '../components/shared/ui/surface/intelMeasure';
import { markingOf } from '../components/views/intel/intelScreensModel';
import { INTEL_PAGE_FRAME } from '../components/views/intel/shell/intelShellModel';
import { BULLETIN_UPDATE_EVENT, INTEL_UPDATE_EVENT } from '../lib/intelRealtime';

const SUBJ = '3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const MIN = 60_000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();

const bulletin = (over: Partial<IntelBulletinRow> = {}): IntelBulletinRow => ({
    id: 'b0', title: 'A bulletin', body: '', severity: 'watch', threatLevel: '', location: null, level: 0, markers: [],
    durationMinutes: 120, expiresAt: at(90 * MIN), filedAt: null, live: true, renewals: 0, renewalsUnsighted: 0, lastRenewedAt: null,
    subject: null, author: { id: 7, name: 'Sable', avatarUrl: null }, own: false, sharedWithAllies: false, fromAlly: null,
    createdAt: at(-30 * MIN), ...over,
});
const advisory = (over: Partial<IntelAdvisoryRow> = {}): IntelAdvisoryRow => ({
    id: 'a0', subject: { id: SUBJ, kind: 'org', handle: 'VANTAREACH' }, handle: 'VANTAREACH', severity: 'high', instruction: 'Travel in pairs near Yela.',
    reason: 'Active near Yela.', note: null, open: true, level: 0, markers: [], foreign: false, issuedBy: { id: 9, name: 'Sable', avatarUrl: null },
    sourceLabel: null, createdAt: at(-2 * 86_400_000), reviewDueAt: null, closedAt: null, closedReason: null, closedBy: null, own: true, ...over,
});
const figures = { records: 2114, hostile: 5, underWatch: 51, goingStale: 12, total: 380, awaiting: 4, oldestAwaitingAt: null, filedWeek: 27, filedWeekMembers: 9, filedWeekSources: 2 };
const ready: FiguresRead = { status: 'ready', figures };
const board = (needsYou: unknown = null) => ({ intelWatchBoard: { watching: [{ id: SUBJ, kind: 'org', handle: 'VANTAREACH', word: 'hostile' }], pinsCut: false, next: null, needsYou } });

beforeEach(() => {
    h.answers = {
        intel_watch_board: board(),
        intel_bulletins: { intelBulletins: [], intelBulletinsNext: null },
        intel_advisories: { intelAdvisories: [advisory()], intelAdvisoriesNext: null, intelAdvisoriesCount: 1 },
    };
    h.fail = {};
    h.calls = [];
    h.rpc.mockReset();
    document.documentElement.removeAttribute(MOTION_ATTR);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    document.documentElement.removeAttribute(MOTION_ATTR);
});

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
type HubProps = Partial<React.ComponentProps<typeof WatchBoard>>;
const hub = (over: HubProps = {}) => (
    <SubjectChipGateContext value={{ canOpen: true, open: () => undefined }}>
        <WatchBoard onOpenSubject={() => undefined} onQueue={null} onAdvisories={null} onBulletins={null} verifier={false} reviewer={false} {...over} />
    </SubjectChipGateContext>
);

describe('the hero: the worst live bulletin this reader was sent, its window running down', () => {
    it('Hostile leads, the newest raised of them first; one that went dark since the read never leads; the rest are Also live, worst first', async () => {
        h.answers.intel_bulletins = { intelBulletinsNext: null, intelBulletins: [
            bulletin({ id: 'w1', severity: 'watch', title: 'Grey Tide at Ruin Station', createdAt: at(-5 * MIN) }),
            bulletin({ id: 'hDark', severity: 'hostile', title: 'Gone dark already', createdAt: at(-3 * MIN), durationMinutes: 15, expiresAt: at(-MIN) }),
            bulletin({ id: 'c1', severity: 'caution', title: 'Caution at Lorville', createdAt: at(-10 * MIN) }),
            bulletin({ id: 'hA', severity: 'hostile', title: 'Vanta Reach interdiction at the Yela belt', createdAt: at(-60 * MIN), durationMinutes: 106, expiresAt: at(45 * MIN + 20_000), subject: { id: SUBJ, kind: 'org', handle: 'VANTAREACH' } }),
            bulletin({ id: 'hB', severity: 'hostile', title: 'Older hostile', createdAt: at(-100 * MIN), durationMinutes: 240 }),
        ] };
        const onOpen = vi.fn();
        render(hub({ onOpenSubject: onOpen, onBulletins: vi.fn() }));
        await settle();
        const hero = document.querySelector('[data-hub-hero]') as HTMLElement;
        expect(hero).toHaveAttribute('data-hub-hero', 'hA');
        expect(hero).toHaveAttribute('data-severity', 'hostile');
        expect(within(hero).getByRole('heading', { name: 'Vanta Reach interdiction at the Yela belt' })).toBeInTheDocument();
        // It says its window: the time left as the figure, when it goes dark, and the rail named in words.
        expect(hero.querySelector('[data-hub-left]')).toHaveTextContent('45m');
        // When, as the kit's rail says it: the time within a day, else the date (a long window never reads as a bare time).
        const dark = railWhen(Date.parse(at(45 * MIN + 20_000)), Date.now());
        expect(dark).toMatch(/^\d\d:\d\d$/);
        expect(hero).toHaveTextContent(`Goes dark ${dark}`);
        expect(within(hero).getByRole('group', { name: `Goes dark in 45m, at ${dark}` })).toBeInTheDocument();
        fireEvent.click(within(hero).getByRole('button', { name: 'Open the file' }));
        expect(onOpen).toHaveBeenCalledWith(SUBJ);
        const also = document.querySelector('[data-hub-also-live]') as HTMLElement;
        expect([...also.querySelectorAll('[data-bulletin]')].map((e) => e.getAttribute('data-bulletin'))).toEqual(['hB', 'c1', 'w1']);
        expect(document.body).not.toHaveTextContent('Gone dark already');
        // The live count is what the reader was sent and is still live.
        expect(screen.getByText('4 live')).toBeInTheDocument();
    });

    it('a long window says its days: raised and going dark read as dates, never a bare time of day', async () => {
        const raised = at(-2 * 86_400_000);
        const ends = at(5 * 86_400_000 + MIN);
        h.answers.intel_bulletins = { intelBulletinsNext: null, intelBulletins: [bulletin({ id: 'h7', severity: 'hostile', durationMinutes: 10_080, createdAt: raised, expiresAt: ends })] };
        render(hub());
        await settle();
        const hero = document.querySelector('[data-hub-hero]') as HTMLElement;
        const now = Date.now();
        expect(railWhen(Date.parse(raised), now)).not.toMatch(/^\d\d:\d\d$/);
        expect(hero).toHaveTextContent(`Raised ${railWhen(Date.parse(raised), now)} by`);
        expect(hero).toHaveTextContent(`Goes dark ${railWhen(Date.parse(ends), now)}`);
        expect(hero.querySelector('[data-hub-left]')).toHaveTextContent('5d');
    });

    it('the model: worst first, then the newest raised or renewed, a dark one out', () => {
        const now = Date.now();
        const rows = [
            bulletin({ id: 'c', severity: 'caution', createdAt: at(-MIN) }),
            bulletin({ id: 'old', severity: 'hostile', createdAt: at(-50 * MIN) }),
            bulletin({ id: 'renewed', severity: 'hostile', createdAt: at(-80 * MIN), lastRenewedAt: at(-2 * MIN) }),
            bulletin({ id: 'dark', severity: 'hostile', createdAt: at(-MIN), expiresAt: at(-1) }),
            bulletin({ id: 'open-ended', severity: 'watch', durationMinutes: 0, expiresAt: at(-MIN) }),
        ];
        expect(worstFirst(rows, now).map((b) => b.id)).toEqual(['renewed', 'old', 'c', 'open-ended']);
    });

    it('no live bulletin says so, never an empty hero; a failed read says so with Try again', async () => {
        render(hub());
        await settle();
        expect(screen.getByTestId('bulletins-none')).toHaveTextContent('No bulletin is live.');
        expect(document.querySelector('[data-hub-hero]')).toBeNull();
        cleanup();
        h.fail.intel_bulletins = 500;
        render(hub());
        await settle();
        expect(screen.getByTestId('hub-bulletins-unavailable')).toBeInTheDocument();
        expect(screen.queryByTestId('bulletins-none')).toBeNull();
    });

    it('a re-read that fails says so beside the hero it still holds, as the Index\'s strip does; held none is not said as none; Try again clears it', async () => {
        h.answers.intel_bulletins = { intelBulletinsNext: null, intelBulletins: [bulletin({ id: 'hX', severity: 'hostile', title: 'Ended on Bulletins a moment ago' })] };
        render(hub({ onBulletins: vi.fn() }));
        await settle();
        const moving = () => document.querySelector('[data-hub-moving]') as HTMLElement;
        expect(screen.queryByTestId('hub-bulletins-unavailable')).toBeNull();
        // An officer ends it on Bulletins: the signal comes, and the re-read fails.
        h.fail.intel_bulletins = 500;
        act(() => { window.dispatchEvent(new CustomEvent(BULLETIN_UPDATE_EVENT)); });
        await settle();
        expect(moving().querySelector('[data-hub-hero]')).toHaveAttribute('data-hub-hero', 'hX');
        expect(within(moving()).getByTestId('hub-bulletins-unavailable')).toHaveTextContent("Couldn't read the live bulletins.");
        // Asked again and answered: the words go, the answer is drawn.
        h.fail = {};
        h.answers.intel_bulletins = { intelBulletinsNext: null, intelBulletins: [] };
        fireEvent.click(within(screen.getByTestId('hub-bulletins-unavailable')).getByRole('button', { name: 'Try again' }));
        await settle();
        expect(screen.queryByTestId('hub-bulletins-unavailable')).toBeNull();
        expect(moving().querySelector('[data-hub-hero]')).toBeNull();
        expect(screen.getByTestId('bulletins-none')).toHaveTextContent('No bulletin is live.');
        // Holding none, a failed re-read says it failed, never "No bulletin is live." as if it were known.
        h.fail.intel_bulletins = 500;
        act(() => { window.dispatchEvent(new CustomEvent(BULLETIN_UPDATE_EVENT)); });
        await settle();
        expect(screen.getByTestId('hub-bulletins-unavailable')).toBeInTheDocument();
        expect(screen.queryByTestId('bulletins-none')).toBeNull();
    });

    it("each Also live row carries its marking and an ally's name, with the time on its own line under the title (the boards; a phone never cuts the title to a stub)", async () => {
        const markers = [{ code: 'NOFORN', name: 'No foreign' }];
        h.answers.intel_bulletins = { intelBulletinsNext: null, intelBulletins: [
            bulletin({ id: 'h1', severity: 'hostile', title: 'Lead one' }),
            bulletin({ id: 'w3', severity: 'watch', title: 'Grey Tide at Ruin Station', level: 3, markers: markers as never, fromAlly: { orgName: 'Polaris Syndicate' } as never, author: null }),
            bulletin({ id: 'w0', severity: 'watch', title: 'Open watch', createdAt: at(-40 * MIN) }),
        ] };
        render(hub({ onBulletins: vi.fn() }));
        await settle();
        const levels = [{ level: 0, name: 'Unrestricted' }, { level: 3, name: 'Confidential' }];
        const classified = markingOf(3, markers, levels);
        expect(classified).toMatch(/CONFIDENTIAL/);
        expect(classified).toMatch(/NOFORN/);
        const w3 = document.querySelector('[data-hub-also-live] [data-bulletin="w3"]') as HTMLElement;
        expect(w3.querySelector('[data-hub-also-marking]')).toHaveTextContent(classified);
        expect(w3).toHaveTextContent('Via Polaris Syndicate');
        const w0 = document.querySelector('[data-hub-also-live] [data-bulletin="w0"]') as HTMLElement;
        expect(w0.querySelector('[data-hub-also-marking]')).toHaveTextContent(markingOf(0, [], levels));
        expect(w0).not.toHaveTextContent(/Via /);
        // The title has its own line; the time sits on the line under it, never squeezed beside it.
        const title = within(w3).getByText('Grey Tide at Ruin Station');
        const time = w3.querySelector('[data-hub-also-left]') as HTMLElement;
        expect(time).toHaveTextContent(/left, dark/);
        expect(time.parentElement?.contains(title)).toBe(false);
        expect(title.className).not.toMatch(/\btruncate\b/);
        expect(within(w3).getByRole('button')).toHaveClass('flex-col');
    });
});

describe('Reduce motion: nothing moves, the minutes still change', () => {
    const T0 = Date.UTC(2026, 11, 1, 18, 50, 0);
    const lead = () => {
        h.answers.intel_bulletins = { intelBulletinsNext: null, intelBulletins: [
            bulletin({ id: 'h1', severity: 'hostile', durationMinutes: 120, createdAt: new Date(T0 - 75 * MIN).toISOString(), expiresAt: new Date(T0 + 45 * MIN + 30_000).toISOString() }),
        ] };
    };
    const figure = () => document.querySelector('[data-hub-left]') as HTMLElement;

    it('under Reduce motion the figure is replaced in place (no rise), the rail carries no scan, and a minute later it says 44m', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
        vi.setSystemTime(T0);
        lead();
        document.documentElement.setAttribute(MOTION_ATTR, 'reduce');
        render(hub());
        await settle();
        const first = figure();
        expect(first).toHaveTextContent('45m');
        expect(first).not.toHaveAttribute('data-tick');
        expect(first).not.toHaveClass('animate-rise');
        expect(document.querySelector('[data-rail-scan]')).toBeNull();
        act(() => { vi.advanceTimersByTime(60_000); });
        expect(figure()).toHaveTextContent('44m');
        expect(figure()).toBe(first);
        expect(document.querySelector('[data-rail-scan]')).toBeNull();
    });

    it('with motion the figure lands once per change and the rail scans; the member turning Reduce motion on stops both', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
        vi.setSystemTime(T0);
        lead();
        render(hub());
        await settle();
        const first = figure();
        expect(first).toHaveAttribute('data-tick');
        expect(first).toHaveClass('animate-rise');
        expect(document.querySelector('[data-rail-scan]')).not.toBeNull();
        act(() => { vi.advanceTimersByTime(60_000); });
        expect(figure()).toHaveTextContent('44m');
        expect(figure()).not.toBe(first);
        // Settings › Motion › Reduce motion, mid-page.
        act(() => {
            document.documentElement.setAttribute(MOTION_ATTR, 'reduce');
            window.dispatchEvent(new CustomEvent('app:motion-change', { detail: 'reduce' }));
        });
        expect(figure()).not.toHaveAttribute('data-tick');
        expect(document.querySelector('[data-rail-scan]')).toBeNull();
    });
});

describe('nothing withheld is named or counted', () => {
    it('the live count is the rows sent (with + when the read was cut), the advisories\' count only the server\'s exact one, no figure for what sits above', async () => {
        h.answers.intel_bulletins = { intelBulletinsNext: 'more', intelBulletins: [bulletin({ id: 'h1', severity: 'hostile' }), bulletin({ id: 'w1' })] };
        h.answers.intel_advisories = { intelAdvisories: [advisory()], intelAdvisoriesNext: null, intelAdvisoriesCount: null };
        render(hub({ figures: ready, onIndex: vi.fn() }));
        await settle();
        expect(screen.getByText('2+ live')).toBeInTheDocument();
        const head = document.querySelector('[data-hub-advisories]') as HTMLElement;
        // Not counted: no number at all, never a 0 and never the rows on the page passed off as the count.
        expect(head.textContent).not.toMatch(/\d+ open/);
        expect(document.body.textContent).not.toMatch(/above your clearance|withheld|you cannot see/i);
        cleanup();
        h.answers.intel_advisories = { intelAdvisories: [advisory()], intelAdvisoriesNext: null, intelAdvisoriesCount: 6 };
        render(hub());
        await settle();
        expect(document.querySelector('[data-hub-advisories]')).toHaveTextContent('6 open');
    });

    it('a re-read of the advisories that fails says so beside the rows it still holds; the count goes; held none is not said as none', async () => {
        h.answers.intel_advisories = { intelAdvisories: [advisory()], intelAdvisoriesNext: null, intelAdvisoriesCount: 6 };
        render(hub({ onAllAdvisories: vi.fn() }));
        await settle();
        const head = () => document.querySelector('[data-hub-advisories]') as HTMLElement;
        expect(head()).toHaveTextContent('6 open');
        expect(screen.queryByTestId('hub-advisories-unavailable')).toBeNull();
        h.fail.intel_advisories = 500;
        act(() => { window.dispatchEvent(new CustomEvent(INTEL_UPDATE_EVENT)); });
        await settle();
        expect(head()).not.toHaveTextContent('6 open');
        expect(head().querySelector('[data-hub-advisory="a0"]')).not.toBeNull();
        expect(within(head()).getByTestId('hub-advisories-unavailable')).toHaveTextContent("Couldn't read the advisories.");
        cleanup();
        h.fail = {};
        h.answers.intel_advisories = { intelAdvisories: [], intelAdvisoriesNext: null, intelAdvisoriesCount: 0 };
        render(hub());
        await settle();
        expect(screen.getByTestId('hub-advisories-none')).toBeInTheDocument();
        h.fail.intel_advisories = 500;
        act(() => { window.dispatchEvent(new CustomEvent(INTEL_UPDATE_EVENT)); });
        await settle();
        expect(screen.getByTestId('hub-advisories-unavailable')).toBeInTheDocument();
        expect(screen.queryByTestId('hub-advisories-none')).toBeNull();
    });

    it('the advisories in force are the open ones the reader was sent, most severe first, three at most', async () => {
        h.answers.intel_advisories = { intelAdvisoriesCount: 4, intelAdvisoriesNext: null, intelAdvisories: [
            advisory({ id: 'n', severity: 'notice', instruction: 'A notice' }),
            advisory({ id: 'x', severity: 'extreme', instruction: 'Do not engage' }),
            advisory({ id: 'c', severity: 'caution', instruction: 'Do not trade', subject: null, handle: 'ateague' }),
            advisory({ id: 'hi', severity: 'high', instruction: 'Pairs only' }),
        ] };
        render(hub());
        await settle();
        const rows = [...document.querySelectorAll('[data-hub-advisory]')].map((e) => e.getAttribute('data-hub-advisory'));
        expect(rows).toEqual(['x', 'hi', 'c']);
    });

    it('Also live\'s "more" is the rows sent beyond it, and only a floor when the live read was cut', async () => {
        const rows = (n: number) => Array.from({ length: n }, (_, i) => bulletin({ id: `b${i}`, severity: 'watch', title: `B${i}`, createdAt: at(-(i + 1) * MIN) }));
        h.answers.intel_bulletins = { intelBulletinsNext: 'more', intelBulletins: rows(6) };
        render(hub({ onBulletins: vi.fn() }));
        await settle();
        expect(screen.getByText('6+ live')).toBeInTheDocument();
        expect(screen.getByTestId('hub-also-more')).toHaveTextContent('2+ more on Bulletins');
        cleanup();
        h.answers.intel_bulletins = { intelBulletinsNext: null, intelBulletins: rows(6) };
        render(hub({ onBulletins: vi.fn() }));
        await settle();
        expect(screen.getByTestId('hub-also-more')).toHaveTextContent(/^2 more on Bulletins$/);
        cleanup();
        // Cut with none beyond the three shown: there are more, uncounted.
        h.answers.intel_bulletins = { intelBulletinsNext: 'more', intelBulletins: rows(4) };
        render(hub({ onBulletins: vi.fn() }));
        await settle();
        expect(screen.getByTestId('hub-also-more')).toHaveTextContent(/^More on Bulletins$/);
        cleanup();
        h.answers.intel_bulletins = { intelBulletinsNext: null, intelBulletins: rows(4) };
        render(hub({ onBulletins: vi.fn() }));
        await settle();
        expect(screen.queryByTestId('hub-also-more')).toBeNull();
    });
});

describe('owed work is the Review queue\'s: one line on the hub, for an officer only', () => {
    it('intel:verify: the waiting count and a link to the queue; the desk\'s own reads are never made here', async () => {
        h.answers.intel_watch_board = board({ awaiting: 4, reviewsDue: null });
        const onQueue = vi.fn();
        render(hub({ verifier: true, onQueue }));
        await settle();
        const line = screen.getByTestId('hub-waiting');
        expect(line).toHaveTextContent('4 reports wait for an officer.');
        fireEvent.click(within(line).getByRole('button', { name: 'Review queue' }));
        expect(onQueue).toHaveBeenCalledTimes(1);
        for (const desk of ['intel_queue', 'intel_tasks', 'intel_eyes', 'intel_my_questions']) expect(h.calls.some((c) => c.split('&')[0] === desk), desk).toBe(false);
    });

    it('a count the server could not read is said so, never 0; none waiting draws no line; a reader who is no verifier never gets it', async () => {
        h.answers.intel_watch_board = board({ awaiting: null, reviewsDue: null });
        render(hub({ verifier: true, onQueue: vi.fn() }));
        await settle();
        expect(screen.getByTestId('hub-waiting')).toHaveTextContent('could not be counted');
        expect(screen.getByTestId('hub-waiting').textContent).not.toMatch(/\b0\b/);
        cleanup();
        h.answers.intel_watch_board = board({ awaiting: 0, reviewsDue: null });
        render(hub({ verifier: true, onQueue: vi.fn() }));
        await settle();
        expect(screen.queryByTestId('hub-waiting')).toBeNull();
        cleanup();
        // warrant:manage without intel:verify: the server sends reviewsDue and a null awaiting that is not theirs.
        h.answers.intel_watch_board = board({ awaiting: null, reviewsDue: 2 });
        const onReviews = vi.fn();
        render(hub({ verifier: false, reviewer: true, onQueue: vi.fn(), onAdvisories: onReviews }));
        await settle();
        expect(screen.queryByTestId('hub-waiting')).toBeNull();
        fireEvent.click(screen.getByTestId('hub-reviews-due'));
        expect(onReviews).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('hub-reviews-due')).toHaveTextContent('2 due for review');
        expect(waitingLine({ awaiting: 5, reviewsDue: null }, false)).toBeNull();
    });

    it('warrant:manage: reviews due the server could not count are said so on the advisories\' head, never drawn as none', async () => {
        h.answers.intel_watch_board = board({ awaiting: null, reviewsDue: null });
        render(hub({ verifier: false, reviewer: true, onQueue: null, onAdvisories: vi.fn() }));
        await settle();
        const head = document.querySelector('[data-hub-advisories]') as HTMLElement;
        expect(within(head).getByTestId('hub-reviews-uncounted')).toHaveTextContent('Reviews due could not be counted');
        expect(screen.queryByTestId('hub-reviews-due')).toBeNull();
        cleanup();
        // None due: nothing said. Not a reviewer: the same null is not theirs and says nothing.
        h.answers.intel_watch_board = board({ awaiting: null, reviewsDue: 0 });
        render(hub({ verifier: false, reviewer: true, onQueue: null, onAdvisories: vi.fn() }));
        await settle();
        expect(screen.queryByTestId('hub-reviews-uncounted')).toBeNull();
        expect(screen.queryByTestId('hub-reviews-due')).toBeNull();
        cleanup();
        h.answers.intel_watch_board = board({ awaiting: 3, reviewsDue: null });
        render(hub({ verifier: true, reviewer: false, onQueue: vi.fn(), onAdvisories: null }));
        await settle();
        expect(screen.queryByTestId('hub-reviews-uncounted')).toBeNull();
    });

    it('the board read failing says each owed count could not be counted, never the nothing a 0 draws; a reader they are not owed to gets neither', async () => {
        h.fail.intel_watch_board = 500;
        const onQueue = vi.fn();
        render(hub({ verifier: true, reviewer: true, onQueue, onAdvisories: vi.fn() }));
        await settle();
        const line = screen.getByTestId('hub-waiting');
        expect(line).toHaveTextContent('The reports waiting for an officer could not be counted.');
        expect(line.textContent).not.toMatch(/\b0\b/);
        fireEvent.click(within(line).getByRole('button', { name: 'Review queue' }));
        expect(onQueue).toHaveBeenCalledTimes(1);
        const head = document.querySelector('[data-hub-advisories]') as HTMLElement;
        expect(within(head).getByTestId('hub-reviews-uncounted')).toHaveTextContent('Reviews due could not be counted');
        expect(screen.queryByTestId('hub-reviews-due')).toBeNull();
        expect(screen.getByTestId('watch-board-unavailable')).toBeInTheDocument();
        cleanup();
        // Neither intel:verify nor warrant:manage: the failed read owes them nothing to say. A verifier without the queue: no line.
        render(hub({ verifier: false, reviewer: false, onQueue: vi.fn(), onAdvisories: null }));
        await settle();
        expect(screen.queryByTestId('hub-waiting')).toBeNull();
        expect(screen.queryByTestId('hub-reviews-uncounted')).toBeNull();
        cleanup();
        render(hub({ verifier: true, reviewer: false, onQueue: null, onAdvisories: null }));
        await settle();
        expect(screen.queryByTestId('hub-waiting')).toBeNull();
    });
});

// A re-read of the board that fails keeps the held watchlist beside words that it could not be read again, and the owed
// counts it carried are said as uncounted, never drawn as current.
describe('the board re-read failing', () => {
    it('the held watchlist stays with the words beside it; the waiting count is said uncounted; Try again clears both', async () => {
        h.answers.intel_watch_board = board({ awaiting: 4, reviewsDue: null });
        render(hub({ verifier: true, onQueue: vi.fn() }));
        await settle();
        expect(screen.getByTestId('hub-waiting')).toHaveTextContent('4 reports wait for an officer.');
        h.fail.intel_watch_board = 500;
        act(() => { window.dispatchEvent(new CustomEvent(INTEL_UPDATE_EVENT)); });
        await settle();
        const watchlist = document.querySelector('[data-hub-watchlist]') as HTMLElement;
        expect(watchlist).toHaveTextContent('VANTAREACH');
        expect(within(watchlist).getByTestId('watch-board-unavailable')).toBeInTheDocument();
        expect(screen.getByTestId('hub-waiting')).toHaveTextContent('The reports waiting for an officer could not be counted.');
        h.fail = {};
        fireEvent.click(within(screen.getByTestId('watch-board-unavailable')).getByRole('button', { name: 'Try again' }));
        await settle();
        expect(screen.queryByTestId('watch-board-unavailable')).toBeNull();
        expect(screen.getByTestId('hub-waiting')).toHaveTextContent('4 reports wait for an officer.');
    });
});

// No figure says what was not counted: no "0+ live", no "By 0 members".
describe('the hub counts say only what they counted', () => {
    it('none live while the read was cut is said in words, never 0+ live', async () => {
        h.answers.intel_bulletins = { intelBulletins: [], intelBulletinsNext: 'cursor' };
        render(hub());
        await settle();
        const moving = document.querySelector('[data-hub-moving]') as HTMLElement;
        expect(moving.textContent).not.toMatch(/live\b.*live|\d\+? live/);
        expect(screen.getByTestId('bulletins-none')).toHaveTextContent('None of the bulletins read is live now, and more were not read.');
    });

    it('records filed by partner sources alone never say By 0 members', async () => {
        render(hub({ figures: { status: 'ready', figures: { ...figures, filedWeek: 3, filedWeekMembers: 0, filedWeekSources: 1 } }, onIndex: vi.fn() }));
        await settle();
        const week = document.querySelector('[data-hub-week]') as HTMLElement;
        expect(week).toHaveTextContent('By 1 partner source');
        expect(week.textContent).not.toMatch(/0 members/);
    });
});

describe('This week, from the Index\'s own figures', () => {
    it('draws what the read answered and narrows the Index as its cards do; By place is a link where the page is offered', async () => {
        const onIndex = vi.fn();
        const onPlaces = vi.fn();
        render(hub({ figures: ready, onIndex, onPlaces }));
        await settle();
        const week = document.querySelector('[data-hub-week]') as HTMLElement;
        expect(week.querySelector('[data-hub-filed]')).toHaveTextContent('27');
        expect(week).toHaveTextContent('By 9 members · 2 partner sources');
        expect(week).toHaveTextContent('Under watch51of 380');
        fireEvent.click(week.querySelector('[data-hub-figure="hostile"]') as HTMLElement);
        expect(onIndex).toHaveBeenLastCalledWith({ words: ['hostile'] });
        fireEvent.click(week.querySelector('[data-hub-figure="stale"]') as HTMLElement);
        expect(onIndex).toHaveBeenLastCalledWith({ decaying: true });
        fireEvent.click(screen.getByTestId('hub-by-place'));
        expect(onPlaces).toHaveBeenCalledTimes(1);
    });

    it('a failed read draws no figure (never 0), and no By place link where the page is not offered', async () => {
        render(hub({ figures: { status: 'error', figures: null }, onIndex: vi.fn(), onPlaces: null }));
        await settle();
        const week = document.querySelector('[data-hub-week]') as HTMLElement;
        expect(week).toHaveTextContent('could not be read');
        expect(week.querySelector('[data-hub-filed]')).toBeNull();
        expect(week.textContent).not.toMatch(/\d/);
        expect(screen.queryByTestId('hub-by-place')).toBeNull();
    });
});

describe('the phone layout', () => {
    it('the board\'s body takes the frame every Intelligence page takes under the header (the shell\'s INTEL_PAGE_FRAME)', async () => {
        render(hub());
        await settle();
        const body = screen.getByTestId('intel-watch-board').querySelector('[data-page-body]') as HTMLElement;
        expect(body).not.toBeNull();
        expect(body).toHaveClass(...INTEL_PAGE_FRAME.split(' '));
        expect(body).toHaveClass('pt-5', 'pb-14');
    });

    it('one column below lg in reading order: the waiting line, the hero, Also live, the advisories, This week, the watchlist', async () => {
        h.answers.intel_watch_board = board({ awaiting: 2, reviewsDue: null });
        h.answers.intel_bulletins = { intelBulletinsNext: null, intelBulletins: [bulletin({ id: 'h1', severity: 'hostile' }), bulletin({ id: 'w1' })] };
        render(hub({ verifier: true, onQueue: vi.fn(), figures: ready, onIndex: vi.fn() }));
        await settle();
        const order = ['[data-testid="hub-waiting"]', '[data-hub-hero]', '[data-hub-also-live]', '[data-hub-advisories]', '[data-hub-week]', '[data-hub-watchlist]']
            .map((sel) => document.querySelector(sel) as HTMLElement);
        order.forEach((el, i) => {
            expect(el, String(i)).not.toBeNull();
            if (i > 0) expect(order[i - 1].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING, String(i)).toBeTruthy();
        });
        // Side by side only from lg: no column template applies below it.
        for (const row of document.querySelectorAll('[data-hub-row]')) {
            const templates = [...row.classList].filter((c) => c.includes('grid-cols'));
            expect(templates.length).toBeGreaterThan(0);
            for (const t of templates) expect(t.startsWith('lg:'), t).toBe(true);
        }
    });
});

describe('the board\'s cards are equal in a row', () => {
    /** A card that fills its column to the row's height, its body a column (the hub's HUB_CARD_FILL). */
    const fills = (el: Element | null) => {
        expect(el).not.toBeNull();
        expect(el).toHaveClass('flex', 'flex-1', 'flex-col', '*:flex', '*:flex-1', '*:flex-col');
    };

    it('no bulletin live and nobody watched: equal columns, every card filling its row, each empty its kit note in the middle', async () => {
        h.answers.intel_watch_board = { intelWatchBoard: { watching: [], pinsCut: false, next: null, needsYou: null } };
        h.answers.intel_advisories = { intelAdvisories: [], intelAdvisoriesNext: null, intelAdvisoriesCount: 0 };
        render(hub({ figures: ready, onIndex: vi.fn() }));
        await settle();
        const rows = [...document.querySelectorAll('[data-hub-row]')];
        expect(rows).toHaveLength(2);
        for (const row of rows) expect([...row.classList].filter((c) => c.includes('grid-cols'))).toEqual(['lg:grid-cols-2']);
        // Each column's last card fills it; This week, a cell of the grid itself, is stretched by the row and its body fills it.
        fills(document.querySelector('[data-hub-hero-none]'));
        fills(document.querySelector('[data-hub-advisories]'));
        fills(document.querySelector('[data-hub-week]'));
        const watchCell = document.querySelector('[data-hub-watchlist]') as HTMLElement;
        expect(watchCell).toHaveClass('flex', 'flex-col');
        fills(watchCell.querySelector('section'));
        // The empties are the kit's EmptyNote line, set in the middle of what is left of the card.
        for (const id of ['bulletins-none', 'hub-advisories-none', 'watchlist-empty']) {
            const note = screen.getByTestId(id);
            expect(note).toHaveAttribute('data-empty-note', 'line');
            expect(note.closest('.my-auto')).not.toBeNull();
        }
        expect(screen.getByTestId('watchlist-empty')).toHaveTextContent('You are not watching anyone. Watch a subject from its file to keep it here.');
    });

    it('a live hero fills its column too, beside the advisories', async () => {
        h.answers.intel_bulletins = { intelBulletinsNext: null, intelBulletins: [bulletin({ id: 'h1', severity: 'hostile' })] };
        render(hub());
        await settle();
        expect(document.querySelector('[data-hub-hero]')).toHaveClass('flex-1');
        fills(document.querySelector('[data-hub-advisories]'));
    });
});
