import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';

// =============================================================================
// The heartbeat's notices stamp. `user:heartbeat` answers `platform_notices_stamp`, a process-cached stamp of the live
// platform notices; when it moves, this tab re-reads its OWN projection (the `platform_notices` subset). Pinned on the
// REAL ActivityProvider, its real 60 s tick and the interaction rule (a heartbeat goes only after 4.5 min and only while
// the member is active), and through the REAL apiService: `fetch` answers what the dispatcher really sends for an
// authenticated action — `{ success: true, data: <answer> }` (api/services.ts) — and rpc() hands that envelope back whole
// (the old test mocked rpc with a bare answer no server sends, and passed).
//   - the answer is read under the envelope's `data`; a key at the envelope's top level is not the answer;
//   - the first answer re-reads (nothing ties the boot's projection to a stamp), unless nothing is live and nothing shown;
//   - after that, only a change re-reads; the same stamp twice is one read;
//   - the stamp recorded is the one the RE-READ was projected from: a re-read answered from an older set is asked for
//     again on the next heartbeat, never latched; a server that sends none leaves the heartbeat's.
//   - a landing that CHANGED what the tab shows since the stamp was recorded (`main`, the boot, `settings`: no
//     stamp) makes that stamp unknown, so the same stamp asks again; the re-read's own landing is part of what it
//     records.
//   - a re-read that fails is asked for again on the next heartbeat, never marked done;
//   - an answer without the key (an older server) or a malformed one asks nothing; a force-logout answer logs out first;
//   - with no notices feed (the provider mounted alone) nothing is read and nothing throws.
// =============================================================================

const h = vi.hoisted(() => ({
    logout: vi.fn(),
    refresh: vi.fn<() => Promise<string | null>>(),
    showing: false,
    feed: true,
    /** ConfigContext's count of landings that changed what the tab shows (platformNoticeLandings). */
    landings: 0,
    /** ConfigContext's noteMaintenanceStamp. */
    noteMaintenance: vi.fn<(stamp: string | null) => void>(),
}));

vi.mock('../contexts/SessionContext', () => ({
    useSession: () => ({ currentUser: { id: 1 }, sessionStartTime: { current: '2026-10-04T00:00:00.000Z' }, logout: h.logout }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    usePlatformNoticesFeed: () => (h.feed ? { showing: h.showing, refreshPlatformNotices: h.refresh, landings: () => h.landings } : null),
    useMaintenanceStampNote: () => h.noteMaintenance,
}));

const { ActivityProvider, noticesStampAsks, heartbeatAnswerOf } = await import('../contexts/ActivityContext');

const MIN = 60_000;
/** What the next requests are answered with: each is the WHOLE body the server sends. */
let bodies: unknown[] = [];
const sent: string[] = [];

beforeEach(() => {
    vi.useFakeTimers();
    h.logout.mockReset();
    h.refresh.mockReset();
    h.refresh.mockResolvedValue(null);
    h.showing = false;
    h.feed = true;
    h.landings = 0;
    h.noteMaintenance.mockReset();
    bodies = [];
    sent.length = 0;
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: { body?: string }) => {
        sent.push(String((JSON.parse(init?.body ?? '{}') as { action?: unknown }).action));
        const body = bodies.length > 0 ? bodies.shift() : { success: true, data: null };
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

/** The dispatcher's envelope around a heartbeat answer (api/services.ts: `{ success: true, data: result }`). */
const envelope = (answer: unknown) => ({ success: true, data: answer });

/** One heartbeat: the member acts, the tick after 4.5 minutes sends, and its answer (and any re-read) settles. */
async function beat(body: unknown): Promise<void> {
    bodies.push(body);
    await act(async () => { await vi.advanceTimersByTimeAsync(4 * MIN); });
    act(() => { window.dispatchEvent(new Event('mousemove')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1 * MIN); });
    for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); });
}
const heartbeats = () => sent.filter((a) => a === 'user:heartbeat').length;

