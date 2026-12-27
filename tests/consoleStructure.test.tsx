import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, cleanup, act } from '@testing-library/react';
import {
    CANVAS_BUNDLE, CANVAS_NOW, CANVAS_POSITIONS, CANVAS_RANKS, CANVAS_UNITS, OWNER_PERMISSIONS, canvasHome, canvasPositionPreview, canvasRankReads,
    canvasStructure, canvasUnitReads, pageMeta,
} from './fixtures/consoleCanvasOrg';
import type { ConsolePageId } from '../lib/adminConsole/pages';
import type { LimitingMarker, StructurePositionRow, StructureSubset } from '../types';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// 2e), driven through the REAL AdminPanelView, its frame and the Structure pages, with the real
// NavigationProvider; the console's reads and writes answered from the canvas org. Pinned here.
//   - 2a: seven rows, a page the viewer cannot open is not listed, Government reads Off (never locked) and goes to
//     Modules, faults tinted and facts quiet, a failed read says so with no figure;
//   - 2b / 2c: every move by keyboard is the SAME call with the SAME order as the drag and the buttons, a
//     STALE_LIST re-reads and says so, a blocked delete is stated with its count and the way out before the
//     click.
//   - 2b: what reads a unit is GENERATED from the server's readers (a reader the page never heard of still shows);
//   - 2d: the bar's consequence is the server's preview, worded as advice, the save sends the requirement list it
//     loaded (baseRequirements) and says a 409 STALE_LIST in words; "In HR" only when the server sends it; the page
//     works with the HR module off.
//   - 2e: holders and reports per level only as the server sends them, markers say whether they block sharing;
//   - controls on another page's permission are hidden without it, never greyed.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    roleId: 4,
    features: {} as Record<string, unknown>,
    govOn: false,
    reads: new Map<string, () => unknown>(),
    readLog: [] as string[],
    rpc: vi.fn<(action: string, payload?: unknown) => Promise<unknown>>(),
    refreshMainState: vi.fn(async () => undefined),
    addToast: vi.fn(),
    confirm: vi.fn(async (_o?: unknown) => true),
    bundle: {} as Record<string, unknown>,
    formatDate: Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC' } }),
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            const key = decodeURIComponent(q);
            h.readLog.push(key);
            const answer = h.reads.get(key) ?? h.reads.get(key.split('&')[0]);
            if (!answer) throw new Error(`no read for ${key}`);
            return answer();
        },
    },
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 7, name: 'Jim Halloran', roleId: h.roleId, permissions: [...h.perms], timezone: 'UTC' },
        hasPermission: (p: string) => h.perms.has(p),
    }),
    useFormatDate: () => h.formatDate,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        orgMeta: { features: h.features, memberCount: 412, memberLimit: 500, clientRoleId: 1 },
        governmentsFeatureConfig: { enabled: h.govOn },
        rpcAction: h.rpc,
        refreshMainState: h.refreshMainState,
        refreshWiki: vi.fn(async () => undefined),
        radioChannels: [],
        isFetching: {},
    }),
}));
// The Government page reads the bundle beside its strict read (and asks for it as it opens).
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({
        governmentsFeatureConfig: { enabled: h.govOn }, governmentConfig: null, governmentBranches: [], governmentPositions: [],
        refreshGovernment: async () => undefined,
    }),
}));
vi.mock('../contexts/MembersContext', () => ({
    // The provider's own door for a structure write: the same RPC, resolved at its answer (contexts/MembersContext.tsx).
    useMembers: () => ({ ...h.bundle, sendStructure: (action: string, payload?: unknown) => h.rpc(action, payload) }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({
        brandingConfig: { name: 'Jim’s Rescue', iconUrl: '', dutyTimeoutMinutes: 30 },
        discordConfig: {}, radioConfig: {}, aiConfig: {}, publicPageConfig: {}, themeConfig: {}, starCommsConfig: { configured: false },
        updateOrgFeatures: vi.fn(async () => undefined), updateBrandingConfig: vi.fn(async () => undefined),
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({
        openIssueEamModal: vi.fn(),
        openAdjustReputationModal: vi.fn(), openReputationHistoryModal: vi.fn(),
    }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperationsConfig: () => ({ debriefLockDays: 14 }) }));

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const { structureSaves } = await import('../components/views/admin/console/structure/structureSaves');
const AdminPanelView = (await import('../components/views/admin/AdminPanelView')).default;
// THE FLAKE ("7 units" not found under a full parallel suite, passing alone). The console loads each area's pages on
// first open (a preloadable over a dynamic import, console/registry), so the FIRST test to open one paid, inside its 1 s
// findBy window, for transforming that whole area and for the first render of the real AdminPanelView and its frame:
// measured 467 ms with one other file beside it, against ~230 ms for the same test warm, and well past 1 s once every
// worker is busy. Two steps make it deterministic without touching an assertion or a timeout:
//   1. the areas these tests open are imported here, once, before any test (no transform inside a findBy window);
//   2. beforeAll below renders the index once, with a hook-sized timeout, so the first-render cost is paid there.
await Promise.all([
    import('../components/views/admin/console/registry/structure'),
    import('../components/views/admin/console/registry/people'),
    import('../components/views/admin/console/modules/ModulesPage'),
    import('../components/views/admin/console/home/HomePage'),
]);

function Console({ page, item = null }: { page: ConsolePageId; item?: string | null }) {
    return (
        <NavigationProvider>
            <Open page={page} item={item} />
            <AdminPanelView />
            <Probe />
        </NavigationProvider>
    );
}
function Open({ page, item }: { page: ConsolePageId; item: string | null }) {
    const { openConsole } = useNavigation();
    useEffect(() => { openConsole(page, item); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- open once
    return null;
}
function Probe() {
    const { consolePage, consoleItem } = useNavigation();
    return <span data-testid="where">{`${consolePage}:${consoleItem ?? ''}`}</span>;
}
const where = () => screen.getByTestId('where').textContent;

const OWNER = [...OWNER_PERMISSIONS, 'admin:user:update'];
const setReads = (over: Record<string, () => unknown> = {}) => {
    h.reads = new Map(Object.entries({
        console_home: () => canvasHome(),
        console_page_meta: () => pageMeta('structure.units', 'admin:config:units'),
        structure: () => canvasStructure(),
        // The owner's office-grant switch (Office permissions's figure on the index).
        office_grant_policy: () => ({ grantsEnabled: false, released: [], baseVersion: 'ogp1:none', governmentOn: false }),
        'structure&reads=unit:2': () => canvasUnitReads(2),
        'structure&reads=unit:1': () => canvasUnitReads(1),
        'structure&reads=unit:7': () => canvasUnitReads(7),
        'structure&reads=rank:4': () => canvasRankReads(4),
        'structure&reads=rank:8': () => canvasRankReads(8),
        'structure&reads=rank:1': () => canvasRankReads(1),
        ...over,
    }));
};
const refusal = (message: string, code: string) => Object.assign(new Error(`${message} (ref: r-1)`), { code, status: 409 });

function arrange() {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(CANVAS_NOW);
    h.perms = new Set(OWNER);
    h.roleId = 4;
    h.features = { hr: { enabled: true }, intel: { enabled: true } };
    h.govOn = false;
    h.readLog = [];
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({});
    h.refreshMainState.mockClear();
    h.addToast.mockReset();
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
    h.bundle = { ...CANVAS_BUNDLE, allUsers: CANVAS_BUNDLE.members };
    setReads();
    window.history.replaceState({}, '', '/');
}
// The warm-up (the flake's step 2): the first render of the real console, paid once here with a hook-sized wait, never
// inside a test's findBy window. Every test then starts from a fresh arrange() and a fresh render, as before.
beforeAll(async () => {
    arrange();
    render(<Console page="structure" />);
    await screen.findByText('7 units', undefined, { timeout: 60_000 });
    cleanup();
    vi.useRealTimers();
}, timeBudget(90_000));
beforeEach(arrange);
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    // One queue a tab: each test starts with a clean one.
    structureSaves.reset();
});

const rpcCalls = (action: string) => h.rpc.mock.calls.filter(([a]) => a === action).map(([, p]) => p);
/**
 * A drag event as the browser sends it: jsdom has no DragEvent, so testing-library's fireEvent drops clientY. A
 * MouseEvent of the drag type carries it, with the dataTransfer the handlers write to.
 */
const drag = (el: Element, type: 'dragstart' | 'dragover' | 'drop', clientY = 0) => {
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
    Object.defineProperty(ev, 'dataTransfer', { value: { effectAllowed: '', dropEffect: '', setData: () => undefined } });
    el.dispatchEvent(ev);
};
/** Let a write's chain (the call, the re-read, the busy flag) settle before the next move. */
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 25)); });
/** The run's one re-read has landed: this server answers the same chart always, so the row is back where it was. */
const settled = () => waitFor(() => expect(structureSaves.get()).toMatchObject({ entries: [], held: false }), { timeout: timeBudget(5000) });

// ─── 2a · the index ──────────────────────────────────────────────────────────────────────────────────────────────

