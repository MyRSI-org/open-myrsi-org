// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb, spineModel } from './fixtures/dutyDb';

// =============================================================================
// `duty:start` with a `watchId` (lib/db/duty.ts startShift), against the duty fake.
//   - the shift takes the slot's end and its capability (a slot naming none leaves the member's own);
//   - only the slot's holder, and only from 30 minutes before it starts to its end; below Watches refused in words;
//   - already on duty it is a top-up that extends the live shift to the slot's end, never shortening it; and a
//     plain top-up never cuts a watch's longer shift back to three hours.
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
const duty = await import('../lib/db/duty');
const { WATCH_WORDS } = await import('../lib/dutyWatch');

const live = (userId: number) => h.db.liveShift(userId)!;
const start = (userId: number, watchId: unknown, capability?: string) => duty.startShift({ organizationId: ORG, userId, watchId, ...(capability ? { capability } : {}) });

beforeEach(() => {
    W.seedDutyWorld(h.db, { mode: 'watches' });
    h.spine.reset();
    cache.clear();
});

describe("a start for one's watch", () => {
    it("takes the slot's end and capability", async () => {
        const w = h.db.addWatch({ holder_id: M.lead, capability: 'Medical', starts_at: isoIn(10 * MIN), ends_at: isoIn(8 * HOUR) });
        const row = await start(M.lead, w.id);
        expect(row.ends_at).toBe(w.ends_at);
        expect(row.capability).toBe('Medical');
        expect(live(M.lead).ends_at).toBe(w.ends_at);
    });

    it("a slot that names no capability leaves the member's own", async () => {
        const w = h.db.addWatch({ holder_id: M.lead, capability: null, starts_at: isoIn(-MIN), ends_at: isoIn(5 * HOUR) });
        const row = await start(M.lead, w.id, 'Medical');
        expect(row.capability).toBe('Medical');
        expect(row.ends_at).toBe(w.ends_at);
    });

    it("a slot naming a capability the org has since retired leaves the member's own, never the retired word", async () => {
        const w = h.db.addWatch({ holder_id: M.lead, capability: 'Retired Role', starts_at: isoIn(-MIN), ends_at: isoIn(5 * HOUR) });
        const row = await start(M.lead, w.id, 'Medical');
        expect(row.capability).toBe('Medical');
        const v = h.db.addWatch({ holder_id: M.mate, capability: 'medical', starts_at: isoIn(-MIN), ends_at: isoIn(5 * HOUR) });
        expect((await start(M.mate, v.id)).capability).toBe('Medical');
    });

    it("a failed read of the org's capability words refuses the start, never a shift without the watch's word; nobody goes on duty", async () => {
        const w = h.db.addWatch({ holder_id: M.lead, capability: 'Medical', starts_at: isoIn(-MIN), ends_at: isoIn(5 * HOUR) });
        h.db.failNext.push({ table: 'service_types', verb: 'select' });
        await expect(start(M.lead, w.id)).rejects.toThrow(duty.CAPABILITY_READ_FAILED);
        expect(h.db.liveShift(M.lead)).toBeFalsy();
        // A member's own word on a slot that names none: the same refusal, never "Unknown capability".
        const v = h.db.addWatch({ holder_id: M.mate, capability: null, starts_at: isoIn(-MIN), ends_at: isoIn(5 * HOUR) });
        h.db.failNext.push({ table: 'service_types', verb: 'select' });
        await expect(start(M.mate, v.id, 'Medical')).rejects.toThrow(duty.CAPABILITY_READ_FAILED);
        expect(h.db.liveShift(M.mate)).toBeFalsy();
        expect((await start(M.lead, w.id)).capability).toBe('Medical');
    });

    it('only its holder: another member is refused and nobody goes on duty', async () => {
        const w = h.db.addWatch({ holder_id: M.lead, starts_at: isoIn(-MIN), ends_at: isoIn(5 * HOUR) });
        await expect(start(M.mate, w.id)).rejects.toThrow(WATCH_WORDS.notYours);
        const open = h.db.addWatch({ starts_at: isoIn(-MIN), ends_at: isoIn(5 * HOUR) });
        await expect(start(M.mate, open.id)).rejects.toThrow(WATCH_WORDS.notYours);
        expect(h.db.liveShift(M.mate)).toBeUndefined();
    });

    it('from 30 minutes before it starts to its end', async () => {
        const early = h.db.addWatch({ holder_id: M.lead, starts_at: isoIn(31 * MIN), ends_at: isoIn(5 * HOUR) });
        await expect(start(M.lead, early.id)).rejects.toThrow(WATCH_WORDS.notOpenYet);
        expect(h.db.liveShift(M.lead)).toBeUndefined();
        const ended = h.db.addWatch({ holder_id: M.mate, starts_at: isoIn(-3 * HOUR), ends_at: isoIn(-MIN) });
        await expect(start(M.mate, ended.id)).rejects.toThrow(WATCH_WORDS.ended);
        const soon = h.db.addWatch({ holder_id: M.third, starts_at: isoIn(29 * MIN), ends_at: isoIn(5 * HOUR) });
        await start(M.third, soon.id);
        expect(live(M.third).ends_at).toBe(soon.ends_at);
    });

    it('below Watches a watch id is refused in words', async () => {
        W.seedDutyWorld(h.db, { mode: 'elements' });
        cache.clear();
        const w = h.db.addWatch({ holder_id: M.lead, starts_at: isoIn(-MIN), ends_at: isoIn(5 * HOUR) });
        await expect(start(M.lead, w.id)).rejects.toThrow(WATCH_WORDS.noRota);
        expect(h.db.liveShift(M.lead)).toBeUndefined();
    });
});

describe('already on duty: extends, never shortens', () => {
    it("a live shift ending sooner runs on to the slot's end", async () => {
        const shift = h.db.startShift(M.lead, { ends_at: isoIn(HOUR) });
        const w = h.db.addWatch({ holder_id: M.lead, starts_at: isoIn(-MIN), ends_at: isoIn(6 * HOUR) });
        const row = await start(M.lead, w.id);
        expect(row.id).toBe(shift.id);
        expect(row.ends_at).toBe(w.ends_at);
    });

    it("a live shift ending later keeps its end", async () => {
        const later = isoIn(10 * HOUR);
        const shift = h.db.startShift(M.lead, { ends_at: later });
        const w = h.db.addWatch({ holder_id: M.lead, starts_at: isoIn(-MIN), ends_at: isoIn(2 * HOUR) });
        const row = await start(M.lead, w.id);
        expect(row.id).toBe(shift.id);
        expect(Date.parse(row.ends_at)).toBe(Date.parse(later));
    });

    it("a plain top-up never cuts a watch's shift back to three hours", async () => {
        const w = h.db.addWatch({ holder_id: M.lead, starts_at: isoIn(-MIN), ends_at: isoIn(8 * HOUR) });
        await start(M.lead, w.id);
        await duty.topUpShift({ organizationId: ORG, userId: M.lead });
        expect(live(M.lead).ends_at).toBe(w.ends_at);
        await duty.startShift({ organizationId: ORG, userId: M.lead });
        expect(live(M.lead).ends_at).toBe(w.ends_at);
    });
});
