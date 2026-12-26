import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup, waitFor, act } from '@testing-library/react';
import { permissionSatisfied } from '../lib/permissionImplications';
import { GOVERNMENT_UPDATE_EVENT } from '../lib/governmentRealtime';

// =============================================================================
// An office's record page, mounted, read from the strict gov_office.
//   - how the chair is filled (all four methods, in the facts line), who sits in it with their mandate or appointer, the
//     empty chairs with their days said once, what it carries (powers, and the named permissions in the catalogue's words,
//     in force as the SERVER decided), who held it before in the end-reason words, its orders in force;
//   - every act on its own gate and where it acts, hidden never greyed: Appoint on the empty chair and Remove on the holder
//     (gov:manage; gov:admin too for a seat with power; Appoint never where the server's delegation rule refuses the
//     viewer), Resign on the holder's own seat only, the by-election call an electoral officer or a calling seat, Edit
//     gov:admin; the lead verb (fill the empty seat, or schedule a term ending in 14 days) is the primary;
//   - an abolished office is a record that offers nothing; the ONE 404 leaves; any other failure says so; a re-read that
//     fails after a write keeps the record and says it may be out of date.
// =============================================================================

const NOW = Date.parse('2026-09-15T12:00:00Z');
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

const h = vi.hoisted(() => ({
    perms: [] as string[],
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => `d(${String(s ?? '').slice(0, 10)})`, time: () => '', prefs: { timezone: 'UTC' } }),
    me: { id: 5, name: 'Ada' },
    answer: null as unknown,
    reads: [] as string[],
    positions: [] as unknown[],
    holders: [] as unknown[],
    rpc: [] as Array<{ action: string; payload: unknown }>,
    rpcFail: null as string | null,
    openConsole: vi.fn(),
    confirm: vi.fn(async () => true),
    toast: vi.fn(),
    usersMeta: { cap: 1000, returned: 2, saturated: false, oldestIncludedAt: null } as unknown,
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.me, hasPermission: (p: string) => permissionSatisfied(h.perms, p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({ governmentPositions: h.positions, governmentPositionHolders: h.holders, refreshGovernment: async () => undefined }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        rpcAction: async (action: string, payload: unknown) => {
            h.rpc.push({ action, payload });
            if (h.rpcFail) throw new Error(h.rpcFail);
            return null;
        },
    }),
}));
// The directory (MembersContext `members`): no Client in it (the Client ROLE ID), the roster window as read.
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        members: [{ id: 4, name: 'CPO Okonkwo', roleId: 2 }, { id: 7, name: 'Teodor Vance', roleId: 2 }],
        usersMeta: h.usersMeta,
    }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openConsole: h.openConsole }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: h.confirm }) }));
vi.mock('../hooks/useNow', () => ({ useNow: () => new Date(NOW) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            const a = h.answer;
            if (a === 'gone') throw Object.assign(new Error('gone'), { status: 404 });
            if (a === 'fail') throw Object.assign(new Error('down'), { status: 500 });
            return structuredClone(a);
        },
    },
}));

const { default: OfficeRecordPage } = await import('../components/views/government/office/OfficeRecordPage');

