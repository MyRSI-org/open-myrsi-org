import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent, act } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ViewGateContext } from '../lib/navManifest';
import { timeBudget } from './helpers/timeBudget';

/**
 * The Overview opens on three store doors. Pins.
 *   - the kit StoreDoor: the store's glyph, its name a link into the store, its figures ("Unavailable", never 0, for a
 *     read that failed; "500+" for a floor), and ONE button, filled only while its count is above 0 (or for a member's
 *     first verb);
 *   - the doors are drawn per gate (the store's own section gates: its permission AND its module), in each store's own
 *     version (the work side for whoever works it), a member never sees a manager's counts or reads, a Client nothing;
 *   - the member's verbs act in two steps: Ask for kit and Withdraw commodities open their form behind a picker over the
 *     store's own server-gated read, Request a craft opens Craftable;
 *   - the counts on the section row, its sheet and the sidebar come from reads already made, and a failed one draws none;
 *   - the kit: TabStrip's per-tab badge word, the section count's word, What's short and What's moving name their store.
 */

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    features: {} as Record<string, unknown>,
    isClient: false,
    subsets: {} as Record<string, unknown>,
    asked: [] as string[],
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => []),
    setActiveView: vi.fn(),
    wh: { stock: [] as unknown[], requests: [] as unknown[] },
    // The bundle's read answers the lengths it landed, as WarehouseProvider's does (the page's verdict reads them).
    refreshWarehouse: async () => ({ stock: h.wh.stock.length, requests: h.wh.requests.length, catalog: h.noCatalog.length }),
    noCatalog: [] as unknown[],
    me: 7,
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => String(s ?? '').slice(0, 10), time: (s?: string | null) => String(s ?? '').slice(11, 16), prefs: {} }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: h.me, name: 'M. Sovik' }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { features: h.features } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: h.setActiveView }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
vi.mock('../contexts/DataCoreContext', () => ({ REALTIME_RECONNECTED_EVENT: 'app:realtime:reconnected' }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], members: [], units: [] }) }));
vi.mock('../contexts/WarehouseContext', () => ({
    // Stable like the provider's own (a fresh function each render would re-run the store's read for ever).
    useWarehouse: () => ({ refreshWarehouse: h.refreshWarehouse, warehouseCatalog: h.noCatalog, warehouseStock: h.wh.stock, warehouseRequests: h.wh.requests }),
}));
vi.mock('../contexts/QuartermasterContext', () => ({
    activePlaces: (ps: Array<{ archivedAt?: string | null }>) => ps.filter((p) => !p.archivedAt),
    useQuartermaster: () => ({ places: [], placesStatus: 'ready', placesArchivedCount: 0, refreshPlaces: async () => undefined }),
}));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: h.isClient, features: h.features, governmentsEnabled: false }),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (s: string) => {
            h.asked.push(s);
            const key = s.split('&')[0];
            const kind = /kind=(\w+)/.exec(s)?.[1];
            const v = h.subsets[kind ? `${key}:${kind}` : key];
            if (v === undefined || v instanceof Error) throw new Error(`Failed to fetch state subset: ${s}`);
            return v;
        },
    },
}));

const { logisticsReach, STORES } = await import('../components/views/logistics/logisticsModel');
const { qmOrgDoor, qmMemberDoor, whOrgDoor, whMemberDoor, bpMemberDoor, bpOrgDoor, bpCount, registryCounts } = await import('../components/views/logistics/hub/doorsModel');
const { kitChoices } = await import('../components/views/quartermaster/qmModel');
const { logisticsCountingStores, STORE_ICON } = await import('../lib/navManifest');
const { LOGISTICS_NAV, visibleSections } = await import('../lib/moduleNav');
const { takeBand } = await import('../components/views/logistics/storeNav');
const { publishStoreCount, readStoreCounts, resetStoreCounts, logisticsTotal, logisticsTotalWords, STORE_COUNT_FRESH_MS } = await import('../hooks/useStoreCounts');
const { StoreDoor, TabStrip, Tally } = await import('../components/shared/ui');
const { SectionMarks } = await import('../components/shared/ui/surface/SectionSheet');
const LogisticsView = (await import('../components/views/logistics/LogisticsView')).default;

