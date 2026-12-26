import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import type { FakeLiveStream } from './helpers/fakeLiveClient';

// =============================================================================
// A signal is never lost, and never a storm
// =============================================================================
// The real DataCoreProvider and DataProvider (and the feature contexts between them) over the fake live stream, the real
// apiService over a scripted fetch: a signal is fired, its read answers what the test says, and what is read after it and
// what lands is asserted.
//   (a) a signal's read that failed is asked again once, jittered, through the subset's own cooldown;
//   (b) the relays never drop a record's id: the trailing call names none, and distinct operation alerts all go through.
// =============================================================================

const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));
vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), rt));
window.matchMedia = window.matchMedia ?? ((() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never);

const { UIProvider } = await import('../contexts/UIContext');
const { DataCoreProvider, useDataCore } = await import('../contexts/DataCoreContext');
const { MembersProvider, useMembers } = await import('../contexts/MembersContext');
const { ConfigProvider } = await import('../contexts/ConfigContext');
const { OperationsProvider } = await import('../contexts/OperationsContext');
const { IntelProvider } = await import('../contexts/IntelContext');
const { HRProvider } = await import('../contexts/HRContext');
const { WarehouseProvider } = await import('../contexts/WarehouseContext');
const { FleetProvider } = await import('../contexts/FleetContext');
const { GovernmentProvider } = await import('../contexts/GovernmentContext');
const { RequestsProvider, useRequests } = await import('../contexts/RequestsContext');
const { AnnouncementsProvider } = await import('../contexts/AnnouncementsContext');
const { FinancesProvider } = await import('../contexts/FinancesContext');
const { QuartermasterProvider } = await import('../contexts/QuartermasterContext');
const { DataProvider, useData } = await import('../contexts/DataContext');
const { STAFF_JOIN_PERMS } = await import('../contexts/DataCoreContext');
const { hearsDiagram } = await import('../components/views/fleet/diagrams/canvasModel');
const { heardByOperation } = await import('../components/views/operations/debrief/debriefClient');
type DutyBoard = { onDutyCount?: number } | null;

interface Handle {
    core: ReturnType<typeof useDataCore>;
    members: { dutyBoard?: DutyBoard } & Record<string, unknown>;
    reqs: { hydratedServiceRequests: Array<{ id: string; status?: string }> };
    data: { refreshRequests: () => Promise<void>; refreshWiki: (o?: { onFailed?: () => void }) => Promise<void> };
}
let h: Handle;
const Probe: React.FC = () => {
    const v = { core: useDataCore(), members: useMembers(), reqs: useRequests(), data: useData() } as unknown as Handle;
    React.useLayoutEffect(() => { h = v; });
    return null;
};
const PROVIDERS = [
    UIProvider, DataCoreProvider, MembersProvider, ConfigProvider, OperationsProvider, IntelProvider, HRProvider, WarehouseProvider,
    FleetProvider, GovernmentProvider, RequestsProvider, AnnouncementsProvider, FinancesProvider, QuartermasterProvider, DataProvider,
] as Array<React.ComponentType<{ children: React.ReactNode }>>;
const tree = () => PROVIDERS.reduceRight<React.ReactNode>((kids, P) => <P>{kids}</P>, <Probe />);

type Answer = { status: number; body?: unknown; headers?: Record<string, string> } | 'network';
/** Answers by subset, taken in order; the last one stands. None: 200 `{}`. */
let script: Record<string, Answer[]>;
let reads: Array<{ at: number; subset: string }>;
let held: Record<string, Array<() => void>>;
/** Subsets whose answers wait for `release`. */
let holding: Set<string>;

const readsOf = (subset: string) => reads.filter((r) => r.subset === subset);

async function fakeFetch(input: RequestInfo | URL): Promise<Response> {
    const url = String(input);
    const subset = /[?&]subset=([^&]+)/.exec(url)?.[1] ?? url;
    reads.push({ at: Date.now(), subset });
    const list = script[subset] ?? [];
    const answer: Answer = (list.length > 1 ? list.shift() : list[0]) ?? { status: 200, body: {} };
    if (holding.has(subset)) await new Promise<void>((r) => { (held[subset] ??= []).push(r); });
    if (answer === 'network') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status, headers: answer.headers });
}

