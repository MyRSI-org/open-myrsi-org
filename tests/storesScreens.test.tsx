import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { expectFocusAtPageTop } from './helpers/pageTop';
import { timeBudget } from './helpers/timeBudget';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import type { FleetHull, FleetHullRecordView, HydratedOperation, OpKit, OpLocalStock } from '../types';
import { heldHereWords } from '../components/views/operations/plan/storesModel';
import { heldWords } from '../components/views/logistics/logisticsModel';

// =============================================================================
// The screens: Aboard on the hull and the lend sheet, the hull picker on a ship place, the Stores card on the order
// =============================================================================
// Each hidden from a viewer without its permission, never greyed, and asking the server nothing; a failed read says Unavailable; free
// text says "No place on the catalogue".

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    viewer: { id: 3, name: 'Mira Sovik', organizationId: 'org-1', roleId: 4 } as Record<string, unknown>,
    features: {} as Record<string, { enabled?: boolean }>,
    subsets: {} as Record<string, unknown>,
    asked: [] as string[],
    rpc: vi.fn(async () => ({ id: 1 })),
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => String(s ?? ''), time: (s?: string | null) => String(s ?? ''), prefs: { timezone: 'UTC' } }),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.perms.has(p) }), useFormatDate: () => h.fmt }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { clientRoleId: 9, features: h.features } }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [], usersMeta: null }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewOperationDetails: vi.fn(), openMemberRecord: vi.fn(), setActiveView: vi.fn() }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.asked.push(q);
            const key = Object.keys(h.subsets).filter((k) => q.startsWith(k)).sort((a, b) => b.length - a.length)[0];
            const v = key === undefined ? undefined : h.subsets[key];
            if (v === undefined || v === 500) throw Object.assign(new Error('no'), { status: 500 });
            return v;
        },
    },
}));

const { StoresCard } = await import('../components/views/operations/plan/StoresCard');
const { AboardBand } = await import('../components/views/fleet/hull/HullBands');
const { LendDialog } = await import('../components/views/fleet/loans/LoanDialogs');
const { default: HullPicker, PlaceHullFact } = await import('../components/views/places/HullPicker');
const { default: PlaceFormModal } = await import('../components/views/places/PlaceFormModal');

const OP = '10000000-0000-4000-8000-000000000001';
const operation = (over: Partial<HydratedOperation> = {}) => ({ id: OP, locationText: 'Stanton > Hurston > Lorville', participants: [], ...over }) as unknown as HydratedOperation;
const abilities = (over: Record<string, unknown> = {}) => ({ host: true, concluded: false, ...over }) as never;
const on = (...mods: string[]) => { h.features = Object.fromEntries(mods.map((m) => [m, { enabled: true }])); };
const grant = (...perms: string[]) => { h.perms = new Set(perms); };
const member = (id: number, name: string, onIssue = false) => ({ id, name, avatarUrl: null, onIssue });
const KIT: OpKit = { total: 14, unequipped: 3, rows: [member(1, 'Rhea Voss'), member(2, 'Tamsin Hale'), member(4, 'Corin Ash'), member(5, 'Equipped Member', true)], from: 0, next: null };
const LOCAL_KIT: OpLocalStock = { kind: 'kit', located: true, places: 2, more: 0, lines: [{ name: 'Medkit', quantity: 40, unit: null }] };
const LOCAL_STOCK: OpLocalStock = { kind: 'commodity', located: true, places: 2, more: 0, lines: [{ name: 'Agricium', quantity: 200, unit: 'SCU' }] };
const seed = () => {
    h.subsets = { op_kit: KIT, 'op_local_stock&op': LOCAL_KIT, [`op_local_stock&op=${OP}&kind=kit`]: LOCAL_KIT, [`op_local_stock&op=${OP}&kind=commodity`]: LOCAL_STOCK };
};
const asked = (subset: string) => h.asked.filter((q) => q.startsWith(subset));
/** Past the effects and their first read: a control that was going to ask has asked. */
const settle = () => new Promise((r) => { setTimeout(r, 0); });

