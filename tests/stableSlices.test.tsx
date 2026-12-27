import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// =============================================================================
// A refetch that answers what a slice already holds keeps its identity.
// =============================================================================
// Driven through the REAL DataCore, Members, Config and Data providers over a small server whose `main` answers a fresh
// structuredClone each read (equal data, new objects, as the wire gives it). Pinned:
//   - an equal `main` commits no memo reader of the roster, the reference lists, the config blobs or orgMeta;
//   - one member's picture moving commits the roster's readers, and every other row, list and blob keeps its object;
//   - the Structure pages' key (useStructureRefreshKey) reads the chart again only when what a figure counts moves: an equal
//     `main` or a picture reads nothing, a member posted to another unit reads it once;
//   - the five Structure pages key their chart on useStructureRefreshKey and never on the roster's identity.
// Measured: commits of each reader and `structure` reads per refetch, before (the slices replaced on every read) and after.
// =============================================================================

const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));
vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), rt));

type Json = Record<string, unknown>;
const api = vi.hoisted(() => ({
    calls: [] as string[],
    main: (() => ({})) as () => Record<string, unknown>,
    boot: {} as Record<string, unknown>,
}));
vi.mock('../services/apiService', () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const base: Record<string, unknown> = {
        rpc: async () => { await wait(20); return { data: null }; },
        getStateSubset: async (s: string) => {
            api.calls.push(s);
            const answer = s === 'main' ? structuredClone(api.main()) : {};
            await wait(s === 'main' ? 100 : 30);
            return answer;
        },
        getInitialState: async () => { await wait(50); return structuredClone(api.boot); },
        getUserDetail: async (id: number) => { await wait(30); return { id }; },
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
const { MembersProvider, useMembers } = await import('../contexts/MembersContext');
const { ConfigProvider, useConfig } = await import('../contexts/ConfigContext');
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
const { DataProvider, useData } = await import('../contexts/DataContext');
const { AuthProvider } = await import('../contexts/AuthContext');
const { useStructure, useStructureRefreshKey } = await import('../hooks/useStructure');

let core: ReturnType<typeof useDataCore>;
let data: ReturnType<typeof useData>;
const seen = { roster: 0, lists: 0, config: 0, orgMeta: 0 };
let held: { allUsers: unknown[]; units: unknown; ranks: unknown; roles: unknown; branding: unknown; publicPage: unknown; orgMeta: unknown; key: unknown } | null = null;

const Handles: React.FC = () => {
    const c = useDataCore();
    const d = useData();
    React.useLayoutEffect(() => {
        core = c;
        data = d;
    });
    return null;
};
// Memo readers: a commit of one is a commit a real screen reading that slice would pay.
const RosterReader = React.memo(function RosterReader() {
    const { allUsers, members } = useMembers();
    React.useLayoutEffect(() => { seen.roster += 1; });
    return <i data-n={allUsers.length + members.length} />;
});
const ListsReader = React.memo(function ListsReader() {
    const { units, ranks, roles, certifications } = useMembers();
    const v = React.useMemo(() => [units, ranks, roles, certifications], [units, ranks, roles, certifications]);
    React.useLayoutEffect(() => { seen.lists += 1; }, [v]);
    return null;
});
const ConfigReader = React.memo(function ConfigReader() {
    const { brandingConfig, publicPageConfig, themeConfig, serviceTypes } = useConfig();
    const v = React.useMemo(() => [brandingConfig, publicPageConfig, themeConfig, serviceTypes], [brandingConfig, publicPageConfig, themeConfig, serviceTypes]);
    React.useLayoutEffect(() => { seen.config += 1; }, [v]);
    return null;
});
const OrgMetaReader = React.memo(function OrgMetaReader() {
    const { orgMeta } = useData();
    React.useLayoutEffect(() => { seen.orgMeta += 1; }, [orgMeta]);
    return null;
});
/** What a Structure page does: its chart read keyed on useStructureRefreshKey. */
const StructureProbe = React.memo(function StructureProbe() {
    const key = useStructureRefreshKey();
    useStructure(key);
    const { allUsers, units, ranks, roles } = useMembers();
    const { brandingConfig, publicPageConfig } = useConfig();
    const { orgMeta } = useData();
    React.useLayoutEffect(() => {
        held = { allUsers, units, ranks, roles, branding: brandingConfig, publicPage: publicPageConfig, orgMeta, key };
    });
    return null;
});

const wrap = [UIProvider, DataCoreProvider, MembersProvider, ConfigProvider, OperationsProvider, IntelProvider, HRProvider, WarehouseProvider, FleetProvider,
    GovernmentProvider, RequestsProvider, AnnouncementsProvider, FinancesProvider, QuartermasterProvider, DataProvider, AuthProvider] as Array<React.ComponentType<{ children: React.ReactNode }>>;
const Tree = () => wrap.reduceRight<React.ReactElement>((kids, P) => <P>{kids}</P>,
    <><Handles /><RosterReader /><ListsReader /><ConfigReader /><OrgMetaReader /><StructureProbe /></>);

const ORG = '11111111-1111-4111-8111-111111111111';
const PERMS = ['admin:access', 'hr:view'];
const MEMBERS = 300;
const user = (id: number, over: Json = {}) => ({
    id, discordId: '', name: `M${id}`, avatarUrl: `/a/${id}.png`, rsiHandle: `m${id}`, role: 'Member', roleId: 2, reputation: 0, isDuty: false,
    permissions: id === 5 ? PERMS : [], createdAt: '2026-01-01T00:00:00Z', timezone: 'UTC',
    unit: { id: 3, name: 'Alpha' }, rank: { id: 1, name: 'Crew' }, positions: [], specializations: [{ id: 21, name: 'Medic' }], certifications: [], ...over,
});
const flush = async (ms: number) => { for (let i = 0; i < ms / 10; i++) await act(async () => { await vi.advanceTimersByTimeAsync(10); }); };

let server: Json;
async function boot() {
    rt.channels = [];
    server = {
        users: Array.from({ length: MEMBERS }, (_, i) => user(i + 5)), usersMeta: null,
        ranks: [{ id: 1, name: 'Crew', iconUrl: '', sortOrder: 10 }], units: [{ id: 3, name: 'Alpha', sortOrder: 0 }, { id: 4, name: 'Bravo', sortOrder: 1 }],
        roles: [{ id: 2, name: 'Member', is_system: true }], certifications: [{ id: 11, name: 'Pilot', refreshMonths: 6 }], specializationTags: [{ id: 21, name: 'Medic' }],
        commendations: [], serviceTypes: [{ id: 41, name: 'Medical', icon: 'a', color: 'b', isActive: true }],
        brandingConfig: { name: 'Org', iconUrl: '' }, themeConfig: { enabled: false },
        publicPageConfig: { enabled: true, listed: true, purpose: 'client_services', referral: false, tags: ['a'], founded: null, motto: 'M', blurb: '', heroImageUrl: '', profileImageUrl: '', modules: {}, links: [], featuredTestimonialIds: [] },
        orgMeta: { features: { finances: { enabled: true }, wiki: { enabled: true } }, clientRoleId: 1, memberCount: MEMBERS }, dutyMode: 'availability', onDutyCount: 0,
    };
    api.main = () => server;
    api.boot = { ...structuredClone(server), currentUser: user(5), organizationId: ORG, requests: [], operations: [], duty: { mode: 'availability', onDutyCount: 0, shifts: [] } };
    render(<Tree />);
    await flush(300);
    if (!(rt.channels as Array<{ name: string }>).some((c) => c.name === 'live')) await act(async () => { await core.notifyDbConnected(ORG); });
    await flush(13_000);
}

/** One `main` read as the realtime path or a save's follow makes it; what it cost the readers and the chart. */
async function readMain() {
    for (const k of Object.keys(seen) as Array<keyof typeof seen>) seen[k] = 0;
    api.calls = [];
    const before = held;
    await act(async () => { void data.refreshMainState(); });
    await flush(400);
    return { ...seen, mains: api.calls.filter((c) => c === 'main').length, structure: api.calls.filter((c) => c === 'structure').length, before: before!, after: held! };
}

beforeEach(async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    await boot();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

const report = (label: string, r: Awaited<ReturnType<typeof readMain>>) =>
    process.stdout.write(`[perf T3] ${label} (${MEMBERS} members): commits roster ${r.roster}, lists ${r.lists}, config ${r.config}, orgMeta ${r.orgMeta}; structure reads ${r.structure}\n`);

describe('a refetch that answers what the slices hold', () => {
    it('commits no reader and reads no chart', async () => {
        const r = await readMain();
        report('equal main', r);
        expect(r.mains).toBe(1);
        expect(r.after.allUsers).toBe(r.before.allUsers);
        expect(r.after.units).toBe(r.before.units);
        expect(r.after.branding).toBe(r.before.branding);
        expect(r.after.orgMeta).toBe(r.before.orgMeta);
        expect(r.after.key).toBe(r.before.key);
        expect({ roster: r.roster, lists: r.lists, config: r.config, orgMeta: r.orgMeta, structure: r.structure })
            .toEqual({ roster: 0, lists: 0, config: 0, orgMeta: 0, structure: 0 });
    });

    it("one member's picture: the roster's readers commit, every other row and slice keeps its object, the chart is not read", async () => {
        (server.users as Json[])[7] = { ...(server.users as Json[])[7], avatarUrl: '/a/new.png' };
        const r = await readMain();
        report('one picture moved', r);
        expect(r.roster).toBeGreaterThan(0);
        expect(r.after.allUsers).not.toBe(r.before.allUsers);
        expect((r.after.allUsers[7] as Json).avatarUrl).toBe('/a/new.png');
        r.after.allUsers.forEach((row, i) => { if (i !== 7) expect(row).toBe(r.before.allUsers[i]); });
        expect(r.after.units).toBe(r.before.units);
        expect(r.after.publicPage).toBe(r.before.publicPage);
        expect(r.after.key).toBe(r.before.key);
        expect({ lists: r.lists, config: r.config, orgMeta: r.orgMeta, structure: r.structure }).toEqual({ lists: 0, config: 0, orgMeta: 0, structure: 0 });
    });

    it('a member posted to another unit reads the chart once', async () => {
        (server.users as Json[])[3] = { ...(server.users as Json[])[3], unit: { id: 4, name: 'Bravo' } };
        const r = await readMain();
        report('one member posted', r);
        expect(r.after.key).not.toBe(r.before.key);
        expect(r.structure).toBe(1);
    });

    it("a blob's nested part that did not move keeps its object when another part did", async () => {
        server.orgMeta = { ...(server.orgMeta as Json), memberCount: MEMBERS + 1 };
        const r = await readMain();
        expect(r.orgMeta).toBe(1);
        expect(r.after.orgMeta).not.toBe(r.before.orgMeta);
        expect((r.after.orgMeta as Json).features).toBe((r.before.orgMeta as Json).features);
    });
});

describe('the Structure pages key their chart on useStructureRefreshKey', () => {
    const DIR = resolve(__dirname, '../components/views/admin/console/structure');
    // The four that draw the chart with their own saves over it take it from the one hook, which holds the key for them.
    it.each(['UnitsPage', 'RanksPage', 'PositionsPage', 'StructureIndexPage'])('%s, through useStructureChart', (page) => {
        const src = readFileSync(resolve(DIR, `${page}.tsx`), 'utf8');
        expect(src).toMatch(/= useStructureChart\(/);
        expect(src).not.toMatch(/useStructure\(|refreshKey = useMemo\(/);
    });
    it('useStructureChart itself', () => {
        const src = readFileSync(resolve(__dirname, '../hooks/useStructure.ts'), 'utf8');
        expect(src.slice(src.indexOf('export function useStructureChart('))).toMatch(/const slices = useStructureRefreshKey\(\);/);
    });
    it('ClassificationPage', () => {
        const src = readFileSync(resolve(DIR, 'ClassificationPage.tsx'), 'utf8');
        expect(src).toMatch(/const refreshKey = useStructureRefreshKey\(/);
        expect(src).not.toMatch(/refreshKey = useMemo\(/);
    });
});

describe('keepEqual', () => {
    it('matches rows by id: a row added at the top keeps every row below it', async () => {
        const { keepEqual } = await import('../lib/keepEqual');
        const held = [{ id: 1, n: 'a' }, { id: 2, n: 'b' }];
        const next = keepEqual(held, [{ id: 0, n: 'z' }, ...structuredClone(held)]);
        expect(next).not.toBe(held);
        expect(next[1]).toBe(held[0]);
        expect(next[2]).toBe(held[1]);
        expect(keepEqual(held, structuredClone(held))).toBe(held);
        expect(keepEqual(held, [held[1], held[0]])).not.toBe(held);
    });

    it('a key added or removed is a change; a Date or class is equal only to itself', async () => {
        const { keepEqual } = await import('../lib/keepEqual');
        const held = { a: 1, b: { c: [1, 2] } };
        expect(keepEqual(held, { a: 1, b: { c: [1, 2] }, d: null })).not.toBe(held);
        expect(keepEqual(held, { a: 1 })).not.toBe(held);
        const when = { at: new Date(0) };
        expect(keepEqual(when, { at: new Date(0) })).not.toBe(when);
    });
});