const live = (): FakeLiveStream => (rt.channels as FakeLiveStream[]).filter((c) => c.name === 'live').at(-1)!;
const fire = async (event: string, payload: unknown) => { await act(async () => { live().handlers.get(event)?.({ payload }); }); };
const settle = async (ms: number) => { for (let i = 0; i < ms; i += 100) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(100, ms - i)); }); };

let visibility: DocumentVisibilityState;

async function boot() {
    render(tree());
    await act(async () => {
        h.core.registerViewPermissions([...STAFF_JOIN_PERMS, 'operations:view', 'fleet:view', 'wiki:view', 'request:dispatch'], false, 5);
        await h.core.notifyDbConnected('11111111-1111-4111-8111-111111111111');
    });
    await settle(15_000);
    reads = [];
}

beforeEach(() => {
    rt.channels = [];
    script = {};
    reads = [];
    held = {};
    holding = new Set();
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    vi.useFakeTimers({ shouldAdvanceTime: false });
    vi.setSystemTime(new Date('2026-11-24T10:00:00Z'));
    vi.stubGlobal('fetch', fakeFetch);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // The spread's middle (a retry 4 s after the failure): the ends are tests/readRetry.test.ts's.
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Reflect.deleteProperty(document, 'visibilityState');
});

/** No stretch of a subset's reads holds more than one a cooldown window, plus one: what its signals alone may spend. */
function cooled(subset: string) {
    const at = readsOf(subset).map((r) => r.at);
    expect(at.length, `${subset} was read`).toBeGreaterThan(0);
    for (let i = 0; i < at.length; i++) {
        for (let j = i; j < at.length; j++) {
            const most = Math.floor((at[j] - at[i]) / 10_000) + 2;
            if (j - i + 1 > most) throw new Error(`${subset}: ${j - i + 1} reads in ${at[j] - at[i]} ms, ${most} at most`);
        }
    }
}

const BOARD = (n: number) => ({ duty: { mode: 'availability', onDutyCount: n, shifts: [] } });
const fails = (status: number, more: Partial<Exclude<Answer, 'network'>> = {}): Answer => ({ status, body: { message: 'no' }, ...more });

