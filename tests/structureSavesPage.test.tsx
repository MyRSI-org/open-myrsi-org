import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

// =============================================================================
// Structure › Ranks and Units with the saves behind them, over the REAL Members, Data and Navigation providers and a small
// server (an act takes 60 ms and signals `reference_update`, the chart 120, what reads a row 90, `main` 250; every read
// answers what the server held when it STARTED). Pinned:
//   - what one act asks for: the write, one chart, one `reads`, one `main`; and what a run asks for, which is no more;
//   - a second press moves the same row while the first is still out;
//   - "Create and add another" keeps the form, and a rank made there can be moved before it has an id;
//   - a refused rename puts the words back where they were typed, and says why;
//   - "All changes saved" only once they are, and a tab that closes with one still out is asked about.
// =============================================================================

const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));
vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), rt));

type Json = Record<string, unknown>;
type Row = { id: number; name: string; sortOrder: number };
const api = vi.hoisted(() => ({
    calls: [] as Array<{ n: string; p?: unknown }>,
    ranks: [] as Array<{ id: number; name: string; sortOrder: number }>,
    units: [] as Array<{ id: number; name: string; sortOrder: number; parentUnitId: number | null }>,
    positions: [] as Array<{ id: number; name: string; unitId: number | null; description: string | null; requirements: Array<Record<string, unknown>> }>,
    nextId: 41,
    /** The chart's reads fail while true. */
    chartDown: false,
    refuse: {} as Record<string, { words: string; status: number; code?: string }>,
    boot: {} as Record<string, unknown>,
    fire: null as null | ((ev: string, p: unknown) => void),
}));
vi.mock('../services/apiService', () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const commit = (action: string, p: any): unknown => {
        const no = api.refuse[action];
        if (no) throw Object.assign(new Error(no.words), { status: no.status, code: no.code });
        if (action === 'admin:reorder_ranks') {
            const now = [...api.ranks].sort((a, b) => a.sortOrder - b.sortOrder).map((r) => r.id);
            if ((p.baseIds && String(p.baseIds) !== String(now)) || p.ids.length !== api.ranks.length || !p.ids.every((id: number) => api.ranks.some((r) => r.id === id))) throw Object.assign(new Error('stale'), { status: 409, code: 'STALE_LIST' });
            api.ranks = api.ranks.map((r) => ({ ...r, sortOrder: (p.ids.indexOf(r.id) + 1) * 10 }));
            return {};
        }
        if (action === 'admin:add_rank') {
            const id = api.nextId++;
            api.ranks = [...api.ranks, { id, name: p.name, sortOrder: Math.max(...api.ranks.map((r) => r.sortOrder)) + 10 }];
            return { id, name: p.name, icon_url: null, sort_order: api.ranks.at(-1)?.sortOrder };
        }
        if (action === 'admin:update_rank') { api.ranks = api.ranks.map((r) => (r.id === p.id ? { ...r, name: p.name ?? r.name } : r)); return {}; }
        if (action === 'admin:delete_rank') { api.ranks = api.ranks.filter((r) => r.id !== p.rankId); return {}; }
        if (action === 'admin:update_unit') { const { id, ...set } = p; api.units = api.units.map((u) => (u.id === id ? { ...u, ...set } : u)); return {}; }
        if (action === 'admin:update_position') {
            const { positionId, baseRequirements, ...set } = p;
            const row = api.positions.find((x) => x.id === positionId);
            if (set.requirements && JSON.stringify(baseRequirements) !== JSON.stringify(row?.requirements)) throw Object.assign(new Error('Stale.'), { status: 409, code: 'STALE_LIST' });
            api.positions = api.positions.map((x) => (x.id === positionId ? { ...x, ...set } : x));
            return {};
        }
        if (action === 'admin:delete_position') { api.positions = api.positions.filter((x) => x.id !== p.positionId); return {}; }
        if (action === 'admin:create_position') { const id = api.nextId++; api.positions = [...api.positions, { description: null, ...p, id }]; return { id }; }
        if (action === 'admin:add_unit') {
            const id = api.nextId++;
            api.units = [...api.units, { id, name: p.name, parentUnitId: p.parentUnitId, sortOrder: p.sortOrder }];
            return { id, name: p.name, parent_unit_id: p.parentUnitId, sort_order: p.sortOrder, has_radio_channel: true };
        }
        return {};
    };
    const main = () => structuredClone({
        ...api.boot, currentUser: undefined, requests: undefined, operations: undefined,
        ranks: api.ranks.map((r) => ({ ...r, iconUrl: '' })).sort((a, b) => a.sortOrder - b.sortOrder),
        // The bundle's own order: the place, then the name, then the id.
        units: api.units.map((u) => ({ ...u, leaderId: null, logoUrl: null, bannerUrl: null, motto: null, description: null, hasRadioChannel: true }))
            .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name) || a.id - b.id),
    });
    const structure = () => structuredClone({
        units: { state: 'ok', data: api.units.map((u) => ({ ...u, leaderId: null, description: null, isRestricted: false, members: 0, positions: 0 })) },
        ranks: { state: 'ok', data: api.ranks.map((r) => ({ ...r, abbreviation: null, iconUrl: null, holders: 0, advises: 0 })) },
        positions: { state: 'ok', data: api.positions.map((x) => ({ minRankId: null, holders: 0, want: null, advertise: 'none', filledOnRecord: true, ...x })) }, unassigned: { state: 'ok', data: 0 }, hrListings: 'withheld',
    });
    const base: Record<string, unknown> = {
        rpc: async (action: string, p: unknown) => {
            api.calls.push({ n: `write ${action}`, p });
            await wait(40);
            const answer = commit(action, p);
            await wait(10);
            api.fire?.('reference_update', {});
            await wait(10);
            return { data: answer };
        },
        getStateSubset: async (raw: string) => {
            const s = decodeURIComponent(raw);
            const kind = s.split(/[&?]/)[0];
            const name = s.includes('reads=') ? 'reads' : kind;
            api.calls.push({ n: `read ${name}` });
            if (name === 'main') { const a = main(); await wait(250); return a; }
            if (name === 'structure') { const a = structure(); await wait(120); if (api.chartDown) throw Object.assign(new Error('down'), { status: 503 }); return a; }
            await wait(90);
            const [k, id] = (s.split('reads=')[1] ?? ':0').split(':');
            return name === 'reads' ? { kind: k, id: Number(id), readers: [] } : {};
        },
        getInitialState: async () => { await wait(50); return structuredClone(api.boot); },
        getUserDetail: async () => structuredClone(api.boot.currentUser),
        liveHeaders: () => ({}),
    };
    return {
        default: new Proxy(base, {
            get(t, p: string) {
                if (p === 'then' || typeof p === 'symbol') return undefined;
                if (p in t) return t[p];
                t[p] = /^get/.test(p) ? async (id: unknown) => ({ id }) : () => () => undefined;
                return t[p];
            },
        }),
    };
});
window.matchMedia = window.matchMedia ?? ((() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never);

const { UIProvider } = await import('../contexts/UIContext');
const { DataCoreProvider, useDataCore } = await import('../contexts/DataCoreContext');
const { MembersProvider } = await import('../contexts/MembersContext');
const { ConfigProvider } = await import('../contexts/ConfigContext');
const { OperationsProvider } = await import('../contexts/OperationsContext');
const { IntelProvider } = await import('../contexts/IntelContext');
const { HRProvider } = await import('../contexts/HRContext');
const { WarehouseProvider } = await import('../contexts/WarehouseContext');
const { FleetProvider } = await import('../contexts/FleetContext');
const { GovernmentProvider } = await import('../contexts/GovernmentContext');
const { RequestsProvider } = await import('../contexts/RequestsContext');
const { AnnouncementsProvider } = await import('../contexts/AnnouncementsContext');
const { FinancesProvider } = await import('../contexts/FinancesContext');
const { QuartermasterProvider } = await import('../contexts/QuartermasterContext');
const { DataProvider } = await import('../contexts/DataContext');
const { AuthProvider } = await import('../contexts/AuthContext');
const { useNavigation } = await import('../contexts/NavigationContext');
const { useConfirmState, useNotification } = await import('../contexts/NotificationContext');
const { default: ConfirmDialog } = await import('../components/modals/ConfirmDialog');
const { structureSaves } = await import('../components/views/admin/console/structure/structureSaves');
const { default: RanksPage } = await import('../components/views/admin/console/structure/RanksPage');
const { default: PositionsPage } = await import('../components/views/admin/console/structure/PositionsPage');
const { default: UnitsPage } = await import('../components/views/admin/console/structure/UnitsPage');

let core: ReturnType<typeof useDataCore>;
let nav: ReturnType<typeof useNavigation>;
const Probe = () => {
    const c = useDataCore();
    const n = useNavigation();
    React.useLayoutEffect(() => { core = c; nav = n; });
    return null;
};
const Page = () => {
    const { consolePage, consoleItem } = useNavigation();
    if (consolePage === 'structure.ranks') return <RanksPage page="structure.ranks" item={consoleItem} />;
    if (consolePage === 'structure.positions') return <PositionsPage page="structure.positions" item={consoleItem} />;
    return consolePage === 'structure.units' ? <UnitsPage page="structure.units" item={consoleItem} /> : null;
};
/** The shell's confirm host. */
const Asked = () => {
    const { isOpen, options, resolve } = useConfirmState();
    const { closeConfirm } = useNotification();
    const say = (yes: boolean) => () => { resolve?.(yes); closeConfirm(); };
    return <ConfirmDialog isOpen={isOpen} options={options} onConfirm={say(true)} onCancel={say(false)} />;
};
const wrap = [UIProvider, DataCoreProvider, MembersProvider, ConfigProvider, OperationsProvider, IntelProvider, HRProvider, WarehouseProvider, FleetProvider,
    GovernmentProvider, RequestsProvider, AnnouncementsProvider, FinancesProvider, QuartermasterProvider, DataProvider, AuthProvider] as Array<React.ComponentType<{ children: React.ReactNode }>>;
const Tree = () => wrap.reduceRight<React.ReactElement>((kids, P) => <P>{kids}</P>, <><Probe /><Page /><Asked /></>);

const ORG = '11111111-1111-4111-8111-111111111111';
const PERMS = ['admin:access', 'admin:config:ranks', 'admin:config:units'];
const flush = async (ms: number) => { for (let i = 0; i < ms / 10; i++) await act(async () => { await vi.advanceTimersByTimeAsync(10); }); };
/** What was asked for since the last look, counted. */
const asked = (): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const c of api.calls) if (/^write|^read (structure|reads|main)$/.test(c.n)) out[c.n] = (out[c.n] ?? 0) + 1;
    return out;
};
const orders = () => api.calls.filter((c) => c.n === 'write admin:reorder_ranks').map((c) => (c.p as { ids: number[] }).ids);

