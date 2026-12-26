import React from 'react';
import { preloadable } from '../lib/preloadable';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// One h1 per screen, owned by the page's ModuleHeader or PageBar; the top bar and the sidebar carry none. Every routed view
// key DashboardApp hands its code for (VIEW_CODE, the Client's CLIENT_VIEW_CODE: as tests/viewCode.test.tsx reads them),
// drawn with its REAL code inside the REAL Header and Sidebar, in an empty world: every context hook answers an empty value
// that reads as nothing (no rows, no names, every read still out). A page's heading is drawn before its data, so the empty
// world is where a dropped header or a second hand h1 shows. A view that stops drawing here fails as surely as one that
// breaks the rule. EXEMPT is frozen and may only shrink. tests/shellOneH1.test.tsx holds the bar's half against each
// module's header as the module defines it.
// =============================================================================

vi.setConfig({ testTimeout: timeBudget(30_000), hookTimeout: timeBudget(60_000) });

const { stubContext, world, operation, request } = vi.hoisted(() => {
    const noop = () => undefined;
    const ARRAY_METHODS = new Set(['map', 'filter', 'forEach', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex', 'reduce', 'reduceRight', 'includes', 'indexOf', 'lastIndexOf', 'slice', 'concat', 'flat', 'flatMap', 'join', 'at', 'sort', 'toSorted', 'reverse', 'toReversed']);
    /**
     * The empty value: any property is itself, a call is itself, it iterates as nothing, counts 0, turns into '' (0 as a
     * number), and is drawn as nothing. Over a function, so React never takes it for an element, an array or a promise.
     */
    // eslint-disable-next-line prefer-const
    let empty: unknown;
    const handler: ProxyHandler<() => void> = {
        get(_t, prop) {
            if (prop === Symbol.iterator) return function* none() { /* nothing */ };
            if (prop === Symbol.toPrimitive) return (hint: string) => (hint === 'number' ? 0 : '');
            if (typeof prop === 'symbol') return undefined;
            // A thenable that never settles: an awaited call waits for ever, as a read still out does.
            if (prop === 'then') return () => empty;
            if (prop === '$$typeof' || prop === 'nodeType') return undefined;
            if (prop === 'current') return null;
            if (prop === 'length' || prop === 'size') return 0;
            if (prop === 'toString' || prop === 'toLocaleString' || prop === 'toJSON') return () => '';
            if (prop === 'valueOf') return () => 0;
            if (ARRAY_METHODS.has(prop)) { const a: unknown[] = []; return (a as unknown as Record<string, (...x: unknown[]) => unknown>)[prop].bind(a); }
            return empty;
        },
        apply: () => empty,
        has: () => false,
        ownKeys: () => [],
        getOwnPropertyDescriptor: () => undefined,
    };
    empty = new Proxy(() => undefined, handler);
    /** An answer with the fields a test names, and the empty value for every other. */
    const withE = <T extends object>(o: T): T => new Proxy(o, { get: (t, p) => (p in t ? (t as Record<PropertyKey, unknown>)[p] : typeof p === 'symbol' ? undefined : empty) });
    /** Who is looking, and the navigation fields a case names over the start (People Ops opened on a case). */
    const world = { client: false, nav: {} as Record<string, unknown> };
    const member = { id: 7, name: 'Ghostlight Vance', avatarUrl: '/a.png', role: 'Member', roleId: 1, rank: { name: 'Ensign' }, timezone: 'UTC', dateFormat: 'DD/MM/YYYY', organizationId: 'org-1' };
    const client = { ...member, id: 9, name: 'Wren Calder', role: 'Client', roleId: 3 };
    /** A record on screen, as a list hands it over: an operation, a request. */
    // Concluded, the host's, with money on it and ready to settle: the settle page draws it (any other, and it moves on).
    const operation = withE({
        id: '0f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f', organizationId: 'org-1', title: 'Kestrel Sweep', name: 'Kestrel Sweep', status: 'Concluded',
        createdAt: '2026-11-20T10:00:00.000Z', startsAt: '2026-11-21T10:00:00.000Z', tracksUec: true, totalUec: 120000, totalCosts: 0,
        settleReadyAt: '2026-11-21T14:00:00.000Z', settledAt: null, payoutMode: 'equal',
    });
    const request = withE({ id: '6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c2d', status: 'Submitted', serviceType: 'Rescue', clientId: 9, createdAt: '2026-11-20T10:00:00.000Z', updatedAt: '2026-11-20T10:00:00.000Z' });
    /** The navigation state as it starts: each module on its first page, nothing selected (an operation for the settle page). */
    const NAV_START: Record<string, unknown> = {
        meTab: 'record', recordTab: 'record', consolePage: 'home', financePage: 'treasury', govPage: 'overview', intelPage: 'index', wikiTab: 'home',
        selectedOperation: operation,
        // No case open: People Ops on its own landing (an empty value here is a case named, and drew the case file instead).
        peopleOpsCase: null,
    };
    const navigation = new Proxy({}, {
        get: (_t, p) => {
            if (typeof p === 'symbol') return undefined;
            if (p in world.nav) return world.nav[p];
            if (p in NAV_START) return NAV_START[p];
            if (/^(set|open|replace|clear|view|go|close|toggle)[A-Z]/.test(p)) return empty;
            if (/^(selected|editing)|(Page|Tab|Record|Entry|Who|Act|Form|Statement|Search|Subject|Id)$/.test(p)) return null;
            return empty;
        },
    });
    /** What a hook answers instead of the empty value, by the hook's name. */
    const OVERRIDES = new Map<string, () => unknown>([
        ['useNavigation', () => navigation],
        ['useUI', () => navigation],
        ['useAuth', () => withE({
            currentUser: withE(world.client ? client : member),
            // A member who holds everything sees every control a page draws; a Client holds the Client's own.
            hasPermission: (p: string) => (world.client ? ['request:create', 'request:cancel', 'request:rate', 'marketplace:view'].includes(p) : true),
            isInitialized: true, isLoadingAuth: false, idleTime: 0, logout: noop,
        })],
        ['useData', () => withE({ orgMeta: withE({ clientRoleId: 3, features: withE({ finances: { enabled: true } }) }), hydratedServiceRequests: [] })],
        ['useConfig', () => withE({ brandingConfig: withE({ name: 'Lyra Org', iconUrl: '/icon.svg', dutyTimeoutMinutes: 30 }), serverBuildVersion: null })],
        ['useFormatDate', () => withE({ prefs: { dateFormat: 'DD/MM/YYYY', timezone: 'UTC' }, formatDate: () => '1 Dec', formatDateTime: () => '1 Dec 10:00' })],
        ['useMembers', () => withE({
            allUsers: [], dutyMode: 'off', onDutyCount: 0, specializationTags: [], elements: [], elementsUnknown: false, elementsWithheld: false,
            myElement: null, myWatch: null, myWatchUnknown: false, myShift: null, dutyReads: 0,
        })],
        ['useRadio', () => withE({ isConnected: false, isTransmitting: false, activeSpeakers: [], nets: [], talkRoom: null })],
        ['useActionRequired', () => withE({ needsYou: [], happened: [], openActionCount: 0, unreadCount: 0 })],
    ]);
    /** A context module with every hook answering the empty value (or its override) and every provider a pass-through. */
    const stubContext = (real: Record<string, unknown>) => Object.fromEntries(Object.entries(real).map(([k, v]) => {
        if (typeof v === 'function' && /^use[A-Z]/.test(k)) return [k, OVERRIDES.get(k) ?? (() => empty)];
        if (typeof v === 'function' && /Provider$/.test(k)) return [k, ({ children }: { children?: unknown }) => children];
        return [k, v];
    }));
    return { stubContext, world, operation, request };
});

vi.mock('../contexts/ActionRequiredProvider', async (o) => stubContext(await o()));
vi.mock('../contexts/ActivityContext', async (o) => stubContext(await o()));
vi.mock('../contexts/AnnouncementsContext', async (o) => stubContext(await o()));
vi.mock('../contexts/AuthContext', async (o) => stubContext(await o()));
vi.mock('../contexts/ConfigContext', async (o) => stubContext(await o()));
vi.mock('../contexts/DataContext', async (o) => stubContext(await o()));
vi.mock('../contexts/DataCoreContext', async (o) => stubContext(await o()));
vi.mock('../contexts/DutyLineProvider', async (o) => stubContext(await o()));
vi.mock('../contexts/EamContext', async (o) => stubContext(await o()));
vi.mock('../contexts/FinancesContext', async (o) => stubContext(await o()));
vi.mock('../contexts/FleetContext', async (o) => stubContext(await o()));
vi.mock('../contexts/GovernmentContext', async (o) => stubContext(await o()));
vi.mock('../contexts/HIDPTTContext', async (o) => stubContext(await o()));
vi.mock('../contexts/HRContext', async (o) => stubContext(await o()));
vi.mock('../contexts/IntelContext', async (o) => stubContext(await o()));
vi.mock('../contexts/MarketplaceLiveWorkContext', async (o) => stubContext(await o()));
vi.mock('../contexts/MembersContext', async (o) => stubContext(await o()));
vi.mock('../contexts/ModalRegistryContext', async (o) => stubContext(await o()));
vi.mock('../contexts/NavigationContext', async (o) => stubContext(await o()));
vi.mock('../contexts/NotificationContext', async (o) => stubContext(await o()));
vi.mock('../contexts/OperationsContext', async (o) => stubContext(await o()));
vi.mock('../contexts/PersistentNotificationsContext', async (o) => stubContext(await o()));
vi.mock('../contexts/PushNotificationContext', async (o) => stubContext(await o()));
vi.mock('../contexts/QuartermasterContext', async (o) => stubContext(await o()));
vi.mock('../contexts/RadioContext', async (o) => stubContext(await o()));
vi.mock('../contexts/ReadMemoryProvider', async (o) => stubContext(await o()));
vi.mock('../contexts/RequestsContext', async (o) => stubContext(await o()));
vi.mock('../contexts/SearchContext', async (o) => stubContext(await o()));
vi.mock('../contexts/SessionContext', async (o) => stubContext(await o()));
vi.mock('../contexts/UIContext', async (o) => stubContext(await o()));
vi.mock('../contexts/WarehouseContext', async (o) => stubContext(await o()));
vi.mock('../contexts/WikiContext', async (o) => stubContext(await o()));
vi.mock('../hooks/useActionRequired', async (o) => stubContext(await o()));
// Every read is still out: nothing answers, nothing fails.
vi.mock('../services/apiService', async (o) => ({
    ...(await o<Record<string, unknown>>()),
    default: new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : () => new Promise(() => undefined)) }),
}));

