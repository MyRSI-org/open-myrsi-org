import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';

// =============================================================================
// The hull record edited in place and every act painted
// =============================================================================
// Behaviour that must fail if it is undone:
//   - the name, the loadout notes and the star each save themselves and send ONLY their own column (fleet:update_hull);
//   - the berth and the cover are picks in the header that save as chosen; the claim level and the condition paint the
//     header the moment their dialog's Save is pressed, before the server answers, and the record is read once after the
//     write.
//   - a refusal takes the paint back and says the server's words where the act was made (the header, the booking's row,
//     the open dialog), never in a toast; a success is never toasted where the record shows it;
//   - a booking's Decline leaves its row at once; a refused one comes back with the words in the row;
//   - the hangar's row dialogs paint the row at once, a refusal said on the row;
//   - a viewer without `can.edit` gets none of the in-place fields (hidden, never greyed).

const h = vi.hoisted(() => ({
    viewer: { id: 3, name: 'Mira Sovik', organizationId: 'org-1', roleId: 4 } as Record<string, unknown>,
    perms: new Set<string>(['fleet:manage_own', 'fleet:view']),
    page: null as string | null,
    hull: null as number | null,
    subsets: {} as Record<string, unknown>,
    reads: [] as string[],
    rpc: vi.fn(),
    toast: vi.fn(),
    fmt: Object.assign((s?: string | null) => String(s ?? ''), {
        date: (s?: string | null) => String(s ?? '').slice(0, 10), time: (s?: string | null) => String(s ?? '').slice(11, 16), prefs: { timezone: 'UTC' },
    }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, orgMeta: { memberCount: 40, clientRoleId: 9, features: { fleet: { enabled: true } } }, refreshOperations: async () => undefined }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ fleetPage: h.page, fleetHull: h.hull, openFleet: vi.fn(), replaceFleet: vi.fn(), viewOperationDetails: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: async () => true, addToast: h.toast }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/FleetContext', () => ({
    useFleet: () => ({ userShips: [], fleetGroups: [], refreshFleet: async () => undefined, setUserShips: () => undefined, setFleetGroups: () => undefined, setShipCatalog: () => undefined }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.reads.push(q);
            const v = h.subsets[q.split('&')[0]];
            if (v === undefined) throw Object.assign(new Error('no'), { status: 500 });
            return typeof v === 'function' ? (v as () => unknown)() : v;
        },
        getOperation: async () => null,
    },
}));

const { default: FleetManagerView } = await import('../components/views/fleet/FleetManagerView');

const model = { id: 1, name: 'Carrack', manufacturer: 'RSI', role: 'Exploration', career: null, size: 'Large', crewMin: 4, crewMax: 6, cargoCapacity: 456, imageUrl: null };
const hull = (id: number, name: string | null, extra: Record<string, unknown> = {}) => ({
    id, ownerId: 3, owner: { id: 3, name: 'Mira Sovik', avatarUrl: null }, orgOwned: false, mine: true, ship: model, name, loadoutNotes: 'Medbay stocked',
    claimLevel: 'visible', condition: 'flyable', berthId: null, coverUntil: null, coverLti: false, lentOut: false, inStorage: false, isPrimary: false,
    capability: 'search_recovery', size: 'large', archived: null, createdAt: '2026-01-01T00:00:00Z', ...extra,
});
const berths = { berths: { status: 'ok', rows: [{ id: 7, name: 'Hangar A', platformLocationId: null, maxSize: 'capital', capacity: 8, storageOnly: false, sortOrder: 0, occupants: 3, site: null }] }, unplaced: { status: 'ok', count: 0 } };
const OWNER = { setClaim: true, edit: true, reportOrMove: true, retire: true, requestBooking: false, askClaim: false, book: true };
const booking = { id: 'bk-1', userShipId: 1184, state: 'requested', holderKind: 'operation', operationId: 'op-1', operation: null, startsAt: '2030-01-04T20:00:00Z', endsAt: '2030-01-04T23:00:00Z', createdBy: 1, requestedUntil: null, mineToAnswer: true };
const record = (hullOver: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
    hull: hull(1184, 'ALBATROSS', hullOver),
    berth: { status: 'ok', berth: null },
    committed: { status: 'ok', rows: [] },
    history: { status: 'ok', rows: [{ id: 1, kind: 'registered', fromLabel: null, toLabel: 'ALBATROSS', actorId: 3, operation: null, createdAt: '2026-01-01T00:00:00Z' }], next: null },
    flownOn: { status: 'ok', count: 2 },
    can: OWNER,
    ...over,
});