async function open(page: 'structure.ranks' | 'structure.units' | 'structure.positions', item: string | null) {
    const currentUser: Json = { id: 5, discordId: '', name: 'M5', avatarUrl: '', rsiHandle: 'm5', role: 'Admin', roleId: 4, reputation: 0, isDuty: false, permissions: PERMS, createdAt: '', timezone: 'UTC' };
    api.boot = {
        currentUser, users: [currentUser], usersMeta: null, roles: [{ id: 4, name: 'Admin', is_system: true }], certifications: [{ id: 1, name: 'CertOne' }, { id: 2, name: 'CertTwo' }], specializationTags: [], commendations: [], serviceTypes: [],
        ranks: api.ranks.map((r) => ({ ...r, iconUrl: '' })), units: api.units.map((u) => ({ ...u, leaderId: null, logoUrl: null, bannerUrl: null, motto: null, description: null, hasRadioChannel: true })),
        brandingConfig: { name: 'Org', iconUrl: '' }, orgMeta: { features: {}, clientRoleId: 1 }, organizationId: ORG, requests: [], operations: [],
        dutyMode: 'availability', onDutyCount: 0, duty: { mode: 'availability', onDutyCount: 0, shifts: [] },
    };
    render(<Tree />);
    await flush(300);
    if (!(rt.channels as Array<{ name: string }>).some((c) => c.name === 'live')) await act(async () => { await core.notifyDbConnected(ORG); });
    const live = (rt.channels as Array<{ name: string; handlers: Map<string, (p: unknown) => void> }>).filter((c) => c.name === 'live').at(-1);
    api.fire = (ev, p) => live?.handlers.get(ev)?.({ payload: p });
    await act(async () => { nav.openConsole(page, item); });
    // Past the boot's own reads and their cooldowns.
    await flush(13_000);
    api.calls = [];
}