/**
 * How many drawn places are waiting on their code right now (lib/chunkPending.ts, counted by every preloadable that draws its
 * fallback): a page is judged only once none is, so a part whose code lands late (People Ops' case file, the console's home)
 * is judged as it draws, never as its skeleton. The real count runs as well: the shell's bar reads it.
 */
const chunks = vi.hoisted(() => ({ waiting: 0 }));
vi.mock('../lib/chunkPending', async (original) => {
    const real = await original<typeof import('../lib/chunkPending')>();
    return {
        ...real,
        beginChunkWait: () => {
            const end = real.beginChunkWait();
            chunks.waiting += 1;
            let ended = false;
            return () => {
                if (!ended) { ended = true; chunks.waiting -= 1; }
                end();
            };
        },
    };
});

/** The two maps DashboardApp hands over, as it hands them. */
const registered = vi.hoisted(() => ({ member: {} as Record<string, unknown>, client: {} as Record<string, unknown> }));
vi.mock('../lib/screenPreload', async (original) => {
    const real = await original<typeof import('../lib/screenPreload')>();
    return {
        ...real,
        registerViewCode: (member: Record<string, unknown>, client: Record<string, unknown>) => {
            registered.member = member;
            registered.client = client;
            real.registerViewCode(member as never, client as never);
        },
    };
});

