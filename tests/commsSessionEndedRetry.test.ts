// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';

// =============================================================================
// A session-ended voice removal is retried. A sign-out, a revoke or the platform's force sign-out ends a member's joins once
// (lib/commsCut.ts endSessionsVoice, endEveryVoice); a room that read did not reach, or a removal LiveKit refused, used to stay while
// the member still held the net, since the minute pass judges the right to the net. Now the minute pass (the REAL checkOrgNets,
// `unleased`) also takes out an unleased join LiveKit timed at or before the member's sessions ended (`users.tokens_valid_from`, or
// the force sign-out's mark), with no verdict and a `session_ended` line. A join timed after (a member who signed in again), one
// LiveKit gave no time for, and a leased one stay.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeVoiceDb,
    audits: [] as Array<Record<string, unknown>>,
    forced: null as string | null,
}));

vi.unmock('../lib/db/commsCutSignal.js');
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/livekitRooms.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/livekitRooms')>();
    return { ...(await import('./fixtures/fakeLiveKitRooms')).fakeRooms, joinedAtMsOf: real.joinedAtMsOf };
});
vi.mock('../lib/db/platform.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/platform')>()),
    lastKnownForceLogout: () => h.forced,
}));
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: async () => undefined, loadRecipientProfiles: async () => new Map() }));

const { checkOrgNets, netCheckPlaces } = await import('../lib/commsCut');
const { leaseVoice, judgeRoom, judgeMemo } = await import('../lib/radio');
const { voiceLeaseLimiter } = await import('../lib/authRateLimit');
const { cache } = await import('../lib/cache');
const { lk } = await import('./fixtures/fakeLiveKitRooms');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, M, seedWorld } = W;

const ROOM = 'radio-dispatch';
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const pass = () => checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' }, NOW);
const signedOutAt = (userId: number, ms: number) => {
    const row = (h.db.tables.users ?? []).find((u) => u.id === userId);
    if (!row) throw new Error(`no member ${userId}`);
    row.tokens_valid_from = iso(ms);
};
const removedLines = () => h.audits.filter((a) => a.event === 'comms.cut.removed');

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    lk.reset();
    netCheckPlaces.reset();
    voiceLeaseLimiter._reset();
    h.audits = [];
    h.forced = null;
});

describe('the minute pass ends a join of a session that ended', () => {
    it('a join timed before the member signed out goes, though the floor holds the net, with a session_ended line', async () => {
        lk.seat('org-key', ROOM, { identity: String(M.dispatcher), joinedAtMs: NOW - 60 * 60_000 });
        signedOutAt(M.dispatcher, NOW - 30 * 60_000);
        expect(await judgeRoom(ORG, M.dispatcher, ROOM, judgeMemo())).toBe('holds');
        expect((await pass()).removed).toBe(1);
        expect(lk.in('org-key', ROOM)).toEqual([]);
        expect(removedLines()).toEqual([expect.objectContaining({ targetUserId: M.dispatcher, room: ROOM, reason: 'session_ended' })]);
    });

    it('a join timed at the force sign-out\'s mark or before goes too', async () => {
        lk.seat('org-key', ROOM, { identity: String(M.dispatcher), joinedAtMs: NOW - 60 * 60_000 });
        h.forced = iso(NOW - 60 * 60_000);
        expect((await pass()).removed).toBe(1);
        expect(lk.in('org-key', ROOM)).toEqual([]);
    });

    it('a join after the sign-out (signed in again), a join with no time, and a leased join stay', async () => {
        lk.seat('org-key', ROOM,
            { identity: String(M.dispatcher), joinedAtMs: NOW - 10 * 60_000 },
            { identity: String(M.onDuty) });
        signedOutAt(M.dispatcher, NOW - 30 * 60_000);
        signedOutAt(M.onDuty, NOW - 5 * 60_000);
        h.forced = iso(NOW - 2 * 60 * 60_000);
        lk.seat('org-key', 'radio-ops', { identity: String(M.offDuty), joinedAtMs: NOW - 60 * 60_000 });
        signedOutAt(M.offDuty, NOW - 30 * 60_000);
        await leaseVoice(ORG, M.offDuty, { talk: 'radio-ops', monitors: [] }, NOW);
        expect((await pass()).removed).toBe(0);
        expect(lk.in('org-key', ROOM).sort()).toEqual([String(M.dispatcher), String(M.onDuty)].sort());
        expect(lk.in('org-key', 'radio-ops')).toEqual([String(M.offDuty)]);
        expect(removedLines()).toEqual([]);
    });
});
