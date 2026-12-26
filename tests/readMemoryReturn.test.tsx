import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { timeBudget } from './helpers/timeBudget';
import { lastLive } from './helpers/fakeLiveClient';
import { READ_MEMORY_SIGNALS } from '../lib/readMemory';

// Going back to a page, through the real DashboardApp: the owner, "show the last answer, marked as refreshing, until the new one
// lands". Every page ruled in draws it at once and still sends its read; nothing remembered is called live, acted on, written into
// the address or drawn after a failed read; a role change, the member's own act and the query's own signal leave nothing to draw,
// on the page that opens next and on the one already open.
vi.setConfig({ hookTimeout: timeBudget(60_000), testTimeout: timeBudget(30_000) });

vi.mock('../components/layout/Header', async () => {
    const { useUI } = await import('../contexts/UIContext');
    const { useAuth } = await import('../contexts/AuthContext');
    const Header: React.FC = () => {
        const now = { __ui: useUI(), __auth: useAuth() };
        React.useLayoutEffect(() => { Object.assign(globalThis, now); });
        return null;
    };
    return { default: Header };
});
vi.mock('../components/ui/RadioOverlay', () => ({ default: () => null }));
vi.mock('../components/ui/RadioWidget', () => ({ default: () => null }));
const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));
vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig() as never, rt));

interface Ui {
    setActiveView: (v: string) => void;
    openFleet: (page?: string | null, hull?: number | null, query?: Record<string, unknown>) => void;
    openAcademy: (page?: string | null) => void;
    openQuartermaster: (view: string, target?: Record<string, unknown>) => void;
    viewEam: (id: string) => void;
    fleetQuery: Record<string, unknown> | null;
    storeItem: string | null;
}
const ui = () => (globalThis as unknown as { __ui: Ui }).__ui;
const auth = () => (globalThis as unknown as { __auth: { refreshUser: () => Promise<unknown>; logout: () => void; currentUser: { permissions: string[] } | null } }).__auth;

const PERMS = [
    'admin:access', 'operations:view', 'alliance:view', 'fleet:view', 'fleet:manage', 'fleet:manage_own', 'qm:view', 'qm:manage', 'qm:request', 'warehouse:view', 'warehouse:manage',
    'blueprint:view', 'blueprint:request', 'blueprint:register', 'academy:view', 'academy:instruct', 'academy:manage', 'admin:broadcast:eam', 'user:manage:self',
];
const MODULES = ['operations', 'alliances', 'fleet', 'academy', 'logistics', 'quartermaster', 'warehouse', 'blueprints', 'requests'];
const member = (over: Record<string, unknown> = {}) => ({
    id: 1, name: 'Probe', avatarUrl: '/x.png', role: 'Admin', roleId: 9, rsiHandle: 'Probe', rsiVerified: true, organizationId: 'org-1', permissions: PERMS, positions: [],
    specializationTags: [], certifications: [], commendations: [], isDuty: false, timezone: 'UTC', ...over,
});
const boot: Record<string, unknown> = {
    slug: 'lyra', currentUser: member(), users: [member()], brandingConfig: { name: 'Lyra', iconUrl: '/i.png' },
    orgMeta: { features: Object.fromEntries(MODULES.map((k) => [k, { enabled: true, client_visible: true }])), clientRoleId: 5 },
    requests: [], operations: [], operationTemplates: [], announcements: [], ranks: [], units: [], roles: [], securityClearances: [], limitingMarkers: [],
    certifications: [], commendations: [], specializationTags: [], positions: [], serviceTypes: [], discordConfig: {}, config: {},
};

const meta = { cap: 100, returned: 2, saturated: false, oldestIncludedAt: null };
const model = { id: 1, name: 'Carrack', manufacturer: 'RSI', role: 'Exploration', career: null, size: 'Large', crewMin: 4, crewMax: 6, cargoCapacity: 456, imageUrl: null };
const hull = (id: number, name: string) => ({
    id, ownerId: 1, owner: { id: 1, name: 'Probe', avatarUrl: null }, orgOwned: false, mine: true, ship: model, name, loadoutNotes: null, claimLevel: 'visible', condition: 'flyable',
    berthId: 7, coverUntil: null, coverLti: false, lentOut: false, inStorage: false, isPrimary: false, capability: 'search_recovery', size: 'large', archived: null, createdAt: '2026-01-01T00:00:00Z',
});
const register = (hulls: unknown[]) => ({
    hulls: { status: 'ok', rows: hulls, hullsMeta: meta },
    funnel: { status: 'ok', onPaper: hulls.length, shared: hulls.length, keptPrivate: 0, flyableNow: hulls.length, needWork: 0, bookedNow: 0, lent: 0, crewableTonight: 'not_assessed', exclusions: { archived: 0, departedOrClient: 0 }, bookedNowIds: [] },
    privateByCapability: { status: 'ok', counts: {} },
});
const short = (kind: string) => ({ kind, rows: [{ refId: 1, placeId: 7, placeName: 'Area18', catalogId: 1, itemName: kind === 'kit' ? 'MedPen' : 'Quantanium', unit: null, held: 1, minLevel: 9 }], total: 1, levelled: 4, meta });
const line = (id: number, name: string, over: Record<string, unknown> = {}) => ({
    id, organizationId: 'org-1', catalogId: id, catalog: { id, slug: name, name, category: 'consumable', subcategory: null, thumbnailUrl: null, sizeLabel: null, companyName: null, isVehicleItem: false },
    customName: null, locationId: 7, location: { id: 7, name: 'Area18', type: 'base' }, condition: 'good', acquiredAt: '2026-01-01T00:00:00Z', notes: null, isArchived: false,
    quantityOnHand: 4, quantityOnIssue: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...over,
});
const thread = (over: Record<string, unknown> = {}) => ({
    id: '33333333-3333-4333-8333-333333333333', sentAt: '2026-11-20T18:00:00Z', sender: { id: 1, name: 'Probe' }, headline: 'Muster at Area18', lines: 1, recipients: 12, overCap: 0,
    acknowledged: 10, stoodDown: { at: '2026-11-20T19:00:00Z', by: { id: 1, name: 'Probe' }, rev: 1 }, live: false, discord: null, reach: { kind: 'org' }, ...over,
});

type Body = (url: string) => unknown;
const BODIES: Record<string, Body> = {
    'initial-state': () => boot,
    fleet_register: () => register([hull(1, 'ALBATROSS'), hull(2, 'HERON')]),
    fleet_berths: () => ({ berths: { status: 'ok', rows: [{ id: 7, name: 'Hangar A', platformLocationId: null, site: null, maxSize: 'capital', capacity: 8, storageOnly: false, sortOrder: 0, occupants: 2, largestHeld: 'large' }] }, unplaced: { status: 'ok', count: 0 } }),
    fleet_groups: () => ({ groups: { status: 'ok', rows: [{ id: 3, name: 'First wing', type: 'Custom', parentId: null, commanderId: null, description: null, icon: null, sortOrder: 0, hulls: [], withheld: 0 }] }, unplaced: { status: 'ok', count: 2 } }),
    logistics_short: (url) => short(url.includes('kind=commodity') ? 'commodity' : 'kit'),
    'qm:list_inventory': () => ({ data: [line(1, 'MedPen')] }),
    'blueprint:list_craftable': () => ({ data: [{ qmCatalogId: 1, itemName: 'Field dressing', category: 'medical', requestable: true, offeredByYou: false }] }),
    academy_courses: () => ({ academyCourses: [{ id: '11111111-1111-4111-8111-111111111111', title: 'Deck drill', stage: 'published', delivery: 'self_paced', access: 'open', updatedAt: '2026-01-01T00:00:00Z', award: null }], academyCoursesMeta: meta, academyCoursesNext: 'after-one', academyCoursesCounts: { draft: 0, review: 0, published: 1, running: 0, archived: 0 } }),
    academy_runs: () => ({ academyRuns: [{ id: '22222222-2222-4222-8222-222222222222', title: 'First intake', courseId: '11111111-1111-4111-8111-111111111111', courseTitle: 'Deck drill', status: 'scheduled', startsAt: '2026-12-01T18:00:00Z', endsAt: null, location: 'Area18', capacity: 8, taken: 2, held: true }], academyRunsMeta: meta, academyRunsNext: null }),
    eam_log: () => ({ entries: [thread()], next: null, since: null }),
};
let bodies: Record<string, Body> = BODIES;
let refuse: Record<string, number> = {};
/** Holds every answer, or only these reads'. */
let hold: boolean | readonly string[] = false;
const held: Array<() => void> = [];
let sent: string[] = [];

