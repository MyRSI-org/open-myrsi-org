import React, { useEffect, useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// A boot straight onto People Ops runs the Action required reader once, through the REAL App, DashboardApp, AddressableRecords, the
// bell's provider and PeopleOpsView over a fetch that answers each read (tests/deepBoot.test.tsx's frame). The shell is on Home while
// the boot address is followed, so the bell's boot ask is made from Home: it asks People Ops' own read there for a boot whose address
// names People Ops, and the page takes it on arrival. Was two reads (Home's and the page's). A boot at Home, or onto a case (whose
// page reads no Action required), still asks Home's read alone.
// =============================================================================

const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));
const h = vi.hoisted(() => ({ mounts: [] as string[], go: (() => undefined) as (view: string) => void, homeAsks: false }));

vi.mock('../components/layout/Header', async () => {
    const { useActionRequired } = await import('../hooks/useActionRequired');
    const { useUI } = await import('../contexts/UIContext');
    const Header = () => {
        const { openActionCount } = useActionRequired();
        const { setActiveView } = useUI();
        useEffect(() => { h.go = setActiveView; }, [setActiveView]);
        return React.createElement('span', { 'data-testid': 'bell' }, openActionCount);
    };
    return { default: Header };
});
// Direction A: a Client's shell is the org's top bar in place of the sidebar and header; its bell says the shell is up alike.
vi.mock('../components/layout/ClientTopBar', async () => {
    const { useActionRequired } = await import('../hooks/useActionRequired');
    const { useUI } = await import('../contexts/UIContext');
    const ClientTopBar = () => {
        const { openActionCount } = useActionRequired();
        const { setActiveView } = useUI();
        useEffect(() => { h.go = setActiveView; }, [setActiveView]);
        return React.createElement('span', { 'data-testid': 'bell' }, openActionCount);
    };
    return { default: ClientTopBar };
});
const { page } = vi.hoisted(() => ({
    page: (name: string) => ({
        default: function Page() {
            React.useEffect(() => { h.mounts.push(name); }, []);
            return React.createElement('div', { 'data-testid': `page-${name}` });
        },
    }),
}));
// Home with its Government strip (the REAL widget, unless the member hid it): it reads `gov_citizen` and hands its owed votes up.
vi.mock('../components/views/operations/DashboardView', async () => {
    const { default: GovernmentWidget } = await import('../components/views/home/widgets/GovernmentWidget');
    return {
        default: function Home() {
            useEffect(() => { h.mounts.push('home'); }, []);
            const [now] = useState(() => Date.now());
            return React.createElement('div', { 'data-testid': 'page-home' }, h.homeAsks ? React.createElement(GovernmentWidget, { size: 'S', now } as never) : null);
        },
    };
});
vi.mock('../components/views/client/ClientHomeView', () => page('client-home'));
vi.mock('../components/views/fleet/FleetManagerView', () => page('fleet'));
vi.mock('../components/views/finances/FinancesView', () => page('finances'));
vi.mock('../components/views/government/GovernmentView', () => page('government'));
vi.mock('../components/views/operations/OperationDetailView', () => page('operation'));
vi.mock('../components/ui/RadioOverlay', () => ({ default: () => null }));
vi.mock('../components/ui/RadioWidget', () => ({ default: () => null }));
vi.mock('../lib/subdomain', async (orig) => ({ ...(await orig<typeof import('../lib/subdomain')>()), detectSubdomain: () => ({ kind: 'tenant', slug: 'lyra' }) }));
vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig<typeof import('../lib/liveClient')>(), rt));

vi.setConfig({ testTimeout: timeBudget(20_000), hookTimeout: timeBudget(60_000) });

const { default: App } = await import('../App');
const { default: apiService } = await import('../services/apiService');
const { stashPendingAddress } = await import('../lib/addressable');
const { viewCodeOf } = await import('../lib/screenPreload');

const OP = '4b71c9aa-1111-4c9a-8e00-000000000001';
const CLIENT_ROLE_ID = 5;
const GOV = ['gov:view', 'gov:participate'];
const on = (...keys: string[]) => Object.fromEntries(keys.map((k) => [k, { enabled: true }]));
const ELECTION = { id: 4, title: 'Council seat', status: 'Voting', hasVoted: false, votingStart: new Date(Date.now() - 86_400_000).toISOString(), votingEnd: new Date(Date.now() + 86_400_000).toISOString() };