const META = { cap: 200, returned: 0, saturated: false, oldestIncludedAt: null };
const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
type Rec = Record<string, unknown> & { office: Record<string, unknown>; carries: Record<string, unknown> };
function rec(office: Record<string, unknown> = {}, over: Record<string, unknown> = {}): Rec {
    return {
        office: {
            id: 3, name: 'Quartermaster-General', description: "Responsible for the armoury and the org's material supply.", fillMethod: 'Elected',
            termLengthDays: 365, maxHolders: 1, createdAt: iso(NOW - 400 * DAY), state: 'live', abolishedAt: null,
            branch: { id: 1, name: 'Executive', branchType: 'Executive', abolished: false }, icon: 'fa-solid fa-boxes-stacked', ...office,
        },
        holders: { state: 'ok', data: [{
            holderId: 21, person: person(4, 'CPO Okonkwo'), startedAt: iso(NOW - 180 * DAY), termEndsAt: iso(NOW + 12 * DAY), appointedBy: null,
            mandate: { electionId: 11, title: 'QM election', votes: 50, percent: 68, ballotsCast: 74 },
        }] },
        emptySince: { state: 'ok', data: [] },
        history: { state: 'ok', data: { rows: [
            { holderId: 19, person: person(2, 'A. Kraus'), startedAt: iso(NOW - 540 * DAY), endedAt: iso(NOW - 180 * DAY), reason: 'term_ended' },
            { holderId: 18, person: person(3, 'J. Hemwick'), startedAt: iso(NOW - 900 * DAY), endedAt: iso(NOW - 540 * DAY), reason: 'removed' },
        ], meta: { ...META, returned: 2 } } },
        ordersInForce: { state: 'ok', data: { rows: [], meta: META } },
        carries: {
            powers: { propose: false, vote: false, veto: false, call: false, issue: true },
            namedGrants: ['qm:manage', 'warehouse:manage'], apex: true,
            grants: { state: 'ok', data: { on: true, inForce: ['qm:manage'] } },
        },
        ...over,
    } as Rec;
}
const vacant = (office: Record<string, unknown> = {}, since: unknown = { state: 'ok', data: [iso(NOW - 13 * DAY)] }) =>
    rec(office, { holders: { state: 'ok', data: [] }, emptySince: since });

const onGone = vi.fn();
const onOpen = vi.fn();
async function mount(answer: unknown = rec()) {
    h.answer = answer;
    const out = render(<OfficeRecordPage officeId={3} crumbs={[{ label: 'Government' }, { label: 'Overview' }]} icon="fa-landmark" onGone={onGone} onOpen={onOpen} bodyClassName="" />);
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading the office' })).toBeNull());
    return out;
}
const acts = () => screen.queryByTestId('office-acts');

beforeEach(() => {
    h.perms = ['gov:view'];
    h.me = { id: 5, name: 'Ada' };
    h.reads = [];
    h.positions = [];
    h.holders = [];
    h.rpc = [];
    h.rpcFail = null;
    h.usersMeta = { cap: 1000, returned: 2, saturated: false, oldestIncludedAt: null };
    h.openConsole.mockReset();
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
    onGone.mockReset();
    onOpen.mockReset();
});
afterEach(() => cleanup());

