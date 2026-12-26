// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';
import { FakeSink, ORG_A, ORG_B, spec } from './helpers/liveSink';

// =============================================================================
// Importing it starts no timer (a script that calls notify() reaches an empty hub and still exits); the first stream
// starts its timers, unref'd, and the last one stops them.
//
// Mutation-proved: a timer started at import (the import case goes red); unref removed (the unref case goes red); the
// per-session and per-member eviction loops removed; each refusing cap removed; the drained resync removed; the burst
// bound removed (21 signals arrive); the blocked close not tied to its block (a stream blocked again is closed early).
// =============================================================================

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('timers', () => {
    it('importing the hub starts no timer', async () => {
        vi.resetModules();
        const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
        const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
        const mod = await import('../lib/live/hub');
        expect(mod.liveHub.size).toBe(0);
        expect(setIntervalSpy).not.toHaveBeenCalled();
        expect(setTimeoutSpy).not.toHaveBeenCalled();
    });

    it('the first stream starts the timers unref\'d; registering a ticker alone starts none; the last stream stops them', async () => {
        const { LiveHub } = await import('../lib/live/hub');
        const hub = new LiveHub();
        const started: Array<ReturnType<typeof setInterval>> = [];
        const real = globalThis.setInterval;
        vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
            const t = real(fn, ms);
            started.push(t);
            return t;
        }) as typeof setInterval);
        const clearSpy = vi.spyOn(globalThis, 'clearInterval');
        hub.registerTicker('minute', 60_000, () => undefined);
        expect(started).toHaveLength(0);

        const sink = new FakeSink();
        hub.open(spec(), sink);
        expect(started).toHaveLength(2);
        for (const t of started) expect(t.hasRef()).toBe(false);

        hub.open(spec({ memberId: 2 }), new FakeSink());
        expect(started).toHaveLength(2);

        sink.clientClose();
        expect(clearSpy).not.toHaveBeenCalled();
        hub.resetForTests();
        expect(clearSpy).toHaveBeenCalledTimes(2);
    });

    it('the heartbeat writes a comment line every 25 s; a stream past its token\'s expiry ends with `expired`', async () => {
        vi.useFakeTimers({ now: 1_000_000 });
        const { LiveHub } = await import('../lib/live/hub');
        const hub = new LiveHub();
        const lasting = new FakeSink();
        const expiring = new FakeSink();
        hub.open(spec({ expiresAtMs: 1_000_000 + 3_600_000 }), lasting);
        hub.open(spec({ memberId: 2, expiresAtMs: 1_000_000 + 30_000 }), expiring);
        vi.advanceTimersByTime(25_000);
        expect(lasting.heartbeats()).toBe(1);
        expect(expiring.heartbeats()).toBe(1);
        vi.advanceTimersByTime(25_000);
        expect(lasting.heartbeats()).toBe(2);
        expect(expiring.controls().at(-1)).toEqual({ control: 'end', data: { reason: 'expired' } });
        expect(expiring.ended).toBe(true);
        expect(hub.size).toBe(1);
        hub.resetForTests();
    });
});

describe('the caps', () => {
    it('`ready` first, with the heartbeat interval', async () => {
        const { LiveHub } = await import('../lib/live/hub');
        const hub = new LiveHub();
        const sink = new FakeSink();
        expect(hub.open(spec(), sink).ok).toBe(true);
        expect(sink.begun).toBe(true);
        expect(sink.controls()).toEqual([{ control: 'ready', data: { heartbeatMs: 25_000 } }]);
        hub.resetForTests();
    });

    it('a seventh stream on one session ends that session\'s oldest with `replaced`', async () => {
        let now = 0;
        const { LiveHub } = await import('../lib/live/hub');
        const hub = new LiveHub({ now: () => ++now });
        const sinks = Array.from({ length: 7 }, () => new FakeSink());
        sinks.forEach((s) => expect(hub.open(spec(), s).ok).toBe(true));
        expect(sinks[0].controls().at(-1)).toEqual({ control: 'end', data: { reason: 'replaced' } });
        expect(sinks[0].ended).toBe(true);
        for (const s of sinks.slice(1)) expect(s.ended).toBe(false);
        expect(hub.size).toBe(6);
        hub.resetForTests();
    });

    it('a thirteenth stream across a member\'s sessions ends the member\'s oldest', async () => {
        let now = 0;
        const { LiveHub } = await import('../lib/live/hub');
        const hub = new LiveHub({ now: () => ++now });
        const sinks = Array.from({ length: 13 }, () => new FakeSink());
        // Three sessions, at most five streams each, so only the per-member cap can act.
        sinks.forEach((s, i) => expect(hub.open(spec({ sessionIssuedAtMs: 1_000 + Math.floor(i / 5) }), s).ok).toBe(true));
        expect(sinks[0].controls().at(-1)).toEqual({ control: 'end', data: { reason: 'replaced' } });
        expect(sinks.filter(s => s.ended)).toHaveLength(1);
        expect(hub.streamsOfMember(1)).toHaveLength(12);
        hub.resetForTests();
    });

    it('the address, the org and the process each refuse the new stream and evict nobody', async () => {
        const { LiveHub } = await import('../lib/live/hub');
        const { LIVE_CAPS } = await import('../lib/liveWire');
        const hub = new LiveHub();
        const first: FakeSink[] = [];
        for (let i = 0; i < LIVE_CAPS.perAddress; i++) {
            const s = new FakeSink();
            first.push(s);
            expect(hub.open(spec({ memberId: 100 + i }), s).ok).toBe(true);
        }
        const refused = new FakeSink();
        expect(hub.open(spec({ memberId: 999 }), refused)).toEqual({ ok: false, status: 503, reason: 'address' });
        expect(refused.begun).toBe(false);
        expect(first.some(s => s.ended)).toBe(false);
        // The address is counted within its org: another org's member behind the same address still gets in.
        expect(hub.open(spec({ orgId: ORG_B, memberId: 998 }), new FakeSink()).ok).toBe(true);
        hub.resetForTests();

        for (let i = 0; i < LIVE_CAPS.perOrg; i++) hub.open(spec({ memberId: 1_000 + i, address: `a${i}` }), new FakeSink());
        expect(hub.open(spec({ memberId: 1, address: 'fresh' }), new FakeSink())).toEqual({ ok: false, status: 503, reason: 'org' });
        expect(hub.size).toBe(LIVE_CAPS.perOrg);
        hub.resetForTests();

        for (let i = 0; i < LIVE_CAPS.perProcess; i++) {
            hub.open(spec({ orgId: `${String(i % 9).repeat(8)}-0000-4000-8000-${String(i).padStart(12, '0')}`, memberId: 10_000 + i, address: `p${i}` }), new FakeSink());
        }
        expect(hub.size).toBe(LIVE_CAPS.perProcess);
        expect(hub.open(spec({ orgId: ORG_B, memberId: 2, address: 'fresh' }), new FakeSink())).toEqual({ ok: false, status: 503, reason: 'process' });
        hub.resetForTests();
    });
});