const rail = () => screen.getByTestId('rank-rail');
const press = async (name: string | RegExp, inside: HTMLElement = rail()) => { await act(async () => { fireEvent.click(within(inside).getByRole('button', { name })); }); };
const ladder = () => Array.from(document.querySelectorAll('[data-rank-id]')).map((e) => (api.ranks.concat([]).find((r) => String(r.id) === e.getAttribute('data-rank-id')) as Row | undefined)?.name ?? 'new').join(' ');
/** A form's code loads as it opens: real modules, so real turns between the faked ones. */
const shown = async (testId: string) => { for (let i = 0; i < 50 && !screen.queryByTestId(testId); i++) await flush(10); return screen.getByTestId(testId); };
const status = () => screen.getAllByTestId('save-status').at(-1)?.textContent ?? '';
const type = async (label: RegExp, value: string, inside: HTMLElement) => { await act(async () => { fireEvent.change(within(inside).getByLabelText(label), { target: { value } }); }); };

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    // The org-wide herd's spread at its middle: a signal's `main` starts after the answer it came beside.
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    rt.channels = [];
    api.fire = null;
    api.refuse = {};
    api.chartDown = false;
    api.nextId = 41;
    api.ranks = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'].map((name, i) => ({ id: i + 1, name, sortOrder: (i + 1) * 10 }));
    api.units = [{ id: 1, name: 'Command', sortOrder: 10, parentUnitId: null }];
    api.positions = ['Medic', 'Gunner'].map((name, i) => ({ id: i + 3, name, description: null, unitId: null, requirements: [] }));
});
afterEach(() => { cleanup(); structureSaves.reset(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('what an act asks the server for', () => {
    it('one move: the write, and one of each read behind it', async () => {
        await open('structure.ranks', '1');
        await press('Move down');
        await flush(8_000);
        expect(ladder()).toBe('Bravo Alpha Charlie Delta Echo');
        expect(asked()).toEqual({ 'write admin:reorder_ranks': 1, 'read structure': 1, 'read reads': 1, 'read main': 1 });
    });

    it('four presses in a row, the first still saving: the same row each time, two writes, the same reads as one', async () => {
        await open('structure.ranks', '1');
        for (let i = 0; i < 4; i++) await press('Move down');
        expect(ladder()).toBe('Bravo Charlie Delta Echo Alpha');
        expect(status()).toMatch(/^Saving 2 changes/);
        await flush(8_000);
        expect(orders()).toEqual([[2, 1, 3, 4, 5], [2, 3, 4, 5, 1]]);
        expect(asked()).toEqual({ 'write admin:reorder_ranks': 2, 'read structure': 1, 'read reads': 1, 'read main': 1 });
        expect(status()).toBe('All changes saved');
        expect(ladder()).toBe('Bravo Charlie Delta Echo Alpha');
    });

    it('the top rank, open by default, stays open as it moves down', async () => {
        await open('structure.ranks', null);
        await press('Move down');
        await press('Move down');
        await flush(8_000);
        expect(orders().at(-1)).toEqual([2, 3, 1, 4, 5]);
        expect(within(rail()).getByRole('heading', { name: 'Alpha' })).toBeInTheDocument();
    });
});

describe('several new ranks', () => {
    it('made one after another without the form closing, then moved at once', async () => {
        await open('structure.ranks', '1');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New rank' })); });
        const form = await shown('rank-form');
        await type(/^Name/, 'Cadet', form);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create and add another' })); });
        expect(within(form).getByLabelText(/^Name/)).toHaveValue('');
        expect(document.activeElement).toBe(within(form).getByLabelText(/^Name/));
        expect(within(form).getByTestId('save-status').textContent).toMatch(/^Saving 1 change/);
        // Enter now does the same again.
        await type(/^Name/, 'Ensign', form);
        await act(async () => { fireEvent.submit(form.closest('form') as HTMLFormElement); });
        expect(screen.getByTestId('rank-form')).toBeInTheDocument();
        await type(/^Name/, 'Pilot', form);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create rank' })); });
        await flush(20);
        expect(screen.queryByTestId('rank-form')).toBeNull();
        // The last one is open, before the server has given it an id: move it up now.
        expect(within(rail()).getByRole('heading', { name: 'Pilot' })).toBeInTheDocument();
        await press('Move up');
        expect(api.calls.filter((c) => c.n === 'write admin:add_rank')).toHaveLength(1);
        await flush(8_000);
        expect(orders()).toEqual([[1, 2, 3, 4, 5, 41, 43, 42]]);
        expect(screen.queryByTestId('save-refusals')).toBeNull();
        expect(ladder()).toBe('Alpha Bravo Charlie Delta Echo Cadet Pilot Ensign');
        expect(nav.consoleItem).toBe('43');
        expect(asked()).toMatchObject({ 'write admin:add_rank': 3, 'write admin:reorder_ranks': 1, 'read structure': 1, 'read main': 1 });
    });

    it('a refused one is said at the head of the page and opens again as it was', async () => {
        await open('structure.ranks', '1');
        api.refuse['admin:add_rank'] = { words: 'You have reached the most ranks.', status: 400 };
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New rank' })); });
        await type(/^Name/, 'Cadet', await shown('rank-form'));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create rank' })); });
        await flush(200);
        const said = screen.getByTestId('save-refusals');
        expect(said).toHaveTextContent('Rank “Cadet” not saved');
        expect(said).toHaveTextContent('You have reached the most ranks.');
        expect(ladder()).toBe('Alpha Bravo Charlie Delta Echo');
        expect(status()).toBe('1 change was not saved');
        await press('Reopen', said);
        expect(within(await shown('rank-form')).getByLabelText(/^Name/)).toHaveValue('Cadet');
        expect(screen.queryByTestId('save-refusals')).toBeNull();
    });
});

describe('nothing looks saved when it was not', () => {
    it('a refused rename: the ladder goes back, the words stay in the field, the reason beside it', async () => {
        await open('structure.ranks', '2');
        api.refuse['admin:update_rank'] = { words: 'Another rank has that name.', status: 400 };
        await type(/^Name/, 'Alpha', rail());
        await press('Save rank');
        expect(within(rail()).getByRole('heading', { name: 'Alpha' })).toBeInTheDocument();
        expect(status()).not.toBe('All changes saved');
        await flush(200);
        expect(within(rail()).getByRole('heading', { name: 'Bravo' })).toBeInTheDocument();
        expect(within(rail()).getByLabelText(/^Name/)).toHaveValue('Alpha');
        expect(within(rail()).getByTestId('save-refusals')).toHaveTextContent('Another rank has that name.');
        expect(status()).toBe('1 change was not saved');
    });

    it('closing the tab asks while a save is out, and not after', async () => {
        await open('structure.ranks', '1');
        const leave = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
        expect(leave()).toBe(false);
        await press('Move down');
        expect(leave()).toBe(true);
        await flush(2_000);
        expect(leave()).toBe(false);
    });

    it('leaving the page lets the saves go on: they are all there on the way back', async () => {
        await open('structure.ranks', '1');
        await press('Move down');
        await press('Move down');
        await act(async () => { nav.openConsole('structure.units', null); });
        await flush(2_000);
        expect(api.ranks.slice().sort((a, b) => a.sortOrder - b.sortOrder).map((r) => r.id)).toEqual([2, 3, 1, 4, 5]);
        await act(async () => { nav.openConsole('structure.ranks', '1'); });
        await flush(1_000);
        expect(ladder()).toBe('Bravo Charlie Alpha Delta Echo');
    });
});

describe('what was typed is kept', () => {
    it('a refused rename answered after another rank was opened: opened again, it has the words back', async () => {
        await open('structure.ranks', '2');
        api.refuse['admin:update_rank'] = { words: 'Another rank has that name.', status: 400 };
        await type(/^Name/, 'Alpha', rail());
        await press('Save rank');
        await act(async () => { nav.openConsole('structure.ranks', '3'); });
        await flush(200);
        await press('Reopen', screen.getByTestId('save-refusals'));
        await flush(200);
        expect(nav.consoleItem).toBe('2');
        expect(within(rail()).getByLabelText(/^Name/)).toHaveValue('Alpha');
        expect(within(rail()).getByTestId('save-refusals')).toHaveTextContent('Another rank has that name.');
    });

    it('back on the rank before its rename is refused: the words come back when the refusal does', async () => {
        await open('structure.ranks', '2');
        api.refuse['admin:update_rank'] = { words: 'Another rank has that name.', status: 400 };
        await type(/^Name/, 'Alpha', rail());
        await press('Save rank');
        await act(async () => { nav.openConsole('structure.ranks', '3'); });
        await act(async () => { nav.openConsole('structure.ranks', '2'); });
        await flush(200);
        expect(within(rail()).getByLabelText(/^Name/)).toHaveValue('Alpha');
        expect(within(rail()).getByTestId('save-refusals')).toHaveTextContent('Another rank has that name.');
    });

    it('a refused rename opened again over a name being typed on another rank asks first', async () => {
        await open('structure.ranks', '2');
        api.refuse['admin:update_rank'] = { words: 'Another rank has that name.', status: 400 };
        await type(/^Name/, 'Alpha', rail());
        await press('Save rank');
        await act(async () => { nav.openConsole('structure.ranks', '3'); });
        await flush(200);
        await type(/^Name/, 'Half typed', rail());
        const reopen = () => press('Reopen', screen.getByTestId('save-refusals'));
        await reopen();
        await answerDialog('Cancel');
        expect(within(rail()).getByLabelText(/^Name/)).toHaveValue('Half typed');
        await reopen();
        await answerDialog('Discard');
        expect(within(rail()).getByRole('heading', { name: 'Bravo' })).toBeInTheDocument();
        expect(within(rail()).getByLabelText(/^Name/)).toHaveValue('Alpha');
        // Nothing typed: it opens at once.
        await act(async () => { nav.openConsole('structure.ranks', '3'); });
        await flush(200);
        await reopen();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(within(rail()).getByLabelText(/^Name/)).toHaveValue('Alpha');
    });

    it('text discarded after a refusal does not come back', async () => {
        await open('structure.ranks', '2');
        api.refuse['admin:update_rank'] = { words: 'Another rank has that name.', status: 400 };
        await type(/^Name/, 'Alpha', rail());
        await press('Save rank');
        await flush(200);
        await press('Discard');
        expect(screen.queryByTestId('save-refusals')).toBeNull();
        await act(async () => { nav.openConsole('structure.ranks', '3'); });
        await act(async () => { nav.openConsole('structure.ranks', '2'); });
        await flush(200);
        expect(within(rail()).getByLabelText(/^Name/)).toHaveValue('Bravo');
    });

    it('a unit reopened while its rename is out, the rename then refused: the next save sends the name too', async () => {
        await open('structure.units', '1');
        const edit = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Edit details' })); }); return shown('unit-form'); };
        const save = async () => { await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Save/ })); }); };
        api.refuse['admin:update_unit'] = { words: 'No.', status: 400 };
        await type(/^Name/, 'High Command', await edit());
        await save();
        const form = await edit();
        await flush(200);
        api.refuse = {};
        await type(/^Motto/, 'Onward', form);
        await save();
        await flush(200);
        expect(api.calls.filter((c) => c.n === 'write admin:update_unit').at(-1)?.p).toMatchObject({ name: 'High Command', motto: 'Onward' });
    });

    it('an open position whose list changed meanwhile and could not be read again never says it was', async () => {
        await open('structure.positions', '3');
        const editor = await shown('position-editor');
        api.refuse['admin:update_position'] = { words: 'Changed.', status: 409, code: 'STALE_LIST' };
        api.chartDown = true;
        await type(/^Name/, 'Pilot', editor);
        await act(async () => { fireEvent.click(within(editor).getByRole('button', { name: /^Save/ })); });
        await flush(3_000);
        expect(editor).toHaveTextContent('couldn’t be reloaded');
        expect(editor).not.toHaveTextContent('so they were read again');
    });

    it('a position edited, left and opened again before its refusal: the page says why, and the words are back', async () => {
        await open('structure.positions', '3');
        const editor = () => screen.getByTestId('position-editor');
        await shown('position-editor');
        api.refuse['admin:update_position'] = { words: 'Another position has that name.', status: 400 };
        await type(/^Name/, 'Pilot', editor());
        await act(async () => { fireEvent.click(within(editor()).getByRole('button', { name: /^Save/ })); });
        await act(async () => { nav.openConsole('structure.positions', '4'); });
        await act(async () => { nav.openConsole('structure.positions', '3'); });
        await flush(200);
        expect(within(editor()).getByLabelText(/^Name/)).toHaveValue('Pilot');
        expect(within(editor()).getByTestId('save-refusals')).toHaveTextContent('Another position has that name.');
    });

    it('a re-read that fails leaves the form, and the page says it could not be read again', async () => {
        await open('structure.units', '1');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New unit' })); });
        const form = await shown('unit-form');
        await type(/^Name/, 'Wing', form);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create and add another' })); });
        await type(/^Name/, 'Team', form);
        api.chartDown = true;
        await flush(3_000);
        expect(within(screen.getByTestId('unit-form')).getByLabelText(/^Name/)).toHaveValue('Team');
        const stale = screen.getByTestId('chart-stale');
        expect(screen.getByTestId('unit-tree')).toHaveTextContent('Wing');
        api.chartDown = false;
        await act(async () => { fireEvent.click(within(stale).getByText('Try again')); });
        await flush(300);
        expect(screen.queryByTestId('chart-stale')).toBeNull();
        expect(within(screen.getByTestId('unit-form')).getByLabelText(/^Name/)).toHaveValue('Team');
    });
});