beforeEach(() => {
    h.asked = [];
    h.viewer = { id: 3, name: 'Mira Sovik', organizationId: 'org-1', roleId: 4 };
    grant('operations:view', 'qm:manage', 'qm:view', 'warehouse:view');
    on('quartermaster', 'warehouse', 'fleet', 'logistics');
    seed();
    h.rpc.mockClear();
});
afterEach(cleanup);

describe('the words', () => {
    it('heldWords reads as 21l does, and says how many it left unsaid', () => {
        expect(heldWords([{ name: 'medkit', quantity: 12, unit: null }, { name: 'comms unit', quantity: 2, unit: null }])).toBe('12× medkit, 2× comms unit');
        expect(heldWords([{ name: 'Agricium', quantity: 200, unit: 'SCU' }], 3)).toBe('200 SCU Agricium, and 3 more');
    });
    it('free text is never "none here", whichever store answered', () => {
        const free = { kind: 'kit', located: false } as const;
        expect(heldHereWords(free, 'not_asked')).toEqual({ words: 'No place on the catalogue', failed: false });
        expect(heldHereWords(free, 'unavailable')?.words).toBe('No place on the catalogue');
    });
    it('a place with nothing, a catalogue place with no place of ours, and a read still going are three different things', () => {
        expect(heldHereWords({ ...LOCAL_KIT, lines: [] }, 'not_asked')?.words).toBe('Nothing');
        expect(heldHereWords({ ...LOCAL_KIT, lines: [], places: 0 }, 'not_asked')?.words).toBe('No place of ours is pinned here');
        expect(heldHereWords('loading', LOCAL_STOCK)).toBeNull();
    });
    it('a store that failed is named, never left out of a sum that reads whole', () => {
        expect(heldHereWords(LOCAL_KIT, 'unavailable')).toEqual({ words: '40× Medkit. Commodities unavailable', failed: true });
        expect(heldHereWords('unavailable', LOCAL_STOCK)).toEqual({ words: '200 SCU Agricium. Kit unavailable', failed: true });
        expect(heldHereWords('unavailable', 'unavailable')).toEqual({ words: 'Unavailable', failed: true });
    });
});

