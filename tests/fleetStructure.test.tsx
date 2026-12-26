import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup, waitFor } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';
import { readFileSync } from 'node:fs';

// =============================================================================
// A start page per role and one paged Hulls list (part 1)
// =============================================================================
// "Views become massive scrolls for users with large fleets. Pagination might be a smarter choice ... I'm not
// entirely sure what I'm doing or where I'm going for what in fleet." The answer: officers land on an Overview of
// what needs them, members on My hangar, everyone else on Hulls; All hulls, Readiness and Maintenance are ONE paged
// list; Fleet wears the kit ModuleHeader. What must fail if it is undone.
//   - the landing per permission set; Setup is the header's action on fleet:manage (absent without it, never a
//     section); a Client never reaches Fleet, whatever it holds, and nothing is read for one;
//   - a 300-hull org draws 25 rows a page, with the kit Pager ("Page 1 of 11 · 266 hulls"), never one long scroll;
//   - a private hull is never a row on ANY page (not even its owner's), counted per capability only;
//   - every count on the state row equals the rows it shows across every page;
//   - a group cut by a page break heads the next page "continued"; the page rides the address (`p=`);
//   - the hull record's crumbs name where it was opened from (Hulls, or My hangar for its owner).

const h = vi.hoisted(() => ({
    viewer: { id: 1, name: 'Tom Halloran', organizationId: 'org-1', roleId: 2 } as Record<string, unknown>,
    perms: new Set<string>(['fleet:manage_own', 'fleet:view', 'fleet:manage']),
    page: null as string | null,
    hull: null as number | null,
    query: {} as Record<string, unknown>,
    subsets: {} as Record<string, unknown>,
    reads: [] as string[],
    openFleet: vi.fn(),
    replaceFleet: vi.fn(),
    fmt: Object.assign((s?: string | null) => String(s ?? ''), {
        date: (s?: string | null) => String(s ?? '').slice(0, 10), time: (s?: string | null) => String(s ?? '').slice(11, 16), prefs: { timezone: 'UTC' },
    }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: vi.fn(), orgMeta: { memberCount: 40, clientRoleId: 9, features: { fleet: { enabled: true } } }, refreshOperations: async () => undefined }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ fleetPage: h.page, fleetHull: h.hull, fleetQuery: h.query, openFleet: h.openFleet, replaceFleet: h.replaceFleet, viewOperationDetails: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: async () => true, addToast: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], members: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.reads.push(q);
            const v = h.subsets[q.split('&')[0]];
            if (v === undefined || v === 500) throw Object.assign(new Error('no'), { status: 500 });
            return v;
        },
        getOperation: async () => null,
    },
}));

const { default: FleetManagerView } = await import('../components/views/fleet/FleetManagerView');
const { default: HullRecordPage } = await import('../components/views/fleet/hull/HullRecordPage');
const model = await import('../components/views/fleet/hulls/hullsModel');

