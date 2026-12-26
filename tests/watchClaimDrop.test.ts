// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb, spineModel } from './fixtures/dutyDb';

// =============================================================================
// The member's watch verbs (lib/db/dutyWatches.ts), against the duty fake (031's window CHECK and its EXCLUDE, one
// holder in one place at a time).
//   - a claim ("Take") of an open slot is claim-first: two claims at once write one holder, the other is told in words;
//   - an overlap with a slot the member already holds is refused by the constraint, in words, nothing written;
//   - no capability check: any member may take any slot.
//   - a claim inside the member's away spell is refused;
//   - the no-show take: a held slot only from 15 minutes in, and only while its holder has no live shift.
//   - a drop needs no reason, only the holding; another member's slot is refused;
//   - below Watches every verb is refused in words, and an ended slot is never claimed or dropped.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeDutyDb, spine: null as unknown as ReturnType<typeof spineModel> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeDutyDb, spineModel: model } = await import('./fixtures/dutyDb');
    h.db = makeDutyDb();
    h.spine = model(() => h.db);
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: (i: Record<string, unknown>) => h.spine.notify(i),
    resolveNotifications: (i: Parameters<ReturnType<typeof spineModel>['resolveNotifications']>[0]) => h.spine.resolveNotifications(i),
    createNotification: async () => null,
}));
vi.mock('../lib/audit.js', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const W = await import('./fixtures/dutyDb');
const { ORG, M, HOUR, isoIn } = W;
const MIN = 60_000;
const { cache } = await import('../lib/cache');
const watches = await import('../lib/db/dutyWatches');
const { WATCH_WORDS } = await import('../lib/dutyWatch');

const slot = (id: unknown) => (h.db.tables.duty_watches ?? []).find((w) => w.id === id)!;
const claim = (userId: number, watchId: unknown) => watches.claimWatch({ organizationId: ORG, userId, watchId });
const drop = (userId: number, watchId: unknown) => watches.dropWatch({ organizationId: ORG, userId, watchId });

beforeEach(() => {
    W.seedDutyWorld(h.db, { mode: 'watches' });
    h.spine.reset();
    cache.clear();
});

describe('claim (Take) an open slot', () => {
    it('two claims at once: one holder, the other told it was taken', async () => {
        const w = h.db.addWatch();
        const results = await Promise.allSettled([claim(M.lead, w.id), claim(M.mate, w.id)]);
        const won = results.filter((r) => r.status === 'fulfilled');
        const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
        expect(won).toHaveLength(1);
        expect(lost).toHaveLength(1);
        expect(lost[0].reason.message).toBe(WATCH_WORDS.taken);
        expect([M.lead, M.mate]).toContain(slot(w.id).holder_id);
        expect(slot(w.id).claimed_at).not.toBeNull();
    });

    it('an overlap with a slot the member holds is refused by the constraint, nothing written', async () => {
        h.db.addWatch({ holder_id: M.lead, starts_at: isoIn(HOUR), ends_at: isoIn(4 * HOUR) });
        const other = h.db.addWatch({ starts_at: isoIn(3 * HOUR), ends_at: isoIn(6 * HOUR) });
        await expect(claim(M.lead, other.id)).rejects.toThrow(WATCH_WORDS.overlap);
        expect(slot(other.id).holder_id).toBeNull();
        // Back to back is not an overlap ([) windows).
        const next = h.db.addWatch({ starts_at: isoIn(4 * HOUR), ends_at: isoIn(7 * HOUR) });
        await claim(M.lead, next.id);
        expect(slot(next.id).holder_id).toBe(M.lead);
    });

    it('no capability check: a slot for any capability is any member\'s to take', async () => {
        h.db.startShift(M.mate, { capability: 'Medical' });
        const w = h.db.addWatch({ capability: 'Security' });
        await claim(M.mate, w.id);
        expect(slot(w.id).holder_id).toBe(M.mate);
    });

    it('a claim inside the member\'s away spell is refused; outside it is taken', async () => {
        const day = (ms: number) => new Date(Date.now() + ms).toISOString().slice(0, 10);
        h.db.tables.member_absences = [{ id: 'ab-1', organization_id: ORG, user_id: M.mate, starts_on: day(0), ends_on: day(2 * 24 * HOUR), ended_at: null }];
        const inside = h.db.addWatch({ starts_at: isoIn(HOUR), ends_at: isoIn(3 * HOUR) });
        await expect(claim(M.mate, inside.id)).rejects.toThrow(WATCH_WORDS.away);
        expect(slot(inside.id).holder_id).toBeNull();
        const after = h.db.addWatch({ starts_at: isoIn(5 * 24 * HOUR), ends_at: isoIn(5 * 24 * HOUR + 2 * HOUR) });
        await claim(M.mate, after.id);
        expect(slot(after.id).holder_id).toBe(M.mate);
    });

    it('a slot already yours is yours (a double tap writes nothing new)', async () => {
        const w = h.db.addWatch({ holder_id: M.lead });
        const before = slot(w.id).claimed_at;
        await expect(claim(M.lead, w.id)).resolves.toEqual({ watchId: w.id });
        expect(slot(w.id).claimed_at).toBe(before);
    });
});

describe('the no-show take', () => {
    it('a held slot is taken only from 15 minutes in, while its holder has no live shift', async () => {
        const early = h.db.addWatch({ holder_id: M.mate, starts_at: isoIn(-14 * MIN), ends_at: isoIn(2 * HOUR) });
        await expect(claim(M.third, early.id)).rejects.toThrow(WATCH_WORDS.notYet);
        expect(slot(early.id).holder_id).toBe(M.mate);

        const late = h.db.addWatch({ holder_id: M.lead, starts_at: isoIn(-16 * MIN), ends_at: isoIn(2 * HOUR) });
        await claim(M.third, late.id);
        expect(slot(late.id).holder_id).toBe(M.third);
    });

    it('a holder on a live shift keeps the slot, whenever it is', async () => {
        h.db.startShift(M.mate);
        const w = h.db.addWatch({ holder_id: M.mate, starts_at: isoIn(-40 * MIN), ends_at: isoIn(2 * HOUR) });
        await expect(claim(M.third, w.id)).rejects.toThrow(WATCH_WORDS.holderOnDuty);
        expect(slot(w.id).holder_id).toBe(M.mate);
    });

    it('a held slot that has not started is never taken', async () => {
        const w = h.db.addWatch({ holder_id: M.mate });
        await expect(claim(M.third, w.id)).rejects.toThrow(WATCH_WORDS.held);
        expect(slot(w.id).holder_id).toBe(M.mate);
    });
});

describe('drop', () => {
    it('needs no reason, only the holding; the slot is open again', async () => {
        const w = h.db.addWatch({ holder_id: M.lead });
        await expect(drop(M.lead, w.id)).resolves.toEqual({ dropped: true });
        expect(slot(w.id)).toMatchObject({ holder_id: null, claimed_at: null });
    });

    it("another member's slot is refused, nothing written", async () => {
        const w = h.db.addWatch({ holder_id: M.lead });
        await expect(drop(M.mate, w.id)).rejects.toThrow(WATCH_WORDS.notYours);
        expect(slot(w.id).holder_id).toBe(M.lead);
    });
});

describe('the floor and the clock', () => {
    it('below Watches, claim and drop are refused in words and nothing is written', async () => {
        W.seedDutyWorld(h.db, { mode: 'elements' });
        cache.clear();
        const open = h.db.addWatch();
        const held = h.db.addWatch({ holder_id: M.lead, starts_at: isoIn(10 * HOUR), ends_at: isoIn(12 * HOUR) });
        await expect(claim(M.mate, open.id)).rejects.toThrow(WATCH_WORDS.noRota);
        await expect(drop(M.lead, held.id)).rejects.toThrow(WATCH_WORDS.noRota);
        expect(slot(open.id).holder_id).toBeNull();
        expect(slot(held.id).holder_id).toBe(M.lead);
    });

    it('an ended slot is neither claimed nor dropped', async () => {
        const open = h.db.addWatch({ starts_at: isoIn(-3 * HOUR), ends_at: isoIn(-HOUR) });
        const held = h.db.addWatch({ holder_id: M.lead, starts_at: isoIn(-3 * HOUR), ends_at: isoIn(-HOUR) });
        await expect(claim(M.mate, open.id)).rejects.toThrow(WATCH_WORDS.ended);
        await expect(drop(M.lead, held.id)).rejects.toThrow(WATCH_WORDS.ended);
        expect(slot(held.id).holder_id).toBe(M.lead);
    });
});