const realFetch = globalThis.fetch;
const stubFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(typeof input === 'string' ? input : 'url' in input ? input.url : input.href);
    let what = /[?&]target=([a-z-]+)/.exec(url)?.[1] ?? url;
    if (what === 'state') what = /subset=([^&]+)/.exec(url)?.[1] ?? 'state';
    if (url.includes('/services')) what = (JSON.parse(String(init?.body)) as { action: string }).action;
    sent.push(what);
    const answer = () => new Response(JSON.stringify(refuse[what] ? { message: 'no' } : bodies[what] ? bodies[what](url) : {}), { status: refuse[what] ?? 200, headers: { 'content-type': 'application/json' } });
    return new Promise((resolve) => {
        if (hold === true || (Array.isArray(hold) && hold.includes(what))) held.push(() => resolve(answer()));
        else setTimeout(() => resolve(answer()), 0);
    });
};
const sleep = (ms: number) => new Promise((r) => { setTimeout(r, ms); });
const main = () => document.querySelector('main');
const text = () => (main()?.textContent ?? '').replace(/\s+/g, ' ');
const until = (yes: () => boolean, what: string) => vi.waitFor(() => { if (!yes()) throw new Error(`${what}: ${text().slice(0, 400)}`); }, { timeout: timeBudget(8_000), interval: 10 });
const refreshing = () => (main()?.querySelectorAll('[data-refreshing]').length ?? 0) > 0;

/** The stream's own event, through the real DataCore. */
const heard = (event: string, payload: unknown) => {
    const handler = lastLive(rt).handlers.get(event);
    expect(handler, event).toBeDefined();
    handler?.({ payload });
};
/** A read that answers with these figures of the register's funnel. */
const funnelled = (over: Record<string, unknown>, rows: unknown[]) => {
    const r = register(rows);
    return { ...r, funnel: { ...r.funnel, ...over } };
};

type Go = () => void;
const PAGES: Array<{ page: string; go: Go; shows: string; reads: string[]; busy: string }> = [
    { page: 'Fleet, Hulls', go: () => ui().openFleet('hulls', null), shows: 'ALBATROSS', reads: ['fleet_register', 'fleet_berths', 'fleet_groups'], busy: '[data-testid="hulls-list"]' },
    { page: 'Logistics, What\'s short', go: () => ui().setActiveView('logistics'), shows: 'Quantanium', reads: ['logistics_short'], busy: 'section.lg-panel' },
    { page: 'Quartermaster, the Armoury', go: () => ui().setActiveView('quartermaster'), shows: 'MedPen', reads: ['qm:list_inventory'], busy: '[data-testid="armoury-shelf"]' },
    { page: 'Blueprints, Craftable', go: () => ui().setActiveView('blueprints-craftable'), shows: 'Field dressing', reads: ['blueprint:list_craftable'], busy: '[aria-label="Craftable items"]' },
    { page: 'Academy, Courses', go: () => ui().openAcademy('courses'), shows: 'Deck drill', reads: ['academy_courses'], busy: '[data-testid="courses-list"]' },
    { page: 'Academy, Runs', go: () => ui().openAcademy('runs'), shows: 'First intake', reads: ['academy_runs'], busy: '[data-testid="runs-list"]' },
    { page: 'Broadcasts, the log', go: () => ui().setActiveView('broadcasts'), shows: 'Muster at Area18', reads: ['eam_log'], busy: '[data-testid="eam-log"]' },
];
const hulls = PAGES[0];

const away = async () => {
    ui().setActiveView('changelog');
    await until(() => text().includes('Filter the changelog') && !PAGES.some((p) => text().includes(p.shows)) && !refreshing(), 'away');
};
/** A visit that lands, then away. */
const visited = async (p: { go: Go; shows: string }) => {
    p.go();
    await until(() => text().includes(p.shows) && !refreshing(), 'the first visit');
    await away();
};
/**
 * Back, with every answer held: what the page draws before any of them. The move is drawn in one commit, and the Header hands
 * the UI's value over in that commit's layout effect: wait for it (or for no app at all, a session ended), never for the wall
 * clock alone, which a loaded runner spends on work queued before the move. Then the same 30 ms for what the page sends.
 */
const back = async (p: { go: Go }, only: readonly string[] | true = true) => {
    sent = [];
    hold = only;
    const before = ui();
    p.go();
    await until(() => ui() !== before || !main(), 'the move drawn');
    await sleep(30);
};
const release = async () => {
    hold = false;
    for (let i = 0; i < 6; i++) {
        held.splice(0).forEach((f) => f());
        await sleep(5);
    }
};

let root: Root;
beforeAll(async () => {
    Object.assign(globalThis, { fetch: stubFetch, IS_REACT_ACT_ENVIRONMENT: false });
    window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as never;
    class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
    Object.assign(globalThis, { ResizeObserver: Observer, IntersectionObserver: Observer });
    Object.assign(window.HTMLElement.prototype, { scrollIntoView: () => undefined, scrollTo: () => undefined });
    for (const k of ['error', 'warn', 'log'] as const) vi.spyOn(console, k).mockImplementation(() => undefined);
    const { default: DashboardApp } = await import('../DashboardApp');
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    root.render(<DashboardApp subdomain="lyra" />);
    await until(() => !!ui() && !!main(), 'the boot');
});
afterAll(async () => {
    root.unmount();
    await release();
    globalThis.fetch = realFetch;
});

beforeEach(async () => {
    bodies = { ...BODIES };
    refuse = {};
    localStorage.removeItem('myrsi.qm.armoury.place');
    await release();
    window.dispatchEvent(new CustomEvent('app:realtime:reconnected'));
    await away();
});

describe('a page you return to', () => {
    it.each(PAGES)('$page draws its last answer at once, says Refreshing, and still sends its read', async (p) => {
        await visited(p);
        await back(p);
        expect(text()).toContain(p.shows);
        expect(refreshing()).toBe(true);
        expect(text()).toContain('Refreshing');
        expect([...(main()?.querySelectorAll(p.busy) ?? [])].some((e) => e.getAttribute('aria-busy') === 'true')).toBe(true);
        for (const r of p.reads) expect(sent).toContain(r);
        await release();
        await until(() => text().includes(p.shows) && !refreshing() && !text().includes('Refreshing'), 'its answer');
        expect([...(main()?.querySelectorAll(p.busy) ?? [])].every((e) => e.getAttribute('aria-busy') === null)).toBe(true);
    });

    it.each(PAGES)('$page: what the read brings replaces it', async (p) => {
        await visited(p);
        const renamed = (body: Body): Body => (url) => JSON.parse(JSON.stringify(body(url)).replaceAll(p.shows, 'SINCE CHANGED'));
        for (const r of p.reads) bodies[r] = renamed(BODIES[r]);
        await back(p);
        expect(text()).toContain(p.shows);
        await release();
        await until(() => text().includes('SINCE CHANGED') && !text().includes(p.shows), 'the new answer');
    });

    it.each(PAGES)('$page: a read that fails is Unavailable, as it was, and nothing remembered is drawn after it', async (p) => {
        await visited(p);
        for (const r of p.reads) refuse[r] = 500;
        await back(p);
        await release();
        await until(() => !text().includes(p.shows) && /Couldn.t (load|read)/.test(text()), 'Unavailable');
        expect(refreshing()).toBe(false);
        await away();
        await back(p);
        expect(text()).not.toContain(p.shows);
        expect(refreshing()).toBe(false);
    });

    it.each(PAGES)('$page: an answer with nothing in it draws as loading, never as empty', async (p) => {
        await visited(p);
        const empty: Record<string, Body> = {
            fleet_register: () => register([]), 'qm:list_inventory': () => ({ data: [] }), 'blueprint:list_craftable': () => ({ data: [] }),
            logistics_short: (url) => ({ ...short(url.includes('commodity') ? 'commodity' : 'kit'), rows: [], total: 0 }),
            academy_courses: () => ({ ...BODIES.academy_courses('') as object, academyCourses: [], academyCoursesNext: null }),
            academy_runs: () => ({ ...BODIES.academy_runs('') as object, academyRuns: [] }), eam_log: () => ({ entries: [], next: null, since: null }),
        };
        Object.assign(bodies, empty);
        // The answer before it is forgotten first, so the visit that answers empty opens on nothing itself.
        window.dispatchEvent(new CustomEvent('app:realtime:reconnected'));
        sent = [];
        p.go();
        await until(() => sent.includes(p.reads[0]) && !text().includes(p.shows) && !refreshing() && !main()?.querySelector('[class*="animate-pulse"],[role="status"][aria-label^="Loading"]'), 'the empty answer');
        await sleep(60);
        await away();
        await back(p);
        for (const r of p.reads) expect(sent).toContain(r);
        expect(refreshing()).toBe(false);
        expect(text()).not.toMatch(/No hulls registered|Every level is met|Nothing on this shelf|Nothing on offer|No courses|Nothing is scheduled|None sent yet/);
    });
});