interface Who { role?: string; roleId?: number; perms: string[]; features?: string[]; government?: boolean }
const NEEDS_PAGE = 'people_needs_you';
const NEEDS_HOME = 'people_needs_you&view=home';
const band = (rows: unknown[]) => ({ rows, meta: null, more: false });
const NEEDS_ANSWER = { peopleNeedsYou: {
    owed: band([]), interviews: band([]), unclaimed: band([]), month: null,
    owned: band([{
        id: '00000000-0000-4000-8000-000000000005', withheld: false, level: 'full', canWrite: true, kind: 'conduct', tier: 'routine',
        subject: { userId: 45, name: 'Case subject', handle: null }, ladderStage: 'reported', stageId: null, ownerId: 1, outcome: null,
        createdAt: '2026-10-10T00:00:00.000Z', stageDueAt: null, overdue: false,
    }]),
} };
/** A People Ops caseworker in an org with People Ops on: the bell reads Action required for them. */
const CASEWORKER: Who = { perms: ['hr:view', 'hr:recruiter', 'fleet:view'], features: ['hr', 'fleet'] };
let who: Who;
let calls: string[];
let host: HTMLElement;
let root: Root | null = null;

const person = () => ({
    id: 1, name: 'Vex', avatarUrl: '/x.png', role: who.role ?? 'Member', roleId: who.roleId ?? 3, rsiHandle: 'Vex', rsiVerified: true, organizationId: 'org-1', permissions: who.perms,
    positions: [], specializationTags: [], certifications: [], commendations: [], isDuty: false, timezone: 'UTC',
});
const boot = () => ({
    slug: 'lyra', brandingConfig: { name: 'Lyra Rescue', iconUrl: '/i.png' }, discordConfig: {}, config: { buildVersion: 'v' }, platformSettings: {},
    currentUser: person(), users: [], orgMeta: { features: on(...(who.features ?? [])), clientRoleId: CLIENT_ROLE_ID }, requests: [], operations: [], operationTemplates: [], announcements: [],
    ranks: [], units: [], roles: [], securityClearances: [], limitingMarkers: [], certifications: [], commendations: [], specializationTags: [], positions: [], serviceTypes: [],
    governmentsConfig: { enabled: who.government === true },
});
const bodyOf = (url: string, init?: RequestInit): { what: string; body: unknown } => {
    if (url.includes('target=initial-state')) return { what: 'boot', body: boot() };
    const subset = /subset=([^&]+)/.exec(url)?.[1];
    if (subset === 'government') return { what: 'government', body: { governmentElections: [ELECTION], governmentBranches: [], governmentPositions: [], governmentPositionHolders: [], governmentConfig: { justiceMode: 'court' } } };
    // The strip's strict read (and the bell's own `part=changed`): the same vote, owed, from needs me.
    if (subset === 'gov_citizen') {
        const part = /[?&]part=([^&]+)/.exec(url)?.[1] ?? null;
        return {
            what: part === null ? 'gov_citizen' : `gov_citizen:${part}`,
            body: {
                needsMe: { state: 'ok', data: [{ kind: 'election', id: ELECTION.id, title: ELECTION.title, closesAt: ELECTION.votingEnd, openedAt: ELECTION.votingStart }] },
                changedForMe: { state: 'ok', data: { rows: [], meta: null } }, notifiedOrders: { state: 'ok', data: [] },
                decided: { state: 'ok', data: [] },
            },
        };
    }
    // Action required: the page's read (with Open) and Home's (`view=home`) told apart; one case of the viewer's own in either.
    if (subset === 'people_needs_you') return { what: url.includes('view=home') ? NEEDS_HOME : NEEDS_PAGE, body: NEEDS_ANSWER };
    if (subset) return { what: subset, body: {} };
    const action = url.includes('/api/services') ? (JSON.parse(String(init?.body)) as { action: string }).action : url;
    if (action === 'auth:discord_callback' || url.includes('discord_callback')) return { what: 'exchange', body: { success: true, data: { user: person(), isNewUser: false, sessionIssued: true } } };
    if (action === 'operation:get_details') return { what: action, body: { success: true, data: { id: OP, name: 'OP LANTERN' } } };
    return { what: action, body: { data: {} } };
};
const asked = (what: string) => calls.filter((c) => c === what).length;
const peopleOpsBody = (at: string) => vi.waitFor(() => expect(host.querySelector(`[data-people-ops-body="${at}"]`)).not.toBeNull(), { timeout: timeBudget(8_000) });
const bell = () => host.querySelector('[data-testid="bell"]')?.textContent ?? null;
const drawn = (name: string) => vi.waitFor(() => expect(host.querySelector(`[data-testid="page-${name}"]`)).not.toBeNull(), { timeout: timeBudget(6_000) });
/** Longer than the idle moment the shell waits for. */
const idle = () => new Promise((r) => setTimeout(r, 600));
const open = (path: string) => {
    window.history.replaceState(null, '', path);
    root = createRoot(host);
    root.render(<App />);
};
/** Back from Discord, at the address the sign-in left behind. */
const signInAt = (search: string) => {
    stashPendingAddress(search);
    window.sessionStorage.setItem('oauth_csrf_nonce', 'n1');
    open('/?code=abc&state=login:n1');
};

