import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup, waitFor } from '@testing-library/react';
import { permissionSatisfied } from '../lib/permissionImplications';

// =============================================================================
// The Government Overview, mounted, read from the strict gov_overview.
//   - for whoever can act it leads with what needs the government's attention, worst first (the chair empty longest first
//     within its tier), each row opening its record;
//   - a row is listed only for a viewer who holds its act (plan 1d), and its VERB is that act: fill a seat (gov:manage;
//     gov:admin for a seat with power; never where the server says the delegation rule refuses this viewer), certify (an
//     electoral officer the read says does not stand in that count), call a by-election (an electoral officer or a live
//     calling seat), conclude a stalled bill's vote (gov:manage); a citizen sees no list, the structure still dates each
//     empty chair;
//   - an empty chair counts its days from the server's replay, and says Vacant only when that was not read;
//   - a block that failed says "Couldn't check" in its place and never empties the others; a read that failed whole says
//     so; the structure's "No offices" only from a read that succeeded.
// =============================================================================

const NOW = Date.parse('2026-09-15T12:00:00Z');
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

const h = vi.hoisted(() => ({
    perms: [] as string[],
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => `d(${String(s ?? '').slice(0, 10)})`, time: () => '', prefs: { timezone: 'UTC' } }),
    me: { id: 5, name: 'Ada' },
    answer: null as unknown,
    // gov_citizen (the home strip's read), answered on its own; 'fail' is a failed read.
    citizen: null as unknown,
    reads: [] as string[],
    positions: [] as unknown[],
    holders: [] as unknown[],
    rpc: [] as Array<{ action: string; payload: unknown }>,
    config: null as unknown,
    openConsole: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.me, hasPermission: (p: string) => permissionSatisfied(h.perms, p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({ governmentConfig: h.config, governmentPositions: h.positions, governmentPositionHolders: h.holders, refreshGovernment: async () => undefined }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        rpcAction: async (action: string, payload: unknown) => { h.rpc.push({ action, payload }); return null; },
    }),
}));
// The directory (MembersContext `members`): Clients are already out of it by the Client ROLE ID.
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        members: [{ id: 7, name: 'Teodor Vance', roleId: 2 }, { id: 3, name: 'Seated Already', roleId: 2 }],
        usersMeta: { cap: 1000, returned: 2, saturated: false, oldestIncludedAt: null },
    }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openConsole: h.openConsole }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
vi.mock('../hooks/useNow', () => ({ useNow: () => new Date(NOW) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            if (subset.startsWith('gov_citizen')) {
                if (h.citizen === 'fail') throw Object.assign(new Error('down'), { status: 500 });
                return structuredClone(h.citizen);
            }
            if (h.answer === 'fail') throw Object.assign(new Error('down'), { status: 500 });
            // Refused before any reader runs (a Client, no gov:view, Government switched off: tests/govReadsDispatch.test.ts).
            if (h.answer === 'refused') throw Object.assign(new Error('Forbidden'), { status: 403 });
            return structuredClone(h.answer);
        },
    },
}));

const { default: GovernmentOverview } = await import('../components/views/government/GovernmentOverview');

const META = { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null };
const list = <T,>(rows: T[]) => ({ rows, meta: { ...META, returned: rows.length } });
const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const office = (id: number, name: string, over: Record<string, unknown> = {}) => ({
    id, name, icon: null, fillMethod: 'Appointed', maxHolders: 1, termLengthDays: null, apex: false, holders: [] as unknown[], ...over,
});

/** A government: the Treasurer (elected, empty 13 days), a Herald (a title, empty 2 days), the QM (term ending), the Assembly. */
function overview(over: Record<string, unknown> = {}) {
    return {
        vacancies: { state: 'ok', data: list([
            { office: { id: 3, name: 'Treasurer', abolished: false }, branchName: 'Executive', vacant: 1, emptySince: [iso(NOW - 13 * DAY)] },
            { office: { id: 6, name: 'Herald', abolished: false }, branchName: 'Executive', vacant: 1, emptySince: [iso(NOW - 2 * DAY)] },
        ]) },
        termsEnding: { state: 'ok', data: list([
            { holderId: 21, office: { id: 2, name: 'Quartermaster-General', abolished: false }, person: person(4, 'CPO Okonkwo'), termEndsAt: iso(NOW + 12 * DAY) },
        ]) },
        stalledBills: { state: 'ok', data: list([{ id: 40, title: 'Salvage Rights Bill', votingStart: iso(NOW - 16 * DAY) }]) },
        elections: { state: 'ok', data: {
            awaitingCertification: list([{ id: 13, title: 'Speaker election', status: 'Counted', office: { id: 4, name: 'Speaker', abolished: false }, flagReason: null, countedAt: iso(NOW - DAY), viewerStands: false }]),
            flagged: list([]),
        } },
        floor: { bills: { state: 'ok', data: 2 }, motions: { state: 'ok', data: 1 }, orders: { state: 'ok', data: 7 } },
        decided: { state: 'ok', data: [{ kind: 'bill', id: 9, title: 'Salvage Levy Act', outcome: 'Passed', at: iso(NOW - 11 * DAY) }] },
        structure: { state: 'ok', data: {
            government: { name: "The Republic of Jim's Rescue", description: null, type: 'democratic_republic', foundedAt: '2025-03-01T00:00:00Z' },
            branches: [
                { id: 1, name: 'Executive', branchType: 'Executive', icon: null, offices: [
                    office(1, 'Director', { holders: [{ holderId: 20, person: person(1, 'Cdr Vale'), startedAt: iso(NOW - 90 * DAY), termEndsAt: iso(NOW + 160 * DAY) }] }),
                    office(2, 'Quartermaster-General', { fillMethod: 'Elected', apex: true, holders: [{ holderId: 21, person: person(4, 'CPO Okonkwo'), startedAt: iso(NOW - 90 * DAY), termEndsAt: iso(NOW + 12 * DAY) }] }),
                    office(3, 'Treasurer', { fillMethod: 'Elected', apex: true }),
                    office(6, 'Herald'),
                ] },
                { id: 2, name: 'Assembly', branchType: 'Legislative', icon: null, offices: [
                    office(5, 'Assembly seats', { fillMethod: 'Elected', apex: true, maxHolders: 6, holders: [1, 2, 3, 4, 5, 6].map((n) => ({ holderId: 30 + n, person: person(10 + n, `M${n}`), startedAt: iso(NOW - DAY), termEndsAt: null })) }),
                ] },
            ],
            unbranched: [],
        } },
        ...over,
    };
}

