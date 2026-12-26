// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb, Row } from './fixtures/commsVoiceDb';

// =============================================================================
// The comms_lapse job (lib/db/sweeps/comms.ts) and the 90-day retention of orders and calls.
// =============================================================================
// withCronLease FAILS OPEN, so two replicas can run one tick. Every transition is a claim-first
// conditional UPDATE (`state = 'open'` and past its expiry, `.select()` the rows THIS run flipped), and only
// those are resolved, counted and logged. Run here as two replicas at once over the constraint-true fake,
// with the REAL resolveNotifications and the REAL sweep-log writer:
//   - every expired open order is lapsed exactly once, an ask's bell row resolved exactly
//     once, one count line per org — and the loser tells nobody.
//   - an unexpired, answered or withdrawn order is never touched; a lease past its expiry is deleted
//     (no log line), a live one kept;
//   - retention removes orders and calls past 90 days — never an OPEN order — with one count line per org.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeVoiceDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: async () => undefined, loadRecipientProfiles: async () => new Map() }));
// The job's third half asks LiveKit; no room is live in this world (the pass itself: tests/commsNetCheck.test.ts).
vi.mock('../lib/livekitRooms.js', () => ({ listRooms: async () => [], listParticipants: async () => [], removeParticipant: async () => 'absent' }));

const { runCommsLapse, COMMS_LAPSE_BATCH } = await import('../lib/db/sweeps/comms');
const { pruneCommsRecords } = await import('../lib/db/sweeps/retention');
const voiceDb = await import('../lib/db/commsVoice');
const { CRON_JOBS } = await import('../lib/cronJobs');
const { cache } = await import('../lib/cache');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OTHER, M, isoIn, seedWorld, seedLease } = W;

const rows = (t: string): Row[] => h.db.tables[t] ?? [];
const moveOf = (target: number) => rows('comms_moves').find(r => r.target_user_id === target)!;
const DAY = 86_400_000;

beforeEach(async () => {
    seedWorld(h.db);
    cache.clear();
    // Three open orders in ORG (an ask, a move, an invite) and one in OTHER, then all four run out.
    seedLease(h.db, M.offDuty, ORG, { talk: 'radio-ops' });
    seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' });
    await voiceDb.createMoves(ORG, { actorId: M.dispatcher, room: 'radio-dispatch', netName: 'Dispatch', reason: null, targetUserIds: [M.offDuty, M.onDuty, M.unit20] });
    await voiceDb.createMoves(OTHER, { actorId: M.otherDispatcher, room: 'radio-dispatch', netName: 'Their Dispatch', reason: null, targetUserIds: [M.otherMember] });
    // Sent ten minutes ago (016's comms_moves_expiry holds expires_at > created_at on every write).
    for (const r of rows('comms_moves')) Object.assign(r, { created_at: isoIn(-600_000), expires_at: isoIn(-1_000) });
    // Leases: two lapsed, one live.
    h.db.tables.comms_voice_leases = [];
    seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' }, -2_000);
    seedLease(h.db, M.otherMember, OTHER, { talk: 'radio-dispatch' }, -2_000);
    seedLease(h.db, M.offDuty, ORG, { talk: 'radio-ops' }, 60_000);
});

describe('the job row', () => {
    it('runs every minute and holds its lease under the minute', () => {
        expect(CRON_JOBS.comms_lapse).toEqual({ schedule: '* * * * *', intervalSeconds: 60, holdSeconds: 50, label: 'Comms moves and leases' });
        expect(COMMS_LAPSE_BATCH).toBe(500);
    });
});