// ── an org with 300 hulls on paper: 34 private, one of them the viewer's own ──
const ROLES = ['Medical', 'Exploration', 'Cargo', 'Combat', 'Mining'] as const;
const CAP: Record<string, string> = { Medical: 'medical', Exploration: 'search_recovery', Cargo: 'transport_salvage', Combat: 'escort', Mining: 'industrial' };
const ship = (i: number) => { const role = ROLES[i % 5]; return { id: i % 5, name: `${role} model`, manufacturer: i % 2 ? 'Drake' : 'RSI', role, career: null, size: 'Small', crewMin: 1, crewMax: 2, cargoCapacity: 0, imageUrl: null }; };
const HULLS = Array.from({ length: 300 }, (_, i) => {
    const orgOwned = i % 9 === 0;
    const ownerId = orgOwned ? null : (i % 40) + 1;
    return {
        id: 1000 + i, ownerId, owner: ownerId ? { id: ownerId, name: `Pilot ${ownerId}`, avatarUrl: null } : null, orgOwned, mine: ownerId === 1, ship: ship(i),
        name: `HULL ${String(i).padStart(3, '0')}`, claimLevel: orgOwned ? 'loanable' : i % 9 === 4 ? 'private' : 'pledged',
        condition: i % 23 === 4 ? 'needs_work' : i % 47 === 9 ? 'in_repair' : 'flyable', berthId: i % 5 === 0 ? null : 7,
        coverUntil: null, coverLti: true, lentOut: i % 37 === 13, inStorage: false, isPrimary: false, capability: CAP[ROLES[i % 5]], size: 'small', archived: null, createdAt: '2026-01-01T00:00:00Z',
    };
});
const PRIVATE = new Set(HULLS.filter((x) => x.claimLevel === 'private').map((x) => x.id));
const BOOKED = HULLS.filter((x, k) => !PRIVATE.has(x.id) && k % 19 === 2).map((x) => x.id);
const privByCap: Record<string, number> = {};
for (const x of HULLS) if (PRIVATE.has(x.id)) privByCap[x.capability] = (privByCap[x.capability] ?? 0) + 1;
const REGISTER = {
    hulls: { status: 'ok', rows: HULLS, hullsMeta: { cap: 10000, returned: 300, saturated: false, oldestIncludedAt: null } },
    funnel: { status: 'ok', onPaper: 300, shared: 300 - PRIVATE.size, keptPrivate: PRIVATE.size, flyableNow: 0, needWork: 0, bookedNow: BOOKED.length, lent: 0, crewableTonight: 'not_assessed', exclusions: { archived: 0, departedOrClient: 0 }, bookedNowIds: BOOKED },
    privateByCapability: { status: 'ok', counts: privByCap },
};
const BERTHS = { berths: { status: 'ok', rows: [{ id: 7, name: 'Hangar A', platformLocationId: 11, site: { name: 'Area18', path: 'Area18' }, maxSize: 'large', capacity: 400, storageOnly: false, sortOrder: 10, occupants: 200, largestHeld: 'small' }] }, unplaced: { status: 'ok', count: 60 } };
const LISTED = 300 - PRIVATE.size;

async function show(node: React.ReactElement = <FleetManagerView />) {
    const view = render(node);
    for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve(); });
    return view;
}
const rowIds = () => [...document.querySelectorAll('[data-hull-row]')].map((r) => Number(r.getAttribute('data-hull-row')));

beforeEach(() => {
    cleanup();
    window.localStorage.clear();
    h.viewer = { id: 1, name: 'Tom Halloran', organizationId: 'org-1', roleId: 2 };
    h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage']);
    h.page = null;
    h.hull = null;
    h.query = {};
    h.subsets = { fleet_register: REGISTER, fleet_berths: BERTHS };
    h.reads = [];
    h.openFleet.mockReset();
    h.replaceFleet.mockReset();
});