type Screen = React.ComponentType<Record<string, unknown>> & { preload: () => Promise<void> };

/**
 * Frozen, and it may only shrink: keys whose code is never a page of its own inside <main>: the legacy case keys, which
 * redirect to the case file. A key here that comes to draw
 * one h1 in <main> fails until it leaves the list.
 */
// Case-file-detail joined the legacy case keys when the v15 application file retired (it redirects to the case). Admin left
// it: judged settled, the console's home draws its one h1 in <main>.
const EXEMPT: ReadonlySet<string> = new Set(['applicant-detail', 'internal-transfer-detail', 'internal-job-detail', 'security-vetting', 'case-file-detail']);
/**
 * When a page is judged: once no drawn place waits on its code, and only after a quiet round of four 25 ms ticks in which none
 * did, so a part that lands is given the whole round to draw what it draws (a second h1 included) before the count is taken. A
 * fixed round alone judged People Ops' case file by its skeleton whenever its code took longer than the round. Bounded: a page
 * still waiting on its code after the budget is named as such, never judged.
 */
const SETTLE_TICKS = 4;
const SETTLE_MS = 25;
const CODE_BUDGET_MS = timeBudget(20_000);

/** Ticks until a whole round passes with no place waiting on its code; false when the budget ran out first. */
async function settled(): Promise<boolean> {
    const until = Date.now() + CODE_BUDGET_MS;
    for (;;) {
        let quiet = chunks.waiting === 0;
        for (let i = 0; i < SETTLE_TICKS; i++) {
            await act(async () => { await new Promise((r) => setTimeout(r, SETTLE_MS)); });
            if (chunks.waiting > 0) quiet = false;
        }
        if (quiet) return true;
        if (Date.now() > until) return false;
    }
}

