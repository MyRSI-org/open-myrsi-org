import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, act, cleanup, fireEvent } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// An act paints, then settles on one row (the REAL providers over a counting API)
// =============================================================================
// Asserted by request, never by a count alone.
//   - a self save (home layout, preferences, name, specialisations, the RSI handle's start and cancel) is its write and ONE
//     read of the member's own record: the session and the roster's row from that read, never the boot bundle. A record that
//     cannot be read back keeps what was saved (or, where the server makes the value, reads the boot);
//   - a role sync and a verified handle KEEP the boot: they can promote, or claim requests, with no user_update;
//   - the door (readEntityNow): starts when called whatever a signal just read, lands through the slice's own rule, rejects on
//     a failed read, and an older read of the row never lands over a newer one;
//   - an act on an operation whose own page is open reads its row; anywhere else the list; a failed row read is the list;
//   - of two reads that cover a row the one that STARTED later stands, by id or a whole list (review fixes): a list, a boot or a
//     already out when an act settles never puts its row back, and an older row read never lands over a newer list;
//   - (verify fixes) a role raised with no signal and learnt by a save reads the boot; a boot overtaken by a newer one lands
//     nothing; the list that follows the acts is never starved; a paint stands through every read begun before its answer;
//   - (second verify fixes) the role is asked about though a signal's read overtook the save's own; a note never stands twice
//     and never leaves while an act on its request is answered; an older list never lands over a newer boot, nor its counts.

const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));
vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), rt));