describe('what leaves nothing to draw', () => {
    const nothing = async () => {
        await back(hulls);
        expect(text()).not.toContain('ALBATROSS');
        expect(refreshing()).toBe(false);
        for (const r of hulls.reads) expect(sent).toContain(r);
    };

    it('a role change between two visits', async () => {
        await visited(hulls);
        const cut = member({ roleId: 12, permissions: PERMS.filter((p) => p !== 'fleet:manage') });
        bodies['initial-state'] = () => ({ ...boot, currentUser: cut, users: [cut] });
        await auth().refreshUser();
        await until(() => auth().currentUser?.permissions.includes('fleet:manage') === false, 'the role');
        await nothing();
        bodies['initial-state'] = () => boot;
        await release();
        await auth().refreshUser();
        await until(() => auth().currentUser?.permissions.includes('fleet:manage') === true, 'the role back');
    });

    it('every live event it forgets on is one DataCore hears', () => {
        for (const event of READ_MEMORY_SIGNALS) expect([event, lastLive(rt).handlers.has(event)]).toEqual([event, true]);
    });

    it.each([
        ['fleet_update', { userShipId: 1 }, 0], ['warehouse:stock_update', { stockId: 1 }, 1], ['warehouse:catalog_update', { catalogId: 1 }, 1], ['qm:inventory_update', { inventoryId: 1 }, 1], ['qm:inventory_update', { inventoryId: 1 }, 2],
        ['blueprint_update', { blueprintId: 1 }, 3], ['academy_update', { courseId: '11111111-1111-4111-8111-111111111111' }, 4],
        ['academy_update', { courseId: '11111111-1111-4111-8111-111111111111' }, 5], ['eam_update', { eamId: thread().id, rev: 2 }, 6],
    ] as Array<[string, unknown, number]>)('%s, its own signal', async (event, payload, i) => {
        const p = PAGES[i];
        await visited(p);
        heard(event, payload);
        await back(p);
        expect(text()).not.toContain(p.shows);
        expect(refreshing()).toBe(false);
        for (const r of p.reads) expect(sent).toContain(r);
    });

    it('a change to this member, the org\'s lists, or a stream that came back', async () => {
        // Three relays naming this member in this file (RELAY_BURST): a fourth would leave DataCore a trailing one to land in some later test.
        for (const signal of [() => heard('user_update', { self: true }), () => heard('reference_update', {}), () => lastLive(rt).opts.onRecover?.()]) {
            await visited(hulls);
            signal();
            await nothing();
            await release();
            await away();
        }
    });

    it('its own signal the relay\'s cooldown still holds back', async () => {
        for (let i = 0; i < 6; i++) heard('fleet_update', { userShipId: 50 + i });
        bodies.fleet_register = () => register([hull(1, 'ALBATROSS'), hull(3, 'GHOSTSHIP')]);
        await visited(hulls);
        bodies.fleet_register = () => register([hull(1, 'ALBATROSS')]);
        heard('fleet_update', { userShipId: 3 });
        await nothing();
        expect(text()).not.toContain('GHOSTSHIP');
    });

    it.each([
        ['another member deleted', { userId: 2, deleted: true }], ['another member changed', { userId: 2 }],
        ['many members', { bulk: true, userIds: [2, 3] }], ['members named for their own permissions', { userIds: [2] }], ['no id at all', {}],
    ])('a user_update naming %s: nobody who has gone is drawn again', async (_what, payload) => {
        const gone = { ...hull(3, 'GHOSTSHIP'), ownerId: 2, owner: { id: 2, name: 'Vance Gone', avatarUrl: null }, mine: false };
        bodies.fleet_register = () => register([hull(1, 'ALBATROSS'), gone]);
        await visited(hulls);
        bodies.fleet_register = () => register([hull(1, 'ALBATROSS')]);
        heard('user_update', payload);
        await nothing();
        expect(text()).not.toContain('GHOSTSHIP');
    });

    it.each(['features_update', 'settings_update'])('%s heard, the modules themselves not read yet', async (event) => {
        await visited(hulls);
        hold = ['main'];
        heard(event, {});
        await nothing();
    });

    it('a departure this member recorded, a flyer they named, a trade\'s stage they delivered', async () => {
        const { default: apiService } = await import('../services/apiService');
        for (const [p, act] of [[hulls, 'personnel:record_departure'], [hulls, 'alliance:name_flyer'], [PAGES[1], 'marketplace:deliver_stage']] as const) {
            await visited(p);
            await apiService.rpc(act, {});
            await back(p);
            expect(text()).not.toContain(p.shows);
            expect(refreshing()).toBe(false);
            await release();
            await away();
        }
    });

    it.each([403, 404, 500])('a %s that lands after the page was left', async (status) => {
        for (const p of [hulls, PAGES[2], PAGES[4]]) {
            await visited(p);
            for (const r of p.reads) refuse[r] = status;
            await back(p);
            expect(text()).toContain(p.shows);
            ui().setActiveView('changelog');
            await sleep(40);
            await release();
            await sleep(40);
            await back(p);
            expect([p.page, text().includes(p.shows), refreshing()]).toEqual([p.page, false, false]);
            await release();
            refuse = {};
            await away();
        }
    });

    it.each([[0, 'Hulls\' reads'], [2, 'the Armoury\'s action']])('a ban or a suspension answered to one read (a 403): no other page draws what it remembered', async (i) => {
        const log = PAGES[6];
        await visited(log);
        await visited(PAGES[i]);
        for (const r of PAGES[i].reads) refuse[r] = 403;
        await back(PAGES[i]);
        await release();
        await until(() => !text().includes(PAGES[i].shows) && /Couldn.t (load|read)/.test(text()), 'refused');
        await away();
        await back(log);
        expect(text()).not.toContain(log.shows);
        expect(refreshing()).toBe(false);
    });

    it('a signal of something else takes nothing', async () => {
        await visited(hulls);
        heard('announcement_update', {});
        heard('qm:inventory_update', { inventoryId: 1 });
        await back(hulls);
        expect(text()).toContain('ALBATROSS');
    });

    it('this member\'s own act on it, not an act elsewhere', async () => {
        const { default: apiService } = await import('../services/apiService');
        await visited(hulls);
        await apiService.rpc('notifications:mark_read', {});
        await back(hulls);
        expect(text()).toContain('ALBATROSS');
        await release();
        await away();
        await visited(hulls);
        await apiService.rpc('fleet:retire_hull', {});
        await nothing();
    });

    it('a live message in the log: nothing remembered is called live', async () => {
        bodies.eam_log = () => ({ entries: [thread({ live: true, stoodDown: null })], next: null, since: null });
        const log = PAGES[6];
        await visited(log);
        await back(log);
        expect(text()).not.toContain(log.shows);
        expect(refreshing()).toBe(false);
    });
});

/** Answers these reads at once (the rest as the test holds them), until the undo is called. */
const answering = (what: string | RegExp, status: number, body: unknown = { message: 'no' }) => {
    const inner = globalThis.fetch;
    let met = 0;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const name = url.includes('/services') ? (JSON.parse(String(init?.body)) as { action: string }).action : url;
        if (typeof what === 'string' ? (name === what || url.includes(`subset=${what}`)) : what.test(url)) {
            met += 1;
            return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
        }
        return inner(input, init);
    }) as typeof fetch;
    return { undo: () => { globalThis.fetch = inner; }, met: () => met };
};