const ROOT = join(__dirname, '..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

const ALL_ON = { quartermaster: { enabled: true }, warehouse: { enabled: true }, blueprints: { enabled: true } };
const WH_ONLY = { quartermaster: { enabled: false }, warehouse: { enabled: true }, blueprints: { enabled: false } };
const MEMBER = ['qm:view', 'qm:request', 'warehouse:view', 'warehouse:request', 'blueprint:view', 'blueprint:request'];
const OFFICER = [...MEMBER, 'qm:manage', 'warehouse:manage', 'blueprint:manage', 'blueprint:craft'];
const PERMS = ['qm:view', 'qm:request', 'qm:manage', 'warehouse:view', 'warehouse:request', 'warehouse:manage', 'blueprint:view', 'blueprint:request', 'blueprint:craft', 'blueprint:manage'];
const MODULE_SETS: Record<string, Record<string, unknown>> = {
    all: ALL_ON, whOnly: WH_ONLY,
    qmOnly: { quartermaster: { enabled: true }, warehouse: { enabled: false }, blueprints: { enabled: false } },
    bpOnly: { quartermaster: { enabled: false }, warehouse: { enabled: false }, blueprints: { enabled: true } },
    parentOff: { logistics: { enabled: false }, ...ALL_ON },
};

const on = (features: Record<string, unknown>) => (k: string) => {
    const f = features[k] as { enabled?: boolean } | undefined;
    const parent = features.logistics as { enabled?: boolean } | undefined;
    return f?.enabled === true && parent?.enabled !== false;
};
const gate = (perms: string[], features: Record<string, unknown> = ALL_ON, isClient = false): ViewGateContext => ({
    hasPermission: (p) => perms.includes(p), isClient, features: features as ViewGateContext['features'], governmentsEnabled: false,
});
const reachOf = (perms: string[], features: Record<string, unknown> = ALL_ON, isClient = false) =>
    logisticsReach({ has: (p) => perms.includes(p), on: on(features) as (k: 'quartermaster' | 'warehouse' | 'blueprints') => boolean, isClient });

const NOW = Date.parse('2026-10-06T12:00:00Z');
const ok = <T,>(data: T) => ({ status: 'ok' as const, data, at: NOW });
const failed = { status: 'unavailable' as const, at: NOW };
const mineOf = (issuances: unknown[], overdue = 0, holding = 1) => ({
    issuances: { state: 'ok', data: issuances },
    counts: { state: 'ok', data: { lifetime: { onTime: 3, late: 0, damaged: 0, writtenOff: 0, wiped: 0, holding, overdue }, byEra: [] } },
    era: { state: 'ok', data: { number: 1, name: null, startedAt: null } },
    unitAsks: { state: 'ok', data: [] },
});
let lineId = 100;
const kitLine = (name: string, place: number, condition: string, onHand: number, x: Record<string, unknown> = {}) => ({
    id: ++lineId, organizationId: 'o', catalogId: name.length, catalog: { id: name.length, name, category: 'armor' }, customName: null, locationId: place,
    location: { id: place, name: place === 1 ? 'Main Hangar' : 'Bay 3', type: 'hangar' }, condition, acquiredAt: '', notes: null, isArchived: false,
    quantityOnHand: onHand, quantityOnIssue: 0, createdAt: '', updatedAt: '', ...x,
});
const stockLine = (id: number, name: string, onHand: number, reserved = 0) => ({
    id, organizationId: 'o', catalogId: id, catalog: { id, name, unit: 'SCU', qualityLabel: null }, locationId: 3, location: { id: 3, name: 'Bay 3' },
    notes: null, quantityOnHand: onHand, quantityReserved: reserved, createdAt: '', updatedAt: '',
});

const rpcDefault = async (a: string): Promise<unknown> => {
    if (a === 'warehouse:get_overview') return { totalStocks: h.wh.stock.length, totalOnHand: 0, totalReserved: 0, lowStockCount: 0, openRequestCount: h.wh.requests.length, catalogueCount: 0 };
    if (a === 'qm:get_overview') return { totalItems: 77, distinctSkus: 9, itemsOnIssue: 17, overdueCount: 2, pendingRequests: 6, recentIssuances: [] };
    return [];
};

beforeEach(() => {
    h.perms = new Set(MEMBER);
    h.features = ALL_ON;
    h.isClient = false;
    h.subsets = {};
    h.asked = [];
    h.rpc.mockReset();
    h.rpc.mockImplementation(rpcDefault);
    h.setActiveView.mockReset();
    h.wh = { stock: [], requests: [] };
    h.me = 7;
    resetStoreCounts();
});

// ── The kit part ─────────────────────────────────────────────────────────────────────────────────────────────────
describe('StoreDoor (kit)', () => {
    const base = { icon: 'fa-shield-halved', name: 'Quartermaster', purpose: 'Kit lent to members', onOpen: vi.fn() };
    it('its name is a link into the store; a figure it could not read says Unavailable, a floor its +, a 0 a 0', () => {
        const open = vi.fn();
        render(<StoreDoor {...base} onOpen={open} href="/?view=quartermaster" figures={[
            { key: 'a', label: 'On the shelf', value: null }, { key: 'b', label: 'Signed out', value: 500, floor: true }, { key: 'c', label: 'Overdue', value: 0 },
        ]} />);
        const door = screen.getByRole('article', { name: 'Quartermaster' });
        expect(door.querySelector('[data-door-glyph] i')).toHaveClass('fa-shield-halved');
        const link = within(door).getByRole('link', { name: 'Quartermaster' });
        expect(link).toHaveAttribute('href', '/?view=quartermaster');
        fireEvent.click(link);
        expect(open).toHaveBeenCalled();
        const cells = door.querySelectorAll('[data-tally-item]');
        expect([...cells].map((c) => c.querySelector('dd')?.textContent)).toEqual(['Unavailable', '500+', '0']);
    });

    it('one button, filled only while work waits (or for the page\'s one member verb); quiet at 0 or unknown', () => {
        const { rerender } = render(<StoreDoor {...base} figures={[]} act={{ label: 'Work requests', count: 6, onSelect: vi.fn() }} />);
        expect(screen.getByRole('button', { name: 'Work requests' })).toHaveClass('shadow-accent');
        expect(screen.getByRole('article')).toHaveAttribute('data-waits');
        rerender(<StoreDoor {...base} figures={[]} act={{ label: 'Work requests', count: 0, onSelect: vi.fn() }} />);
        expect(screen.getByRole('button', { name: 'Work requests' })).not.toHaveClass('shadow-accent');
        rerender(<StoreDoor {...base} figures={[]} act={{ label: 'Work requests', count: null, onSelect: vi.fn() }} />);
        expect(screen.getByRole('button', { name: 'Work requests' })).not.toHaveClass('shadow-accent');
        expect(screen.getByRole('article')).not.toHaveAttribute('data-waits');
        rerender(<StoreDoor {...base} figures={[]} act={{ label: 'Ask for kit', count: null, primary: true, onSelect: vi.fn() }} />);
        expect(screen.getByRole('button', { name: 'Ask for kit' })).toHaveClass('shadow-accent');
        expect(screen.getAllByRole('button')).toHaveLength(1);
    });

    it('while its reads are out the figures are shapes, never a number or a word, as many across as it has figures', () => {
        render(<StoreDoor {...base} loading figures={[{ key: 'a', label: 'On the shelf', value: null }]} />);
        expect(screen.getByLabelText('Loading Quartermaster')).toHaveAttribute('aria-busy', 'true');
        expect(screen.getByLabelText('Loading Quartermaster')).toHaveClass('grid-cols-1');
        expect(screen.queryByText('Unavailable')).toBeNull();
    });

    it('the button has one place on every door: under the work line, at the right; side by side the doors share their rows', () => {
        render(<StoreDoor {...base} aligned figures={[]} lines={<p>Nothing waiting on you.</p>} act={{ label: 'Work requests', count: 0, onSelect: vi.fn() }} />);
        const work = document.querySelector('[data-door-work]') as HTMLElement;
        expect(work).toHaveClass('flex-col');
        expect(within(work).getByRole('button', { name: 'Work requests' })).toHaveClass('self-end');
        expect(screen.getByRole('article')).toHaveClass('md:grid-rows-subgrid', 'md:row-span-3');
    });

    it('is exported from the kit and shown in the Logistics kit preview', () => {
        expect(src('components/shared/ui/index.ts')).toMatch(/export \{ default as StoreDoor, DOOR_ROWS \} from '\.\/surface\/StoreDoor'/);
        expect(src('components/shared/ui/surface/KitPreviewLogistics.tsx')).toMatch(/<StoreDoor\b/);
    });
});

describe('Tally (kit): cells, floors and a count it could not read', () => {
    it('cells lay the figures on one row with a hairline between; null is Unavailable, never 0', () => {
        render(<Tally layout="cells" tick="none" items={[{ key: 'a', label: 'Held', value: 1200 }, { key: 'b', label: 'Places', value: null }, { key: 'c', label: 'Asks', value: 3, floor: true }]} />);
        const dl = document.querySelector('[data-tally]') as HTMLElement;
        expect(dl).toHaveAttribute('data-tally-layout', 'cells');
        expect(dl).toHaveClass('grid', 'grid-cols-3');
        expect([...dl.querySelectorAll('dd')].map((d) => d.textContent)).toEqual(['1,200', 'Unavailable', '3+']);
    });

    it('a cell with somewhere to go is a button named for its label, figure and where it goes; a long figure wraps in its cell', () => {
        const open = vi.fn();
        render(<Tally layout="cells" tick="none" items={[{ key: 'o', label: 'Overdue', value: 2, onSelect: open, selectWords: 'See the overdue kit' }, { key: 'h', label: 'Held', value: 1234567 }]} />);
        const target = screen.getByRole('button', { name: 'Overdue 2, See the overdue kit' });
        expect(target).toHaveTextContent(/^2$/);
        fireEvent.click(target);
        expect(open).toHaveBeenCalled();
        expect(document.querySelector('[data-tally-item="h"] dd')).toHaveClass('[overflow-wrap:anywhere]');
        expect(document.querySelector('[data-tally-item="h"] button')).toBeNull();
    });
});

describe('TabStrip and the section marks say what a count counts', () => {
    it('a tab\'s own badge word ("My record 1 overdue"); a warn count without one is "waiting"; a quiet count is the number', () => {
        render(<TabStrip aria-label="pages" value="a" onChange={vi.fn()} items={[
            { key: 'a', label: 'Requests', badge: 3, tone: 'warn' },
            { key: 'b', label: 'My record', badge: 1, tone: 'warn', badgeWord: 'overdue' },
            { key: 'c', label: 'Stock', badge: 4 },
        ]} />);
        expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Requests 3 waiting', 'My record 1 overdue', 'Stock 4']);
        expect(screen.getByRole('tab', { name: 'My record 1 overdue' })).toBeInTheDocument();
        // The tab's own word is drawn in the pill (seen, not only heard); "waiting" stays for a screen reader.
        expect(screen.getByRole('tab', { name: /^My record/ }).querySelector('[data-tab-count-word]')).toHaveTextContent('overdue');
        expect(screen.getByRole('tab', { name: /^Requests/ }).querySelector('[data-tab-count-word]')).toBeNull();
    });

    it('a tab count from a cut list is a floor, and an overdue count is red', () => {
        render(<TabStrip aria-label="pages" value="a" onChange={vi.fn()} items={[{ key: 'a', label: 'My record', badge: 3, tone: 'risk', badgeWord: 'overdue', badgeFloor: true }]} />);
        const count = screen.getByRole('tab').querySelector('[data-tab-count]') as HTMLElement;
        expect(count).toHaveTextContent('3+ overdue');
        expect(count).toHaveClass('text-risk');
    });

    it('a section count draws its word, "waiting" (heard) when it has none; overdue is red; a floor its +', () => {
        const { container } = render(<>
            <SectionMarks section={{ count: 2, urgent: true, countWord: 'overdue', countTone: 'risk' }} />
            <SectionMarks section={{ count: 5, urgent: true, countFloor: true }} />
        </>);
        const marks = [...container.querySelectorAll('[data-section-count]')];
        expect(marks.map((c) => c.textContent)).toEqual(['2 overdue', '5+ waiting']);
        expect(marks[0]).toHaveClass('text-risk');
        expect(marks[0].querySelector('[data-section-count-word]')).toHaveTextContent('overdue');
        expect(marks[1]).toHaveClass('text-warn');
        expect(marks[1].querySelector('[data-section-count-word]')).toBeNull();
    });
});

// ── Who gets which door ───────────────────────────────────────────────────────────────────────────────────────────
describe('the doors stand on the stores\' own gates', () => {
    const subsets = (xs: string[]): string[][] => xs.reduce<string[][]>((acc, x) => [...acc, ...acc.map((a) => [...a, x])], [[]]);

    it('a door for exactly the stores whose section the viewer may open, its version the work side for whoever works it', () => {
        for (const [name, features] of Object.entries(MODULE_SETS)) {
            for (const perms of subsets(PERMS)) {
                const r = reachOf(perms, features);
                const sections = new Set(visibleSections(LOGISTICS_NAV, gate(perms, features)).map((s) => s.key));
                for (const s of STORES) {
                    const label = `${name} [${perms.join(',')}] ${s}`;
                    if (r.version === 'none') { expect(r.doors[s], label).toBeNull(); continue; }
                    expect(r.doors[s] !== null, label).toBe(sections.has(s));
                    if (r.doors[s] === null) continue;
                    const works = s === 'quartermaster' ? perms.includes('qm:manage')
                        : s === 'warehouse' ? perms.includes('warehouse:manage')
                            : perms.includes('blueprint:craft') || perms.includes('blueprint:manage');
                    expect(r.doors[s], label).toBe(works ? 'org' : 'member');
                }
                // The section counts are the doors' work: Quartermaster for every door, the others for whoever works them.
                const counting = logisticsCountingStores(gate(perms, features));
                const expected = r.version === 'none' ? [] : STORES.filter((s) => (s === 'quartermaster' ? r.doors[s] !== null : r.doors[s] === 'org'));
                expect(counting, `${name} [${perms.join(',')}]`).toEqual(expected);
            }
        }
    });

    it('a Client has no doors and no counts', () => {
        const r = reachOf(['blueprint:view', 'blueprint:request'], ALL_ON, true);
        expect(STORES.map((s) => r.doors[s])).toEqual([null, null, null]);
        expect(logisticsCountingStores(gate(['blueprint:view', 'blueprint:request'], ALL_ON, true))).toEqual([]);
    });

    it('each door wears its store\'s glyph from the one map, never its own', () => {
        const doors = src('components/views/logistics/hub/StoreDoors.tsx');
        expect(doors).toMatch(/icon=\{STORE_ICON\[d\.store\]\}/);
        expect(doors).not.toMatch(/fa-shield-halved|fa-boxes-stacked|fa-scroll/);
        expect(STORE_ICON).toEqual({ quartermaster: 'fa-shield-halved', warehouse: 'fa-boxes-stacked', blueprints: 'fa-scroll' });
    });
});

// ── The doors' rules ──────────────────────────────────────────────────────────────────────────────────────────────
describe('what each door says', () => {
    it('a quartermaster\'s: the shelf, signed out, overdue, the queue as the work; a failed figure read is Unavailable, never 0', () => {
        const q = qmOrgDoor({ figures: failed, queue: ok({ rows: [], total: 6 }), overdue: ok({ rows: [], total: 2 }), now: NOW });
        expect(q.figures.map((f) => [f.label, f.value])).toEqual([['On the shelf', null], ['Signed out', null], ['Overdue', 2]]);
        expect(q.act).toEqual({ kind: 'view', view: 'quartermaster-requests', label: 'Work requests', count: 6 });
        expect(q.lines[0]).toMatchObject({ lead: '6 kit requests', text: ' wait on you.' });
        // Without qm:view the figures are not read at all: left out, not Unavailable.
        const blind = qmOrgDoor({ figures: null, queue: failed, overdue: ok({ rows: [], total: 0 }), now: NOW });
        expect(blind.figures.map((f) => f.label)).toEqual(['Overdue']);
        expect(blind.act).toMatchObject({ count: null });
        expect(blind.lines).toEqual([{ text: "Couldn't read the kit requests." }]);
    });

    it('a member\'s: with you, overdue, waiting, and never a quartermaster\'s count', () => {
        const due = new Date(NOW - 9 * 864e5).toISOString();
        const m = qmMemberDoor({ mine: ok(mineOf([
            { id: 1, status: 'active', quantity: 1, isOverdue: true, dueBackAt: due, inventory: { catalog: { name: 'P4-AR carbine' } } },
            { id: 2, status: 'requested', quantity: 1, inventory: { catalog: { name: 'Flight suit' } } },
        ], 1, 2) as never), canAsk: true, now: NOW });
        expect(m.figures.map((f) => [f.label, f.value])).toEqual([['With you', 2], ['Overdue', 1], ['Waiting', 1]]);
        expect(m.lines[0]).toEqual({ lead: 'P4-AR carbine', tone: 'risk', text: ' is 9 days over. Hand it to a quartermaster.', link: { label: 'Open your record', view: 'quartermaster-record' } });
        expect(m.act).toEqual({ kind: 'ask', label: 'Ask for kit' });
        expect(m.verb).toBe('Ask, and a quartermaster signs it out.');
        // Every figure opens the member's own record (their kit), never a quartermaster's page.
        expect(m.figures.map((f) => f.to?.view)).toEqual(['quartermaster-record', 'quartermaster-record', 'quartermaster-record']);
        expect(JSON.stringify(m)).not.toMatch(/Work requests|quartermaster-requests/);
        const cannot = qmMemberDoor({ mine: failed, canAsk: false, now: NOW });
        expect(cannot.act).toBeNull();
        expect(cannot.verb).toBeNull();
        expect(cannot.figures.map((f) => f.value)).toEqual([null, null, null]);
    });

    it('a member\'s kit whose issuances could not be read never says "Nothing waiting": the overdue count still speaks', () => {
        const partOf = (overdue: number) => ({
            issuances: { state: 'unavailable' },
            counts: { state: 'ok', data: { lifetime: { holding: 2, overdue, onTime: 0, late: 0, damaged: 0, writtenOff: 0 } } },
            unitAsks: { state: 'ok', data: [] },
        });
        const late = qmMemberDoor({ mine: ok(partOf(2) as never), canAsk: true, now: NOW });
        expect(late.lines).toEqual([{ lead: '2 overdue', tone: 'risk', text: '. Hand it to a quartermaster.', link: { label: 'Open your record', view: 'quartermaster-record' } }]);
        const quiet = qmMemberDoor({ mine: ok(partOf(0) as never), canAsk: true, now: NOW });
        expect(quiet.lines).toEqual([{ text: "Couldn't read your kit." }]);
        expect(quiet.figures.map((f) => f.value)).toEqual([2, 0, null]);
    });

    it('a quartermaster\'s Overdue and Signed out open Requests on their band', () => {
        const q = qmOrgDoor({ figures: ok({ totalItems: 1, itemsOnIssue: 1, overdueCount: 0, pendingRequests: 0 } as never), queue: ok({ rows: [], total: 0 }), overdue: ok({ rows: [], total: 1 }), now: NOW });
        expect(q.figures.map((f) => [f.key, f.to?.view ?? null, f.to?.band ?? null])).toEqual([
            ['shelf', null, null], ['out', 'quartermaster-requests', 'onissue'], ['overdue', 'quartermaster-requests', 'chasing'],
        ]);
    });

    it('the warehouse: a cut stock read makes held and places floors; the withdrawals waiting are a manager\'s work', () => {
        const w = whOrgDoor({
            stock: { status: 'ok', stock: [stockLine(1, 'Agricium', 1200)] as never, requests: [{ id: 'a', status: 'pending', requestedQuantity: 300, requestedByUserId: 9, stock: { catalog: { unit: 'SCU' } } }] as never, stockCut: true },
            short: ok({ rows: [], total: 3, levelled: 4, kind: 'commodity' } as never),
            now: NOW,
        });
        expect(w.figures.map((f) => [f.label, f.value, f.floor ?? false])).toEqual([['SCU held', 1200, true], ['Places', 1, true], ['Below level', 3, false]]);
        expect(w.act).toEqual({ kind: 'view', view: 'warehouse-withdrawals', label: 'Approve withdrawals', count: 1 });
        expect(w.lines[0]).toMatchObject({ lead: '1 withdrawal', text: ' to approve, 300 SCU in all.' });
        // The oldest wait rides the line (the old Overview's queue row said it).
        const aged = whOrgDoor({
            stock: { status: 'ok', stock: [] as never, requests: [{ id: 'b', status: 'pending', requestedQuantity: 5, requestedByUserId: 9, createdAt: new Date(NOW - 3 * 864e5).toISOString(), stock: { catalog: { unit: 'SCU' } } }] as never, stockCut: false },
            short: null, now: NOW,
        });
        expect(aged.lines[0].text).toBe(' to approve, 5 SCU in all. Oldest waiting 3 days.');
        const down = whOrgDoor({ stock: { status: 'unavailable', stock: [], requests: [], stockCut: false }, short: failed, now: NOW });
        expect(down.figures.map((f) => f.value)).toEqual([null, null, null]);
        expect(down.act).toMatchObject({ count: null });
    });

    it('a member who cannot withdraw gets no asks figure and no "Nothing waiting": no figure about a verb they do not have', () => {
        const stock = { status: 'ok' as const, stock: [stockLine(1, 'Agricium', 1200)] as never, requests: [] as never, stockCut: false };
        const plain = whMemberDoor({ stock, meId: 7, canWithdraw: false });
        expect(plain.figures.map((f) => f.label)).toEqual(['SCU held', 'Places']);
        expect(plain.lines).toEqual([]);
        expect(plain.act).toBeNull();
        const asker = whMemberDoor({ stock, meId: 7, canWithdraw: true });
        expect(asker.figures.map((f) => f.label)).toEqual(['SCU held', 'Places', 'Your asks']);
        expect(asker.lines).toEqual([{ text: 'Nothing waiting on you.' }]);
    });

    it('blueprints: a name offered twice is one thing to craft; a full read is a floor; the board is a crafter\'s work', () => {
        expect(registryCounts([
            { itemName: 'Pembroke helmet', ownerId: 1, offersCrafting: true }, { itemName: ' pembroke HELMET', ownerId: 2, offersCrafting: true },
            { itemName: 'Coda pistol', ownerId: 1, offersCrafting: true }, { itemName: 'Atlas', ownerId: 3, offersCrafting: false },
        ])).toEqual({ craftable: 2, crafters: 2 });
        const member = bpMemberDoor({ registry: ok({ rows: [], capped: true }), crafts: ok([{ id: 1, requesterId: 7, status: 'claimed', quantity: 1, itemName: 'Quantum drive', crafter: { name: 'K. Arven' } }] as never), craftsCap: 200, meId: 7, canRequest: true });
        expect(member.figures.map((f) => [f.label, f.value, f.floor ?? false])).toEqual([['Craftable', 0, true], ['Crafters', 0, true], ['Your asks', 1, false]]);
        expect(member.lines[0]).toEqual({ lead: '1× Quantum drive', text: ' claimed by K. Arven.' });
        expect(member.act).toEqual({ kind: 'view', view: 'blueprints-craftable', label: 'Request a craft', count: null });
        // A crafter's door counts their bench, the section's own figure, and its button fills on that same count.
        const crafter = bpOrgDoor({
            board: ok({ rows: [{ id: 2, status: 'open', createdAt: new Date(NOW).toISOString() }] as never, capped: true }),
            crafts: ok([{ id: 3, status: 'ready', crafterId: 7 }, { id: 4, status: 'claimed', crafterId: 7 }, { id: 5, status: 'ready', crafterId: 8 }] as never),
            craftsCap: 200, meId: 7, now: NOW,
        });
        expect(crafter.figures.map((f) => [f.label, f.value, f.floor ?? false])).toEqual([['Unclaimed', 1, true], ['Your bench', 2, false], ['Ready', 1, false]]);
        expect(crafter.act).toEqual({ kind: 'view', view: 'blueprints', label: 'Open the board', count: 2 });
        expect(bpCount(ok([{ id: 3, status: 'ready', crafterId: 7 }, { id: 4, status: 'claimed', crafterId: 7 }] as never), 7, 200)).toEqual({ n: 2, urgent: true });
        expect(crafter.lines[0]).toEqual({ lead: '2 on your bench', tone: 'warn', text: ', 1 ready to hand over.' });
        // An officer with nothing on their bench: a quiet button and no section count, whatever waits on the board.
        const officer = bpOrgDoor({ board: ok({ rows: [{ id: 2, status: 'open', createdAt: new Date(NOW).toISOString() }] as never, capped: false }), crafts: ok([] as never), craftsCap: 200, meId: 1, now: NOW });
        expect(officer.act).toMatchObject({ count: 0 });
        expect(officer.lines[0]).toMatchObject({ lead: '1 unclaimed' });
        expect(officer.lines[0].tone).toBeUndefined();
        // A full craft read is a floor, and a member's own asks from it never say "nothing".
        const cut = bpMemberDoor({ registry: ok({ rows: [], capped: false }), crafts: ok(Array.from({ length: 200 }, (_, i) => ({ id: i, requesterId: 8, status: 'open' })) as never), craftsCap: 200, meId: 7, canRequest: true });
        expect(cut.lines).toEqual([]);
        expect(cut.figures.find((f) => f.key === 'asks')).toMatchObject({ value: 0, floor: true });
        const browse = bpMemberDoor({ registry: ok({ rows: [], capped: false }), crafts: ok([] as never), craftsCap: 200, meId: 7, canRequest: false });
        expect(browse.figures.map((f) => f.label)).toEqual(['Craftable', 'Crafters']);
    });

    it('the picker offers the armoury\'s lines as the armoury does: grouped by item and place, only what is on the shelf, its count the line asked against', () => {
        const rows = [
            kitLine('Ballistic armour', 1, 'used', 2), kitLine('Ballistic armour', 1, 'pristine', 4), kitLine('Ballistic armour', 3, 'pristine', 0),
            kitLine('Cure pack', 1, 'pristine', 3, { isArchived: true }), kitLine('Coda pistol', 3, 'damaged', 1),
        ];
        const choices = kitChoices(rows as never);
        // The row says what the form will: 4 Good on the shelf, never the 6 across both conditions.
        expect(choices.map((c) => [c.name, c.placeName, c.onShelf, c.line.condition, c.line.quantityOnHand])).toEqual([
            ['Ballistic armour', 'Main Hangar', 4, 'pristine', 4], ['Coda pistol', 'Bay 3', 1, 'damaged', 1],
        ]);
    });
});

// ── The Overview, rendered ────────────────────────────────────────────────────────────────────────────────────────
const doorNames = () => [...document.querySelectorAll('[data-store-door] h2')].map((x) => x.textContent);

describe('the Overview opens on the doors', () => {
    it('a member of an org with only Warehouse on gets one door, and nothing names a store that is off', async () => {
        h.features = WH_ONLY;
        h.wh = { stock: [stockLine(1, 'Agricium', 1200)], requests: [] };
        render(<LogisticsView page="hub" />);
        await waitFor(() => expect(doorNames()).toEqual(['Warehouse']));
        expect(document.body.textContent).not.toMatch(/quartermaster|blueprint|craft|kit\b/i);
        expect(h.rpc.mock.calls.map(([a]) => a)).not.toContain('qm:get_overview');
    });

    it('a member\'s doors carry what is theirs and their verbs, never a manager\'s counts or reads; the first verb is the one filled button', async () => {
        h.subsets = { qm_mine: mineOf([]) };
        h.wh = { stock: [stockLine(1, 'Agricium', 1200)], requests: [] };
        render(<LogisticsView page="hub" />);
        await waitFor(() => expect(doorNames()).toEqual(['Quartermaster', 'Warehouse', 'Blueprints']));
        expect(screen.queryByRole('button', { name: /Work requests|Approve withdrawals|Open the board/ })).toBeNull();
        const verbs = ['Ask for kit', 'Withdraw commodities', 'Request a craft'].map((n) => screen.getByRole('button', { name: n }));
        expect(verbs.map((b) => b.classList.contains('shadow-accent'))).toEqual([true, false, false]);
        const rpcs = h.rpc.mock.calls.map(([a]) => a);
        expect(rpcs).not.toContain('qm:get_overview');
        expect(h.asked.some((s) => /^qm_queue|^qm_overdue|^warehouse_requests/.test(s))).toBe(false);
        fireEvent.click(screen.getByRole('button', { name: 'Request a craft' }));
        expect(h.setActiveView).toHaveBeenCalledWith('blueprints-craftable');
    });

    it('a manager\'s doors: each store\'s work as its button, filled while it waits; the figures from one aggregate', async () => {
        h.perms = new Set(OFFICER);
        h.subsets = {
            'logistics_short:kit': { kind: 'kit', rows: [], total: 0, levelled: 0, meta: { cap: 12, returned: 0, saturated: false, oldestIncludedAt: null } },
            'logistics_short:commodity': { kind: 'commodity', rows: [], total: 3, levelled: 3, meta: { cap: 12, returned: 0, saturated: false, oldestIncludedAt: null } },
            qm_queue: { rows: [], total: 6 }, qm_overdue: { rows: [], total: 2 },
            logistics_movements: { rows: [], next: null, windowDays: 30, kinds: ['kit'] }, logistics_work: { since: new Date().toISOString(), rows: [], kinds: [] },
        };
        render(<LogisticsView page="hub" />);
        const qm = await screen.findByTestId('door-quartermaster');
        await waitFor(() => expect([...qm.querySelectorAll('dd')].map((d) => d.textContent)).toEqual(['77', '17', '2']));
        expect(within(qm).getByRole('button', { name: 'Work requests' })).toHaveClass('shadow-accent');
        fireEvent.click(within(qm).getByRole('button', { name: 'Work requests' }));
        expect(h.setActiveView).toHaveBeenCalledWith('quartermaster-requests');
        expect(within(screen.getByTestId('door-warehouse')).getByRole('button', { name: 'Approve withdrawals' })).not.toHaveClass('shadow-accent');
        expect(within(screen.getByTestId('door-blueprints')).getByRole('button', { name: 'Open the board' })).toBeInTheDocument();
        expect(h.rpc).toHaveBeenCalledWith('qm:get_overview', {});
        // The panel the doors replaced is gone; every count it showed is on a door.
        expect(screen.queryByRole('region', { name: "What's pending" })).toBeNull();
        expect(src('components/views/logistics/hub/OrgHub.tsx')).not.toMatch(/PendingPanel/);
        expect(src('components/views/logistics/hub/MemberHub.tsx')).not.toMatch(/CanDo|What you can do/);
        // A figure with somewhere to go opens it: Overdue lands on Requests' overdue band.
        fireEvent.click(within(qm).getByRole('button', { name: 'Overdue 2, See the overdue kit' }));
        expect(h.setActiveView).toHaveBeenLastCalledWith('quartermaster-requests');
        expect(takeBand('quartermaster-requests')).toBe('chasing');
        // One purpose per store, the section's own (the section sheet says the same words).
        expect(qm).toHaveTextContent('Kit the org lends out');
        // Side by side, the doors share their rows, so figures and buttons sit level.
        expect(qm).toHaveClass('md:grid-rows-subgrid');
    });

    it('a door whose read failed says so on its figures, never a 0', async () => {
        h.perms = new Set(OFFICER);
        h.rpc.mockImplementation(async (a: string) => (a === 'qm:get_overview' ? Promise.reject(new Error('down')) : rpcDefault(a)));
        h.subsets = { qm_queue: { rows: [], total: 0 }, qm_overdue: { rows: [], total: 0 } };
        render(<LogisticsView page="hub" />);
        const qm = await screen.findByTestId('door-quartermaster');
        await waitFor(() => expect([...qm.querySelectorAll('dd')].map((d) => d.textContent)).toEqual(['Unavailable', 'Unavailable', '0']));
    });
});

// ── The verbs ─────────────────────────────────────────────────────────────────────────────────────────────────────
describe('a member asks in two steps from the Overview', () => {
    it('Ask for kit: the picker reads the armoury\'s own read, a pick opens the form, Ask sends it against the best line', async () => {
        h.subsets = { qm_mine: mineOf([]) };
        const rows = [kitLine('Ballistic armour', 1, 'used', 2), kitLine('Ballistic armour', 1, 'pristine', 4), kitLine('Flight suit', 3, 'pristine', 0)];
        const best = rows[1].id;
        h.rpc.mockImplementation(async (a: string, p?: unknown) => (a === 'qm:list_inventory' ? rows : a === 'qm:request_issuance' ? { id: 1, p } : rpcDefault(a)));
        render(<LogisticsView page="hub" />);
        fireEvent.click(await screen.findByTestId('door-quartermaster-act'));
        const dialog = await screen.findByTestId('ask-dialog');
        const list = await within(dialog).findByRole('list', { name: 'Kit you can ask for' });
        // The armoury's own read at the armoury's own size.
        expect(h.rpc).toHaveBeenCalledWith('qm:list_inventory', { search: undefined, includeArchived: false, limit: 1000 });
        // Only what has some on the shelf; its count is the line asked against (the form says the same); never a wider
        // read (no issuances, no other member's kit).
        expect(within(list).getAllByRole('button').map((b) => b.textContent)).toEqual([expect.stringMatching(/^Ballistic armourMain Hangar · Good4 on the shelf/)]);
        // The search is the kit's (the filter bar's own field: glyph, placeholder).
        expect(screen.getByTestId('picker-search')).toHaveAttribute('placeholder', 'Item name');
        expect(h.rpc.mock.calls.map(([a]) => a)).not.toContain('qm:list_issuances');
        // The keyboard: Down from the search lands on the first line.
        fireEvent.keyDown(screen.getByTestId('picker-search'), { key: 'ArrowDown' });
        expect(document.activeElement).toBe(within(list).getAllByRole('button')[0]);
        fireEvent.click(within(list).getAllByRole('button')[0]);
        expect(await within(screen.getByTestId('ask-dialog')).findByRole('heading', { name: 'Ask for Ballistic armour' })).toBeInTheDocument();
        expect(within(screen.getByTestId('ask-dialog')).getByText('4 on the shelf')).toBeInTheDocument();
        await act(async () => { fireEvent.submit(screen.getByTestId('ask-dialog').querySelector('form')!); });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('qm:request_issuance', { inventoryId: best, quantity: 1, notes: undefined }));
    }, timeBudget(20000));

    it('a picker read that filled its size never says the shelf is empty', async () => {
        h.subsets = { qm_mine: mineOf([]) };
        const empty = Array.from({ length: 1000 }, (_, i) => kitLine(`Line ${i}`, 1, 'pristine', 0));
        h.rpc.mockImplementation(async (a: string) => (a === 'qm:list_inventory' ? empty : rpcDefault(a)));
        render(<LogisticsView page="hub" />);
        fireEvent.click(await screen.findByTestId('door-quartermaster-act'));
        const dialog = await screen.findByTestId('ask-dialog');
        expect(await within(dialog).findByText(/None of the newest 1,000 lines has any on the shelf/)).toBeInTheDocument();
        expect(within(dialog).queryByText(/Nothing on the shelf/)).toBeNull();
    }, timeBudget(20000));

    it('Pick another goes back to the list; a failed list says so with Try again, never an empty one', async () => {
        h.subsets = { qm_mine: mineOf([]) };
        let fail = true;
        h.rpc.mockImplementation(async (a: string) => {
            if (a === 'qm:list_inventory') { if (fail) throw new Error('down'); return [kitLine('Coda pistol', 1, 'pristine', 2)]; }
            return rpcDefault(a);
        });
        render(<LogisticsView page="hub" />);
        fireEvent.click(await screen.findByTestId('door-quartermaster-act'));
        const dialog = await screen.findByTestId('ask-dialog');
        expect(await within(dialog).findByText("Couldn't read the list.")).toBeInTheDocument();
        expect(within(dialog).queryByText(/Nothing on the shelf/)).toBeNull();
        fail = false;
        fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
        fireEvent.click(await within(dialog).findByRole('button', { name: /Coda pistol/ }));
        fireEvent.click(await within(screen.getByTestId('ask-dialog')).findByTestId('ask-repick'));
        expect(await within(screen.getByTestId('ask-dialog')).findByRole('list', { name: 'Kit you can ask for' })).toBeInTheDocument();
    }, timeBudget(20000));

    it('Withdraw commodities: the picker holds the Warehouse store\'s own lines with some free, a pick opens the form', async () => {
        h.subsets = { qm_mine: mineOf([]) };
        h.wh = { stock: [stockLine(1, 'Agricium', 1200, 200), stockLine(2, 'Laranite', 50, 50)], requests: [] };
        render(<LogisticsView page="hub" />);
        fireEvent.click(await screen.findByTestId('door-warehouse-act'));
        const dialog = await screen.findByTestId('withdraw-dialog');
        const list = await within(dialog).findByRole('list', { name: 'Stock you can draw from' });
        expect(within(list).getAllByRole('button').map((b) => b.textContent)).toEqual([expect.stringMatching(/^AgriciumBay 31,000 SCU free/)]);
        fireEvent.click(within(list).getAllByRole('button')[0]);
        // The hint says free, and the form holds to it (an approval can meet no more).
        fireEvent.change(await screen.findByTestId('withdraw-qty'), { target: { value: '1100' } });
        await act(async () => { fireEvent.submit(screen.getByTestId('withdraw-dialog').querySelector('form')!); });
        expect(await within(screen.getByTestId('withdraw-dialog')).findByText('Only 1,000 SCU free. The rest of the 1,200 on hand is held for other asks.')).toBeInTheDocument();
        expect(h.rpc.mock.calls.map(([a]) => a)).not.toContain('warehouse:request_withdrawal');
        fireEvent.change(screen.getByTestId('withdraw-qty'), { target: { value: '300' } });
        await act(async () => { fireEvent.submit(screen.getByTestId('withdraw-dialog').querySelector('form')!); });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('warehouse:request_withdrawal', { stockId: 1, requestedQuantity: 300, reasonCategory: 'sale', reasonNotes: undefined }));
    }, timeBudget(20000));

    it('a viewer who cannot ask has no verb at all (hidden, never greyed)', async () => {
        h.perms = new Set(['qm:view', 'warehouse:view', 'blueprint:view']);
        h.subsets = { qm_mine: mineOf([]) };
        render(<LogisticsView page="hub" />);
        await waitFor(() => expect(doorNames()).toEqual(['Quartermaster', 'Warehouse', 'Blueprints']));
        expect(screen.queryByRole('button', { name: /Ask for kit|Withdraw commodities|Request a craft/ })).toBeNull();
        for (const b of screen.getAllByRole('button')) expect(b).not.toBeDisabled();
    });
});