const api = vi.hoisted(() => ({
    calls: [] as Array<{ t: number; n: string }>,
    boot: {} as Record<string, unknown>,
    subsets: {} as Record<string, unknown>,
    self: {} as Record<string, unknown>,
    rows: {} as Record<string, unknown>,
    /** The next answers of one read, in the order they are asked for; none left: 90 ms and the row held. */
    next: {} as Record<string, Array<{ ms: number; fail?: boolean; value?: unknown }>>,
    answers: {} as Record<string, unknown>,
    emits: {} as Record<string, Array<[string, unknown]>>,
    /** What the server writes when an act is sent: run between the request and its answer. */
    onWrite: null as null | ((action: string, payload: Record<string, unknown>) => void),
    fire: null as null | ((ev: string, p: unknown) => void),
}));
vi.mock('../services/apiService', () => {
    const rec = (n: string) => { api.calls.push({ t: Date.now(), n }); };
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const byId = async (name: string, id: unknown, held: unknown) => {
        rec(`${name}:${String(id)}`);
        const plan = api.next[name]?.shift() ?? { ms: 90 };
        await wait(plan.ms);
        if (plan.fail) throw new Error(`${name} failed`);
        return 'value' in plan ? plan.value : held;
    };
    const base: Record<string, unknown> = {
        rpc: async (action: string, payload: Record<string, unknown>) => {
            rec('RPC ' + action);
            await wait(50);
            api.onWrite?.(action, payload);
            for (const [ev, p] of api.emits[action] ?? []) api.fire?.(ev, p);
            await wait(10);
            return { data: api.answers[action] ?? {} };
        },
        // A list answers with what the server held when it was asked, however long it takes.
        getStateSubset: async (s: string) => {
            rec(s);
            const held = structuredClone(api.subsets[s] ?? {});
            const plan = api.next[s]?.shift();
            await wait(plan?.ms ?? (s === 'main' ? 250 : 90));
            if (plan?.fail) throw new Error(s + ' failed');
            return held;
        },
        getInitialState: async () => { rec('INITIAL-STATE'); const held = structuredClone(api.boot); await wait(400); return held; },
        getUserDetail: async (id: number) => byId('user_detail', id, id === 5 ? { ...api.self } : { id, name: 'M' + id }),
        getServiceRequest: async (id: string) => byId('request_detail', id, api.rows[id] ?? null),
        getOperation: async (id: string) => byId('operation_detail', id, api.rows[id] ?? null),
        liveHeaders: () => ({}),
    };
    return {
        default: new Proxy(base, {
            get(t, p: string) {
                if (p === 'then' || typeof p === 'symbol') return undefined;
                if (p in t) return t[p];
                t[p] = /^get/.test(p) ? async () => ({}) : () => () => undefined;
                return t[p];
            },
        }),
    };
});
window.matchMedia = window.matchMedia ?? ((() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never);

const { UIProvider } = await import('../contexts/UIContext');
const { DataCoreProvider, useDataCore } = await import('../contexts/DataCoreContext');
const { MembersProvider, useMembers } = await import('../contexts/MembersContext');
const { ConfigProvider } = await import('../contexts/ConfigContext');
const { OperationsProvider, useOperations } = await import('../contexts/OperationsContext');
const { IntelProvider } = await import('../contexts/IntelContext');
const { HRProvider, useHR } = await import('../contexts/HRContext');
const { WarehouseProvider } = await import('../contexts/WarehouseContext');
const { FleetProvider } = await import('../contexts/FleetContext');
const { GovernmentProvider } = await import('../contexts/GovernmentContext');
const { RequestsProvider, useRequests } = await import('../contexts/RequestsContext');
const { AnnouncementsProvider } = await import('../contexts/AnnouncementsContext');
const { FinancesProvider } = await import('../contexts/FinancesContext');
const { QuartermasterProvider } = await import('../contexts/QuartermasterContext');
const { DataProvider, useData } = await import('../contexts/DataContext');
const { AuthProvider, useAuth } = await import('../contexts/AuthContext');
const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
const { holdOperationPage } = await import('../lib/operations/openPage');
const ClientThreadView = (await import('../components/views/client/ClientThreadView')).default;
vi.mock('../contexts/PersistentNotificationsContext', async (orig) => ({ ...(await orig() as object), usePersistentNotifications: () => ({ notifications: [], refresh: () => undefined }) }));
const ServiceRequestDetailView = (await import('../components/views/operations/ServiceRequestDetailView')).default;
const { REQUEST_TABS } = await import('../lib/requestStates');
const NotificationListener = (await import('../components/utility/NotificationListener')).default;
const { useToasts } = await import('../contexts/NotificationContext');

function useHandle() {
    return { core: useDataCore(), members: useMembers(), ops: useOperations(), reqs: useRequests(), hr: useHR(), data: useData(), auth: useAuth() };
}
let h: ReturnType<typeof useHandle>;
const Probe: React.FC = () => {
    const v = useHandle();
    React.useLayoutEffect(() => { h = v; });
    return null;
};
/** A screen over the real providers: what `draw` gives, drawn again whenever they change. */
const slot: { draw: null | (() => React.ReactElement | null); redraw: () => void } = { draw: null, redraw: () => undefined };
const Slot: React.FC = () => {
    const [, again] = React.useReducer((n: number) => n + 1, 0);
    useHandle();
    React.useLayoutEffect(() => { slot.redraw = again; }, []);
    return slot.draw ? slot.draw() : null;
};
const WRAP = [UIProvider, DataCoreProvider, MembersProvider, ConfigProvider, OperationsProvider, IntelProvider, HRProvider, WarehouseProvider, FleetProvider, GovernmentProvider, RequestsProvider, AnnouncementsProvider, FinancesProvider, QuartermasterProvider, DataProvider, AuthProvider, ChipLinksProvider] as unknown as Array<React.FC<{ children: React.ReactNode }>>;
const Tree = () => WRAP.reduceRight<React.ReactElement>((kids, P) => <P>{kids}</P>, <><Probe /><Slot /></>);

const ORG = '11111111-1111-4111-8111-111111111111';
const OP = '00000000-0000-4000-8000-00000000000a';
const STAFF = ['admin:access', 'operations:view', 'operations:manage', 'request:dispatch', 'request:triage', 'user:toggle_duty'];
const member = (id: number, over: Record<string, unknown> = {}) => ({
    id, discordId: '', name: 'M' + id, displayName: null, discordName: 'M' + id, avatarUrl: '', rsiHandle: 'm' + id, role: 'Member', roleId: 4, reputation: 0,
    isDuty: false, permissions: [...STAFF], createdAt: '', timezone: 'UTC', dateFormat: null, homeLayout: null, rsiHandlePending: null, rsiVerificationCode: null, positions: [], ...over,
});
const settle = async (ms: number) => { for (let i = 0; i < ms / 10; i++) await act(async () => { await vi.advanceTimersByTimeAsync(10); }); };
const names = () => api.calls.map((c) => c.n);

async function boot(over: Record<string, unknown> = {}) {
    rt.channels = [];
    api.calls = [];
    api.next = {};
    api.rows = {};
    api.emits = {};
    api.onWrite = null;
    api.answers = {};
    api.subsets = {};
    slot.draw = null;
    api.self = member(5);
    api.boot = { currentUser: member(5), organizationId: ORG, orgMeta: { features: {}, clientRoleId: 1 }, users: [member(5), member(6)], requests: [], operations: [], operationTemplates: [], ...over };
    vi.useFakeTimers({ shouldAdvanceTime: false });
    render(<Tree />);
    await settle(1_000);
    if ((rt.channels as Array<{ name?: string }>).every((c) => c.name !== 'live')) await act(async () => { await h.core.notifyDbConnected(ORG); });
    const live = (rt.channels as Array<{ name?: string; handlers: Map<string, (e: unknown) => void> }>).filter((c) => c.name === 'live').at(-1);
    api.fire = (ev, p) => live?.handlers.get(ev)?.({ payload: p });
    await settle(15_000);
    api.calls = [];
}
/** An act, with when it resolved from the press and every request it made until everything is quiet. */
async function run(fn: () => Promise<unknown>, quiet = 3_000): Promise<{ done: number; error: unknown; reads: string[] }> {
    api.calls = [];
    const t0 = Date.now();
    const out = { done: -1, error: null as unknown };
    await act(async () => { fn().then(() => { out.done = Date.now() - t0; }, (e: unknown) => { out.done = Date.now() - t0; out.error = e; }); });
    await settle(quiet);
    return { ...out, reads: names() };
}
afterEach(() => { vi.useRealTimers(); cleanup(); });
vi.setConfig({ testTimeout: timeBudget(30_000) });

const LAYOUT = { v: 1 as const, widgets: [{ key: 'next_op' as never, size: 'S' as never }] };

describe('a self save settles on the member\'s own record', () => {
    const SAVES: Array<[string, string, () => Promise<unknown>, Record<string, unknown>]> = [
        ['home layout', 'user:update_home_layout', () => h.auth.updateHomeLayout(LAYOUT), { homeLayout: LAYOUT }],
        ['preferences', 'user:update_preferences', () => h.auth.updateUserPreferences({ timezone: 'Asia/Tokyo' }), { timezone: 'Asia/Tokyo' }],
        ['display name', 'user:update_display_name', () => h.auth.updateDisplayName('Magpie'), { displayName: 'Magpie', name: 'Magpie' }],
        ['specialisations', 'user:update_specializations', () => h.auth.updateUserSpecializations([3]), { specializations: [{ id: 3, name: 'Medic' }] }],
        ['an RSI handle begun', 'user:initiate_rsi_update', () => h.auth.initiateRsiHandleUpdate('MiraV'), { rsiHandlePending: 'MiraV', rsiVerificationCode: 'JIM-1' }],
    ];
    it.each(SAVES)('%s: its write and one user_detail, never the boot; the session and the roster row hold what the server holds', async (_name, action, save, saved) => {
        await boot();
        api.self = member(5, saved);
        const r = await run(save);
        expect(r.reads).toEqual(['RPC ' + action, 'user_detail:5']);
        expect(r.done).toBeLessThan(200);
        expect(h.auth.currentUser).toMatchObject(saved);
        expect(h.members.allUsers.find((u) => u.id === 5)).toMatchObject(saved);
        expect(h.members.allUsers).toHaveLength(2);
    });

    it('cancelling the handle change clears it: what the server cleared is not kept from before', async () => {
        await boot({ currentUser: member(5, { rsiHandlePending: 'MiraV', rsiVerificationCode: 'JIM-1' }) });
        expect(h.auth.currentUser?.rsiHandlePending).toBe('MiraV');
        const r = await run(() => h.auth.cancelRsiHandleUpdate(5));
        expect(r.reads).toEqual(['RPC user:cancel_rsi_update', 'user_detail:5']);
        expect(h.auth.currentUser?.rsiHandlePending).toBeNull();
    });

    it('a Client, who is sent no roster, gets their record and no roster', async () => {
        await boot({ currentUser: member(5, { role: 'Client', roleId: 1, permissions: ['request:create'] }), users: undefined });
        expect(h.members.allUsers).toEqual([]);
        api.self = member(5, { role: 'Client', roleId: 1, permissions: ['request:create'], timezone: 'Asia/Tokyo' });
        const r = await run(() => h.auth.updateUserPreferences({ timezone: 'Asia/Tokyo' }));
        expect(r.reads).toEqual(['RPC user:update_preferences', 'user_detail:5']);
        expect(h.auth.currentUser?.timezone).toBe('Asia/Tokyo');
        expect(h.members.allUsers).toEqual([]);
    });

    it('a record that cannot be read back keeps what was saved on screen', async () => {
        await boot();
        for (const [save, saved] of [
            [() => h.auth.updateHomeLayout(LAYOUT), { homeLayout: LAYOUT }],
            [() => h.auth.updateDisplayName('Magpie'), { displayName: 'Magpie', name: 'Magpie' }],
            [() => h.auth.updateUserPreferences({ timezone: 'Asia/Tokyo' }), { timezone: 'Asia/Tokyo' }],
        ] as Array<[() => Promise<unknown>, Record<string, unknown>]>) {
            api.next.user_detail = [{ ms: 90, fail: true }];
            const r = await run(save);
            expect(r.error).toBeNull();
            expect(r.reads).not.toContain('INITIAL-STATE');
            expect(h.auth.currentUser).toMatchObject(saved);
        }
    });

    it('a handle begun whose record cannot be read back reads the boot: the code is never guessed', async () => {
        await boot();
        api.next.user_detail = [{ ms: 90, fail: true }];
        api.boot = { ...api.boot, currentUser: member(5, { rsiHandlePending: 'MiraV', rsiVerificationCode: 'JIM-1' }) };
        const r = await run(() => h.auth.initiateRsiHandleUpdate('MiraV'));
        expect(r.reads).toContain('INITIAL-STATE');
        expect(h.auth.currentUser?.rsiHandlePending).toBe('MiraV');
    });

    it('two saves overlapping: the earlier save\'s slow read never puts the later one back', async () => {
        await boot();
        api.next.user_detail = [
            { ms: 600, value: member(5, { displayName: 'Magpie', name: 'Magpie', timezone: 'UTC' }) },
            { ms: 90, value: member(5, { displayName: 'Magpie', name: 'Magpie', timezone: 'Asia/Tokyo' }) },
        ];
        await act(async () => { void h.auth.updateDisplayName('Magpie'); });
        await settle(100);
        await act(async () => { void h.auth.updateUserPreferences({ timezone: 'Asia/Tokyo' }); });
        await settle(2_000);
        expect(h.auth.currentUser?.timezone).toBe('Asia/Tokyo');
        expect(h.members.allUsers.find((u) => u.id === 5)).toMatchObject({ timezone: 'Asia/Tokyo' });
    });

    it('a refused save rejects with the server\'s words and reads nothing', async () => {
        await boot();
        const { default: service } = await import('../services/apiService');
        const spy = vi.spyOn(service, 'rpc').mockImplementationOnce(async () => { api.calls.push({ t: Date.now(), n: 'RPC refused' }); throw new Error('Display name must be 32 characters or fewer.'); });
        const r = await run(() => h.auth.updateDisplayName('x'.repeat(40)));
        spy.mockRestore();
        expect(r.error).toMatchObject({ message: 'Display name must be 32 characters or fewer.' });
        expect(r.reads).toEqual(['RPC refused']);
    });
});

describe('an act that can move a role keeps the boot', () => {
    const PROMOTED = {
        currentUser: member(5, { role: 'Dispatcher', roleId: 7 }),
        users: [member(5, { role: 'Dispatcher', roleId: 7 }), member(6)],
        requests: [{ id: 'SR-9', status: 'Submitted', clientId: 8 }],
        operations: [{ id: OP, name: 'OP KESTREL', status: 'Scheduled', participants: [], log: [] }],
        operationTemplates: [],
        hr: { applicants: [{ id: 'a-1' }], interviews: [], jobs: [], templates: [], transfers: [], positions: [] },
    };
    it.each<[string, () => Promise<unknown>, string]>([
        ['sync_roles', () => h.auth.syncCurrentUserRoles(), 'user:sync_roles'],
        ['verify_rsi_update', () => h.auth.verifyRsiHandleUpdate(), 'user:verify_rsi_update'],
    ])('%s: one boot, and after a promotion every slice is the new role\'s', async (_name, go, action) => {
        await boot({ currentUser: member(5, { role: 'Client', roleId: 1, permissions: ['request:create'] }), users: undefined });
        expect(h.reqs.hydratedServiceRequests).toEqual([]);
        api.boot = { ...api.boot, ...PROMOTED };
        const r = await run(go);
        expect(r.reads.slice(0, 2)).toEqual(['RPC ' + action, 'INITIAL-STATE']);
        expect(r.reads.filter((n) => n === 'INITIAL-STATE')).toHaveLength(1);
        expect(r.done).toBeGreaterThanOrEqual(460);
        expect(h.auth.currentUser?.roleId).toBe(7);
        expect(h.reqs.hydratedServiceRequests.map((q) => q.id)).toEqual(['SR-9']);
        expect(h.ops.operations.map((o) => o.id)).toEqual([OP]);
        expect(h.hr.hrApplicants.map((a) => a.id)).toEqual(['a-1']);
    });
});

describe('the door (readEntityNow)', () => {
    const row = (status: string) => ({ id: 'SR-1', status, clientId: 8, updatedAt: '2026-11-24T08:00:00.000Z' });

    it('reads when called, whatever a signal just read: an act never settles on its own signal\'s patch', async () => {
        await boot({ requests: [row('Accepted')] });
        api.rows['SR-1'] = row('In-Progress');
        api.emits['request:start'] = [['request_update', { requestId: 'SR-1', status: 'In-Progress' }]];
        const r = await run(() => h.reqs.startMission('SR-1'));
        // The signal's read, 10 ms ahead of the answer; the act's own; and the list, once, after the window.
        expect(r.reads).toEqual(['RPC request:start', 'request_detail:SR-1', 'request_detail:SR-1', 'requests']);
        expect(r.done).toBe(150);
    });

    it('an older read of the row never lands over a newer one', async () => {
        await boot({ requests: [row('Accepted')] });
        api.next.request_detail = [{ ms: 500, value: row('Accepted') }, { ms: 90, value: row('In-Progress') }];
        await act(async () => { api.fire?.('request_update', { requestId: 'SR-1' }); });
        await settle(50);
        await act(async () => { await Promise.all([h.data.readEntityNow('requests', 'SR-1'), vi.advanceTimersByTimeAsync(120)]); });
        expect(h.reqs.hydratedServiceRequests[0]?.status).toBe('In-Progress');
        await settle(1_000);
        expect(h.reqs.hydratedServiceRequests[0]?.status).toBe('In-Progress');
    });

    it('a delete that lands while the read of an act is in flight is honoured: the row is not put back', async () => {
        await boot({ requests: [row('Accepted')] });
        api.next.request_detail = [{ ms: 500, value: row('In-Progress') }, { ms: 50, value: null }];
        let landed: unknown = 'unset';
        await act(async () => { void h.data.readEntityNow('requests', 'SR-1').then((v: unknown) => { landed = v; }); });
        await settle(50);
        await act(async () => { api.fire?.('request_delete', { requestId: 'SR-1' }); });
        await settle(1_000);
        expect(landed).not.toBe('unset');
        expect(h.reqs.hydratedServiceRequests).toEqual([]);
    });

    it('rejects when the read failed, removes a row the viewer no longer reads, and refuses a subset with no by-id read', async () => {
        await boot({ requests: [row('Accepted')] });
        api.next.request_detail = [{ ms: 10, fail: true }];
        let failed: unknown;
        await act(async () => { const p = h.data.readEntityNow('requests', 'SR-1').catch((e: unknown) => { failed = e; }); await vi.advanceTimersByTimeAsync(50); await p; });
        expect(failed).toBeInstanceOf(Error);
        expect(h.reqs.hydratedServiceRequests).toHaveLength(1);
        api.next.request_detail = [{ ms: 10, value: null }];
        let gone: unknown = 'unset';
        await act(async () => { const p = h.data.readEntityNow('requests', 'SR-1').then((v: unknown) => { gone = v; }); await vi.advanceTimersByTimeAsync(50); await p; });
        expect(gone).toBeNull();
        expect(h.reqs.hydratedServiceRequests).toEqual([]);
        await expect(h.data.readEntityNow('settings', 'x')).rejects.toThrow('settings');
    });
});

describe('an act on an operation settles on its row while its own page is open', () => {
    const op = (over: Record<string, unknown> = {}) => ({ id: OP, name: 'OP KESTREL', status: 'Active', participants: [], log: [], updatedAt: '2026-11-24T08:00:00.000Z', ...over });

    it('the page open: the row by its id, never the list; closed again: the list', async () => {
        await boot({ operations: [op()] });
        api.rows[OP] = op({ name: 'OP KESTREL II' });
        api.subsets.operations = { operations: [op({ name: 'OP KESTREL III' })], operationTemplates: [] };
        const release = holdOperationPage(OP);
        const open = await run(() => h.ops.addOperationTimelineEntry(OP, 'Contact'));
        expect(open.reads).toEqual(['RPC operation:timeline_add', 'operation_detail:' + OP]);
        expect(h.ops.operations[0]?.name).toBe('OP KESTREL II');
        release();
        const closed = await run(() => h.ops.addOperationTimelineEntry(OP, 'Contact'));
        expect(closed.reads).toEqual(['RPC operation:timeline_add', 'operations']);
        expect(h.ops.operations[0]?.name).toBe('OP KESTREL III');
    });

    it('a save that waited for the list waits for its row; a row read that failed is the list', async () => {
        await boot({ operations: [op()] });
        api.rows[OP] = op({ name: 'OP KESTREL II' });
        api.subsets.operations = { operations: [op({ name: 'OP KESTREL III' })], operationTemplates: [] };
        const release = holdOperationPage(OP);
        const saved = await run(() => h.ops.updateOperationDetails(OP, { name: 'OP KESTREL II' }));
        expect(saved.reads).toEqual(['RPC operation:update', 'operation_detail:' + OP]);
        expect(saved.done).toBe(150);
        api.next.operation_detail = [{ ms: 90, fail: true }];
        const failed = await run(() => h.ops.claimSeat(OP, 3));
        expect(failed.reads).toEqual(['RPC operation:claim_seat', 'operation_detail:' + OP, 'operations']);
        expect(h.ops.operations[0]?.name).toBe('OP KESTREL III');
        release();
    });

    it('what moves more than the row keeps the list: a series edit, a delete, a template', async () => {
        await boot({ operations: [op()] });
        const release = holdOperationPage(OP);
        expect((await run(() => h.ops.updateSeries(OP, 1, {}))).reads).toEqual(['RPC operation:update_series', 'operations']);
        expect((await run(() => h.ops.importOperationTemplate({ name: 't', payload: {} as never }))).reads).toEqual(['RPC operation:template:import', 'operations']);
        expect((await run(() => h.ops.deleteOperation(OP))).reads).toEqual(['RPC operation:delete', 'operations']);
        release();
    });

    it('an answer a screen sends itself reads its row, page open or not', async () => {
        await boot({ operations: [op()] });
        api.rows[OP] = op({ name: 'OP KESTREL II' });
        const r = await run(() => h.ops.readOperationNow(OP));
        expect(r.reads).toEqual(['operation_detail:' + OP]);
    });
});

describe('a deleted request', () => {
    it('reads the list, never the boot', async () => {
        await boot({ requests: [{ id: 'SR-1', status: 'Submitted' }] });
        api.subsets.requests = { requests: [] };
        const r = await run(() => h.reqs.deleteRequest('SR-1'));
        expect(r.reads).toEqual(['RPC request:delete', 'requests']);
    });
});

// ── Verify fixes ───────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('a role raised with no signal, learnt by a save', () => {
    const MEMBER = ['request:create', 'operations:view'];
    const promote = () => {
        const promoted = member(5, { role: 'Dispatcher', roleId: 7, timezone: 'Asia/Tokyo' });
        api.self = promoted;
        api.boot = {
            ...api.boot, currentUser: promoted, users: [promoted, member(6)], requests: [{ id: 'SR-9', status: 'Submitted' }],
            operations: [{ id: OP, name: 'OP KESTREL', status: 'Scheduled', participants: [], log: [] }],
            hr: { applicants: [{ id: 'a-1' }], interviews: [], jobs: [], templates: [], transfers: [], positions: [] },
        };
    };
    const slices = () => [h.reqs.hydratedServiceRequests.length, h.ops.operations.length, h.hr.hrApplicants.length, h.members.allUsers.length];
    const save = () => h.auth.updateUserPreferences({ timezone: 'Asia/Tokyo' });

    it.each<[string, Record<string, unknown>]>([
        ['a Member made Dispatcher', { currentUser: member(5, { permissions: MEMBER }), users: [member(5, { permissions: MEMBER }), member(6)] }],
        ['a Client made Dispatcher', { currentUser: member(5, { role: 'Client', roleId: 1, permissions: ['request:create'] }), users: undefined }],
    ])('%s: the record, then one boot; every slice is the new role\'s; the next save reads its record alone', async (_name, over) => {
        await boot(over);
        promote();
        const r = await run(save, 10_000);
        expect(r.reads).toEqual(['RPC user:update_preferences', 'user_detail:5', 'INITIAL-STATE']);
        // The save resolves with the new role's slices on screen (60 the write, 90 the record, 400 the boot).
        expect(r.done).toBe(550);
        expect(h.auth.currentUser).toMatchObject({ roleId: 7, timezone: 'Asia/Tokyo' });
        expect(slices()).toEqual([1, 1, 1, 2]);
        expect((await run(save)).reads).toEqual(['RPC user:update_preferences', 'user_detail:5']);
    });

    // A record read back as nothing is not the end of it. The record the session holds already has a role the last boot that
    // landed was not for (its boot failed), so the null answer reads the boot, once.
    it('a record read back as nothing, its role moved since the last boot that landed: the boot is read once', async () => {
        await boot({ currentUser: member(5, { role: 'Client', roleId: 1, permissions: ['request:create'] }), users: undefined });
        promote();
        const good = api.boot;
        // The first save's record lands the new role; the boot it asks for cannot be read (it will not clone), so none lands.
        api.boot = { ...good, unreadable: () => undefined };
        const first = await run(save, 10_000);
        expect(first.reads).toEqual(['RPC user:update_preferences', 'user_detail:5', 'INITIAL-STATE']);
        expect(h.auth.currentUser?.roleId).toBe(7);
        api.boot = good;
        api.next.user_detail = [{ ms: 90, value: null }];
        const r = await run(save, 10_000);
        expect(r.reads).toEqual(['RPC user:update_preferences', 'user_detail:5', 'INITIAL-STATE']);
        expect(slices()).toEqual([1, 1, 1, 2]);
    });

    it('another role, or the same with another permission, is another reading; the same permissions in another order are not', async () => {
        await boot();
        api.self = member(5, { permissions: [...STAFF].reverse() });
        expect((await run(save)).reads).toEqual(['RPC user:update_preferences', 'user_detail:5']);
        api.self = member(5, { roleId: 9 });
        api.boot = { ...api.boot, currentUser: api.self, users: [api.self, member(6)] };
        expect((await run(save)).reads).toEqual(['RPC user:update_preferences', 'user_detail:5', 'INITIAL-STATE']);
        api.self = member(5, { permissions: [...STAFF, 'hr:view'] });
        api.boot = { ...api.boot, currentUser: api.self, users: [api.self, member(6)] };
        expect((await run(save)).reads).toEqual(['RPC user:update_preferences', 'user_detail:5', 'INITIAL-STATE']);
        api.self = member(5);
        api.boot = { ...api.boot, currentUser: api.self, users: [api.self, member(6)] };
        expect((await run(save)).reads).toEqual(['RPC user:update_preferences', 'user_detail:5', 'INITIAL-STATE']);
    });

    // The signal's own read asks the role, as a save's does; the boot is read then, and the save after it reads none.
    it('a role a signal told the tab of reads the boot at once; the save after it reads its record alone', async () => {
        await boot({ currentUser: member(5, { permissions: MEMBER }), users: [member(5, { permissions: MEMBER }), member(6)] });
        promote();
        api.calls = [];
        await act(async () => { api.fire?.('user_update', { userId: 5 }); });
        await settle(3_000);
        // The record's read (the session's and the roster's row), then the one boot.
        expect(names().filter((n) => n !== 'user_detail:5')).toEqual(['INITIAL-STATE']);
        expect(names().at(-1)).toBe('INITIAL-STATE');
        expect(h.auth.currentUser?.roleId).toBe(7);
        expect(slices()).toEqual([1, 1, 1, 2]);
        expect((await run(save)).reads).toEqual(['RPC user:update_preferences', 'user_detail:5']);
    });

    it('a Client made a member by a signal: the staff slices are asked; a signal that moves no role asks nothing more', async () => {
        await boot({ currentUser: member(5, { role: 'Client', roleId: 1, permissions: ['request:create'] }), users: undefined });
        api.self = member(5, { role: 'Client', roleId: 1, permissions: ['request:create'] });
        api.calls = [];
        await act(async () => { api.fire?.('user_update', { userId: 5 }); });
        await settle(3_000);
        expect(names()).toContain('user_detail:5');
        expect(names().filter((n) => n !== 'user_detail:5')).toEqual([]);
        promote();
        api.calls = [];
        await act(async () => { api.fire?.('user_update', { userId: 5 }); });
        await settle(3_000);
        expect(names().filter((n) => n !== 'user_detail:5')).toEqual(['INITIAL-STATE']);
        expect(h.auth.currentUser).toMatchObject({ roleId: 7 });
        expect(slices()).toEqual([1, 1, 1, 2]);
    });

    it('a save whose own read fails after a signal landed a new role (its boot not read) reads the boot', async () => {
        await boot({ currentUser: member(5, { permissions: MEMBER }), users: [member(5, { permissions: MEMBER }), member(6)] });
        promote();
        const { default: service } = await import('../services/apiService');
        const spy = vi.spyOn(service, 'getInitialState').mockImplementationOnce(async () => { throw new Error('offline'); });
        await act(async () => { api.fire?.('user_update', { userId: 5 }); });
        await settle(3_000);
        spy.mockRestore();
        expect(h.auth.currentUser?.roleId).toBe(7);
        expect(slices()[0]).toBe(0);
        api.next.user_detail = [{ ms: 90, fail: true }];
        const r = await run(save);
        expect(r.reads).toEqual(['RPC user:update_preferences', 'user_detail:5', 'INITIAL-STATE']);
        expect(slices()).toEqual([1, 1, 1, 2]);
        // The same save over a role the boot already holds asks no boot when its read fails.
        api.next.user_detail = [{ ms: 90, fail: true }];
        expect((await run(save)).reads).toEqual(['RPC user:update_preferences', 'user_detail:5']);
    });

    // Asked of the record that landed, whoever read it: a signal's read overtaking the save's own is no reason to skip the boot.
    it.each<[string, Record<string, unknown>, unknown, string[]]>([
        ['a Member, their own signal', { currentUser: member(5, { permissions: MEMBER }), users: [member(5, { permissions: MEMBER }), member(6)] }, { userId: 5 }, []],
        ['a Member, a bulk signal', { currentUser: member(5, { permissions: MEMBER }), users: [member(5, { permissions: MEMBER }), member(6)] }, { bulk: true, count: 2 }, ['main']],
        ['a Client', { currentUser: member(5, { role: 'Client', roleId: 1, permissions: ['request:create'] }), users: undefined }, { userId: 5 }, []],
    ])('a signal\'s read that overtakes the save\'s own is asked the same: %s', async (_name, over, signal, also) => {
        for (const own of [90, 400]) {
            await boot(over);
            promote();
            api.next.user_detail = [{ ms: own }, { ms: 90 }, { ms: 90 }];
            api.calls = [];
            await act(async () => { void save(); });
            await settle(90);
            await act(async () => { api.fire?.('user_update', signal); });
            await settle(20_000);
            expect(names().filter((n) => n === 'INITIAL-STATE')).toHaveLength(1);
            expect(names().filter((n) => n !== 'INITIAL-STATE' && n !== 'user_detail:5')).toEqual(['RPC user:update_preferences', ...also]);
            expect(h.auth.currentUser).toMatchObject({ roleId: 7, timezone: 'Asia/Tokyo' });
            expect(slices()).toEqual([1, 1, 1, 2]);
            cleanup();
            vi.useRealTimers();
        }
    });

    it('the record asked about is the one that landed, not an own record read before the promotion', async () => {
        await boot({ currentUser: member(5, { permissions: MEMBER }), users: [member(5, { permissions: MEMBER }), member(6)] });
        const before = member(5, { permissions: MEMBER, timezone: 'Asia/Tokyo' });
        promote();
        api.next.user_detail = [{ ms: 400, value: before }, { ms: 90 }, { ms: 90 }];
        await act(async () => { void save(); });
        await settle(90);
        await act(async () => { api.fire?.('user_update', { userId: 5 }); });
        await settle(10_000);
        expect(names().filter((n) => n === 'INITIAL-STATE')).toHaveLength(1);
        expect(h.auth.currentUser?.roleId).toBe(7);
        expect(slices()).toEqual([1, 1, 1, 2]);
    });

    it('a save overtaken by a signal\'s read of the same role reads no boot', async () => {
        await boot();
        api.onWrite = (a) => { if (a === 'user:update_preferences') api.self = { ...api.self, timezone: 'Asia/Tokyo' }; };
        api.next.user_detail = [{ ms: 400 }, { ms: 90 }, { ms: 90 }];
        await act(async () => { void save(); });
        await settle(90);
        await act(async () => { api.fire?.('user_update', { userId: 5 }); });
        await settle(10_000);
        expect(names()).not.toContain('INITIAL-STATE');
        expect(h.auth.currentUser).toMatchObject({ timezone: 'Asia/Tokyo' });
    });

    it('a boot that could not be read is asked again by the next save', async () => {
        await boot({ currentUser: member(5, { permissions: MEMBER }), users: [member(5, { permissions: MEMBER }), member(6)] });
        promote();
        const { default: service } = await import('../services/apiService');
        const spy = vi.spyOn(service, 'getInitialState').mockImplementationOnce(async () => { throw new Error('offline'); });
        await run(save);
        expect(slices()[0]).toBe(0);
        spy.mockRestore();
        expect((await run(save)).reads).toContain('INITIAL-STATE');
        expect(slices()).toEqual([1, 1, 1, 2]);
    });

    it('a boot overtaken by a newer one lands nothing: the new role\'s slices stay', async () => {
        await boot({ currentUser: member(5, { permissions: MEMBER }), users: [member(5, { permissions: MEMBER }), member(6)] });
        const { default: service } = await import('../services/apiService');
        const delays = [1_900, 400];
        const spy = vi.spyOn(service, 'getInitialState').mockImplementation(async () => {
            const held = structuredClone(api.boot);
            await new Promise((r) => setTimeout(r, delays.shift() ?? 400));
            return held as never;
        });
        await act(async () => { void h.auth.refreshUser(); });
        await settle(100);
        promote();
        await act(async () => { void h.auth.syncCurrentUserRoles(); });
        await settle(1_000);
        expect([h.auth.currentUser?.roleId, ...slices()]).toEqual([7, 1, 1, 1, 2]);
        await settle(10_000);
        expect([h.auth.currentUser?.roleId, ...slices()]).toEqual([7, 1, 1, 1, 2]);
        expect(h.members.allUsers.find((u) => u.id === 5)).toMatchObject({ roleId: 7 });
        // And an older boot still lands when the newer one carried no slices (a degraded answer).
        delays.push(900, 300);
        spy.mockImplementationOnce(async () => { const held = structuredClone({ ...api.boot, requests: [{ id: 'SR-9', status: 'Accepted' }] }); await new Promise((r) => setTimeout(r, 900)); return held as never; });
        spy.mockImplementationOnce(async () => { await new Promise((r) => setTimeout(r, 300)); return { config: {}, needsSetup: false, currentUser: (api.boot as { currentUser: unknown }).currentUser, error: 'Database Connection Error' } as never; });
        await act(async () => { void h.auth.refreshUser(); void h.auth.refreshUser(); });
        await settle(3_000);
        expect(h.reqs.hydratedServiceRequests.map((q) => q.status)).toEqual(['Accepted']);
        spy.mockRestore();
    });
});

