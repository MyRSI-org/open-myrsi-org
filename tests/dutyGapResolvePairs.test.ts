// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb, spineModel } from './fixtures/dutyDb';

// =============================================================================
// The watch gap is owed work for the keepers, written ONLY with every path that resolves it, against the duty
// fake and a spine model over its notifications table.
//   - owed: a drop, a release (away or leaving) of a slot starting within 7 days (oweWatchGaps), and the tick's no-show
//     (tellWatchGap), each under the slot's `gap_told_at` claim, the release reached through its callers too, each ONE
//     notify() per slot (a row per keeper), to the keeper permission (request:dispatch) as a literal, generic ("A watch
//     needs cover", no holder named), linked to the cover; never for a slot 8 days off, never twice for one holding,
//     never for a slot published empty, never below Watches.
//   - resolved, quietly (no notice of its own): a claim of the open slot, the no-show take, the holder going on duty
//     (a plain start, a watch start, a bring-on), the keeper's remove, the slot's end (`system:expired`, through the tick
//     as well; a gone slot's once older than any slot it could name) and the mode lowered below Watches (`system:mode_changed`).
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
vi.mock('../lib/db/memberProfiles.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/memberProfiles')>()),
    readProfileMember: async () => ({ timezone: null }),
}));
vi.mock('../lib/db/personnelChanges.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/personnelChanges')>()),
    recordChange: async () => undefined,
}));

const W = await import('./fixtures/dutyDb');
const { ORG, M, HOUR, isoIn } = W;
const MIN = 60_000;
const DAY = 24 * HOUR;
const { cache } = await import('../lib/cache');
const duty = await import('../lib/db/duty');
const watches = await import('../lib/db/dutyWatches');
const { isNotificationLink } = await import('../lib/notificationSpine');
const { setAway } = await import('../lib/db/absences');
const { runWatchTick } = await import('../lib/db/sweeps/dutyWatches');

const gaps = (slotId?: string) => h.spine.openGaps(slotId);
const gapRows = (slotId: string) => (h.db.tables.notifications ?? []).filter((r) => r.type === 'duty_watch_gap' && r.source_id === slotId);
const setMode = (mode: string) => { h.db.tables.settings[0].value = { name: 'ORG', dutyMode: mode }; cache.clear(); };

/** A slot dropped by its holder: open, and owed. */
async function droppedGap(over: Record<string, unknown> = {}): Promise<string> {
    const w = h.db.addWatch({ holder_id: M.lead, ...over });
    await watches.dropWatch({ organizationId: ORG, userId: M.lead, watchId: w.id });
    expect(gaps(String(w.id))).toHaveLength(1);
    return String(w.id);
}
/** A no-show's slot as the tick leaves it: held, running 20 minutes, the holder off duty, owed (runWatchTick). */
async function noShowGap(holder: number = M.mate): Promise<string> {
    const w = h.db.addWatch({ holder_id: holder, starts_at: isoIn(-20 * MIN), ends_at: isoIn(2 * HOUR) });
    await runWatchTick();
    expect(gaps(String(w.id))).toHaveLength(1);
    return String(w.id);
}
/** The resolve closed every copy and sent nothing of its own. */
function expectResolvedQuietly(slotId: string, by: string, notifiedBefore: number) {
    expect(gaps(slotId)).toHaveLength(0);
    expect(gapRows(slotId).map((r) => r.resolved_by)).toEqual([by]);
    expect(h.spine.notified.filter((n) => n.type === 'duty_watch_gap')).toHaveLength(notifiedBefore);
}

beforeEach(() => {
    W.seedDutyWorld(h.db, { mode: 'watches' });
    h.db.tables.pricing_tiers = [{ tier_name: 'free', max_members: null, is_active: true }];
    h.spine.reset();
    cache.clear();
});