describe('units', () => {
    it('a unit and one under it, made at once: the second waits for the first’s id', async () => {
        await open('structure.units', '1');
        const make = async (name: string, under: string) => {
            await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New unit' })); });
            const form = await shown('unit-form');
            await type(/^Name/, name, form);
            const parent = within(form).getByRole('option', { name: new RegExp(`${under}$`) }) as HTMLOptionElement;
            await act(async () => { fireEvent.change(parent.closest('select') as HTMLSelectElement, { target: { value: parent.value } }); });
            await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create unit' })); });
            await flush(10);
        };
        await make('Wing', 'Command');
        await make('Team', 'Wing');
        await flush(8_000);
        const made = api.calls.filter((c) => c.n === 'write admin:add_unit').map((c) => c.p as Json);
        expect(made).toMatchObject([{ name: 'Wing', parentUnitId: 1 }, { name: 'Team', parentUnitId: 41 }]);
        expect(asked()).toMatchObject({ 'write admin:add_unit': 2, 'read structure': 1, 'read main': 1 });
        expect(screen.queryByTestId('save-refusals')).toBeNull();
        expect(nav.consoleItem).toBe('42');
    });
});

/** Another admin's change, landed on the server and signalled. */
const theirs = async (change: () => void) => { change(); await act(async () => { api.fire?.('reference_update', {}); }); };
const writes = (action: string) => api.calls.filter((c) => c.n === `write ${action}`).map((c) => c.p as Json);
const button = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
const answerDialog = async (name: string) => { await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name })); }); await flush(10); };