describe('a request\'s paint and the list that follows the acts', () => {
    const STAMP = '2026-11-24T08:00:00.000Z';
    const req = (id: string, status: string, over: Record<string, unknown> = {}) => ({ id, status, clientId: 8, updatedAt: STAMP, ...over });
    const WROTE: Record<string, string> = { 'request:start': 'In-Progress', 'request:cancel': 'Cancelled', 'request:accept': 'Accepted', 'request:triage': 'Triaged', 'request:refuse': 'Refused' };
    const serve = (st: Record<string, string>) => {
        const sync = () => {
            api.rows = Object.fromEntries(Object.keys(st).map((k) => [k, req(k, st[k]!)]));
            api.subsets.requests = { requests: Object.keys(st).map((k) => req(k, st[k]!)) };
        };
        sync();
        api.onWrite = (a, p) => {
            const id = String(p.requestId);
            if (a === 'request:delete') delete st[id];
            else if (WROTE[a]) st[id] = WROTE[a]!;
            sync();
        };
    };
    const statusOf = (id: string) => h.reqs.hydratedServiceRequests.find((r) => r.id === id)?.status;
    const trace = async (read: () => unknown, ms: number): Promise<unknown[]> => {
        const seen: unknown[] = [];
        for (let i = 0; i < ms / 10; i++) {
            const v = read();
            if (seen.length === 0 || JSON.stringify(seen.at(-1)) !== JSON.stringify(v)) seen.push(v);
            await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        }
        return seen;
    };
    /** Every act's answer takes `ms` (or the row's own), and the server writes as it answers. */
    const answersIn = async (ms: (p: { requestId?: string }) => number) => {
        const { default: service } = await import('../services/apiService');
        return vi.spyOn(service, 'rpc').mockImplementation(async (a: string, p: unknown) => {
            api.calls.push({ t: Date.now(), n: 'RPC ' + a });
            await new Promise((r) => setTimeout(r, ms(p as { requestId?: string })));
            api.onWrite?.(a, p as Record<string, unknown>);
            return { data: {} } as never;
        });
    };
    const lists = (t0: number) => api.calls.filter((c) => c.n === 'requests').map((c) => c.t - t0);

    // The follow of SR-1 is asked for 1.5 s after its answer and takes 400 ms: pressed while it is out, SR-2 (answered in 60 ms)
    // is landed on before its own read. Every press and every place the list lands in the act.
    it.each([1_600, 1_840, 1_900, 1_940])('a second act pressed %i ms after the first never goes back', async (gap) => {
        await boot({ requests: [req('SR-1', 'Accepted'), req('SR-2', 'Accepted')] });
        serve({ 'SR-1': 'Accepted', 'SR-2': 'Accepted' });
        api.next.requests = [{ ms: 400 }];
        await act(async () => { void h.reqs.startMission('SR-1'); });
        await settle(gap);
        expect(lists(0)).toHaveLength(1);
        await act(async () => { void h.reqs.startMission('SR-2'); });
        expect(await trace(() => statusOf('SR-2'), 4_000)).toEqual(['In-Progress']);
        expect(statusOf('SR-1')).toBe('In-Progress');
    });

    it('a list begun while an act is out (the follow of another) never takes its paint back, before its answer or after', async () => {
        await boot({ requests: [req('SR-1', 'Accepted'), req('SR-2', 'Accepted'), req('SR-3', 'Submitted')] });
        serve({ 'SR-1': 'Accepted', 'SR-2': 'Accepted', 'SR-3': 'Submitted' });
        const spy = await answersIn((p) => (p.requestId === 'SR-2' ? 3_300 : 60));
        // The list of 3,060 is begun before the server writes SR-2 (3,300) and lands after its answer, before its own read.
        api.next.requests = [{ ms: 300 }];
        api.next.request_detail = [{ ms: 90 }, { ms: 300 }];
        api.calls = [];
        const t0 = Date.now();
        await act(async () => { void h.reqs.startMission('SR-2'); void h.reqs.startMission('SR-1'); });
        await settle(50);
        api.subsets.requests = { requests: [req('SR-1', 'In-Progress'), req('SR-2', 'Accepted'), req('SR-3', 'Triaged')] };
        expect(await trace(() => statusOf('SR-2'), 6_000)).toEqual(['In-Progress']);
        expect(lists(t0)[0]).toBe(3_060);
        spy.mockRestore();
    });

    it('a list that lands well before the answer keeps the paint and lands its other rows', async () => {
        await boot({ requests: [req('SR-1', 'Accepted'), req('SR-3', 'Submitted')] });
        serve({ 'SR-1': 'Accepted', 'SR-3': 'Triaged' });
        const spy = await answersIn(() => 5_000);
        await act(async () => { void h.reqs.startMission('SR-1'); });
        await act(async () => { void h.data.refreshRequests(); });
        await settle(1_000);
        expect([statusOf('SR-1'), statusOf('SR-3')]).toEqual(['In-Progress', 'Triaged']);
        spy.mockRestore();
    });

    it('a signal\'s by-id read begun before the press never takes the paint back: landing before the answer, or after it', async () => {
        for (const ms of [120, 250]) {
            await boot({ requests: [req('SR-1', 'Accepted')] });
            serve({ 'SR-1': 'Accepted' });
            const spy = await answersIn(() => 200);
            api.next.request_detail = [{ ms, value: req('SR-1', 'Accepted') }, { ms: 200 }];
            await act(async () => { api.fire?.('request_update', { requestId: 'SR-1' }); });
            await act(async () => { void h.reqs.startMission('SR-1'); });
            expect(await trace(() => statusOf('SR-1'), 4_000)).toEqual(['In-Progress']);
            spy.mockRestore();
            cleanup();
            vi.useRealTimers();
        }
    });

    it('a cancel its own signal lands first stays Cancelled, and a delete is not put back by a list or a by-id read already out', async () => {
        await boot({ requests: [req('SR-1', 'Submitted'), req('SR-2', 'Submitted')] });
        serve({ 'SR-1': 'Submitted', 'SR-2': 'Submitted' });
        const spy = await answersIn(() => 400);
        api.rows['SR-1'] = req('SR-1', 'Cancelled');
        await act(async () => { void h.reqs.cancelRequest('SR-1'); });
        await act(async () => { api.fire?.('request_update', { requestId: 'SR-1' }); });
        expect(await trace(() => statusOf('SR-1'), 4_000)).toEqual(['Cancelled']);
        api.next.requests = [{ ms: 300 }];
        api.next.request_detail = [{ ms: 600, value: req('SR-2', 'Submitted') }];
        await act(async () => { void h.data.refreshRequests(); void h.data.readEntityNow('requests', 'SR-2'); });
        await act(async () => { void h.reqs.deleteRequest('SR-2'); });
        expect(await trace(() => h.reqs.hydratedServiceRequests.map((r) => r.id), 6_000)).toEqual([['SR-1']]);
        spy.mockRestore();
    });

    it('a refused act over a list already out: the server\'s row once, the words once', async () => {
        await boot({ requests: [req('SR-1', 'Accepted')] });
        serve({ 'SR-1': 'Accepted' });
        api.next.requests = [{ ms: 400 }];
        await act(async () => { void h.reqs.startMission('SR-1'); });
        await settle(1_900);
        api.onWrite = () => { throw new Error('No.'); };
        const words: string[] = [];
        await act(async () => { h.reqs.completeRequest('SR-1', { outcome: 'Success' }, 5).catch((e: Error) => { words.push(e.message); }); });
        expect(await trace(() => statusOf('SR-1'), 6_000)).toEqual(['Success', 'In-Progress']);
        expect(words).toEqual(['No.']);
    });

    it('a boot already out lands under the paint of an act still out', async () => {
        await boot({ requests: [req('SR-1', 'Accepted')] });
        serve({ 'SR-1': 'Accepted' });
        const spy = await answersIn(() => 900);
        await act(async () => { void h.auth.refreshUser(); });
        await act(async () => { void h.reqs.startMission('SR-1'); });
        expect(await trace(() => statusOf('SR-1'), 4_000)).toEqual(['In-Progress']);
        spy.mockRestore();
    });

    it('a refused act marks nothing: a boot out since before the press lands the row as it is, though the list read failed', async () => {
        await boot({ requests: [req('SR-1', 'Accepted')] });
        serve({ 'SR-1': 'Accepted' });
        api.onWrite = () => { throw new Error('No.'); };
        api.next.requests = [{ ms: 90, fail: true }];
        await act(async () => { void h.auth.refreshUser(); });
        await act(async () => { h.reqs.startMission('SR-1').catch(() => undefined); });
        expect(await trace(() => statusOf('SR-1'), 4_000)).toEqual(['In-Progress', 'Accepted']);
    });

    it('a stream of acts never starves the list: it is read within two windows of the first', async () => {
        await boot({ requests: [req('SR-1', 'Accepted'), req('SR-2', 'Accepted')] });
        serve({ 'SR-1': 'Accepted', 'SR-2': 'Accepted' });
        const spy = await answersIn(() => 700);
        api.calls = [];
        const t0 = Date.now();
        for (let i = 0; i < 40; i++) { await act(async () => { void h.reqs.addResponder('SR-' + (1 + (i % 2)), 6); }); await settle(500); }
        // The first answer is at 700: a window, one more for the acts still out, then the list; and so on down the run.
        expect(lists(t0)).toEqual([3_700, 6_700, 9_700, 12_700, 15_700, 18_700]);
        spy.mockRestore();
    });

    it('nor does one act that hangs beside a finished one', async () => {
        await boot({ requests: [req('SR-1', 'Accepted'), req('SR-2', 'Accepted')] });
        serve({ 'SR-1': 'Accepted', 'SR-2': 'Accepted' });
        const spy = await answersIn((p) => (p.requestId === 'SR-2' ? 60_000 : 60));
        api.calls = [];
        const t0 = Date.now();
        await act(async () => { void h.reqs.addResponder('SR-2', 6); });
        await settle(100);
        await act(async () => { void h.reqs.addResponder('SR-1', 6); });
        await settle(10_000);
        expect(lists(t0)).toEqual([3_160]);
        spy.mockRestore();
    });

    it('a second note is never taken off the thread by the list the first one asked for', async () => {
        const said = (note: string | null, n: number) => ({ status: 'Submitted', updatedAt: `2026-11-24T08:0${n}:00.000Z`, updatedBy: { id: 5, name: 'M5' }, note, clientVisible: true });
        const thread = (notes: string[]) => {
            const history = [said(null, 0), ...notes.map((n, i) => said(n, i + 1))];
            return req('SR-1', 'Accepted', { clientId: 5, createdAt: STAMP, serviceType: 'Medical', location: 'Yela', description: 'd', urgency: 'Medium', threatLevel: 'None', rated: false, assignedMembers: [], assignedMemberIds: [], statusHistory: history });
        };
        for (const gap of [1_800, 2_000, 2_100]) {
            await boot({ currentUser: member(5, { role: 'Client', roleId: 1, permissions: ['request:create', 'request:cancel', 'request:rate'] }), users: undefined, requests: [thread([])] });
            const notes: string[] = [];
            const sync = () => { api.rows['SR-1'] = thread(notes); api.subsets.requests = { requests: [thread(notes)] }; };
            sync();
            api.onWrite = (a, p) => { if (a === 'request:client_note') { notes.push(String(p.note)); sync(); } };
            api.next.requests = [{ ms: 600 }];
            api.next.request_detail = [{ ms: 250 }, { ms: 250 }];
            slot.draw = () => <ClientThreadView request={h.reqs.hydratedServiceRequests[0] as never} onBack={() => undefined} openRateRequestModal={() => undefined} />;
            await act(async () => { slot.redraw(); });
            const onThread = () => [...document.querySelectorAll('[data-testid="thread-entry"]')].some((e) => /Second words/.test(e.textContent ?? ''));
            const send = async (words: string) => {
                const box = document.querySelector('textarea') as HTMLTextAreaElement;
                await act(async () => { fireEvent.change(box, { target: { value: words } }); });
                await act(async () => { fireEvent.submit(box.closest('form') as HTMLFormElement); });
            };
            api.calls = [];
            await send('First words');
            await settle(gap);
            expect(names()).toEqual(['RPC request:client_note', 'request_detail:SR-1', 'requests']);
            await send('Second words');
            expect(await trace(onThread, 4_000)).toEqual([true]);
            expect(document.querySelector('[data-testid="thread-sending"]')).toBeNull();
            expect(names()).toEqual(['RPC request:client_note', 'request_detail:SR-1', 'requests', 'RPC request:client_note', 'request_detail:SR-1', 'requests']);
            cleanup();
            vi.useRealTimers();
        }
    });
});

