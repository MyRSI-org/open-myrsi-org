// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';

// =============================================================================
// The minute pass never takes an occupant off a net for holding no lease, however long they have been silent. "No renewal heard"
// is also what a seated member looks like when their renewals are lost on the way to us (a partial CDN fault, one org's lookup
// failing), and a removal for silence had no verdict and no rejoin. The REAL minute pass (lib/commsCut.ts checkOrgNets,
// `unleased`) on the voice world's database, LiveKit as fakeLiveKitRooms carrying each participant's join time, and other docks
// renewing through the REAL leaseVoice as live docks do. The join time is still read, for the platform sign-out's watermark
// (tests/platformSignOutEndsVoice.test.ts), under both spellings (the last case here).
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeVoiceDb,
    audits: [] as Array<Record<string, unknown>>,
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
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: async () => undefined, loadRecipientProfiles: async () => new Map() }));

const { checkOrgNets, netCheckPlaces } = await import('../lib/commsCut');
const { leaseVoice, endVoiceLease, judgeRoom, judgeMemo } = await import('../lib/radio');
const { VOICE_LEASE_RENEW_MS } = await import('../lib/commsVoice');
const { voiceLeaseLimiter } = await import('../lib/authRateLimit');
const { joinedAtMsOf } = await import('../lib/livekitRooms');
const { opNetIdentityOf } = await import('../lib/db/opGuests');
const { cache } = await import('../lib/cache');
const { lk } = await import('./fixtures/fakeLiveKitRooms');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OTHER, OP_LIVE, M, seedWorld, seedLease } = W;

const DISPATCH_ROOM = 'radio-dispatch';
const OP_ROOM = `op-radio-${OP_LIVE}`;
const NOW = Date.now();
const hourAgo = NOW - 60 * 60_000;
/** The minute pass at these times after NOW. */
const LATER = [0, 125_000, 10 * 60_000, 60 * 60_000];
const passAt = (ms: number, org: string = ORG) => checkOrgNets(org, 'minute_pass', { judge: 'unleased' }, ms);

/**
 * Another dock on the platform renewing as a live dock does, one renewal every VOICE_LEASE_RENEW_MS from `fromMs` to `toMs`, through
 * the real leaseVoice (by default ORG's unit 20 member on his unit net). The limiter is per real minute, so it is cleared each time.
 */
async function reportsArriving(fromMs: number, toMs: number, org: string = ORG, userId: number = M.unit20, talk = 'radio-unit-20'): Promise<void> {
    for (let at = fromMs; at <= toMs; at += VOICE_LEASE_RENEW_MS) {
        voiceLeaseLimiter._reset();
        await leaseVoice(org, userId, { talk, monitors: [] }, at);
    }
}

/** Nobody was taken off anything: no removal asked of LiveKit, no `comms.cut.removed` line. */
const nobodyRemoved = (): void => {
    expect(lk.removed).toEqual([]);
    expect(h.audits.some((a) => a.event === 'comms.cut.removed')).toBe(false);
};

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    lk.reset();
    netCheckPlaces.reset();
    voiceLeaseLimiter._reset();
    h.audits = [];
});