describe('what takes a remembered answer off the open page, its read still out', () => {
    const gone = async (words: string) => {
        await until(() => !text().includes(words) && !refreshing(), `${words} off the screen`);
        await sleep(60);
        expect([text().includes(words), refreshing()]).toEqual([false, false]);
    };

    it.each(['fleet_groups', 'fleet_berths'])('Hulls: %s answers 403, the register out', async (refused) => {
        await visited(hulls);
        const stop = answering(refused, 403);
        await back(hulls, hulls.reads.filter((r) => r !== refused));
        await gone('ALBATROSS');
        stop.undo();
        await release();
        await until(() => text().includes('ALBATROSS'), 'the register');
    });

    it('Logistics: the kit list answers 403, the commodity list out', async () => {
        await visited(PAGES[1]);
        const stop = answering(/subset=logistics_short&kind=kit/, 403);
        await back(PAGES[1], ['logistics_short']);
        await gone('Quantanium');
        stop.undo();
    });

    it.each([
        ['a member deleted', 'user_update', { userId: 2, deleted: true }], ['a module switched', 'features_update', {}], ['a setting changed', 'settings_update', {}],
        ['a list changed', 'reference_update', {}], ['its own signal', 'fleet_update', { userShipId: 1, deleted: true }],
    ] as Array<[string, string, unknown]>)('Hulls: %s heard', async (_what, event, payload) => {
        const mate = { ...hull(3, 'GHOSTSHIP'), ownerId: 2, owner: { id: 2, name: 'Vance Gone', avatarUrl: null }, mine: false };
        bodies.fleet_register = () => register([hull(1, 'ALBATROSS'), mate]);
        await visited(hulls);
        bodies.fleet_register = () => register([hull(1, 'ALBATROSS')]);
        await back(hulls);
        expect(text()).toContain('GHOSTSHIP');
        heard(event, payload);
        await gone('GHOSTSHIP');
        expect(text()).not.toContain('ALBATROSS');
        await release();
        await until(() => text().includes('ALBATROSS') && !refreshing(), 'the answer');
        expect(text()).not.toContain('GHOSTSHIP');
    });

    it.each([
        [1, 'qm:inventory_update', { inventoryId: 1 }], [1, 'warehouse:stock_update', { stockId: 1 }], [2, 'qm:inventory_update', { inventoryId: 1 }], [3, 'blueprint_update', { blueprintId: 1 }],
        [4, 'academy_update', { courseId: '11111111-1111-4111-8111-111111111111' }], [5, 'academy_update', { kind: 'run', sessionId: '22222222-2222-4222-8222-222222222222' }],
        [6, 'eam_update', { eamId: '33333333-3333-4333-8333-333333333333', rev: 2 }],
    ] as Array<[number, string, unknown]>)('page %s: its own %s heard', async (i, event, payload) => {
        const p = PAGES[i];
        await visited(p);
        await back(p, p.reads);
        expect(text()).toContain(p.shows);
        heard(event, payload);
        await gone(p.shows);
        await release();
        await until(() => text().includes(p.shows) && !refreshing(), 'the answer');
    });

    it('this member\'s own act, at press', async () => {
        const { default: apiService } = await import('../services/apiService');
        await visited(hulls);
        await back(hulls, [...hulls.reads, 'fleet:retire_hull']);
        expect(text()).toContain('ALBATROSS');
        void apiService.rpc('fleet:retire_hull', { userShipId: 1 }).catch(() => undefined);
        await gone('ALBATROSS');
        expect(held.length).toBeGreaterThan(0);
    });

    it('a role out and back: let go of, and not drawn again', async () => {
        await visited(hulls);
        await back(hulls, hulls.reads);
        const cut = member({ roleId: 12, permissions: PERMS.filter((p) => p !== 'fleet:manage') });
        bodies['initial-state'] = () => ({ ...boot, currentUser: cut, users: [cut] });
        await auth().refreshUser();
        await until(() => auth().currentUser?.permissions.includes('fleet:manage') === false, 'the role');
        await gone('ALBATROSS');
        bodies['initial-state'] = () => boot;
        await auth().refreshUser();
        await until(() => auth().currentUser?.permissions.includes('fleet:manage') === true, 'the role back');
        await sleep(30);
        expect([text().includes('ALBATROSS'), refreshing()]).toEqual([false, false]);
    });

    it('ten minutes', async () => {
        await visited(hulls);
        await back(hulls);
        expect(text()).toContain('ALBATROSS');
        const real = Date.now;
        Date.now = () => real() + 10 * 60_000;
        // Any word of the memory's is enough to look at the clock (its own timer is the hooks' test).
        heard('eam_update', { eamId: thread().id, rev: 3 });
        await gone('ALBATROSS');
        Date.now = real;
    });
});

describe('an act still out, and a session that is over', () => {
    const rowOf = () => main()?.querySelector('[data-hull-row="1"]')?.textContent ?? '';
    const record = () => ({
        hull: { ...hull(1, 'ALBATROSS'), loadoutNotes: null }, berth: { status: 'ok', berth: { id: 7, name: 'Hangar A', site: null } }, committed: { status: 'ok', rows: [] },
        history: { status: 'ok', rows: [], next: null }, flownOn: { status: 'ok', count: 0 }, loan: { status: 'ok', loan: null }, repair: { status: 'ok', repair: null }, claim: { status: 'ok', claim: null },
        can: { setClaim: true, edit: true, reportOrMove: true, retire: true, requestBooking: false, askClaim: false, book: false },
    });
    const berth = (id: number, name: string) => ({ id, name, platformLocationId: null, site: null, maxSize: 'capital', capacity: 8, storageOnly: false, sortOrder: 0, occupants: 1, largestHeld: 'large' });
    const berths = () => ({ berths: { status: 'ok', rows: [berth(7, 'Hangar A'), berth(8, 'Hangar B')] }, unplaced: { status: 'ok', count: 0 } });
    const set = (el: HTMLSelectElement | HTMLInputElement, proto: object, value: string, event: string) => {
        Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
        el.dispatchEvent(new Event(event, { bubbles: true }));
    };

    it('a berth moved on the hull\'s record, painted at once: the list never goes back to the berth before it', async () => {
        bodies.fleet_berths = berths;
        bodies.fleet_hull = record;
        await visited(hulls);
        ui().openFleet('hulls', 1);
        await until(() => !!main()?.querySelector('[data-testid="hull-berth-pick"]'), 'the record');
        hold = ['fleet:move_berth', ...hulls.reads];
        set(main()?.querySelector('[data-testid="hull-berth-pick"]') as HTMLSelectElement, window.HTMLSelectElement.prototype, '8', 'change');
        await until(() => sent.includes('fleet:move_berth'), 'the act');
        ui().openFleet('hulls', null);
        await sleep(60);
        expect([rowOf(), refreshing(), text().includes('Hangar A')]).toEqual(['', false, false]);
        hold = hulls.reads;
        held.splice(0).forEach((f) => f());
        await release();
        await until(() => rowOf().includes('ALBATROSS'), 'the answer');
    });

    it('a hull renamed on its record, the field left by leaving: the list never goes back to the name before it', async () => {
        bodies.fleet_berths = berths;
        bodies.fleet_hull = record;
        await visited(hulls);
        ui().openFleet('hulls', 1);
        await until(() => !!main()?.querySelector('[data-testid="hull-record"] input'), 'the record');
        const input = [...(main()?.querySelectorAll<HTMLInputElement>('[data-testid="hull-record"] input') ?? [])].find((i) => i.value === 'ALBATROSS') as HTMLInputElement;
        hold = ['fleet:update_hull', ...hulls.reads];
        input.focus();
        set(input, window.HTMLInputElement.prototype, 'PELICAN', 'input');
        await sleep(10);
        input.blur();
        input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
        await until(() => sent.includes('fleet:update_hull'), 'the save');
        ui().openFleet('hulls', null);
        await sleep(60);
        expect([rowOf(), refreshing()]).toEqual(['', false]);
    });

    it('an act sent before the page opens, not answered yet: nothing is drawn', async () => {
        const { default: apiService } = await import('../services/apiService');
        await visited(hulls);
        sent = [];
        hold = ['fleet:retire_hull', ...hulls.reads];
        void apiService.rpc('fleet:retire_hull', { userShipId: 1 }).catch(() => undefined);
        hulls.go();
        await until(() => hulls.reads.every((r) => sent.includes(r)), 'the reads');
        expect([text().includes('ALBATROSS'), refreshing()]).toEqual([false, false]);
    });

    it.each([
        ['a 401', 401, { message: 'no' }], ['a ban', 403, { code: 'ORG_BANNED', ban: { reason: 'x' } }], ['a suspension', 403, { suspended: true, notice: 'x' }],
    ])('%s answered to a read that is not ruled in (My record): no page draws what it remembered', async (_what, status, body) => {
        await visited(hulls);
        const stop = answering('personnel_record', status, body);
        ui().setActiveView('me');
        await until(() => stop.met() > 0, 'the read');
        await sleep(30);
        stop.undo();
        await away();
        await back(hulls);
        expect([text().includes('ALBATROSS'), refreshing()]).toEqual([false, false]);
    });

    it('a 401 answered to an act', async () => {
        const { default: apiService } = await import('../services/apiService');
        await visited(hulls);
        const stop = answering('notifications:mark_read', 401);
        await apiService.rpc('notifications:mark_read', {}).catch(() => undefined);
        stop.undo();
        await back(hulls);
        expect([text().includes('ALBATROSS'), refreshing()]).toEqual([false, false]);
    });
});