describe('two admins at once', () => {
    it('a move made on a ladder another admin has reordered since is refused, and theirs stands', async () => {
        await open('structure.ranks', '1');
        await press('Move down');
        await flush(150);
        await theirs(() => { api.ranks = api.ranks.map((r) => ({ ...r, sortOrder: (6 - r.id) * 10 })); });
        await flush(200);
        // The run's re-read is still owed: the page draws the old ladder.
        expect(ladder()).toBe('Bravo Alpha Charlie Delta Echo');
        await press('Move down');
        await flush(3_000);
        expect(ladder()).toBe('Echo Delta Charlie Bravo Alpha');
        expect(screen.getByTestId('save-refusals')).toHaveTextContent('The order was changed by someone else and has been reloaded. Try again.Dismiss');
        expect(api.ranks.map((r) => r.sortOrder)).toEqual([50, 40, 30, 20, 10]);
    });

    it('a unit form opened again before the re-read of its own rename sends only what was typed in it', async () => {
        await open('structure.units', '1');
        const save = async () => { await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Save/ })); }); };
        await button('Edit details');
        await type(/^Name/, 'High Command', await shown('unit-form'));
        await save();
        await flush(200);
        await button('Edit details');
        const form = await shown('unit-form');
        expect(within(form).getByLabelText(/^Name/)).toHaveValue('High Command');
        await flush(8_000);
        await theirs(() => { api.units = api.units.map((u) => ({ ...u, name: 'Theirs' })); });
        await flush(8_000);
        await type(/^Motto/, 'Onward', form);
        await save();
        await flush(200);
        expect(writes('admin:update_unit')).toEqual([{ id: 1, name: 'High Command' }, { id: 1, motto: 'Onward' }]);
        expect(api.units[0].name).toBe('Theirs');
    });

    it('a unit deleted elsewhere while its form is open: the save says so and the form keeps what was typed', async () => {
        await open('structure.units', '1');
        await button('Edit details');
        const form = await shown('unit-form');
        await type(/^Motto/, 'Onward', form);
        await theirs(() => { api.units = [{ id: 2, name: 'Wing', sortOrder: 10, parentUnitId: null }]; });
        await flush(8_000);
        await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Save/ })); });
        await flush(200);
        expect(within(screen.getByTestId('unit-form')).getByRole('alert')).toHaveTextContent('Not saved: unit not found.');
        expect(within(screen.getByTestId('unit-form')).getByLabelText(/^Motto/)).toHaveValue('Onward');
        expect(writes('admin:update_unit')).toEqual([]);
    });

    it('a unit whose own add is refused while its form is open: the same', async () => {
        await open('structure.units', '1');
        api.refuse['admin:add_unit'] = { words: 'No more units.', status: 400 };
        await button('New unit');
        await type(/^Name/, 'Wing', await shown('unit-form'));
        await button('Create unit');
        await button('Edit details');
        const form = await shown('unit-form');
        await type(/^Motto/, 'Onward', form);
        await flush(300);
        await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Save/ })); });
        expect(within(screen.getByTestId('unit-form')).getByRole('alert')).toHaveTextContent('Not saved: unit not found.');
        expect(within(screen.getByTestId('unit-form')).getByLabelText(/^Motto/)).toHaveValue('Onward');
    });

    it('requirements refused as stale after the editor closed: opened again it shows the list as it is, and the next save goes', async () => {
        await open('structure.positions', '3');
        const editor = () => screen.getByTestId('position-editor');
        const add = async (name: string) => {
            await act(async () => { fireEvent.click(within(editor()).getByRole('button', { name: 'Add' })); });
            await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name })); });
        };
        const save = async () => { await act(async () => { fireEvent.click(within(editor()).getByRole('button', { name: /^Save/ })); }); };
        await shown('position-editor');
        await add('CertOne');
        await type(/^Description/, 'typed', editor());
        api.positions = api.positions.map((p) => (p.id === 3 ? { ...p, requirements: [{ kind: 'certification', certificationId: 2 }] } : p));
        await save();
        await act(async () => { nav.openConsole('structure.positions', '4'); });
        await flush(3_000);
        expect(screen.getByTestId('save-refusals')).toHaveTextContent('The requirements of Medic were changed by someone else and have been reloaded. Review and save again.ReopenDismiss');
        await press('Reopen', screen.getByTestId('save-refusals'));
        await flush(200);
        const list = within(editor()).getByTestId('position-requirements');
        expect(list).toHaveTextContent('CertTwo');
        expect(list).not.toHaveTextContent('CertOne');
        expect(within(editor()).getByLabelText(/^Description/)).toHaveValue('typed');
        await add('CertOne');
        await save();
        await flush(3_000);
        expect(api.positions[0]).toMatchObject({ description: 'typed', requirements: [{ certificationId: 2 }, { certificationId: 1 }] });
        expect(screen.queryByTestId('save-refusals')).toBeNull();
        expect(status()).toBe('All changes saved');
    });
});