describe('back-pressure and bursts', () => {
    it('a full buffer stops signals; on drain one `resync`; still blocked after 30 s the stream is closed', async () => {
        vi.useFakeTimers({ now: 5_000_000 });
        const { LiveHub } = await import('../lib/live/hub');
        const hub = new LiveHub();
        const sink = new FakeSink();
        hub.open(spec(), sink);
        sink.full = true;
        hub.publish(`db-changes-${ORG_A}`, 'duty_update', { id: 1 });
        hub.publish(`db-changes-${ORG_A}`, 'duty_update', { id: 2 });
        expect(sink.signals()).toEqual([{ event: 'duty_update', payload: { id: 1 } }]);
        sink.drain();
        hub.publish(`db-changes-${ORG_A}`, 'duty_update', { id: 3 });
        expect(sink.frames().slice(1)).toEqual([
            { event: 'duty_update', payload: { id: 1 } },
            { control: 'resync' },
            { event: 'duty_update', payload: { id: 3 } },
        ]);

        sink.writableLength = 70_000;
        hub.publish(`db-changes-${ORG_A}`, 'duty_update', { id: 4 });
        vi.advanceTimersByTime(30_000);
        expect(sink.ended).toBe(true);
        expect(hub.size).toBe(0);
        hub.resetForTests();
    });

    it('the 30 s close belongs to the block that started it: blocked, drained, blocked again, it gets its own 30 s', async () => {
        vi.useFakeTimers({ now: 7_000_000 });
        const { LiveHub } = await import('../lib/live/hub');
        const hub = new LiveHub();
        const sink = new FakeSink();
        hub.open(spec(), sink);
        sink.full = true;
        hub.publish(`db-changes-${ORG_A}`, 'duty_update', { id: 1 });
        vi.advanceTimersByTime(20_000);
        sink.drain();
        sink.full = true;
        hub.publish(`db-changes-${ORG_A}`, 'duty_update', { id: 2 });
        // 30 s after the FIRST block: the second has lasted 10 s, so the stream stays.
        vi.advanceTimersByTime(10_000);
        expect(sink.ended).toBe(false);
        expect(hub.size).toBe(1);
        // 30 s after the second block it is closed.
        vi.advanceTimersByTime(20_000);
        expect(sink.ended).toBe(true);
        expect(hub.size).toBe(0);
        hub.resetForTests();
    });

    it('more than 20 signals in one second collapse into one `resync` at the end of that second', async () => {
        vi.useFakeTimers({ now: 9_000_000 });
        const { LiveHub } = await import('../lib/live/hub');
        const hub = new LiveHub();
        const sink = new FakeSink();
        hub.open(spec(), sink);
        for (let i = 0; i < 30; i++) hub.publish(`db-changes-${ORG_A}`, 'duty_update', { id: i });
        expect(sink.signals()).toHaveLength(20);
        expect(sink.controls().map(c => c.control)).toEqual(['ready']);
        vi.advanceTimersByTime(1_000);
        expect(sink.controls().map(c => c.control)).toEqual(['ready', 'resync']);
        hub.publish(`db-changes-${ORG_A}`, 'duty_update', { id: 'next' });
        expect(sink.signals()).toHaveLength(21);
        hub.resetForTests();
    });
});

describe('the drain (SIGTERM)', () => {
    it('draining refuses a new stream; reconnectAll tells every stream `reconnect` and ends it', async () => {
        const { LiveHub } = await import('../lib/live/hub');
        const hub = new LiveHub();
        const a = new FakeSink();
        const b = new FakeSink();
        hub.open(spec(), a);
        hub.open(spec({ orgId: ORG_B, memberId: 2 }), b);
        hub.beginDrain();
        expect(hub.open(spec({ memberId: 3 }), new FakeSink())).toEqual({ ok: false, status: 503, reason: 'draining' });
        expect(hub.reconnectAll()).toBe(2);
        for (const s of [a, b]) {
            expect(s.controls().at(-1)).toEqual({ control: 'reconnect' });
            expect(s.ended).toBe(true);
        }
        expect(hub.size).toBe(0);
        hub.resetForTests();
    });
});