const noop = () => undefined;
/** The props DashboardApp's switch hands each key's code (a record's own object as a list hands it over). */
const PROPS: Record<string, Record<string, unknown>> = {
    profile: { standalone: true },
    account: { standalone: true },
    'unit-detail': { unitId: 'unit-1', onBack: noop },
    operations: { view: 'operations' },
    'event-new': { view: 'event-new' },
    'event-detail': { view: 'event-detail' },
    'operation-detail': { operation, onBack: noop },
    'request-detail': { request, onBack: noop, dialogAsked: false, closeDialogs: noop },
    'blueprints-craftable': { page: 'craftable' },
    'blueprints-registry': { page: 'registry' },
    'quartermaster-requests': { page: 'requests' },
    'quartermaster-catalogue': { page: 'catalogue' },
    'quartermaster-record': { page: 'record' },
    'warehouse-withdrawals': { page: 'withdrawals' },
    'warehouse-catalogue': { page: 'catalogue' },
    'warehouse-movements': { page: 'movements' },
    logistics: { page: 'hub' },
    'logistics-short': { page: 'short' },
    'logistics-places': { page: 'places' },
    'logistics-movements': { page: 'movements' },
    'logistics-era': { page: 'era' },
    tos: { onBack: noop },
    changelog: { onBack: noop },
    'whats-coming': { onBack: noop },
};
const CLIENT_PROPS: Record<string, Record<string, unknown>> = {
    dashboard: { openRateRequestModal: noop },
    'request-detail': { request, onBack: noop, openRateRequestModal: noop },
};

let Header: React.ComponentType<Record<string, unknown>>;
let Sidebar: React.ComponentType<Record<string, unknown>>;
let ClientTopBar: React.ComponentType<Record<string, unknown>>;
/** A Client's gate as the shell reads it: the client places by the permissions the world gives them. */
const CLIENT_GATE = {
    hasPermission: (p: string) => ['request:create', 'request:cancel', 'request:rate', 'marketplace:view'].includes(p),
    isClient: true,
    features: undefined,
    governmentsEnabled: false,
};

class Boundary extends React.Component<{ children: React.ReactNode }, { error: string | null }> {
    state = { error: null as string | null };
    static getDerivedStateFromError(e: unknown) { return { error: e instanceof Error ? e.message : String(e) }; }
    render() { return this.state.error ? <p data-testid="view-crashed">{this.state.error}</p> : this.props.children; }
}

/** DashboardApp's frame: the sidebar, then the column holding the bar and <main>; a Client's is the org's top bar over <main>. */
function Shell({ view, children }: { view: string; children: React.ReactNode }) {
    if (world.client) {
        return (
            <div data-shell-root="">
                <ClientTopBar activeView={view} setActiveView={noop} gate={CLIENT_GATE} />
                <main id="main"><Boundary>{children}</Boundary></main>
            </div>
        );
    }
    return (
        <div data-shell-root="">
            <Sidebar activeView={view} setActiveView={noop} isSidebarCollapsed={false} setIsSidebarCollapsed={noop} isMobileOpen={false} setIsMobileOpen={noop} />
            <div>
                <Header activeView={view} setActiveView={noop} toggleMobileSidebar={noop} isMobileSidebarOpen={false} />
                <main id="main"><Boundary>{children}</Boundary></main>
            </div>
        </div>
    );
}

/** Draws a key's code in the shell and says how it broke the rule, or null when it drew exactly one h1, in <main>. */
async function brokenRule(code: Screen, key: string, props: Record<string, unknown>): Promise<string | null> {
    await code.preload();
    try {
        render(<Shell view={key}>{React.createElement(code, props)}</Shell>);
        // Judged settled: every part's code here and a quiet round after it (settled, above). One tick and then a fixed
        // round each made the answer depend on how loaded the machine was.
        if (!(await settled())) return `${key}: still waiting on its code after ${CODE_BUDGET_MS} ms`;
        const crashed = screen.queryByTestId('view-crashed')?.textContent ?? null;
        if (crashed !== null) return `${key}: crashed (${crashed})`;
        const all = [...document.querySelectorAll('h1')];
        const main = document.getElementById('main') as HTMLElement;
        const inMain = all.filter((h) => main.contains(h)).length;
        const outside = all.length - inMain;
        const inBar = screen.getByTestId(world.client ? 'client-top-bar' : 'shell-header').querySelectorAll('h1, h2, [role="heading"]').length;
        return inMain === 1 && outside === 0 && inBar === 0 ? null : `${key}: ${inMain} h1 in <main>, ${outside} outside it, ${inBar} headings in the bar`;
    } catch (e) {
        return `${key}: crashed outside the page (${e instanceof Error ? e.message : String(e)})`;
    } finally {
        cleanup();
    }
}