describe('2a — the Structure index', () => {
    const rows = () => Array.from(document.querySelectorAll('[data-index-row]')).map((r) => r.getAttribute('data-index-row'));

    it('the owner: a row for each of the area’s pages they open (its tabs), faults tinted and facts quiet', async () => {
        render(<Console page="structure" />);
        await screen.findByText('7 units');
        // Government is off in this org: its page is hidden, never a greyed row. Permission sets are People's. The owner's
        // office-grant switch stays reachable while Government is off, with its figure.
        expect(rows()).toEqual(['units', 'ranks', 'positions', 'classification', 'credentials', 'office_grants']);
        expect(document.querySelector('[data-index-row="office_grants"] [data-row-figure]')).toHaveTextContent('Off');
        expect(screen.queryByText(/you hold/)).toBeNull();
        // A fault carries the warn tint; a fact sits quiet.
        expect(screen.getByText('3 people unassigned').className).toContain('text-warn');
        expect(screen.getByText('412 holders').className).toContain('text-faint');
        expect(screen.getByText('1 never filled').className).toContain('text-warn');
        // No designer chip, no expiry the data cannot say.
        expect(screen.queryByText(/stays here/i)).toBeNull();
        expect(screen.queryByText(/expiring/i)).toBeNull();
        // The rows are the area's tabs, in the same order.
        const tabs = screen.getByRole('navigation', { name: 'Structure' });
        expect(within(tabs).getAllByRole('link').map((l) => l.textContent?.replace(/\s+/g, ' ').trim()))
            .toEqual(['Overview', 'Units', 'Ranks', 'Positions', 'Classification & vetting', 'Credentials', 'Office permissions']);
    });

    it('Government: absent while its module is off (no greyed row, no Off); on, its row opens Government', async () => {
        render(<Console page="structure" />);
        await screen.findByText('7 units');
        expect(document.querySelector('[data-index-row="government"]')).toBeNull();
        // No row says Government is Off (Office permissions's own figure is its switch, not the module).
        expect(Array.from(document.querySelectorAll('[data-index-row]')).filter((r) => r.getAttribute('data-index-row') !== 'office_grants' && /\bOff\b/.test(r.textContent ?? ''))).toEqual([]);
        cleanup();
        h.govOn = true;
        render(<Console page="structure" />);
        await screen.findByText('7 units');
        const on = document.querySelector('[data-index-row="government"]') as HTMLElement;
        fireEvent.click(within(on).getByRole('button'));
        await waitFor(() => expect(where()).toBe('structure.government:'));
    });

    it('a page the viewer cannot open is not listed (hidden, never greyed)', async () => {
        h.perms = new Set(['admin:config:ranks']);
        render(<Console page="structure" />);
        await screen.findByText('9 ranks');
        expect(rows()).toEqual(['ranks']);
        expect(screen.queryByText(/permission sets/i)).toBeNull();
        expect(screen.queryByText('Government')).toBeNull();
    });

    it('Permission sets are People’s: never a Structure row, even for their holder', async () => {
        render(<Console page="structure" />);
        await screen.findByText('7 units');
        expect(document.querySelector('[data-index-row="sets"]')).toBeNull();
        expect(within(screen.getByTestId('structure-index')).queryByText(/permission sets/i)).toBeNull();
    });

    it('a viewer who opens no page that reads the org chart reads nothing (minimal hydration)', async () => {
        h.perms = new Set(['admin:config:certifications']);
        render(<Console page="structure" />);
        await screen.findByText('41 items');
        expect(h.readLog).not.toContain('structure');
    });

    it('A failed read says so once, with Try again, and draws no figure', async () => {
        setReads({ structure: () => { throw new Error('down'); } });
        render(<Console page="structure" />);
        expect(await screen.findByText(/Couldn.t load this/)).toBeInTheDocument();
        expect(screen.queryByText(/\d+ units/)).toBeNull();
        expect(screen.queryByText(/\b0 /)).toBeNull();
        setReads();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByText('7 units')).toBeInTheDocument();
    });
});

// ─── 2b · units ──────────────────────────────────────────────────────────────────────────────────────────────────

const tree = () => screen.getByTestId('unit-tree');
const treeRow = (name: string) => within(tree()).getByText(name, { selector: 'span' }).closest('li') as HTMLElement;
const unitPane = () => screen.getByTestId('unit-pane');

