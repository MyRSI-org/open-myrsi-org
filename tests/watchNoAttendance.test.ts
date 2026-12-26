// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb, spineModel } from './fixtures/dutyDb';

// =============================================================================
// No attendance by the back door, against the duty fake.
//   - the cover and the board's own watch line carry exactly their keys: no count per member, no claim time, no
//     creator, and never the tick's claim columns (`reminded_at`, `gap_told_at`), even when they are set;
//   - no watch read selects those columns: only the slot's end clears them (settleEndedWatches), and once a slot has
//     ended they are NULL, so nothing kept says whether its holder turned up;
//   - a start for a watch leaves no trace of the slot on the shift.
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
const { ORG, M, ROLE, HOUR, isoIn, viewer, PERMS } = W;
const MIN = 60_000;
const { cache } = await import('../lib/cache');
const duty = await import('../lib/db/duty');
const { getDutyCover } = await import('../lib/db/dutyCover');
const { settleEndedWatches } = await import('../lib/db/dutyWatches');

const TICK = { reminded_at: isoIn(-30 * MIN), gap_told_at: isoIn(-10 * MIN) };

beforeEach(() => {
    W.seedDutyWorld(h.db, { mode: 'watches' });
    h.spine.reset();
    cache.clear();
});

describe('what the reads carry', () => {
    it('the cover: its keys and the slot keys exactly, never the tick columns, a claim time or a count per member', async () => {
        h.db.addWatch({ holder_id: M.mate, starts_at: isoIn(-20 * MIN), ends_at: isoIn(2 * HOUR), ...TICK });
        h.db.addWatch({ holder_id: M.mate, starts_at: isoIn(3 * HOUR), ends_at: isoIn(5 * HOUR) });
        const r = await getDutyCover(ORG, { id: M.lead, permissions: ['user:toggle_duty'] }, { clientRoleId: ROLE.client });
        expect(Object.keys(r).sort()).toEqual(['endsAt', 'gaps', 'meta', 'mode', 'slots', 'startsAt', 'timeZone', 'week']);
        if (!('slots' in r)) throw new Error('no slots');
        for (const s of r.slots) expect(Object.keys(s).sort()).toEqual(['capability', 'endsAt', 'gap', 'holder', 'id', 'mine', 'startsAt', 'takeAt']);
        const json = JSON.stringify(r);
        for (const v of [TICK.reminded_at, TICK.gap_told_at]) expect(json).not.toContain(v);
        expect(json).not.toMatch(/reminded|gap_told|told|claimed|created|count/i);
    });

    it("the board's watch line: its keys exactly", async () => {
        const mine = h.db.addWatch({ holder_id: M.lead, starts_at: isoIn(HOUR), ends_at: isoIn(3 * HOUR), ...TICK });
        h.db.addWatch({ holder_id: M.mate, starts_at: mine.ends_at, ends_at: isoIn(5 * HOUR) });
        const board = await duty.getDutyBoard(ORG, viewer(M.lead, PERMS.member), { clientRoleId: ROLE.client });
        expect(Object.keys(board.myWatch!).sort()).toEqual(['after', 'before', 'capability', 'endsAt', 'id', 'startsAt']);
        expect(board.myWatch).toMatchObject({ id: mine.id, before: null, after: { holder: { id: M.mate } } });
        expect(JSON.stringify(board)).not.toMatch(/reminded|gap_told|claimed/i);
    });

    it('no watch read selects the tick columns', async () => {
        const w = h.db.addWatch({ holder_id: M.lead, starts_at: isoIn(HOUR), ends_at: isoIn(3 * HOUR), ...TICK });
        await getDutyCover(ORG, { id: M.lead, permissions: ['user:toggle_duty'] }, { clientRoleId: ROLE.client });
        await duty.getDutyBoard(ORG, viewer(M.lead, PERMS.member), { clientRoleId: ROLE.client });
        h.db.startShift(M.mate);
        await duty.startShift({ organizationId: ORG, userId: M.lead, watchId: w.id }).catch(() => undefined);
        const reads = h.db.calls.filter((c) => c.table === 'duty_watches' && c.verb === 'select');
        expect(reads.length).toBeGreaterThan(0);
        for (const c of reads) expect(c.columns ?? '*').not.toMatch(/reminded_at|gap_told_at|\*/);
    });
});

describe('the end clears the claim columns', () => {
    it('an ended slot keeps no trace of the tick; a running one is left to it', async () => {
        const ended = h.db.addWatch({ holder_id: M.lead, starts_at: isoIn(-3 * HOUR), ends_at: isoIn(-MIN), ...TICK });
        const running = h.db.addWatch({ holder_id: M.mate, starts_at: isoIn(-HOUR), ends_at: isoIn(HOUR), ...TICK });
        const first = await settleEndedWatches(ORG);
        expect(first.cleared).toBe(1);
        expect(ended).toMatchObject({ reminded_at: null, gap_told_at: null, holder_id: M.lead });
        expect(running).toMatchObject(TICK);
        // A second replica changes nothing.
        expect((await settleEndedWatches(ORG)).cleared).toBe(0);
    });
});

describe('a shift started for a watch', () => {
    it('carries nothing of the slot', async () => {
        const w = h.db.addWatch({ holder_id: M.lead, capability: 'Medical', starts_at: isoIn(-MIN), ends_at: isoIn(4 * HOUR) });
        const row = await duty.startShift({ organizationId: ORG, userId: M.lead, watchId: w.id });
        const stored = h.db.liveShift(M.lead)!;
        expect(JSON.stringify(row)).not.toContain(String(w.id));
        expect(JSON.stringify(stored)).not.toContain(String(w.id));
        expect(Object.keys(stored).some((k) => /watch|slot/i.test(k))).toBe(false);
    });
});
