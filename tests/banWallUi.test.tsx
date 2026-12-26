import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup, waitFor } from '@testing-library/react';
import type { BanNotice } from '../types';


const h = vi.hoisted(() => ({
    logout: vi.fn(),
    rpcAction: vi.fn<(action: string, payload?: unknown) => Promise<unknown>>(),
}));
vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ logout: h.logout, currentUser: null, deleteCurrentUser: vi.fn(), checkDeleteSelf: vi.fn() }) }));
vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => ({ rpcAction: h.rpcAction }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: null }) }));

const BanWall = (await import('../components/public/BanWall')).default;
const { banWallOf, countdownWords, WALL_APPEAL_STANDS, WALL_END_PASSED, WALL_STILL_IN_FORCE, wallHasSession } = await import('../components/public/banWallModel');

const NOW = Date.parse('2026-09-16T12:00:00.000Z');
const NOTICE: BanNotice = {
    banId: 7,
    reason: 'Repeatedly took client jobs assigned to other responders.',
    expiresAt: null,
    bannedAt: '2026-09-11T21:14:00.000Z',
    decidedBy: 'Renna Ostwald',
    appealStatus: null,
    canAppeal: true,
    appealedAt: null,
    appealDecidedAt: null,
    declineReason: null,
};
const ORG = "Jim's Rescue";
const wall = (n: Partial<BanNotice> = {}) => render(<BanWall notice={{ ...NOTICE, ...n }} orgName={ORG} timeZone="UTC" />);
const body = () => screen.getByTestId('door-banned-body');
const routes = () => within(screen.getByTestId('ban-wall-routes')).queryAllByRole('button').map((b) => b.getAttribute('data-route'));

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    h.logout.mockReset();
    h.rpcAction.mockReset();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('16b: the four facts, and how far it reaches', () => {
    it('a permanent ban says permanent: what happened, the reason, who decided, when, how long, the reach; no countdown', () => {
        wall();
        expect(screen.getByTestId('ban-wall-kind')).toHaveTextContent(`Org ban · ${ORG}`);
        expect(screen.getByRole('heading', { name: `${ORG} has locked you out.` })).toBeInTheDocument();
        expect(screen.getByTestId('ban-wall-reach')).toHaveTextContent('This is one organisation’s decision.');
        const facts = screen.getByTestId('ban-wall-facts');
        expect(within(facts).getByText(NOTICE.reason)).toBeInTheDocument();
        expect(facts).toHaveTextContent('Decided byRenna Ostwald');
        expect(facts).toHaveTextContent('Date11 Sep 2026, 21:14');
        expect(facts).toHaveTextContent('DurationPermanent. This ban has no end date.');
        expect(screen.queryByTestId('ban-wall-clock')).toBeNull();
        expect(screen.queryByTestId('ban-wall-check')).toBeNull();
        expect(routes()).toEqual(['appeal', 'delete', 'signout']);
    });

    it('nobody recorded as the decider is said, never a blank', () => {
        wall({ decidedBy: null });
        expect(screen.getByTestId('ban-wall-facts')).toHaveTextContent('Decided byNot recorded');
    });
});

describe('The countdown never declares itself spent', () => {
    it('a timed ban counts down in words, and once its end date passes says so and offers to check again, never that it ended', async () => {
        wall({ expiresAt: '2026-09-16T13:30:30.000Z' });
        expect(screen.getByRole('heading', { name: `${ORG} has locked you out until 16 Sep.` })).toBeInTheDocument();
        const clock = screen.getByTestId('ban-wall-clock');
        expect(clock).toHaveTextContent('1 hour, 30 minutes left on this org’s clock. When it runs out, check again to find out whether it has ended.');
        expect(clock.textContent).not.toMatch(/\d{2}:\d{2}:\d{2}|\dd /);
        expect(screen.queryByTestId('ban-wall-check')).toBeNull();
        act(() => { vi.advanceTimersByTime(2 * 3_600_000); });
        const after = screen.getByTestId('ban-wall-clock');
        expect(after).toHaveTextContent(WALL_END_PASSED);
        expect(body().textContent).not.toMatch(/expired|has ended|is over|lifted|reload/i);
        // The answer comes from the server: still in force is said as such.
        h.rpcAction.mockResolvedValueOnce({ ...NOTICE, expiresAt: '2026-09-16T13:30:30.000Z' });
        fireEvent.click(screen.getByTestId('ban-wall-check'));
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('ban:my_notice', {}));
        await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(WALL_STILL_IN_FORCE));
    });

    it('the words count down to the minute and never print a clock face or zero', () => {
        expect(countdownWords(13 * 86_400_000 + 4 * 3_600_000 + 22 * 60_000)).toBe('13 days, 4 hours');
        expect(countdownWords(3_600_000)).toBe('1 hour');
        expect(countdownWords(22 * 60_000 + 5_000)).toBe('22 minutes');
        expect(countdownWords(30_000)).toBe('Less than a minute');
    });
});