describe('2b — Units', () => {
    it('the tree and the pane: the unit in the address is open, Unassigned sits in the tree as not a real unit', async () => {
        render(<Console page="structure.units" item="2" />);
        await waitFor(() => expect(within(unitPane()).getByRole('heading', { name: 'Rescue 3' })).toBeInTheDocument());
        expect(within(screen.getByTestId('unassigned-row')).getByText('3 members')).toBeInTheDocument();
        expect(within(unitPane()).getByText('under Command · order 20')).toBeInTheDocument();
        fireEvent.click(within(treeRow('Flight Ops')).getByRole('button', { name: /Flight Ops/ }));
        await waitFor(() => expect(where()).toBe('structure.units:3'));
    });

    it('Move down, ⌥↓ on the row and a drag onto the next sibling\'s lower half are ONE call with ONE order', async () => {
        render(<Console page="structure.units" item="2" />);
        await waitFor(() => expect(within(unitPane()).getByRole('heading', { name: 'Rescue 3' })).toBeInTheDocument());
        // Command's children in order: Rescue 3, Flight Ops, Salvage, Dispatch, Training.
        const expected = { ids: [3, 2, 4, 5, 6], baseIds: [2, 3, 4, 5, 6], parentId: 1 };
        await act(async () => { fireEvent.click(within(unitPane()).getByRole('button', { name: 'Move down' })); });
        await waitFor(() => expect(rpcCalls('admin:reorder_units')).toHaveLength(1));
        expect(rpcCalls('admin:reorder_units')[0]).toEqual(expected);
        await settled();

        await act(async () => { fireEvent.keyDown(within(treeRow('Rescue 3')).getByRole('button', { name: /Rescue 3/ }), { key: 'ArrowDown', altKey: true }); });
        await waitFor(() => expect(rpcCalls('admin:reorder_units')).toHaveLength(2));
        expect(rpcCalls('admin:reorder_units')[1]).toEqual(expected);
        await settled();

        const handle = within(treeRow('Rescue 3')).getByTestId('unit-drag-handle');
        const target = treeRow('Flight Ops');
        vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ top: 100, height: 40, bottom: 140, left: 0, right: 300, width: 300, x: 0, y: 100, toJSON: () => ({}) });
        act(() => { drag(handle, 'dragstart'); });
        act(() => { drag(target, 'dragover', 135); });
        await act(async () => { drag(target, 'drop', 135); });
        await waitFor(() => expect(rpcCalls('admin:reorder_units')).toHaveLength(3));
        expect(rpcCalls('admin:reorder_units')[2]).toEqual(expected);
    });

    it('a drag onto a unit\'s middle nests it there — the same write as Move under', async () => {
        render(<Console page="structure.units" item="7" />);
        await waitFor(() => expect(within(unitPane()).getByRole('heading', { name: 'Reserve' })).toBeInTheDocument());
        const handle = within(treeRow('Reserve')).getByTestId('unit-drag-handle');
        const target = treeRow('Command');
        vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ top: 0, height: 40, bottom: 40, left: 0, right: 300, width: 300, x: 0, y: 0, toJSON: () => ({}) });
        act(() => { drag(handle, 'dragstart'); });
        act(() => { drag(target, 'dragover', 20); });
        await act(async () => { drag(target, 'drop', 20); });
        await waitFor(() => expect(rpcCalls('admin:update_unit')).toHaveLength(1));
        // Last under Command (its children run to order 60).
        expect(rpcCalls('admin:update_unit')[0]).toEqual({ id: 7, parentUnitId: 1, sortOrder: 70 });
        await settled();

        await act(async () => { fireEvent.click(within(unitPane()).getByRole('button', { name: /Move under/ })); });
        await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /Command/ })); });
        await waitFor(() => expect(rpcCalls('admin:update_unit')).toHaveLength(2));
        expect(rpcCalls('admin:update_unit')[1]).toEqual({ id: 7, parentUnitId: 1, sortOrder: 70 });
    });

    it('a 409 STALE_LIST reads the tree again and says so', async () => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'admin:reorder_units') throw refusal('The order changed while you were moving it. Reload and try again.', 'STALE_LIST');
            return {};
        });
        render(<Console page="structure.units" item="2" />);
        await waitFor(() => expect(within(unitPane()).getByRole('heading', { name: 'Rescue 3' })).toBeInTheDocument());
        const before = h.readLog.filter((q) => q === 'structure').length;
        await act(async () => { fireEvent.click(within(unitPane()).getByRole('button', { name: 'Move down' })); });
        expect(await screen.findByText(/The order was changed by someone else and has been reloaded/)).toBeInTheDocument();
        expect(h.readLog.filter((q) => q === 'structure').length).toBeGreaterThan(before);
    });

    it('a blocked delete is stated with its count and the way out, before the click, with no Delete button', async () => {
        render(<Console page="structure.units" item="2" />);
        const blocked = await screen.findByTestId('unit-delete-blocked');
        expect(blocked).toHaveTextContent('Delete is blocked while 28 members are posted here. Move the people first.');
        // What survives is said.
        expect(blocked).toHaveTextContent('kept but unlinked');
        expect(blocked).toHaveTextContent('34 unit posts');
        expect(within(blocked).queryByRole('button', { name: /delete/i })).toBeNull();
    });

    // A unit an order in force or a draft order names is blocked in plain words, with the way out that works for an
    // order (never "move them", never a count that reads wrong).
    it('a unit an order names: the count in words and the order\'s way out', async () => {
        const reads = canvasUnitReads(2);
        for (const r of reads.readers) if (r.effect === 'blocks') r.count = 0;
        reads.readers.push({ table: 'government_order_scopes', column: 'unit_id', effect: 'blocks', words: 'orders in force or in draft that name it', count: 1 });
        setReads({ 'structure&reads=unit:2': () => reads });
        render(<Console page="structure.units" item="2" />);
        const blocked = await screen.findByTestId('unit-delete-blocked');
        expect(blocked).toHaveTextContent('Delete is blocked while 1 order in force or in draft names it. Revoke or edit the orders that name it first.');
    });

    it('members and orders together: both, and both ways out', async () => {
        const reads = canvasUnitReads(2);
        reads.readers.find((r) => r.table === 'units')!.count = 0;
        reads.readers.find((r) => r.table === 'users')!.count = 3;
        reads.readers.push({ table: 'government_order_scopes', column: 'unit_id', effect: 'blocks', words: 'orders in force or in draft that name it', count: 2 });
        setReads({ 'structure&reads=unit:2': () => reads });
        render(<Console page="structure.units" item="2" />);
        const blocked = await screen.findByTestId('unit-delete-blocked');
        expect(blocked).toHaveTextContent('Delete is blocked while 3 members are posted here and 2 orders in force or in draft name it. Move the people and revoke or edit the orders that name it first.');
    });

    it('a free unit offers its delete; a refusal (409 UNIT_IN_USE) is said where the delete is, in the server\'s words', async () => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'admin:delete_unit') throw refusal('Reserve can\'t be deleted while 1 member is posted here. Move them first.', 'UNIT_IN_USE');
            return {};
        });
        render(<Console page="structure.units" item="7" />);
        const box = await screen.findByTestId('unit-delete');
        await act(async () => { fireEvent.click(within(box).getByRole('button', { name: 'Delete Reserve' })); });
        await waitFor(() => expect(rpcCalls('admin:delete_unit')).toEqual([{ unitId: 7 }]));
        expect(await within(screen.getByTestId('unit-delete')).findByRole('alert')).toHaveTextContent('Reserve can\'t be deleted while 1 member is posted here. Move them first.');
        expect(screen.getByTestId('unit-delete')).not.toHaveTextContent('ref:');
    });

    it('What reads a unit is the server\'s list — a reader this page has never heard of still shows, in its own words', async () => {
        const reads = canvasUnitReads(2);
        reads.readers.push({ table: 'future_table', column: 'unit_id', effect: 'unlink', words: 'drill schedules', count: 5 });
        setReads({ 'structure&reads=unit:2': () => reads });
        render(<Console page="structure.units" item="2" />);
        const panel = await screen.findByTestId('readers-panel');
        const future = panel.querySelector('[data-reader="future_table.unit_id"]') as HTMLElement;
        expect(future).toHaveTextContent('Drill schedules5');
        expect(future).toHaveTextContent('Drill schedules5Kept, unlinked');
        expect(panel.querySelector('[data-reader="users.unit_id"]')).toHaveTextContent('Member postings28');
        expect(within(panel).getByText('10 items')).toBeInTheDocument();
    });

    it('a member posted here wears the insignia beside their rank', async () => {
        const icon = 'https://cdn.example.org/lt.webp';
        const members = CANVAS_BUNDLE.members.map((m) => (m.rank?.id === 4 ? { ...m, rank: { ...m.rank, iconUrl: icon } } : m));
        h.bundle = { ...CANVAS_BUNDLE, members, allUsers: members };
        render(<Console page="structure.units" item="2" />);
        const list = await screen.findByTestId('unit-members');
        const worn = [...list.querySelectorAll('[data-rank-insignia] img')];
        expect(worn.length).toBeGreaterThan(0);
        for (const img of worn) { expect(img).toHaveAttribute('src', icon); expect(img.closest('li')).toHaveTextContent('Lieutenant'); }
    });

    it('a member with no unit wears it too, in the Unassigned pane', async () => {
        const icon = 'https://cdn.example.org/lt.webp';
        const members = CANVAS_BUNDLE.members.map((m) => (!m.unit ? { ...m, rank: { id: 4, name: 'Lieutenant', sortOrder: 40, iconUrl: icon } } : m));
        h.bundle = { ...CANVAS_BUNDLE, members, allUsers: members };
        render(<Console page="structure.units" item="2" />);
        fireEvent.click(await screen.findByTestId('unassigned-row'));
        const worn = [...(await screen.findByTestId('unassigned-pane')).querySelectorAll('li [data-rank-insignia] img')];
        expect(worn.length).toBeGreaterThan(0);
        for (const img of worn) expect(img).toHaveAttribute('src', icon);
    });

    it('the roster link and "Move members here" ride their own permissions — hidden without them, never greyed', async () => {
        render(<Console page="structure.units" item="2" />);
        await screen.findByTestId('unit-members');
        expect(within(unitPane()).getByRole('button', { name: 'Open in roster' })).toBeInTheDocument();
        expect(within(unitPane()).getByRole('button', { name: 'Move members here' })).toBeInTheDocument();
        cleanup();
        h.perms = new Set(['admin:config:units']);
        render(<Console page="structure.units" item="2" />);
        await screen.findByTestId('unit-members');
        expect(within(unitPane()).queryByRole('button', { name: 'Open in roster' })).toBeNull();
        expect(within(unitPane()).queryByRole('button', { name: 'Move members here' })).toBeNull();
    });

    it('"Move members here" posts the chosen members through the roster\'s bulk move', async () => {
        h.rpc.mockImplementation(async (action: string) => (action === 'admin:bulk_assign_unit' ? { updated: 1, total: 1, skipped: 0 } : {}));
        render(<Console page="structure.units" item="2" />);
        await screen.findByTestId('unit-members');
        fireEvent.click(within(unitPane()).getByRole('button', { name: 'Move members here' }));
        const dialog = await screen.findByTestId('move-members');
        fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Move Ana Okonkwo' }));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Move 1' })); });
        await waitFor(() => expect(rpcCalls('admin:bulk_assign_unit')).toEqual([{ targetUserIds: [109], unitId: 2 }]));
        expect(await screen.findByText(/1 member is posted to Rescue 3/)).toBeInTheDocument();
    });

    it('Edit details sends only what changed; New unit lands last under the chosen parent', async () => {
        render(<Console page="structure.units" item="2" />);
        await waitFor(() => expect(within(unitPane()).getByRole('heading', { name: 'Rescue 3' })).toBeInTheDocument());
        fireEvent.click(within(unitPane()).getByRole('button', { name: 'Edit details' }));
        const form = await screen.findByTestId('unit-form');
        fireEvent.change(within(form).getByLabelText(/^Name/), { target: { value: 'Rescue Three' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save unit' })); });
        await waitFor(() => expect(rpcCalls('admin:update_unit')).toEqual([{ id: 2, name: 'Rescue Three' }]));

        h.rpc.mockImplementation(async (action: string) => (action === 'admin:add_unit' ? { id: 99 } : {}));
        fireEvent.click(screen.getByRole('button', { name: 'New unit' }));
        const created = await screen.findByTestId('unit-form');
        fireEvent.change(within(created).getByLabelText(/^Name/), { target: { value: 'Search' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create unit' })); });
        await waitFor(() => expect(rpcCalls('admin:add_unit')).toHaveLength(1));
        expect(rpcCalls('admin:add_unit')[0]).toMatchObject({ name: 'Search', parentUnitId: 1, sortOrder: 70 });
        await waitFor(() => expect(where()).toBe('structure.units:99'));
    });
});

// ─── 2c · ranks ──────────────────────────────────────────────────────────────────────────────────────────────────

const ladder = () => screen.getByTestId('rank-ladder');
const ladderRow = (name: string) => within(ladder()).getByText(name).closest('[role="row"]') as HTMLElement;
const rail = () => screen.getByTestId('rank-rail');
const LADDER = [1, 2, 3, 4, 5, 6, 7, 8, 9];

describe('A units or ranks block the structure read could not read is never "none"', () => {
    it('units unread: the page says it could not load them, with Try again, and never "No units yet"; read empty: it says that', async () => {
        setReads({ structure: () => canvasStructure({ units: { state: 'unavailable' } as never }) });
        const { unmount } = render(<Console page="structure.units" />);
        expect(await screen.findByText(/Couldn.t load this/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
        expect(screen.queryByText(/No units/)).toBeNull();
        unmount();
        setReads({ structure: () => canvasStructure({ units: { state: 'ok', data: [] } }) });
        render(<Console page="structure.units" />);
        expect((await screen.findAllByText(/No units/)).length).toBeGreaterThan(0);
    });

    it('ranks unread: the page says it could not load them, with Try again, and never "No ranks yet"; read empty: it says that', async () => {
        setReads({ structure: () => canvasStructure({ ranks: { state: 'unavailable' } as never }) });
        const { unmount } = render(<Console page="structure.ranks" />);
        expect(await screen.findByText(/Couldn.t load this/)).toBeInTheDocument();
        expect(screen.queryByText(/No ranks/)).toBeNull();
        unmount();
        setReads({ structure: () => canvasStructure({ ranks: { state: 'ok', data: [] } }) });
        render(<Console page="structure.ranks" />);
        expect(await screen.findByText(/No ranks/)).toBeInTheDocument();
    });
});

describe('2c — Ranks', () => {
    it('one ladder, most senior first: "Advises" (never "Gates"), the short names, the rank in the address open in the rail', async () => {
        render(<Console page="structure.ranks" item="4" />);
        await waitFor(() => expect(within(rail()).getByRole('heading', { name: 'Lieutenant' })).toBeInTheDocument());
        const names = within(ladder()).getAllByRole('row').slice(1).map((r) => r.querySelector('[data-rank-id]')?.getAttribute('data-rank-id'));
        expect(names).toEqual(LADDER.map(String));
        expect(within(ladder()).getByText('Advises')).toBeInTheDocument();
        expect(screen.queryByText(/^Gates$/i)).toBeNull();
        expect(within(ladder()).getByText('LT')).toBeInTheDocument();
        expect(within(rail()).getByText('4th of 9')).toBeInTheDocument();
        expect(rail()).toHaveTextContent('Corpsman · by position');
    });

    it('Move down in the rail, ⌥↓ on the row and a drag onto the next row\'s lower half send the same whole ladder', async () => {
        render(<Console page="structure.ranks" item="4" />);
        await waitFor(() => expect(within(rail()).getByRole('heading', { name: 'Lieutenant' })).toBeInTheDocument());
        const expected = { ids: [1, 2, 3, 5, 4, 6, 7, 8, 9], baseIds: [1, 2, 3, 4, 5, 6, 7, 8, 9] };
        await act(async () => { fireEvent.click(within(rail()).getByRole('button', { name: 'Move down' })); });
        await waitFor(() => expect(rpcCalls('admin:reorder_ranks')).toHaveLength(1));
        expect(rpcCalls('admin:reorder_ranks')[0]).toEqual(expected);
        await settled();

        await act(async () => { fireEvent.keyDown(ladderRow('Lieutenant'), { key: 'ArrowDown', altKey: true }); });
        await waitFor(() => expect(rpcCalls('admin:reorder_ranks')).toHaveLength(2));
        expect(rpcCalls('admin:reorder_ranks')[1]).toEqual(expected);
        await settled();

        const handle = within(ladderRow('Lieutenant')).getByTestId('rank-drag-handle');
        const target = ladderRow('Corpsman');
        vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ top: 200, height: 44, bottom: 244, left: 0, right: 800, width: 800, x: 0, y: 200, toJSON: () => ({}) });
        act(() => { drag(handle, 'dragstart'); });
        act(() => { drag(within(target).getByText('Corpsman'), 'dragover', 240); });
        await act(async () => { drag(within(target).getByText('Corpsman'), 'drop', 240); });
        await waitFor(() => expect(rpcCalls('admin:reorder_ranks')).toHaveLength(3));
        expect(rpcCalls('admin:reorder_ranks')[2]).toEqual(expected);
    });

    it('a press the moment the ladder shows is sent: the queue holds the list as soon as it is drawn', async () => {
        // As a browser draws it, outside `act`: what React runs after the paint has not run when the press comes.
        const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
        const was = env.IS_REACT_ACT_ENVIRONMENT;
        env.IS_REACT_ACT_ENVIRONMENT = false;
        let pressed = false;
        const watch = new MutationObserver(() => {
            const button = pressed ? null : Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Move down');
            if (button) { pressed = true; button.click(); }
        });
        watch.observe(document.body, { childList: true, subtree: true });
        try {
            render(<Console page="structure.ranks" item="4" />);
            await waitFor(() => expect(pressed).toBe(true));
            await waitFor(() => expect(rpcCalls('admin:reorder_ranks')).toEqual([{ ids: [1, 2, 3, 5, 4, 6, 7, 8, 9], baseIds: [1, 2, 3, 4, 5, 6, 7, 8, 9] }]));
            await settled();
            expect(structureSaves.get().refusals).toEqual([]);
        } finally {
            watch.disconnect();
            env.IS_REACT_ACT_ENVIRONMENT = was;
        }
    });

    it('a 409 STALE_LIST reads the ladder again and says so', async () => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'admin:reorder_ranks') throw refusal('The order changed while you were moving it. Reload and try again.', 'STALE_LIST');
            return {};
        });
        render(<Console page="structure.ranks" item="4" />);
        await waitFor(() => expect(within(rail()).getByRole('heading', { name: 'Lieutenant' })).toBeInTheDocument());
        const before = h.readLog.filter((q) => q === 'structure').length;
        await act(async () => { fireEvent.click(within(rail()).getByRole('button', { name: 'Move up' })); });
        expect(await screen.findByText(/The order was changed by someone else and has been reloaded/)).toBeInTheDocument();
        expect(h.readLog.filter((q) => q === 'structure').length).toBeGreaterThan(before);
    });

    it('A held rank\'s delete is stated with its count and the way out; the roster link rides its own permission', async () => {
        render(<Console page="structure.ranks" item="4" />);
        const blocked = await screen.findByTestId('rank-delete-blocked');
        // Before the readers land it is said from the ladder's own counts; then every reader that holds it is named.
        await waitFor(() => expect(blocked).toHaveTextContent('Blocked. 14 members hold Lieutenant, 3 positions name it as the minimum and 1 Discord role maps to it. Move them to another rank first.'));
        expect(within(blocked).getByRole('button', { name: 'Move 14 holders in the roster' })).toBeInTheDocument();
        fireEvent.click(within(blocked).getByRole('button', { name: 'Move 14 holders in the roster' }));
        await waitFor(() => expect(where()).toBe('people.members:'));
        cleanup();
        h.perms = new Set(['admin:config:ranks']);
        render(<Console page="structure.ranks" item="4" />);
        const again = await screen.findByTestId('rank-delete-blocked');
        expect(within(again).queryByRole('button', { name: /in the roster/ })).toBeNull();
    });

    it('a free rank deletes; a refusal (409 RANK_IN_USE) is said in the server\'s words', async () => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'admin:delete_rank') throw refusal('Blocked. Recruit: 1 member holds it. Move them to another rank first.', 'RANK_IN_USE');
            return {};
        });
        render(<Console page="structure.ranks" item="8" />);
        const box = await screen.findByTestId('rank-delete');
        await act(async () => { fireEvent.click(within(box).getByRole('button', { name: 'Delete Recruit' })); });
        await waitFor(() => expect(rpcCalls('admin:delete_rank')).toEqual([{ rankId: 8 }]));
        expect(await within(screen.getByTestId('rank-delete')).findByRole('alert')).toHaveTextContent('Blocked. Recruit: 1 member holds it.');
    });

    it('the short name saves alone; a new rank goes to the bottom with no order typed', async () => {
        render(<Console page="structure.ranks" item="4" />);
        await waitFor(() => expect(within(rail()).getByRole('heading', { name: 'Lieutenant' })).toBeInTheDocument());
        fireEvent.change(within(rail()).getByLabelText(/^Short name/), { target: { value: 'Lt' } });
        await act(async () => { fireEvent.click(within(rail()).getByRole('button', { name: 'Save rank' })); });
        await waitFor(() => expect(rpcCalls('admin:update_rank')).toEqual([{ id: 4, abbreviation: 'Lt' }]));

        fireEvent.click(screen.getByRole('button', { name: 'New rank' }));
        const form = await screen.findByTestId('rank-form');
        expect(within(form).queryByLabelText(/order|precedence/i)).toBeNull();
        fireEvent.change(within(form).getByLabelText(/^Name/), { target: { value: 'Cadet' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create rank' })); });
        await waitFor(() => expect(rpcCalls('admin:add_rank')).toEqual([{ name: 'Cadet', abbreviation: null, iconUrl: null }]));
    });

    it('an insignia link that would not be kept is refused in words and nothing is sent, in the rail and the new rank', async () => {
        const words = 'That image link would not be kept: use an https link to a PNG, JPEG, WEBP, GIF or AVIF.';
        const paste = (box: HTMLElement, value: string) => {
            fireEvent.click(within(box).getByRole('radio', { name: 'Paste URL' }));
            fireEvent.change(within(box).getByLabelText('Insignia image'), { target: { value } });
        };
        render(<Console page="structure.ranks" item="4" />);
        await waitFor(() => expect(within(rail()).getByRole('heading', { name: 'Lieutenant' })).toBeInTheDocument());
        paste(rail(), 'http://cdn.example.org/lt.png');
        await act(async () => { fireEvent.click(within(rail()).getByRole('button', { name: 'Save rank' })); });
        expect(within(rail()).getByRole('alert')).toHaveTextContent(words);

        fireEvent.click(screen.getByRole('button', { name: 'New rank' }));
        const form = await screen.findByTestId('rank-form');
        fireEvent.change(within(form).getByLabelText(/^Name/), { target: { value: 'Cadet' } });
        paste(form, 'https://cdn.example.org/lt');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create rank' })); });
        expect(form).toHaveTextContent(words);
        expect(rpcCalls('admin:update_rank')).toEqual([]);
        expect(rpcCalls('admin:add_rank')).toEqual([]);
        // The whole insignia is shown before it is saved, never cropped to the square.
        expect(within(form).getByTestId('image-field-zone').querySelector('img')).toHaveClass('object-contain');
    });
});

// ─── 2d · positions ──────────────────────────────────────────────────────────────────────────────────────────────

const editor = () => screen.getByTestId('position-editor');
const chooseMinRank = async (rankId: number) => {
    await act(async () => { fireEvent.change(within(editor()).getByLabelText('Minimum rank'), { target: { value: String(rankId) } }); });
    // The preview waits a moment for the bar to stop changing.
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
};

describe('2d — Positions', () => {
    beforeEach(() => {
        h.rpc.mockImplementation(async (action: string) => (action === 'admin:preview_position_requirements' ? canvasPositionPreview() : {}));
    });

    it('the filter counts and "In HR" come from the server; withheld listings draw no column, no filter and no word', async () => {
        render(<Console page="structure.positions" />);
        const filter = await screen.findByRole('group', { name: 'Show positions' });
        expect(within(filter).getAllByRole('button').map((b) => b.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['All 14', 'Listed in Openings 3', 'Unfilled 1']);
        expect(screen.getAllByText('In Openings').length).toBeGreaterThan(0);
        expect(screen.getByText('Never filled')).toBeInTheDocument();
        cleanup();
        const rowsWithout = (canvasStructure().positions as { state: 'ok'; data: StructurePositionRow[] }).data.map((p) => {
            const copy = { ...p };
            delete copy.listedInHr;
            return copy;
        });
        const withheld = canvasStructure({ hrListings: 'withheld', positions: { state: 'ok', data: rowsWithout } });
        setReads({ structure: () => withheld });
        render(<Console page="structure.positions" />);
        const again = await screen.findByRole('group', { name: 'Show positions' });
        expect(within(again).queryByRole('button', { name: /Listed in Openings/ })).toBeNull();
        expect(screen.queryByText('In Openings')).toBeNull();
        expect(screen.queryByText('Listed')).toBeNull();
    });

    it('The one filter bar; one search, Unit and Min rank as round menus counted with the others, the quick row; One list / By unit is its view', async () => {
        render(<Console page="structure.positions" />);
        const bar = await screen.findByRole('search', { name: 'Filter positions' });
        expect(within(bar).getAllByRole('searchbox')).toHaveLength(1);
        fireEvent.change(within(bar).getByRole('searchbox', { name: 'Search positions' }), { target: { value: 'medic' } });
        expect(screen.getByText('Flight Medic')).toBeInTheDocument();
        expect(screen.queryByText('Pilot')).toBeNull();
        expect(document.querySelector('[data-filter-count]')).toHaveTextContent('2 of 14');
        // The quick row counts what the search leaves.
        expect(within(within(bar).getByRole('group', { name: 'Show positions' })).getByRole('button', { name: /^All/ })).toHaveTextContent('2');
        fireEvent.click(within(bar).getAllByRole('button', { name: 'Clear all' })[0]);
        fireEvent.click(within(bar).getByRole('button', { name: /^Unit/ }));
        const menu = screen.getByRole('menu', { name: 'Unit' });
        fireEvent.click(within(menu).getByRole('menuitemradio', { name: /^Rescue 3\s*3/ }));
        expect(document.querySelector('[data-filter-count]')).toHaveTextContent('3 of 14');
        expect(screen.queryByText('Pilot')).toBeNull();
        fireEvent.click(within(bar).getByRole('button', { name: 'Clear Unit' }));
        // The view control: One list, or By unit with each unit's head.
        expect(within(bar).getByRole('radio', { name: 'One list' })).toHaveAttribute('aria-checked', 'true');
        fireEvent.click(within(bar).getByRole('radio', { name: 'By unit' }));
        expect(document.querySelector('[data-unit-head="Rescue 3"]')).not.toBeNull();
        expect(screen.queryByRole('button', { name: /Group by unit/ })).toBeNull();
    });

    it('Past 25 the positions page on the kit Pager, a unit that runs on heading the next page "continued"', async () => {
        const many = Array.from({ length: 30 }, (_, i) => ({ ...CANVAS_POSITIONS[0], id: 500 + i, name: `Post ${String(i).padStart(2, '0')}`, unitId: 2, listedInHr: false }));
        setReads({ structure: () => canvasStructure({ positions: { state: 'ok', data: many } }) });
        render(<Console page="structure.positions" />);
        const pager = await screen.findByRole('navigation', { name: 'Position pages' });
        expect(pager).toHaveTextContent('Page 1 of 2');
        expect(screen.getByText('Post 24')).toBeInTheDocument();
        expect(screen.queryByText('Post 25')).toBeNull();
        fireEvent.click(screen.getByRole('radio', { name: 'By unit' }));
        fireEvent.click(within(pager).getByRole('button', { name: /Next/ }));
        await waitFor(() => expect(screen.getByText('Post 25')).toBeInTheDocument());
        expect(document.querySelector('[data-unit-head="Rescue 3"]')).toHaveAttribute('data-continued', 'true');
        // One table, framed at the page's inset (as Members and Clients), its unit heads group rows inside it.
        expect(screen.getAllByRole('table')).toHaveLength(1);
    });

    it('an addressed position past page 1 opens its page with its editor; one the filters leave out is edited above the table', async () => {
        const many = Array.from({ length: 30 }, (_, i) => ({ ...CANVAS_POSITIONS[0], id: 500 + i, name: `Post ${String(i).padStart(2, '0')}`, unitId: 2, listedInHr: false }));
        setReads({ structure: () => canvasStructure({ positions: { state: 'ok', data: many } }) });
        render(<Console page="structure.positions" item="528" />);
        const form = await screen.findByTestId('position-editor');
        expect(screen.getByRole('navigation', { name: 'Position pages' })).toHaveTextContent('Page 2 of 2');
        expect(screen.getByText('Post 28')).toBeInTheDocument();
        expect(screen.queryByTestId('position-editor-above')).toBeNull();
        expect(form.closest('[data-positions-page]')).toHaveAttribute('data-positions-page', '2');
        // A search that leaves it out: the editor stays open, above the table, never nowhere.
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search positions' }), { target: { value: 'Post 0' } });
        expect(within(screen.getByTestId('position-editor-above')).getByTestId('position-editor')).toBeInTheDocument();
    });

    it('A raised minimum is worked out before the save — who falls below, named, and what HR would rank — as advice', async () => {
        render(<Console page="structure.positions" item="11" />);
        await screen.findByTestId('position-editor');
        await chooseMinRank(3);
        await waitFor(() => expect(rpcCalls('admin:preview_position_requirements')).toHaveLength(1));
        expect(rpcCalls('admin:preview_position_requirements')[0]).toEqual({
            positionId: 11, proposed: { unitId: 2, minRankId: 3, requirements: [{ kind: 'certification', certificationId: 1 }] },
        });
        const card = await screen.findByTestId('position-consequence');
        expect(within(card).getByText('Raising the minimum rank')).toBeInTheDocument();
        expect(within(card).getByTestId('consequence-below')).toHaveTextContent('Lieutenant → Captain leaves 4 of 6 holders below requirements. They keep the position.');
        expect(within(card).getByTestId('consequence-meeting')).toHaveTextContent('People Ops would rate 6 members as qualified, 14 below.');
        const named = within(card).getByTestId('consequence-named');
        expect(named).toHaveTextContent('Mira Kovač');
        expect(named).toHaveTextContent('S. Rahal');
        fireEvent.click(within(named).getByRole('button', { name: '+2 more' }));
        expect(named).toHaveTextContent('Lena Moss');
        // Advice, never a refusal: nothing says the seat is withheld or anyone is stopped.
        expect(card.textContent).not.toMatch(/stop offering|refus|stripped|can't|cannot/i);
    });

    it('with the HR module off the page still works, and the consequence says only what the bar advises', async () => {
        h.features = { hr: { enabled: false }, intel: { enabled: true } };
        render(<Console page="structure.positions" item="11" />);
        await screen.findByTestId('position-editor');
        await chooseMinRank(3);
        expect(await screen.findByTestId('consequence-meeting')).toHaveTextContent('6 members would qualify, 14 fewer than now.');
        expect(screen.getByTestId('consequence-meeting').textContent).not.toContain('People Ops');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save position' })); });
        await waitFor(() => expect(rpcCalls('admin:update_position')).toEqual([{ positionId: 11, minRankId: 3 }]));
    });

    it('a changed requirement list is sent with the list the editor LOADED; a 409 STALE_LIST is said in words and read again', async () => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'admin:preview_position_requirements') return canvasPositionPreview({ belowAfter: { count: 0, named: [], more: 0 }, meeting: { before: 20, after: 24 } });
            if (action === 'admin:update_position') throw refusal('The requirements changed while you were editing them. Reload and try again.', 'STALE_LIST');
            return {};
        });
        render(<Console page="structure.positions" item="11" />);
        await screen.findByTestId('position-editor');
        await act(async () => { fireEvent.click(within(editor()).getByRole('button', { name: 'Remove Advanced Trauma' })); });
        const before = h.readLog.filter((q) => q === 'structure').length;
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save position' })); });
        await waitFor(() => expect(rpcCalls('admin:update_position')).toHaveLength(1));
        expect(rpcCalls('admin:update_position')[0]).toEqual({
            positionId: 11, requirements: [], baseRequirements: [{ kind: 'certification', certificationId: 1 }],
        });
        expect(await screen.findByText(/The requirements were changed by someone else and have been reloaded/)).toBeInTheDocument();
        expect(h.readLog.filter((q) => q === 'structure').length).toBeGreaterThan(before);
    });

    it('A preview that fails says it could not work it out, with Try again — never a zero', async () => {
        let fail = true;
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'admin:preview_position_requirements') {
                if (fail) throw new Error('down');
                return canvasPositionPreview();
            }
            return {};
        });
        render(<Console page="structure.positions" item="11" />);
        await screen.findByTestId('position-editor');
        await chooseMinRank(3);
        const card = await screen.findByTestId('position-consequence');
        await waitFor(() => expect(card).toHaveTextContent('Couldn’t load the impact.'));
        expect(card.textContent).not.toMatch(/\b0 of\b|0 members/);
        fail = false;
        await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Try again' })); });
        await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
        expect(await screen.findByTestId('consequence-below')).toHaveTextContent('Lieutenant → Captain leaves 4 of 6 holders below requirements. They keep the position.');
    });

    it('a held position\'s delete is stated with the way out; a free one deletes, and a refusal is said in words', async () => {
        render(<Console page="structure.positions" item="11" />);
        const del = await screen.findByTestId('position-delete');
        expect(del).toHaveTextContent('Delete is blocked: 6 members hold Flight Medic and an open listing in Openings names it. Move holders and close the listing first.');
        expect(within(del).queryByRole('button', { name: 'Delete position' })).toBeNull();
        cleanup();
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'admin:delete_position') throw refusal('Quartermaster can\'t be deleted while 1 open listing names it. Close the listing in People Ops first.', 'POSITION_IN_USE');
            return {};
        });
        render(<Console page="structure.positions" item="15" />);
        const free = await screen.findByTestId('position-delete');
        await act(async () => { fireEvent.click(within(free).getByRole('button', { name: 'Delete position' })); });
        await waitFor(() => expect(rpcCalls('admin:delete_position')).toEqual([{ positionId: 15 }]));
        expect(await within(screen.getByTestId('position-delete')).findByRole('alert')).toHaveTextContent('Close the listing in People Ops first.');
    });

    it('New position sends its bar with it', async () => {
        h.rpc.mockImplementation(async (action: string) => (action === 'admin:create_position' ? { id: 30 } : {}));
        render(<Console page="structure.positions" />);
        await screen.findByRole('group', { name: 'Show positions' });
        fireEvent.click(screen.getByRole('button', { name: 'New position' }));
        const form = await screen.findByTestId('position-editor');
        fireEvent.change(within(form).getByLabelText(/^Name/), { target: { value: 'Medevac pilot' } });
        fireEvent.change(within(form).getByLabelText('Unit'), { target: { value: '3' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save position' })); });
        await waitFor(() => expect(rpcCalls('admin:create_position')).toEqual([{ name: 'Medevac pilot', description: null, unitId: 3, minRankId: null, requirements: [] }]));
        await waitFor(() => expect(where()).toBe('structure.positions:30'));
    });
});

describe('7a — WANT, Vacancies and Advertise on the Positions table', () => {
    const withWants = () => canvasStructure({
        positions: {
            state: 'ok',
            data: CANVAS_POSITIONS.map((p) => ({
                ...p, requirements: [...p.requirements],
                ...(p.id === 11 ? { want: 8, advertise: 'both' as const } : p.id === 16 ? { want: 3 } : p.id === 14 ? { want: 19, advertise: 'internal' as const } : {}),
            })),
        },
    });

    it('Vacancies is WANT less holders: "2 open", "No cap" (never zero), "Full", "Over by one"; Advertised reads the position', async () => {
        setReads({ structure: withWants });
        render(<Console page="structure.positions" />);
        await screen.findByRole('group', { name: 'Show positions' });
        const vacancy = (name: string) => (screen.getByText(name).closest('[role="row"]') as HTMLElement).querySelector('[data-vacancy]');
        expect(vacancy('Flight Medic')).toHaveTextContent('2 open');
        expect(vacancy('Salvage lead')).toHaveTextContent('Over by one');
        expect(vacancy('Dispatcher')).toHaveTextContent('Full');
        expect(vacancy('Pilot')).toHaveTextContent('No cap');
        expect(document.querySelector('[data-vacancy="0 open"]')).toBeNull();
        expect(document.querySelectorAll('[data-advertise="both"]')).toHaveLength(1);
        expect(document.querySelectorAll('[data-advertise="internal"]')).toHaveLength(1);
    });

    it('the editor sends only a changed WANT and advertising; empty is no cap; a WANT out of bounds is said in words and nothing is sent', async () => {
        h.rpc.mockImplementation(async (action: string) => (action === 'admin:preview_position_requirements' ? canvasPositionPreview() : {}));
        setReads({ structure: withWants });
        render(<Console page="structure.positions" item="11" />);
        const form = await screen.findByTestId('position-editor');
        expect(within(form).getByTestId('position-vacancy')).toHaveTextContent('6 holders · want 8');
        expect(within(form).getByTestId('position-vacancy-line')).toHaveTextContent('2 vacancies');
        const want = within(form).getByRole('textbox', { name: 'Want' });
        fireEvent.change(want, { target: { value: '0' } });
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save position' })); });
        expect(rpcCalls('admin:update_position')).toEqual([]);
        expect(within(form).getAllByText(/Want: 1 to 999/).length).toBeGreaterThan(0);
        fireEvent.change(want, { target: { value: '' } });
        fireEvent.change(within(form).getByLabelText('Advertise its vacancies'), { target: { value: 'external' } });
        expect(within(form).getByTestId('position-vacancy')).toHaveTextContent('no cap');
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save position' })); });
        await waitFor(() => expect(rpcCalls('admin:update_position')).toEqual([{ positionId: 11, want: null, advertise: 'external' }]));
    });
});

// ─── 2e · classification & vetting ───────────────────────────────────────────────────────────────────────────────

describe('2e — Classification & vetting', () => {
    const level = (n: number) => document.querySelector(`[data-level="${n}"]`) as HTMLElement;

    it('levels with holders and live reports as the server sends them; an unnamed level shows how it reads', async () => {
        render(<Console page="structure.classification" />);
        await waitFor(() => expect(within(level(3)).getByTestId('level-counts')).toHaveTextContent('31 · 84'));
        expect(screen.getByText('holders · reports')).toBeInTheDocument();
        expect(within(level(5)).getByPlaceholderText('Shown as “Level 5”')).toBeInTheDocument();
        expect(screen.queryByText(/12 months|lapse|review date/i)).toBeNull();
    });

    it('a viewer the server sends no report counts to sees holders only — never a count of what is withheld', async () => {
        const s: StructureSubset = canvasStructure();
        const levels = (s.classification as { state: 'ok'; data: Array<{ id: number; level: number; name: string; holders: number; reports?: number }> }).data.map((c) => {
            const copy = { ...c };
            delete copy.reports;
            return copy;
        });
        s.classification = { state: 'ok', data: levels };
        setReads({ structure: () => s });
        render(<Console page="structure.classification" />);
        await waitFor(() => expect(within(level(3)).getByTestId('level-counts')).toHaveTextContent('31'));
        expect(within(level(3)).getByTestId('level-counts').textContent).toBe('31');
        expect(screen.getByText('holders')).toBeInTheDocument();
        expect(screen.queryByText('holders · reports')).toBeNull();
    });

    it('a rename saves on leaving the field, with the level\'s own description', async () => {
        render(<Console page="structure.classification" />);
        const input = await waitFor(() => within(level(3)).getByRole('textbox'));
        fireEvent.change(input, { target: { value: 'Classified' } });
        await act(async () => { fireEvent.blur(input); });
        await waitFor(() => expect(rpcCalls('admin:update_clearance')).toEqual([{ id: 34, name: 'Classified', description: '' }]));
    });

    it('a marker says whether it blocks sharing; blocking is immediate, letting it be shared asks first', async () => {
        render(<Console page="structure.classification" />);
        const sec = await screen.findByRole('switch', { name: 'SEC blocks sharing' });
        expect(sec).toHaveAttribute('aria-checked', 'false');
        await act(async () => { fireEvent.click(sec); });
        await waitFor(() => expect(rpcCalls('admin:update_marker')).toEqual([{ id: 41, name: 'Security channels only', code: 'SEC', description: 'Readable only by members holding a security position.', syncRestricted: true }]));
        expect(h.confirm).not.toHaveBeenCalled();

        h.confirm.mockResolvedValueOnce(false);
        const noforn = screen.getByRole('switch', { name: 'NOFORN blocks sharing' });
        await act(async () => { fireEvent.click(noforn); });
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(rpcCalls('admin:update_marker')).toHaveLength(1);
    });

    it('the grant is not here: a clearance is granted on a record through vetting — the door to HR only for whoever can open HR', async () => {
        h.perms = new Set(['admin:config:clearance']);
        render(<Console page="structure.classification" />);
        expect(await screen.findByText(/Clearance is granted through a vetting case in People Ops/)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Open People Ops' })).toBeNull();
        cleanup();
        h.perms = new Set(['admin:config:clearance', 'hr:view']);
        render(<Console page="structure.classification" />);
        expect(await screen.findByRole('button', { name: 'Open People Ops' })).toBeInTheDocument();
        // No bulk grant on the vocabulary page.
        expect(screen.queryByText(/bulk assign/i)).toBeNull();
    });
});

// ─── Slice 3 review: two admins, one chart ───────────────────────────────────────────────────────────────────────
// What another admin changes while a Structure page is open lands here (the realtime refresh re-reads the chart) and is
// never reverted by a form opened before it: a save sends only what THIS admin changed, and a field nobody here touched
// follows the server. The figures follow the roster too (a member posted, promoted or cleared elsewhere). A marker's
// block on sharing is lifted only after the question, whichever control lifts it.

describe('Another admin\'s change stands, and the figures follow the roster', () => {
    const structureReads = () => h.readLog.filter((q) => q === 'structure').length;

    it.each<[ConsolePageId, string | null, () => Promise<unknown>]>([
        ['structure', null, () => screen.findByText('7 units')],
        ['structure.units', '2', () => screen.findByTestId('unit-pane')],
        ['structure.ranks', '4', () => screen.findByTestId('rank-rail')],
        ['structure.positions', null, () => screen.findByRole('group', { name: 'Show positions' })],
        ['structure.classification', null, () => screen.findByTestId('levels')],
    ])('%s reads the chart again when the roster changes what a figure counts, and only then', async (page, item, ready) => {
        const r = render(<Console page={page} item={item} />);
        await ready();
        await flush();
        const before = structureReads();
        expect(before, 'vacuity: the page read the chart').toBeGreaterThan(0);
        // A roster read that moved nothing a figure counts (a fresh list of the same members, a picture changed) reads
        // nothing; the key is the roster's digest (useStructureRefreshKey), not the list's identity.
        const same = (h.bundle.members as Array<Record<string, unknown>>).map((m) => ({ ...m, avatarUrl: '/a/new.png' }));
        h.bundle = { ...h.bundle, members: same, allUsers: same };
        r.rerender(<Console page={page} item={item} />);
        await flush();
        expect(structureReads()).toBe(before);
        // A user_update patched the roster (a member moved unit, was promoted or cleared): the chart is read again.
        const roster = same.map((m, i) => (i === 0 ? { ...m, unit: undefined } : m));
        h.bundle = { ...h.bundle, members: roster, allUsers: roster };
        r.rerender(<Console page={page} item={item} />);
        await waitFor(() => expect(structureReads()).toBeGreaterThan(before));
    });

    it('Edit details opened before another admin rewrote the unit sends only the name you changed — their description stands', async () => {
        const r = render(<Console page="structure.units" item="2" />);
        await waitFor(() => expect(within(unitPane()).getByRole('heading', { name: 'Rescue 3' })).toBeInTheDocument());
        fireEvent.click(within(unitPane()).getByRole('button', { name: 'Edit details' }));
        const form = await screen.findByTestId('unit-form');
        const description = 'Medical response and casualty evacuation.';
        setReads({ structure: () => canvasStructure({ units: { state: 'ok', data: CANVAS_UNITS.map((u) => (u.id === 2 ? { ...u, description } : { ...u })) } }) });
        h.bundle = { ...h.bundle, units: (h.bundle.units as Array<{ id: number }>).map((u) => (u.id === 2 ? { ...u, description } : u)) };
        r.rerender(<Console page="structure.units" item="2" />);
        await waitFor(() => expect(within(unitPane()).getByText(description)).toBeInTheDocument());
        fireEvent.change(within(form).getByLabelText(/^Name/), { target: { value: 'Rescue Three' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save unit' })); });
        await waitFor(() => expect(rpcCalls('admin:update_unit')).toHaveLength(1));
        expect(rpcCalls('admin:update_unit')[0]).toEqual({ id: 2, name: 'Rescue Three' });
    });

    it('the rank rail follows another admin\'s change to a field you have not touched, and sends only what you changed', async () => {
        const r = render(<Console page="structure.ranks" item="4" />);
        await waitFor(() => expect(within(rail()).getByRole('heading', { name: 'Lieutenant' })).toBeInTheDocument());
        setReads({ structure: () => canvasStructure({ ranks: { state: 'ok', data: CANVAS_RANKS.map((x) => (x.id === 4 ? { ...x, abbreviation: 'Lt' } : { ...x })) } }) });
        h.bundle = { ...h.bundle, ranks: [...(h.bundle.ranks as unknown[])] };
        r.rerender(<Console page="structure.ranks" item="4" />);
        await waitFor(() => expect(within(rail()).getByLabelText(/^Short name/)).toHaveValue('Lt'));
        expect(within(rail()).queryByRole('button', { name: 'Save rank' }), 'nothing was changed here').toBeNull();
        fireEvent.change(within(rail()).getByLabelText(/^Name/), { target: { value: 'First Lieutenant' } });
        await act(async () => { fireEvent.click(within(rail()).getByRole('button', { name: 'Save rank' })); });
        await waitFor(() => expect(rpcCalls('admin:update_rank')).toEqual([{ id: 4, name: 'First Lieutenant' }]));
    });

    it('a marker form open while another admin blocks sharing keeps their block and their words', async () => {
        const r = render(<Console page="structure.classification" />);
        fireEvent.click(await screen.findByRole('button', { name: 'Edit SEC, Security channels only' }));
        const form = await screen.findByTestId('marker-form');
        h.bundle = {
            ...h.bundle,
            limitingMarkers: (h.bundle.limitingMarkers as LimitingMarker[]).map((m) => (m.id === 41 ? { ...m, description: 'Security officers only.', syncRestricted: true } : m)),
        };
        r.rerender(<Console page="structure.classification" />);
        fireEvent.change(within(form).getByLabelText(/^Name/), { target: { value: 'Security eyes only' } });
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save marker' })); });
        await waitFor(() => expect(rpcCalls('admin:update_marker')).toHaveLength(1));
        expect(rpcCalls('admin:update_marker')[0]).toEqual({ id: 41, name: 'Security eyes only', code: 'SEC', description: 'Security officers only.', syncRestricted: true });
        expect(h.confirm).not.toHaveBeenCalled();
    });

    it('lifting "blocks sharing" in a marker\'s form asks first, as the row switch does', async () => {
        h.confirm.mockResolvedValue(false);
        render(<Console page="structure.classification" />);
        fireEvent.click(await screen.findByRole('button', { name: 'Edit NOFORN, No foreign release' }));
        const form = await screen.findByTestId('marker-form');
        await act(async () => { fireEvent.click(within(form).getByRole('switch', { name: 'Blocks sharing' })); });
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save marker' })); });
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(rpcCalls('admin:update_marker'), 'declined: nothing written').toEqual([]);
        h.confirm.mockResolvedValue(true);
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save marker' })); });
        await waitFor(() => expect(rpcCalls('admin:update_marker')).toEqual([
            { id: 43, name: 'No foreign release', code: 'NOFORN', description: 'Never leaves this org, whatever a sharing agreement says.', syncRestricted: false },
        ]));
    });

    it('2e: a marker\'s "blocks sharing" reads rose only while it does — quiet while it does not — and markers keep the order they were made in', async () => {
        render(<Console page="structure.classification" />);
        const noforn = await screen.findByRole('switch', { name: 'NOFORN blocks sharing' });
        const sec = screen.getByRole('switch', { name: 'SEC blocks sharing' });
        const word = (s: HTMLElement) => s.closest('label')?.querySelector('span[id$="-label"]') as HTMLElement;
        expect(word(noforn).className).toContain('text-risk');
        expect(word(sec).className).toContain('text-mute');
        expect(word(sec).className).not.toContain('text-risk');
        expect(Array.from(document.querySelectorAll('[data-marker]')).map((m) => m.getAttribute('data-marker'))).toEqual(['SEC', 'CMD', 'NOFORN', 'ORCON']);
    });

    it('2d: the positions sit at the ladder\'s pitch (the kit\'s compact 44px rows), as drawn', async () => {
        render(<Console page="structure.positions" />);
        await screen.findByRole('group', { name: 'Show positions' });
        const row = screen.getByText('Pilot').closest('[role="row"]') as HTMLElement;
        expect(row.className).toContain('h-11');
    });

    it('the requirement list keeps its compare-and-set base when another admin changes the list after you did: refused, read again, shown fresh', async () => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'admin:preview_position_requirements') return canvasPositionPreview({ belowAfter: { count: 0, named: [], more: 0 }, meeting: { before: 20, after: 24 } });
            if (action === 'admin:update_position') throw refusal('The requirements changed while you were editing them. Reload and try again.', 'STALE_LIST');
            return {};
        });
        const r = render(<Console page="structure.positions" item="11" />);
        await screen.findByTestId('position-editor');
        await act(async () => { fireEvent.click(within(editor()).getByRole('button', { name: 'Remove Advanced Trauma' })); });
        // Another admin adds Atmospheric to Flight Medic meanwhile; the refresh lands under this editor.
        const theirs = [{ kind: 'certification' as const, certificationId: 1 }, { kind: 'certification' as const, certificationId: 2 }];
        setReads({ structure: () => canvasStructure({ positions: { state: 'ok', data: CANVAS_POSITIONS.map((p) => (p.id === 11 ? { ...p, requirements: theirs } : { ...p, requirements: [...p.requirements] })) } }) });
        h.bundle = { ...h.bundle, ranks: [...(h.bundle.ranks as unknown[])] };
        r.rerender(<Console page="structure.positions" item="11" />);
        await waitFor(() => expect(screen.getByText('Atmospheric', { selector: 'span' })).toBeInTheDocument());
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save position' })); });
        await waitFor(() => expect(rpcCalls('admin:update_position')).toHaveLength(1));
        // The base is the list as it stood when it was changed HERE — never the newer one, which would let the save win.
        expect(rpcCalls('admin:update_position')[0]).toEqual({ positionId: 11, requirements: [], baseRequirements: [{ kind: 'certification', certificationId: 1 }] });
        expect(await screen.findByText(/The requirements were changed by someone else and have been reloaded/)).toBeInTheDocument();
        // Read again: the editor shows the list as it is now, both requirements.
        await waitFor(() => expect(within(editor()).getByRole('button', { name: 'Remove Atmospheric' })).toBeInTheDocument());
        expect(within(editor()).getByRole('button', { name: 'Remove Advanced Trauma' })).toBeInTheDocument();
    });

    it('2b: a blocked unit delete sets "kept but unlinked" in weight, as drawn', async () => {
        render(<Console page="structure.units" item="2" />);
        const blocked = await screen.findByTestId('unit-delete-blocked');
        expect(within(blocked).getByText('kept but unlinked').tagName).toBe('STRONG');
    });

    it('While what reads a rank is still being read, its delete claims nothing either way', async () => {
        setReads({ 'structure&reads=rank:9': () => new Promise(() => undefined) });
        render(<Console page="structure.ranks" item="9" />);
        await waitFor(() => expect(within(rail()).getByRole('heading', { name: 'Honorary' })).toBeInTheDocument());
        expect(await within(rail()).findByRole('status', { name: 'Checking usage' })).toBeInTheDocument();
        expect(rail().textContent).not.toMatch(/nothing names it/);
        expect(screen.queryByTestId('rank-delete')).toBeNull();
    });

    it('When what reads a rank could not be read, its delete never claims that nothing names it', async () => {
        setReads({ 'structure&reads=rank:9': () => { throw new Error('down'); } });
        render(<Console page="structure.ranks" item="9" />);
        await waitFor(() => expect(within(rail()).getByRole('heading', { name: 'Honorary' })).toBeInTheDocument());
        await waitFor(() => expect(within(rail()).getAllByText(/Couldn.t load this/).length).toBeGreaterThan(0));
        const del = screen.getByTestId('rank-delete');
        expect(del.textContent).not.toMatch(/nothing names it/);
        expect(del).toHaveTextContent(/Couldn.t check usage/);
        // The delete is still offered: the server checks again and says what holds it.
        expect(within(del).getByRole('button', { name: 'Delete Honorary' })).toBeInTheDocument();
    });

    it('the position editor follows another admin\'s unit change it has not touched: the advice is for the bar the save makes', async () => {
        h.rpc.mockImplementation(async (action: string) => (action === 'admin:preview_position_requirements' ? canvasPositionPreview() : {}));
        const r = render(<Console page="structure.positions" item="11" />);
        await screen.findByTestId('position-editor');
        // Another admin moves Flight Medic to Flight Ops while this editor is open.
        setReads({ structure: () => canvasStructure({ positions: { state: 'ok', data: CANVAS_POSITIONS.map((p) => (p.id === 11 ? { ...p, unitId: 3, requirements: [...p.requirements] } : { ...p, requirements: [...p.requirements] })) } }) });
        h.bundle = { ...h.bundle, ranks: [...(h.bundle.ranks as unknown[])] };
        r.rerender(<Console page="structure.positions" item="11" />);
        await waitFor(() => expect(within(editor()).getByLabelText('Unit')).toHaveValue('3'));
        await chooseMinRank(3);
        await waitFor(() => expect(rpcCalls('admin:preview_position_requirements')).toHaveLength(1));
        expect(rpcCalls('admin:preview_position_requirements')[0]).toEqual({
            positionId: 11, proposed: { unitId: 3, minRankId: 3, requirements: [{ kind: 'certification', certificationId: 1 }] },
        });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save position' })); });
        await waitFor(() => expect(rpcCalls('admin:update_position')).toEqual([{ positionId: 11, minRankId: 3 }]));
    });
});

// ─── The Client ROLE ID ──────────────────────────────────────────────────────────────────────────────────────────

describe('a Client is refused the Structure pages whatever they hold', () => {
    it.each<[ConsolePageId, string | null]>([['structure', null], ['structure.units', '2'], ['structure.ranks', '4'], ['structure.positions', '11'], ['structure.classification', null]])(
        '%s: never drawn for the Client role', async (page, item) => {
            h.roleId = 1;
            render(<Console page={page} item={item} />);
            await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
            expect(document.querySelector(`[data-console-page="${page}"]`)).toBeNull();
            expect(screen.queryByTestId('unit-tree')).toBeNull();
            expect(screen.queryByTestId('rank-ladder')).toBeNull();
            expect(h.readLog).not.toContain('structure');
        },
    );
});

// On a phone the rail and the editor are a sheet, and an edit in them is asked about first.
describe('the phone sheets ask before an edit in them is dropped', () => {
    const cancelOn = async (d: HTMLElement) => { await act(async () => { fireEvent(d, new Event('cancel', { cancelable: true })); }); };
    const asPhone = () => {
        const was = window.matchMedia;
        Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: (q: string) => ({ matches: q === '(max-width: 639.98px)', media: q, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false }) });
        return () => Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: was });
    };
    it.each([
        ['the rank rail', 'structure.ranks', '4'],
        ['the position editor', 'structure.positions', '11'],
    ] as const)('%s: a name typed, Esc asks and Keep holds it', async (_n, page, item) => {
        const restore = asPhone();
        try {
            h.confirm.mockClear();
            render(<Console page={page} item={item} />);
            const dialog = await screen.findByRole('dialog', undefined, { timeout: 20_000 });
            const name = await within(dialog).findByRole('textbox', { name: /^Name/ });
            fireEvent.change(name, { target: { value: 'Changed' } });
            h.confirm.mockResolvedValueOnce(false);
            await cancelOn(dialog);
            expect(h.confirm).toHaveBeenCalledTimes(1);
            expect(h.confirm.mock.calls[0][0]).toMatchObject({ title: 'Discard changes?', confirmText: 'Discard' });
            expect(dialog).toBeInTheDocument();
            expect(name).toHaveValue('Changed');
        } finally {
            restore();
        }
    });
});

