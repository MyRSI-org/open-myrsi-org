import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { getUserTimezoneLabel, toLocalDatetimeValue, formatOpDateTimeWithZone } from '../lib/time';
import type { GovernmentPosition } from '../types';
import type { GovElectionRow } from '../lib/governmentReads';
import { ELECTION_QUICK, electionsQuery, landElectionsPage, mayCallElection, NO_FILTER, officeOptionsOf, outcomeLine, vacantSeatsOf } from '../components/views/government/elections/electionsListModel';
import { GOV_SEARCH_NOT_TEXT } from '../lib/governmentReads';
import { GOVERNMENT_UPDATE_EVENT } from '../lib/governmentRealtime';

// =============================================================================
// The Elections page: the server's own list on the kit FilterBar and Pager, honest about a failed read, and the call
// dialog (an election, or a by-election for a vacant elected office)
// =============================================================================
// The list reads `gov_elections` (keyset, every filter in SQL): the seam is apiService.getStateSubset. Who may call is the
// officer or a live seat that can call, from the bundle's offices and seats (never user.role).

const h = vi.hoisted(() => ({
    user: { id: 5, name: 'Ada' } as { id: number; name: string },
    perms: [] as string[],
    positions: [] as unknown[],
    holders: [] as unknown[],
    reads: [] as string[],
    pages: new Map<string, unknown>(),
    fail: false as boolean | number,
    rpc: [] as Array<{ action: string; payload: unknown }>,
    toasts: [] as string[],
}));

vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => (iso ? `T(${iso})` : '·'), { prefs: {} });
    return { useAuth: () => ({ currentUser: h.user, hasPermission: (p: string) => h.perms.includes(p) }), useFormatDate: () => fmt };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: async (action: string, payload: unknown) => { h.rpc.push({ action, payload }); return null; } }),
}));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({ governmentPositions: h.positions, governmentPositionHolders: h.holders, governmentElections: [], refreshGovernment: async () => undefined }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: (t: string) => { h.toasts.push(t); }, confirm: async () => true }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            if (h.fail) throw Object.assign(new Error('boom'), { status: typeof h.fail === 'number' ? h.fail : 500 });
            const before = new URLSearchParams(subset.slice(subset.indexOf('&') + 1)).get('before');
            return h.pages.get(before ?? 'first') ?? { govElections: [], govElectionsMeta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null }, govElectionsNext: null };
        },
    },
}));

const { default: ElectionsTab } = await import('../components/views/government/ElectionsTab');

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const inFuture = (ms: number) => new Date(Date.now() + ms).toISOString();
const localIn = (ms: number) => { const local = toLocalDatetimeValue(inFuture(ms)); return { local, iso: new Date(local).toISOString() }; };
const ZONE = getUserTimezoneLabel();

const row = (id: number, over: Partial<GovElectionRow> = {}): GovElectionRow => ({
    id, title: `Election ${id}`, status: 'Voting', electionType: 'SimpleMajority', office: { id: 3, name: 'Treasurer', abolished: false },
    isByElection: false, parentElectionId: null, candidacyStart: null, candidacyEnd: null, votingStart: null, votingEnd: null,
    countOutcome: null, flagReason: null, createdAt: inFuture(-DAY), ...over,
});
const pageOf = (rows: GovElectionRow[], next: number | null) => ({
    govElections: rows, govElectionsMeta: { cap: 25, returned: rows.length, saturated: rows.length >= 25, oldestIncludedAt: null }, govElectionsNext: next,
});
const position = (over: Partial<GovernmentPosition> = {}): GovernmentPosition => ({
    id: 3, organizationId: 'org-1', name: 'Treasurer', fillMethod: 'Elected' as GovernmentPosition['fillMethod'], maxHolders: 1,
    sortOrder: 0, permissionsGranted: [], canProposeLegislation: false, canVoteLegislation: false, canVetoLegislation: false,
    canCallElections: false, createdAt: inFuture(-30 * DAY), ...over,
});

beforeEach(() => {
    h.user = { id: 5, name: 'Ada' };
    h.perms = [];
    h.positions = [position(), position({ id: 4, name: 'Assembly seat', maxHolders: 6 }), position({ id: 5, name: 'Auditor', fillMethod: 'Appointed' as GovernmentPosition['fillMethod'] })];
    h.holders = [{ id: 1, positionId: 3, userId: 9, endedAt: null, termEndsAt: null }];
    h.reads = [];
    h.pages = new Map();
    h.fail = false;
    h.rpc = [];
    h.toasts = [];
    try { window.localStorage.clear(); } catch { /* no storage */ }
});