describe('"Pending review" is derived from the appeal\'s real state', () => {
    it('an open appeal is said from appealStatus, with its day count; no appeal says none of it', () => {
        wall({ appealStatus: 'pending', canAppeal: false, appealedAt: '2026-09-12T08:00:00.000Z' });
        expect(screen.getByTestId('ban-wall-kind')).toHaveTextContent('Org ban · appeal open');
        expect(screen.getByRole('heading', { name: `${ORG} has locked you out. Your appeal is open.` })).toBeInTheDocument();
        expect(screen.getByTestId('ban-wall-facts')).toHaveTextContent('Your appealSubmitted 12 Sep · waiting for a decision · day 5');
        expect(routes()).toEqual(['delete', 'signout']);
        expect(body()).toHaveTextContent('Appeal submitted 12 Sep');
        cleanup();
        // A stamp without a status is not an appeal: nothing is derived from it.
        wall({ appealedAt: '2026-09-12T08:00:00.000Z' });
        expect(body().textContent).not.toMatch(/appeal open|appeal is open|waiting for a decision|Appeal submitted/i);
    });

    it('a decided appeal says so in words: declined is final with the reason written for them; upheld offers to check again', () => {
        wall({ appealStatus: 'rejected', canAppeal: false, appealedAt: '2026-09-12T08:00:00.000Z', appealDecidedAt: '2026-09-14T10:00:00.000Z', declineReason: 'The log shows it continued.' });
        expect(body()).toHaveTextContent('Appeal declined 14 Sep');
        expect(body()).toHaveTextContent('The decision is final.');
        expect(screen.getByTestId('door-appeal-decline-reason')).toHaveTextContent('The log shows it continued.');
        cleanup();
        wall({ appealStatus: 'accepted', canAppeal: false, appealDecidedAt: '2026-09-14T10:00:00.000Z' });
        expect(body()).toHaveTextContent('Appeal upheld 14 Sep');
        expect(screen.getByTestId('ban-wall-check')).toBeInTheDocument();
    });
});

describe('An open appeal does not soften the ban', () => {
    it('the ban stands while the appeal is open, said on the wall; its duration and countdown are unchanged by the appeal', () => {
        const timed = { expiresAt: '2026-09-25T21:14:00.000Z' };
        const without = banWallOf({ ...NOTICE, ...timed }, ORG, NOW, { timeZone: 'UTC' });
        const withAppeal = banWallOf({ ...NOTICE, ...timed, appealStatus: 'pending', canAppeal: false, appealedAt: '2026-09-12T08:00:00.000Z' }, ORG, NOW, { timeZone: 'UTC' });
        expect(withAppeal.clock).toContain(WALL_APPEAL_STANDS);
        expect(without.clock).not.toContain(WALL_APPEAL_STANDS);
        const duration = (w: typeof without) => w.facts.find((f) => f.key === 'duration');
        expect(duration(withAppeal)).toEqual(duration(without));
        expect(duration(without)?.value).toBe('14 days · ends 25 Sep 2026, 21:14');
        expect(withAppeal.clock[0]).toBe(without.clock[0]);
        wall({ ...timed, appealStatus: 'pending', canAppeal: false, appealedAt: '2026-09-12T08:00:00.000Z' });
        expect(screen.getByTestId('ban-wall-clock')).toHaveTextContent(WALL_APPEAL_STANDS);
        expect(screen.getByText(/Still yours to do\. It does not withdraw your appeal or lift the ban\./)).toBeInTheDocument();
    });
});

describe('nothing beyond my_notice', () => {
    it('the wall draws the notice\'s own facts only: a stray field (an id, a note, another member) never reaches the screen', () => {
        const leaky = { ...NOTICE, placerUserId: 4821, caseId: 'c0ffee00-0000-4000-8000-000000000001', reviewNote: 'Internal: the placer is the subject\'s ex.', otherMember: 'Kova Sen' } as unknown as BanNotice;
        render(<BanWall notice={leaky} orgName={ORG} timeZone="UTC" />);
        const text = body().textContent ?? '';
        for (const stray of ['4821', 'c0ffee00', 'Internal:', 'Kova Sen']) expect(text, stray).not.toContain(stray);
        const model = banWallOf(leaky, ORG, NOW, { timeZone: 'UTC' });
        expect(model.facts.map((f) => f.key)).toEqual(['reason', 'decided', 'date', 'duration']);
    });

    it('a wall with no session to act with (the terminal refusal) offers sign out alone', () => {
        const terminal = { ...NOTICE, canAppeal: false, appealStatus: null };
        expect(wallHasSession(terminal)).toBe(false);
        wall(terminal);
        expect(routes()).toEqual(['signout']);
        fireEvent.click(screen.getByRole('button', { name: /Sign out/ }));
        expect(h.logout).toHaveBeenCalledTimes(1);
    });
});