beforeAll(async () => {
    const matchMedia = (q: string) => ({ matches: false, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false });
    vi.stubGlobal('matchMedia', matchMedia);
    class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
    for (const k of ['ResizeObserver', 'IntersectionObserver']) (globalThis as unknown as Record<string, unknown>)[k] = Observer;
    (globalThis as unknown as Record<string, unknown>).matchMedia = matchMedia;
    for (const k of ['error', 'warn', 'log'] as const) vi.spyOn(console, k).mockImplementation(() => undefined);
    await import('../DashboardApp');
    // Home's code is here already, so "never mounted" is the hold and never a chunk on its way.
    await viewCodeOf('dashboard')?.preload();
});
beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    window.sessionStorage.clear();
    calls = [];
    h.mounts = [];
    h.homeAsks = false;
    rt.channels.length = 0;
    who = { perms: ['operations:view', 'finance:view', 'fleet:view'], features: ['operations', 'finances', 'fleet'] };
    document.body.innerHTML = '';
    host = document.createElement('div');
    document.body.appendChild(host);
    (apiService as unknown as { bootReadSpent: boolean; token: string | null }).bootReadSpent = false;
    (apiService as unknown as { token: string | null }).token = null;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const { what, body } = bodyOf(String(input instanceof Request ? input.url : input), init);
        calls.push(what);
        if (what === 'government') h.mounts.push('(asked)');
        // The exchange answers well before the boot does: the member is known, the org is not.
        await new Promise((r) => setTimeout(r, what === 'boot' ? 40 : 5));
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
});
afterEach(async () => {
    root?.unmount();
    root = null;
    await new Promise((r) => setTimeout(r, 0));
});


describe('a real boot straight onto People Ops: one people_needs_you read', () => {
    beforeEach(() => { who = CASEWORKER; });

    it('a reload on Action required: one read, People Ops\' own, drawn by the page (was two, Home\'s and the page\'s)', async () => {
        open('/?view=people-ops&peopleOpsPage=needs-you');
        await peopleOpsBody('needs-you/overview');
        await vi.waitFor(() => expect(host.querySelector('[data-needs-you-band="yours"] [data-needs-you-row]')).not.toBeNull(), { timeout: timeBudget(6_000) });
        await idle();
        expect(asked(NEEDS_PAGE)).toBe(1);
        expect(asked(NEEDS_HOME)).toBe(0);
    });

    it('back from Discord at a Action required address: the same one read', async () => {
        signInAt('?view=people-ops&peopleOpsPage=needs-you');
        await peopleOpsBody('needs-you/overview');
        await vi.waitFor(() => expect(host.querySelector('[data-needs-you-band="yours"] [data-needs-you-row]')).not.toBeNull(), { timeout: timeBudget(6_000) });
        await idle();
        expect(asked(NEEDS_PAGE)).toBe(1);
        expect(asked(NEEDS_HOME)).toBe(0);
    });

    it('then on to another page and back: the page reads its own again, the boot read is not handed twice', async () => {
        open('/?view=people-ops&peopleOpsPage=needs-you');
        await peopleOpsBody('needs-you/overview');
        await idle();
        h.go('fleet');
        await drawn('fleet');
        h.go('people-ops');
        await peopleOpsBody('needs-you/overview');
        await idle();
        expect(asked(NEEDS_PAGE)).toBe(2);
        expect(asked(NEEDS_HOME)).toBe(0);
    });

    it('a boot at Home: the bell asks Home\'s read alone, as before', async () => {
        open('/?view=fleet');
        await drawn('fleet');
        await idle();
        expect(asked(NEEDS_HOME)).toBe(1);
        expect(asked(NEEDS_PAGE)).toBe(0);
    });
});