describe('comms_lapse — claim-first under two replicas', () => {
    it('lapses each expired open order ONCE, resolves each ask ONCE, logs one count line per org, and the loser tells nobody', async () => {
        const [a, b] = await Promise.all([runCommsLapse(), runCommsLapse()]);
        expect(a.lapsed + b.lapsed).toBe(4);
        expect(a.resolved + b.resolved).toBe(1);
        expect(rows('comms_moves').map(r => r.state)).toEqual(['lapsed', 'lapsed', 'lapsed', 'lapsed']);
        expect(rows('comms_moves').every(r => r.answered_at !== null)).toBe(true);
        const ask = rows('notifications').find(n => n.kind === 'action');
        expect(ask).toMatchObject({ user_id: M.offDuty, source: 'comms_move', source_id: moveOf(M.offDuty).id, resolved_by: 'system:expired' });
        // The resolve was one statement for the winner only: the loser's UPDATE matched no open row.
        const resolves = h.db.calls.filter(c => c.table === 'notifications' && c.verb === 'update');
        expect(resolves).toHaveLength(1);
        const lines = rows('sweep_actions').map(l => ({ org: l.organization_id, job: l.job, subject: l.subject, record: l.record_id, outcome: l.outcome, count: l.count }));
        expect(lines.sort((x, y) => String(x.org).localeCompare(String(y.org)))).toEqual([
            { org: ORG, job: 'comms_lapse', subject: 'comms_moves', record: null, outcome: 'lapsed', count: 3 },
            { org: OTHER, job: 'comms_lapse', subject: 'comms_moves', record: null, outcome: 'lapsed', count: 1 },
        ]);
    });

    it('deletes the leases past their expiry (no log line) and keeps a live one', async () => {
        const out = await runCommsLapse();
        expect(out.leasesDeleted).toBe(2);
        expect(rows('comms_voice_leases').map(r => r.user_id)).toEqual([M.offDuty]);
        expect(rows('sweep_actions').some(l => l.subject === 'comms_voice_leases')).toBe(false);
    });

    it('never touches an order that is unexpired, answered or withdrawn', async () => {
        moveOf(M.onDuty).expires_at = isoIn(60_000);
        Object.assign(moveOf(M.unit20), { state: 'accepted', answered_at: isoIn(-500) });
        const out = await runCommsLapse();
        expect(out.lapsed).toBe(2);
        expect(moveOf(M.onDuty)).toMatchObject({ state: 'open', answered_at: null });
        expect(moveOf(M.unit20)).toMatchObject({ state: 'accepted' });
    });

    it('a failed candidate read lapses nothing and says so; the leases half still runs', async () => {
        h.db.failNext.push({ table: 'comms_moves', verb: 'select' });
        const out = await runCommsLapse();
        expect(out).toMatchObject({ lapsed: 0, failed: true, leasesDeleted: 2 });
        expect(rows('comms_moves').every(r => r.state === 'open')).toBe(true);
    });

    it('a second tick finds nothing left to do', async () => {
        await runCommsLapse();
        expect(await runCommsLapse()).toMatchObject({ lapsed: 0, resolved: 0, leasesDeleted: 0, failed: false });
    });
});

describe('retention — orders and calls after 90 days, never an open order', () => {
    it('removes the old answered orders and the old calls, keeps the young and every open one, one count line per org', async () => {
        await voiceDb.createNetCall(ORG, { senderId: M.dispatcher, room: 'radio-ops', netName: 'Ops', body: 'Old call.' });
        await voiceDb.createNetCall(ORG, { senderId: M.dispatcher, room: 'radio-ops', netName: 'Ops', body: 'New call.' });
        const old = isoIn(-91 * DAY);
        rows('comms_net_calls')[0].created_at = old;
        rows('comms_net_calls')[0].expires_at = isoIn(-91 * DAY + 7_200_000);
        const oldEnd = isoIn(-91 * DAY + 600_000);
        Object.assign(moveOf(M.offDuty), { created_at: old, expires_at: oldEnd, state: 'declined', answered_at: old });
        Object.assign(moveOf(M.onDuty), { created_at: old, expires_at: oldEnd, state: 'open', answered_at: null });
        Object.assign(moveOf(M.otherMember), { created_at: old, expires_at: oldEnd, state: 'lapsed', answered_at: old });
        const out = await pruneCommsRecords(90);
        expect(out.moves.total).toBe(2);
        expect(out.calls.total).toBe(1);
        expect(rows('comms_moves').map(r => r.target_user_id).sort()).toEqual([M.onDuty, M.unit20].sort());
        expect(rows('comms_net_calls').map(r => r.body)).toEqual(['New call.']);
        expect(out.moves.byOrg).toEqual({ [ORG]: 1, [OTHER]: 1 });
    });
});