const onOpen = vi.fn();
const mount = async (answer: unknown = overview()) => {
    h.answer = answer;
    const out = render(<GovernmentOverview onOpen={onOpen} />);
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading government' })).toBeNull());
    return out;
};
const row = (key: string) => document.querySelector(`[data-attention="${key}"]`) as HTMLElement | null;
const verbOf = (key: string) => { const r = row(key); return r ? within(r).queryByTestId('attention-verb') : null; };
/** Every act the list offers: an officer who manages and administers. */
const EVERY_ACT = ['gov:view', 'gov:manage', 'gov:admin', 'gov:electoral_officer'];

beforeEach(() => {
    h.perms = ['gov:view'];
    h.me = { id: 5, name: 'Ada' };
    h.reads = [];
    h.citizen = null;
    h.positions = [];
    h.holders = [];
    h.rpc = [];
    h.config = null;
    h.openConsole.mockReset();
    onOpen.mockReset();
});
afterEach(() => cleanup());

describe('the attention list', () => {
    it('reads gov_overview once and leads with what is broken, worst first; each row opens its record', async () => {
        h.perms = EVERY_ACT;
        await mount();
        expect(h.reads).toEqual(['gov_overview']);
        const keys = Array.from(document.querySelectorAll('[data-attention]')).map((r) => r.getAttribute('data-attention'));
        // A chair empty 13 days (risk) first, then the younger vacancy, the term ending, the count, the stalled bill.
        expect(keys).toEqual(['vacancy-3', 'vacancy-6', 'term-21', 'count-13', 'bill-40']);
        expect(screen.getByTestId('gov-attention-count')).toHaveTextContent('5');
        const at = (key: string) => row(key) as HTMLElement;
        expect(at('vacancy-3')).toHaveTextContent('Treasurer · vacant');
        expect(within(at('vacancy-3')).getByTestId('attention-state')).toHaveTextContent('Vacant 13 days');
        expect(within(at('vacancy-3')).getByTestId('attention-state').className).toContain('text-risk');
        expect(within(at('vacancy-6')).getByTestId('attention-state').className).toContain('text-warn');
        expect(within(at('term-21')).getByTestId('attention-state')).toHaveTextContent('12 days left');
        fireEvent.click(within(at('vacancy-3')).getByRole('button', { name: /Treasurer/ }));
        expect(onOpen).toHaveBeenLastCalledWith({ page: 'overview', record: { kind: 'office', id: '3' } });
        fireEvent.click(within(at('count-13')).getByRole('button', { name: /Speaker election/ }));
        expect(onOpen).toHaveBeenLastCalledWith({ page: 'elections', record: { kind: 'election', id: '13' } });
        fireEvent.click(within(at('bill-40')).getByRole('button', { name: /Salvage Rights Bill/ }));
        expect(onOpen).toHaveBeenLastCalledWith({ page: 'bills', record: { kind: 'bill', id: '40' } });
    });

    it('within a tier the chair empty longest leads (the worst first), and so does the page\'s one primary verb', async () => {
        h.perms = ['gov:view', 'gov:manage'];
        const titles = [office(11, 'Steward'), office(12, 'Marshal'), office(13, 'Herald'), office(14, 'Clerk')];
        const vacant = (id: number, name: string, days: number) => ({ office: { id, name, abolished: false }, branchName: 'Executive', vacant: 1, emptySince: [iso(NOW - days * DAY)] });
        await mount(overview({
            vacancies: { state: 'ok', data: list([vacant(11, 'Steward', 20), vacant(12, 'Marshal', 90), vacant(13, 'Herald', 2), vacant(14, 'Clerk', 8)]) },
            termsEnding: { state: 'ok', data: list([]) },
            stalledBills: { state: 'ok', data: list([]) },
            elections: { state: 'ok', data: { awaitingCertification: list([]), flagged: list([]) } },
            structure: { state: 'ok', data: { government: null, branches: [{ id: 1, name: 'Executive', branchType: 'Executive', icon: null, offices: titles }], unbranched: [] } },
        }));
        const keys = Array.from(document.querySelectorAll('[data-attention]')).map((r) => r.getAttribute('data-attention'));
        // 90 and 20 days (risk) first, oldest first; then 8 and 2 (warn), oldest first.
        expect(keys).toEqual(['vacancy-12', 'vacancy-11', 'vacancy-14', 'vacancy-13']);
        expect(verbOf('vacancy-12')?.className).toMatch(/from-brand-2/);
        expect(verbOf('vacancy-11')?.className).not.toMatch(/from-brand-2/);
    });

    it('a member who holds none of the acts gets no list at all; the structure still dates every empty chair', async () => {
        await mount();
        expect(screen.queryByTestId('gov-attention')).toBeNull();
        expect(document.querySelectorAll('[data-attention]')).toHaveLength(0);
        expect(within(document.querySelector('[data-office-id="3"]') as HTMLElement).getByTestId('empty-chair-said')).toHaveTextContent('Treasurer, vacant for 13 days');
        // Nor is a member who can act on nothing told what could not be checked.
        cleanup();
        await mount(overview({ termsEnding: { state: 'unavailable' } }));
        expect(screen.queryByTestId('gov-attention-unread')).toBeNull();
    });

    it('a row is listed only for whoever holds its act: a Dispatcher sees the title to fill and the stalled bill, nothing else', async () => {
        h.perms = ['gov:view', 'gov:manage'];
        await mount();
        const keys = Array.from(document.querySelectorAll('[data-attention]')).map((r) => r.getAttribute('data-attention'));
        expect(keys).toEqual(['vacancy-6', 'bill-40']);
        expect(screen.getByTestId('gov-attention-count')).toHaveTextContent('2');
    });

    it('the delegation rule: an office the server says this viewer may not seat in offers no Appoint (the row goes with it)', async () => {
        h.perms = ['gov:view', 'gov:manage'];
        const o = overview();
        const exec = (o.structure as { data: { branches: Array<{ offices: Array<Record<string, unknown>> }> } }).data.branches[0];
        exec.offices[3] = { ...exec.offices[3], mayHandSeat: false };
        await mount(o);
        expect(row('vacancy-6')).toBeNull();
        cleanup();
        exec.offices[3] = { ...exec.offices[3], mayHandSeat: true };
        await mount(o);
        expect(verbOf('vacancy-6')).toHaveTextContent('Appoint');
    });

    it('fill a seat: gov:manage appoints into a title, never into a seat that carries power; gov:admin into either', async () => {
        h.perms = ['gov:view', 'gov:manage'];
        await mount();
        expect(verbOf('vacancy-6')).toHaveTextContent('Appoint');
        // The Treasurer is an elected seat with power: a Dispatcher has no verb there, so no row.
        expect(row('vacancy-3')).toBeNull();
        cleanup();
        h.perms = ['gov:view', 'gov:manage', 'gov:admin'];
        await mount();
        expect(verbOf('vacancy-3')).toHaveTextContent('Appoint');
        expect(verbOf('vacancy-6')).toHaveTextContent('Appoint');
        // gov:admin without gov:manage cannot hand-seat at all (the dispatcher asks gov:manage first).
        cleanup();
        h.perms = ['gov:view', 'gov:admin'];
        await mount();
        expect(verbOf('vacancy-3')).toBeNull();
    });

    it('call a by-election and schedule the next one: an electoral officer, or a live seat that can call; nobody else', async () => {
        h.perms = ['gov:view', 'gov:manage', 'gov:admin'];
        await mount();
        expect(verbOf('term-21')).toBeNull();
        cleanup();
        h.perms = ['gov:view', 'gov:electoral_officer'];
        await mount();
        expect(verbOf('vacancy-3')).toHaveTextContent('Call by-election');
        expect(verbOf('term-21')).toHaveTextContent('Schedule election');
        // The worst row's verb is the page's one primary.
        expect(verbOf('vacancy-3')?.className).toMatch(/from-brand-2/);
        expect(verbOf('term-21')?.className).not.toMatch(/from-brand-2/);
        cleanup();
        // A member in a live seat of an office that can call elections.
        h.perms = ['gov:view'];
        h.positions = [{ id: 1, canCallElections: true }];
        h.holders = [{ userId: 5, positionId: 1, endedAt: null, termEndsAt: null }];
        await mount();
        expect(verbOf('vacancy-3')).toHaveTextContent('Call by-election');
        // ...but not once that seat's term has run out.
        cleanup();
        h.holders = [{ userId: 5, positionId: 1, endedAt: null, termEndsAt: iso(NOW - DAY) }];
        await mount();
        expect(verbOf('vacancy-3')).toBeNull();
    });

    it('certify: an electoral officer the read says does not stand in that count; a standing officer, or a standing not read, gets none', async () => {
        h.perms = ['gov:view', 'gov:electoral_officer'];
        await mount();
        expect(verbOf('count-13')).toHaveTextContent('Certify');
        fireEvent.click(verbOf('count-13') as HTMLElement);
        expect(onOpen).toHaveBeenLastCalledWith({ page: 'elections', record: { kind: 'election', id: '13' } });
        cleanup();
        const standing = overview();
        (standing.elections as { data: { awaitingCertification: { rows: Array<Record<string, unknown>> } } }).data.awaitingCertification.rows[0].viewerStands = true;
        await mount(standing);
        expect(verbOf('count-13')).toBeNull();
        cleanup();
        const unknown = overview();
        delete (unknown.elections as { data: { awaitingCertification: { rows: Array<Record<string, unknown>> } } }).data.awaitingCertification.rows[0].viewerStands;
        await mount(unknown);
        expect(verbOf('count-13')).toBeNull();
        cleanup();
        h.perms = ['gov:view', 'gov:manage'];
        await mount();
        expect(verbOf('count-13')).toBeNull();
        expect(verbOf('bill-40')).toHaveTextContent('View bill');
    });

    it('Appoint opens the dialog for that office: the directory only (never a Client), the seated left out; the server is asked once', async () => {
        h.perms = ['gov:view', 'gov:manage'];
        await mount();
        fireEvent.click(verbOf('vacancy-6') as HTMLElement);
        const dialog = await screen.findByTestId('appoint-dialog');
        expect(within(dialog).getByText('Teodor Vance')).toBeInTheDocument();
        expect(within(dialog).queryByText('A Client')).toBeNull();
        expect(within(dialog).getAllByRole('radio')).toHaveLength(2);
        // The roster window was read whole: no "may not include every member".
        expect(within(dialog).queryByTestId('appoint-cut')).toBeNull();
        fireEvent.click(within(dialog).getByRole('radio', { name: /Teodor Vance/ }));
        fireEvent.click(within(dialog).getByTestId('appoint-submit'));
        await waitFor(() => expect(h.rpc).toEqual([{ action: 'gov:appoint_holder', payload: { positionId: 6, targetUserId: 7 } }]));
    });
});