// ── Counts on the section row, its sheet and the sidebar ─────────────────────────────────────────────────────────
describe('counts come from reads already made', () => {
    afterEach(() => { vi.useRealTimers(); });

    it('the Overview\'s reads light each store\'s section: a member\'s overdue kit, read as "overdue"', async () => {
        h.subsets = { qm_mine: mineOf([], 1) };
        render(<LogisticsView page="hub" />);
        const row = (await screen.findByRole('navigation', { name: 'Logistics' })).querySelector('[data-module-sections]') as HTMLElement;
        await waitFor(() => expect(within(row).getByRole('link', { name: 'Quartermaster 1 overdue' })).toBeInTheDocument());
        // A member's warehouse and blueprints carry no count of anyone else's work.
        expect(within(row).getByRole('link', { name: 'Warehouse' }).querySelector('[data-section-count]')).toBeNull();
        expect(readStoreCounts('7')).toEqual({ quartermaster: { n: 1, urgent: true, word: 'overdue', tone: 'risk' } });
        // Overdue is drawn red, with its word in sight.
        const mark = within(row).getByRole('link', { name: 'Quartermaster 1 overdue' }).querySelector('[data-section-count]') as HTMLElement;
        expect(mark).toHaveClass('text-risk');
        expect(mark.querySelector('[data-section-count-word]')).toHaveTextContent('overdue');
    });

    it('a manager\'s queues; a read that failed takes its count out', async () => {
        h.perms = new Set(OFFICER);
        h.me = 1;
        h.subsets = { qm_queue: new Error('down'), qm_overdue: { rows: [], total: 0 } };
        h.wh = { stock: [], requests: [{ id: 'a', status: 'pending', requestedQuantity: 1, requestedByUserId: 9 }, { id: 'b', status: 'approved', requestedQuantity: 1, requestedByUserId: 9 }] };
        h.rpc.mockImplementation(async (a: string) => (a === 'blueprint:list_requests' ? [{ id: 1, crafterId: 1, status: 'claimed', quantity: 1, itemName: 'Rifle', crafter: { name: 'D. Okonkwo' } }] : rpcDefault(a)));
        publishStoreCount('1', 'quartermaster', { n: 9, urgent: true });
        render(<LogisticsView page="hub" />);
        await waitFor(() => expect(readStoreCounts('1')).toEqual({ warehouse: { n: 1, urgent: true, word: undefined }, blueprints: { n: 1, urgent: true, word: undefined } }));
        const row = screen.getByRole('navigation', { name: 'Logistics' }).querySelector('[data-module-sections]') as HTMLElement;
        expect(within(row).getByRole('link', { name: /^Quartermaster/ }).querySelector('[data-section-count]')).toBeNull();
        expect(within(row).getByRole('link', { name: 'Warehouse 1 waiting' })).toBeInTheDocument();
    });

    it('a count lives ten minutes after its read, belongs to its viewer, and a failed read removes it', () => {
        vi.useFakeTimers();
        publishStoreCount('7', 'warehouse', { n: 2, urgent: true });
        expect(readStoreCounts('7').warehouse?.n).toBe(2);
        expect(readStoreCounts('8')).toEqual({});
        vi.advanceTimersByTime(STORE_COUNT_FRESH_MS - 1000);
        publishStoreCount('7', 'warehouse', { n: 2, urgent: true });
        vi.advanceTimersByTime(STORE_COUNT_FRESH_MS - 1000);
        expect(readStoreCounts('7').warehouse?.n).toBe(2);
        vi.advanceTimersByTime(2000);
        expect(readStoreCounts('7').warehouse).toBeUndefined();
        publishStoreCount('7', 'blueprints', { n: 1, urgent: true });
        publishStoreCount('7', 'blueprints', null);
        expect(readStoreCounts('7').blueprints).toBeUndefined();
        publishStoreCount('7', 'quartermaster', { n: 3, urgent: true });
        publishStoreCount('8', 'warehouse', { n: 1, urgent: true });
        expect(readStoreCounts('8')).toEqual({ warehouse: { n: 1, urgent: true, word: undefined } });
        expect(readStoreCounts('7')).toEqual({});
    });

    it('the sidebar total sums the stores that count for the viewer, a floor while one is unread, nothing at none', () => {
        expect(logisticsTotal({}, ['quartermaster'])).toBeNull();
        expect(logisticsTotal({ quartermaster: { n: 0, urgent: true } }, ['quartermaster'])).toBeNull();
        const both = logisticsTotal({ quartermaster: { n: 2, urgent: true }, warehouse: { n: 3, urgent: true } }, ['quartermaster', 'warehouse']);
        expect(both).toMatchObject({ n: 5, floor: false, overdueOnly: false });
        expect(logisticsTotalWords(both!)).toBe('Quartermaster 2 waiting, Warehouse 3 waiting');
        const part = logisticsTotal({ quartermaster: { n: 2, urgent: true, word: 'overdue', tone: 'risk' } }, ['quartermaster', 'warehouse', 'blueprints']);
        expect(part).toMatchObject({ n: 2, floor: true, overdueOnly: true });
        expect(logisticsTotalWords(part!)).toBe('Quartermaster 2 overdue, Warehouse not counted yet, Blueprints not counted yet');
        // A part that is itself a floor makes the total one.
        expect(logisticsTotal({ blueprints: { n: 3, urgent: true, floor: true } }, ['blueprints'])).toMatchObject({ n: 3, floor: true });
        expect(logisticsTotal({ warehouse: { n: 4, urgent: true } }, [])).toBeNull();
    });
});