describe('the Stores card', () => {
    const card = (op = operation(), ab = abilities()) => render(<StoresCard operation={op} abilities={ab} />);
    it('a quartermaster: who is still unequipped by name, and what is held here', async () => {
        card();
        await waitFor(() => expect(screen.getByTestId('stores-unequipped-names')).toBeTruthy());
        expect(screen.getByTestId('stores-unequipped').textContent).toContain('Still unequipped: 3 of 14');
        const names = screen.getByTestId('stores-unequipped-names');
        for (const name of ['Rhea Voss', 'Tamsin Hale', 'Corin Ash']) expect(within(names).getByText(name)).toBeTruthy();
        expect(within(names).queryByText('Equipped Member')).toBeNull();
        await waitFor(() => expect(screen.getByTestId('stores-held').textContent).toBe('Held here: 40× Medkit, 200 SCU Agricium'));
    });
    it('a member with neither: no card, nothing asked', async () => {
        grant('operations:view');
        const { container } = card();
        expect(container.textContent).toBe('');
        await settle();
        expect(h.asked).toHaveLength(0);
    });
    it('qm:view alone: the kit held, no names, and op_kit is never asked', async () => {
        grant('operations:view', 'qm:view');
        card();
        await waitFor(() => expect(screen.getByTestId('stores-held').textContent).toBe('Held here: 40× Medkit'));
        expect(screen.queryByTestId('stores-unequipped')).toBeNull();
        expect(asked('op_kit')).toHaveLength(0);
        expect(asked(`op_local_stock&op=${OP}&kind=commodity`)).toHaveLength(0);
    });
    it('warehouse:view alone: the commodities held, nothing of kit asked', async () => {
        grant('operations:view', 'warehouse:view');
        card();
        await waitFor(() => expect(screen.getByTestId('stores-held').textContent).toBe('Held here: 200 SCU Agricium'));
        expect(asked('op_kit')).toHaveLength(0);
        expect(asked(`op_local_stock&op=${OP}&kind=kit`)).toHaveLength(0);
    });
    it('qm:manage alone: the names, and no Held here it could not read', async () => {
        grant('operations:view', 'qm:manage');
        card();
        await waitFor(() => expect(screen.getByTestId('stores-unequipped-names')).toBeTruthy());
        expect(screen.queryByTestId('stores-held')).toBeNull();
    });
    it('a store switched off: its line goes and it is not asked', async () => {
        on('warehouse', 'logistics');
        card();
        await waitFor(() => expect(screen.getByTestId('stores-held').textContent).toBe('Held here: 200 SCU Agricium'));
        expect(screen.queryByTestId('stores-unequipped')).toBeNull();
        expect(asked('op_kit')).toHaveLength(0);
        cleanup();
        on('logistics');
        expect(card().container.textContent).toBe('');
    });
    it('a guest org\'s officer, a Client and a viewer who cannot open operations: no card, nothing asked', async () => {
        expect(card(operation(), abilities({ host: false })).container.textContent).toBe('');
        cleanup();
        h.viewer = { ...h.viewer, roleId: 9 };
        expect(card().container.textContent).toBe('');
        cleanup();
        h.viewer = { ...h.viewer, roleId: 4 };
        grant('qm:manage', 'qm:view', 'warehouse:view');
        expect(card().container.textContent).toBe('');
        await settle();
        expect(h.asked).toHaveLength(0);
    });
    it('after the close: who is unequipped stops being a question; what is held stays', async () => {
        card(operation(), abilities({ concluded: true }));
        await waitFor(() => expect(screen.getByTestId('stores-held').textContent).toContain('Medkit'));
        expect(screen.queryByTestId('stores-unequipped')).toBeNull();
        expect(asked('op_kit')).toHaveLength(0);
    });
    it('free text says so, never "nothing"', async () => {
        h.subsets[`op_local_stock&op=${OP}&kind=kit`] = { kind: 'kit', located: false };
        h.subsets[`op_local_stock&op=${OP}&kind=commodity`] = { kind: 'commodity', located: false };
        card();
        await waitFor(() => expect(screen.getByTestId('stores-held').textContent).toBe('Held here: No place on the catalogue'));
    });
    it('a failed read says Unavailable with Try again, never a figure, and Try again reads again', async () => {
        h.subsets.op_kit = 500;
        card();
        await waitFor(() => expect(screen.getByTestId('stores-unequipped').textContent).toContain('Unavailable'));
        expect(screen.getByTestId('stores-unequipped').textContent).not.toMatch(/\d of \d/);
        const before = asked('op_kit').length;
        h.subsets.op_kit = KIT;
        fireEvent.click(within(screen.getByTestId('stores-unequipped')).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(asked('op_kit').length).toBe(before + 1));
        await waitFor(() => expect(screen.getByTestId('stores-unequipped').textContent).toContain('3 of 14'));
    });
    it('while the reads are out each line waits in the kit skeleton, named, never a "Loading" in its place', async () => {
        const never = new Promise<never>(() => undefined);
        h.subsets = { op_kit: never, [`op_local_stock&op=${OP}&kind=kit`]: never, [`op_local_stock&op=${OP}&kind=commodity`]: never };
        const { container } = card();
        const unequipped = await screen.findByRole('status', { name: 'Loading who is still unequipped' });
        expect(unequipped).toHaveAttribute('data-testid', 'stores-unequipped');
        expect(unequipped).toHaveAttribute('aria-busy', 'true');
        const held = await screen.findByRole('status', { name: 'Loading what is held here' });
        expect(held).toHaveAttribute('data-testid', 'stores-held');
        expect(container.textContent).not.toContain('Loading');
        expect(screen.queryByTestId('stores-unequipped-names')).toBeNull();
    });
    it('one store failing keeps the other and names what is missing', async () => {
        h.subsets[`op_local_stock&op=${OP}&kind=commodity`] = 500;
        card();
        await waitFor(() => expect(screen.getByTestId('stores-held').textContent).toContain('40× Medkit. Commodities unavailable'));
    });
    it('everyone equipped reads 0 of 14 and names nobody; an empty roster says so', async () => {
        h.subsets.op_kit = { total: 14, unequipped: 0, rows: [member(5, 'Equipped Member', true)], from: 0, next: null };
        card();
        await waitFor(() => expect(screen.getByTestId('stores-unequipped').textContent).toContain('0 of 14'));
        expect(screen.queryByTestId('stores-unequipped-names')).toBeNull();
        cleanup();
        h.subsets.op_kit = { total: 0, unequipped: 0, rows: [], from: 0, next: null };
        card();
        await waitFor(() => expect(screen.getByTestId('stores-unequipped').textContent).toContain('Nobody on the roster yet'));
    });
    it('the names page on the kit Pager: Next reads the next page, one page at a time, and stops at the last', async () => {
        h.subsets[`op_kit&op=${OP}`] = { total: 3, unequipped: 3, rows: [member(1, 'First Page')], from: 0, next: 200 };
        h.subsets[`op_kit&op=${OP}&from=200`] = { total: 3, unequipped: 3, rows: [member(2, 'Second Page'), member(4, 'Also Second')], from: 200, next: null };
        card();
        await waitFor(() => expect(screen.getByText('First Page')).toBeTruthy());
        expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
        const pager = screen.getByRole('navigation', { name: 'Pages of names still unequipped' });
        fireEvent.click(within(pager).getByRole('button', { name: 'Next' }));
        await waitFor(() => expect(screen.getByText('Second Page')).toBeTruthy());
        expect(screen.queryByText('First Page')).toBeNull();
        expect(pager.querySelector('[data-move="fwd"]')).toHaveAttribute('aria-hidden', 'true');
        // The new page takes the focus at its top, never left on the Pager at the foot of names not yet read.
        // The Pager moves the focus in an effect once the page has landed: under load that runs later than the names show.
        await waitFor(() => expectFocusAtPageTop(screen.getByTestId('stores-unequipped-names'), 'Still unequipped, page 2'), { timeout: timeBudget(5_000) });
        fireEvent.click(within(pager).getByRole('button', { name: 'Previous' }));
        await waitFor(() => expect(screen.getByText('First Page')).toBeTruthy());
        await waitFor(() => expectFocusAtPageTop(screen.getByTestId('stores-unequipped-names'), 'Still unequipped, page 1'), { timeout: timeBudget(5_000) });
    });
    it('Next stops once every unequipped name is read, though members on issue follow (op_kit lists the unequipped first)', async () => {
        // Every unequipped name on page 1 of a roster past one page: no Pager, and the page of members on issue is never read.
        h.subsets[`op_kit&op=${OP}`] = { total: 250, unequipped: 2, rows: [member(1, 'Un One'), member(2, 'Un Two'), member(3, 'Kit Holder', true)], from: 0, next: 200 };
        h.subsets[`op_kit&op=${OP}&from=200`] = { total: 250, unequipped: 2, rows: [member(9, 'Late Holder', true)], from: 200, next: null };
        card();
        await waitFor(() => expect(screen.getByText('Un One')).toBeTruthy());
        await settle();
        expect(screen.queryByRole('navigation', { name: 'Pages of names still unequipped' })).toBeNull();
        expect(asked(`op_kit&op=${OP}&from=`)).toHaveLength(0);
        cleanup();
        // Nobody unequipped on a roster past one page: no names, and no Next under them.
        h.subsets[`op_kit&op=${OP}`] = { total: 250, unequipped: 0, rows: [member(3, 'Kit Holder', true)], from: 0, next: 200 };
        card();
        await waitFor(() => expect(screen.getByTestId('stores-unequipped').textContent).toContain('0 of 250'));
        await settle();
        expect(screen.queryByTestId('stores-unequipped-names')).toBeNull();
        expect(screen.queryByRole('navigation', { name: 'Pages of names still unequipped' })).toBeNull();
        cleanup();
        // The last name on page 2, members on issue after it: Next stops on page 2; Previous and Next walk the pages read.
        h.subsets[`op_kit&op=${OP}`] = { total: 450, unequipped: 3, rows: [member(1, 'Un One'), member(2, 'Un Two')], from: 0, next: 200 };
        h.subsets[`op_kit&op=${OP}&from=200`] = { total: 450, unequipped: 3, rows: [member(4, 'Un Three'), member(5, 'Kit Holder', true)], from: 200, next: 400 };
        card();
        await waitFor(() => expect(screen.getByText('Un One')).toBeTruthy());
        const pager = screen.getByRole('navigation', { name: 'Pages of names still unequipped' });
        fireEvent.click(within(pager).getByRole('button', { name: 'Next' }));
        await waitFor(() => expect(screen.getByText('Un Three')).toBeTruthy());
        await waitFor(() => expect(pager).toHaveTextContent('Page 2'));
        expect(pager.querySelector('[data-move="fwd"]')).toHaveAttribute('aria-hidden', 'true');
        fireEvent.click(within(pager).getByRole('button', { name: 'Previous' }));
        await waitFor(() => expect(screen.getByText('Un One')).toBeTruthy());
        expect(pager.querySelector('[data-move="fwd"]')).not.toHaveAttribute('aria-hidden');
        const reads = asked(`op_kit&op=${OP}&from=`).length;
        fireEvent.click(within(pager).getByRole('button', { name: 'Next' }));
        await waitFor(() => expect(screen.getByText('Un Three')).toBeTruthy());
        expect(asked(`op_kit&op=${OP}&from=`)).toHaveLength(reads);
        expect(asked(`op_kit&op=${OP}&from=400`)).toHaveLength(0);
    });
    it('offers no act: a linkage reads and never writes', async () => {
        card();
        await waitFor(() => expect(screen.getByTestId('stores-unequipped-names')).toBeTruthy());
        expect(screen.queryAllByRole('button').filter((b) => /issue|ask|request/i.test(b.textContent ?? ''))).toHaveLength(0);
        expect(h.rpc).not.toHaveBeenCalled();
    });
});