describe('(a) a signal\'s read that failed is asked again', () => {
    it('a 503 on the duty board: read again inside 6 s, and it lands', async () => {
        await boot();
        script.duty = [fails(503), { status: 200, body: BOARD(4) }];
        await fire('duty_update', { part: 'board' });
        await settle(6_100);
        expect(readsOf('duty')).toHaveLength(2);
        expect(readsOf('duty')[1].at - readsOf('duty')[0].at).toBe(4_000);
        expect(JSON.stringify(h.members)).toContain('"onDutyCount":4');
        await settle(120_000);
        expect(readsOf('duty'), 'it landed: no more').toHaveLength(2);
    });

    it.each([['429', fails(429)], ['500', fails(500)], ['504', fails(504)], ['the network', 'network' as const]])('%s on a whole list: read again', async (_n, answer) => {
        await boot();
        script.main = [answer, { status: 200 }];
        await fire('settings_update', {});
        await settle(8_000);
        expect(readsOf('main')).toHaveLength(2);
    });

    it('a Retry-After is waited out, then the spread', async () => {
        await boot();
        script.duty = [fails(429, { headers: { 'Retry-After': '30' } }), { status: 200 }];
        await fire('duty_update', { part: 'board' });
        await settle(29_000);
        expect(readsOf('duty')).toHaveLength(1);
        await settle(6_000);
        expect(readsOf('duty')).toHaveLength(2);
    });

    it('two in a row and no more; the next signal reads, and its own failure is asked again', async () => {
        await boot();
        script.duty = [fails(503)];
        await fire('duty_update', { part: 'board' });
        await settle(120_000);
        // The second waits for the window the first brought forward (20 s) and has its own spread: tabs never meet at the end.
        const [t0] = readsOf('duty').map((r) => r.at);
        expect(readsOf('duty').map((r) => r.at - t0)).toEqual([0, 4_000, 22_000]);
        await fire('duty_update', { part: 'board' });
        await settle(120_000);
        expect(readsOf('duty')).toHaveLength(6);
    });

    it('a retry that lands ends the row: the next signal\'s failure has its own two', async () => {
        await boot();
        script.duty = [fails(503), { status: 200, body: BOARD(1) }, fails(503)];
        await fire('duty_update', { part: 'board' });
        await settle(30_000);
        expect(readsOf('duty')).toHaveLength(2);
        await fire('duty_update', { part: 'board' });
        await settle(120_000);
        expect(readsOf('duty')).toHaveLength(5);
    });

    it('the live bulletins are asked again, and nothing else of Intelligence is read with them', async () => {
        await boot();
        script.intel_bulletins = [fails(503), { status: 200, body: { intelBulletins: [] } }];
        await fire('bulletin_update', { bulletinId: 'b' });
        await settle(6_100);
        expect(readsOf('intel_bulletins')).toHaveLength(2);
        await settle(120_000);
        expect(readsOf('intel_bulletins')).toHaveLength(2);
        expect(readsOf('intel_index')).toHaveLength(0);
        expect(readsOf('intel_advisories')).toHaveLength(0);
    });

    it.each([401, 403, 404, 410, 400, 409])('a %i is an answer: never asked again', async (status) => {
        await boot();
        script.duty = [fails(status)];
        await fire('duty_update', { part: 'board' });
        await settle(120_000);
        expect(readsOf('duty')).toHaveLength(1);
    });

    it('nor a ban (403 ORG_BANNED) nor a closed platform (503 PLATFORM_CLOSED)', async () => {
        await boot();
        script.duty = [fails(403, { body: { code: 'ORG_BANNED', message: 'no' } })];
        script.main = [fails(503, { body: { code: 'PLATFORM_CLOSED', message: 'closed' } })];
        await fire('duty_update', { part: 'board' });
        await fire('settings_update', {});
        await settle(120_000);
        expect(readsOf('duty')).toHaveLength(1);
        expect(readsOf('main')).toHaveLength(1);
    });

    it('a forced read keeps its own rule: nothing is asked again', async () => {
        await boot();
        script.requests = [fails(503)];
        const onFailed = vi.fn();
        script.wiki = [fails(503)];
        await act(async () => { await Promise.all([h.data.refreshRequests(), h.data.refreshWiki({ onFailed })]); });
        await settle(120_000);
        expect(readsOf('requests')).toHaveLength(1);
        expect(readsOf('wiki')).toHaveLength(1);
        expect(onFailed).toHaveBeenCalledTimes(1);
    });

    it('a lazy subset never opened reads nothing, so nothing is asked again', async () => {
        await boot();
        script.wiki = [fails(503)];
        await fire('wiki_update', { part: 'tree' });
        await settle(60_000);
        expect(readsOf('wiki')).toHaveLength(0);
    });

    // A read that fails in a hidden tab is armed too, and waits until the tab is shown.
    it('a hidden tab: armed, nothing read while hidden; one armed before it hid waits until the tab is shown too', async () => {
        await boot();
        visibility = 'hidden';
        script.duty = [fails(503), { status: 200, body: BOARD(2) }];
        await fire('duty_update', { part: 'board' });
        await settle(60_000);
        expect(readsOf('duty'), 'failed hidden').toHaveLength(1);
        visibility = 'visible';
        await settle(6_100);
        expect(readsOf('duty'), 'failed hidden, read once shown').toHaveLength(2);

        script.duty = [fails(503)];
        reads = [];
        reads = [];
        await fire('duty_update', { part: 'board' });
        await settle(500);
        visibility = 'hidden';
        await settle(20_000);
        expect(readsOf('duty'), 'hidden before it fell due').toHaveLength(1);
        script.duty = [{ status: 200, body: BOARD(2) }];
        visibility = 'visible';
        await settle(6_100);
        expect(readsOf('duty'), 'shown again').toHaveLength(2);
    });

    it('degraded mode: no retry runs, and one armed before the stream dropped does not either', async () => {
        await boot();
        live().state = 'degraded';
        script.duty = [fails(503)];
        await fire('duty_update', { part: 'board' });
        await settle(60_000);
        expect(readsOf('duty')).toHaveLength(1);

        live().state = 'open';
        reads = [];
        await fire('duty_update', { part: 'board' });
        await settle(500);
        live().state = 'connecting';
        await settle(60_000);
        expect(readsOf('duty'), 'the stream dropped: its recovery reads').toHaveLength(1);
    });

    it('a newer read landed: the retry is dropped', async () => {
        await boot();
        script.requests = [fails(503), { status: 200, body: { requests: [{ id: 'SR-1', status: 'Accepted' }] } }];
        await fire('request_update', {});
        await settle(1_000);
        expect(readsOf('requests')).toHaveLength(1);
        await act(async () => { await h.data.refreshRequests(); });
        await settle(60_000);
        expect(readsOf('requests')).toHaveLength(2);
        expect(h.reqs.hydratedServiceRequests.map((r) => r.status)).toEqual(['Accepted']);
    });

    it('a retry never overtakes a newer read: its late answer lands nothing', async () => {
        await boot();
        script.requests = [fails(503), { status: 200, body: { requests: [{ id: 'SR-1', status: 'Submitted' }] } }, { status: 200, body: { requests: [{ id: 'SR-1', status: 'Accepted' }] } }];
        await fire('request_update', {});
        holding.add('requests');
        await settle(6_100);
        expect(readsOf('requests'), 'the retry is out').toHaveLength(2);
        let acted: Promise<void> = Promise.resolve();
        await act(async () => { acted = h.data.refreshRequests(); });
        expect(readsOf('requests')).toHaveLength(3);
        const [retry, forced] = held.requests;
        await act(async () => { forced(); await acted; });
        await act(async () => { retry(); await vi.advanceTimersByTimeAsync(1); });
        expect(h.reqs.hydratedServiceRequests.map((r) => r.status)).toEqual(['Accepted']);
    });

    it('a failed read that a newer one has overtaken arms nothing', async () => {
        await boot();
        script.requests = [fails(503), { status: 200, body: { requests: [] } }];
        holding.add('requests');
        await fire('request_update', {});
        let acted: Promise<void> = Promise.resolve();
        await act(async () => { acted = h.data.refreshRequests(); });
        const [first, second] = held.requests;
        await act(async () => { second(); await acted; });
        holding.clear();
        await act(async () => { first(); await vi.advanceTimersByTimeAsync(1); });
        await settle(60_000);
        expect(readsOf('requests')).toHaveLength(2);
    });

    it('never a storm: under a steady signal and a server that keeps failing, the rate is what the cooldown allows', async () => {
        await boot();
        script.duty = [fails(503)];
        for (let i = 0; i < 60; i++) { await fire('duty_update', { part: 'board' }); await settle(1_000); }
        // The cooldown alone: one at once and one trailing each 10 s. The trailing read a signal already owes is the retry.
        expect(readsOf('duty').length).toBeLessThanOrEqual(7);
        cooled('duty');
    });

    describe.each([['the middle of the spread', 0.5], ['its least', 0], ['its most', 1]])('never a storm, at %s: five minutes, a signal every', (_n, at) => {
        const gaps = [1_000, 2_500, 4_000, 5_000, 6_000, 8_000, 9_000, 12_000];
        it.each(gaps)('%i ms, a list that keeps failing', async (gap) => {
            await boot();
            vi.spyOn(Math, 'random').mockReturnValue(at);
            script.duty = [fails(503)];
            for (let t = 0; t < 300_000; t += gap) { await fire('duty_update', { part: 'board' }); await settle(gap); }
            cooled('duty');
        });
        it.each(gaps)('%i ms, by-id reads and their list failing', async (gap) => {
            await boot();
            vi.spyOn(Math, 'random').mockReturnValue(at);
            script.request_detail = [fails(503)];
            script.requests = [fails(503)];
            for (let t = 0, i = 0; t < 300_000; t += gap, i++) { await fire('request_update', { requestId: `SR-${i}` }); await settle(gap); }
            cooled('requests');
        });
        it.each(gaps)('%i ms, by-id reads failing and the roster answering every other time', async (gap) => {
            await boot();
            vi.spyOn(Math, 'random').mockReturnValue(at);
            script.user_detail = [fails(503)];
            script.main = Array.from({ length: 400 }, (_x, i): Answer => (i % 2 ? { status: 200, body: {} } : fails(503)));
            for (let t = 0, i = 0; t < 300_000; t += gap, i++) { await fire('user_update', { userId: 100 + i }); await settle(gap); }
            cooled('main');
        });
    });

    it('six kinds of signal, all failing: no more reads than the same signals make with nothing asked again', async () => {
        await boot();
        const kinds = ['request_detail', 'requests', 'user_detail', 'main', 'operation_detail', 'operations', 'duty', 'announcements', 'intel_bulletins', 'intel_index', 'intel_advisories'];
        for (const k of kinds) script[k] = [fails(503)];
        for (let i = 0; i < 12; i++) {
            await fire('request_update', { requestId: `SR-${i}` });
            await fire('user_update', { userId: i + 10 });
            await fire('operation_update', { operationId: `op-${i}` });
            await fire('duty_update', { part: 'board' });
            await fire('announcement_update', {});
            await fire('intel_update', { subjectId: 's' });
            await settle(5_000);
        }
        // Counted over the base (395da335): 92.
        expect(reads.length).toBeLessThanOrEqual(92);
    });

    it('a read the early retry brought forward is not read twice: what follows waits for that window\'s end', async () => {
        await boot();
        script.duty = [fails(503), { status: 200, body: BOARD(1) }];
        await fire('duty_update', { part: 'board' });
        await settle(5_000);
        await fire('duty_update', { part: 'board' });
        await settle(60_000);
        const t0 = readsOf('duty')[0].at;
        expect(readsOf('duty').map((r) => r.at - t0)).toEqual([0, 4_000, 20_000]);
    });

    it('an outage that goes on: the first retry is early, then the list is read every window, its last read landing', async () => {
        await boot();
        script.duty = [...Array.from({ length: 6 }, () => fails(503)), { status: 200, body: BOARD(7) }];
        for (let i = 0; i < 60; i++) { await fire('duty_update', { part: 'board' }); await settle(9_000); if (readsOf('duty').length >= 7) break; }
        const t0 = readsOf('duty')[0].at;
        expect(readsOf('duty').slice(0, 7).map((r) => r.at - t0)).toEqual([0, 4_000, 20_000, 30_000, 40_000, 50_000, 60_000]);
        await settle(100);
        expect(JSON.stringify(h.members)).toContain('"onDutyCount":7');
    });

    it('never a storm: sixty signals over twenty requests whose by-id reads are all limited', async () => {
        await boot();
        script.request_detail = [fails(429)];
        script.requests = [fails(429)];
        for (let i = 0; i < 60; i++) { await fire('request_update', { requestId: `SR-${i % 20}` }); await settle(1_000); }
        const lists = readsOf('requests').length;
        await settle(120_000);
        expect(readsOf('request_detail').length).toBeLessThanOrEqual(19);
        // Before: 7 (one at once, one trailing each 10 s). Never more; and once the signals stop, at most two more.
        expect(lists).toBeLessThanOrEqual(7);
        expect(readsOf('requests').length).toBeLessThanOrEqual(lists + 3);
    });
});