// ── Review fix: the staff request toast, over the real providers ───────────────────────────────
// The signal names the request alone. DataCore relays it before the request's by-id read begins, DataContext tells each by-id
// read as it lands, and RequestsContext tells each act this tab sends; the toast hears only a read begun after the signal, and
// lets go of a request this tab acts on.
describe('the staff request toast hears its own by-id read, never the actor\'s own move', () => {
    const req = (status: string) => ({ id: 'SR-1', status, clientId: 8, updatedAt: '2026-11-24T08:00:00.000Z' });
    const WROTE: Record<string, string> = { 'request:triage': 'Triaged', 'request:refuse': 'Refused' };
    const shown: string[] = [];
    const seen = new Set<string>();
    const Toasts: React.FC = () => {
        for (const t of useToasts()) {
            if (seen.has(t.id)) continue;
            seen.add(t.id);
            if (t.message.startsWith('Request ')) shown.push(t.message);
        }
        return null;
    };
    /** What the server holds, by its id and in the list. */
    const hold = (status: string) => {
        api.rows['SR-1'] = req(status);
        api.subsets.requests = { requests: [req(status)] };
    };
    async function open(status: string) {
        shown.length = 0;
        seen.clear();
        await boot({ requests: [req(status)] });
        hold(status);
        api.onWrite = (a) => { if (WROTE[a]) hold(WROTE[a]!); };
        for (const a of Object.keys(WROTE)) api.emits[a] = [['request_update', { requestId: 'SR-1' }]];
        slot.draw = () => <><NotificationListener /><Toasts /></>;
        await act(async () => { slot.redraw(); });
    }

    it('a dispatcher triages, then refuses within seconds: no toast at their own moves', async () => {
        await open('Submitted');
        await run(() => h.reqs.triageRequest('SR-1', 'Seen', 'High'));
        expect(h.reqs.hydratedServiceRequests[0]?.status).toBe('Triaged');
        await run(() => h.reqs.refuseRequest('SR-1', 'No crew'));
        expect(h.reqs.hydratedServiceRequests[0]?.status).toBe('Refused');
        expect(shown).toEqual([]);
    });

    it("another dispatcher's refusal: one toast, once this tab's own read of the request has landed", async () => {
        await open('Triaged');
        hold('Refused');
        api.next.request_detail = [{ ms: 300 }];
        await act(async () => { api.fire?.('request_update', { requestId: 'SR-1' }); });
        await settle(200);
        expect(shown).toEqual([]);
        await settle(400);
        expect(shown).toEqual(['Request Refused']);
    });

    // This tab's own act on the request while another's move is still waiting keeps that move as news.
    it("another dispatcher's refusal, then this tab's note while its read is out: the read toasts the refusal once", async () => {
        await open('Triaged');
        hold('Refused');
        api.next.request_detail = [{ ms: 300 }];
        await act(async () => { api.fire?.('request_update', { requestId: 'SR-1' }); });
        await settle(50);
        await act(async () => { void h.reqs.addRequestNote('SR-1', 'Calling them back'); });
        await settle(1_500);
        expect(h.reqs.hydratedServiceRequests[0]?.status).toBe('Refused');
        expect(shown).toEqual(['Request Refused']);
    });

    it("another's signal whose read is still out when this tab refuses: the read that carries the refusal says nothing", async () => {
        await open('Triaged');
        api.next.request_detail = [{ ms: 100, value: req('Refused') }];
        await act(async () => { api.fire?.('request_update', { requestId: 'SR-1' }); });
        await act(async () => { void h.reqs.refuseRequest('SR-1', 'No crew'); });
        await settle(3_000);
        expect(h.reqs.hydratedServiceRequests[0]?.status).toBe('Refused');
        expect(shown).toEqual([]);
    });

    // Verify fixes: the patch gate folds a busy minute's by-id reads into one list read, and the list settles the toast too.
    it('four new requests, then another dispatcher refuses inside ten seconds: the list the read is folded into toasts it', async () => {
        await open('Triaged');
        const fresh = ['NR-1', 'NR-2', 'NR-3', 'NR-4'];
        for (const id of fresh) api.rows[id] = { ...req('Submitted'), id };
        for (const id of fresh) await act(async () => { api.fire?.('new_request', { id, serviceType: 'Medical', clientId: 9 }); });
        await settle(1_000);
        hold('Refused');
        api.subsets.requests = { requests: [...fresh.map((id) => ({ ...req('Submitted'), id })), req('Refused')] };
        api.calls = [];
        await act(async () => { api.fire?.('request_update', { requestId: 'SR-1' }); });
        await settle(15_000);
        expect(names()).toContain('requests');
        expect(names()).not.toContain('request_detail:SR-1');
        expect(h.reqs.hydratedServiceRequests.find((r) => r.id === 'SR-1')?.status).toBe('Refused');
        expect(shown).toEqual(['Request Refused']);
    });

    it('the patch budget spent by four roster rows and four open operations, then a refusal: the list toasts it', async () => {
        await open('Triaged');
        for (let i = 0; i < 4; i++) await act(async () => { api.fire?.('user_update', { userId: 100 + i }); });
        for (let i = 0; i < 4; i++) await act(async () => { api.fire?.('operation_update', { operationId: `00000000-0000-4000-8000-00000000010${i}` }); });
        await settle(500);
        hold('Refused');
        api.calls = [];
        await act(async () => { api.fire?.('request_update', { requestId: 'SR-1' }); });
        await settle(15_000);
        expect(names()).toContain('requests');
        expect(names()).not.toContain('request_detail:SR-1');
        expect(h.reqs.hydratedServiceRequests[0]?.status).toBe('Refused');
        expect(shown).toEqual(['Request Refused']);
    });

    it('a list begun after the by-id read lands first, so the by-id read stands down: the list toasts it, once', async () => {
        await open('Triaged');
        hold('Refused');
        api.next.request_detail = [{ ms: 600 }];
        await act(async () => { api.fire?.('request_update', { requestId: 'SR-1' }); });
        await settle(50);
        await act(async () => { void h.data.refreshRequests(); });
        await settle(300);
        expect(shown).toEqual(['Request Refused']);
        await settle(1_000);
        expect(h.reqs.hydratedServiceRequests[0]?.status).toBe('Refused');
        expect(shown).toEqual(['Request Refused']);
    });

    it('a list asked for before the signal came settles nothing, though it carries the move: the by-id read toasts it', async () => {
        await open('Triaged');
        hold('Refused');
        api.next.requests = [{ ms: 300 }];
        api.next.request_detail = [{ ms: 600 }];
        await act(async () => { void h.data.refreshRequests(); });
        await settle(50);
        await act(async () => { api.fire?.('request_update', { requestId: 'SR-1' }); });
        await settle(350);
        expect(h.reqs.hydratedServiceRequests[0]?.status).toBe('Refused');
        expect(shown).toEqual([]);
        await settle(1_000);
        expect(shown).toEqual(['Request Refused']);
    });

    // The folded list is never dropped by the 2 s dedupe for a list that began before the signal.
    const fresh = ['NR-1', 'NR-2', 'NR-3', 'NR-4'];
    /** Four new requests spend the patch window's burst at once: a request signal inside that window is folded into the list. */
    async function busyMinute() {
        await open('Triaged');
        api.onWrite = null;
        api.emits = {};
        for (const id of fresh) api.rows[id] = { ...req('Submitted'), id };
        api.subsets.requests = { requests: [...fresh.map((id) => ({ ...req('Submitted'), id })), req('Triaged')] };
        for (const id of fresh) await act(async () => { api.fire?.('new_request', { id, serviceType: 'Medical', clientId: 9 }); });
    }
    const refusedElsewhere = () => {
        hold('Refused');
        api.subsets.requests = { requests: [...fresh.map((id) => ({ ...req('Submitted'), id })), req('Refused')] };
    };

    it('a forced list begun 100 ms before a folded signal, a second before the window ends: the folded list still reads, and toasts it', async () => {
        await busyMinute();
        await settle(9_000);
        refusedElsewhere();
        api.next.requests = [{ ms: 300 }];
        await act(async () => { void h.data.refreshRequests(); });
        await settle(100);
        api.calls = [];
        await act(async () => { api.fire?.('request_update', { requestId: 'SR-1' }); });
        await settle(25_000);
        expect(names()).toContain('requests');
        expect(h.reqs.hydratedServiceRequests.find((r) => r.id === 'SR-1')?.status).toBe('Refused');
        expect(shown).toEqual(['Request Refused']);
    }, timeBudget(60_000));

    it("this dispatcher's own act, its list follow, then another dispatcher's refusal folded into the window: one toast", async () => {
        await busyMinute();
        await settle(7_200);
        await act(async () => { void h.reqs.triageRequest('NR-1', 'Seen', 'High'); });
        await settle(1_700);
        refusedElsewhere();
        api.calls = [];
        await act(async () => { api.fire?.('request_update', { requestId: 'SR-1' }); });
        await settle(25_000);
        expect(names()).toContain('requests');
        expect(h.reqs.hydratedServiceRequests.find((r) => r.id === 'SR-1')?.status).toBe('Refused');
        expect(shown).toEqual(['Request Refused']);
    }, timeBudget(60_000));

    it('an id-less request signal folded into the window, a forced list begun just before it: the window end still reads', async () => {
        await open('Triaged');
        await act(async () => { api.fire?.('request_update', {}); });
        await settle(9_000);
        refusedElsewhere();
        api.next.requests = [{ ms: 300 }];
        await act(async () => { void h.data.refreshRequests(); });
        await settle(100);
        // A new request is written after that list was asked for, and its signal names nothing.
        api.subsets.requests = { requests: [req('Refused'), { ...req('Submitted'), id: 'NR-9' }] };
        api.calls = [];
        await act(async () => { api.fire?.('request_update', {}); });
        await settle(15_000);
        expect(names()).toContain('requests');
        expect(h.reqs.hydratedServiceRequests.map((r) => r.id)).toContain('NR-9');
    }, timeBudget(60_000));

    it('a list begun after the folded signal answers it: the window end reads nothing more', async () => {
        await busyMinute();
        await settle(8_000);
        refusedElsewhere();
        await act(async () => { api.fire?.('request_update', { requestId: 'SR-1' }); });
        await settle(100);
        api.next.requests = [{ ms: 300 }];
        await act(async () => { void h.data.refreshRequests(); });
        await settle(500);
        expect(shown).toEqual(['Request Refused']);
        api.calls = [];
        await settle(15_000);
        expect(names()).not.toContain('requests');
        expect(shown).toEqual(['Request Refused']);
    }, timeBudget(60_000));
});