describe('Aboard on the hull and the lend sheet', () => {
    const record = (aboard?: FleetHullRecordView['aboard']) => ({ hull: { id: 1 }, ...(aboard ? { aboard } : {}) }) as unknown as FleetHullRecordView;
    const hull = { id: 1, name: 'Magpie', ship: { name: 'Cutlass Black' }, mine: false, orgOwned: true, owner: null, ownerId: null, condition: 'flyable' } as unknown as FleetHull;
    const ABOARD: NonNullable<FleetHullRecordView['aboard']> = { status: 'ok', places: 1, more: 0, lines: [{ name: 'medkit', quantity: 12, unit: null }, { name: 'comms unit', quantity: 2, unit: null }] };
    const band = (aboard?: FleetHullRecordView['aboard']) => render(<AboardBand record={record(aboard)} onRetry={() => undefined} />);
    const lend = (aboard?: FleetHullRecordView['aboard']) => render(<LendDialog hull={hull} aboard={aboard} busy={false} onClose={() => undefined} run={async () => true} />);

    it('the hull reads it in items and counts', () => {
        band(ABOARD);
        expect(screen.getByTestId('hull-aboard').textContent).toContain('Aboard');
        expect(screen.getByTestId('hull-aboard').textContent).toContain('12× medkit, 2× comms unit');
    });
    it('no key, or no place naming the hull: no band at all', () => {
        expect(band().container.textContent).toBe('');
        cleanup();
        expect(band({ status: 'ok', places: 0, lines: [], more: 0 }).container.textContent).toBe('');
    });
    it('a place naming it and holding nothing says Nothing; a failed read says it could not', () => {
        band({ status: 'ok', places: 1, lines: [], more: 0 });
        expect(screen.getByTestId('hull-aboard').textContent).toContain('Nothing');
        cleanup();
        band({ status: 'unavailable' });
        expect(screen.getByTestId('hull-aboard').textContent).not.toContain('Nothing');
        expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    });
    it('lending says what is aboard, from the record\'s own read', () => {
        lend(ABOARD);
        expect(screen.getByTestId('lend-aboard').textContent).toBe('12× medkit, 2× comms unit');
    });
    it('the lend sheet: hidden with the key, or with no place; Unavailable when the read failed', () => {
        lend();
        expect(screen.queryByTestId('lend-aboard')).toBeNull();
        cleanup();
        lend({ status: 'ok', places: 0, lines: [], more: 0 });
        expect(screen.queryByTestId('lend-aboard')).toBeNull();
        cleanup();
        lend({ status: 'unavailable' });
        expect(screen.getByTestId('lend-aboard').textContent).toContain('Unavailable');
    });
    it('the lend sheet\'s Unavailable has Try again, as the band has: it reads the record again and leaves the sheet as it was', () => {
        const retry = vi.fn();
        const run = vi.fn(async () => true);
        render(<LendDialog hull={{ id: 101, orgOwned: false, ownerId: 3, condition: 'flyable' } as never} aboard={{ status: 'unavailable' }} onRetryAboard={retry} busy={false} onClose={() => undefined} run={run as never} />);
        fireEvent.click(within(screen.getByTestId('lend-aboard')).getByRole('button', { name: 'Try again' }));
        expect(retry).toHaveBeenCalledTimes(1);
        expect(run).not.toHaveBeenCalled();
        expect(screen.getByTestId('lend-aboard')).toBeTruthy();
    });
    it('the lend sheet with a good read has no Try again', () => {
        const retry = vi.fn();
        render(<LendDialog hull={{ id: 101, orgOwned: false, ownerId: 3, condition: 'flyable' } as never} aboard={ABOARD} onRetryAboard={retry} busy={false} onClose={() => undefined} run={vi.fn() as never} />);
        expect(within(screen.getByTestId('lend-aboard')).queryByRole('button')).toBeNull();
    });
});