// ── The rows name their store ─────────────────────────────────────────────────────────────────────────────────────
describe('What\'s short and What\'s moving name their store', () => {
    it('each row says Quartermaster, Warehouse or Blueprints', async () => {
        h.perms = new Set(OFFICER);
        h.subsets = {
            'logistics_short:kit': { kind: 'kit', rows: [{ refId: 1, placeId: 1, placeName: 'Main Hangar', catalogId: 1, itemName: 'Cure pack', unit: null, held: 3, minLevel: 25 }], total: 1, levelled: 1, meta: { cap: 12, returned: 1, saturated: false, oldestIncludedAt: null } },
            'logistics_short:commodity': { kind: 'commodity', rows: [{ refId: 2, placeId: 3, placeName: 'Bay 3', catalogId: 2, itemName: 'Agricium', unit: 'SCU', held: 10, minLevel: 3000 }], total: 1, levelled: 1, meta: { cap: 12, returned: 1, saturated: false, oldestIncludedAt: null } },
            qm_queue: { rows: [], total: 0 }, qm_overdue: { rows: [], total: 0 },
            logistics_movements: { rows: [
                { kind: 'kit', id: 'kit:1', at: '2026-10-05T10:00:00Z', reason: 'issue', delta: -1, itemName: 'Armour', unit: null, actor: { id: 1, name: 'D. Okonkwo' }, party: { id: 7, name: 'M. Sovik' }, place: { id: 1, name: 'Main Hangar' }, eraId: null },
                { kind: 'craft', id: 'craft:2', at: '2026-10-05T09:00:00Z', reason: 'craft_delivered', delta: 1, itemName: 'Rifle', unit: null, actor: { id: 4, name: 'T. Halloran' }, party: null, place: null, eraId: null },
            ], next: null, windowDays: 30, kinds: ['kit', 'craft'] },
            logistics_work: { since: new Date().toISOString(), rows: [], kinds: [] },
        };
        render(<LogisticsView page="hub" />);
        const short = await screen.findByRole('region', { name: "What's short" });
        await waitFor(() => expect(short).toHaveTextContent('Main Hangar · kit · Quartermaster'));
        expect(short).toHaveTextContent('Bay 3 · commodity · Warehouse');
        const moving = screen.getByRole('region', { name: "What's moving" });
        await waitFor(() => expect([...moving.querySelectorAll('[data-moving-store]')].map((x) => x.textContent)).toEqual(['Quartermaster · Main Hangar', 'Blueprints']));
    });
});