// A viewer with nothing in the attention list is led by Your votes (gov_citizen's "needs me", read only then); a
// stalled bill says how many seats have voted, exact, or that it could not tell.
describe('Your votes and the stalled bill', () => {
    const owed = [
        { kind: 'election', id: 13, title: 'Speaker election', closesAt: iso(NOW + 2 * DAY) },
        { kind: 'motion', id: 8, title: 'Recall the Herald', closesAt: null },
    ];

    it('a citizen with nothing to attend to is led by Your votes: each vote opens its record with Vote', async () => {
        h.citizen = { needsMe: { state: 'ok', data: owed }, changedForMe: { state: 'ok', data: list([]) }, decided: { state: 'ok', data: [] } };
        await mount();
        const votes = await screen.findByTestId('gov-your-votes');
        expect(h.reads).toEqual(['gov_overview', 'gov_citizen']);
        expect(screen.queryByTestId('gov-attention')).toBeNull();
        expect(within(votes).getByRole('heading', { name: 'Your votes' })).toBeInTheDocument();
        expect(await within(votes).findByText('Speaker election')).toBeInTheDocument();
        expect(votes).toHaveTextContent('Election · closes in 2 days');
        expect(votes).toHaveTextContent('Motion · voting is open');
        expect(within(votes).getByTestId('gov-your-votes-count')).toHaveTextContent('2 pending');
        // It leads: before the structure in the page.
        expect(votes.parentElement?.className.split(/\s+/)).toContain('order-1');
        expect(screen.getByTestId('gov-structure').parentElement?.className.split(/\s+/)).toContain('order-3');
        fireEvent.click(within(votes).getAllByTestId('gov-your-votes-vote')[0]);
        expect(onOpen).toHaveBeenLastCalledWith({ page: 'elections', record: { kind: 'election', id: '13' } });
    });

    it('none owed is said only from a read that worked; a failed read says so with Try again; with rows to attend to it is not drawn', async () => {
        h.citizen = { needsMe: { state: 'ok', data: [] }, changedForMe: { state: 'ok', data: list([]) }, decided: { state: 'ok', data: [] } };
        await mount();
        expect(await screen.findByTestId('gov-your-votes-none')).toHaveTextContent('No pending votes');
        cleanup();
        h.citizen = { needsMe: { state: 'unavailable' }, changedForMe: { state: 'ok', data: list([]) }, decided: { state: 'ok', data: [] } };
        await mount();
        expect(await screen.findByTestId('gov-your-votes-unread')).toHaveTextContent("Couldn't load votes");
        expect(screen.queryByTestId('gov-your-votes-none')).toBeNull();
        cleanup();
        h.citizen = 'fail';
        await mount();
        expect(await screen.findByTestId('gov-your-votes-unread')).toBeInTheDocument();
        cleanup();
        h.reads = [];
        h.perms = ['gov:view', 'gov:manage'];
        await mount();
        expect(screen.getByTestId('gov-attention')).toBeInTheDocument();
        expect(screen.queryByTestId('gov-your-votes')).toBeNull();
        expect(h.reads).toEqual(['gov_overview']);
    });

    it('a stalled bill says "3 of 7 seats have voted · open 16 days"; unread, it says so; never a 0', async () => {
        h.perms = ['gov:view', 'gov:manage'];
        await mount(overview({ stalledBills: { state: 'ok', data: list([{ id: 40, title: 'Salvage Rights Bill', votingStart: iso(NOW - 16 * DAY), seatsVoted: { voted: 3, seats: 7 } }]) } }));
        expect(row('bill-40')).toHaveTextContent('3 of 7 seats have voted · open 16 days');
        cleanup();
        await mount(overview({ stalledBills: { state: 'ok', data: list([{ id: 40, title: 'Salvage Rights Bill', votingStart: iso(NOW - 16 * DAY), seatsVoted: null }]) } }));
        expect(row('bill-40')).toHaveTextContent('Voter count unavailable · open 16 days');
    });
});