beforeAll(async () => {
    vi.stubGlobal('fetch', () => new Promise(() => undefined));
    // A desk-width window: no query matches (the sidebar is a column, no phone layout, motion as drawn).
    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: false, media: query, onchange: null, addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop, dispatchEvent: () => false,
    }));
    await import('../DashboardApp');
    Header = (await import('../components/layout/Header')).default as never;
    Sidebar = (await import('../components/layout/Sidebar')).default as never;
    ClientTopBar = (await import('../components/layout/ClientTopBar')).default as never;
});
afterEach(() => { cleanup(); world.client = false; world.nav = {}; });
afterAll(() => { vi.unstubAllGlobals(); });

describe('one h1 per screen: every routed view, its real code, inside the real shell', () => {
    it('walks every key DashboardApp names, and every exempt key is still one', () => {
        expect(Object.keys(registered.member).length).toBeGreaterThan(50);
        expect(Object.keys(registered.client).sort()).toEqual(['account', 'dashboard', 'request-detail', 'requests']);
        for (const k of EXEMPT) expect(registered.member, k).toHaveProperty(k);
    });

    it('a member\'s every page: exactly one h1, inside <main>, none in the bar or the sidebar', async () => {
        const broken: string[] = [];
        for (const key of Object.keys(registered.member).filter((k) => !EXEMPT.has(k))) {
            const why = await brokenRule(registered.member[key] as Screen, key, PROPS[key] ?? {});
            if (why) broken.push(why);
        }
        expect(broken.join(' | '), 'pages that break one h1 per screen').toBe('');
    });

    it('a Client\'s every page: exactly one h1, inside <main>, none in the bar or the sidebar', async () => {
        world.client = true;
        const broken: string[] = [];
        for (const key of Object.keys(registered.client)) {
            const why = await brokenRule(registered.client[key] as Screen, key, CLIENT_PROPS[key] ?? {});
            if (why) broken.push(why);
        }
        expect(broken.join(' | '), 'Client pages that break one h1 per screen').toBe('');
    });

    it('People Ops opened on a case: the case file draws exactly one h1, in <main>, once its code is there', async () => {
        world.nav = { peopleOpsCase: '3c2b1a09-8f7e-4d6c-9b5a-0f1e2d3c4b5a' };
        const code = registered.member['people-ops'] as Screen;
        await code.preload();
        render(<Shell view="people-ops">{React.createElement(code, {})}</Shell>);
        // The case frame, not People Ops' landing: the address is what is judged here.
        expect(document.querySelector('[data-people-ops-case]')).not.toBeNull();
        cleanup();
        expect(await brokenRule(code, 'people-ops (a case)', {})).toBeNull();
    });

    it('a part whose code lands after the settling round is judged once it has drawn, never by its skeleton', async () => {
        // The case file's shape, made slow on purpose: the page's code is here, its part's code lands well after one round.
        const late = 10 * SETTLE_TICKS * SETTLE_MS;
        const Part = preloadable(() => new Promise<{ default: React.FC }>((done) => {
            setTimeout(() => done({ default: () => <h1>Case file</h1> }), late);
        }), { fallback: <p>Loading</p> });
        const Page = Object.assign(() => <div data-testid="late-part-page"><Part /></div>, { preload: () => Promise.resolve() });
        expect(await brokenRule(Page, 'late-part', {})).toBeNull();
        expect(chunks.waiting).toBe(0);
    });

    it('the exempt list only shrinks: no exempt key draws a page of its own in <main>', async () => {
        const nowPages: string[] = [];
        for (const key of EXEMPT) {
            if ((await brokenRule(registered.member[key] as Screen, key, PROPS[key] ?? {})) === null) nowPages.push(key);
        }
        expect(nowPages, 'now a page with its one h1: take it off EXEMPT').toEqual([]);
    });
});