describe('a start page per role, and who reaches Fleet', () => {
    const subsets = (xs: string[]): string[][] => xs.reduce<string[][]>((acc, x) => [...acc, ...acc.map((a) => [...a, x])], [[]]);

    it('every permission set lands where its work is: Overview for fleet:manage, else My hangar, else Hulls, else nothing', async () => {
        for (const perms of subsets(['fleet:manage', 'fleet:manage_own', 'fleet:view'])) {
            cleanup();
            h.perms = new Set(perms);
            await show();
            const want = perms.includes('fleet:manage') ? 'overview' : perms.includes('fleet:manage_own') ? 'hangar' : perms.includes('fleet:view') ? 'hulls' : null;
            if (want === null) expect(screen.getByTestId('fleet-refused'), perms.join(',')).toBeInTheDocument();
            else expect(screen.getByTestId('fleet-view'), perms.join(',')).toHaveAttribute('data-fleet-current', want);
        }
    });

    it('Setup is the header action for fleet:manage, absent (never greyed) without it, and never a section', async () => {
        await show();
        const nav = screen.getByRole('navigation', { name: 'Fleet' });
        expect(within(nav).queryByText('Setup')).toBeNull();
        fireEvent.click(screen.getByTestId('fleet-setup-open'));
        expect(h.openFleet).toHaveBeenCalledWith('setup', null);
        cleanup();
        h.perms = new Set(['fleet:manage_own', 'fleet:view']);
        await show();
        expect(screen.queryByTestId('fleet-setup-open')).toBeNull();
        expect(screen.queryByText('Setup')).toBeNull();
    });

    it('Register a hull is the header\'s primary for an owner on every page but My hangar (which carries its own); absent without fleet:manage_own', async () => {
        h.page = 'hulls';
        await show();
        const reg = screen.getByTestId('fleet-register-open');
        expect(reg.className).toContain('from-brand-2');
        fireEvent.click(reg);
        expect(h.openFleet).toHaveBeenCalledWith('register', null);
        cleanup();
        h.page = 'hangar';
        h.subsets = { ...h.subsets, fleet_hangar: { hulls: { status: 'ok', rows: [] }, ahead: { status: 'ok', rows: [] }, summary: { status: 'ok', registered: 0, flyable: 0, needsWork: 0, private: 0, retired: 0, soonestCoverLapse: null } } };
        await show();
        expect(screen.queryByTestId('fleet-register-open')).toBeNull();
        cleanup();
        h.page = 'hulls';
        h.perms = new Set(['fleet:view']);
        await show();
        expect(screen.queryByTestId('fleet-register-open')).toBeNull();
    });

    it('Setup and Register a hull wear crumbs that go back, not the module header', async () => {
        h.page = 'setup';
        await show();
        expect(document.querySelector('[data-module-header]')).toBeNull();
        expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('FleetSetup');
        fireEvent.click(screen.getByRole('button', { name: 'Fleet' }));
        expect(h.openFleet).toHaveBeenCalledWith(null, null);
    });

    it('a Client never reaches Fleet on any page, holding every permission, and nothing is read', async () => {
        h.viewer = { id: 77, name: 'A client', organizationId: 'org-1', roleId: 9 };
        for (const page of [null, 'overview', 'hulls', 'hangar', 'bookings', 'setup', 'register']) {
            cleanup();
            h.page = page;
            await show();
            expect(screen.getByTestId('fleet-refused')).toBeInTheDocument();
            expect(document.querySelector('[data-module-header]')).toBeNull();
        }
        expect(h.reads).toEqual([]);
    });

    it('a rule that fails if undone: Fleet is on the kit ModuleHeader, and no Fleet bar carries PageBar links', () => {
        const shell = readFileSync('components/views/fleet/shell/FleetShell.tsx', 'utf8');
        expect(shell).toMatch(/<ModuleHeader\b/);
        expect(shell).toMatch(/FLEET_NAV\.sections/);
        for (const f of ['shell/FleetShell.tsx', 'hull/HullRecordPage.tsx', 'hulls/HullsPage.tsx', 'overview/OverviewPage.tsx']) {
            expect(readFileSync(`components/views/fleet/${f}`, 'utf8'), f).not.toMatch(/\blinks=\{/);
        }
    });
});

describe('Hulls: one paged list for a 300-hull org', () => {
    beforeEach(() => { h.page = 'hulls'; });

    it('draws 25 rows a page with the kit Pager, never one long scroll; the move with nowhere to go is hidden', async () => {
        await show();
        expect(rowIds()).toHaveLength(25);
        const pager = screen.getByRole('navigation', { name: 'Hull pages' });
        expect(pager).toHaveTextContent(`Page 1 of ${Math.ceil(LISTED / 25)} · ${LISTED} hulls`);
        expect(pager.querySelector('[data-move="back"]')).toHaveAttribute('aria-hidden', 'true');
        expect(within(pager).getByRole('button', { name: /Next/ })).toBeInTheDocument();
    });

    it('a private hull is never a row on any page (not even the viewer\'s own); every listed hull is a row exactly once', async () => {
        await show();
        const seen: number[] = [];
        for (let p = 0; p < 20; p++) {
            seen.push(...rowIds());
            const next = document.querySelector('[data-pager] [data-move="fwd"]') as HTMLElement | null;
            if (!next || next.getAttribute('aria-hidden') === 'true') break;
            await act(async () => { fireEvent.click(next); });
        }
        expect(seen.filter((id) => PRIVATE.has(id))).toEqual([]);
        expect(HULLS.some((x) => PRIVATE.has(x.id) && x.mine)).toBe(true);
        expect(new Set(seen).size).toBe(seen.length);
        expect(seen).toHaveLength(LISTED);
    });

    it('the page rides the address: p=2 opens page 2, and a move writes the page back in place (replace, never push)', async () => {
        h.query = { p: 2 };
        await show();
        expect(screen.getByRole('navigation', { name: 'Hull pages' })).toHaveTextContent('Page 2 of');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Next/ })); });
        expect(h.replaceFleet).toHaveBeenLastCalledWith('hulls', null, { p: 3 });
        expect(h.openFleet).not.toHaveBeenCalled();
    });

    it('a member reads A to Z and has no Ready for; fleet staff read worst first (the pager says the order, the bar only counts)', async () => {
        await show();
        const pager = () => screen.getByRole('navigation', { name: 'Hull pages' });
        expect(pager()).toHaveTextContent('worst first');
        expect(document.querySelector('[data-filter-count]')).not.toHaveTextContent('worst first');
        expect(screen.getByRole('button', { name: /^READY FOR/i })).toBeInTheDocument();
        cleanup();
        h.perms = new Set(['fleet:manage_own', 'fleet:view']);
        await show();
        expect(pager()).toHaveTextContent('A to Z');
        expect(screen.queryByRole('button', { name: /^READY FOR/i })).toBeNull();
    });

    it('page 1 shows every capability\'s head, each with its worst rows, never one capability alone', async () => {
        await show();
        const heads = [...document.querySelectorAll('[data-hull-group]')].map((g) => g.getAttribute('data-hull-group'));
        expect([...heads].sort()).toEqual(['escort', 'industrial', 'medical', 'search_recovery', 'transport_salvage']);
        expect(rowIds()).toHaveLength(25);
        // Each says how many of its own are still to come, in the group's own words.
        const more = document.querySelector('[data-hull-group="medical"] [data-more]');
        expect(more?.textContent).toMatch(/^\d+ more in Medical on the next pages$/);
    });

    it('a p= past what a filter leaves is dropped once the rows land: the next filter starts on page 1, never the old page', async () => {
        h.query = { p: 3, q: 'zzz' };
        const view = await show();
        expect(screen.getByTestId('hulls-no-match')).toBeInTheDocument();
        h.query = { q: 'HULL' };
        view.rerender(<FleetManagerView />);
        for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve(); });
        expect(screen.getByRole('navigation', { name: 'Hull pages' })).toHaveTextContent('Page 1 of');
        expect(h.replaceFleet).not.toHaveBeenCalledWith('hulls', null, expect.objectContaining({ p: 3 }));
    });
});