describe('the tab is told the session is over, by anything but an answered 401', () => {
    const drawn = () => [text().includes('ALBATROSS'), refreshing()];
    const WALL = { banId: 1, reason: 'x', expiresAt: null, bannedAt: '2026-11-20T18:00:00Z', decidedBy: null, appealStatus: null, canAppeal: false, appealedAt: null, appealDecidedAt: null, declineReason: null };
    /** The org's door (its sign-in button, not the words, which a changelog line on Help also carries, in a button since 12-08), or the wall, is drawn where the app was. */
    const shut = () => [...document.querySelectorAll('button')].some((b) => !b.closest('[data-release]') && /Continue with Discord/.test(b.textContent ?? '')) || /has locked you out/.test(text());
    const inside = () => !!main() && !shut();
    const ENDS = ['revoked', 'signed_out', 'expired', 'access', 'forbidden', 'unauthorised'] as const;

    it.each(ENDS)('the live stream ends (%s), its check not answered: no page that opens, and not the one open', async (why) => {
        await visited(hulls);
        sent = [];
        hold = ['initial-state', ...hulls.reads];
        lastLive(rt).opts.onSessionEnd(why);
        await until(() => sent.includes('initial-state'), 'the check');
        hulls.go();
        await until(() => hulls.reads.every((r) => sent.includes(r)), 'the reads');
        expect(drawn()).toEqual([false, false]);
        await release();
        await until(() => text().includes('ALBATROSS') && !refreshing(), 'the answer');
        await away();
        await back(hulls, ['initial-state', ...hulls.reads]);
        expect(drawn()).toEqual([true, true]);
        lastLive(rt).opts.onSessionEnd(why);
        await until(() => !text().includes('ALBATROSS') && !refreshing(), 'off the screen');
        expect(held.length).toBeGreaterThan(0);
        await sleep(60);
        expect(drawn()).toEqual([false, false]);
    });

    it('the stream ends for access and the check answers a member: nothing from before it, though no signal comes for a minute', async () => {
        await visited(hulls);
        sent = [];
        lastLive(rt).opts.onSessionEnd('access');
        await until(() => sent.includes('initial-state'), 'the check');
        await sleep(40);
        await back(hulls);
        expect(drawn()).toEqual([false, false]);
    });

    it('a forced logout the boot answers', async () => {
        await visited(hulls);
        bodies['initial-state'] = () => ({ ...boot, platformSettings: { force_logout_timestamp: new Date(Date.now() + 60_000).toISOString() } });
        await auth().refreshUser();
        await back(hulls);
        expect(drawn()).toEqual([false, false]);
    });

    it('Sign out, pressed and not finished (the heartbeat\'s forced logout takes the same path)', async () => {
        for (const open of [false, true]) {
            await visited(hulls);
            if (open) {
                await back(hulls, ['user:logout', ...hulls.reads]);
                expect(drawn()).toEqual([true, true]);
            }
            hold = ['user:logout', ...hulls.reads];
            auth().logout();
            if (!open) hulls.go();
            await sleep(60);
            expect(drawn()).toEqual([false, false]);
            expect(shut()).toBe(false);
            await release();
            await until(shut, 'signed out');
            await auth().refreshUser();
            await until(inside, 'signed in again');
            await away();
        }
    });

    it('a ban\'s wall, lifted in place', async () => {
        await visited(hulls);
        bodies['initial-state'] = () => ({ ...boot, currentUser: null, users: [], banNotice: WALL });
        lastLive(rt).opts.onSessionEnd('access');
        await until(shut, 'the wall');
        bodies['initial-state'] = () => boot;
        await auth().refreshUser();
        await until(inside, 'the app again');
        await back(hulls);
        expect(drawn()).toEqual([false, false]);
    });

    it.each([['no member', {}], ['a ban\'s notice', { banNotice: WALL }]])('a boot read after a save answers %s: nothing from before it', async (_what, over) => {
        await visited(hulls);
        bodies['initial-state'] = () => ({ ...boot, currentUser: null, users: [], ...over });
        await auth().refreshUser();
        bodies['initial-state'] = () => boot;
        await auth().refreshUser();
        await until(inside, 'the app');
        await back(hulls);
        expect(drawn()).toEqual([false, false]);
    });

    it('a boot that answers the member it knew takes nothing', async () => {
        await visited(hulls);
        await auth().refreshUser();
        await back(hulls);
        expect(drawn()).toEqual([true, true]);
    });
});

describe('a standing the boot moves, no live event heard: nothing from before it, though the standing is back', () => {
    const features = (boot.orgMeta as { features: Record<string, unknown> }).features;
    it.each([
        ['made a Client (the Client role id alone)', { currentUser: member({ roleId: 5 }), users: [member({ roleId: 5 })] }],
        ['a clearance given', { currentUser: member({ clearanceLevel: { id: 2, level: 2 } }), users: [member({ clearanceLevel: { id: 2, level: 2 } })] }],
        ['a caveat given', { currentUser: member({ limitingMarkers: [{ id: 3 }] }), users: [member({ limitingMarkers: [{ id: 3 }] })] }],
        ['the Fleet switched off', { orgMeta: { ...(boot.orgMeta as object), features: { ...features, fleet: { enabled: false, client_visible: true } } } }],
    ] as Array<[string, Record<string, unknown>]>)('%s', async (_what, over) => {
        await visited(hulls);
        bodies['initial-state'] = () => ({ ...boot, ...over });
        await auth().refreshUser();
        await sleep(30);
        bodies['initial-state'] = () => boot;
        await auth().refreshUser();
        await until(() => !!main(), 'the app');
        await away();
        await back(hulls);
        expect([text().includes('ALBATROSS'), refreshing()]).toEqual([false, false]);
        for (const r of hulls.reads) expect(sent).toContain(r);
    });
});

describe('Home between two visits', () => {
    const trading = member({ permissions: [...PERMS, 'marketplace:view', 'marketplace:list', 'marketplace:contract'] });
    beforeAll(async () => {
        bodies = { ...BODIES, 'initial-state': () => ({ ...boot, currentUser: trading, users: [trading], orgMeta: { features: Object.fromEntries([...MODULES, 'marketplace'].map((k) => [k, { enabled: true, client_visible: true }])), clientRoleId: 5 } }) };
        await release();
        await auth().refreshUser();
        await until(() => auth().currentUser?.permissions.includes('marketplace:contract') === true, 'the Marketplace');
    });
    afterAll(async () => {
        bodies = { ...BODIES };
        await release();
        await auth().refreshUser();
        await until(() => auth().currentUser?.permissions.includes('marketplace:contract') === false, 'without it');
    });

    it.each(PAGES)('$page opens on its last answer: the Marketplace\'s widget only reads', async (p) => {
        bodies['marketplace:contracts'] = () => ({ data: { rows: [] } });
        bodies['marketplace:shelf'] = () => ({ data: { rows: [] } });
        await visited(p);
        sent = [];
        ui().setActiveView('dashboard');
        await until(() => ['marketplace:contracts', 'marketplace:shelf'].every((a) => sent.includes(a)), 'the widget\'s reads');
        await sleep(30);
        await back(p);
        expect([text().includes(p.shows), refreshing()]).toEqual([true, true]);
    });
});