describe('(a) a signal owed a read is owed it until one lands', () => {
    const SR1: Answer = { status: 200, body: { requests: [{ id: 'SR-1', status: 'Accepted' }] } };
    const landed = () => h.reqs.hydratedServiceRequests.map((r) => r.status);

    it('a forced read that fails leaves a waiting retry standing', async () => {
        await boot();
        script.requests = [fails(503), fails(503), SR1];
        await fire('request_update', {});
        await settle(1_000);
        await act(async () => { await h.data.refreshRequests(); });
        await settle(3_100);
        expect(readsOf('requests')).toHaveLength(3);
        expect(landed()).toEqual(['Accepted']);
        await settle(120_000);
        expect(readsOf('requests')).toHaveLength(3);
    });

    it('a forced read that overtook a failed signal\'s read and failed too: it is asked again as that read', async () => {
        await boot();
        script.requests = [fails(503), fails(503), SR1];
        holding.add('requests');
        await fire('request_update', {});
        let acted: Promise<void> = Promise.resolve();
        await act(async () => { acted = h.data.refreshRequests(); });
        const [first, second] = held.requests;
        holding.clear();
        await act(async () => { first(); await vi.advanceTimersByTimeAsync(1); });
        await act(async () => { second(); await acted; });
        await settle(120_000);
        expect(readsOf('requests')).toHaveLength(3);
        expect(landed()).toEqual(['Accepted']);
    });

    it('so is one whose signal\'s read landed behind it and was thrown away', async () => {
        await boot();
        script.requests = [SR1, fails(503), SR1];
        holding.add('requests');
        await fire('request_update', {});
        let acted: Promise<void> = Promise.resolve();
        await act(async () => { acted = h.data.refreshRequests(); });
        const [first, second] = held.requests;
        holding.clear();
        await act(async () => { second(); await acted; });
        await act(async () => { first(); await vi.advanceTimersByTimeAsync(1); });
        expect(landed()).toEqual([]);
        await settle(120_000);
        expect(readsOf('requests')).toHaveLength(3);
        expect(landed()).toEqual(['Accepted']);
    });

    it('a forced read still out when the retry falls due is waited for: landed, nothing more; failed, read again', async () => {
        for (const fate of [SR1, fails(503)]) {
            await boot();
            script.requests = [fails(503), fate, SR1];
            await fire('request_update', {});
            await settle(1_000);
            holding.add('requests');
            let acted: Promise<void> = Promise.resolve();
            await act(async () => { acted = h.data.refreshRequests(); });
            await settle(6_000);
            expect(readsOf('requests'), 'never beside a read on its way').toHaveLength(2);
            holding.clear();
            await act(async () => { held.requests[0](); await acted; });
            await settle(120_000);
            expect(readsOf('requests')).toHaveLength(fate === SR1 ? 2 : 3);
            expect(landed()).toEqual(['Accepted']);
            cleanup();
            rt.channels = []; held = {};
        }
    });

    it('a signal\'s read that met a forced one just begun, which then fails, is asked again', async () => {
        await boot();
        script.requests = [{ status: 200, body: { requests: [] } }, fails(503), SR1];
        await fire('request_update', {});
        await settle(3_000);
        await fire('request_update', {});   // owed at 10 s
        await settle(6_000);
        holding.add('requests');
        let acted: Promise<void> = Promise.resolve();
        await act(async () => { acted = h.data.refreshRequests(); });   // 9 s
        await settle(1_500);
        expect(readsOf('requests'), 'the trailing read is the forced one').toHaveLength(2);
        holding.clear();
        await act(async () => { held.requests[0](); await acted; });
        await settle(60_000);
        expect(readsOf('requests')).toHaveLength(3);
        expect(landed()).toEqual(['Accepted']);
    });

    it('a refusal of the same list is an answer: the retry that waits is dropped', async () => {
        await boot();
        script.requests = [fails(503), fails(403)];
        await fire('request_update', {});
        await settle(1_000);
        await act(async () => { await h.data.refreshRequests(); });
        await settle(120_000);
        expect(readsOf('requests')).toHaveLength(2);
    });

    it('a patch that fails after a list begun since has failed leaves the list\'s retry standing', async () => {
        await boot();
        script.request_detail = [fails(503)];
        script.requests = [fails(503), SR1];
        holding.add('request_detail');
        await fire('request_update', { requestId: 'SR-1' });
        await settle(300);
        await fire('request_update', {});
        await settle(700);
        await act(async () => { held.request_detail[0](); await vi.advanceTimersByTimeAsync(1); });
        await settle(3_400);
        expect(readsOf('requests')).toHaveLength(2);
        expect(landed()).toEqual(['Accepted']);
    });

    it('two patches: the first one\'s retry, the list, failed, and the second fails behind it', async () => {
        await boot();
        script.request_detail = [fails(503)];
        script.requests = [fails(503), SR1];
        await fire('request_update', { requestId: 'SR-1' });
        holding.add('request_detail');
        await fire('request_update', { requestId: 'SR-2' });
        await settle(4_500);
        expect(readsOf('requests')).toHaveLength(1);
        await act(async () => { held.request_detail[0](); await vi.advanceTimersByTimeAsync(1); });
        await settle(60_000);
        expect(readsOf('requests')).toHaveLength(2);
        expect(landed()).toEqual(['Accepted']);
    });

    it.each([300, 4_000])('a forced list begun since the patch failed, the patch fails %i ms behind it: it falls back', async (later) => {
        await boot();
        script.request_detail = [fails(503)];
        script.requests = [fails(503), SR1];
        holding.add('request_detail');
        await fire('request_update', { requestId: 'SR-1' });
        await settle(300);
        await act(async () => { await h.data.refreshRequests(); });
        await settle(later);
        await act(async () => { held.request_detail[0](); await vi.advanceTimersByTimeAsync(1); });
        await settle(60_000);
        expect(readsOf('requests')).toHaveLength(2);
        expect(landed()).toEqual(['Accepted']);
    });

    it.each([2_500, 3_000, 3_500])('by-id reads failing every %i ms: the list, which answers, is read every window', async (gap) => {
        await boot();
        script.request_detail = [fails(503)];
        script.requests = [SR1];
        const t0 = Date.now();
        for (let t = 0, i = 0; t < 60_000; t += gap, i++) { await fire('request_update', { requestId: `SR-${i}` }); await settle(gap); }
        const at = readsOf('requests').map((r) => r.at - t0);
        expect(at.slice(0, 6)).toEqual([4_000, 14_000, 24_000, 34_000, 44_000, 54_000]);
        cooled('requests');
    });

    it('a Retry-After told again and again holds the list 60 s, never for ever', async () => {
        await boot();
        script.request_detail = [fails(503, { headers: { 'Retry-After': '30' } })];
        script.requests = [SR1];
        const t0 = Date.now();
        for (let i = 0; i < 30; i++) { await fire('request_update', { requestId: `SR-${i}` }); await settle(10_000); }
        const at = [0, ...readsOf('requests').map((r) => r.at - t0)];
        expect(at.length).toBeGreaterThan(4);
        // 60 s from the failure that armed it, which is at most one signal (10 s) after the list landed.
        for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeLessThanOrEqual(70_000);
    });
});