describe('the structure', () => {
    it('branches as columns; a held seat shows its holder and its recorded term; an empty chair its days; a multi-seat office its count', async () => {
        await mount();
        // The structure's card header is the org's accent (the card-header rule).
        expect(screen.getByRole('heading', { name: 'Offices' }).className).toMatch(/\btext-accent\b/);
        expect(screen.getByTestId('gov-structure-facts')).toHaveTextContent('2 branches · 5 offices · 8 of 10 seats filled');
        const branches = screen.getAllByTestId('gov-branch');
        expect(branches.map((b) => b.getAttribute('aria-label'))).toEqual(['Executive', 'Assembly']);
        const qm = document.querySelector('[data-office-id="2"]') as HTMLElement;
        expect(qm).toHaveTextContent('CPO Okonkwo');
        expect(within(qm).getByTestId('office-term-left')).toHaveTextContent('12 days left');
        expect(within(qm).getByTestId('office-term-left').className).toContain('text-warn');
        const director = document.querySelector('[data-office-id="1"]') as HTMLElement;
        expect(within(director).getByTestId('office-term-left')).toHaveTextContent('to d(2027-02-22)');
        const treasurer = document.querySelector('[data-office-id="3"]') as HTMLElement;
        expect(within(treasurer).getByTestId('empty-chair-said')).toHaveTextContent('Treasurer, vacant for 13 days');
        expect(document.querySelector('[data-office-id="5"]')).toHaveTextContent('6 of 6 filled');
        fireEvent.click(treasurer);
        expect(onOpen).toHaveBeenLastCalledWith({ page: 'overview', record: { kind: 'office', id: '3' } });
        expect(screen.getByTestId('government-identity')).toHaveTextContent("The Republic of Jim's Rescue");
    });

    it('an empty chair whose history was not read says Vacant only, never a guessed 0', async () => {
        h.perms = EVERY_ACT;
        const o = overview();
        (o.vacancies as { data: { rows: Array<{ emptySince: unknown }> } }).data.rows[0].emptySince = null;
        await mount(o);
        const treasurer = document.querySelector('[data-office-id="3"]') as HTMLElement;
        expect(within(treasurer).getByTestId('empty-chair-said')).toHaveTextContent(/^Treasurer, vacant$/);
        expect(within(row('vacancy-3') as HTMLElement).getByTestId('attention-state')).toHaveTextContent(/^Vacant$/);
        // And with the whole vacancies block unread, the chairs are undated too and the list says what it could not check.
        cleanup();
        await mount(overview({ vacancies: { state: 'unavailable' } }));
        expect(within(document.querySelector('[data-office-id="3"]') as HTMLElement).getByTestId('empty-chair-said')).toHaveTextContent(/^Treasurer, vacant$/);
        expect(screen.getByTestId('gov-attention-unread')).toHaveTextContent("Couldn't load vacant seats");
    });

    it('"No offices" only from a structure that was read, with Set up for gov:admin alone; an unread one says so instead', async () => {
        const none = overview({ structure: { state: 'ok', data: { government: { name: 'G', description: null, type: null, foundedAt: null }, branches: [], unbranched: [] } } });
        h.perms = ['gov:view', 'gov:manage'];
        await mount(none);
        expect(screen.getByTestId('gov-structure-empty')).toHaveTextContent('No offices');
        expect(screen.queryByTestId('gov-set-up')).toBeNull();
        cleanup();
        h.perms = ['gov:view', 'gov:admin'];
        await mount(none);
        fireEvent.click(screen.getByTestId('gov-set-up'));
        // Set up offices opens the console's Government page on its Offices tab.
        expect(h.openConsole).toHaveBeenCalledWith('structure.government', 'offices');
        cleanup();
        h.perms = EVERY_ACT;
        await mount(overview({ structure: { state: 'unavailable' } }));
        expect(screen.queryByTestId('gov-structure-empty')).toBeNull();
        expect(screen.getByTestId('gov-structure')).toHaveTextContent("Couldn't load offices");
        // The rows whose act needs the office's facts cannot be offered: said, never dropped quietly; the rest stand.
        expect(Array.from(document.querySelectorAll('[data-attention]')).map((r) => r.getAttribute('data-attention'))).toEqual(['count-13', 'bill-40']);
        expect(screen.getByTestId('gov-attention-unread')).toHaveTextContent("Couldn't load offices");
    });

    it('the government\'s name and words stay when the structure could not be read (the bundle\'s), never vanish', async () => {
        h.config = { name: 'The Republic', description: 'Of the stars', governmentType: 'democratic_republic', createdAt: '2025-03-01T00:00:00Z' };
        await mount(overview({ structure: { state: 'unavailable' } }));
        expect(screen.getByTestId('government-identity')).toHaveTextContent('The Republic');
        expect(screen.getByTestId('government-identity')).toHaveTextContent('Of the stars');
    });

    it('v15\'s setup defaults repeat the page title, so only the founding date is left; the org\'s own words among them stay', async () => {
        const withIdentity = (government: Record<string, unknown>) => overview({ structure: { state: 'ok', data: { government, branches: [], unbranched: [] } } });
        const stock = { name: 'Government', description: 'Custom government structure', type: 'custom', foundedAt: '2026-04-26T00:00:00Z' };
        await mount(withIdentity(stock));
        expect(screen.getByTestId('government-identity').textContent).toBe('Founded d(2026-04-26)');
        cleanup();
        await mount(withIdentity({ ...stock, foundedAt: null }));
        expect(screen.queryByTestId('government-identity')).toBeNull();
        cleanup();
        await mount(withIdentity({ ...stock, description: 'Of the stars' }));
        expect(screen.getByTestId('government-identity').textContent).toBe('Founded d(2026-04-26)Of the stars');
    });
});