describe('noticesStampAsks — the rule', () => {
    it.each([
        // seen (undefined = no answer yet), next, showing → re-read?
        [undefined, null, false, false],
        [undefined, null, true, true],
        [undefined, 'S1', false, true],
        [undefined, 'S1', true, true],
        [null, null, false, false],
        [null, null, true, false],
        [null, 'S1', false, true],
        ['S1', 'S1', true, false],
        ['S1', 'S2', false, true],
        ['S1', null, true, true],
    ] as const)('seen %s, next %s, showing %s → %s', (seen, next, showing, want) => {
        expect(noticesStampAsks(seen, next, showing)).toBe(want);
    });
});

describe('heartbeatAnswerOf — the answer is under the dispatcher\'s `data`', () => {
    it('reads `data`, and nothing else is an answer', () => {
        expect(heartbeatAnswerOf({ success: true, data: { platform_notices_stamp: 'S1' } })).toEqual({ platform_notices_stamp: 'S1' });
        expect(heartbeatAnswerOf({ platform_notices_stamp: 'S1' })).toBeNull();
        expect(heartbeatAnswerOf({ success: true, data: null })).toBeNull();
        expect(heartbeatAnswerOf({ success: true, data: 'S1' })).toBeNull();
        expect(heartbeatAnswerOf(null)).toBeNull();
        expect(heartbeatAnswerOf(undefined)).toBeNull();
    });
});