// ── A restricted operation's signal names no id, so it reads the list; a list begun before it never answers it ─
describe('a restricted operation\'s id-less signal reads the list, though a list began just before it', () => {
    const SEALED = '00000000-0000-4000-8000-0000000000bb';
    const op = (over: Record<string, unknown> = {}) => ({ id: OP, name: 'OP KESTREL', status: 'Active', participants: [], log: [], updatedAt: '2026-11-24T08:00:00.000Z', ...over });
    const sealed = (over: Record<string, unknown> = {}) => op({ id: SEALED, name: 'OP SEALED', ...over });
    const listOf = (...rows: Array<Record<string, unknown>>) => ({ operations: rows, operationTemplates: [] });
    const opIds = () => h.ops.operations.map((o) => o.id);
    const lists = () => names().filter((n) => n === 'operations').length;
    const OPEN = [1, 2, 3, 4, 5].map((i) => `00000000-0000-4000-8000-00000000020${i}`);
    async function start() {
        await boot({ operations: [op(), sealed()] });
        api.subsets.operations = listOf(op(), sealed());
        api.rows[OP] = op();
        api.rows[SEALED] = sealed();
        for (const id of OPEN) api.rows[id] = op({ id, name: id });
        await settle(12_000);
        api.calls = [];
    }
    /** Another officer raises OP SEALED above this viewer: the list no longer carries it, and its by-id read answers none. */
    const raise = () => { api.subsets.operations = listOf(op()); api.rows[SEALED] = null; };

    it('before the lane the signal named the operation: its by-id read takes it off the list', async () => {
        await start();
        api.next.operations = [{ ms: 300 }];
        await act(async () => { void h.data.refreshOperations(); });
        await settle(100);
        raise();
        api.calls = [];
        await act(async () => { api.fire?.('operation_update', { operationId: SEALED }); });
        await settle(25_000);
        expect(names()).toEqual(['operation_detail:' + SEALED]);
        expect(opIds()).toEqual([OP]);
    }, timeBudget(60_000));

    it('a forced list still out when the signal comes: the list is read again, once, and the raised operation leaves', async () => {
        await start();
        api.next.operations = [{ ms: 300 }];
        await act(async () => { void h.data.refreshOperations(); });
        await settle(100);
        raise();
        api.calls = [];
        await act(async () => { api.fire?.('operation_update', {}); });
        await settle(25_000);
        expect(names()).toEqual(['operations']);
        expect(opIds()).toEqual([OP]);
    }, timeBudget(60_000));

    it('a forced list landed a second before the signal: the list is read again, and the raised operation leaves', async () => {
        await start();
        await act(async () => { void h.data.refreshOperations(); });
        await settle(1_000);
        raise();
        api.calls = [];
        await act(async () => { api.fire?.('operation_update', {}); });
        await settle(25_000);
        expect(names()).toEqual(['operations']);
        expect(opIds()).toEqual([OP]);
    }, timeBudget(60_000));

    it('a cleared viewer, a classified operation renamed and concluded elsewhere, a forced list out: the new name shows', async () => {
        await start();
        api.next.operations = [{ ms: 300 }];
        await act(async () => { void h.data.refreshOperations(); });
        await settle(100);
        api.subsets.operations = listOf(op(), sealed({ name: 'OP SEALED II', status: 'Concluded' }));
        api.calls = [];
        await act(async () => { api.fire?.('operation_update', {}); });
        await settle(25_000);
        const row = h.ops.operations.find((o) => o.id === SEALED) as unknown as { name: string; status: string } | undefined;
        expect(row).toMatchObject({ name: 'OP SEALED II', status: 'Concluded' });
    }, timeBudget(60_000));

    /** t=0 (with open operations): five move, four read by id, the fifth folded into the patch window's end (t=10).
     *  t=1: a restricted one moves and opens the list's window (to t=11). t=9.5: this officer's act reads the list (forced).
     *  t=9.8: another officer raises OP SEALED: folded into the list window's end, after that forced list began. */
    async function busyWindow(withOpenOps: boolean) {
        await start();
        if (withOpenOps) for (const id of OPEN) await act(async () => { api.fire?.('operation_update', { operationId: id }); });
        await settle(1_000);
        await act(async () => { api.fire?.('operation_update', {}); });
        await settle(8_500);
        await act(async () => { void h.data.refreshOperations(); });
        await settle(300);
        raise();
        api.calls = [];
        await act(async () => { api.fire?.('operation_update', {}); });
        await settle(20_000);
    }

    it('the signal folded into the list window\'s end, a forced list begun before it: the end reads once, and the operation leaves', async () => {
        await busyWindow(false);
        expect(lists()).toBe(1);
        expect(opIds()).toEqual([OP]);
    }, timeBudget(90_000));

    it('the same with open operations moving: the patch window\'s end (an older stamp) folds in after it, and the end still reads once', async () => {
        await busyWindow(true);
        expect(lists()).toBe(1);
        expect(opIds()).toEqual([OP]);
    }, timeBudget(90_000));

    it('a minute of mixed operation signals with forced lists between: the list once a window, plus the forced ones', async () => {
        await boot({ operations: [op(), sealed()] });
        api.subsets.operations = listOf(op(), sealed());
        const ids = Array.from({ length: 40 }, (_, i) => `00000000-0000-4000-8000-0000000003${String(i).padStart(2, '0')}`);
        for (const id of ids) api.rows[id] = op({ id });
        await settle(12_000);
        api.calls = [];
        let forced = 0;
        for (let s = 0; s < 120; s++) {
            await act(async () => { api.fire?.('operation_update', s % 3 === 0 ? {} : { operationId: ids[s % 40] }); });
            if (s % 17 === 0) { forced++; await act(async () => { void h.data.refreshOperations(); }); }
            await settle(500);
        }
        await settle(25_000);
        // 85 s: the forced lists, then one a window (nine) and one trailing call at most; by id, the patch burst (four) a window.
        expect(forced).toBe(8);
        expect(lists()).toBeLessThanOrEqual(forced + Math.ceil(85 / 10) + 1);
        expect(names().filter((n) => n.startsWith('operation_detail:')).length).toBeLessThanOrEqual(4 * Math.ceil(85 / 10));
    }, timeBudget(180_000));
});

