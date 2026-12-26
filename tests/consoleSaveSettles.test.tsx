import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup, screen } from '@testing-library/react';

// =============================================================================
// An admin's save answers, then settles.
// =============================================================================
// Every console wrapper used to hold its dialog for the act AND the whole `main` bundle. Now: the write answers, what the
// server accepted lands in its slice, the wrapper resolves, and `main` follows ONCE, unawaited. Driven through the REAL
// DataCore, Members, Config and Data providers over a small server: an act takes 60 ms (it commits at 40 and signals at
// 50), a by-id read 90, `main` 250, and a read answers what the server held when the read STARTED. Pinned:
//   - a member act resolves after its own by-id read (started after the answer), never after `main`; a read that fails or
//     answers nobody waits for `main`; a held row strictly newer is kept;
//   - `main` follows once over a run of saves, never while one is still out, and never more than 4 s late;
//   - a config blob lands by its writer's own rule (replace, the Wiki home merges), an add lands the row the write returned,
//     nothing lands that a member's bundle may not carry, and Radio and AI wait for `main`;
//   - nothing is painted before the answer; a refusal paints nothing, re-reads `main` and rethrows;
//   - a `main` that started before the write never puts the old value back;
//   - an answer older than what the tab draws lands nothing (a later save of the same thing, a `main` begun after it was
//     sent, a later read of the same member), and a module switched ON arrives with its settings, never before them;
//   - a wait for `main` (a save's, or an act's own) ends on one that LANDED, never on one a save or the follow dropped, and
//     the follow is paid by a `main` begun after its write, never reading over one somebody is waiting for.
// =============================================================================

const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));
vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), rt));