describe('what the record says', () => {
    it('reads gov_office for this id: the facts, the duty in serif, the holder with their mandate, the days left, the history in its words', async () => {
        await mount();
        expect(h.reads).toEqual(['gov_office&id=3']);
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Quartermaster-General');
        expect(screen.getByTestId('office-facts')).toHaveTextContent('Executive · Elected · 12-month term · One seat');
        expect(screen.getByTestId('office-duty').className).toContain('font-serif');
        expect(screen.getByTestId('office-mandate')).toHaveTextContent('Elected d(2026-03-19) · 68% of the vote · 74 ballots cast · QM election');
        fireEvent.click(within(screen.getByTestId('office-mandate')).getByRole('button', { name: 'QM election' }));
        expect(onOpen).toHaveBeenLastCalledWith({ page: 'elections', record: { kind: 'election', id: '11' } });
        expect(screen.getByTestId('office-tile')).toHaveTextContent('12days left');
        expect(screen.getByTestId('office-tile').getAttribute('data-tile')).toBe('term');
        const history = screen.getByTestId('office-history');
        expect(within(history).getAllByRole('listitem').map((li) => li.getAttribute('data-history-reason'))).toEqual(['term_ended', 'removed']);
        expect(history).toHaveTextContent('Term ended');
        expect(history).toHaveTextContent('Removed');
        // Never who removed someone, never why.
        expect(history).not.toHaveTextContent(/by |because|reason/i);
    });

    // The card leads with the office's name, in the serif, above the facts line.
    it('the card leads with its name in the serif, before the facts line', async () => {
        await mount();
        const head = screen.getByTestId('office-head');
        const name = within(head).getByTestId('office-name');
        expect(name).toHaveTextContent(/^Quartermaster-General$/);
        expect(name.className).toContain('font-serif');
        expect(name.compareDocumentPosition(within(head).getByTestId('office-facts')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    // The seating turnout when the server could tell it; else the ballots cast.
    it('the mandate says the seating turnout when it was told, and the ballots cast when it was not', async () => {
        const r = rec();
        (r.holders as { data: Array<{ mandate: Record<string, unknown> }> }).data[0].mandate.turnout = 41;
        await mount(r);
        expect(screen.getByTestId('office-mandate')).toHaveTextContent('Elected d(2026-03-19) · 68% of the vote on a 41% turnout · QM election');
        expect(screen.getByTestId('office-mandate')).not.toHaveTextContent('ballots cast');
        cleanup();
        const unread = rec();
        (unread.holders as { data: Array<{ mandate: Record<string, unknown> }> }).data[0].mandate.turnout = null;
        await mount(unread);
        expect(screen.getByTestId('office-mandate')).toHaveTextContent('Elected d(2026-03-19) · 68% of the vote · 74 ballots cast · QM election');
        expect(screen.getByTestId('office-mandate')).not.toHaveTextContent('turnout');
    });

    it.each(['Elected', 'Appointed', 'Hereditary', 'Merit'])('the fill method %s is said once, in the facts line (no explainer card)', async (method) => {
        await mount(rec({ fillMethod: method }));
        expect(screen.getByTestId('office-facts')).toHaveTextContent(method);
        expect(screen.queryByTestId('office-fill')).toBeNull();
    });

    it('each fact is kept whole on its line: "12-month term" never breaks at its hyphen', async () => {
        await mount();
        const parts = Array.from(screen.getByTestId('office-facts').querySelectorAll('span')).map((s) => [s.textContent, s.className]);
        expect(parts.map(([t]) => t)).toEqual(['Executive ·', 'Elected ·', '12-month term ·', 'One seat']);
        expect(parts.every(([, c]) => String(c).includes('whitespace-nowrap'))).toBe(true);
    });

    it('the seat rule: one holder at a time, and one seat per chamber in a legislative branch', async () => {
        await mount(rec({ maxHolders: 6, branch: { id: 2, name: 'The Assembly', branchType: 'Legislative', abolished: false } }));
        expect(screen.getByTestId('office-seat-rule')).toHaveTextContent('Up to 6 holders at a time. A member holds one seat in The Assembly at most.');
    });

    it('an appointed holder serves at the pleasure of who appointed them', async () => {
        const r = rec({ fillMethod: 'Appointed' });
        (r.holders as { data: Array<Record<string, unknown>> }).data[0] = { holderId: 21, person: person(4, 'CPO Okonkwo'), startedAt: iso(NOW - 10 * DAY), termEndsAt: null, appointedBy: person(1, 'Cdr Vale'), mandate: null };
        await mount(r);
        expect(screen.getByTestId('office-mandate')).toHaveTextContent('Appointed d(2026-09-05) by Cdr Vale. Serves at their pleasure.');
        // An open-ended seat: no days-left tile, no term line.
        expect(screen.queryByTestId('office-tile')).toBeNull();
        expect(screen.queryByTestId('office-term')).toBeNull();
    });

    it('an empty single seat says "Empty seat" and since when, the days once (the tile); undated it says Vacant only', async () => {
        await mount(vacant());
        const chair = screen.getByTestId('office-empty-chair');
        expect(chair).toHaveTextContent('Empty seat');
        expect(chair).not.toHaveTextContent('Quartermaster-General · vacant');
        expect(within(chair).getByTestId('empty-chair-sub')).toHaveTextContent('Since d(2026-09-02)');
        expect(within(chair).queryByTestId('empty-chair-days')).toBeNull();
        // A screen reader still hears the office and its days.
        expect(within(chair).getByTestId('empty-chair-said')).toHaveTextContent('Quartermaster-General, vacant for 13 days');
        expect(screen.getByTestId('office-tile')).toHaveTextContent('Vacant 13 days');
        cleanup();
        await mount(vacant({}, { state: 'unavailable' }));
        expect(within(screen.getByTestId('office-empty-chair')).getByTestId('empty-chair-said')).toHaveTextContent(/^Quartermaster-General, vacant$/);
        expect(within(screen.getByTestId('office-empty-chair')).queryByTestId('empty-chair-sub')).toBeNull();
        expect(screen.getByTestId('office-tile')).toHaveTextContent(/^Vacant$/);
    });

    it('several seats: compact rows, what they share said once over them, each empty chair numbered with its own days', async () => {
        const assembly = rec({ fillMethod: 'Elected', maxHolders: 4, branch: { id: 2, name: 'The Assembly', branchType: 'Legislative', abolished: false } }, {
            holders: { state: 'ok', data: [21, 22].map((id, i) => ({
                holderId: id, person: person(10 + i, `M${i}`), startedAt: iso(NOW - 30 * DAY), termEndsAt: iso(NOW + 90 * DAY), appointedBy: null,
                mandate: { electionId: 11, title: 'Assembly election', votes: 9, percent: 25, ballotsCast: 36 },
            })) },
            emptySince: { state: 'ok', data: [iso(NOW - 20 * DAY), iso(NOW - 3 * DAY)] },
        });
        await mount(assembly);
        expect(screen.getByTestId('office-shared')).toHaveTextContent('Terms end d(2026-12-14) · Elected in Assembly election');
        const rows = screen.getAllByTestId('office-holder');
        expect(rows).toHaveLength(2);
        // The shared term is not repeated on each.
        expect(rows[0]).toHaveTextContent('Elected d(2026-08-16) · 25%');
        expect(rows[0]).not.toHaveTextContent('d(2026-12-14)');
        const chairs = screen.getAllByTestId('office-empty-chair');
        expect(chairs.map((c) => c.textContent)).toEqual([expect.stringContaining('Seat 3'), expect.stringContaining('Seat 4')]);
        expect(within(chairs[0]).getByTestId('empty-chair-days')).toHaveTextContent('20 days');
        expect(within(chairs[1]).getByTestId('empty-chair-days')).toHaveTextContent('3 days');
        expect(screen.getByTestId('office-tile')).toHaveTextContent('2 of 4');
    });

    it('a named permission reads in the catalogue\'s words, its code quiet beside; without them, the code', async () => {
        const r = rec();
        r.carries.grantLabels = { state: 'ok', data: { 'qm:manage': 'Runs the armoury' } };
        await mount(r);
        const qm = screen.getByTestId('office-carries').querySelector('[data-grant="qm:manage"]') as HTMLElement;
        expect(within(qm).getByTestId('grant-words')).toHaveTextContent('Runs the armoury');
        expect(qm).toHaveTextContent('qm:manage');
        const wh = screen.getByTestId('office-carries').querySelector('[data-grant="warehouse:manage"]') as HTMLElement;
        expect(within(wh).queryByTestId('grant-words')).toBeNull();
        expect(wh).toHaveTextContent('warehouse:manage');
    });

    it('A seat that can judge says so among its powers; one that cannot does not', async () => {
        await mount(rec({}, { carries: {
            powers: { propose: false, vote: false, veto: false, call: false, issue: false, judge: true },
            namedGrants: [], apex: true, grants: { state: 'ok', data: { on: false, inForce: [] } },
        } }));
        expect(screen.getByTestId('office-carries').querySelector('[data-power="judge"]')).toHaveTextContent('Judges cases');
        cleanup();
        await mount();
        expect(screen.getByTestId('office-carries').querySelector('[data-power="judge"]')).toBeNull();
    });

    it('what it carries: its powers, and each named permission in force or not, as the server decided', async () => {
        await mount();
        const carries = screen.getByTestId('office-carries');
        expect(carries.querySelector('[data-power="issue"]')).toHaveTextContent('Issues orders');
        expect(carries.querySelector('[data-power="vote"]')).toBeNull();
        expect(within(carries.querySelector('[data-grant="qm:manage"]') as HTMLElement).getByTestId('grant-in-force')).toHaveTextContent('In force');
        expect(within(carries.querySelector('[data-grant="warehouse:manage"]') as HTMLElement).getByTestId('grant-not-in-force')).toHaveTextContent('Not in force');
        cleanup();
        const off = rec();
        off.carries.grants = { state: 'ok', data: { on: false, inForce: [] } };
        await mount(off);
        expect(screen.getByTestId('grants-off')).toHaveTextContent('Office grants are off here');
        expect(screen.queryByTestId('grant-in-force')).toBeNull();
        cleanup();
        const unread = rec();
        unread.carries.grants = { state: 'unavailable' };
        await mount(unread);
        expect(screen.getByTestId('office-carries')).toHaveTextContent("Couldn't check whether these permissions are in force.");
        expect(screen.queryByTestId('grant-in-force')).toBeNull();
        expect(screen.queryByTestId('grant-not-in-force')).toBeNull();
    });

    it('a block that failed says so in its place; the record stands', async () => {
        await mount(rec({}, { holders: { state: 'unavailable' }, history: { state: 'unavailable' }, ordersInForce: { state: 'unavailable' } }));
        expect(screen.getByTestId('office-chair')).toHaveTextContent("Who holds this office couldn't be read.");
        expect(screen.getByTestId('office-history')).toHaveTextContent("The office's history couldn't be read.");
        expect(screen.getByTestId('office-orders')).toHaveTextContent("Its orders in force couldn't be read.");
        expect(screen.getByTestId('office-carries')).toBeInTheDocument();
        // Seats not read: no Appoint (the office may be full), whatever the viewer holds.
        h.perms = ['gov:view', 'gov:manage', 'gov:admin'];
        cleanup();
        await mount(rec({}, { holders: { state: 'unavailable' } }));
        expect(screen.queryByTestId('office-appoint')).toBeNull();
    });

    it('orders in force from it open their records', async () => {
        await mount(rec({}, { ordersInForce: { state: 'ok', data: { rows: [{ id: 'aaaaaaaa-0000-4000-8000-000000000001', number: 'EO-3', title: 'Kit back in 48 hours', status: 'active', effectiveAt: iso(NOW - 2 * DAY), expiresAt: null, issuedAt: iso(NOW - 2 * DAY), revokedAt: null, createdAt: iso(NOW - 2 * DAY), issuer: null, issuerOffice: null, appliesToAll: true, appliesTo: [] }], meta: { ...META, returned: 1 } } } }));
        fireEvent.click(within(screen.getByTestId('office-orders')).getByRole('button', { name: /Kit back in 48 hours/ }));
        expect(onOpen).toHaveBeenLastCalledWith({ page: 'orders', record: { kind: 'order', id: 'aaaaaaaa-0000-4000-8000-000000000001' } });
    });
});

describe('every act on its own gate (hidden, never greyed)', () => {
    it('a member with gov:view alone sees no act at all', async () => {
        await mount();
        expect(acts()).toBeNull();
        expect(screen.queryAllByRole('button', { name: /Remove|Appoint|Resign|Edit the office|election/ }).filter((b) => b.closest('[data-testid="office-acts"]'))).toHaveLength(0);
    });

    it('a seat with power: only gov:admin (with gov:manage) removes or appoints; gov:manage alone does not', async () => {
        h.perms = ['gov:view', 'gov:manage'];
        await mount();
        expect(screen.queryByTestId('office-remove')).toBeNull();
        cleanup();
        await mount(vacant());
        expect(screen.queryByTestId('office-appoint')).toBeNull();
        cleanup();
        h.perms = ['gov:view', 'gov:manage', 'gov:admin'];
        await mount();
        // Remove sits on the holder's card, whatever the seat count.
        expect(within(screen.getByTestId('office-holder')).getByTestId('office-holder-remove')).toHaveTextContent('Remove');
        cleanup();
        await mount(vacant());
        // Appoint sits on the empty chair it fills, and leads (no call for this viewer).
        expect(within(screen.getByTestId('office-empty-chair')).getByTestId('office-appoint').className).toMatch(/from-brand-2/);
    });

    it('the delegation rule: an office the server says this viewer may not seat in offers no Appoint; Remove stays open', async () => {
        h.perms = ['gov:view', 'gov:manage', 'gov:admin'];
        await mount(vacant({}, undefined));
        expect(screen.getByTestId('office-appoint')).toBeInTheDocument();
        cleanup();
        await mount({ ...vacant(), mayHandSeat: false });
        expect(screen.queryByTestId('office-appoint')).toBeNull();
        cleanup();
        await mount({ ...rec(), mayHandSeat: false });
        expect(screen.getByTestId('office-holder-remove')).toBeInTheDocument();
    });

    it('the lead verb is the primary: fill the empty seat; schedule a term ending in 14 days; otherwise nothing leads', async () => {
        h.perms = ['gov:view', 'gov:electoral_officer'];
        await mount(vacant());
        expect(screen.getByTestId('office-call')).toHaveTextContent('Call a by-election');
        expect(screen.getByTestId('office-call').className).toMatch(/from-brand-2/);
        cleanup();
        await mount();
        expect(screen.getByTestId('office-call')).toHaveTextContent('Schedule the next election');
        expect(screen.getByTestId('office-call').className).toMatch(/from-brand-2/);
        cleanup();
        const later = rec();
        (later.holders as { data: Array<Record<string, unknown>> }).data[0].termEndsAt = iso(NOW + 40 * DAY);
        await mount(later);
        expect(screen.getByTestId('office-call').className).not.toMatch(/from-brand-2/);
    });

    it('a title with no power: gov:manage removes and appoints', async () => {
        h.perms = ['gov:view', 'gov:manage'];
        const title = rec({ fillMethod: 'Appointed' });
        title.carries.apex = false;
        await mount(title);
        expect(screen.getByTestId('office-holder-remove')).toBeInTheDocument();
        fireEvent.click(screen.getByTestId('office-holder-remove'));
        await waitFor(() => expect(h.rpc).toEqual([{ action: 'gov:remove_holder', payload: { holderId: 21 } }]));
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Remove CPO Okonkwo from Quartermaster-General?', variant: 'danger' }));
    });

    it('Resign is the holder\'s own seat only, after a confirm; never Remove on your own seat', async () => {
        h.me = { id: 4, name: 'CPO Okonkwo' };
        h.perms = ['gov:view', 'gov:manage', 'gov:admin'];
        await mount();
        // On their own card, marked You in words (never colour alone).
        expect(within(screen.getByTestId('office-holder')).getByTestId('office-resign')).toBeInTheDocument();
        expect(screen.getByTestId('office-holder')).toHaveTextContent('You');
        expect(screen.queryByTestId('office-holder-remove')).toBeNull();
        fireEvent.click(screen.getByTestId('office-resign'));
        await waitFor(() => expect(h.rpc).toEqual([{ action: 'gov:resign_office', payload: { positionId: 3 } }]));
        // The record reads again after the write, and its holders are the answer: no success toast.
        await waitFor(() => expect(h.reads).toEqual(['gov_office&id=3', 'gov_office&id=3']));
        expect(h.toast).not.toHaveBeenCalled();
        cleanup();
        h.me = { id: 5, name: 'Ada' };
        h.perms = ['gov:view'];
        await mount();
        expect(screen.queryByTestId('office-resign')).toBeNull();
    });

    it('a resignation the member backs out of sends nothing', async () => {
        h.me = { id: 4, name: 'CPO Okonkwo' };
        h.confirm.mockImplementation(async () => false);
        await mount();
        fireEvent.click(screen.getByTestId('office-resign'));
        await act(async () => { await Promise.resolve(); });
        expect(h.rpc).toEqual([]);
    });

    it('the next election or a by-election: an electoral officer, or a live seat that can call; never for an office not elected', async () => {
        h.perms = ['gov:view', 'gov:manage', 'gov:admin'];
        await mount();
        expect(screen.queryByTestId('office-call')).toBeNull();
        cleanup();
        h.perms = ['gov:view', 'gov:electoral_officer'];
        await mount();
        expect(screen.getByTestId('office-call')).toHaveTextContent('Schedule the next election');
        cleanup();
        await mount(vacant());
        expect(screen.getByTestId('office-call')).toHaveTextContent('Call a by-election');
        cleanup();
        await mount(vacant({ fillMethod: 'Merit' }));
        expect(screen.queryByTestId('office-call')).toBeNull();
        cleanup();
        // A calling seat (a live seat in an office that can call elections), from the bundle.
        h.perms = ['gov:view'];
        h.positions = [{ id: 9, canCallElections: true }];
        h.holders = [{ userId: 5, positionId: 9, endedAt: null, termEndsAt: null }];
        await mount(vacant());
        expect(screen.getByTestId('office-call')).toHaveTextContent('Call a by-election');
    });

    it('Edit the office is gov:admin\'s and opens the console\'s Government page on this office', async () => {
        h.perms = ['gov:view', 'gov:manage'];
        await mount();
        expect(screen.queryByTestId('office-edit')).toBeNull();
        cleanup();
        h.perms = ['gov:view', 'gov:admin'];
        await mount();
        fireEvent.click(screen.getByTestId('office-edit'));
        expect(h.openConsole).toHaveBeenCalledWith('structure.government', '3');
    });

    it('Change what it carries is gov:admin’s alone and opens What offices carry on this office', async () => {
        for (const perms of [['gov:view'], ['gov:view', 'gov:manage'], ['gov:view', 'gov:manage', 'gov:electoral_officer', 'admin:config:roles']]) {
            h.perms = perms;
            await mount();
            expect(screen.queryByTestId('office-change-carries'), perms.join(',')).toBeNull();
            cleanup();
        }
        h.perms = ['gov:view', 'gov:admin'];
        await mount();
        const link = within(screen.getByTestId('office-carries')).getByTestId('office-change-carries');
        expect(link).toHaveTextContent('Change what it carries');
        fireEvent.click(link);
        expect(h.openConsole).toHaveBeenCalledWith('structure.office_grants', '3');
    });

    it('a multi-seat office: Remove on each holder card; Appoint leaves out who already sits there and every Client', async () => {
        h.perms = ['gov:view', 'gov:manage'];
        const council = rec({ fillMethod: 'Appointed', maxHolders: 3 });
        council.carries.apex = false;
        await mount(council);
        expect(screen.getAllByTestId('office-holder-remove')).toHaveLength(1);
        // Each empty chair carries its own Appoint; the first leads.
        expect(screen.getAllByTestId('office-appoint')).toHaveLength(2);
        fireEvent.click(screen.getAllByTestId('office-appoint')[0]);
        const dialog = await screen.findByTestId('appoint-dialog');
        const names = within(dialog).getAllByRole('radio').map((r) => r.closest('label')?.textContent ?? '');
        expect(names.join('|')).toContain('Teodor Vance');
        expect(names.join('|')).not.toContain('CPO Okonkwo');
        expect(names.join('|')).not.toContain('A Client');
    });

    it('a roster window that may be cut is said in the dialog, never a confident "nobody"', async () => {
        h.perms = ['gov:view', 'gov:manage'];
        const council = rec({ fillMethod: 'Appointed', maxHolders: 3 });
        council.carries.apex = false;
        h.usersMeta = { cap: 2, returned: 2, saturated: true, oldestIncludedAt: null };
        await mount(council);
        fireEvent.click(screen.getAllByTestId('office-appoint')[0]);
        const dialog = await screen.findByTestId('appoint-dialog');
        expect(within(dialog).getByTestId('appoint-cut')).toHaveTextContent('This list may not include every member.');
        fireEvent.change(within(dialog).getByTestId('appoint-search'), { target: { value: 'zzz' } });
        expect(within(dialog).getByTestId('appoint-none')).toHaveTextContent('Nobody listed here matches that.');
        cleanup();
        // Not known complete (no meta) reads the same: never "nobody".
        h.usersMeta = null;
        await mount(council);
        fireEvent.click(screen.getAllByTestId('office-appoint')[0]);
        expect(within(await screen.findByTestId('appoint-dialog')).getByTestId('appoint-cut')).toBeInTheDocument();
    });

    it('a seat rule the database refuses comes back in its words, the dialog left open', async () => {
        h.perms = ['gov:view', 'gov:manage'];
        h.rpcFail = 'A member holds one seat in The Assembly at most.';
        const council = rec({ fillMethod: 'Appointed', maxHolders: 3 });
        council.carries.apex = false;
        await mount(council);
        fireEvent.click(screen.getAllByTestId('office-appoint')[0]);
        const dialog = await screen.findByTestId('appoint-dialog');
        fireEvent.click(within(dialog).getByRole('radio', { name: /Teodor Vance/ }));
        fireEvent.click(within(dialog).getByTestId('appoint-submit'));
        expect(await within(dialog).findByTestId('appoint-error')).toHaveTextContent('A member holds one seat in The Assembly at most.');
        expect(h.rpc).toEqual([{ action: 'gov:appoint_holder', payload: { positionId: 3, targetUserId: 7 } }]);
        expect(screen.getByTestId('appoint-dialog')).toBeInTheDocument();
    });
});

describe('an abolished office, and the read\'s own states', () => {
    it('an abolished office is a read-only record that says so: no act for anyone, no chair', async () => {
        h.perms = ['gov:view', 'gov:manage', 'gov:admin', 'gov:electoral_officer'];
        await mount(rec({ state: 'abolished', abolishedAt: iso(NOW - 20 * DAY) }, { emptySince: null }));
        // The chip and one line: said once, nothing more.
        expect(screen.getByTestId('office-abolished')).toHaveTextContent(/^Abolished d\(2026-08-26\)\.$/);
        expect(screen.getByTestId('government-record-status')).toHaveTextContent('Abolished');
        expect(acts()).toBeNull();
        expect(screen.queryByTestId('office-chair')).toBeNull();
        expect(screen.queryByTestId('office-tile')).toBeNull();
        expect(screen.getByTestId('office-history')).toBeInTheDocument();
        // An abolished office's list is changed nowhere: no link to change what it carried.
        expect(screen.queryByTestId('office-change-carries')).toBeNull();
    });

    it('the ONE 404 leaves (onGone); any other failure says so in place, never "gone"', async () => {
        h.answer = 'gone';
        render(<OfficeRecordPage officeId={3} crumbs={[]} icon="fa-landmark" onGone={onGone} onOpen={onOpen} bodyClassName="" />);
        await waitFor(() => expect(onGone).toHaveBeenCalledTimes(1));
        cleanup();
        await mount('fail');
        expect(screen.getByTestId('office-unavailable')).toHaveTextContent("This office couldn't be read.");
        expect(onGone).toHaveBeenCalledTimes(1);
    });

    it('a re-read that fails keeps the record and says it may be out of date; a structure change reads it again', async () => {
        await mount();
        h.answer = 'fail';
        await act(async () => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail: { kind: 'structure', id: 3 } })); });
        expect(await screen.findByTestId('office-stale')).toHaveTextContent("Couldn't refresh this office. What you see may be out of date.");
        expect(screen.getByTestId('office-record')).toBeInTheDocument();
        // A bill's change is not this record's.
        const before = h.reads.length;
        await act(async () => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail: { kind: 'bill', id: 3 } })); });
        expect(h.reads.length).toBe(before);
    });
});