describe('every block stands on its own read', () => {
    it('a failed block says "Couldn\'t check" in its place and never empties the others', async () => {
        h.perms = EVERY_ACT;
        await mount(overview({
            floor: { bills: { state: 'unavailable' }, motions: { state: 'ok', data: 1 }, orders: { state: 'ok', data: 0 } },
            decided: { state: 'unavailable' },
            termsEnding: { state: 'unavailable' },
            stalledBills: { state: 'unavailable' },
        }));
        expect(screen.getByTestId('floor-bills')).toHaveTextContent("Not loaded");
        expect(screen.getByTestId('floor-bills')).not.toHaveTextContent(/\b0\b/);
        expect(screen.getByTestId('floor-motions')).toHaveTextContent('1');
        expect(screen.getByTestId('gov-decided')).toHaveTextContent("Couldn't load recent decisions");
        expect(screen.getByTestId('gov-attention-unread')).toHaveTextContent("Couldn't load terms ending and stalled bills");
        expect(row('vacancy-3')).not.toBeNull();
    });

    it('nothing to attend to: no list at all, but only when every source was read', async () => {
        h.perms = EVERY_ACT;
        const quiet = overview({
            vacancies: { state: 'ok', data: list([]) }, termsEnding: { state: 'ok', data: list([]) }, stalledBills: { state: 'ok', data: list([]) },
            elections: { state: 'ok', data: { awaitingCertification: list([]), flagged: list([]) } },
        });
        await mount(quiet);
        expect(screen.queryByTestId('gov-attention')).toBeNull();
        cleanup();
        await mount({ ...quiet, termsEnding: { state: 'unavailable' } });
        expect(screen.getByTestId('gov-attention')).toBeInTheDocument();
        expect(screen.getByTestId('gov-attention-unread')).toHaveTextContent("Couldn't load terms ending");
    });

    it('the floor\'s counts open their pages; the decided rows their records', async () => {
        await mount();
        // One noun (F verify round): the floor names each count by its section's own word.
        expect(screen.getByTestId('floor-orders')).toHaveTextContent(/^Orders/);
        expect(screen.getByTestId('gov-floor')).not.toHaveTextContent(/standing/i);
        fireEvent.click(screen.getByTestId('floor-orders'));
        expect(onOpen).toHaveBeenLastCalledWith({ page: 'orders', record: null });
        fireEvent.click(within(screen.getByTestId('gov-decided')).getByRole('button', { name: /Salvage Levy Act passed/ }));
        expect(onOpen).toHaveBeenLastCalledWith({ page: 'statute', record: { kind: 'bill', id: '9' } });
    });

    it('a read that failed whole says so with Try again; never an empty government', async () => {
        await mount('fail');
        expect(screen.getByTestId('overview-unavailable')).toHaveTextContent("Couldn't load government");
        expect(screen.queryByTestId('gov-structure')).toBeNull();
        h.answer = overview();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByTestId('gov-structure')).toBeInTheDocument();
    });
});