describe('(a) a by-id patch that failed', () => {
    it('a 429: its bundle is read once, after the spread, not at once', async () => {
        await boot();
        script.request_detail = [fails(429)];
        script.requests = [{ status: 200, body: { requests: [{ id: 'SR-9', status: 'Accepted' }] } }];
        await fire('request_update', { requestId: 'SR-9' });
        await settle(1_900);
        expect(readsOf('requests')).toHaveLength(0);
        await settle(4_300);
        expect(readsOf('requests')).toHaveLength(1);
        expect(h.reqs.hydratedServiceRequests.map((r) => r.status)).toEqual(['Accepted']);
        await settle(120_000);
        expect(readsOf('requests')).toHaveLength(1);
    });

    it('three rows that failed are one read of the bundle', async () => {
        await boot();
        script.request_detail = [fails(503)];
        for (const id of ['SR-1', 'SR-2', 'SR-3']) await fire('request_update', { requestId: id });
        await settle(60_000);
        expect(readsOf('request_detail')).toHaveLength(3);
        expect(readsOf('requests')).toHaveLength(1);
    });

    it('a bundle read begun since that landed has the row: dropped', async () => {
        await boot();
        script.request_detail = [fails(503)];
        await fire('request_update', { requestId: 'SR-1' });
        await settle(500);
        await act(async () => { await h.data.refreshRequests(); });
        await settle(60_000);
        expect(readsOf('requests')).toHaveLength(1);
    });

    it('a refusal falls back to the bundle at once, as it did, and is not asked again', async () => {
        await boot();
        script.request_detail = [fails(403)];
        script.requests = [fails(403)];
        await fire('request_update', { requestId: 'SR-1' });
        await settle(100);
        expect(readsOf('requests')).toHaveLength(1);
        await settle(120_000);
        expect(readsOf('requests')).toHaveLength(1);
    });

    it('nor is it read again, hidden or not, where a bundle begun since has landed', async () => {
        await boot();
        script.request_detail = [fails(503)];
        holding.add('request_detail');
        await fire('request_update', { requestId: 'SR-1' });
        await settle(300);
        await act(async () => { await h.data.refreshRequests(); });
        await settle(3_000);
        visibility = 'hidden';
        await act(async () => { held.request_detail[0](); await vi.advanceTimersByTimeAsync(1); });
        await settle(60_000);
        expect(readsOf('requests')).toHaveLength(1);
    });

    // hidden, the fall back is the retry, which waits until the tab is shown (no list read while hidden).
    it('a hidden tab: the fall back waits until the tab is shown, then reads the list once', async () => {
        await boot();
        visibility = 'hidden';
        script.request_detail = [fails(503)];
        await fire('request_update', { requestId: 'SR-1' });
        await settle(60_000);
        expect(readsOf('requests')).toHaveLength(0);
        visibility = 'visible';
        await settle(6_100);
        expect(readsOf('requests')).toHaveLength(1);
    });
});