describe('the list\'s rules, across every page', () => {
    const items = model.itemsNow(HULLS as never, new Set(BOOKED), new Map([[7, 'Area18 · Hangar A']]), '2026-10-05');
    const pagesOf = (q: Record<string, unknown>) => {
        const shown = model.sortItems(items.filter((it) => model.passes(it, q)), true);
        const groups = model.groupItems(shown, 'capability', { berths: null, privateByCapability: privByCap as never, filtered: model.filtering(q) });
        const total = groups.reduce((n, g) => n + g.items.length, 0);
        const rows: number[] = [];
        for (let p = 1; p <= Math.max(1, Math.ceil(total / 25)); p++) for (const seg of model.pageSegments(groups, p, 25)) rows.push(...seg.items.map((it) => it.hull.id));
        return rows;
    };

    it('each count on the state row equals the rows it shows across every page', () => {
        for (const opt of model.quickOptions(items, {})) {
            const rows = pagesOf(opt.key === 'any' ? {} : { state: opt.key });
            expect(rows, opt.key).toHaveLength(opt.count ?? -1);
        }
        // With another filter on, the counts follow it.
        for (const opt of model.quickOptions(items, { maker: 'Drake' })) {
            expect(pagesOf(opt.key === 'any' ? { maker: 'Drake' } : { maker: 'Drake', state: opt.key }), opt.key).toHaveLength(opt.count ?? -1);
        }
        // With who is booked right now unread, Clear and Booked carry no count; the others still do.
        const unread = model.itemsNow(HULLS as never, null, null, '2026-10-05');
        const byKey = new Map(model.quickOptions(unread, {}).map((o) => [o.key, o.count]));
        expect(byKey.get('clear')).toBeNull();
        expect(byKey.get('booked')).toBeNull();
        expect(byKey.get('needs_work')).toBeGreaterThan(0);
    });

    it('the state row is Any and five states (six pills, the kit\'s limit); a state the address set beyond them shows while set', () => {
        expect(model.quickOptions(items, {}).map((o) => o.label)).toEqual(['Any', 'Clear', 'Needs work', 'In repair', 'Booked', 'Lent']);
        const opts = model.quickOptions(items, { state: 'needs_work,in_repair' });
        expect(opts).toHaveLength(7);
        expect(opts[6]).toMatchObject({ key: 'needs_work,in_repair', label: 'Needs work or in repair' });
        expect(opts[6].count).toBe(pagesOf({ state: 'needs_work,in_repair' }).length);
    });

    it('a handful of groups share every page (worst rows of each first); a group that runs on heads the next page "continued" and says how many follow', () => {
        const shown = model.sortItems(items, true);
        const groups = model.groupItems(shown, 'capability', { berths: null, privateByCapability: privByCap as never, filtered: false });
        expect(model.sharesPages(groups, 25)).toBe(true);
        const plan = model.pagePlan(groups, 25);
        const p1 = plan[0];
        expect(p1.map((s) => s.group.key)).toEqual(groups.map((g) => g.key));
        expect(p1.reduce((n, s) => n + s.items.length, 0)).toBe(25);
        for (const s of p1) {
            expect(s.items).toEqual(s.group.items.slice(0, s.items.length));
            expect(s.more).toBe(s.group.items.length - s.items.length);
        }
        for (const s of plan[1]) expect(s.continued).toBe(true);
        // Every row once, in the order the pages hold them (the Pager cuts this same order).
        expect(model.flatten(groups, 25).map((it) => it.hull.id)).toEqual(plan.flat().flatMap((s) => s.items.map((it) => it.hull.id)));
        expect(new Set(model.flatten(groups, 25)).size).toBe(shown.length);
        // The withheld line is drawn once, where the group ends.
        expect(plan.flat().filter((s) => s.group.key === 'medical' && s.ends)).toHaveLength(1);
        // Many groups (owners) are cut group after group, so one owner's hulls stay together.
        const owners = model.groupItems(shown, 'owner', { berths: null, privateByCapability: null, filtered: false });
        expect(model.sharesPages(owners, 25)).toBe(false);
        const o1 = model.pageSegments(owners, 1, 25);
        const o2 = model.pageSegments(owners, 2, 25);
        expect(o2[0]).toMatchObject({ continued: true });
        expect(o2[0].group.key).toBe(o1.at(-1)?.group.key);
        expect(o1.at(-1)?.more).toBe(o1.at(-1)!.group.items.length - o1.at(-1)!.items.length);
    });

    it('one worst-first rank on Now and in a window: cover lapsed sits third on both; a window lists the clear first', () => {
        const lapsed = { ...HULLS[1], id: 1, coverLti: false, coverUntil: '2026-01-01' };
        const work = { ...HULLS[1], id: 2, condition: 'needs_work' };
        const lent = { ...HULLS[1], id: 3, lentOut: true };
        const now = model.sortItems(model.itemsNow([lent, lapsed, work] as never, new Set(), null, '2026-10-05'), true).map((it) => it.hull.id);
        expect(now).toEqual([2, 1, 3]);
        const row = (x: Record<string, unknown>, failures: string[]) => ({ hull: x, failures, clear: failures.length === 0, crew: { state: 'not_assessed', reason: 'no_operation' }, coverNote: null, ownerGated: false, marked: null, clash: null });
        const win = model.itemsInWindow([row(lent, ['lent']), row(lapsed, ['cover_lapsed']), row(work, ['needs_work']), row({ ...HULLS[1], id: 4 }, [])] as never, null);
        expect(model.sortItems(win, true).map((it) => it.hull.id)).toEqual([2, 1, 3, 4]);
        expect(model.sortItems(win, 'clear').map((it) => it.hull.id)).toEqual([4, 2, 1, 3]);
    });

    it('a maker the address cannot carry is never offered (a reload or a shared link would lose it)', () => {
        const odd = { ...HULLS[1], id: 5, ship: { ...HULLS[1].ship, manufacturer: 'Roberts/Space' } };
        const made = model.itemsNow([HULLS[1], odd] as never, new Set(), null, '2026-10-05');
        expect(model.facetCounts(made, {}, null).maker.map((m) => m.value)).toEqual([HULLS[1].ship.manufacturer]);
    });

    it('a private hull counts per capability only: never per berth or owner, and not while a filter is on', () => {
        const ctx = { berths: null, privateByCapability: privByCap as never, filtered: false };
        expect(model.groupItems(items, 'capability', ctx).reduce((n, g) => n + g.withheld, 0)).toBe(PRIVATE.size);
        for (const by of ['berth', 'owner', 'none'] as const) expect(model.groupItems(items, by, ctx).every((g) => g.withheld === 0), by).toBe(true);
        expect(model.groupItems(items, 'capability', { ...ctx, filtered: true }).every((g) => g.withheld === 0)).toBe(true);
    });
});