describe('who is owed, and how', () => {
    it('a drop owes ONE generic action row to the keeper permission, linked to the cover', async () => {
        const id = await droppedGap();
        const [n] = h.spine.notified;
        expect(h.spine.notified).toHaveLength(1);
        expect(n).toMatchObject({
            organizationId: ORG, to: { permission: 'request:dispatch' }, kind: 'action', category: 'ops_duty',
            source: 'duty_watch', sourceId: id, type: 'duty_watch_gap', title: 'A watch needs cover',
        });
        expect(isNotificationLink(n.link)).toBe(true);
        const words = `${n.title} ${n.body ?? ''}`;
        for (const u of h.db.tables.users) expect(words).not.toContain(String(u.name));
    });

    it('a release on leaving owes each slot within 7 days, once, and nothing for one further off', async () => {
        const soon = h.db.addWatch({ holder_id: M.mate, starts_at: isoIn(2 * DAY), ends_at: isoIn(2 * DAY + 2 * HOUR) });
        const far = h.db.addWatch({ holder_id: M.mate, starts_at: isoIn(8 * DAY), ends_at: isoIn(8 * DAY + 2 * HOUR) });
        const res = await watches.releaseWatchesOf(ORG, M.mate, Date.now(), null, 'left');
        expect(res).toEqual({ released: 2 });
        expect(h.db.tables.duty_watches.every((w) => w.holder_id === null)).toBe(true);
        expect(gaps(String(soon.id))).toHaveLength(1);
        expect(gaps(String(far.id))).toHaveLength(0);
        // A second opening of a slot already owed owes nothing new.
        await watches.oweWatchGaps(ORG, [soon as never]);
        expect(gapRows(String(soon.id))).toHaveLength(1);
    });

    it('a slot published empty owes nothing, and nothing is owed below Watches', async () => {
        await watches.addWatches({ organizationId: ORG, createdBy: M.officer, weekOf: new Date(Date.now() + 14 * DAY).toISOString().slice(0, 10), days: [0], start: '19:00', end: '23:00', weeks: 1, timeZone: 'UTC' });
        expect(h.spine.notified).toHaveLength(0);
        setMode('elements');
        h.db.addWatch({ holder_id: M.mate, starts_at: isoIn(HOUR), ends_at: isoIn(3 * HOUR) });
        await watches.releaseWatchesOf(ORG, M.mate, Date.now(), null, 'left');
        expect(gaps()).toHaveLength(0);
    });
});

describe('owed through the callers', () => {
    const tomorrow = () => new Date(Date.now() + DAY).toISOString().slice(0, 10);

    it("leaving (releaseWatchesOnLeaving) opens every held slot not ended, the running one too, and owes each once", async () => {
        const running = h.db.addWatch({ holder_id: M.mate, starts_at: isoIn(-HOUR), ends_at: isoIn(HOUR) });
        const ahead = h.db.addWatch({ holder_id: M.mate, starts_at: isoIn(2 * DAY), ends_at: isoIn(2 * DAY + 2 * HOUR) });
        const ended = h.db.addWatch({ holder_id: M.mate, starts_at: isoIn(-3 * HOUR), ends_at: isoIn(-HOUR) });
        const others = h.db.addWatch({ holder_id: M.third, starts_at: isoIn(2 * HOUR), ends_at: isoIn(4 * HOUR) });
        await watches.releaseWatchesOnLeaving(ORG, M.mate);
        const holder = (w: { id?: unknown }) => h.db.tables.duty_watches.find((x) => x.id === w.id)!.holder_id;
        expect([holder(running), holder(ahead), holder(ended), holder(others)]).toEqual([null, null, M.mate, M.third]);
        expect(gaps(String(running.id))).toHaveLength(1);
        expect(gaps(String(ahead.id))).toHaveLength(1);
        expect(gaps()).toHaveLength(2);
    });

    it('leaving never throws on a failed write: the leaving stands, nothing is owed', async () => {
        h.db.addWatch({ holder_id: M.mate });
        h.db.failNext.push({ table: 'duty_watches', verb: 'update' });
        await expect(watches.releaseWatchesOnLeaving(ORG, M.mate)).resolves.toBeUndefined();
        expect(gaps()).toHaveLength(0);
    });

    it('an away (setAway) over a held slot owes it', async () => {
        const w = h.db.addWatch({ holder_id: M.mate, starts_at: new Date(Date.parse(`${tomorrow()}T10:00:00.000Z`)).toISOString(), ends_at: new Date(Date.parse(`${tomorrow()}T12:00:00.000Z`)).toISOString() });
        await setAway(ORG, M.mate, { startsOn: tomorrow(), endsOn: tomorrow() });
        expect(gaps(String(w.id))).toHaveLength(1);
        expect(h.spine.notified[0]).toMatchObject({ to: { permission: 'request:dispatch' }, kind: 'action', type: 'duty_watch_gap' });
    });

    it("the tick's no-show (runWatchTick) owes it once, however many ticks", async () => {
        const w = h.db.addWatch({ holder_id: M.mate, starts_at: isoIn(-20 * MIN), ends_at: isoIn(2 * HOUR) });
        h.db.tables.pricing_tiers = [{ tier_name: 'free', max_members: null, is_active: true }];
        await runWatchTick();
        await runWatchTick();
        expect(gapRows(String(w.id))).toHaveLength(1);
        expect(gaps(String(w.id))).toHaveLength(1);
    });
});