// ── Review fixes: of two reads that cover a row, the one that started later stands ─────────────────────────────────────────
describe('a list already out when an act settles never puts its row back', () => {
    const STAMP = '2026-11-24T08:00:00.000Z';
    const op = (over: Record<string, unknown> = {}) => ({ id: OP, name: 'OP KESTREL', status: 'Active', participants: [{ userId: 5, isReady: false }], log: [], viewer: { onRoster: true }, updatedAt: STAMP, ...over });
    const serveOp = (row: Record<string, unknown>) => { api.rows[OP] = row; api.subsets.operations = { operations: [row], operationTemplates: [] }; };
    /** Away for 40 s and back: the visibility resync's lists are asked for now. */
    const back = async () => {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        await settle(40_000);
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    };
    /** Every value `read` took, in order. */
    const trace = async (read: () => unknown, ms: number): Promise<unknown[]> => {
        const seen: unknown[] = [];
        for (let i = 0; i < ms / 10; i++) {
            const v = read();
            if (seen.length === 0 || JSON.stringify(seen.at(-1)) !== JSON.stringify(v)) seen.push(v);
            await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        }
        return seen;
    };
    const opRow = () => h.ops.operations[0] as unknown as { participants: Array<{ isReady: boolean }>; myIntent?: unknown; name: string };

    it('Ready on the open page, pressed while the resync\'s operations read is out: ready, and it stays ready', async () => {
        await boot({ operations: [op()] });
        serveOp(op());
        api.onWrite = (a) => { if (a === 'operation:toggle_ready') serveOp(op({ participants: [{ userId: 5, isReady: true }] })); };
        api.emits['operation:toggle_ready'] = [['operation_update', { operationId: OP }]];
        await settle(5_000);
        const release = holdOperationPage(OP);
        api.next.operations = [{ ms: 1_200 }];
        api.calls = [];
        await back();
        expect(names()).toContain('operations');
        await settle(100);
        await act(async () => { void h.ops.toggleParticipantReady(OP); });
        expect(await trace(() => opRow().participants[0]!.isReady, 20_000)).toEqual([false, true]);
        release();
    });

    it('an answer the centre sends (readOperationNow) with that read out: in, and it stays in', async () => {
        await boot({ operations: [op({ myIntent: null })] });
        serveOp(op({ myIntent: null }));
        api.onWrite = (a) => { if (a === 'operation:set_intent') serveOp(op({ myIntent: 'in' })); };
        api.emits['operation:set_intent'] = [['operation_update', { operationId: OP }]];
        await settle(5_000);
        api.next.operations = [{ ms: 1_200 }];
        await back();
        await settle(100);
        await act(async () => { void h.core.rpcAction('operation:set_intent', { operationId: OP }).then(() => h.ops.readOperationNow(OP)); });
        expect(await trace(() => opRow().myIntent, 20_000)).toEqual([null, 'in']);
    });

    it('the rest of that list still lands: only the row read since stands', async () => {
        const OTHER = '00000000-0000-4000-8000-00000000000b';
        await boot({ operations: [op(), op({ id: OTHER, name: 'OP HERON' })] });
        api.rows[OP] = op({ name: 'OP KESTREL II' });
        api.subsets.operations = { operations: [op({ name: 'stale' }), op({ id: OTHER, name: 'OP HERON II' })], operationTemplates: [] };
        api.next.operations = [{ ms: 800 }];
        await act(async () => { void h.data.refreshOperations(); });
        await settle(50);
        await act(async () => { void h.ops.readOperationNow(OP); });
        await settle(2_000);
        expect(h.ops.operations.map((o) => o.name)).toEqual(['OP KESTREL II', 'OP HERON II']);
    });

    it('a row read since that the list does not carry stays; the next list is the list', async () => {
        await boot({ operations: [] });
        api.rows[OP] = op();
        api.subsets.operations = { operations: [], operationTemplates: [] };
        api.next.operations = [{ ms: 800 }];
        await act(async () => { void h.data.refreshOperations(); });
        await settle(50);
        await act(async () => { void h.ops.readOperationNow(OP); });
        await settle(2_000);
        expect(h.ops.operations.map((o) => o.id)).toEqual([OP]);
        await act(async () => { void h.data.refreshOperations(); });
        await settle(500);
        expect(h.ops.operations).toEqual([]);
    });

    it('a boot already out (a role sync) does not put an operation\'s row back either', async () => {
        await boot({ operations: [op()] });
        serveOp(op());
        api.onWrite = (a) => { if (a === 'operation:toggle_ready') serveOp(op({ participants: [{ userId: 5, isReady: true }] })); };
        const release = holdOperationPage(OP);
        await act(async () => { void h.auth.syncCurrentUserRoles(); });
        await settle(80);
        await act(async () => { void h.ops.toggleParticipantReady(OP); });
        expect(await trace(() => opRow().participants[0]!.isReady, 5_000)).toEqual([false, true]);
        release();
    });

    it('a row read that started before a list which has landed is the older one: the list stands', async () => {
        await boot({ operations: [op()] });
        api.next.operation_detail = [{ ms: 900, value: op({ name: 'older' }) }];
        await act(async () => { void h.ops.readOperationNow(OP); });
        await settle(50);
        api.subsets.operations = { operations: [op({ name: 'OP KESTREL II' })], operationTemplates: [] };
        await act(async () => { void h.data.refreshOperations(); });
        await settle(2_000);
        expect(opRow().name).toBe('OP KESTREL II');
    });

    const req = (id: string, status: string) => ({ id, status, clientId: 8, updatedAt: STAMP });
    /** The server's requests: `request:start` moves one, or refuses the ids named. */
    const serveReqs = (st: Record<string, string>, refuse: string[] = []) => {
        const sync = () => {
            for (const k of Object.keys(st)) api.rows[k] = req(k, st[k]!);
            api.subsets.requests = { requests: Object.keys(st).map((k) => req(k, st[k]!)) };
        };
        sync();
        api.onWrite = (a, p) => {
            if (a !== 'request:start') return;
            const id = String(p.requestId);
            if (refuse.includes(id)) throw new Error('No.');
            st[id] = 'In-Progress';
            sync();
        };
    };
    const statusOf = (id: string) => h.reqs.hydratedServiceRequests.find((r) => r.id === id)?.status;

    it('an act made while an earlier act\'s list read is out: its row never goes back', async () => {
        await boot({ requests: [req('SR-1', 'Accepted'), req('SR-2', 'Accepted')] });
        serveReqs({ 'SR-1': 'Accepted', 'SR-2': 'Accepted' });
        await act(async () => { void h.reqs.startMission('SR-1'); });
        api.next.requests = [{ ms: 700 }];
        await settle(1_580);
        expect(names().filter((n) => n === 'requests')).toHaveLength(1);
        await act(async () => { void h.reqs.startMission('SR-2'); });
        expect(await trace(() => statusOf('SR-2'), 5_000)).toEqual(['In-Progress']);
    });

    it('nor when the list read that follows it fails', async () => {
        await boot({ requests: [req('SR-1', 'Accepted')] });
        serveReqs({ 'SR-1': 'Accepted' });
        await settle(3_000);
        api.next.requests = [{ ms: 900 }, { ms: 90, fail: true }];
        await act(async () => { void h.data.refreshRequests(); });
        await settle(100);
        await act(async () => { void h.reqs.startMission('SR-1'); });
        expect(await trace(() => statusOf('SR-1'), 30_000)).toEqual(['In-Progress']);
    });

    it('a refused act\'s list takes back its own row and not the accepted one\'s', async () => {
        await boot({ requests: [req('SR-1', 'Accepted'), req('SR-2', 'Accepted')] });
        serveReqs({ 'SR-1': 'Accepted', 'SR-2': 'Accepted' }, ['SR-1']);
        api.next.requests = [{ ms: 500 }];
        await settle(3_000);
        await act(async () => { h.reqs.startMission('SR-1').catch(() => undefined); });
        await settle(20);
        await act(async () => { void h.reqs.startMission('SR-2'); });
        const seen = await trace(() => [statusOf('SR-1'), statusOf('SR-2')], 4_000);
        expect(seen).toEqual([['In-Progress', 'In-Progress'], ['Accepted', 'In-Progress']]);
    });

    it('a row that left does not come back with a list that was out', async () => {
        await boot({ requests: [req('SR-1', 'Accepted')] });
        api.subsets.requests = { requests: [req('SR-1', 'Accepted')] };
        api.rows = {};
        api.next.requests = [{ ms: 900 }];
        await settle(3_000);
        await act(async () => { void h.data.refreshRequests(); });
        api.subsets.requests = { requests: [] };
        await settle(50);
        await act(async () => { void h.reqs.declineAsk('SR-1'); });
        expect(await trace(() => h.reqs.hydratedServiceRequests.map((r) => r.id), 6_000)).toEqual([['SR-1'], []]);
    });
});