const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };
async function show() {
    const view = render(<FleetManagerView />);
    await settle();
    return view;
}
/** An rpc that answers only when told (the paint is checked while the write is out). */
function held() {
    let answer: (v: unknown) => void = () => undefined;
    let refuse: (e: Error) => void = () => undefined;
    h.rpc.mockImplementation(() => new Promise((res, rej) => { answer = res; refuse = rej; }));
    return { answer: async (v: unknown = {}) => { await act(async () => { answer(v); }); await settle(); }, refuse: async (e: Error) => { await act(async () => { refuse(e); }); await settle(); } };
}
const hullReads = () => h.reads.filter((q) => q.startsWith('fleet_hull&')).length;
const header = () => screen.getByTestId('hull-header');

beforeEach(() => {
    h.viewer = { id: 3, name: 'Mira Sovik', organizationId: 'org-1', roleId: 4 };
    h.perms = new Set(['fleet:manage_own', 'fleet:view']);
    h.page = null;
    h.hull = 1184;
    h.subsets = { fleet_hull: record(), fleet_berths: berths };
    h.reads = [];
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({});
    h.toast.mockReset();
});

describe('the hull record edited in place', () => {
    it('the name saves itself on leaving the field and sends only customName; the notes only loadoutNotes', async () => {
        await show();
        const name = screen.getByRole('textbox', { name: 'Name' });
        fireEvent.change(name, { target: { value: 'KESTREL' } });
        await act(async () => { fireEvent.blur(name); });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:update_hull', { userShipId: 1184, updates: { customName: 'KESTREL' } });
        const notes = screen.getByRole('textbox', { name: 'Loadout notes' });
        fireEvent.change(notes, { target: { value: 'Two med beds' } });
        await act(async () => { fireEvent.blur(notes); });
        await settle();
        expect(h.rpc).toHaveBeenLastCalledWith('fleet:update_hull', { userShipId: 1184, updates: { loadoutNotes: 'Two med beds' } });
        expect(h.rpc).toHaveBeenCalledTimes(2);
        // No Name and notes dialog, no Set cover.
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(document.querySelector('[data-action="edit"], [data-action="cover"]')).toBeNull();
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('the star is a switch that paints at once and sends only isPrimary', async () => {
        const rpc = held();
        await show();
        const star = screen.getByRole('switch', { name: 'Your primary hull' });
        expect(star).toHaveAttribute('aria-checked', 'false');
        await act(async () => { fireEvent.click(star); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:update_hull', { userShipId: 1184, updates: { isPrimary: true } });
        expect(screen.getByRole('switch', { name: 'Your primary hull' })).toHaveAttribute('aria-checked', 'true');
        await rpc.refuse(new Error('Only its owner may star it.'));
        expect(screen.getByRole('switch', { name: 'Your primary hull' })).toHaveAttribute('aria-checked', 'false');
        expect(within(header()).getByRole('alert')).toHaveTextContent('Your primary hull did not change. Only its owner may star it.');
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('the berth is a pick in the header: it moves at once, the record is read once after, and a refusal puts it back with the server\'s words', async () => {
        const rpc = held();
        await show();
        const pick = () => screen.getByRole('combobox', { name: 'Berthed' }) as HTMLSelectElement;
        expect(pick().value).toBe('none');
        await act(async () => { fireEvent.change(pick(), { target: { value: '7' } }); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:move_berth', { userShipId: 1184, berthId: 7 });
        expect(pick().value).toBe('7');
        await rpc.refuse(new Error('Hangar A is closed.'));
        expect(pick().value).toBe('none');
        expect(within(header()).getByRole('alert')).toHaveTextContent('It did not move. Hangar A is closed.');
        expect(h.toast).not.toHaveBeenCalled();

        // The next move lands: one read of the record after it, no toast, the warning said under the facts.
        const before = hullReads();
        const again = held();
        await act(async () => { fireEvent.change(pick(), { target: { value: '7' } }); });
        expect(within(header()).queryByRole('alert')).toBeNull();
        h.subsets.fleet_hull = record({ berthId: 7 }, { berth: { status: 'ok', berth: { id: 7, name: 'Hangar A', site: null } } });
        await again.answer({ warnings: [{ kind: 'over_capacity', berthName: 'Hangar A' }] });
        expect(hullReads()).toBe(before + 1);
        expect(pick().value).toBe('7');
        expect(screen.getByTestId('hull-berth-warning')).toHaveTextContent('Hangar A is over capacity.');
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('the cover is a pick: LTI saves as chosen; Until a date saves the date typed once, on leaving the box', async () => {
        await show();
        await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Cover' }), { target: { value: 'lti' } }); });
        expect(h.rpc).toHaveBeenLastCalledWith('fleet:set_cover', { userShipId: 1184, lti: true, coverUntil: null });
        await settle();
        h.rpc.mockClear();
        await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Cover' }), { target: { value: 'date' } }); });
        expect(h.rpc).not.toHaveBeenCalled();
        // A date input typed by keyboard reports each year digit as a whole date: none of them is sent while it is typed.
        for (const v of ['0002-05-15', '0020-05-15', '0202-05-15', '2027-05-15']) {
            await act(async () => { fireEvent.change(screen.getByLabelText('Cover runs to'), { target: { value: v } }); });
        }
        expect(h.rpc).not.toHaveBeenCalled();
        await act(async () => { fireEvent.blur(screen.getByLabelText('Cover runs to')); });
        await settle();
        expect(h.rpc.mock.calls.filter(([a]) => a === 'fleet:set_cover')).toEqual([['fleet:set_cover', { userShipId: 1184, lti: false, coverUntil: '2027-05-15' }]]);
    });

    it('a cover date the server would refuse is never sent and is said under the box; Enter saves a real one', async () => {
        await show();
        await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Cover' }), { target: { value: 'date' } }); });
        const box = () => screen.getByLabelText('Cover runs to');
        await act(async () => { fireEvent.change(box(), { target: { value: '2955-10-14' } }); });
        await act(async () => { fireEvent.blur(box()); });
        await settle();
        expect(h.rpc).not.toHaveBeenCalled();
        expect(screen.getByTestId('hull-cover-range')).toHaveTextContent('Pick a date from 2000 to 2199.');
        expect(box()).toHaveAttribute('aria-invalid', 'true');
        await act(async () => { fireEvent.change(box(), { target: { value: '2027-05-15' } }); });
        expect(screen.queryByTestId('hull-cover-range')).toBeNull();
        await act(async () => { fireEvent.keyDown(box(), { key: 'Enter' }); });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:set_cover', { userShipId: 1184, lti: false, coverUntil: '2027-05-15' });
    });

    it('a refused cover date leaves the date box open with the date typed (a hull with no cover)', async () => {
        const rpc = held();
        await show();
        await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Cover' }), { target: { value: 'date' } }); });
        await act(async () => { fireEvent.change(screen.getByLabelText('Cover runs to'), { target: { value: '2027-05-15' } }); });
        await act(async () => { fireEvent.blur(screen.getByLabelText('Cover runs to')); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:set_cover', { userShipId: 1184, lti: false, coverUntil: '2027-05-15' });
        await rpc.refuse(new Error('It is retired.'));
        expect(within(header()).getByRole('alert')).toHaveTextContent('The cover did not change. It is retired.');
        expect(screen.getByLabelText('Cover runs to')).toHaveValue('2027-05-15');
        expect(screen.getByRole('combobox', { name: 'Cover' })).toHaveValue('date');
    });

    it('a whole cover date typed and not yet left is sent when the record unmounts; a half typed one is not', async () => {
        const first = await show();
        await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Cover' }), { target: { value: 'date' } }); });
        await act(async () => { fireEvent.change(screen.getByLabelText('Cover runs to'), { target: { value: '2028-01-31' } }); });
        expect(h.rpc).not.toHaveBeenCalled();
        await act(async () => { first.unmount(); });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:set_cover', { userShipId: 1184, lti: false, coverUntil: '2028-01-31' });
        h.rpc.mockClear();
        const second = await show();
        await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Cover' }), { target: { value: 'date' } }); });
        await act(async () => { fireEvent.change(screen.getByLabelText('Cover runs to'), { target: { value: '0202-01-31' } }); });
        await act(async () => { second.unmount(); });
        await settle();
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('a move from the Berthed pick reads the berths again, so each option counts what the berth now holds', async () => {
        await show();
        const pick = () => screen.getByRole('combobox', { name: 'Berthed' }) as HTMLSelectElement;
        expect([...pick().options].map((o) => o.textContent)).toContain('Hangar A · 3 of 8');
        h.subsets.fleet_hull = record({ berthId: 7 }, { berth: { status: 'ok', berth: { id: 7, name: 'Hangar A', site: null } } });
        h.subsets.fleet_berths = { ...berths, berths: { status: 'ok', rows: [{ ...berths.berths.rows[0], occupants: 4 }] } };
        await act(async () => { fireEvent.change(pick(), { target: { value: '7' } }); });
        await settle();
        expect(pick().value).toBe('7');
        expect([...pick().options].map((o) => o.textContent)).toContain('Hangar A · 4 of 8');
        // A star (no berth changes) reads no berths.
        const reads = h.reads.filter((q) => q.startsWith('fleet_berths')).length;
        await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Your primary hull' })); });
        await settle();
        expect(h.reads.filter((q) => q.startsWith('fleet_berths')).length).toBe(reads);
    });

    // A key that steps a closed native select fires its change for each option passed (Chromium on Windows): each step would
    // be a real move or a cover write (cover_told reset).
    const stepTo = async (pick: HTMLElement, key: string, value: string) => {
        await act(async () => { fireEvent.keyDown(pick, { key }); });
        await act(async () => { fireEvent.change(pick, { target: { value } }); });
    };
    const moves = () => h.rpc.mock.calls.filter(([a]) => a === 'fleet:move_berth').map(([, p]) => (p as { berthId: number | null }).berthId);
    const covers = () => h.rpc.mock.calls.filter(([a]) => a === 'fleet:set_cover').map(([, p]) => p);

    it('a keyboard walk through the Berthed pick holds each step and moves once, on Enter or on leaving; Escape puts it back', async () => {
        h.subsets.fleet_berths = { ...berths, berths: { status: 'ok', rows: [berths.berths.rows[0], { ...berths.berths.rows[0], id: 8, name: 'Hangar B', sortOrder: 1, occupants: 1 }] } };
        await show();
        const pick = () => screen.getByRole('combobox', { name: 'Berthed' }) as HTMLSelectElement;
        await stepTo(pick(), 'ArrowDown', '7');
        await stepTo(pick(), 'ArrowDown', '8');
        await settle();
        expect(moves()).toEqual([]);
        expect(pick().value).toBe('8');
        h.subsets.fleet_hull = record({ berthId: 8 }, { berth: { status: 'ok', berth: { id: 8, name: 'Hangar B', site: null } } });
        await act(async () => { fireEvent.keyDown(pick(), { key: 'Enter' }); });
        await settle();
        expect(moves()).toEqual([8]);
        expect(pick().value).toBe('8');

        // Stepped and left: one move, on leaving.
        h.subsets.fleet_hull = record({ berthId: 7 }, { berth: { status: 'ok', berth: { id: 7, name: 'Hangar A', site: null } } });
        await stepTo(pick(), 'ArrowUp', '7');
        expect(moves()).toEqual([8]);
        await act(async () => { fireEvent.blur(pick()); });
        await settle();
        expect(moves()).toEqual([8, 7]);

        // Stepped then Escape: the record's berth again, and leaving sends nothing.
        await stepTo(pick(), 'ArrowDown', '8');
        await act(async () => { fireEvent.keyDown(pick(), { key: 'Escape' }); });
        expect(pick().value).toBe('7');
        await act(async () => { fireEvent.blur(pick()); });
        await settle();
        expect(moves()).toEqual([8, 7]);

        // A pointer pick after the keys moves at once.
        await act(async () => { fireEvent.pointerDown(pick()); });
        await act(async () => { fireEvent.change(pick(), { target: { value: '8' } }); });
        expect(moves()).toEqual([8, 7, 8]);
    });

    it('a keyboard walk through the Cover pick writes the cover once, where the walk stopped', async () => {
        h.subsets.fleet_hull = record({ coverUntil: '2027-05-15' });
        await show();
        const pick = () => screen.getByRole('combobox', { name: 'Cover' }) as HTMLSelectElement;
        expect(pick().value).toBe('date');
        await stepTo(pick(), 'ArrowDown', 'lti');
        await stepTo(pick(), 'ArrowDown', 'none');
        await settle();
        expect(covers()).toEqual([]);
        expect(pick().value).toBe('none');
        await act(async () => { fireEvent.blur(pick()); });
        await settle();
        expect(covers()).toEqual([{ userShipId: 1184, lti: false, coverUntil: null }]);
    });

    it('Until a date left with nothing typed: the pick says what the record holds again, and nothing is sent', async () => {
        h.subsets.fleet_hull = record({ coverLti: true });
        await show();
        const pick = () => screen.getByRole('combobox', { name: 'Cover' }) as HTMLSelectElement;
        expect(pick().value).toBe('lti');
        // The box left empty.
        await act(async () => { fireEvent.change(pick(), { target: { value: 'date' } }); });
        await act(async () => { fireEvent.blur(screen.getByLabelText('Cover runs to')); });
        await settle();
        expect(pick().value).toBe('lti');
        expect(screen.queryByLabelText('Cover runs to')).toBeNull();
        // The pick left before the box was used.
        await act(async () => { fireEvent.change(pick(), { target: { value: 'date' } }); });
        await act(async () => { fireEvent.blur(pick(), { relatedTarget: document.body }); });
        await settle();
        expect(pick().value).toBe('lti');
        expect(screen.queryByLabelText('Cover runs to')).toBeNull();
        // Moving from the pick into the box keeps it open.
        await act(async () => { fireEvent.change(pick(), { target: { value: 'date' } }); });
        await act(async () => { fireEvent.blur(pick(), { relatedTarget: screen.getByLabelText('Cover runs to') }); });
        expect(pick().value).toBe('date');
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('a cover date cleared and left: the box shows the date the record still holds, and nothing is sent', async () => {
        h.subsets.fleet_hull = record({ coverUntil: '2027-05-15' });
        await show();
        const box = () => screen.getByLabelText('Cover runs to') as HTMLInputElement;
        expect(box().value).toBe('2027-05-15');
        await act(async () => { fireEvent.change(box(), { target: { value: '' } }); });
        expect(box().value).toBe('');
        await act(async () => { fireEvent.blur(box()); });
        await settle();
        expect(box().value).toBe('2027-05-15');
        expect(screen.getByRole('combobox', { name: 'Cover' })).toHaveValue('date');
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('a dialog cancelled while it waits: its refusal is a toast when it lands, never a line in the next dialog opened', async () => {
        let refuse: (e: Error) => void = () => undefined;
        h.rpc.mockImplementation(() => new Promise((_res, rej) => { refuse = rej; }));
        await show();
        const rail = () => within(screen.getByRole('complementary', { name: 'What you can do' }));
        await act(async () => { fireEvent.click(rail().getByRole('button', { name: /Reserve it for yourself/ })); });
        await act(async () => { fireEvent.click(screen.getByTestId('reserve-save')); });
        await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' })); });
        await settle();
        expect(screen.queryByRole('dialog')).toBeNull();
        await act(async () => { refuse(new Error('Those dates overlap a booking.')); });
        await settle();
        expect(h.toast).toHaveBeenCalledWith('That did not go through', null, '', { variant: 'error', description: 'Those dates overlap a booking.' });
        await act(async () => { fireEvent.click(rail().getByRole('button', { name: /Reserve it for yourself/ })); });
        await settle();
        expect(within(screen.getByRole('dialog')).queryByRole('alert')).toBeNull();
    });

    it('Change claim level closes as it paints the header, before the server answers; a refusal takes it back in the header', async () => {
        const rpc = held();
        await show();
        await act(async () => { fireEvent.click(within(screen.getByRole('complementary', { name: 'What you can do' })).getByRole('button', { name: /Change claim level/ })); });
        await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('radio', { name: /^Pledge/ })); });
        await act(async () => { fireEvent.click(screen.getByTestId('claim-save')); });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:set_claim_level', { userShipId: 1184, level: 'pledged' });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByRole('button', { name: /^Claim level Pledge\./ })).toBeInTheDocument();
        await rpc.refuse(new Error('A repair is open on it.'));
        expect(screen.getByRole('button', { name: /^Claim level Visible\./ })).toBeInTheDocument();
        expect(within(header()).getByRole('alert')).toHaveTextContent('The claim level did not change. A repair is open on it.');
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('a dialog that waits (Reserve) says a refusal inside itself, never in a toast, and stays open', async () => {
        h.rpc.mockRejectedValue(new Error('Those dates overlap a booking.'));
        await show();
        await act(async () => { fireEvent.click(within(screen.getByRole('complementary', { name: 'What you can do' })).getByRole('button', { name: /Reserve it for yourself/ })); });
        await act(async () => { fireEvent.click(screen.getByTestId('reserve-save')); });
        await settle();
        expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent('Those dates overlap a booking.');
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('a booking\'s Decline leaves the row at once; a refused one comes back with the words in its row', async () => {
        h.subsets.fleet_hull = record({}, { committed: { status: 'ok', rows: [booking] } });
        const rpc = held();
        await show();
        await act(async () => { fireEvent.click(within(screen.getByTestId('hull-committed')).getByRole('button', { name: 'Decline' })); });
        expect(h.rpc).toHaveBeenCalledWith('fleet:answer_booking', { bookingId: 'bk-1', approve: false });
        expect(screen.queryByTestId('hull-committed')).toBeNull();
        await rpc.refuse(new Error('That request has expired.'));
        expect(within(screen.getByTestId('hull-committed')).getByTestId('booking-refusal')).toHaveTextContent('That request has expired.');
        expect(within(screen.getByTestId('hull-committed')).getByRole('button', { name: 'Decline' })).toBeInTheDocument();
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('fleet staff on a member\'s hull get none of the owner\'s in-place fields (hidden, never greyed)', async () => {
        h.viewer = { id: 1, name: 'Tom Halloran', organizationId: 'org-1', roleId: 2 };
        h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage']);
        h.subsets.fleet_hull = record({ mine: false, claimLevel: 'pledged', loadoutNotes: undefined }, { can: { ...OWNER, setClaim: false, edit: false, retire: false, book: false } });
        await show();
        expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
        expect(screen.queryByRole('switch', { name: 'Your primary hull' })).toBeNull();
        expect(screen.queryByRole('combobox', { name: 'Cover' })).toBeNull();
        expect(screen.getByTestId('hull-title')).toHaveTextContent('ALBATROSS');
        // Staff may move the berth (reportOrMove): the pick is theirs too.
        expect(screen.getByRole('combobox', { name: 'Berthed' })).toBeInTheDocument();
    });
});

describe('the hangar paints its rows', () => {
    const ALL = { setClaim: true, edit: true, reportOrMove: true, retire: true };
    const rows = [hull(9001, 'OWN 01', { claimLevel: 'pledged', loadoutNotes: null })];
    const hangarView = () => ({
        hulls: { status: 'ok', rows, can: { 9001: ALL } },
        ahead: { status: 'ok', rows: [] },
        summary: { status: 'ok', registered: 1, flyable: 1, needsWork: 0, private: 0, retired: 0, soonestCoverLapse: null },
    });

    it('a condition set from the row paints it at once; a refusal puts it back and says so on the row', async () => {
        h.hull = null;
        h.page = 'hangar';
        h.subsets = { fleet_hangar: hangarView(), fleet_berths: berths };
        const rpc = held();
        await show();
        const row = () => document.querySelector('[data-hull-row="9001"]') as HTMLElement;
        await act(async () => { fireEvent.click(within(row()).getByRole('button', { name: /^Condition: Flyable\./ })); });
        await settle();
        await act(async () => { fireEvent.click(screen.getByTestId('condition-save')); });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:set_condition', { userShipId: 9001, condition: 'needs_work' });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(within(row()).getByRole('button', { name: /^Condition: Needs work\./ })).toBeInTheDocument();
        await rpc.refuse(new Error('It is out on loan.'));
        expect(within(row()).getByRole('button', { name: /^Condition: Flyable\./ })).toBeInTheDocument();
        expect(within(row()).getByTestId('row-refusal')).toHaveTextContent('The condition did not change. It is out on loan.');
        expect(h.toast).not.toHaveBeenCalled();
    });
});