describe('the heartbeat drives the re-read — through the real apiService and the dispatcher\'s envelope', () => {
    it('first answer with a stamp re-reads; the same stamp again does not; a new one does', async () => {
        h.refresh.mockImplementation(async () => null);
        render(<ActivityProvider><div /></ActivityProvider>);
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S1' }));
        expect(heartbeats()).toBe(1);
        expect(h.refresh).toHaveBeenCalledTimes(1);
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S1' }));
        expect(heartbeats()).toBe(2);
        expect(h.refresh).toHaveBeenCalledTimes(1);
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S2' }));
        expect(h.refresh).toHaveBeenCalledTimes(2);
    });

    it('the maintenance stamp reaches ConfigContext as the answer carries it (a string, or null); a malformed one never does', async () => {
        render(<ActivityProvider><div /></ActivityProvider>);
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: null, maintenance_stamp: '3:paused' }));
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: null, maintenance_stamp: null }));
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: null, maintenance_stamp: 7 }));
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: null }));
        expect(h.noteMaintenance.mock.calls).toEqual([['3:paused'], [null]]);
    });

    it('a stamp at the envelope\'s top level is not the answer: it asks nothing', async () => {
        render(<ActivityProvider><div /></ActivityProvider>);
        await beat({ success: true, platform_notices_stamp: 'S1', force_logout_timestamp: '2026-10-04T09:00:00.000Z', data: null });
        expect(heartbeats()).toBe(1);
        expect(h.refresh).not.toHaveBeenCalled();
        expect(h.logout).not.toHaveBeenCalled();
    });

    it('records the stamp the re-read was projected from: an older projection is asked for again, never latched', async () => {
        // The heartbeat lands on a process that already has the new set; the re-read lands on one still holding the
        // old set for up to 30 s.
        h.refresh.mockResolvedValueOnce('S1');
        render(<ActivityProvider><div /></ActivityProvider>);
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S2' }));
        expect(h.refresh).toHaveBeenCalledTimes(1);
        h.refresh.mockResolvedValueOnce('S2');
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S2' }));
        expect(h.refresh).toHaveBeenCalledTimes(2);
        // Now the projection is the heartbeat's set: the same stamp asks nothing more.
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S2' }));
        expect(h.refresh).toHaveBeenCalledTimes(2);
    });

    it('a `main` that changed what the tab shows makes the held stamp unknown: the same stamp asks again (A → B → A)', async () => {
        // The policy is taken down; before the next heartbeat a `main` lands (it carries no stamp) and the tab shows
        // nothing. Read as the stamp it holds, the tab would keep showing nothing; the landing makes it ask.
        h.showing = true;
        render(<ActivityProvider><div /></ActivityProvider>);
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S0' }));
        expect(h.refresh).toHaveBeenCalledTimes(1);
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S0' }));
        expect(h.refresh).toHaveBeenCalledTimes(1);
        h.landings += 1; // `main` landed a different list
        h.showing = false;
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S0' }));
        expect(h.refresh).toHaveBeenCalledTimes(2);
        // The same stamp asks nothing more.
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S0' }));
        expect(h.refresh).toHaveBeenCalledTimes(2);
    });

    it('the re-read\'s own landing is part of what it records: the next same stamp asks nothing', async () => {
        // The heartbeat's re-read changes what the tab shows (it lands a new list): counted, and recorded with its stamp.
        h.refresh.mockImplementation(async () => { h.landings += 1; return 'S1'; });
        render(<ActivityProvider><div /></ActivityProvider>);
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S1' }));
        expect(h.refresh).toHaveBeenCalledTimes(1);
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S1' }));
        expect(h.refresh).toHaveBeenCalledTimes(1);
    });

    it('a re-read with no stamp of its own (an older server) records the heartbeat\'s', async () => {
        h.refresh.mockResolvedValue(null);
        render(<ActivityProvider><div /></ActivityProvider>);
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S1' }));
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S1' }));
        expect(h.refresh).toHaveBeenCalledTimes(1);
    });

    it('no stamp yet (null) and nothing shown: the first answer is only the baseline — the first real stamp re-reads', async () => {
        render(<ActivityProvider><div /></ActivityProvider>);
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: null }));
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: null }));
        expect(heartbeats()).toBe(2);
        expect(h.refresh).not.toHaveBeenCalled();
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S1' }));
        expect(h.refresh).toHaveBeenCalledTimes(1);
    });

    it('no stamp yet (null) but this tab shows a notice: the first answer re-reads', async () => {
        h.showing = true;
        render(<ActivityProvider><div /></ActivityProvider>);
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: null }));
        expect(h.refresh).toHaveBeenCalledTimes(1);
    });

    it('a re-read that fails is asked for again on the next heartbeat, with the same stamp', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        h.refresh.mockRejectedValueOnce(new Error('offline'));
        render(<ActivityProvider><div /></ActivityProvider>);
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S1' }));
        expect(h.refresh).toHaveBeenCalledTimes(1);
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S1' }));
        expect(h.refresh).toHaveBeenCalledTimes(2);
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S1' }));
        expect(h.refresh).toHaveBeenCalledTimes(2);
        warn.mockRestore();
    });

    it('an answer without the key (an older server) or with a malformed stamp asks nothing', async () => {
        render(<ActivityProvider><div /></ActivityProvider>);
        await beat(envelope({ force_logout_timestamp: null }));
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 42 }));
        await beat(envelope(null));
        expect(heartbeats()).toBe(3);
        expect(h.refresh).not.toHaveBeenCalled();
    });

    it('a force-logout answer (a watermark after this tab began) logs out and reads nothing', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        render(<ActivityProvider><div /></ActivityProvider>);
        await beat(envelope({ force_logout_timestamp: '2026-10-04T09:00:00.000Z', platform_notices_stamp: 'S1' }));
        expect(h.logout).toHaveBeenCalledTimes(1);
        expect(h.refresh).not.toHaveBeenCalled();
        warn.mockRestore();
    });

    it('a watermark from before this tab began logs nobody out, and the stamp is still read', async () => {
        render(<ActivityProvider><div /></ActivityProvider>);
        await beat(envelope({ force_logout_timestamp: '2026-10-03T09:00:00.000Z', platform_notices_stamp: 'S1' }));
        expect(h.logout).not.toHaveBeenCalled();
        expect(h.refresh).toHaveBeenCalledTimes(1);
    });

    it('no notices feed (the provider mounted on its own): nothing is read, nothing throws', async () => {
        h.feed = false;
        render(<ActivityProvider><div /></ActivityProvider>);
        await beat(envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S1' }));
        expect(heartbeats()).toBe(1);
        expect(h.refresh).not.toHaveBeenCalled();
    });

    it('an idle member sends no heartbeat, so nothing is read on a stamp', async () => {
        render(<ActivityProvider><div /></ActivityProvider>);
        bodies = Array.from({ length: 10 }, () => envelope({ force_logout_timestamp: null, platform_notices_stamp: 'S1' }));
        await act(async () => { await vi.advanceTimersByTimeAsync(20 * MIN); });
        expect(heartbeats()).toBe(0);
        expect(h.refresh).not.toHaveBeenCalled();
    });
});