describe('an occupant with no lease is judged, never taken off for silence', () => {
    it('holding the net by the floor with no lease row at all, joined an hour ago: kept at every pass, a restart included', async () => {
        lk.seat('org-key', DISPATCH_ROOM, { identity: String(M.dispatcher), joinedAtMs: hourAgo });
        expect(await judgeRoom(ORG, M.dispatcher, DISPATCH_ROOM, judgeMemo())).toBe('holds');
        for (const after of LATER) {
            await reportsArriving(NOW + after - 3 * VOICE_LEASE_RENEW_MS, NOW + after);
            if (after === 10 * 60_000) netCheckPlaces.reset();
            expect((await passAt(NOW + after)).removed).toBe(0);
        }
        expect(lk.in('org-key', DISPATCH_ROOM)).toEqual([String(M.dispatcher)]);
        nobodyRemoved();
    });

    it('a lapsed row, an empty set and a lease_end vouch for nothing, and still cost no net the member holds', async () => {
        seedLease(h.db, M.dispatcher, ORG, { talk: DISPATCH_ROOM }, -5_000);
        lk.seat('org-key', DISPATCH_ROOM, { identity: String(M.dispatcher), joinedAtMs: hourAgo });
        lk.seat('org-key', 'radio-ops', { identity: String(M.commsOnly), joinedAtMs: hourAgo });
        await leaseVoice(ORG, M.commsOnly, { talk: null, monitors: [] }, NOW);
        await endVoiceLease(ORG, M.commsOnly);
        for (const after of LATER) {
            await reportsArriving(NOW + after - 3 * VOICE_LEASE_RENEW_MS, NOW + after);
            expect((await passAt(NOW + after)).removed).toBe(0);
        }
        expect(lk.in('org-key', DISPATCH_ROOM)).toEqual([String(M.dispatcher)]);
        expect(lk.in('org-key', 'radio-ops')).toEqual([String(M.commsOnly)]);
        nobodyRemoved();
    });

    it('two docks on two nets: the second dock\'s set and the first dock\'s lease_end leave no row, and neither net is lost', async () => {
        await leaseVoice(ORG, M.onDuty, { talk: 'radio-ops', monitors: [] }, NOW);
        voiceLeaseLimiter._reset();
        await leaseVoice(ORG, M.onDuty, { talk: 'radio-unit-10', monitors: [] }, NOW);
        lk.seat('org-key', 'radio-ops', { identity: String(M.onDuty), joinedAtMs: hourAgo });
        lk.seat('org-key', 'radio-unit-10', { identity: String(M.onDuty), joinedAtMs: hourAgo });
        // The first dock closes: its lease_end ends every row of his, and no dock of his reports again.
        await endVoiceLease(ORG, M.onDuty);
        expect((h.db.tables.comms_voice_leases ?? []).filter((l) => l.user_id === M.onDuty)).toEqual([]);
        for (const after of LATER) {
            await reportsArriving(NOW + after - 3 * VOICE_LEASE_RENEW_MS, NOW + after);
            expect((await passAt(NOW + after)).removed).toBe(0);
        }
        expect(lk.in('org-key', 'radio-ops')).toEqual([String(M.onDuty)]);
        expect(lk.in('org-key', 'radio-unit-10')).toEqual([String(M.onDuty)]);
        nobodyRemoved();
    });

    it('a partial fault: one org\'s renewals stop while another org\'s dock renews, and nobody in the silent org is taken off', async () => {
        lk.seat('org-key', 'radio-ops', { identity: String(M.onDuty), joinedAtMs: hourAgo });
        lk.seat('org-key', 'radio-unit-10', { identity: String(M.onDuty), joinedAtMs: hourAgo });
        lk.seat('org-key', DISPATCH_ROOM, { identity: String(M.dispatcher), joinedAtMs: hourAgo });
        // Their docks renewed once, then nothing of theirs reaches us; their rows lapse 75 s on.
        await leaseVoice(ORG, M.onDuty, { talk: 'radio-ops', monitors: ['radio-unit-10'] }, NOW);
        await leaseVoice(ORG, M.dispatcher, { talk: DISPATCH_ROOM, monitors: [] }, NOW);
        for (const after of [60_000, 125_000, 30 * 60_000]) {
            // OTHER's dispatcher, unrelated, renews every 30 s throughout.
            await reportsArriving(NOW + after - 3 * VOICE_LEASE_RENEW_MS, NOW + after, OTHER, M.otherDispatcher, DISPATCH_ROOM);
            expect((await passAt(NOW + after)).removed).toBe(0);
        }
        expect(lk.in('org-key', 'radio-ops')).toEqual([String(M.onDuty)]);
        expect(lk.in('org-key', 'radio-unit-10')).toEqual([String(M.onDuty)]);
        expect(lk.in('org-key', DISPATCH_ROOM)).toEqual([String(M.dispatcher)]);
        nobodyRemoved();
    });

    it('a guest on a joint net with no lease anywhere is judged in their own org and kept where their floor holds', async () => {
        h.db.tables.operation_allied_orgs = [{ id: 1, operation_id: OP_LIVE, organization_id: OTHER, accepted: true }];
        const guest = opNetIdentityOf(OP_LIVE, M.otherMember);
        lk.seat('org-key', OP_ROOM, { identity: guest, joinedAtMs: hourAgo });
        expect(await judgeRoom(OTHER, M.otherMember, OP_ROOM, judgeMemo())).toBe('holds');
        for (const after of LATER) {
            await reportsArriving(NOW + after - 3 * VOICE_LEASE_RENEW_MS, NOW + after);
            expect((await passAt(NOW + after)).removed).toBe(0);
        }
        expect(lk.in('org-key', OP_ROOM)).toEqual([guest]);
        nobodyRemoved();
    });

    it('the floor still takes out an unleased occupant it refuses, by its verdict', async () => {
        // The Client on dispatch: no lease, and no right to the net.
        lk.seat('org-key', DISPATCH_ROOM,
            { identity: String(M.client), joinedAtMs: hourAgo },
            { identity: String(M.dispatcher), joinedAtMs: hourAgo });
        await reportsArriving(NOW - 3 * VOICE_LEASE_RENEW_MS, NOW);
        expect((await passAt(NOW)).removed).toBe(1);
        expect(lk.in('org-key', DISPATCH_ROOM)).toEqual([String(M.dispatcher)]);
        const removed = h.audits.filter((a) => a.event === 'comms.cut.removed');
        expect(removed).toEqual([expect.objectContaining({ targetUserId: M.client, room: DISPATCH_ROOM, reason: 'minute_pass' })]);
    });
});

describe('LiveKit\'s join time, as its answer spells it (the platform sign-out\'s watermark)', () => {
    it('ms first, then seconds, under the proto\'s name or its camelCase twin; anything else is unknown', () => {
        expect(joinedAtMsOf({ joined_at_ms: '1700000000123', joined_at: '1700000000' })).toBe(1_700_000_000_123);
        expect(joinedAtMsOf({ joinedAtMs: 1_700_000_000_123 })).toBe(1_700_000_000_123);
        expect(joinedAtMsOf({ joined_at: '1700000000' })).toBe(1_700_000_000_000);
        expect(joinedAtMsOf({ joinedAt: 1_700_000_000 })).toBe(1_700_000_000_000);
        expect(joinedAtMsOf({})).toBeNull();
        expect(joinedAtMsOf({ joined_at: '0' })).toBeNull();
        expect(joinedAtMsOf({ joined_at: 'soon' })).toBeNull();
        expect(joinedAtMsOf({ joined_at: -5 })).toBeNull();
    });
});