describe('every path resolves it, quietly', () => {
    it("the slot's end through the tick (runWatchTick)", async () => {
        const id = await noShowGap(M.mate);
        const w = h.db.tables.duty_watches.find((x) => x.id === id)!;
        w.starts_at = isoIn(-2 * HOUR);
        w.ends_at = isoIn(-MIN);
        await runWatchTick();
        expectResolvedQuietly(id, 'system:expired', 1);
    });

    it('a claim of the open slot', async () => {
        const id = await droppedGap();
        await watches.claimWatch({ organizationId: ORG, userId: M.mate, watchId: id });
        expectResolvedQuietly(id, `user:${M.mate}`, 1);
    });

    it("the no-show take", async () => {
        const id = await noShowGap(M.mate);
        await watches.claimWatch({ organizationId: ORG, userId: M.third, watchId: id });
        expectResolvedQuietly(id, `user:${M.third}`, 1);
    });

    it('a take that did not land resolves nothing: the slot is still owed', async () => {
        const id = await noShowGap(M.mate);
        const client = h.db.client as unknown as { rpc: (fn: string, a: Record<string, unknown>) => Promise<unknown> };
        const real = client.rpc;
        client.rpc = async (fn, a) => {
            if (fn !== 'duty_take_watch') return real(fn, a);
            client.rpc = real;
            return { data: 'gone', error: null };
        };
        await expect(watches.claimWatch({ organizationId: ORG, userId: M.third, watchId: id })).rejects.toThrow();
        expect(gaps(id)).toHaveLength(1);
    });

    it('the holder going on duty: a plain start', async () => {
        const id = await noShowGap(M.mate);
        await duty.startShift({ organizationId: ORG, userId: M.mate });
        expectResolvedQuietly(id, `user:${M.mate}`, 1);
    });

    it('the holder going on duty: a start for the watch', async () => {
        const id = await noShowGap(M.mate);
        await duty.startShift({ organizationId: ORG, userId: M.mate, watchId: id });
        expectResolvedQuietly(id, `user:${M.mate}`, 1);
    });

    it('the holder brought on by the desk', async () => {
        const id = await noShowGap(M.mate);
        await duty.bringOnShift({ organizationId: ORG, actorId: M.officer, targetUserId: M.mate });
        expect(gaps(id)).toHaveLength(0);
        expect(gapRows(id).map((r) => r.resolved_by)).toEqual([`user:${M.officer}`]);
    });

    it("the keeper's remove", async () => {
        const id = await droppedGap();
        await watches.removeWatch({ organizationId: ORG, removedBy: M.officer, watchId: id });
        expectResolvedQuietly(id, `user:${M.officer}`, 1);
    });

    it("the slot's end, and a gap older than any slot it could name (its slot gone)", async () => {
        const id = await noShowGap(M.mate);
        const gone = await droppedGap();
        const fresh = await droppedGap({ starts_at: isoIn(5 * HOUR), ends_at: isoIn(6 * HOUR) });
        h.db.tables.duty_watches = h.db.tables.duty_watches.filter((w) => w.id !== gone && w.id !== fresh);
        for (const r of gapRows(gone)) r.created_at = isoIn(-(7 * DAY + 14 * HOUR));
        const w = h.db.tables.duty_watches.find((x) => x.id === id)!;
        // Ended, and an hour long (031's window CHECK holds on the end's own clear).
        w.starts_at = isoIn(-HOUR);
        w.ends_at = isoIn(-MIN);
        const res = await watches.settleEndedWatches(ORG);
        expect(res.resolved).toBe(2);
        expectResolvedQuietly(id, 'system:expired', 3);
        expect(gapRows(gone).map((r) => r.resolved_by)).toEqual(['system:expired']);
        // A gap younger than that may still name a slot that has not ended: it waits (the keeper's remove resolves its own).
        expect(gaps(fresh)).toHaveLength(1);
    });

    it('the slot still running is not resolved by the end', async () => {
        const id = await noShowGap(M.mate);
        await watches.settleEndedWatches(ORG);
        expect(gaps(id)).toHaveLength(1);
    });

    it('the mode lowered below Watches', async () => {
        const id = await droppedGap();
        setMode('elements');
        await duty.reconcileDutyMode(ORG);
        expectResolvedQuietly(id, 'system:mode_changed', 1);
    });
});