// =============================================================================
// One h1, the insignia on the ladder, the blocked delete hidden rather than greyed, a gone rank said where it is
// seen, no note under an empty ladder.
// =============================================================================
describe('2c — Ranks polish', () => {
    it("Units too: the area's header owns the one h1; the tree's count is an h2", async () => {
        render(<Console page="structure.units" />);
        await screen.findByRole('heading', { level: 2, name: /^[0-9,]+ units?$/ });
        const h1s = screen.getAllByRole('heading', { level: 1 });
        expect(h1s).toHaveLength(1);
        expect(h1s[0]).toHaveTextContent('Structure');
    });

    it("the area's header owns the one h1; Ranks is the page's h2", async () => {
        render(<Console page="structure.ranks" item="4" />);
        await waitFor(() => expect(within(rail()).getByRole('heading', { name: 'Lieutenant' })).toBeInTheDocument());
        const h1s = screen.getAllByRole('heading', { level: 1 });
        expect(h1s).toHaveLength(1);
        expect(h1s[0]).toHaveTextContent('Structure');
        expect(screen.getByRole('heading', { level: 2, name: 'Ranks' })).toBeInTheDocument();
    });

    it('each rank wears its insignia on the ladder once any rank has one; none drawn while no rank has one', async () => {
        const { unmount } = render(<Console page="structure.ranks" item="4" />);
        await waitFor(() => expect(within(rail()).getByRole('heading', { name: 'Lieutenant' })).toBeInTheDocument());
        expect(ladder().querySelector('[data-rank-insignia]')).toBeNull();
        unmount();
        setReads({ structure: () => canvasStructure({ ranks: { state: 'ok', data: CANVAS_RANKS.map((x) => (x.id === 4 ? { ...x, iconUrl: 'https://cdn.example.org/lt.webp' } : { ...x })) } }) });
        render(<Console page="structure.ranks" item="4" />);
        await waitFor(() => expect(ladder().querySelectorAll('[data-rank-insignia]')).toHaveLength(LADDER.length));
        expect(ladderRow('Lieutenant').querySelector('[data-rank-insignia]')).toHaveAttribute('data-rank-insignia', 'image');
        expect(ladderRow('Corpsman').querySelector('[data-rank-insignia]')).toHaveAttribute('data-rank-insignia', 'none');
        // The open rank wears it largest, and its form previews it whole, as it will be drawn.
        const open = rail().querySelector('[data-rail-insignia] [data-rank-insignia]') as HTMLElement;
        expect(open).toHaveClass('h-10');
        expect(open.querySelector('img')).toHaveAttribute('src', 'https://cdn.example.org/lt.webp');
        expect(within(rail()).getByTestId('image-field-zone').querySelector('img')).toHaveClass('object-contain');
    });

    it('a blocked delete offers no Delete button at all (hide, never grey): the words and the way out only', async () => {
        render(<Console page="structure.ranks" item="4" />);
        const blocked = await screen.findByTestId('rank-delete-blocked');
        await waitFor(() => expect(blocked).toHaveTextContent(/^Blocked\./));
        expect(within(blocked).queryByRole('button', { name: /^Delete/ })).toBeNull();
        expect(within(blocked).getByRole('button', { name: /in the roster/ })).toBeInTheDocument();
    });

    it('an address naming a rank that is gone says so above the ladder; an empty ladder carries no Advises note', async () => {
        const { unmount } = render(<Console page="structure.ranks" item="999" />);
        const gone = await screen.findByTestId('rank-missing');
        expect(gone).toHaveTextContent('Rank not found');
        expect(gone.compareDocumentPosition(ladder()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(screen.getByText(/“Advises”: positions with this minimum rank/)).toBeInTheDocument();
        unmount();
        setReads({ structure: () => canvasStructure({ ranks: { state: 'ok', data: [] } }) });
        render(<Console page="structure.ranks" />);
        expect(await screen.findByText(/No ranks/)).toBeInTheDocument();
        expect(screen.queryByText(/“Advises”: positions with this minimum rank/)).toBeNull();
    });
});