describe('the hull record\'s crumbs', () => {
    const record = (mine: boolean) => ({
        hull: { ...HULLS[1], mine, name: 'ALBATROSS' },
        berth: { status: 'ok', berth: null }, committed: { status: 'ok', rows: [] },
        history: { status: 'ok', rows: [], next: null }, flownOn: { status: 'ok', count: 0 },
        can: { setClaim: false, edit: false, reportOrMove: false, retire: false, requestBooking: false, askClaim: false, book: false },
    });
    const shell = (from: string | null) => ({ has: (p: string) => h.perms.has(p), open: h.openFleet, meId: 1, from: from as never });

    it('The record holds the relation it is drawn with while it is on screen: its rung and the operations it named', async () => {
        const { drawnRelationOf } = await import('../lib/support/drawnRelation');
        const OPX = '44444444-4444-4444-8444-444444444444';
        h.perms = new Set(['fleet:manage_own', 'fleet:view']);
        const flown = (id: number, operation: unknown) => ({ id, kind: 'flown', fromLabel: null, toLabel: null, actorId: null, operation, createdAt: '2026-11-01T10:00:00Z' });
        h.subsets.fleet_hull = {
            ...record(false), hull: { ...HULLS[1], mine: false, name: 'ALBATROSS', loadoutNotes: 'Two medics' },
            history: { status: 'ok', rows: [flown(1, { visible: true, id: OPX, name: 'OP LANTERN' }), flown(2, { visible: false })], next: null },
        };
        const view = await show(<HullRecordPage hullId={1001} shell={shell('hulls')} />);
        // The hold is taken in an effect after the paint findBy saw: wait for it, never read it at once.
        await waitFor(() => expect(drawnRelationOf('hull', '1001')).toEqual({ tie: 'notes', reads: [`operation:${OPX}`] }), { timeout: timeBudget(3_000) });
        view.unmount();
        expect(drawnRelationOf('hull', '1001')).toBeNull();
    });

    it('Fleet › Hulls › NAME from the list; Fleet › My hangar › NAME for the owner coming from it', async () => {
        h.subsets.fleet_hull = record(false);
        await show(<HullRecordPage hullId={1001} shell={shell('hulls')} />);
        expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('FleetHullsALBATROSS');
        fireEvent.click(screen.getByRole('button', { name: 'Hulls' }));
        expect(h.openFleet).toHaveBeenCalledWith('hulls');
        cleanup();
        h.subsets.fleet_hull = record(true);
        await show(<HullRecordPage hullId={1001} shell={shell('hangar')} />);
        expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('FleetMy hangarALBATROSS');
        cleanup();
        // The owner who found their own hull in the list goes back to the list.
        await show(<HullRecordPage hullId={1001} shell={shell('hulls')} />);
        expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('FleetHullsALBATROSS');
    });

    it('the origin lasts only while that hull is open: leave it and arrive again (Back, a notification, ⌘K) and the crumbs read cold', async () => {
        h.subsets.fleet_hull = record(true);
        h.page = 'hulls';
        const view = await show();
        const first = document.querySelector('[data-hull-row]') as HTMLElement;
        const id = Number(first.getAttribute('data-hull-row'));
        fireEvent.click(first.querySelector('button') as HTMLElement);
        expect(h.openFleet).toHaveBeenCalledWith(null, id);
        const go = async (hull: number | null) => {
            h.hull = hull;
            view.rerender(<FleetManagerView />);
            for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve(); });
        };
        await go(id);
        expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('FleetHullsALBATROSS');
        await go(null);
        await go(id);
        // The owner arriving cold goes by their hangar, never the list they left earlier.
        expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('FleetMy hangarALBATROSS');
    });
});