describe('the list: the server\'s rows, honest states', () => {
    it('reads page 1 of gov_elections and draws each row; a row opens its record', async () => {
        h.pages.set('first', pageOf([row(12, { title: 'Speaker election' }), row(11, { status: 'Counted', countOutcome: 'elected' })], null));
        const open = vi.fn();
        render(<ElectionsTab onViewElection={open} />);
        expect(await screen.findByRole('button', { name: 'Speaker election' })).toBeInTheDocument();
        expect(h.reads[0]).toBe('gov_elections&limit=25');
        fireEvent.click(screen.getByRole('button', { name: 'Speaker election' }));
        expect(open).toHaveBeenCalledWith({ id: 12 });
    });

    it('one list panel with the kit bar under it; the page rises in, its rows in turn; the order said once', async () => {
        h.pages.set('first', pageOf([row(12), row(11), row(10)], null));
        render(<ElectionsTab onViewElection={() => {}} />);
        await screen.findByRole('button', { name: 'Election 12' });
        const panel = screen.getByTestId('elections-panel');
        const list = within(panel).getByTestId('elections-list');
        expect(list.className).toContain('animate-rise');
        const bar = screen.getByRole('navigation', { name: 'Elections pages' });
        expect(bar).toHaveAttribute('data-pager', 'bar');
        expect(panel.contains(bar)).toBe(false);
        expect(panel.nextElementSibling).toBe(bar);
        const rows = within(list).getAllByTestId('election-row');
        expect(rows.map((r) => r.style.getPropertyValue('--sf-stagger'))).toEqual(['0ms', '22ms', '44ms']);
        expect(rows.every((r) => r.className.includes('sf-enter'))).toBe(true);
        // "Newest first" is the bar's; the Pager's footer never says it again.
        expect(within(panel).queryByText(/newest first/i)).toBeNull();
        expect(within(bar).queryByText(/newest first/i)).toBeNull();
    });

    it('a decided row says who won, by name; a counted one who won the count; a void one why', async () => {
        h.pages.set('first', pageOf([
            row(3, { status: 'Concluded', countOutcome: 'elected', winners: [{ id: 7, name: 'Cdr Vale', avatarUrl: null }] }),
            row(2, { status: 'Counted', countOutcome: 'elected', winners: [{ id: 8, name: 'CPO Okonkwo', avatarUrl: null }, null] }),
            row(1, { status: 'Void', countOutcome: 'no_quorum' }),
        ], null));
        render(<ElectionsTab onViewElection={() => {}} />);
        const outcomes = await screen.findAllByTestId('election-outcome');
        expect(outcomes.map((o) => o.textContent)).toEqual([
            'Elected: Cdr Vale',
            'CPO Okonkwo and a former member won the count. Waiting to be certified.',
            'Below quorum',
        ]);
    });

    it('a failed read says so and offers to try again: never "no elections"', async () => {
        h.fail = true;
        render(<ElectionsTab onViewElection={() => {}} />);
        expect(await screen.findByTestId('elections-unavailable')).toHaveTextContent("Couldn't read the elections.");
        expect(screen.queryByTestId('elections-empty')).toBeNull();
        h.fail = false;
        h.pages.set('first', pageOf([row(1)], null));
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByTestId('elections-list')).toBeInTheDocument();
    });

    it('empty only on a read that succeeded; filtered, it says nothing matches', async () => {
        render(<ElectionsTab onViewElection={() => {}} />);
        expect(await screen.findByTestId('elections-empty')).toHaveTextContent('No elections have been called yet.');
        fireEvent.click(within(screen.getByRole('group', { name: 'Filter by stage' })).getByRole('button', { name: /Voting/ }));
        await waitFor(() => expect(screen.getByTestId('elections-empty')).toHaveTextContent('No elections match.'));
    });

    it('the quick row, the office facet and the search each reach the server\'s query (in SQL, never a filter of a page)', async () => {
        h.positions = [position()];
        render(<ElectionsTab onViewElection={() => {}} />);
        await screen.findByTestId('elections-empty');
        fireEvent.click(within(screen.getByRole('group', { name: 'Filter by stage' })).getByRole('button', { name: /To certify/ }));
        await waitFor(() => expect(h.reads.at(-1)).toBe('gov_elections&limit=25&status=Counting%2CCounted'));
        fireEvent.change(screen.getByRole('searchbox', { name: /Search elections/ }), { target: { value: 'speaker' } });
        await waitFor(() => expect(h.reads.at(-1)).toBe('gov_elections&limit=25&status=Counting%2CCounted&q=speaker'), { timeout: 2000 });
    });

    it('the stage row is a partition: every status in exactly one pill', () => {
        const all = ['Draft', 'Candidacy', 'Voting', 'Counting', 'Counted', 'Concluded', 'Void', 'Cancelled', 'Runoff'];
        const placed = ELECTION_QUICK.flatMap((o) => o.statuses ?? []);
        expect([...placed].sort()).toEqual([...all].sort());
        expect(ELECTION_QUICK.map((o) => o.label)).toEqual(['All', 'Nominations', 'Voting', 'To certify', 'Decided']);
    });

    it('a search the server would refuse is said on the field and never sent', async () => {
        render(<ElectionsTab onViewElection={() => {}} />);
        await screen.findByTestId('elections-empty');
        const n = h.reads.length;
        const field = screen.getByRole('searchbox', { name: /Search elections/ });
        fireEvent.change(field, { target: { value: 'a\tb' } });
        expect(screen.getByTestId('elections-search-problem')).toHaveTextContent(GOV_SEARCH_NOT_TEXT);
        expect(field).toHaveAttribute('aria-invalid', 'true');
        await new Promise((r) => setTimeout(r, 450));
        expect(h.reads).toHaveLength(n);
    });

    it('a filter the server refused (a 400) says so with no Try again (it would be refused again); Clear all is the way back', async () => {
        h.fail = 400;
        render(<ElectionsTab onViewElection={() => {}} />);
        const box = await screen.findByTestId('elections-unavailable');
        expect(box).toHaveTextContent("These filters couldn't be used. Clear them to see every election.");
        expect(within(box).queryByRole('button', { name: 'Try again' })).toBeNull();
    });

    it('the Office facet offers every office the bundle lists, any fill method, and an abolished one a row named', () => {
        const opts = officeOptionsOf([{ id: 3, name: 'Treasurer' }, { id: 5, name: 'Auditor' }], new Map([[9, { name: 'Old Chair', abolished: true }], [3, { name: 'Treasurer', abolished: false }]]));
        expect(opts).toEqual([{ value: 5, label: 'Auditor' }, { value: 9, label: 'Old Chair (abolished)' }, { value: 3, label: 'Treasurer' }]);
    });

    it('a row\'s abolished office stays on the Office facet once read', async () => {
        h.positions = [position()];
        h.pages.set('first', pageOf([row(1, { office: { id: 9, name: 'Old Chair', abolished: true } })], null));
        render(<ElectionsTab onViewElection={() => {}} />);
        await screen.findByRole('button', { name: 'Election 1' });
        fireEvent.click(screen.getByRole('button', { name: /Office/ }));
        expect(await screen.findByRole('menuitemradio', { name: /Old Chair \(abolished\)/ })).toBeInTheDocument();
    });

    it('the Pager walks the server\'s cursor: Older reads the page after the last id, Newer goes back without a read', async () => {
        h.pages.set('first', pageOf(Array.from({ length: 25 }, (_, i) => row(100 - i)), 76));
        h.pages.set('76', pageOf([row(75, { title: 'The oldest' })], null));
        render(<ElectionsTab onViewElection={() => {}} />);
        await screen.findByRole('button', { name: 'Election 100' });
        fireEvent.click(screen.getByRole('button', { name: /Older/ }));
        expect(await screen.findByRole('button', { name: 'The oldest' })).toBeInTheDocument();
        expect(h.reads.at(-1)).toBe('gov_elections&limit=25&before=76');
        const reads = h.reads.length;
        fireEvent.click(screen.getByRole('button', { name: /Newer/ }));
        expect(await screen.findByRole('button', { name: 'Election 100' })).toBeInTheDocument();
        expect(h.reads).toHaveLength(reads);
    });

    it('a voter sees whether they voted in an open poll, never how', async () => {
        h.perms = ['gov:participate'];
        h.pages.set('first', pageOf([row(1, { hasVoted: true }), row(2, { hasVoted: false })], null));
        render(<ElectionsTab onViewElection={() => {}} />);
        const marks = await screen.findAllByTestId('election-my-vote');
        expect(marks.map((m) => m.textContent)).toEqual(["You've voted", "You haven't voted yet"]);
    });

    it('a change to an election re-reads page 1 in place', async () => {
        render(<ElectionsTab onViewElection={() => {}} />);
        await screen.findByTestId('elections-empty');
        const n = h.reads.length;
        act(() => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail: { kind: 'election', id: 4 } })); });
        await waitFor(() => expect(h.reads.length).toBe(n + 1));
        act(() => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail: { kind: 'bill', id: 4 } })); });
        expect(h.reads.length).toBe(n + 1);
    });
});