// ── Who's doing the work names each person through the member chip ──────────────────────────────────────
describe("Who's doing the work draws each person as the chip", () => {
    it("a worker is the row chip with the picture's name mark, their counts its second line", async () => {
        h.perms = new Set(OFFICER);
        h.subsets = {
            qm_queue: { rows: [], total: 0 }, qm_overdue: { rows: [], total: 0 },
            logistics_movements: { rows: [], next: null, windowDays: 30, kinds: ['kit'] },
            logistics_work: { since: new Date().toISOString(), rows: [{ userId: 7, name: 'M. Sovik', acts: { kit_issued: 3 } }], kinds: ['kit_issued'] },
        };
        render(<LogisticsView page="hub" />);
        const work = await screen.findByRole('region', { name: "Who's doing the work" });
        await waitFor(() => expect(work.querySelector('[data-member-chip="row"][data-capture="name"][data-capture-member="7"]')).not.toBeNull());
        const chip = work.querySelector('[data-member-chip="row"]')!;
        expect(chip.querySelector('[data-chip-name]')).toHaveTextContent('M. Sovik');
        expect(chip).toHaveTextContent('3 issues');
    });
});

// ── The keyboard's way through a Logistics page ─────────────────────────────────────────────────────────────────
describe('tab order: the header, the sections, the actions, the page tabs, the content', () => {
    it('the module header puts its sections before its actions in the document, then the page tabs and the doors follow', async () => {
        h.perms = new Set([...MEMBER, 'admin:data:era']);
        h.subsets = { qm_mine: mineOf([]) };
        render(<LogisticsView page="hub" />);
        await waitFor(() => expect(doorNames()).toHaveLength(3));
        const order = [
            screen.getByRole('heading', { level: 1 }),
            document.querySelector('[data-module-nav]') as HTMLElement,
            document.querySelector('[data-module-actions]') as HTMLElement,
            screen.getByRole('tablist', { name: 'Overview pages' }),
            screen.getByTestId('door-quartermaster'),
        ];
        for (let i = 1; i < order.length; i++) {
            expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING, `step ${i}`).toBeTruthy();
        }
        // Drawn on the title's line all the same (CSS order), and the section row under it.
        expect(document.querySelector('[data-module-actions]')).toHaveClass('order-2');
        expect(document.querySelector('[data-module-nav]')).toHaveClass('order-3');
    });
});