type Json = Record<string, unknown>;
const api = vi.hoisted(() => ({
    calls: [] as Array<{ t: number; n: string }>,
    /** What a `main` read answers, taken when the read starts. */
    main: (() => ({})) as () => Record<string, unknown>,
    mainMs: 250,
    /** An act's server half, at its commit: its answer, or a throw for a refusal. */
    acts: {} as Record<string, (payload: any) => unknown>,
    rpcMs: {} as Record<string, number>,
    emits: {} as Record<string, Array<[string, unknown]>>,
    /** What a member's by-id read answers (null: gone; a throw: failed). */
    member: ((id: number) => ({ id })) as (id: number) => unknown,
    fire: null as null | ((ev: string, p: unknown) => void),
    boot: {} as Record<string, unknown>,
}));
vi.mock('../services/apiService', () => {
    const rec = (n: string) => { api.calls.push({ t: Date.now(), n }); };
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const base: Record<string, unknown> = {
        rpc: async (action: string, payload: unknown) => {
            rec(`RPC ${action}`);
            const ms = api.rpcMs[action] ?? 60;
            await wait(ms - 20);
            const answer = api.acts[action]?.(payload);
            await wait(10);
            for (const [ev, p] of api.emits[action] ?? []) api.fire?.(ev, p);
            await wait(10);
            return { data: answer ?? null };
        },
        getStateSubset: async (s: string) => {
            rec(s);
            const answer = s === 'main' ? structuredClone(api.main()) : {};
            await wait(s === 'main' ? api.mainMs : 90);
            return answer;
        },
        getInitialState: async () => { rec('INITIAL-STATE'); await wait(50); return api.boot; },
        getUserDetail: async (id: number) => { rec(`user_detail:${id}`); await wait(90); return id === 5 ? (api.boot as { currentUser: unknown }).currentUser : api.member(id); },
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
const { DataProvider, useData, useCommsNets } = await import('../contexts/DataContext');
const { AuthProvider } = await import('../contexts/AuthContext');

const { insertInOrder } = await import('../contexts/landing');
const { moduleOn } = await import('../lib/modules');
const { default: DebriefWindowSetting } = await import('../components/views/operations/debrief/DebriefWindowSetting');
const { default: SeatRolesSetting } = await import('../components/views/operations/debrief/SeatRolesSetting');

interface Held { core: ReturnType<typeof useDataCore>; members: ReturnType<typeof useMembers>; config: ReturnType<typeof useConfig>; data: ReturnType<typeof useData>; nets: ReturnType<typeof useCommsNets> }
let h: Held;
/** Every committed value of what a test watches, in order (a frame the viewer could have seen). */
let watch: ((held: Held) => unknown) | null = null;
let frames: unknown[] = [];
const Probe: React.FC = () => {
    const v = { core: useDataCore(), members: useMembers(), config: useConfig(), data: useData(), nets: useCommsNets() };
    React.useLayoutEffect(() => {
        h = v;
        if (watch) frames.push(watch(v));
    });
    return null;
};
/** Modules, the Operations row's nest: drawn while the row reads on (moduleSettings.tsx). */
const Nest: React.FC = () => (moduleOn(useData().orgMeta?.features, 'operations') ? <><DebriefWindowSetting /><SeatRolesSetting /></> : null);
let nested = false;
const wrap = [UIProvider, DataCoreProvider, MembersProvider, ConfigProvider, OperationsProvider, IntelProvider, HRProvider, WarehouseProvider, FleetProvider,
    GovernmentProvider, RequestsProvider, AnnouncementsProvider, FinancesProvider, QuartermasterProvider, DataProvider, AuthProvider] as Array<React.ComponentType<{ children: React.ReactNode }>>;
const Tree = () => wrap.reduceRight<React.ReactElement>((kids, P) => <P>{kids}</P>, <><Probe />{nested ? <Nest /> : null}</>);

const ORG = '11111111-1111-4111-8111-111111111111';
const PERMS = ['admin:access', 'user:toggle_duty', 'hr:view', 'request:dispatch'];
const user = (id: number, over: Json = {}) => ({
    id, discordId: '', name: `M${id}`, avatarUrl: '', rsiHandle: `m${id}`, role: 'Admin', roleId: 4, reputation: 0, isDuty: false, permissions: PERMS, createdAt: '', timezone: 'UTC', ...over,
});
const flush = async (ms: number) => { for (let i = 0; i < ms / 10; i++) await act(async () => { await vi.advanceTimersByTimeAsync(10); }); };
const mains = () => api.calls.filter((c) => c.n === 'main');

/** The server's own rows: an act's commit changes them and a `main` that starts later carries them. */
let server: Json;

async function boot(over: Json = {}, perms: string[] = PERMS) {
    rt.channels = [];
    server = {
        users: [user(5, { permissions: perms }), user(6, { updatedAt: '2026-11-01T00:00:00Z' })], usersMeta: null, ranks: [{ id: 1, name: 'Crew', iconUrl: '', sortOrder: 10 }], units: [{ id: 3, name: 'Alpha', sortOrder: 0 }],
        roles: [{ id: 4, name: 'Admin', is_system: true }], certifications: [{ id: 11, name: 'Pilot', refreshMonths: 6 }], specializationTags: [{ id: 21, name: 'Medic' }],
        commendations: [{ id: 31, name: 'Rescue Star', catalogued: true }], serviceTypes: [{ id: 41, name: 'Medical', icon: 'a', color: 'b', isActive: true }],
        brandingConfig: { name: 'Old name', iconUrl: '' }, themeConfig: { enabled: false }, wikiHomeConfig: { featuredPageIds: ['p1'], hideRecentlyUpdated: true, startHerePageId: 's1' },
        publicPageConfig: { enabled: true, listed: true, purpose: 'client_services', referral: false, tags: [], founded: null, motto: 'Old', blurb: '', heroImageUrl: '', profileImageUrl: '', modules: {}, links: [], featuredTestimonialIds: [] },
        radioConfig: { channelName: 'ops', configured: true }, aiConfig: { enabled: false },
        orgMeta: { features: { finances: { enabled: true }, wiki: { enabled: true } }, clientRoleId: 1 }, dutyMode: 'availability', onDutyCount: 0, ...over,
    };
    api.main = () => server;
    api.boot = {
        ...structuredClone(server), currentUser: user(5, { permissions: perms }), organizationId: ORG, requests: [], operations: [], duty: { mode: 'availability', onDutyCount: 0, shifts: [] },
    };
    render(<Tree />);
    await flush(300);
    if (!(rt.channels as Array<{ name: string }>).some((c) => c.name === 'live')) await act(async () => { await h.core.notifyDbConnected(ORG); });
    const live = (rt.channels as Array<{ name: string; handlers: Map<string, (p: unknown) => void> }>).filter((c) => c.name === 'live').at(-1);
    api.fire = (ev, p) => live?.handlers.get(ev)?.({ payload: p });
    // Past the boot's own reads and their cooldowns.
    await flush(13_000);
    api.calls = [];
    frames = [];
}

/** Run an act; `at` is when it settled (ms after it was pressed), `error` its refusal. Nothing is awaited past `forMs`. */
async function press(run: () => Promise<unknown>, forMs = 2_000) {
    const t0 = Date.now();
    const out: { at: number | null; error: string | null; value: unknown } = { at: null, error: null, value: undefined };
    api.calls = [];
    await act(async () => {
        run().then((v) => { out.at = Date.now() - t0; out.value = v; }, (e: unknown) => { out.at = Date.now() - t0; out.error = e instanceof Error ? e.message : String(e); });
    });
    await flush(forMs);
    return { ...out, calls: api.calls.map((c) => ({ n: c.n, at: c.t - t0 })) };
}

beforeEach(async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    // The org-wide herd's spread at its floor (0 ms), so a signal's read lands when the signal does and the timings below
    // stay the saves' own. The spread has its own suite (tests/realtimeAmplification.test.tsx, "the org-wide herd").
    vi.spyOn(Math, 'random').mockReturnValue(0);
    watch = null;
    nested = false;
    api.acts = {};
    api.rpcMs = {};
    api.emits = {};
    api.mainMs = 250;
    api.member = (id) => user(id);
    await boot();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const held = (id: number) => h.members.allUsers.find((u) => u.id === id) as unknown as Json | undefined;

describe('a member act', () => {
    const edit = () => h.members.updateUserRecord(6, { name: 'New' });

    it('resolves after a by-id read that started after the answer, with the row drawn, and main follows once, unawaited', async () => {
        api.acts['admin:update_user'] = () => { (server.users as Json[])[1].name = 'New'; };
        api.emits['admin:update_user'] = [['user_update', { userId: 6 }]];
        api.member = (id) => user(id, { name: (server.users as Json[])[1].name, updatedAt: '2026-11-02T00:00:00Z' });
        const seen: unknown[] = [];
        const r = await press(async () => { await edit(); seen.push(held(6)?.name); });
        expect(r.at).toBe(150);
        expect(r.calls.filter((c) => c.n === 'user_detail:6').some((c) => c.at >= 60)).toBe(true);
        expect(held(6)?.name).toBe('New');
        expect(mains()).toHaveLength(1);
        expect(r.calls.find((c) => c.n === 'main')?.at).toBe(150 + 400);
    });

    it('every member act is the same: award and revoke, a conduct entry, a clearance, a promotion', async () => {
        const acts: Array<[string, () => Promise<unknown>]> = [
            ['award a certificate', () => h.members.awardCertification(6, 11)],
            ['award a commendation', () => h.members.awardCommendation(6, 31, 'For Yela.')],
            ['conduct', () => h.members.addConductEntry(6, 'Note', 'x')],
            ['revoke a certificate', () => h.members.revokeCertification(6, 11)],
            ['clearance', () => h.members.updateUserClearance(6, 2, [])],
            ['promote', () => h.members.promoteUserToMember(6)],
        ];
        for (const [name, run] of acts) {
            const r = await press(run);
            expect({ name, at: r.at, mains: mains().length }).toEqual({ name, at: 150, mains: 1 });
        }
    });

    it('a withdrawn commendation names only its award: the member read is the one the answer names; no answer waits for main', async () => {
        api.acts['admin:revoke_commendation'] = () => ({ userId: 6 });
        const r = await press(() => h.members.revokeCommendation(900));
        expect(r.at).toBe(150);
        expect(r.calls.map((c) => c.n)).toContain('user_detail:6');
        api.acts['admin:revoke_commendation'] = () => undefined;
        const gone = await press(() => h.members.revokeCommendation(900));
        expect(gone.at).toBe(310);
        expect(gone.calls.some((c) => c.n.startsWith('user_detail:'))).toBe(false);
    });

    it('a by-id read that fails, or answers nobody or somebody else, waits for main, as the act always did', async () => {
        for (const member of [() => { throw new Error('403'); }, () => null, () => user(8)]) {
            api.member = member as never;
            const r = await press(edit);
            expect(r.at).toBe(60 + 90 + 250);
            expect(mains()).toHaveLength(1);
        }
        expect(held(8)).toBeUndefined();
    });

    it('a held row strictly newer than the read is kept; an equal one lands (an award never moves updatedAt)', async () => {
        api.main = () => ({});
        api.member = (id) => user(id, { name: 'Older', updatedAt: '2026-10-01T00:00:00Z' });
        await press(edit);
        expect(held(6)?.name).toBe('M6');
        api.member = (id) => user(id, { name: 'Same stamp', updatedAt: '2026-11-01T00:00:00Z' });
        await press(edit);
        expect(held(6)?.name).toBe('Same stamp');
    });

    it('a refusal paints nothing, reads no member, rethrows the words and re-reads main', async () => {
        api.acts['admin:update_user'] = () => { throw new Error('You cannot change that member.'); };
        const r = await press(edit);
        expect(r.error).toBe('You cannot change that member.');
        expect(r.calls.some((c) => c.n.startsWith('user_detail:'))).toBe(false);
        expect(mains()).toHaveLength(1);
        expect(held(6)?.name).toBe('M6');
    });
});

describe('main follows', () => {
    it('once over a run of saves, and not while one of them is still out', async () => {
        api.rpcMs['admin:update_system_config'] = 1_000;
        const r = await press(async () => {
            await h.config.updateBrandingConfig({ name: 'N', iconUrl: '' });
            await h.config.updateSystemConfig('https://a.example');
        }, 3_000);
        expect(r.at).toBe(1_060);
        expect(r.calls.filter((c) => c.n === 'main')).toEqual([{ n: 'main', at: 1_460 }]);
    });

    it('a save that never answers does not hold it for ever', async () => {
        api.rpcMs['admin:update_system_config'] = 60_000;
        await act(async () => { void h.config.updateSystemConfig('https://a.example'); });
        const r = await press(() => h.config.updateBrandingConfig({ name: 'N', iconUrl: '' }), 6_000);
        expect(r.calls.filter((c) => c.n === 'main')).toHaveLength(1);
        expect(r.calls.find((c) => c.n === 'main')?.at).toBeLessThanOrEqual(60 + 4_400);
    });

    it('the roster\'s own refresh is still awaited', async () => {
        const r = await press(() => h.members.refreshRoster());
        expect(r.at).toBe(250);
    });

    const brand = (name = 'N') => {
        server = { ...server, brandingConfig: { name, iconUrl: '' } };
        return h.config.updateBrandingConfig({ name, iconUrl: '' });
    };

    it('is paid by a whole main begun after the answer, never by one with no roster', async () => {
        const main = async (carries: () => Json) => {
            api.main = carries;
            api.calls = [];
            const t0 = Date.now();
            await act(async () => { void brand(`N${t0}`); });
            await flush(100);
            await act(async () => { void h.data.refreshMainState(); });
            await flush(3_000);
            return mains().map((c) => c.t - t0);
        };
        expect(await main(() => server)).toEqual([100]);
        expect(await main(() => ({ ...server, users: undefined }))).toEqual([100, 460]);
    });

    it('is not paid by a main that landed before the answer', async () => {
        api.rpcMs['admin:update_user'] = 600;
        api.acts['admin:update_user'] = () => { server = { ...server, units: [{ id: 3, name: 'Moved', sortOrder: 0 }] }; };
        const t0 = Date.now();
        await act(async () => { void h.members.updateUserRecord(6, { name: 'New' }); });
        await flush(100);
        await act(async () => { void h.data.refreshMainState(); });
        await flush(3_000);
        expect(mains().map((c) => c.t - t0)).toEqual([100, 600 + 90 + 400]);
        expect(h.members.units[0]?.name).toBe('Moved');
    });

    it('a refused save is paid by a main begun after the refusal, not before', async () => {
        api.mainMs = 1_100;
        api.acts['admin:update_opengraph_config'] = () => { throw new Error('No.'); };
        const t0 = Date.now();
        await act(async () => { void h.data.refreshMainState(); void h.config.updateOpenGraphConfig({ title: 'T' } as never).catch(() => undefined); });
        await flush(3_000);
        expect(mains().map((c) => c.t - t0)).toEqual([0, 440]);
    });

    it('a save whose own read ends late never forgets a refusal since: the main it waits for began after both', async () => {
        api.acts['admin:update_unit'] = () => { throw new Error('No.'); };
        const t0 = Date.now();
        await act(async () => { void h.members.updateUserRecord(6, { name: 'New' }); });
        await flush(60);
        await act(async () => { void h.members.updateUnit({ id: 3, name: 'X' }).catch(() => undefined); });
        await flush(20);
        await act(async () => { void h.data.refreshMainState(); });
        await flush(2_000);
        expect(mains().map((c) => c.t - t0)).toEqual([80, 550]);
    });

    it('its own read, dropped by a later save, is not read again: that save owes the next', async () => {
        api.mainMs = 1_100;
        const t0 = Date.now();
        await act(async () => { void brand(); });
        for (const wait of [1_440, 200]) {
            await flush(wait);
            await act(async () => { void h.config.updateThemeConfig({ enabled: true }); });
        }
        await flush(4_000);
        expect(mains().map((c) => c.t - t0)).toEqual([460, 1_700 + 400]);
    });

    it('a main that was dropped holds nothing back', async () => {
        api.mainMs = 1_100;
        const t0 = Date.now();
        await act(async () => { void brand(); });
        await flush(100);
        await act(async () => { void h.data.refreshMainState(); });
        await flush(100);
        // The other context's save drops it at 260.
        await act(async () => { void h.members.updateUnit({ id: 3, name: 'X' }); });
        await flush(4_000);
        expect(mains().map((c) => c.t - t0)).toEqual([100, 460]);
    });

    it('waits for a main that is out, at most 4 s: one that never answers does not hold it for ever', async () => {
        await act(async () => { void brand(); });
        await flush(100);
        api.mainMs = 60_000;
        const t0 = Date.now();
        await act(async () => { void h.data.refreshMainState(); });
        await flush(50);
        api.mainMs = 250;
        await flush(6_000);
        const at = mains().map((c) => c.t - t0);
        expect(at).toHaveLength(2);
        expect(at[1]).toBeGreaterThan(3_000);
        expect(at[1]).toBeLessThanOrEqual(4_000);
    });
});

describe('a wait for main ends on one that landed', () => {
    const setVip = (on: boolean) => { server = { ...server, users: [(server.users as Json[])[0], { ...(server.users as Json[])[1], isVip: on }] }; };
    /** ClientRecord's switch: an act, then an awaited `main`. When it says so, and the first frame that drew it. */
    interface Flagged { at: number | null; drawnAt: number | null }
    const flag = (): Flagged => {
        const t0 = Date.now();
        const out: Flagged = { at: null, drawnAt: null };
        watch = (v) => {
            if (out.drawnAt === null && (v.members.allUsers.find((u) => u.id === 6) as unknown as Json | undefined)?.isVip === true) out.drawnAt = Date.now() - t0;
            return null;
        };
        void h.core.rpcAction('admin:bulk_set_vip', { targetUserIds: [6], value: true }).then(() => h.data.refreshMainState()).then(() => { out.at = Date.now() - t0; });
        return out;
    };
    const landed = (at: number): Flagged => ({ at, drawnAt: at });
    beforeEach(() => {
        api.mainMs = 1_100;
        api.acts['admin:bulk_set_vip'] = () => { setVip(true); return { updated: 1 }; };
        api.emits['admin:bulk_set_vip'] = [['user_update', { bulk: true, count: 1 }]];
        api.emits['admin:update_user'] = [['user_update', { userId: 6 }]];
        // The note's own by-id read starts at its answer, before the switch commits.
        const row = structuredClone((server.users as Json[])[1]);
        api.member = () => ({ ...row, adminNotes: 'new' });
    });

    it.each([30, 60, 100, 150, 250])('a note saves itself, then the VIP switch %i ms later: VIP is drawn when it says so', async (gap) => {
        const t0 = Date.now();
        await act(async () => { void h.members.updateUserRecord(6, { adminNotes: 'new' }); });
        await flush(gap);
        let out = landed(0);
        await act(async () => { out = flag(); });
        await flush(4_000);
        expect(out).toEqual(landed(60 + 1_100));
        // The signal's and the switch's own; the note's follow is paid by the second.
        expect(mains().map((c) => c.t - t0)).toEqual([gap + 50, gap + 60]);
    });

    it('a save that lands inside it: the wait goes on to the read that replaced the dropped one', async () => {
        const t0 = Date.now();
        let out = landed(0);
        await act(async () => { out = flag(); });
        await flush(200);
        await act(async () => { void h.config.updateThemeConfig({ enabled: true }); });
        await flush(4_000);
        expect(mains().map((c) => c.t - t0)).toEqual([50, 60, 660]);
        expect(out).toEqual(landed(660 + 1_100));
    });

    it('a save that lands just before it ends: it reads again, which pays the save\'s follow', async () => {
        const t0 = Date.now();
        let out = landed(0);
        await act(async () => { out = flag(); });
        await flush(1_000);
        await act(async () => { void h.config.updateThemeConfig({ enabled: true }); });
        await flush(4_000);
        expect(mains().map((c) => c.t - t0)).toEqual([50, 60, 1_160]);
        expect(out).toEqual(landed(60 + 2 * 1_100));
    });

    it('two waits that overlap end on the later one, with no read but their own', async () => {
        const t0 = Date.now();
        let first: number | null = null;
        let second: number | null = null;
        await act(async () => { void h.data.refreshMainState().then(() => { first = Date.now() - t0; }); });
        await flush(400);
        await act(async () => { void h.members.refreshRoster().then(() => { second = Date.now() - t0; }); });
        await flush(4_000);
        expect([first, second]).toEqual([1_500, 1_500]);
        expect(mains()).toHaveLength(2);
    });

    it('a wait never goes on to a read that was dropped too', async () => {
        const { default: svc } = await import('../services/apiService') as unknown as { default: { getUserDetail: (id: number) => Promise<unknown> } };
        const real = svc.getUserDetail;
        svc.getUserDetail = async (id) => { if (id === 6) await new Promise((r) => setTimeout(r, 3_000)); return real(id); };
        try {
            const t0 = Date.now();
            const at: Array<number | null> = [null, null];
            await act(async () => { void h.data.refreshMainState().then(() => { at[0] = Date.now() - t0; }); });
            await flush(300);
            await act(async () => { void h.data.refreshMainState().then(() => { at[1] = Date.now() - t0; }); });
            await flush(100);
            // Answers at 460 and drops both; its follow waits for its own slow read.
            await act(async () => { void h.members.updateUserRecord(6, { name: 'New' }); });
            await flush(1_900);
            expect(at).toEqual([2_200, 2_200]);
            expect(mains().map((c) => c.t - t0)).toEqual([0, 300, 1_100]);
            await flush(4_000);
        } finally {
            svc.getUserDetail = real;
        }
    });

    it('the roster\'s, a save\'s and the nets\' wait are the same wait', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const waits = [() => h.members.refreshRoster(), () => h.config.updateAIConfig({ enabled: true }), () => h.nets.deleteCommsNet({ key: 1 } as never)];
        for (const run of waits) {
            const t0 = Date.now();
            let at: number | null = null;
            await act(async () => { void run().then(() => { at = Date.now() - t0; }); });
            await flush(200);
            await act(async () => { void h.config.updateThemeConfig({ enabled: true }); });
            await flush(4_000);
            expect(at).toBe(660 + 1_100);
        }
        vi.restoreAllMocks();
    });

    it.each<[string, boolean, number, number[]]>([
        ['a follow of the other context comes due inside it', true, 60 + 1_100, [60]],
        ['another save lands inside it', false, 660 + 1_100, [60, 660]],
    ])('a module switched ON is drawn on when its save says so: %s', async (_name, follow, settles, reads) => {
        cleanup();
        await boot({ orgMeta: { features: { operations: { enabled: false }, finances: { enabled: true } }, clientRoleId: 1 } });
        api.acts['admin:update_features'] = () => {
            const features = { operations: { enabled: true }, finances: { enabled: true } };
            server = { ...server, orgMeta: { features, clientRoleId: 1 } };
            return features;
        };
        const on = (v: Held) => moduleOn(v.data.orgMeta?.features, 'operations');
        if (follow) {
            await act(async () => { void h.members.updateRolePermissions(4, [], 'v'); });
            await flush(100);
        }
        api.calls = [];
        const pressed = Date.now();
        let at: number | null = null;
        let drawnAt: number | null = null;
        watch = (v) => { if (on(v) && drawnAt === null) drawnAt = Date.now() - pressed; return on(v); };
        await act(async () => { void h.config.updateOrgFeatures({ operations: { enabled: true } }).then(() => { at = Date.now() - pressed; }); });
        await flush(200);
        if (!follow) await act(async () => { void h.config.updateThemeConfig({ enabled: true }); });
        await flush(4_000);
        expect({ at, drawnAt, reads: mains().map((c) => c.t - pressed) }).toEqual({ at: settles, drawnAt: settles, reads });
    });

    it('a read that failed, with nothing to replace it, ends the wait at once', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        api.main = () => { throw new Error('no link'); };
        const r = await press(() => h.data.refreshMainState());
        expect(r).toMatchObject({ at: 0, error: null });
        expect(mains()).toHaveLength(1);
        vi.restoreAllMocks();
    });

    it('saves that land without a pause hold it for about 8 s and no more', async () => {
        const t0 = Date.now();
        let at: number | null = null;
        await act(async () => { void h.data.refreshMainState().then(() => { at = Date.now() - t0; }); });
        for (let i = 0; i < 60; i++) {
            await act(async () => { void h.config.updateThemeConfig({ enabled: i % 2 === 0 }); });
            await flush(200);
        }
        expect(at).toBeGreaterThan(5_000);
        expect(at).toBeLessThanOrEqual(8_000 + 2 * 1_100);
    });
});

describe('a config save', () => {
    it('branding: resolves at the answer with the new name drawn, the whole blob replaced', async () => {
        const r = await press(() => h.config.updateBrandingConfig({ name: 'New name', iconUrl: '', eamTone: 'none' }), 70);
        expect(r.at).toBe(60);
        expect(h.config.brandingConfig).toEqual({ name: 'New name', iconUrl: '', eamTone: 'none' });
    });

    it('a main that started before the write never puts the old value back (its own signal\'s read, another admin\'s)', async () => {
        api.emits['admin:update_branding_config'] = [['settings_update', {}]];
        api.acts['admin:update_branding_config'] = (p) => { server = { ...server, brandingConfig: p }; };
        watch = (v) => v.config.brandingConfig.name;
        // A `main` read out since before the write was committed.
        await act(async () => { void h.data.refreshMainState(); });
        await flush(20);
        await press(() => h.config.updateBrandingConfig({ name: 'New name', iconUrl: '' }));
        expect(frames[frames.length - 1]).toBe('New name');
        expect(frames.slice(frames.indexOf('New name'))).not.toContain('Old name');
    });

    it('theme, hero, Open Graph: replaced by what was sent, as their writers store it', async () => {
        await press(() => h.config.updateThemeConfig({ enabled: true, accent: '#112233', surface: 'light' }), 70);
        expect(h.config.themeConfig).toEqual({ enabled: true, accent: '#112233', surface: 'light' });
        await press(() => h.config.updateThemeConfig({ enabled: false }), 70);
        expect(h.config.themeConfig).toEqual({ enabled: false });
        const hero = { backgroundImageUrl: '', discordUrl: 'https://discord.gg/x', organizationUrl: '', title: 'T', subtitle: '' };
        await press(() => h.config.updateHeroCardConfig(hero), 70);
        expect(h.config.heroCardConfig).toEqual(hero);
        const og = { title: 'O', description: 'D', imageUrl: '' };
        await press(() => h.config.updateOpenGraphConfig(og), 70);
        expect(h.config.openGraphConfig).toEqual(og);
    });

    it('the public page lands as the bundle reads it: Listed exactly as sent with the page off, never the referral a recruiting page hides', async () => {
        const page = { ...(server.publicPageConfig as Json), motto: 'New', referral: true } as never;
        const r = await press(() => h.config.updatePublicPageConfig(page), 70);
        expect(r.at).toBe(60);
        expect(h.config.publicPageConfig).toMatchObject({ motto: 'New', listed: true, referral: true });
        // The page off leaves Listed as sent. Mutant: `enabled && ` back in landedPublicPage's `listed` lands false
        // here.
        await press(() => h.config.updatePublicPageConfig({ ...(page as Json), purpose: 'recruiting', enabled: false, listed: true } as never), 70);
        expect(h.config.publicPageConfig).toMatchObject({ enabled: false, listed: true, referral: false, purpose: 'recruiting' });
        // The switch writes alone, as the tab sends them: the page's own switch keeps Listed, Listed's own keeps the page off.
        await press(() => h.config.updatePublicPageConfig({ enabled: false } as never), 70);
        expect(h.config.publicPageConfig).toMatchObject({ enabled: false, listed: true });
        await press(() => h.config.updatePublicPageConfig({ listed: false } as never), 70);
        expect(h.config.publicPageConfig).toMatchObject({ enabled: false, listed: false });
        await press(() => h.config.updatePublicPageConfig({ listed: true } as never), 70);
        expect(h.config.publicPageConfig).toMatchObject({ enabled: false, listed: true });
    });

    it('the Wiki home merges the keys sent, null clears Start here, and the welcome never enters the slice', async () => {
        await press(() => h.config.updateWikiHomeConfig({ welcomeContent: { type: 'doc', content: [] }, startHerePageId: null }), 70);
        expect(h.config.wikiHomeConfig).toEqual({ featuredPageIds: ['p1'], hideRecentlyUpdated: true, startHerePageId: null });
        await press(() => h.config.updateWikiHomeConfig({ featuredPageIds: ['p2'] }), 70);
        expect(h.config.wikiHomeConfig).toMatchObject({ featuredPageIds: ['p2'], hideRecentlyUpdated: true });
    });

    it('two saves of one blob that answer out of order keep the later one sent', async () => {
        api.main = () => ({});
        api.acts['admin:update_branding_config'] = undefined as never;
        api.rpcMs['admin:update_branding_config'] = 300;
        await act(async () => { void h.config.updateBrandingConfig({ name: 'First', iconUrl: '' }); });
        await flush(50);
        api.rpcMs['admin:update_branding_config'] = 60;
        await act(async () => { void h.config.updateBrandingConfig({ name: 'Second', iconUrl: '' }); });
        await flush(800);
        expect(h.config.brandingConfig.name).toBe('Second');
    });

    it('Radio and AI wait for main, and what they send never enters a slice', async () => {
        const ai = await press(() => h.config.updateAIConfig({ enabled: true, apiKey: 'sk-secret' }), 70);
        expect(ai.at).toBeNull();
        expect(h.config.aiConfig).toEqual({ enabled: false });
        await flush(400);
        const radio = await press(() => h.config.updateRadioConfig({ channelName: 'x', apiSecret: 'lk-secret' }), 400);
        expect(radio.at).toBe(310);
        expect(JSON.stringify([h.config.aiConfig, h.config.radioConfig])).not.toMatch(/secret/);
    });

    it('a save that moves the duty mode waits for the server\'s reading; one that keeps it does not', async () => {
        api.acts['admin:update_branding_config'] = (p) => { server = { ...server, brandingConfig: p, dutyMode: p.dutyMode }; };
        const moved = await press(() => h.config.updateBrandingConfig({ name: 'Old name', iconUrl: '', dutyMode: 'off' }));
        expect(moved.at).toBe(310);
        expect(h.members.dutyMode).toBe('off');
        expect(mains()).toHaveLength(1);
        const kept = await press(() => h.config.updateBrandingConfig({ name: 'Other', iconUrl: '', dutyMode: 'off' }));
        expect(kept.at).toBe(60);
    });

    it('a refused save paints nothing, rethrows and re-reads main', async () => {
        api.acts['admin:update_branding_config'] = () => { throw new Error('Not yours to change.'); };
        watch = (v) => v.config.brandingConfig.name;
        const r = await press(() => h.config.updateBrandingConfig({ name: 'New name', iconUrl: '' }));
        expect(r.error).toBe('Not yours to change.');
        expect(frames).not.toContain('New name');
        expect(mains()).toHaveLength(1);
    });

    it('module switches: the merged tree of the answer is drawn, never this tab\'s own merge; no answer waits for main', async () => {
        // Another admin switched Wiki off in the meantime: the answer says so and this tab's copy does not.
        api.acts['admin:update_features'] = () => ({ finances: { enabled: false }, wiki: { enabled: false } });
        const r = await press(() => h.config.updateOrgFeatures({ finances: { enabled: false } }), 70);
        expect(r.at).toBe(60);
        expect(h.data.orgMeta?.features).toEqual({ finances: { enabled: false }, wiki: { enabled: false } });
        expect(h.data.orgMeta?.clientRoleId).toBe(1);
        await flush(2_000);
        api.acts['admin:update_features'] = () => undefined;
        expect((await press(() => h.config.updateOrgFeatures({}))).at).toBe(310);
    });

    it('a module row\'s own act lands under its bundle key, with main following', async () => {
        // A `main` out since before the act never puts the old switch back.
        server = { ...server, governmentsConfig: { enabled: false } };
        await act(async () => { void h.data.refreshMainState(); });
        await flush(20);
        api.calls = [];
        watch = (v) => v.data.governmentsFeatureConfig.enabled;
        const t0 = Date.now();
        await act(async () => {
            void h.config.saveSetting('x', async () => 8, (id) => ({ governmentsConfig: { enabled: true }, ...(id ? {} : {}) }));
        });
        expect(h.data.governmentsFeatureConfig).toEqual({ enabled: true });
        server = { ...server, governmentsConfig: { enabled: true } };
        await flush(1_000);
        // Whoever waited for the dropped one reads again at its answer (230), which pays the follow.
        expect(mains().map((c) => c.t - t0)).toEqual([230]);
        expect(frames.slice(frames.indexOf(true))).not.toContain(false);
        // A refusal lands nothing, owes the re-read and rethrows.
        const r = await press(() => h.config.saveSetting('x', async () => { throw new Error('No.'); }, () => ({ governmentsConfig: { enabled: false } })));
        expect(r.error).toBe('No.');
        expect(mains()).toHaveLength(1);
        expect(frames.slice(frames.indexOf(true))).not.toContain(false);
    });
});

/** The values a test's `watch` drew, a repeat counted once. */
const drawn = (start = 0) => frames.slice(start).filter((f, i, all) => i === 0 || f !== all[i - 1]);

describe('a module switched on arrives with its settings', () => {
    const OPS = { debriefLockDays: 45, seatRoles: [{ label: 'Pilot', tenths: 20 }], hullAllowancePercent: 10 };
    const off = (key: string) => ({ orgMeta: { features: { [key]: { enabled: false } }, clientRoleId: 1 } });
    const on = (key: string) => ({ orgMeta: { features: { [key]: { enabled: true } }, clientRoleId: 1 } });
    const now = () => screen.queryByTestId('debrief-window-now')?.textContent ?? null;

    it('Operations: never 14 days or "No seat roles yet" over a stored 45 and Pilot; the save waits for main', async () => {
        cleanup();
        nested = true;
        // The bundle holds operationsConfig back while the module is off.
        await boot(off('operations'), [...PERMS, 'operations:view', 'admin:config:features']);
        expect(now()).toBeNull();
        api.acts['admin:update_features'] = () => { server = { ...server, ...on('operations'), operationsConfig: OPS }; return { operations: { enabled: true } }; };
        const seen: string[] = [];
        let at: number | null = null;
        const t0 = Date.now();
        await act(async () => { void h.config.updateOrgFeatures({ operations: { enabled: true } }).then(() => { at = Date.now() - t0; }); });
        for (let i = 0; i < 100; i++) {
            await flush(10);
            seen.push(`${now()} / ${screen.queryByTestId('seat-roles-none') === null ? 'roles' : 'none'}`);
        }
        expect(at).toBe(310);
        expect([...new Set(seen)]).toEqual(['null / roles', 'Now: debriefs lock 45 days after an operation closes. / roles']);
        expect(mains()).toHaveLength(1);
    });

    it('the Wiki: no frame draws it on with an empty home', async () => {
        cleanup();
        await boot({ ...off('wiki'), wikiHomeConfig: undefined });
        api.acts['admin:update_features'] = () => { server = { ...server, ...on('wiki'), wikiHomeConfig: { featuredPageIds: ['p1'] } }; return { wiki: { enabled: true } }; };
        watch = (v) => `${moduleOn(v.data.orgMeta?.features, 'wiki')} ${JSON.stringify(v.config.wikiHomeConfig.featuredPageIds ?? null)}`;
        const r = await press(() => h.config.updateOrgFeatures({ wiki: { enabled: true } }));
        expect(r.at).toBe(310);
        expect(drawn()).toContain('true ["p1"]');
        expect(drawn()).not.toContain('true null');
    });

    it('one another admin switched on, in the answer to this tab\'s own switch, waits for main too; off and sub-switches do not', async () => {
        cleanup();
        await boot({ orgMeta: { features: { operations: { enabled: false }, finances: { enabled: true }, marketplace: { enabled: true } }, clientRoleId: 1 } });
        api.acts['admin:update_features'] = () => ({ operations: { enabled: true }, finances: { enabled: false }, marketplace: { enabled: true } });
        expect((await press(() => h.config.updateOrgFeatures({ finances: { enabled: false } }))).at).toBe(310);
        api.acts['admin:update_features'] = () => ({ operations: { enabled: false }, finances: { enabled: true }, marketplace: { enabled: true, barter_enabled: true } });
        expect((await press(() => h.config.updateOrgFeatures({ marketplace: { barter_enabled: true } }))).at).toBe(60);
        api.acts['admin:update_features'] = () => ({ operations: { enabled: false }, finances: { enabled: false }, marketplace: { enabled: true } });
        expect((await press(() => h.config.updateOrgFeatures({ finances: { enabled: false } }))).at).toBe(60);
    });
});

describe('an answer older than what the tab draws', () => {
    it.each<[string, Json, unknown[]]>([
        ['a module off', { wiki: { enabled: false } }, [false, false, 'index']],
        ['a setting with no confirm (where Intelligence opens)', { intel: { defaultView: 'watch' } }, [true, false, 'watch']],
    ])('two module switches, the slow first answers last: the second never flips back (%s)', async (_name, second, after) => {
        let stored: Record<string, Json> = { finances: { enabled: true }, wiki: { enabled: true }, marketplace: { enabled: true }, intel: { enabled: true, defaultView: 'index' } };
        const put = () => { server = { ...server, orgMeta: { features: structuredClone(stored), clientRoleId: 1 } }; };
        put();
        await act(async () => { void h.data.refreshMainState(); });
        await flush(600);
        const write = (patch: Record<string, Json>) => {
            for (const [k, v] of Object.entries(patch)) stored = { ...stored, [k]: { ...stored[k], ...v } };
            put();
            return structuredClone(stored);
        };
        // Marketplace off is written at once, and its open offers are withdrawn before it answers with the tree it wrote.
        let first: unknown = null;
        api.acts['admin:update_features'] = (p) => (p.patch.marketplace ? first : write(p.patch));
        watch = (v) => {
            const features = v.data.orgMeta?.features;
            return JSON.stringify([moduleOn(features, 'wiki'), moduleOn(features, 'marketplace'), (features as Record<string, Json>)?.intel?.defaultView]);
        };
        frames = [];
        api.rpcMs['admin:update_features'] = 900;
        let at: number | null = null;
        const t0 = Date.now();
        await act(async () => { void h.config.updateOrgFeatures({ marketplace: { enabled: false } }).then(() => { at = Date.now() - t0; }); });
        first = write({ marketplace: { enabled: false } });
        await flush(100);
        api.rpcMs['admin:update_features'] = 60;
        await act(async () => { void h.config.updateOrgFeatures(second); });
        await flush(2_500);
        expect(drawn()).toEqual([JSON.stringify(after)]);
        // Its own switch may not be in the later tree, so it waits for main as any answer that lands nothing.
        expect(at).toBe(900 + 250);
    });

    it('another admin\'s later save, drawn by its signal, is never drawn over by this tab\'s slow answer', async () => {
        const features = (finances: boolean) => ({ finances: { enabled: finances }, wiki: { enabled: false } });
        const acts: Array<[string, () => Promise<unknown>, Json, Json, (v: Held) => unknown]> = [
            ['admin:update_branding_config', () => h.config.updateBrandingConfig({ name: 'Ours', iconUrl: '' }),
                { brandingConfig: { name: 'Ours', iconUrl: '' } }, { brandingConfig: { name: 'Theirs', iconUrl: '' } }, (v) => v.config.brandingConfig.name],
            ['admin:update_unit', () => h.members.updateUnit({ id: 3, name: 'Ours' }),
                { units: [{ id: 3, name: 'Ours', sortOrder: 0 }] }, { units: [{ id: 3, name: 'Theirs', sortOrder: 0 }] }, (v) => v.members.units[0]?.name],
            ['admin:update_features', () => h.config.updateOrgFeatures({ wiki: { enabled: false } }),
                { orgMeta: { features: features(true), clientRoleId: 1 } }, { orgMeta: { features: features(false), clientRoleId: 1 } },
                (v) => (moduleOn(v.data.orgMeta?.features, 'finances') ? 'Ours' : 'Theirs')],
        ];
        for (const [action, run, ours, theirs, read] of acts) {
            cleanup();
            await boot();
            api.acts[action] = () => (action === 'admin:update_features' ? features(true) : null);
            api.rpcMs[action] = 900;
            watch = read;
            frames = [];
            let at: number | null = null;
            const t0 = Date.now();
            await act(async () => { void run().then(() => { at = Date.now() - t0; }); });
            server = { ...server, ...ours };
            await flush(150);
            server = { ...server, ...theirs };
            // The other admin's save signals what its server path sends: a unit is a list (reference_update, the whole `main`),
            // the rest are settings or switches.
            await act(async () => { api.fire?.(action === 'admin:update_unit' ? 'reference_update' : 'settings_update', {}); });
            await flush(2_500);
            expect({ action, at }).toEqual({ action, at: 1_150 });
            expect({ action, after: drawn(frames.indexOf('Theirs')) }).toEqual({ action, after: ['Theirs'] });
            watch = null;
        }
    });

    it('a main that began before the save was sent is not newer than it: the save still lands at its answer', async () => {
        api.rpcMs['admin:update_branding_config'] = 400;
        await act(async () => { void h.data.refreshMainState(); });
        await flush(20);
        const r = await press(() => h.config.updateBrandingConfig({ name: 'New name', iconUrl: '' }), 450);
        expect(r.at).toBe(400);
        expect(h.config.brandingConfig.name).toBe('New name');
    });

    it('two saves of one row, or of one setting, that answer out of order keep the later one sent', async () => {
        const rows: Array<[string, (name: string) => Promise<unknown>, (v: Held) => unknown]> = [
            ['admin:update_unit', (name) => h.members.updateUnit({ id: 3, name }), (v) => v.members.units[0]?.name],
            ['unit:update_details', (name) => h.members.updateUnitDetails(3, { name }), (v) => v.members.units[0]?.name],
            ['admin:update_rank', (name) => h.members.updateRank({ id: 1, name }), (v) => v.members.ranks[0]?.name],
            ['admin:update_role', (name) => h.members.updateRole({ id: 4, name }), (v) => v.members.roles[0]?.name],
            ['admin:update_specialization', (name) => h.members.updateSpecializationTag({ id: 21, name }), (v) => v.members.specializationTags[0]?.name],
            ['admin:update_certification', (name) => h.members.updateCertification({ id: 11, name }), (v) => v.members.certifications[0]?.name],
            ['admin:update_commendation', (name) => h.members.updateCommendation({ id: 31, name }), (v) => v.members.commendations[0]?.name],
            ['admin:update_service_type', (name) => h.config.updateServiceType({ id: 41, name }), (v) => v.config.serviceTypes[0]?.name],
            ['x', (name) => h.config.saveSetting('x', () => h.core.rpcAction('x', {}), () => ({ brandingConfig: { name, iconUrl: '' } })), (v) => v.config.brandingConfig.name],
        ];
        api.main = () => ({});
        for (const [action, run, read] of rows) {
            watch = read;
            frames = [];
            api.rpcMs[action] = 300;
            await act(async () => { void run('First'); });
            await flush(50);
            api.rpcMs[action] = 60;
            await act(async () => { void run('Second'); });
            await flush(1_000);
            expect({ action, drawn: drawn().includes('First'), now: read(h) }).toEqual({ action, drawn: false, now: 'Second' });
        }
        // Another row's save is no later save of this one.
        watch = null;
        api.rpcMs['admin:update_rank'] = 300;
        await act(async () => { void h.members.updateRank({ id: 1, name: 'Third' }); });
        await flush(50);
        api.rpcMs['admin:update_rank'] = 60;
        await act(async () => { void h.members.updateRank({ id: 2, name: 'Elsewhere' }); });
        await flush(260);
        expect(h.members.ranks[0].name).toBe('Third');
    });

    describe('a member\'s own read', () => {
        let real: (id: number) => Promise<unknown>;
        let svc: { getUserDetail: (id: number) => Promise<unknown> };
        beforeEach(async () => {
            svc = (await import('../services/apiService') as unknown as { default: typeof svc }).default;
            real = svc.getUserDetail;
        });
        afterEach(() => { svc.getUserDetail = real; });

        it('two awards to one member, the first read slower: the second\'s row is never taken away again', async () => {
            let reads = 0;
            let certs: number[] = [];
            api.acts['admin:award_certification'] = (p) => {
                certs = [...certs, p.certificationId];
                server = { ...server, users: [(server.users as Json[])[0], user(6, { certifications: certs.map((id) => ({ id })) })] };
                return null;
            };
            svc.getUserDetail = async (id) => {
                const mine = ++reads;
                const row = user(id, { certifications: certs.map((c) => ({ id: c })) });
                await new Promise((r) => setTimeout(r, mine === 1 ? 600 : 90));
                return row;
            };
            watch = (v) => JSON.stringify((v.members.allUsers.find((u) => u.id === 6) as unknown as { certifications?: Array<{ id: number }> })?.certifications?.map((c) => c.id) ?? null);
            frames = [];
            let at: number | null = null;
            const t0 = Date.now();
            await act(async () => { void h.members.awardCertification(6, 11).then(() => { at = Date.now() - t0; }); });
            await flush(80);
            await act(async () => { void h.members.awardCertification(6, 12); });
            await flush(2_500);
            expect(drawn().filter((f) => f !== 'null')).toEqual(['[11,12]']);
            expect(at).toBe(660);
        });

        it('a slow act overtaken by a main still reads its own row (it starts after the answer) and waits for no main; a set\'s permissions wait for none', async () => {
            api.rpcMs['admin:update_user'] = 900;
            api.rpcMs['admin:update_role_permissions'] = 900;
            const acts: Array<[() => Promise<unknown>, number]> = [
                [() => h.members.updateUserRecord(6, { name: 'New' }), 990], [() => h.members.updateRolePermissions(4, [], 'v1'), 900],
            ];
            for (const [run, expected] of acts) {
                const t0 = Date.now();
                let at: number | null = null;
                await act(async () => { void run().then(() => { at = Date.now() - t0; }); });
                await flush(100);
                await act(async () => { void h.data.refreshMainState(); });
                await flush(3_000);
                expect(at).toBe(expected);
            }
        });

        it('one that a main begun after it has beaten lands nothing: the main\'s row is newer', async () => {
            svc.getUserDetail = async (id) => { await new Promise((r) => setTimeout(r, 600)); return user(id, { name: 'Read first' }); };
            watch = (v) => v.members.allUsers.find((u) => u.id === 6)?.name;
            frames = [];
            await act(async () => { void h.members.updateUserRecord(6, { name: 'Read first' }); });
            await flush(100);
            server = { ...server, users: [(server.users as Json[])[0], user(6, { name: 'Newer' })] };
            await act(async () => { void h.data.refreshMainState(); });
            await flush(2_500);
            expect(drawn()).not.toContain('Read first');
            expect(held(6)?.name).toBe('Newer');
        });
    });
});

describe('a structure save', () => {
    const row = { id: 77, name: 'Bravo', parent_unit_id: 3, sort_order: 0, leader_id: null, logo_url: null, banner_url: null, motto: 'Go', description: null, has_radio_channel: false, linked_channel_id: null };

    it('an added unit is the row the write returned, drawn at the answer', async () => {
        api.acts['admin:add_unit'] = () => row;
        const r = await press(() => h.members.addUnit({ name: 'bravo typed', parentUnitId: 9, isRestricted: true }), 70);
        expect(r.at).toBe(60);
        expect(h.members.units.map((u) => u.name)).toEqual(['Alpha', 'Bravo']);
        expect(h.members.units[1]).toMatchObject({ id: 77, parentUnitId: 3, motto: 'Go', hasRadioChannel: false, isRestricted: true });
    });

    it('a main that started before the add never takes the new row away again', async () => {
        api.acts['admin:add_unit'] = () => { server = { ...server, units: [...(server.units as unknown[]), { id: 77, name: 'Bravo', sortOrder: 0 }] }; return row; };
        watch = (v) => v.members.units.some((u) => u.id === 77);
        await act(async () => { void h.data.refreshMainState(); });
        await flush(20);
        await press(() => h.members.addUnit({ name: 'Bravo' }));
        expect(frames.slice(frames.indexOf(true))).not.toContain(false);
        expect(h.members.units.filter((u) => u.id === 77)).toHaveLength(1);
    });

    it('a row a main has already drawn is drawn once, as the server sent it', () => {
        const drawn = [{ id: 77, name: 'Bravo', sortOrder: 5 }];
        expect(insertInOrder(drawn, { id: 77, name: 'bravo typed', sortOrder: 0 })).toBe(drawn);
    });

    it('each other add draws its row at the answer, in the list\'s order; one whose id did not come back waits for main', async () => {
        const adds: Array<[string, string, () => Promise<unknown>, () => Array<{ id: number; name: string }>]> = [
            ['admin:add_rank', 'Cadet', () => h.members.addRank({ name: 'Cadet' }), () => h.members.ranks],
            ['admin:add_role', 'Analyst', () => h.members.addRole({ name: 'Analyst', description: '' }), () => h.members.roles],
            ['admin:add_specialization', 'Gunner', () => h.members.addSpecializationTag({ name: 'Gunner' }), () => h.members.specializationTags],
            ['admin:add_certification', 'Astrogation', () => h.members.addCertification({ name: 'Astrogation' }), () => h.members.certifications],
            ['admin:add_commendation', 'Valour', () => h.members.addCommendation({ name: 'Valour' }), () => h.members.commendations],
            ['admin:add_service_type', 'Escort', () => h.config.addServiceType({ name: 'Escort', icon: 'i', color: 'c', isActive: true }), () => h.config.serviceTypes],
        ];
        for (const [action, name, run, list] of adds) {
            api.acts[action] = () => ({ id: 500 });
            const r = await press(run, 70);
            expect({ action, at: r.at }).toEqual({ action, at: 60 });
            expect(list().find((x) => x.id === 500)?.name).toBe(name);
            await flush(2_000);
            api.acts[action] = () => null;
            expect({ action, at: (await press(run)).at }).toEqual({ action, at: 310 });
        }
        // The order the bundle keeps: a rank below the lowest; the rest by name.
        api.acts['admin:add_rank'] = () => ({ id: 501 });
        api.acts['admin:add_certification'] = () => ({ id: 502 });
        await press(() => h.members.addRank({ name: 'A new rank' }), 70);
        await press(() => h.members.addCertification({ name: 'Astrogation' }), 70);
        expect(h.members.ranks.map((x) => [x.name, x.sortOrder])).toEqual([['Crew', 10], ['A new rank', 20]]);
        expect(h.members.certifications.map((x) => x.name)).toEqual(['Astrogation', 'Pilot']);
    });

    it('a refused add shows the server\'s words and draws no row; main is re-read', async () => {
        api.acts['admin:add_certification'] = () => { throw new Error('The certificate was not added.'); };
        watch = (v) => v.members.certifications.length;
        const r = await press(() => h.members.addCertification({ name: 'Astrogation' }));
        expect(r.error).toBe('The certificate was not added.');
        // Every frame drawn held the one row.
        expect(frames.filter((f) => f !== 1)).toEqual([]);
        expect(h.members.certifications).toHaveLength(1);
        expect(mains()).toHaveLength(1);
    });

    it('updates and deletes land what was sent, and nothing a member\'s bundle may not carry', async () => {
        api.main = () => ({});
        await press(() => h.members.updateUnit({ id: 3, name: 'Alpha II', children: [{ id: 99 }] }), 70);
        expect(h.members.units).toEqual([{ id: 3, name: 'Alpha II', sortOrder: 0 }]);
        await press(() => h.members.updateUnitDetails(3, { motto: 'Onward' }), 70);
        expect(h.members.units[0]).toMatchObject({ name: 'Alpha II', motto: 'Onward' });
        await press(() => h.members.updateRank({ id: 1, name: 'Crew', iconUrl: 'x', sortOrder: 30, abbreviation: 'CRW' }), 70);
        expect(h.members.ranks).toEqual([{ id: 1, name: 'Crew', iconUrl: 'x', sortOrder: 30 }]);
        await press(() => h.members.updateRole({ id: 4, name: 'Admin', description: 'Runs it', permissions: ['admin:access'] }), 70);
        expect(h.members.roles).toEqual([{ id: 4, name: 'Admin', is_system: true, description: 'Runs it' }]);
        await press(() => h.members.updateSpecializationTag({ id: 21, name: 'Surgeon', description: null }), 70);
        expect(h.members.specializationTags).toMatchObject([{ id: 21, name: 'Surgeon' }]);
        await press(() => h.members.updateCertification({ id: 11, name: 'Pilot II', description: null, icon: null, imageUrl: null }), 70);
        expect(h.members.certifications).toMatchObject([{ id: 11, name: 'Pilot II', refreshMonths: 6 }]);
        await press(() => h.members.updateCertification({ id: 11, name: 'Pilot II', refreshMonths: 12 }), 70);
        expect(h.members.certifications[0].refreshMonths).toBe(12);
        // A commendation's value and ribbon never reach the catalogue every member reads.
        await press(() => h.members.updateCommendation({ id: 31, name: 'Star', reputationValue: 50, ribbon: 'gold' }), 70);
        api.acts['admin:add_commendation'] = () => ({ id: 32 });
        await press(() => h.members.addCommendation({ name: 'Valour', reputationValue: 90, ribbon: 'gold' }), 70);
        expect(h.members.commendations.map((c) => c.name)).toEqual(['Star', 'Valour']);
        expect(JSON.stringify(h.members.commendations)).not.toMatch(/reputationValue|ribbon|gold/);
        await press(() => h.config.updateServiceType({ id: 41, name: 'Medevac', icon: 'a', color: 'b', isActive: false }), 70);
        expect(h.config.serviceTypes).toMatchObject([{ id: 41, name: 'Medevac', isActive: false }]);

        const deletes: Array<[() => Promise<unknown>, () => unknown[]]> = [
            [() => h.members.deleteUnit(3), () => h.members.units],
            [() => h.members.deleteRank(1), () => h.members.ranks],
            [() => h.members.deleteRole(4), () => h.members.roles],
            [() => h.members.deleteSpecializationTag(21), () => h.members.specializationTags],
            [() => h.members.deleteCertification(11), () => h.members.certifications],
            [() => h.members.deleteCommendation(31), () => h.members.commendations.filter((c) => c.id === 31)],
            [() => h.config.deleteServiceType(41), () => h.config.serviceTypes],
        ];
        for (const [run, list] of deletes) {
            expect(list().length).toBe(1);
            const r = await press(run, 70);
            expect({ at: r.at, left: list().length }).toEqual({ at: 60, left: 0 });
        }
    });

    it('nothing is painted before the answer, and a refused update or delete leaves the row as it was', async () => {
        api.acts['admin:update_unit'] = () => { throw new Error('That unit is gone.'); };
        api.acts['admin:delete_unit'] = () => { throw new Error('Blocked. Alpha: 2 people sit in it.'); };
        api.acts['admin:delete_rank'] = () => { throw new Error('Blocked.'); };
        watch = (v) => JSON.stringify([v.members.units, v.members.ranks]);
        const before = JSON.stringify([h.members.units, h.members.ranks]);
        expect((await press(() => h.members.updateUnit({ id: 3, name: 'Nope' }))).error).toBe('That unit is gone.');
        expect((await press(() => h.members.deleteUnit(3))).error).toBe('Blocked. Alpha: 2 people sit in it.');
        expect((await press(() => h.members.deleteRank(1))).error).toBe('Blocked.');
        // Every frame drawn held the rows as they were.
        expect(frames.filter((f) => f !== before)).toEqual([]);
        expect(JSON.stringify([h.members.units, h.members.ranks])).toBe(before);
        expect(mains()).toHaveLength(1);
    });

    it('a permission set\'s save answers its version at the answer; its holders hear the bulk user_update as before', async () => {
        api.acts['admin:update_role_permissions'] = () => ({ affectedCount: 3, baseVersion: 'v2' });
        const r = await press(() => h.members.updateRolePermissions(4, ['admin:access'], 'v1'), 70);
        expect({ at: r.at, value: r.value }).toEqual({ at: 60, value: { affectedCount: 3, baseVersion: 'v2' } });
    });
});
