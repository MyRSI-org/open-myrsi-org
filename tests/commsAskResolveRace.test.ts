// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb, Row } from './fixtures/commsVoiceDb';

// =============================================================================
// An ask is owed work, and its bell row is written AFTER its order: createMoves inserts the order's rows, then
// tells each member in turn (one notify() each, a database round trip or three apiece, so a 25-member order is
// told over seconds). Anything that closes an ask in that window — a newer order that withdraws it (a
// dispatcher re-dragging the same people), the member's answer from an inbox read, the lapse — runs its
// resolve BEFORE the row exists and finds nothing. The row then lands open for an order nobody can answer any
// more: a permanent badge item the member cannot delete.
//
// Each case below drives that interleaving deterministically (a hook runs the other actor at the moment the
// first order's bell row is about to be written) with the REAL createMoves / answerMove / runCommsLapse and the
// REAL notify() / resolveNotifications() over the constraint-true fake. The invariant: no open action names an
// order that is not open. And the owed-work convention: a resolve that fails never fails, or stops, the
// mutation that closed the order.
// =============================================================================

type NotifyInput = { kind?: unknown; sourceId?: unknown; to?: unknown };

const h = vi.hoisted(() => ({
    db: null as unknown as FakeVoiceDb,
    beforeNotify: null as null | ((input: NotifyInput) => Promise<void>),
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: async () => undefined, loadRecipientProfiles: async () => new Map() }));
vi.mock('../lib/livekitRooms.js', () => ({ listRooms: async () => [], listParticipants: async () => [], removeParticipant: async () => 'absent' }));
// The real spine, with one seam: a hook that runs just before a bell row is written.
vi.mock('../lib/db/notifications.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/db/notifications')>();
    return {
        ...real,
        notify: async (input: Parameters<typeof real.notify>[0]) => {
            const hook = h.beforeNotify;
            if (hook) await hook(input as NotifyInput);
            return real.notify(input);
        },
    };
});

const voiceDb = await import('../lib/db/commsVoice');
const { runCommsLapse } = await import('../lib/db/sweeps/comms');
const { cache } = await import('../lib/cache');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, M, seedWorld, seedLease } = W;

const rows = (t: string): Row[] => h.db.tables[t] ?? [];
const MIN = 60_000;

/** Every open action (kind action, unresolved) must name an order that is still open. */
function orphans(): Row[] {
    return rows('notifications').filter((n) => {
        if (n.kind !== 'action' || n.resolved_at !== null) return false;
        const order = rows('comms_moves').find(m => String(m.id) === String(n.source_id));
        return order?.state !== 'open';
    });
}
const askOf = (moveId: unknown) => rows('notifications').find(n => n.kind === 'action' && String(n.source_id) === String(moveId));

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    h.beforeNotify = null;
    // Both on voice and off duty: every order to them is an ask (owed work).
    seedLease(h.db, M.offDuty, ORG, { talk: 'radio-ops' }, 30 * MIN);
    seedLease(h.db, M.unit20, ORG, { talk: 'radio-ops' }, 30 * MIN);
});

const order = (targetUserIds: number[], room: string, nowMs: number) => voiceDb.createMoves(ORG, {
    actorId: M.dispatcher, room, netName: room === 'radio-ops' ? 'Ops' : 'Dispatch', reason: null, targetUserIds,
}, nowMs);

describe('an ask closed before its bell row was written is resolved once the row exists', () => {
    it('a newer order withdraws an ask while the older order is still telling its members: no open action is left behind', async () => {
        const t0 = Date.now();
        let fired = false;
        h.beforeNotify = async (input) => {
            if (fired || input.kind !== 'action') return;
            fired = true;
            // The first order is telling its first member; a second order (a re-drag) names its second member.
            await order([M.unit20], 'radio-dispatch', t0 + 1_000);
        };
        const first = await order([M.offDuty, M.unit20], 'radio-ops', t0);
        h.beforeNotify = null;

        const withdrawn = first.get(M.unit20)!;
        expect(rows('comms_moves').find(m => m.id === withdrawn.moveId)).toMatchObject({ outcome: 'asked', state: 'withdrawn' });
        expect(orphans()).toEqual([]);
        expect(askOf(withdrawn.moveId)).toMatchObject({ user_id: M.unit20, resolved_by: 'system:withdrawn' });
        // The newer ask and the untouched one stay owed.
        expect(rows('notifications').filter(n => n.kind === 'action' && n.resolved_at === null).map(n => n.user_id).sort()).toEqual([M.offDuty, M.unit20].sort());
    });

    it('the member answered from an inbox read before their bell row was written: the row is resolved as theirs', async () => {
        let fired = false;
        h.beforeNotify = async (input) => {
            if (fired || input.kind !== 'action') return;
            fired = true;
            await voiceDb.answerMove(ORG, M.offDuty, String(input.sourceId), 'decline');
        };
        const made = await order([M.offDuty], 'radio-ops', Date.now());
        h.beforeNotify = null;

        const { moveId } = made.get(M.offDuty)!;
        expect(rows('comms_moves').find(m => m.id === moveId)).toMatchObject({ state: 'declined' });
        expect(orphans()).toEqual([]);
        expect(askOf(moveId)).toMatchObject({ user_id: M.offDuty, resolved_by: `user:${M.offDuty}` });
    });

    it('The row is resolved as expired', async () => {
        const t0 = Date.now();
        let fired = false;
        h.beforeNotify = async (input) => {
            if (fired || input.kind !== 'action') return;
            fired = true;
            await runCommsLapse(t0 + 11 * MIN);
        };
        const made = await order([M.offDuty], 'radio-ops', t0);
        h.beforeNotify = null;

        const { moveId } = made.get(M.offDuty)!;
        expect(rows('comms_moves').find(m => m.id === moveId)).toMatchObject({ state: 'lapsed' });
        expect(orphans()).toEqual([]);
        expect(askOf(moveId)).toMatchObject({ resolved_by: 'system:expired' });
    });

    it('an ask still open after its bell row is written stays owed (nothing resolved early)', async () => {
        const made = await order([M.offDuty, M.unit20], 'radio-ops', Date.now());
        for (const [target, move] of made) {
            expect(askOf(move.moveId), String(target)).toMatchObject({ user_id: target, resolved_at: null });
        }
    });
});

describe('a resolve that fails never fails or stops what closed the order (the owed-work convention)', () => {
    it('the answer stands and is answered when its bell row cannot be resolved', async () => {
        const made = await order([M.offDuty], 'radio-ops', Date.now());
        const { moveId } = made.get(M.offDuty)!;
        h.db.failNext.push({ table: 'notifications', verb: 'update' });
        await expect(voiceDb.answerMove(ORG, M.offDuty, moveId, 'accept')).resolves.toEqual({ state: 'accepted' });
        expect(rows('comms_moves').find(m => m.id === moveId)).toMatchObject({ state: 'accepted' });
    });

    it('a newer order withdrawing two asks: one failed resolve does not leave the other open', async () => {
        const t0 = Date.now();
        const first = await order([M.offDuty, M.unit20], 'radio-ops', t0);
        h.db.failNext.push({ table: 'notifications', verb: 'update' });
        await order([M.offDuty, M.unit20], 'radio-dispatch', t0 + 1_000);
        const states = [...first.values()].map(m => rows('comms_moves').find(r => r.id === m.moveId)?.state);
        expect(states).toEqual(['withdrawn', 'withdrawn']);
        // The database refused the first resolve; the second still ran.
        const stillOpen = [...first.values()].filter(m => askOf(m.moveId)?.resolved_at === null);
        expect(stillOpen).toHaveLength(1);
    });
});