describe('(b) a relay never drops a record\'s id', () => {
    const record = (name: string) => {
        const seen: unknown[] = [];
        const on = (e: Event) => { seen.push((e as CustomEvent).detail); };
        window.addEventListener(name, on);
        return { seen, off: () => window.removeEventListener(name, on) };
    };

    it('operations B, B, B, A, B in one window: the page open on A hears the trailing call, which names none', async () => {
        await boot();
        const r = record('app:realtime:operation-detail-refresh');
        for (const id of ['B', 'B', 'B', 'A', 'B']) await fire('operation_update', { operationId: id, secret: 'never rides' });
        expect(r.seen).toEqual([{ operationId: 'B' }, { operationId: 'B' }, { operationId: 'B' }]);
        await settle(10_100);
        expect(r.seen).toHaveLength(4);
        expect(r.seen[3]).toEqual({});
        expect(r.seen.filter((d) => heardByOperation(d, 'A'))).toHaveLength(1);
        r.off();
    });

    it('whatever the ids, three a window and one trailing', async () => {
        await boot();
        const ops = record('app:realtime:operation-detail-refresh');
        const fleet = record('app:realtime:fleet-update');
        for (let i = 0; i < 60; i++) { await fire('operation_update', { operationId: `op-${i}` }); await fire('fleet_update', { userShipId: i }); }
        expect(ops.seen).toHaveLength(3);
        expect(fleet.seen).toHaveLength(3);
        await settle(10_100);
        expect(ops.seen).toHaveLength(4);
        expect(fleet.seen).toHaveLength(4);
        ops.off(); fleet.off();
    });

    it('fleet: the trailing call names nothing, so a canvas open on the suppressed diagram hears it', async () => {
        await boot();
        const A = 'a0000000-0000-4000-8000-00000000000a';
        const B = 'b0000000-0000-4000-8000-00000000000b';
        const r = record('app:realtime:fleet-update');
        for (const id of [B, B, B, A, B]) await fire('fleet_update', { diagramId: id });
        await settle(10_100);
        expect(r.seen).toEqual([{ diagramId: B }, { diagramId: B }, { diagramId: B }, {}]);
        expect(r.seen.filter(hearsDiagram(A))).toHaveLength(1);
        r.off();
    });

    it('five operation alerts are five relays, each its own id alone, in order', async () => {
        await boot();
        const r = record('app:realtime:operation-alert');
        for (const id of ['x1', 'x2', 'x3', 'x4', 'x5']) await fire('operation_alert', { alertId: id, operationId: 'B', message: 'never rides' });
        expect(r.seen).toEqual([{ alertId: 'x1' }, { alertId: 'x2' }, { alertId: 'x3' }]);
        await settle(10_100);
        expect(r.seen).toEqual(['x1', 'x2', 'x3', 'x4', 'x5'].map((alertId) => ({ alertId })));
        await settle(60_000);
        expect(r.seen).toHaveLength(5);
        r.off();
    });

    it('what an operation\'s page hears: its own, or one that names none', () => {
        expect(heardByOperation({ operationId: 'A' }, 'A')).toBe(true);
        expect(heardByOperation({ operationId: 'B' }, 'A')).toBe(false);
        expect(heardByOperation({}, 'A')).toBe(true);
        expect(heardByOperation(undefined, 'A')).toBe(true);
        expect(heardByOperation(null, 'A')).toBe(true);
    });
});