describe('nothing runs off a remembered answer', () => {
    const buttons = (name: RegExp) => [...(main()?.querySelectorAll('button') ?? [])].filter((b) => name.test(b.getAttribute('aria-label') ?? b.textContent ?? ''));

    it('the Armoury\'s and Craftable\'s acts wait for the read', async () => {
        for (const [p, act] of [[PAGES[2], /^Issue MedPen$/], [PAGES[3], /^Request a craft$/]] as const) {
            await visited(p);
            await back(p);
            expect(text()).toContain(p.shows);
            expect(buttons(act)).toHaveLength(0);
            await release();
            await until(() => buttons(act).length === 1, 'the act');
            await away();
        }
    });

    const shelfLine = (over: Record<string, unknown>) => ({ inventoryId: 1, catalogId: 1, name: 'MedPen', category: 'consumable', subcategory: null, condition: 'good', onHand: 4, onIssue: 0, lastCountedAt: null, isConsumable: true, heldAtPlace: 4, level: null, ...over });
    const shelfHead = () => main()?.querySelector('[data-testid="armoury-head"]');

    it('the Armoury\'s head: no figure of the remembered shelf, for the quartermaster', async () => {
        const armoury = PAGES[2];
        bodies.qm_shelf = () => ({ placeId: 7, lines: [shelfLine({ level: 9 })], meta });
        await visited(armoury);
        bodies['qm:list_inventory'] = () => ({ data: [line(1, 'MedPen', { quantityOnHand: 12 })] });
        await back(armoury, ['qm:list_inventory']);
        await sleep(120);
        expect(text()).toContain('MedPen');
        expect(refreshing()).toBe(true);
        expect(shelfHead()?.textContent).toBe('Area18');
        expect(shelfHead()?.querySelectorAll('button')).toHaveLength(0);
        expect(shelfHead()?.getAttribute('aria-busy')).toBe('true');
        await release();
        await until(() => !refreshing() && /On the shelf\D*12/.test(shelfHead()?.textContent ?? ''), 'the figures');
        // The shelf's own read is fresh throughout: its level against a remembered line is a figure of neither answer.
        expect(shelfHead()?.textContent).toMatch(/Below level\D*1/);
        expect(shelfHead()?.getAttribute('aria-busy')).toBeNull();
    });

    it('the Armoury\'s head: no figure of the remembered shelf, for a member who asks', async () => {
        const armoury = PAGES[2];
        const plain = member({ roleId: 12, permissions: PERMS.filter((p) => p !== 'qm:manage' && p !== 'admin:access') });
        bodies['initial-state'] = () => ({ ...boot, currentUser: plain, users: [plain] });
        await auth().refreshUser();
        await until(() => auth().currentUser?.permissions.includes('qm:manage') === false, 'the role');
        await visited(armoury);
        bodies['qm:list_inventory'] = () => ({ data: [line(1, 'MedPen', { quantityOnHand: 3 })] });
        await back(armoury, ['qm:list_inventory']);
        await sleep(100);
        expect(text()).toContain('MedPen');
        expect(refreshing()).toBe(true);
        expect(shelfHead()?.textContent).toBe('Area18');
        expect(main()?.querySelector('[data-testid="armoury-free"]')).toBeNull();
        await release();
        await until(() => !refreshing() && (main()?.querySelector('[data-testid="armoury-free"]')?.textContent ?? '').includes('1'), 'the figure');
        bodies['initial-state'] = () => boot;
        await auth().refreshUser();
        await until(() => auth().currentUser?.permissions.includes('qm:manage') === true, 'the role back');
    });

    it('a store\'s door carries no mark, so its figure waits for the read while the panel below draws what is remembered', async () => {
        const logistics = PAGES[1];
        const doors = () => main()?.querySelector('[data-store-doors]')?.textContent ?? '';
        bodies.warehouse = () => ({ warehouseStock: [], warehouseRequests: [], warehouseCatalog: [], warehouseMeta: null });
        await visited(logistics);
        await back(logistics, ['logistics_short']);
        await sleep(80);
        expect(text()).toContain('Quantanium');
        expect(doors()).toContain('Warehouse');
        expect(doors()).not.toContain('Below level');
        await release();
        await until(() => doors().includes('Below level'), 'the door');
    });

    it('a message opened from the log reads for itself: the panel is not filled from the remembered log', async () => {
        const log = PAGES[6];
        const opened = () => main()?.querySelector('[data-testid="eam-now-open"]')?.textContent ?? '';
        const open = () => ui().viewEam(thread().id);
        await visited(log);
        await back({ go: open });
        expect(text()).toContain('Muster at Area18');
        expect(opened()).not.toBe('');
        expect(opened()).not.toContain('Muster at Area18');
        await release();
        await until(() => opened().includes('Muster at Area18'), 'the message');
    });

    it('a cursor list\'s Older waits: the Pager says Refreshing and its moves do not answer', async () => {
        const courses = PAGES[4];
        await visited(courses);
        await back(courses);
        const move = main()?.querySelector<HTMLButtonElement>('button[data-move="fwd"]');
        expect(move?.getAttribute('aria-disabled')).toBe('true');
        const before = sent.filter((s) => s === 'academy_courses').length;
        move?.click();
        await sleep(10);
        expect(sent.filter((s) => s === 'academy_courses')).toHaveLength(before);
        expect(main()?.querySelector('[data-pager]')?.textContent).toContain('Refreshing');
    });

    it.each([
        ['Hulls', 0, 'Hull pages', () => { bodies.fleet_register = () => register(Array.from({ length: 30 }, (_, i) => hull(i + 1, `HULL ${i + 1}`))); }],
        ['Craftable', 3, 'Craftable pages', () => { bodies['blueprint:list_craftable'] = () => ({ data: Array.from({ length: 30 }, (_, i) => ({ qmCatalogId: i + 1, itemName: `Item ${i + 1}`, category: 'medical', requestable: true, offeredByYou: false })) }); }],
    ] as const)('%s: the Pager over a remembered list says Refreshing, and its moves wait for the read', async (_what, index, label, many) => {
        const p = PAGES[index];
        many();
        const pager = () => main()?.querySelector(`[aria-label="${label}"]`);
        p.go();
        await until(() => !!pager() && !refreshing(), 'the first visit');
        await away();
        await back(p);
        expect(pager()?.textContent).toContain('Page 1 of 2');
        expect(pager()?.textContent).toContain('Refreshing');
        expect(pager()?.getAttribute('aria-busy')).toBe('true');
        const next = pager()?.querySelector<HTMLButtonElement>('button[data-move="fwd"]');
        expect(next?.getAttribute('aria-disabled')).toBe('true');
        next?.click();
        await sleep(10);
        expect(pager()?.textContent).toContain('Page 1 of 2');
        await release();
        await until(() => !refreshing() && pager()?.getAttribute('aria-busy') === null, 'the read');
        expect(pager()?.textContent).not.toContain('Refreshing');
    });

    it('the Armoury: a kit event heard while it draws its last answer reads the shelf once more, never twice', async () => {
        const armoury = PAGES[2];
        bodies.qm_shelf = () => ({ placeId: 7, lines: [shelfLine({ level: 9 })], meta });
        await visited(armoury);
        await back(armoury, ['qm:list_inventory']);
        await until(() => refreshing() && text().includes('MedPen'), 'the remembered shelf');
        await sleep(20);
        const shelves = () => sent.filter((s) => s === 'qm_shelf').length;
        expect(shelves()).toBe(1);
        heard('qm:inventory_update', {});
        await until(() => !text().includes('MedPen'), 'the forgetting');
        await release();
        await until(() => text().includes('MedPen') && !refreshing(), 'the read');
        await sleep(20);
        // The list landed on the same place: its levels are not read for it again (the event's relay reads them, after its cooldown).
        expect(shelves()).toBe(1);
    });

    it('the Armoury: Every place picked while it draws its last answer, then the list forgotten: no shelf read for the place left', async () => {
        const armoury = PAGES[2];
        bodies.qm_shelf = () => ({ placeId: 7, lines: [shelfLine({ level: 9 })], meta });
        await visited(armoury);
        await back(armoury, ['qm:list_inventory']);
        await until(() => refreshing() && text().includes('MedPen'), 'the remembered shelf');
        await sleep(20);
        const shelves = () => sent.filter((s) => s === 'qm_shelf').length;
        expect(shelves()).toBe(1);
        // The Place facet: Every place.
        const facet = [...(main()?.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]') ?? [])].find((b) => (b.textContent ?? '').startsWith('Place'));
        expect(facet).toBeDefined();
        facet?.click();
        await sleep(20);
        const every = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((b) => (b.textContent ?? '').includes('Every place'));
        expect(every).toBeDefined();
        every?.click();
        await until(() => text().includes('Every place'), 'every place picked');
        heard('user_update', { userId: 2 });
        await until(() => !text().includes('MedPen'), 'the forgetting');
        await sleep(60);
        await release();
        await until(() => text().includes('MedPen') && !refreshing(), 'the read');
        await sleep(30);
        expect(shelves()).toBe(1);
        localStorage.removeItem('myrsi.qm.armoury.place');
    });

    it.each([
        ['the Armoury', 2, 'armoury-cut', '[data-testid="armoury-shelf"]', 'Showing the newest 1,000 lines.', () => {
            // Every place: a place's rows come from its own read once the every-place list is cut, and that read is not remembered.
            localStorage.setItem('myrsi.qm.armoury.place', 'all');
            bodies['qm:list_inventory'] = () => ({ data: [line(1, 'MedPen'), ...Array.from({ length: 999 }, (_, i) => line(i + 2, `Old ${i}`, { isArchived: true }))] });
        }],
        ['Craftable', 3, 'craftable-cut', '[aria-label="Craftable items"]', 'The first 500 items are shown.', () => {
            bodies['blueprint:list_craftable'] = () => ({ data: Array.from({ length: 500 }, (_, i) => ({ qmCatalogId: i + 1, itemName: i === 0 ? 'Field dressing' : `Item ${i + 1}`, category: 'medical', requestable: true, offeredByYou: false })) });
        }],
    ] as const)('%s: a cut remembered list says it is cut inside its busy region, with the mark', async (_what, index, testId, region, words, cut) => {
        const p = PAGES[index];
        cut();
        await visited(p);
        await back(p);
        const said = main()?.querySelector(`[data-testid="${testId}"]`);
        expect(said?.textContent).toContain(words);
        expect(said?.closest(region)?.getAttribute('aria-busy')).toBe('true');
        expect(said?.querySelector('[data-refreshing]')).not.toBeNull();
        expect(text().split(words)).toHaveLength(2);
        await release();
        await until(() => !refreshing(), 'the read');
        const fresh = main()?.querySelector(`[data-testid="${testId}"]`);
        expect(fresh?.textContent).toBe(words);
        localStorage.removeItem('myrsi.qm.armoury.place');
    });

    it('Hulls: the header\'s figures are the fresh answer\'s, and the page the address names is kept', async () => {
        const header = () => document.body.textContent ?? '';
        await visited(hulls);
        bodies.fleet_register = () => register(Array.from({ length: 30 }, (_, i) => hull(i + 1, i === 0 ? 'ALBATROSS' : `HULL ${String(i).padStart(2, '0')}`)));
        await back({ go: () => ui().openFleet('hulls', null, { p: 2 }) });
        expect(text()).toContain('ALBATROSS');
        expect(header()).not.toContain('2 hulls · 2 shared');
        expect(ui().fleetQuery?.p).toBe(2);
        await release();
        await until(() => !refreshing() && /Page 2 of 2/.test(text()), 'page 2');
        expect(ui().fleetQuery?.p).toBe(2);
        expect(header()).toContain('30 hulls · 30 shared');
    });

    it('Hulls: a search typed or a size chosen while it refreshes is never thrown to the page the address named', async () => {
        const named = { go: () => ui().openFleet('hulls', null, { p: 2 }) };
        bodies.fleet_register = () => register(Array.from({ length: 80 }, (_, i) => hull(i + 1, i === 0 ? 'ALBATROSS' : `HULL ${String(i).padStart(2, '0')}`)));
        await visited(hulls);
        await back(named);
        await until(() => /Page 2 of 4/.test(text()), 'the page named');
        const input = main()?.querySelector<HTMLInputElement>('input[type="search"]') as HTMLInputElement;
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(input, 'hull');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await until(() => /Page 1 of 4/.test(text()), 'the search\'s first page');
        expect(refreshing()).toBe(true);
        await release();
        await until(() => !refreshing(), 'the answer');
        await sleep(30);
        expect(/Page \d+ of \d+/.exec(text())?.[0]).toBe('Page 1 of 4');
        expect(ui().fleetQuery?.p).toBeUndefined();
        await away();
        await back(named);
        await until(() => /Page 2 of 4/.test(text()), 'the page named');
        const press = (words: string) => [...document.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(words))?.click();
        press('Rows:');
        await until(() => (document.body.textContent ?? '').includes('50 per page'), 'the sizes');
        press('50 per page');
        await until(() => /Page 1 of 2/.test(text()), 'the first page of that size');
        await release();
        await until(() => !refreshing(), 'the answer');
        await sleep(30);
        expect(/Page \d+ of \d+/.exec(text())?.[0]).toBe('Page 1 of 2');
        localStorage.removeItem('myrsi.pageSize.v1:fleet.hulls');
    });

    it('Hulls: the foot under the list waits for the register, and so does the act it carries', async () => {
        const foot = () => main()?.querySelector('[data-testid="hulls-foot"]')?.textContent ?? '';
        bodies.fleet_register = () => funnelled({ onPaper: 99, keptPrivate: 7, exclusions: { archived: 41, departedOrClient: 3 } }, [hull(1, 'ALBATROSS')]);
        await visited(hulls);
        bodies.fleet_register = () => funnelled({ onPaper: 12, keptPrivate: 2, exclusions: { archived: 5, departedOrClient: 0 } }, [hull(1, 'ALBATROSS')]);
        await back(hulls);
        expect(text()).toContain('ALBATROSS');
        expect(foot()).toBe('');
        expect(main()?.querySelector('[data-action="ask-capability"]')).toBeNull();
        await release();
        await until(() => !refreshing() && foot().includes('Hulls on record: 12'), 'the answer');
        expect(foot()).toMatch(/2 kept private, never listed.*5 retired not counted/);
        expect(main()?.querySelector('[data-action="ask-capability"]')).not.toBeNull();
    });

    it('Hulls: a cut remembered list still says it is cut, inside what is marked busy', async () => {
        bodies.fleet_register = () => { const r = register([hull(1, 'ALBATROSS')]); return { ...r, hulls: { ...r.hulls, hullsMeta: { cap: 1, returned: 1, saturated: true, oldestIncludedAt: null } } }; };
        await visited(hulls);
        await back(hulls);
        const said = main()?.querySelector('[data-testid="hulls-foot"]');
        expect(said?.textContent).toBe('The list shows its first 1 hulls.');
        expect(said?.getAttribute('aria-busy')).toBe('true');
    });

    it('Hulls: nothing is booked or clear now, and nothing pulses, off a remembered register', async () => {
        const row = () => main()?.querySelector('[data-hull-row="1"]')?.textContent ?? '';
        bodies.fleet_register = () => funnelled({ bookedNow: 1, bookedNowIds: [1] }, [hull(1, 'ALBATROSS'), hull(2, 'HERON')]);
        await visited(hulls);
        await back(hulls);
        expect(row()).toContain('ALBATROSS');
        expect(row()).toContain('Booked');
        expect(refreshing()).toBe(true);
        expect(text()).not.toMatch(/Booked now|clear now/);
        expect(main()?.querySelectorAll('[data-live], .animate-pulse-live')).toHaveLength(0);
        await release();
        await until(() => !refreshing() && row().includes('Booked now'), 'the answer');
        expect(text()).toContain('1 clear now');
        expect(main()?.querySelectorAll('[data-hull-row="1"] [data-live]').length).toBeGreaterThan(0);
    });

    it('Hulls, a window chosen: nothing of a remembered register is drawn beside its rows', async () => {
        const at = Date.now();
        const span = { startsAt: new Date(at).toISOString(), endsAt: new Date(at + 10_800_000).toISOString() };
        bodies.fleet_readiness = () => ({ window: span, rows: { status: 'ok', rows: [{ hull: hull(1, 'ALBATROSS'), failures: [], clear: true, crew: { state: 'not_assessed', reason: 'no_operation' }, coverNote: null, ownerGated: false, marked: null, clash: null }], assessed: 1, clear: 1, privateCount: 0 } });
        bodies.fleet_calendar = () => ({ window: span, hulls: { status: 'ok', rows: [] }, bookings: { status: 'ok', rows: [] } });
        bodies.fleet_register = () => ({ ...funnelled({ onPaper: 99, keptPrivate: 7, exclusions: { archived: 41, departedOrClient: 0 } }, [hull(1, 'ALBATROSS'), hull(2, 'HERON')]), privateByCapability: { status: 'ok', counts: { search_recovery: 7 } } });
        await visited(hulls);
        bodies.fleet_register = () => register([hull(1, 'ALBATROSS')]);
        await back({ go: () => ui().openFleet('hulls', null, { ready: 'next' }) }, ['fleet_register']);
        await until(() => (main()?.querySelector('[data-testid="hulls-list"]')?.textContent ?? '').includes('ALBATROSS') && !refreshing(), 'the window');
        expect(text()).not.toMatch(/Hulls on record|41 retired|kept private|8 hulls/);
        await release();
        await until(() => text().includes('Hulls on record: 1'), 'the register');
    });

    it('Hulls, the chain of command: loading until the register is read, for a viewer without fleet:manage', async () => {
        const plain = member({ roleId: 12, permissions: PERMS.filter((p) => p !== 'fleet:manage' && p !== 'admin:access') });
        bodies['initial-state'] = () => ({ ...boot, currentUser: plain, users: [plain] });
        await auth().refreshUser();
        await until(() => auth().currentUser?.permissions.includes('fleet:manage') === false, 'the role');
        bodies.fleet_groups = () => ({ groups: { status: 'ok', rows: [{ id: 3, name: 'First wing', type: 'Custom', parentId: null, commanderId: null, description: null, icon: null, sortOrder: 0, hulls: [{ assignmentId: 1, sortOrder: 0, hull: hull(1, 'ALBATROSS') }], withheld: 0 }] }, unplaced: { status: 'ok', count: 1 } });
        const go = () => ui().openFleet('hulls', null, { by: 'command' });
        const tree = () => main()?.querySelector('[data-testid="fleet-page-hulls"]');
        await visited({ go, shows: 'ALBATROSS' });
        bodies.fleet_register = () => funnelled({ bookedNow: 1, bookedNowIds: [1] }, [hull(1, 'ALBATROSS')]);
        await back({ go }, ['fleet_register']);
        await until(() => !!main()?.querySelector('[data-testid="hulls-command-tree"]'), 'the list');
        main()?.querySelector<HTMLButtonElement>('[data-testid="hulls-command-tree"]')?.click();
        await until(() => !!main()?.querySelector('[data-testid="hulls-command-list"]'), 'the tree');
        await sleep(80);
        expect(tree()?.querySelector('[aria-label="Loading the chain of command"]')).not.toBeNull();
        expect(text()).not.toMatch(/HERON|clear now|First wing/);
        await release();
        await until(() => text().includes('0 clear now'), 'the register');
        expect(text()).not.toContain('HERON');
        bodies['initial-state'] = () => boot;
        await auth().refreshUser();
        await until(() => auth().currentUser?.permissions.includes('fleet:manage') === true, 'the role back');
    });

    it('Craftable: the figure waits for the read, and a search typed meanwhile is never answered by the list remembered', async () => {
        const craft = PAGES[3];
        const headline = () => main()?.querySelector('[data-testid="craftable-headline"]')?.textContent ?? null;
        await visited(craft);
        await back(craft);
        expect(text()).toContain(craft.shows);
        expect(headline()).toBeNull();
        expect(text()).not.toMatch(/on offer|match/);
        expect(main()?.querySelector('[aria-label="On offer"]')?.getAttribute('aria-busy')).toBe('true');
        const input = main()?.querySelector<HTMLInputElement>('input[type="search"]') as HTMLInputElement;
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(input, 'zzz');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await until(() => !text().includes(craft.shows), 'the search');
        expect(input.isConnected).toBe(true);
        expect(text()).not.toMatch(/Nothing matches|on offer|match/);
        bodies['blueprint:list_craftable'] = () => ({ data: [] });
        await release();
        await until(() => text().includes('Nothing matches.') && headline() === '0', 'the answer');
        expect(main()?.querySelector('[aria-label="On offer"]')?.getAttribute('aria-busy')).toBeNull();
    });

    it.each([['Hulls', 0], ['Craftable', 3]] as const)('%s: a search being typed when the page empties (a member changed): the focus comes back to it', async (_what, index) => {
        const p = PAGES[index];
        await visited(p);
        await back(p);
        const search = () => main()?.querySelector<HTMLInputElement>('input[type="search"]') ?? null;
        await until(() => search() !== null, 'the bar');
        // The view change hands focus to the page first (a timer after its commit); a member types after that.
        await until(() => document.activeElement !== null && document.activeElement !== document.body, 'the page took focus');
        search()?.focus();
        // A member types: the key press is what tells the shell's focus hand-off (handFocusToNewPage) they have moved on.
        search()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(search(), 'al');
        search()?.dispatchEvent(new Event('input', { bubbles: true }));
        heard('user_update', { userId: 2 });
        await until(() => search() === null, 'the page emptied');
        expect(document.activeElement).toBe(document.body);
        await release();
        await until(() => search() !== null && !refreshing(), 'the read');
        expect(document.activeElement).toBe(search());
    });

    it('Hulls: a filter that leaves none of the remembered hulls is loading, never "No hull matches."', async () => {
        await visited(hulls);
        await back({ go: () => ui().openFleet('hulls', null, { q: 'osprey' }) });
        expect(text()).not.toContain('No hull matches.');
        await release();
        await until(() => text().includes('No hull matches.') && !refreshing(), 'the answer');
    });

    it('the Armoury: an item the remembered shelf does not hold stays in the address until the read answers', async () => {
        const armoury = PAGES[2];
        await visited(armoury);
        bodies['qm:list_inventory'] = () => ({ data: [line(1, 'MedPen'), line(9, 'Crate')] });
        await back({ go: () => ui().openQuartermaster('quartermaster', { item: '9' }) });
        expect(ui().storeItem).toBe('9');
        await release();
        await until(() => text().includes('Crate') && !refreshing(), 'the item');
        expect(ui().storeItem).toBe('9');
        // An item the read does not hold corrects it, as before.
        ui().openQuartermaster('quartermaster', { item: '77' });
        await until(() => ui().storeItem === null, 'the correction');
    });
});

describe('the pages that stay out', () => {
    it.each([
        ['blueprint requests (an offered price)', 'blueprints', 'blueprint:list_requests'],
        ['My record', 'me', 'personnel_record'],
        ['Alliances', 'alliances', 'link_partners'],
    ])('%s is read and draws nothing remembered', async (_what, view, read) => {
        sent = [];
        ui().setActiveView(view);
        await until(() => sent.includes(read), 'the first visit');
        await sleep(30);
        await away();
        await back({ go: () => ui().setActiveView(view) });
        expect(refreshing()).toBe(false);
        expect(text()).not.toContain('Refreshing');
    });
});

describe('the live stream closes the platform', () => {
    it('the closed page at once, and nothing from before it once the platform opens in place', async () => {
        await visited(hulls);
        await back(hulls, hulls.reads);
        expect([text().includes('ALBATROSS'), refreshing()]).toEqual([true, true]);
        lastLive(rt).opts.onPlatformClosed({ code: 'PLATFORM_CLOSED', message: 'Closed for the move.' });
        await vi.waitFor(() => { if (!(document.body.textContent ?? '').includes('Closed for the move.')) throw new Error('the closed page'); }, { timeout: timeBudget(8_000), interval: 10 });
        expect(document.body.textContent).not.toContain('ALBATROSS');
        await release();
        bodies['initial-state'] = () => ({ ...boot, platformSettings: {}, maintenance: { on: false, bypass: false, phase: 'none', window: null } });
        await auth().refreshUser();
        await until(() => !!main(), 'open again');
        await away();
        await back(hulls);
        expect([text().includes('ALBATROSS'), refreshing()]).toEqual([false, false]);
        for (const r of hulls.reads) expect(sent).toContain(r);
    });

    it('a close the boot answers, no refusal heard, lifted in place: nothing from before it', async () => {
        await visited(hulls);
        bodies['initial-state'] = () => ({ ...boot, platformSettings: { maintenance_message: 'Closed by the boot.' }, maintenance: { on: true, bypass: false, phase: 'closed', window: null } });
        await auth().refreshUser();
        await vi.waitFor(() => { if (!(document.body.textContent ?? '').includes('Closed by the boot.')) throw new Error('the closed page'); }, { timeout: timeBudget(8_000), interval: 10 });
        bodies['initial-state'] = () => ({ ...boot, platformSettings: {}, maintenance: { on: false, bypass: false, phase: 'none', window: null } });
        await auth().refreshUser();
        await until(() => !!main(), 'open again');
        await away();
        await back(hulls);
        expect([text().includes('ALBATROSS'), refreshing()]).toEqual([false, false]);
        for (const r of hulls.reads) expect(sent).toContain(r);
    });
});