describe('the member\'s own record: one order for the boot, a signal and a save', () => {
    const savePrefs = () => {
        api.onWrite = (a, p) => {
            if (a !== 'user:update_preferences') return;
            const { timezone } = p as { timezone?: string };
            api.self = { ...api.self, timezone };
            const b = api.boot as { currentUser: object; users?: Array<{ id: number }> };
            api.boot = { ...b, currentUser: { ...b.currentUser, timezone }, ...(b.users ? { users: b.users.map((u) => (u.id === 5 ? { ...u, timezone } : u)) } : {}) };
        };
    };
    const zones = async (ms: number) => {
        const seen: unknown[] = [];
        for (let i = 0; i < ms / 10; i++) {
            const z = h.auth.currentUser?.timezone;
            if (seen.at(-1) !== z) seen.push(z);
            await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        }
        return seen;
    };

    it.each([['with a roster', {}], ['a Client, promoted by the sync, who held no roster', { currentUser: member(5, { role: 'Client', roleId: 1, permissions: ['request:create'] }), users: undefined }]])(
        'a role sync\'s boot already out does not put a zone back: %s', async (_name, over) => {
            await boot(over);
            api.self = { ...((over as { currentUser?: object }).currentUser ?? member(5)) };
            savePrefs();
            // The sync promotes: the boot it reads is the new role's, with a roster, from before the zone was saved.
            const asked = { ...api.boot, currentUser: member(5, { role: 'Dispatcher', roleId: 7 }), users: [member(5, { role: 'Dispatcher', roleId: 7 }), member(6)] };
            api.boot = asked;
            api.self = member(5, { role: 'Dispatcher', roleId: 7 });
            await act(async () => { void h.auth.syncCurrentUserRoles(); });
            await settle(80);
            await act(async () => { void h.auth.updateUserPreferences({ timezone: 'Asia/Tokyo' }); });
            expect(await zones(10_000)).toEqual(['UTC', 'Asia/Tokyo']);
            // The rest of the boot is the new role's, and the roster's own row is the later record.
            expect(h.auth.currentUser?.roleId).toBe(7);
            expect(h.members.allUsers).toHaveLength(2);
            expect(h.members.allUsers.find((u) => u.id === 5)).toMatchObject({ timezone: 'Asia/Tokyo', roleId: 7 });
        });

    it.each([['a Client with no roster', false], ['a member on the roster', true]])('a save\'s slow read begun before a role sync never puts the old role back: %s', async (_name, roster) => {
        const old = roster ? { role: 'Member', roleId: 4 } : { role: 'Client', roleId: 1, permissions: ['request:create'] };
        await boot({ currentUser: member(5, old), ...(roster ? { users: [member(5, old), member(6)] } : { users: undefined }) });
        api.next.user_detail = [{ ms: 700, value: member(5, { ...old, timezone: 'Asia/Tokyo' }) }];
        await act(async () => { void h.auth.updateUserPreferences({ timezone: 'Asia/Tokyo' }); });
        await settle(80);
        const promoted = member(5, { role: 'Dispatcher', roleId: 7, timezone: 'Asia/Tokyo' });
        api.boot = { ...api.boot, currentUser: promoted, users: [promoted, member(6)] };
        api.self = promoted;
        await act(async () => { void h.auth.syncCurrentUserRoles(); });
        await settle(10_000);
        expect(h.auth.currentUser).toMatchObject({ roleId: 7, timezone: 'Asia/Tokyo' });
        expect(h.auth.currentUser?.permissions).toEqual(STAFF);
        expect(h.members.allUsers.find((u) => u.id === 5)).toMatchObject({ roleId: 7 });
    });

    it('a signal\'s slow read begun before a save never takes the save back', async () => {
        await boot();
        api.onWrite = (a, p) => { if (a === 'user:update_home_layout') api.self = { ...api.self, homeLayout: p.layout }; };
        api.next.user_detail = [{ ms: 500, value: member(5) }, { ms: 500, value: member(5) }];
        await act(async () => { api.fire?.('user_update', { userId: 5 }); });
        await settle(10);
        await act(async () => { void h.auth.updateHomeLayout(LAYOUT); });
        await settle(5_000);
        expect(h.auth.currentUser?.homeLayout).toEqual(LAYOUT);
        expect(h.members.allUsers.find((u) => u.id === 5)).toMatchObject({ homeLayout: LAYOUT });
    });

    it('a roster read (main) already out does not put the roster\'s own row back', async () => {
        await boot();
        savePrefs();
        api.subsets.main = { users: [member(5), member(6, { name: 'M6 renamed' })] };
        await act(async () => { void h.data.refreshMainState(); });
        await settle(20);
        await act(async () => { void h.auth.updateUserPreferences({ timezone: 'Asia/Tokyo' }); });
        await settle(2_000);
        expect(h.members.allUsers.find((u) => u.id === 5)).toMatchObject({ timezone: 'Asia/Tokyo' });
        expect(h.members.allUsers.find((u) => u.id === 6)).toMatchObject({ name: 'M6 renamed' });
    });
});