// =============================================================================
// The court on the Overview: its attention rows (judgment due, a panel draft to sign, and a judgment's owed unseat,
// revoke and void), each ONLY for the act's holder (the bench seat for the first two, gov:admin for unseat and revoke,
// an electoral officer for void); and the Open cases figure on the floor while Justice is on, honest (Couldn't check on
// a failed read, never 0; no card while Justice is off).
// =============================================================================
describe('the court', () => {
    const J = '7b8c9d0e-1f2a-4b3c-8d4e-5f6071829304';
    const C = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293';
    const court = {
        state: 'ok',
        data: {
            judgmentDue: [{ kind: 'judgment', caseId: C, ref: '2026-04', dueAt: null }],
            desk: [
                { sanctionId: 's-unseat', kind: 'seat_removal', since: iso(NOW - 2 * DAY), judgment: { id: J, ref: '2026-03' } },
                { sanctionId: 's-revoke', kind: 'order_revoke', since: iso(NOW - DAY), judgment: null },
                { sanctionId: 's-void', kind: 'election_void', since: iso(NOW - DAY), judgment: { id: J, ref: '2026-03' } },
            ],
        },
    };
    const keys = () => Array.from(document.querySelectorAll('[data-attention]')).map((r) => r.getAttribute('data-attention'));

    it("a judge who holds no Government act sees only the bench's own row; never a desk's", async () => {
        await mount(overview({ justice: court }));
        expect(keys()).toEqual(['court-judgment-' + C]);
        const r = row('court-judgment-' + C) as HTMLElement;
        expect(r).toHaveTextContent('Case 2026-04: judgment due');
        fireEvent.click(within(r).getByTestId('attention-verb'));
        expect(onOpen).toHaveBeenLastCalledWith({ page: 'cases', record: { kind: 'case', id: C } });
    });

    it('unseat and revoke for gov:admin, void for an electoral officer; a judgment they may not read is named "a judgment" and opens nothing', async () => {
        h.perms = ['gov:view', 'gov:admin'];
        await mount(overview({ justice: court, vacancies: { state: 'ok', data: list([]) }, termsEnding: { state: 'ok', data: list([]) }, stalledBills: { state: 'ok', data: list([]) }, elections: { state: 'ok', data: { awaitingCertification: list([]), flagged: list([]) } } }));
        expect(keys()).toEqual(['court-judgment-' + C, 'court-seat_removal-s-unseat', 'court-order_revoke-s-revoke']);
        const unseat = row('court-seat_removal-s-unseat') as HTMLElement;
        expect(unseat).toHaveTextContent('Unseat the holder, as judgment 2026-03 ordered');
        fireEvent.click(within(unseat).getByTestId('attention-verb'));
        expect(onOpen).toHaveBeenLastCalledWith({ page: 'judgments', record: { kind: 'judgment', id: J } });
        const revoke = row('court-order_revoke-s-revoke') as HTMLElement;
        expect(revoke).toHaveTextContent('Revoke the order, as a judgment ordered');
        expect(within(revoke).queryByTestId('attention-verb')).toBeNull();
        expect(within(revoke).queryByRole('button')).toBeNull();
        cleanup();
        h.perms = ['gov:view', 'gov:electoral_officer'];
        await mount(overview({ justice: court, vacancies: { state: 'ok', data: list([]) }, termsEnding: { state: 'ok', data: list([]) }, stalledBills: { state: 'ok', data: list([]) }, elections: { state: 'ok', data: { awaitingCertification: list([]), flagged: list([]) } } }));
        expect(keys()).toEqual(['court-judgment-' + C, 'court-election_void-s-void']);
        expect(row('court-election_void-s-void')).toHaveTextContent('Void the election, as judgment 2026-03 ordered');
    });

    it("the court's read failing is said to whoever holds an act, never as nothing owed", async () => {
        h.perms = EVERY_ACT;
        await mount(overview({ justice: { state: 'unavailable' } }));
        expect(screen.getByTestId('gov-attention-unread')).toHaveTextContent("court's work");
    });

    // A judge with gov:view only, and gov:admin without gov:manage (the unseat and revoke rows' holder), hold no Government
    // act: their list is the court's work alone, so a failed court read is said to them, and only that.
    for (const perms of [['gov:view'], ['gov:view', 'gov:admin']]) {
        it(`the court's read failing is said to a viewer who holds no Government act (${perms.join(', ')}), only that`, async () => {
            h.perms = perms;
            await mount(overview({ justice: { state: 'unavailable' }, vacancies: { state: 'unavailable' } }));
            const unread = screen.getByTestId('gov-attention-unread');
            expect(unread).toHaveTextContent("court's work");
            expect(unread).not.toHaveTextContent('vacant seats');
            expect(document.querySelectorAll('[data-attention]')).toHaveLength(0);
        });
    }

    it('Open cases on the floor while Justice is on: the count, Couldn\'t check on a failed read (never 0), no card while off', async () => {
        await mount(overview({ floor: { ...overview().floor, cases: { state: 'ok', data: 3 } } }));
        const card = screen.getByTestId('floor-cases');
        expect(card).toHaveTextContent('Open cases');
        expect(card).toHaveTextContent('3');
        fireEvent.click(card);
        expect(onOpen).toHaveBeenLastCalledWith({ page: 'cases', record: null });
        cleanup();
        await mount(overview({ floor: { ...overview().floor, cases: { state: 'unavailable' } } }));
        expect(screen.getByTestId('floor-cases')).toHaveTextContent("Not loaded");
        expect(screen.getByTestId('floor-cases')).not.toHaveTextContent('0');
        cleanup();
        await mount(overview({ floor: { ...overview().floor, cases: null } }));
        expect(screen.queryByTestId('floor-cases')).toBeNull();
    });
});

