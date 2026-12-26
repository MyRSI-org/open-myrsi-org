import React, { useEffect, useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// A boot that does not open Home
// =============================================================================
// The real App, DashboardApp, SessionProvider and bell over a fetch that answers each read; the screens are stubs that say which one
// was mounted. Back from Discord the member is known BEFORE the boot has answered, and the address the sign-in left behind is judged
// after it, with the org's modules and the system Client role. And the government bundle is asked for by the shell, once, in an idle
// moment, for the bell's vote and Jump to, Home included: Home's Government strip (the real widget here) asks for no bundle and
// hands the bell its own owed votes, so every opening of Home no longer reads the whole bundle.

const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));
const h = vi.hoisted(() => ({ mounts: [] as string[], go: (() => undefined) as (view: string) => void, homeAsks: false, govTaken: [] as string[] }));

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
// The Government page takes, as it mounts, the reads its navigation started (hooks/pagePrime.ts), as the real page does.
vi.mock('../components/views/government/GovernmentView', async () => {
    const { takePageReads } = await import('../hooks/pagePrime');
    return {
        default: function Page() {
            const [taken] = useState(() => [...(takePageReads('government', 1)?.keys() ?? [])]);
            useEffect(() => { h.govTaken = taken; }, [taken]);
            useEffect(() => { h.mounts.push('government'); }, []);
            return React.createElement('div', { 'data-testid': 'page-government' });
        },
    };
});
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
    if (subset) return { what: subset, body: {} };
    const action = url.includes('/api/services') ? (JSON.parse(String(init?.body)) as { action: string }).action : url;
    if (action === 'auth:discord_callback' || url.includes('discord_callback')) return { what: 'exchange', body: { success: true, data: { user: person(), isNewUser: false, sessionIssued: true } } };
    if (action === 'operation:get_details') return { what: action, body: { success: true, data: { id: OP, name: 'OP LANTERN' } } };
    return { what: action, body: { data: {} } };
};
const asked = (what: string) => calls.filter((c) => c === what).length;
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
    h.govTaken = [];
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

describe('back from Discord at the address the sign-in left behind', () => {
    it('a module off by default, which this org has on: its page, and Home never mounted', async () => {
        signInAt('?view=finances');
        await drawn('finances');
        expect(calls.indexOf('exchange')).toBeLessThan(calls.indexOf('boot'));
        await idle();
        expect(h.mounts).toEqual(['finances']);
    });

    it('a member on a custom role whose derived tier reads Client: an operation, read once, and Home never mounted', async () => {
        who = { ...who, role: 'Client' };
        signInAt(`?view=operation-detail&operation=${OP}`);
        await drawn('operation');
        await idle();
        expect(h.mounts).toEqual(['operation']);
        expect(asked('operation:get_details')).toBe(1);
    });

    it('a member on the system Client role: their own Home at once, and the operation neither held for nor read', async () => {
        who = { ...who, role: 'Client', roleId: CLIENT_ROLE_ID };
        signInAt(`?view=operation-detail&operation=${OP}`);
        await drawn('client-home');
        await idle();
        expect(h.mounts).toEqual(['client-home']);
        expect(asked('operation:get_details')).toBe(0);
    });

    it('a module this org has off: Home at once', async () => {
        who = { ...who, features: ['operations'] };
        signInAt('?view=finances');
        await drawn('home');
        expect(h.mounts).toEqual(['home']);
    });
});

describe('the government bundle, for the bell and Jump to', () => {
    beforeEach(() => {
        who = { ...who, perms: [...who.perms, ...GOV], government: true };
        h.homeAsks = true;
    });

    it('a boot off Home: asked for once, in an idle moment, and a vote no notice stands for is on the badge', async () => {
        open('/?view=fleet');
        await drawn('fleet');
        await vi.waitFor(() => expect(bell()).toBe('1'), { timeout: timeBudget(6_000) });
        expect(h.mounts).toEqual(['fleet', '(asked)']);
        h.go('finances');
        await drawn('finances');
        await idle();
        expect(asked('government')).toBe(1);
    });

    it('a boot at Home: the strip hands the bell its vote before any bundle is read; the shell reads the bundle once, in an idle moment', async () => {
        open('/');
        await vi.waitFor(() => expect(bell()).toBe('1'), { timeout: timeBudget(6_000) });
        // The vote on the badge is the strip's: nothing has read the bundle yet.
        expect(asked('gov_citizen')).toBe(1);
        expect(asked('government')).toBe(0);
        await idle();
        expect(asked('government')).toBe(1);
        h.go('fleet');
        await drawn('fleet');
        await idle();
        expect(asked('government')).toBe(1);
        expect(bell()).toBe('1');
    });

    it('Home opened again reads its strip again and never the bundle', async () => {
        open('/');
        await vi.waitFor(() => expect(bell()).toBe('1'), { timeout: timeBudget(6_000) });
        await idle();
        for (const view of ['fleet', 'dashboard', 'finances', 'dashboard']) {
            h.go(view);
            await drawn(view === 'dashboard' ? 'home' : view);
            await idle();
        }
        expect(h.mounts.filter((m) => m === 'home')).toHaveLength(3);
        expect(asked('gov_citizen')).toBe(3);
        expect(asked('government')).toBe(1);
        expect(bell()).toBe('1');
    });

    it('Home with its Government widget hidden: the shell asks once, in an idle moment, and the badge has the vote', async () => {
        h.homeAsks = false;
        open('/');
        await drawn('home');
        await vi.waitFor(() => expect(bell()).toBe('1'), { timeout: timeBudget(6_000) });
        expect(asked('government')).toBe(1);
        expect(asked('gov_citizen')).toBe(0);
        h.go('fleet');
        await drawn('fleet');
        await idle();
        expect(asked('government')).toBe(1);
    });

    it('the Government page reads it for itself', async () => {
        open('/?view=government');
        await drawn('government');
        await idle();
        // One read, the page's own, started by the walk into the page and taken as it mounted: the shell asks for none.
        expect(h.govTaken).toContain('government');
        expect(asked('government')).toBe(1);
    });

    it.each([
        ['Government off', { government: false }],
        ['no gov:participate', { perms: ['fleet:view', 'gov:view'] }],
        ['no gov:view', { perms: ['fleet:view', 'gov:participate'] }],
        ['a Client, whatever their role holds', { role: 'Client', roleId: CLIENT_ROLE_ID, perms: ['fleet:view', ...GOV] }],
    ] as Array<[string, Partial<Who>]>)('never: %s', async (_what, less) => {
        who = { ...who, ...less };
        // A Client's own pages: a request list is one; a member's is Fleet.
        open(who.roleId === CLIENT_ROLE_ID ? '/?view=requests' : '/?view=fleet');
        await vi.waitFor(() => expect(bell()).not.toBeNull(), { timeout: timeBudget(6_000) });
        await idle();
        expect(asked('government')).toBe(0);
    });
});