describe('the model', () => {
    it('a page lands only in its shape', () => {
        expect(landElectionsPage({ govElections: [row(1)], govElectionsMeta: { cap: 25, returned: 1, saturated: false, oldestIncludedAt: null }, govElectionsNext: null })).not.toBeNull();
        expect(landElectionsPage({ govElections: [] })).toBeNull();
        expect(landElectionsPage({ govElections: [{ id: 'x' }], govElectionsMeta: { cap: 25, returned: 1, saturated: false }, govElectionsNext: null })).toBeNull();
        expect(landElectionsPage(null)).toBeNull();
    });
    it('the query carries only what is set', () => {
        expect(electionsQuery(NO_FILTER, 50, null)).toBe('gov_elections&limit=50');
        expect(electionsQuery({ quick: 'decided', officeId: 7, search: '  x  ' }, 25, 9)).toBe('gov_elections&limit=25&before=9&status=Concluded%2CVoid%2CCancelled%2CRunoff&office=7&q=x');
    });
    it('who may call: an officer, or a LIVE seat that can call (never a lapsed one)', () => {
        const positions = [{ id: 1, canCallElections: true }, { id: 2, canCallElections: false }];
        expect(mayCallElection(5, true, [], [], Date.now())).toBe(true);
        expect(mayCallElection(5, false, positions, [{ userId: 5, positionId: 1, endedAt: undefined, termEndsAt: undefined }], Date.now())).toBe(true);
        expect(mayCallElection(5, false, positions, [{ userId: 5, positionId: 1, endedAt: undefined, termEndsAt: inFuture(-HOUR) }], Date.now())).toBe(false);
        expect(mayCallElection(5, false, positions, [{ userId: 5, positionId: 2, endedAt: undefined, termEndsAt: undefined }], Date.now())).toBe(false);
    });
    it('a decided row\'s words: the winners by name, a gone one as a former member, an officer\'s void as voided', () => {
        expect(outcomeLine({ status: 'Concluded', countOutcome: 'elected', winners: [{ id: 1, name: 'A', avatarUrl: null }, { id: 2, name: 'B', avatarUrl: null }, null] })).toBe('Elected: A, B and a former member');
        expect(outcomeLine({ status: 'Counted', countOutcome: 'elected', winners: [] })).toBe('Counted. Waiting to be certified.');
        expect(outcomeLine({ status: 'Void', countOutcome: 'elected' })).toBe('Voided');
        expect(outcomeLine({ status: 'Runoff', countOutcome: 'runoff' })).toBe('Went to a runoff');
    });
    it('a vacant seat is an elected office with fewer live seats than it has', () => {
        const v = vacantSeatsOf([{ id: 1, fillMethod: 'Elected', maxHolders: 2 }, { id: 2, fillMethod: 'Appointed', maxHolders: 1 }, { id: 3, fillMethod: 'Elected', maxHolders: 1 }] as never,
            [{ positionId: 1, endedAt: undefined, termEndsAt: undefined }, { positionId: 3, endedAt: undefined, termEndsAt: undefined }], Date.now());
        expect([...v.entries()]).toEqual([[1, 1]]);
    });
});