describe('the hull picker on a ship place', () => {
    const row = (id: number, over: Record<string, unknown> = {}) => ({ id, name: `Hull ${id}`, ship: { name: 'Cutlass Black' }, mine: false, orgOwned: false, owner: { id: 3, name: 'A Owner' }, claimLevel: 'visible', archived: null, ...over });
    const REGISTER = {
        hulls: { status: 'ok', rows: [row(1, { name: 'Magpie' }), row(2, { claimLevel: 'private', name: 'My Secret' }), row(3, { archived: { at: 't', reason: 'sold' }, name: 'Sold One' }), row(4, { name: null, orgOwned: true, owner: null })], hullsMeta: { cap: 500, returned: 4, saturated: false, oldestIncludedAt: null } },
        funnel: { status: 'unavailable' },
        privateByCapability: { status: 'unavailable' },
    };
    const place = (over: Record<string, unknown> = {}) => ({ id: 7, organizationId: 'org-1', name: 'Aboard', type: 'ship', parentId: null, description: null, sortOrder: 0, createdAt: 't', updatedAt: 't', userShipId: null, hull: null, ...over }) as never;
    const form = (p?: never) => render(<PlaceFormModal place={p} places={[]} onClose={() => undefined} onSaved={() => undefined} />);
    const typeSelect = () => screen.getByLabelText('Type');
    beforeEach(() => {
        grant('org:places:manage', 'fleet:view');
        h.subsets.fleet_register = REGISTER;
    });

    it('offers the register less a Private hull and a retired one', async () => {
        render(<HullPicker value={null} onChange={() => undefined} />);
        const select = await screen.findByTestId('place-hull-picker');
        const labels = within(select).getAllByRole('option').map((o) => o.textContent);
        expect(labels).toEqual(['No hull named', 'Magpie · Cutlass Black', 'Cutlass Black']);
    });
    it('a failed read says so and offers nothing', async () => {
        h.subsets.fleet_register = 500;
        render(<HullPicker value={null} onChange={() => undefined} />);
        await waitFor(() => expect(screen.getByRole('status').textContent).toContain('the hulls'));
        expect(screen.queryByTestId('place-hull-picker')).toBeNull();
    });
    it('the form draws it on a ship place only, and a save names the hull picked', async () => {
        form();
        await settle();
        expect(screen.queryByTestId('place-hull-picker')).toBeNull();
        expect(asked('fleet_register')).toHaveLength(0);
        fireEvent.change(typeSelect(), { target: { value: 'ship' } });
        const select = await screen.findByTestId('place-hull-picker');
        fireEvent.change(select, { target: { value: '1' } });
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Aboard Magpie' } });
        fireEvent.submit(screen.getByRole('form', { name: 'New place' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('org:places:create', expect.objectContaining({ type: 'ship', userShipId: 1 })));
    });
    it("its actions sit in the dialog's footer, outside the fields, and Add place there sends the form (the soft dialog pass)", async () => {
        form();
        await settle();
        const fields = screen.getByRole('form', { name: 'New place' });
        const add = screen.getByRole('button', { name: 'Add place' });
        expect(fields.contains(add)).toBe(false);
        expect(fields.contains(screen.getByRole('button', { name: 'Cancel' }))).toBe(false);
        expect(add).toHaveAttribute('form', fields.id);
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Main Hangar' } });
        fireEvent.click(add);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('org:places:create', expect.objectContaining({ name: 'Main Hangar' })));
    });
    it('hidden, never greyed, without fleet:view, and the register is never read', async () => {
        grant('org:places:manage');
        form(place());
        await settle();
        expect(screen.queryByTestId('place-hull-picker')).toBeNull();
        expect(asked('fleet_register')).toHaveLength(0);
    });
    it('hidden, never greyed, with Fleet off, and the register is never read', async () => {
        h.features = { ...h.features, fleet: { enabled: false } };
        form(place());
        await settle();
        expect(screen.queryByTestId('place-hull-picker')).toBeNull();
        expect(asked('fleet_register')).toHaveLength(0);
    });
    it('A hull the read could not check says so, with no name, on the rail and in the form; never "No hull named"', async () => {
        const rail = (p: Record<string, unknown>, fleetOn = true) => render(<dl><PlaceHullFact place={p as never} fleetOn={fleetOn} /></dl>);
        rail({ hull: null, hullUnread: true });
        expect(screen.getByTestId('place-hull-unread').textContent).toBe('Could not be read');
        expect(screen.queryByTestId('place-hull')).toBeNull();
        cleanup();
        rail({ hull: { id: 1, name: 'Magpie', model: 'Cutlass Black' } });
        expect(screen.getByTestId('place-hull').textContent).toBe('Magpie · Cutlass Black');
        expect(screen.queryByTestId('place-hull-unread')).toBeNull();
        cleanup();
        rail({ hull: null });
        expect(screen.queryByText('Hull')).toBeNull();
        cleanup();
        rail({ hull: null, hullUnread: true }, false);
        expect(screen.queryByText('Hull')).toBeNull();
        cleanup();

        form(place({ userShipId: null, hull: null, hullUnread: true }));
        const select = await screen.findByTestId('place-hull-picker') as HTMLSelectElement;
        expect(select.options[0].textContent).toBe('Hull could not be read');
        expect(screen.queryByText('No hull named')).toBeNull();
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalled());
        const sent = (h.rpc.mock.calls as unknown as Array<[string, Record<string, unknown>]>).at(-1)![1];
        expect(sent.name).toBe('Renamed');
        expect('userShipId' in sent).toBe(false);
        cleanup();

        form(place({ userShipId: null, hull: null }));
        expect(((await screen.findByTestId('place-hull-picker')) as HTMLSelectElement).options[0].textContent).toBe('No hull named');
    });
    it('an edit sends the hull only when it changed, so a rename never clears a hull the read withheld', async () => {
        form(place({ userShipId: null, hull: null }));
        await screen.findByTestId('place-hull-picker');
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } });
        fireEvent.submit(screen.getByRole('form', { name: 'Edit place' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalled());
        expect(h.rpc.mock.calls[0]).toEqual(['org:places:update', { placeId: 7, name: 'Renamed' }]);
    });
    it('clearing it sends null; leaving the ship kind never sends one', async () => {
        form(place({ userShipId: 1, hull: { id: 1, name: 'Magpie', model: 'Cutlass Black' } }));
        fireEvent.change(await screen.findByTestId('place-hull-picker'), { target: { value: '' } });
        fireEvent.submit(screen.getByRole('form', { name: 'Edit place' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('org:places:update', { placeId: 7, userShipId: null }));
        cleanup();
        h.rpc.mockClear();
        form(place({ userShipId: 1, hull: { id: 1, name: 'Magpie', model: 'Cutlass Black' } }));
        fireEvent.change(typeSelect(), { target: { value: 'hangar' } });
        fireEvent.submit(screen.getByRole('form', { name: 'Edit place' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('org:places:update', { placeId: 7, type: 'hangar' }));
    });
    it('a place whose hull the register does not carry keeps it on the list', async () => {
        render(<HullPicker value={99} current={{ id: 99, name: 'Far Away', model: 'Hull C' }} onChange={() => undefined} />);
        const select = await screen.findByTestId('place-hull-picker');
        expect(within(select).getByRole('option', { name: 'Far Away · Hull C' })).toBeTruthy();
    });
});
