// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb, Row } from './fixtures/commsVoiceDb';

// =============================================================================
// 16.0.6 perf: comms_log_mirror closes quiet sessions once per five minutes (lib/cronBackstop.ts,
// lib/db/sweeps/commsLogMirror.ts)
// =============================================================================
// The mirror still runs every minute; the closing half runs on the first tick of each five-minute window of UTC time, marked
// run only once the quiet sessions were read, so a failed read is tried again the next minute. A quiet, empty session closes
// up to five minutes after its fifteen; claim-first on closed_at as before.

const h = vi.hoisted(() => ({ db: null as unknown as FakeVoiceDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn() }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));

const { makeFakeDiscord } = await import('./helpers/fakeDiscordRest');
const discord = makeFakeDiscord();
vi.stubGlobal('fetch', discord.fetch);

const { runCommsLogMirror, QUIET_SESSIONS_BACKSTOP, SESSION_QUIET_MS } = await import('../lib/db/sweeps/commsLogMirror');
const { createBackstop, BACKSTOP_SECONDS } = await import('../lib/cronBackstop');
const { cache } = await import('../lib/cache');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, seedWorld, seedLease, M } = W;

const MIN = 60_000;
const WINDOW = BACKSTOP_SECONDS * 1000;
// The first window after now, a few seconds in (a tick lands a little after its minute).
const T0 = (Math.floor(Date.now() / WINDOW) + 1) * WINDOW + 3_000;
const minute = (n: number) => T0 + n * MIN;
const sessions = (): Row[] => h.db.tables.comms_log_sessions ?? [];
const sessionReads = () => h.db.calls.filter((c) => c.table === 'comms_log_sessions' && c.verb === 'select').length;

const session = (i: number, over: Row = {}): Row => ({
    id: `5e55bbbb-0000-4000-8000-${String(i).padStart(12, '0')}`, organization_id: ORG, net_key: `radio-q${i}`, opened_at: new Date(T0 - 2 * 60 * MIN).toISOString(),
    closed_at: null, last_line_at: new Date(T0 - 30 * MIN).toISOString(), discord_channel_id: null, discord_message_id: null, mirrored_through_at: null,
    mirrored_through_id: null, mirror_claimed_until: null, mirror_posts: null, ...over,
});

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    discord.clear();
    h.db.tables.comms_log = [];
    h.db.tables.comms_log_sessions = [];
    h.db.calls = [];
});

describe('ten idle minutes', () => {
    it('read the quiet sessions twice, where every minute read them', async () => {
        for (let n = 0; n < 10; n++) await runCommsLogMirror(minute(n));
        const before = h.db.calls.length;
        const beforeSessionReads = sessionReads();
        h.db.calls = [];
        const b = createBackstop();
        for (let n = 0; n < 10; n++) {
            const r = await runCommsLogMirror(minute(n), b);
            expect(r).toEqual({ closed: 0, posted: 0, edited: 0, failed: false });
        }
        const after = h.db.calls.length;
        expect(h.db.calls.filter((c) => c.verb !== 'select')).toEqual([]);
        // The mirror's one read a minute, and the closing half's: every minute before, twice in ten minutes after.
        expect([beforeSessionReads, sessionReads()]).toEqual([20, 12]);
        expect([before, after]).toEqual([20, 12]);
    });
});

describe('a quiet session closes in the next window', () => {
    it('quiet at 12:01 (its fifteen minutes over), closed at the 12:05 tick, not before; claim-first', async () => {
        const s = session(1, { last_line_at: new Date(minute(1) - SESSION_QUIET_MS).toISOString() });
        const b = createBackstop();
        await runCommsLogMirror(minute(0), b);                            // the window's run: not quiet yet
        h.db.tables.comms_log_sessions.push(s);
        for (let n = 1; n < 5; n++) expect((await runCommsLogMirror(minute(n), b)).closed, `minute ${n}`).toBe(0);
        expect(sessions()[0].closed_at).toBeNull();
        expect((await runCommsLogMirror(minute(5), b)).closed).toBe(1);
        expect(sessions()[0].closed_at).toBe(new Date(minute(5)).toISOString());
        // A second replica's run in the same minute finds it closed: nothing written twice.
        expect((await runCommsLogMirror(minute(5))).closed).toBe(0);
    });

    it('a session someone sits on stays open, as before', async () => {
        h.db.tables.comms_log_sessions.push(session(2, { net_key: 'radio-ops' }));
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' }, 60 * MIN);
        expect((await runCommsLogMirror(minute(0), createBackstop())).closed).toBe(0);
        expect(sessions()[0].closed_at).toBeNull();
    });

    it('a failed read of the quiet sessions is tried again the next minute', async () => {
        h.db.tables.comms_log_sessions.push(session(3));
        const b = createBackstop();
        // Both halves' reads of the sessions fail this minute (the mirror's first, then the closing half's).
        h.db.failNext.push({ table: 'comms_log_sessions', verb: 'select' }, { table: 'comms_log_sessions', verb: 'select' });
        const failed = await runCommsLogMirror(minute(0), b);
        expect(failed).toMatchObject({ closed: 0, failed: true });
        expect(h.db.failNext).toEqual([]);
        expect(sessions()[0].closed_at).toBeNull();
        // Not marked run: the next minute closes it, not the next window.
        expect((await runCommsLogMirror(minute(1), b)).closed).toBe(1);
        expect((await runCommsLogMirror(minute(2), b)).closed).toBe(0);
        expect(b.due(minute(2))).toBe(false);
    });

    it('a run stopped at its cap (100 closed) is not marked: the next minute closes the rest, then the window rests', async () => {
        for (let i = 0; i < 101; i++) h.db.tables.comms_log_sessions.push(session(100 + i));
        const b = createBackstop();
        expect((await runCommsLogMirror(minute(0), b)).closed).toBe(100);
        expect(b.due(minute(1))).toBe(true);
        expect((await runCommsLogMirror(minute(1), b)).closed).toBe(1);
        expect(sessions().every((s) => s.closed_at !== null)).toBe(true);
        expect(b.due(minute(2))).toBe(false);
    });

    it('a run whose net read failed is not marked: the session is judged again the next minute', async () => {
        h.db.tables.comms_log_sessions.push(session(4));
        const b = createBackstop();
        h.db.failNext.push({ table: 'comms_voice_leases', verb: 'select' });
        expect(await runCommsLogMirror(minute(0), b)).toMatchObject({ closed: 0, failed: true });
        expect(b.due(minute(1))).toBe(true);
        expect((await runCommsLogMirror(minute(1), b)).closed).toBe(1);
        expect(b.due(minute(2))).toBe(false);
    });

    it('server.ts hands the job this process\'s own backstop', () => {
        expect(typeof QUIET_SESSIONS_BACKSTOP.due).toBe('function');
        expect(QUIET_SESSIONS_BACKSTOP.due(0)).toBe(true);
    });
});