describe('the open editor stays where it is', () => {
    it.each([['with a search the new name does not match', 'Med'], ['with none', '']])('a saved position closes, %s', async (_how, search) => {
        await open('structure.positions', '3');
        await shown('position-editor');
        await act(async () => { fireEvent.change(screen.getByLabelText('Search positions'), { target: { value: search } }); });
        await flush(500);
        await type(/^Name/, 'Surgeon', screen.getByTestId('position-editor'));
        const editor = screen.getByTestId('position-editor');
        await act(async () => { fireEvent.click(within(editor).getByRole('button', { name: /^Save/ })); });
        await flush(20);
        expect(screen.getByTestId('position-editor')).toBe(editor);
        expect(screen.queryByTestId('position-editor-above')).toBeNull();
        await flush(8_000);
        expect(nav.consoleItem).toBeNull();
        expect(screen.queryByTestId('position-editor')).toBeNull();
        expect(api.positions[0].name).toBe('Surgeon');
    });

    it('a position whose delete is refused keeps what was typed; one deleted closes', async () => {
        await open('structure.positions', '3');
        const editor = await shown('position-editor');
        await type(/^Description/, 'typed', editor);
        api.refuse['admin:delete_position'] = { words: 'In use.', status: 409, code: 'POSITION_IN_USE' };
        const remove = async () => {
            await act(async () => { fireEvent.click(within(screen.getByTestId('position-delete')).getByRole('button')); });
            await answerDialog('Delete');
        };
        await remove();
        expect(within(screen.getByTestId('position-delete')).getByRole('button')).toHaveAttribute('aria-busy', 'true');
        await flush(3_000);
        expect(within(screen.getByTestId('position-editor')).getByLabelText(/^Description/)).toHaveValue('typed');
        expect(within(screen.getByTestId('position-delete')).getByRole('alert')).toHaveTextContent('In use.');
        api.refuse = {};
        await remove();
        await flush(3_000);
        expect(screen.queryByTestId('position-editor')).toBeNull();
        expect(nav.consoleItem).toBeNull();
        expect(api.positions.map((p) => p.id)).toEqual([4]);
    });

    it.each([['chosen', '2', 'Bravo'], ['open by default', null, 'Alpha']])('a rank (%s) whose delete is refused keeps what was typed; one deleted closes', async (_how, item, name) => {
        await open('structure.ranks', item);
        await type(/^Name/, 'typed', rail());
        api.refuse['admin:delete_rank'] = { words: 'In use.', status: 409, code: 'RANK_IN_USE' };
        const remove = async () => { await press(`Delete ${name}`); await answerDialog('Delete'); };
        await remove();
        // It has left the ladder; its rail stays.
        expect(ladder()).not.toContain(name);
        expect(within(rail()).getByRole('heading', { name })).toBeInTheDocument();
        await flush(3_000);
        expect(ladder()).toContain(name);
        expect(within(rail()).getByLabelText(/^Name/)).toHaveValue('typed');
        expect(within(rail()).getByTestId('rank-delete')).toHaveTextContent('In use.');
        api.refuse = {};
        await remove();
        await flush(3_000);
        expect(api.ranks.map((r) => r.name)).not.toContain(name);
        expect(nav.consoleItem).toBeNull();
        expect(within(rail()).queryByRole('heading', { name })).toBeNull();
    });
});