describe('calling an election (an officer or a calling seat), and a by-election for a vacant elected office', () => {
    const open = async () => {
        render(<ElectionsTab onViewElection={() => {}} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Call an election' }));
        return screen.getByRole('dialog');
    };
    const fill = (d: HTMLElement, label: string | RegExp, value: string) => fireEvent.change(within(d).getByLabelText(label), { target: { value } });

    it('absent for a member who may not call', async () => {
        render(<ElectionsTab onViewElection={() => {}} />);
        await screen.findByTestId('elections-empty');
        expect(screen.queryByRole('button', { name: 'Call an election' })).toBeNull();
    });

    it('offers only elected offices; refuses more winners than seats; sends the windows set as ISO', async () => {
        h.perms = ['gov:electoral_officer'];
        const d = await open();
        const options = Array.from(within(d).getByLabelText(/^Office/).querySelectorAll('option')).map((o) => o.textContent);
        expect(options).toEqual(['Select an office', 'Treasurer (1 seat)', 'Assembly seat (6 seats)']);
        // The method in the record's own words (one list): sentence case.
        expect(Array.from(within(d).getByLabelText('Method').querySelectorAll('option')).map((o) => o.textContent)).toContain('Simple majority');
        fill(d, /Title/, 'Treasurer election');
        fill(d, /^Office/, '3');
        fill(d, 'Winners', '2');
        fireEvent.submit(d.querySelector('form') as HTMLFormElement);
        expect(await within(d).findByText('Treasurer has 1 seat.')).toBeInTheDocument();
        fill(d, 'Winners', '1');
        const opens = localIn(DAY);
        fill(d, 'Candidacy opens', opens.local);
        fireEvent.click(within(d).getByRole('button', { name: 'Call election' }));
        await waitFor(() => expect(h.rpc).toHaveLength(1));
        expect(h.rpc[0]).toEqual({ action: 'gov:create_election', payload: { electionData: expect.objectContaining({ positionId: 3, title: 'Treasurer election', maxWinners: 1, candidacyStart: opens.iso }) } });
        expect(within(d).getByTestId('schedule-zone')).toHaveTextContent(`Times in ${ZONE}`);
    });

    it('a by-election offers only the elected offices with an empty seat and goes to gov:call_by_election', async () => {
        h.perms = ['gov:electoral_officer'];
        const d = await open();
        fireEvent.click(within(d).getByRole('radio', { name: /A vacant seat/ }));
        expect(within(d).getByRole('heading', { name: 'Call a by-election' })).toBeInTheDocument();
        const options = Array.from(within(d).getByLabelText(/^Office/).querySelectorAll('option')).map((o) => o.textContent);
        // Treasurer is full (one live seat of one); the Assembly has six empty.
        expect(options).toEqual(['Select an office', 'Assembly seat (6 empty seats)']);
        fill(d, /Title/, 'Assembly by-election');
        fill(d, /^Office/, '4');
        fireEvent.click(within(d).getByRole('button', { name: 'Call by-election' }));
        await waitFor(() => expect(h.rpc).toHaveLength(1));
        expect(h.rpc[0].action).toBe('gov:call_by_election');
        expect(h.toasts).toEqual(['By-election called']);
    });

    it('a member in a live seat that can call may call; the by-election is the one dialog\'s choice while a seat is empty', async () => {
        h.positions = [position({ id: 3, canCallElections: true, maxHolders: 2 })];
        h.holders = [{ id: 1, positionId: 3, userId: 5, endedAt: null, termEndsAt: null }];
        const canCreate = vi.fn();
        render(<ElectionsTab onViewElection={() => {}} embedded onCanCreate={canCreate} createOpen />);
        await waitFor(() => expect(canCreate).toHaveBeenLastCalledWith(true));
        const d = screen.getByRole('dialog');
        expect(within(d).getByRole('radio', { name: /A vacant seat/ })).toBeInTheDocument();
    });

    it('refuses a schedule out of order', async () => {
        h.perms = ['gov:electoral_officer'];
        const d = await open();
        fill(d, /Title/, 'Treasurer election');
        fill(d, /^Office/, '3');
        fill(d, 'Candidacy opens', localIn(2 * DAY).local);
        fill(d, 'Nominations close', localIn(DAY).local);
        fireEvent.click(within(d).getByRole('button', { name: 'Call election' }));
        expect(await within(d).findByText('Set this after candidacy opens.')).toBeInTheDocument();
        expect(h.rpc).toEqual([]);
    });

    it('formats a row\'s next step in the viewer\'s zone', async () => {
        const closes = inFuture(DAY);
        h.pages.set('first', pageOf([row(1, { status: 'Candidacy', candidacyEnd: closes })], null));
        render(<ElectionsTab onViewElection={() => {}} />);
        const r = await screen.findByTestId('election-row');
        expect(r).toHaveTextContent(`Nominations close ${formatOpDateTimeWithZone(closes, {})}`);
    });
});