// The Overview previews who holds each office's seats, from the strict read the viewer already makes (gov_overview's
// structure, gov:view, behind the switch, Client-refused), and its cards wear the kit.
describe('polish 6a: seat holders on the Overview', () => {
    const officeRow = (id: number) => document.querySelector(`[data-office-id="${id}"]`) as HTMLElement;
    /** The names the chips print (the avatar's initials are hidden from assistive tech and left out). */
    const chipNames = (el: HTMLElement) => Array.from(el.querySelectorAll('[data-member-chip]')).map((c) => {
        const k = c.cloneNode(true) as HTMLElement;
        k.querySelectorAll('[aria-hidden="true"]').forEach((x) => x.remove());
        return k.textContent;
    });

    it('a multi-seat office previews its first three holders as MemberChips, then how many more; the card opens the office', async () => {
        await mount();
        const assembly = officeRow(5);
        const holders = within(assembly).getByTestId('office-holders');
        expect(chipNames(holders)).toEqual(['M1', 'M2', 'M3']);
        expect(within(assembly).getByTestId('office-holders-more')).toHaveTextContent('+3 more');
        expect(assembly).not.toHaveTextContent('M4');
        // The chips are the row's: never a link or a button of their own inside it.
        expect(assembly.querySelector('a, button button')).toBeNull();
        fireEvent.click(within(holders).getByText('M2'));
        expect(onOpen).toHaveBeenLastCalledWith({ page: 'overview', record: { kind: 'office', id: '5' } });
        // A single seat names its one holder the same way.
        expect(officeRow(1).querySelector('[data-member-chip]')).toHaveTextContent('Cdr Vale');
        // 6b: each branch card's header is the org's accent (the card-header rule).
        for (const t of screen.getAllByTestId('gov-branch-title')) expect(t.className).toMatch(/\btext-accent\b/);
    });

    it('vacant seats say so in words: a single empty chair, and the empty seats among several with their days', async () => {
        const o = overview();
        const data = (o.structure as { data: { branches: Array<{ offices: Array<Record<string, unknown>> }> } }).data;
        data.branches[1].offices[0].maxHolders = 8;
        (o.vacancies as { data: { rows: unknown[] } }).data.rows.push({ office: { id: 5, name: 'Assembly seats', abolished: false }, branchName: 'Assembly', vacant: 2, emptySince: [iso(NOW - 4 * DAY), iso(NOW - DAY)] });
        await mount(o);
        const seats = within(officeRow(5)).getByTestId('office-seats');
        expect(seats).toHaveTextContent('6 of 8 filled');
        expect(within(seats).getByTestId('office-seats-vacant')).toHaveTextContent(/^2 vacant$/);
        expect(within(seats).getByTestId('office-seats-empty')).toHaveTextContent(/^4 days empty$/);
        expect(within(officeRow(3)).getByTestId('empty-chair-said')).toHaveTextContent('Treasurer, vacant for 13 days');
        // A full office says no vacancy at all.
        cleanup();
        await mount();
        expect(within(officeRow(5)).queryByTestId('office-seats-vacant')).toBeNull();
    });

    it('a viewer who may not see holders gets none: a refused read draws no one, and a holder the read cannot name is counted, never named', async () => {
        await mount('refused');
        expect(screen.getByTestId('overview-unavailable')).toBeInTheDocument();
        expect(document.querySelector('[data-member-chip]')).toBeNull();
        for (const name of ['Cdr Vale', 'CPO Okonkwo', 'M1']) expect(document.body).not.toHaveTextContent(name);
        cleanup();
        const o = overview();
        const data = (o.structure as { data: { branches: Array<{ offices: Array<{ holders: Array<{ person: unknown }> }> }> } }).data;
        data.branches[1].offices[0].holders[0].person = null;
        data.branches[0].offices[0].holders[0].person = null;
        await mount(o);
        const assembly = officeRow(5);
        expect(chipNames(within(assembly).getByTestId('office-holders'))).toEqual(['M2', 'M3', 'M4']);
        expect(within(assembly).getByTestId('office-holders-more')).toHaveTextContent('+3 more');
        expect(assembly).toHaveTextContent('6 of 6 filled');
        // A single seat held by someone the read cannot name says it is held, and names nobody.
        expect(officeRow(1).querySelector('[data-member-chip]')).toBeNull();
        expect(within(officeRow(1)).getByTestId('office-holder-unnamed')).toHaveTextContent('Held');
    });
});