describe('a new position being typed is never dropped without asking', () => {
    const editor = () => screen.getByTestId('position-editor');
    const start = async () => {
        await open('structure.positions', null);
        api.refuse['admin:create_position'] = { words: 'The name is taken.', status: 400 };
        await button('New position');
        await type(/^Name/, 'First', await shown('position-editor'));
        await button('Create and add another');
        await type(/^Name/, 'Second half typed', editor());
        await flush(300);
    };
    const reopen = () => press('Reopen', screen.getAllByTestId('save-refusals')[0]);

    it('a refused one opened again asks first: no leaves everything, yes opens it', async () => {
        await start();
        await reopen();
        await answerDialog('Cancel');
        expect(within(editor()).getByLabelText(/^Name/)).toHaveValue('Second half typed');
        expect(screen.getAllByTestId('save-refusals')[0]).toHaveTextContent('The name is taken.');
        await reopen();
        await answerDialog('Discard');
        expect(within(editor()).getByLabelText(/^Name/)).toHaveValue('First');
        expect(screen.queryByTestId('save-refusals')).toBeNull();
        // New position takes its place the same way.
        await button('New position');
        await answerDialog('Cancel');
        expect(within(editor()).getByLabelText(/^Name/)).toHaveValue('First');
        await button('New position');
        await answerDialog('Discard');
        expect(within(editor()).getByLabelText(/^Name/)).toHaveValue('');
        // Pressed again over an empty one, or one just begun, it is already open.
        await type(/^Name/, 'Third', editor());
        await button('New position');
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(within(editor()).getByLabelText(/^Name/)).toHaveValue('Third');
    });
});