// ── Second verify fixes ────────────────────────────────────────────────────────────────────────────────────────────────────
describe('a note on a request: never twice, and never off the log', () => {
    afterEach(() => { vi.restoreAllMocks(); });
    const STAMP = '2026-11-24T08:00:00.000Z';
    const entry = (status: string, note: string | null, n: number, clientVisible: boolean) => ({ status, updatedAt: `2026-11-24T08:0${n}:00.000Z`, updatedBy: { id: 5, name: 'M5' }, note, clientVisible });
    const row = (clientId: number, status: string, notes: string[], visible: boolean) => {
        const history = [entry('Accepted', null, 0, visible), ...notes.map((n, i) => entry('Accepted', n, i + 1, visible))];
        return {
            id: 'SR-1', status, clientId, client: { id: clientId, name: 'Cara', rsiHandle: 'c', avatarUrl: '', reputation: 10, createdAt: STAMP }, updatedAt: STAMP, createdAt: STAMP, serviceType: 'Medical', location: 'Yela',
            description: 'd', urgency: 'Medium', threatLevel: 'None', rated: false, assignedMembers: [], assignedMemberIds: [], statusHistory: history,
        };
    };
    const WORDS = 'Fuel low at Yela';
    const SCREENS = {
        thread: {
            boot: { currentUser: member(5, { role: 'Client', roleId: 1, permissions: ['request:create', 'request:cancel', 'request:rate'] }), users: undefined },
            draw: () => <ClientThreadView request={h.reqs.hydratedServiceRequests[0] as never} onBack={() => undefined} openRateRequestModal={() => undefined} />,
            clientId: 5, visible: true, entries: 'thread-entry',
            press: (box: HTMLTextAreaElement) => fireEvent.submit(box.closest('form') as HTMLFormElement),
        },
        log: {
            boot: (() => { const me = member(5, { permissions: [...STAFF, 'request:update', 'request:start', 'request:accept', 'request:complete', 'request:manage_responders'] }); return { currentUser: me, users: [me, member(6)] }; })(),
            draw: () => <ServiceRequestDetailView request={h.reqs.hydratedServiceRequests[0] as never} onBack={() => undefined} openCompleteModal={() => undefined} openRateRequestModal={() => undefined} openAddResponderModal={() => undefined} openUpdateStatusModal={() => undefined} openTriageModal={() => undefined} openDispatchModal={() => undefined} />,
            clientId: 8, visible: false, entries: 'log-entry',
            press: (box: HTMLTextAreaElement) => fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true }),
        },
    } as const;
    /** The screen over the real providers and a server that answers each act, and each row read, in the time given. */
    const open = async (name: keyof typeof SCREENS, t: { noteMs: number; tail?: number; signal?: boolean; startMs?: number; reads: number[] }) => {
        const screen = SCREENS[name];
        await boot({ ...screen.boot, requests: [row(screen.clientId, 'Accepted', [], screen.visible)] });
        let status = 'Accepted';
        const notes: string[] = [];
        const sync = () => { api.rows['SR-1'] = row(screen.clientId, status, notes, screen.visible); api.subsets.requests = { requests: [row(screen.clientId, status, notes, screen.visible)] }; };
        sync();
        const { default: service } = await import('../services/apiService');
        vi.spyOn(service, 'rpc').mockImplementation(async (a: string, p: unknown) => {
            api.calls.push({ t: Date.now(), n: 'RPC ' + a });
            const note = a === 'request:client_note' || a === 'request:add_note';
            await new Promise((r) => setTimeout(r, note ? t.noteMs : t.startMs ?? 60));
            if (note) notes.push(String((p as { note: string }).note));
            if (a === 'request:start') status = 'In-Progress';
            sync();
            if (note && t.signal) api.fire?.('request_update', { requestId: 'SR-1', status });
            if (note) await new Promise((r) => setTimeout(r, t.tail ?? 0));
            return { data: {} } as never;
        });
        slot.draw = screen.draw;
        await act(async () => { slot.redraw(); });
        await settle(1_000);
        const box = document.querySelector('textarea') as HTMLTextAreaElement;
        await act(async () => { fireEvent.change(box, { target: { value: WORDS } }); });
        api.next.request_detail = t.reads.map((ms) => ({ ms }));
        api.calls = [];
        const drawn = () => [...document.querySelectorAll(`[data-testid="${screen.entries}"]`)].filter((e) => (e.textContent ?? '').includes(WORDS)).length;
        return { drawn, press: async () => { await act(async () => { screen.press(box); }); } };
    };
    /** Every value `read` took from the press on, `at` run when its time comes. */
    const follow = async (read: () => unknown, ms: number, when = -1, then: () => void = () => undefined) => {
        const seen: unknown[] = [];
        for (let t = 0; t < ms; t += 10) {
            if (t === when) await act(async () => { then(); });
            const v = read();
            if (seen.length === 0 || JSON.stringify(seen.at(-1)) !== JSON.stringify(v)) seen.push(v);
            await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        }
        return seen;
    };

    // [screen, the answer after the signal, the signal's read, the note's own read]: the signal's lands first, with the note in it.
    it.each<[keyof typeof SCREENS, number, number, number]>([
        ['thread', 40, 300, 300], ['thread', 40, 300, 420], ['thread', 150, 250, 300], ['thread', 400, 250, 300], ['thread', 40, 420, 300],
        ['log', 40, 300, 300], ['log', 40, 300, 420], ['log', 400, 250, 300],
    ])('%s: answered %i ms after its signal, the signal\'s read %i and its own %i: the words stand once throughout', async (name, tail, signalMs, ownMs) => {
        const s = await open(name, { noteMs: 200, tail, signal: true, reads: [signalMs, ownMs] });
        await s.press();
        expect(await follow(s.drawn, 4_000)).toEqual([1]);
        expect(names()).toEqual([name === 'thread' ? 'RPC request:client_note' : 'RPC request:add_note', 'request_detail:SR-1', 'request_detail:SR-1', 'requests']);
        expect(document.querySelector('[data-testid="thread-sending"], [data-testid="log-sending"]')).toBeNull();
    });

    // Start answered while the note's own read is out refuses that read: the note waits for Start's, which holds both.
    it.each([[300, 250, 450, 350], [200, 200, 400, 250], [200, 150, 400, 400], [300, 600, 400, 200], [300, 900, 400, 0]])(
        'the log: a note answered in %i and Start in %i, reads of %i, Start pressed at %i: the entry never leaves', async (noteMs, startMs, idMs, gap) => {
            const s = await open('log', { noteMs, startMs, reads: [idMs, idMs] });
            await s.press();
            const seen = await follow(() => [s.drawn(), h.reqs.hydratedServiceRequests[0]?.status], 4_000, gap, () => { void h.reqs.startMission('SR-1'); });
            expect(seen.map((v) => (v as unknown[])[0])).toEqual(seen.map(() => 1));
            expect(seen.at(-1)).toEqual([1, 'In-Progress']);
            // No read more than the two acts' own: the refused one waits for the other.
            expect(names().filter((n) => n === 'request_detail:SR-1')).toHaveLength(2);
            expect(document.querySelector('[data-testid="log-sending"]')).toBeNull();
        });
});

describe('a by-id read an act\'s answer refused', () => {
    const row = (status: string) => ({ id: 'SR-1', status, clientId: 8, updatedAt: '2026-11-24T08:00:00.000Z' });
    it('asks again when no later read of the row is out, and resolves with the row landed', async () => {
        await boot({ requests: [row('Accepted')] });
        api.subsets.requests = { requests: [] };
        // The door's read, the act's own (which fails, and whose list no longer carries the row), and the one asked again.
        api.next.request_detail = [{ ms: 600, value: row('Accepted') }, { ms: 50, fail: true }, { ms: 90, value: row('In-Progress') }];
        let landed: unknown = 'unset';
        await act(async () => { void h.data.readEntityNow('requests', 'SR-1').then((v: unknown) => { landed = v; }); });
        await act(async () => { void h.reqs.startMission('SR-1'); });
        await settle(680);
        expect(landed).toBe('unset');
        await settle(100);
        expect(landed).toEqual(row('In-Progress'));
        expect(h.reqs.hydratedServiceRequests[0]?.status).toBe('In-Progress');
        expect(names().filter((n) => n === 'request_detail:SR-1')).toHaveLength(3);
    });

    it('rejects when the read it waits for fails: its caller reads the list', async () => {
        await boot({ requests: [row('Accepted')] });
        api.subsets.requests = { requests: [row('In-Progress')] };
        api.next.request_detail = [{ ms: 150, value: row('Accepted') }, { ms: 400, fail: true }];
        api.next.requests = [{ ms: 2_000 }, { ms: 2_000 }];
        let failed: unknown = 'unset';
        await act(async () => { h.data.readEntityNow('requests', 'SR-1').catch((e: unknown) => { failed = e; }); });
        await act(async () => { void h.reqs.startMission('SR-1'); });
        await settle(5_000);
        expect(failed).toBeInstanceOf(Error);
        expect(h.reqs.hydratedServiceRequests[0]?.status).toBe('In-Progress');
        // Asked of nobody again: the two reads, and the list.
        expect(names().filter((n) => n === 'request_detail:SR-1')).toHaveLength(2);
    });
});

describe('an older list and a newer boot', () => {
    const MEMBER = ['request:create', 'operations:view'];
    const me = (over: Record<string, unknown> = {}) => member(5, { permissions: MEMBER, ...over });
    const counts = (n: number) => Object.fromEntries(REQUEST_TABS.map((t) => [t.key, n]));
    const promoted = member(5, { role: 'Dispatcher', roleId: 7 });
    const meta = (returned: number) => ({ cap: 100, returned, saturated: false, oldestIncludedAt: null, oldestIncludedId: null });
    const newBoot = () => ({
        ...api.boot, currentUser: promoted, users: [promoted, member(6)], usersMeta: meta(2), ranks: [{ id: 'r-new' }], requests: [{ id: 'SR-9', status: 'Submitted' }], requestCounts: counts(9), requestsMeta: meta(1),
        operations: [{ id: OP, name: 'OP KESTREL', status: 'Scheduled', participants: [], log: [] }], operationTemplates: [{ id: 't-new' }],
    });
    const held = () => ({
        role: h.auth.currentUser?.roleId, perms: h.auth.currentUser?.permissions?.length, roster: h.members.allUsers.find((u) => u.id === 5)?.roleId, rosterState: h.members.rosterState, usersMeta: h.members.usersMeta?.returned, ranks: h.members.ranks.map((r) => r.id),
        requests: h.reqs.hydratedServiceRequests.map((r) => r.id), counts: h.reqs.requestCounts, window: h.reqs.requestsMeta?.returned,
        ops: h.ops.operations.map((o) => o.id), opsUnavailable: h.ops.operationsUnavailable, templates: h.ops.operationTemplates.map((t) => t.id),
    });

    it.each(['main', 'requests', 'operations'])('%s already out when a role sync\'s boot lands stands aside whole: rows, counts, templates and meta', async (subset) => {
        await boot({ currentUser: me(), users: [me(), member(6)] });
        api.subsets = {
            main: { users: [me(), member(6), member(7)], usersMeta: meta(3), ranks: [{ id: 'r-old' }] },
            requests: { requests: [], counts: counts(0), _meta: meta(0) },
            operations: { operations: [], operationTemplates: [{ id: 't-old' }] },
        };
        api.next[subset] = [{ ms: 1_900 }];
        await act(async () => { void (subset === 'main' ? h.data.refreshMainState() : subset === 'requests' ? h.data.refreshRequests() : h.data.refreshOperations()); });
        await settle(100);
        api.self = promoted;
        api.boot = newBoot();
        await act(async () => { void h.auth.syncCurrentUserRoles(); });
        await settle(1_000);
        const landed = held();
        expect(landed).toMatchObject({ role: 7, perms: STAFF.length, roster: 7, rosterState: 'loaded', usersMeta: 2, ranks: ['r-new'], requests: ['SR-9'], counts: counts(9), window: 1, ops: [OP], opsUnavailable: false, templates: ['t-new'] });
        await settle(30_000);
        expect(held()).toEqual(landed);
        // The next read of that subset, begun after the boot, lands as it comes.
        await act(async () => { void (subset === 'main' ? h.data.refreshMainState() : subset === 'requests' ? h.data.refreshRequests() : h.data.refreshOperations()); });
        await settle(3_000);
        if (subset === 'main') expect(held()).toMatchObject({ usersMeta: 3, ranks: ['r-old'] });
        if (subset === 'requests') expect(held()).toMatchObject({ requests: [], counts: counts(0), window: 0 });
        if (subset === 'operations') expect(held()).toMatchObject({ ops: [], templates: ['t-old'] });
    });

    it('a boot older than a list that has landed leaves that list, with its counts, and lands the rest', async () => {
        await boot({ currentUser: me(), users: [me(), member(6)] });
        api.boot = newBoot();
        api.subsets.requests = { requests: [{ id: 'SR-10', status: 'Submitted' }], counts: counts(10), _meta: meta(10) };
        await act(async () => { void h.auth.refreshUser(); });
        await settle(20);
        await act(async () => { void h.data.refreshRequests(); });
        await settle(3_000);
        expect(held()).toMatchObject({ role: 7, roster: 7, requests: ['SR-10'], counts: counts(10), window: 10, ops: [OP], templates: ['t-new'] });
    });
});

// JSON drops an empty field, so a self read whose unit, rank or position was cleared carries none of it; the session takes the
// read's (none), never the one held from before, by a signal's read and by a save's.
describe('a cleared unit, rank or position leaves the own record', () => {
    const UNIT = { id: 5, name: 'Wing' };
    const RANK = { id: 3, name: 'Ensign' };
    const POSITION = { id: 9, name: 'Quartermaster' };
    const placed = () => member(5, { unit: UNIT, rank: RANK, position: POSITION, positions: [POSITION] });

    it.each([['with a roster', true], ['a session with no roster', false]])('a user_update whose read has no unit, rank or position: %s', async (_name, roster) => {
        await boot({ currentUser: placed(), users: roster ? [placed(), member(6)] : undefined });
        expect(h.auth.currentUser).toMatchObject({ unit: UNIT, rank: RANK, position: POSITION });
        api.self = member(5);
        await act(async () => { api.fire?.('user_update', { userId: 5 }); });
        await settle(3_000);
        expect(h.auth.currentUser?.unit).toBeUndefined();
        expect(h.auth.currentUser?.rank).toBeUndefined();
        expect(h.auth.currentUser?.position).toBeUndefined();
        expect(h.auth.currentUser?.rsiHandle).toBe('m5');
    });

    it('the same through a save\'s own read (readSelf); what the read carries is still landed', async () => {
        await boot({ currentUser: placed(), users: undefined });
        api.self = member(5, { timezone: 'Asia/Tokyo', unit: UNIT });
        await run(() => h.auth.updateUserPreferences({ timezone: 'Asia/Tokyo' }));
        expect(h.auth.currentUser).toMatchObject({ timezone: 'Asia/Tokyo', unit: UNIT });
        expect(h.auth.currentUser?.rank).toBeUndefined();
        expect(h.auth.currentUser?.position).toBeUndefined();
    });
});
