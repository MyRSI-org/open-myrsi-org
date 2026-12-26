// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb, spineModel } from './fixtures/dutyDb';

// =============================================================================
// The watch tick (lib/db/sweeps/dutyWatches.ts runWatchTick, inside duty_cleanup), against the duty fake.
//   - claim-first on the slot's own column: two replicas at once send ONE reminder and owe ONE gap;
//   - the reminder: within 15 minutes before a held slot, its holder told "Your watch starts soon" (fyi, self, linked);
//     skipped while the holder is on duty, away over the slot, on the Client ROLE ID or deleted, and for an org below
//     Watches, suspended or locked; a slot dropped and taken again reminds its new holder;
//   - the no-show: 15 minutes into a held slot whose holder has no live shift, the keepers' gap; none while the holder is
//     on duty; a Client's live shift never covers; never for an org below Watches;
//   - the end: the slot's claim columns back to NULL and its gap resolved `system:expired`, whatever the org's state;
//   - never throws, never writes a holder, writes no sweep-log line.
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
const watches = await import('../lib/db/dutyWatches');
const { runWatchTick } = await import('../lib/db/sweeps/dutyWatches');
const { isNotificationLink } = await import('../lib/notificationSpine');

const row = (w: { id?: unknown }) => h.db.tables.duty_watches.find((x) => x.id === w.id)!;
const reminders = () => h.spine.notified.filter((n) => n.type === 'duty_watch_reminder');
const gapNotices = () => h.spine.notified.filter((n) => n.type === 'duty_watch_gap');
const setMode = (mode: string) => { h.db.tables.settings[0].value = { name: 'ORG', dutyMode: mode }; cache.clear(); };
const soon = (holder: number = M.mate) => h.db.addWatch({ holder_id: holder, starts_at: isoIn(10 * MIN), ends_at: isoIn(2 * HOUR) });
const noShow = (holder: number = M.mate) => h.db.addWatch({ holder_id: holder, starts_at: isoIn(-20 * MIN), ends_at: isoIn(2 * HOUR) });
const today = () => new Date().toISOString().slice(0, 10);

beforeEach(() => {
    W.seedDutyWorld(h.db, { mode: 'watches' });
    h.db.tables.pricing_tiers = [{ tier_name: 'free', max_members: null, is_active: true }];
    h.db.tables.sweep_actions = [];
    h.spine.reset();
    cache.clear();
});

describe('two replicas, one notice', () => {
    it('two ticks at once send one reminder and owe one gap', async () => {
        const a = soon(M.mate);
        const b = noShow(M.third);
        const [r1, r2] = await Promise.all([runWatchTick(), runWatchTick()]);
        expect(r1.reminded + r2.reminded).toBe(1);
        expect(r1.gaps + r2.gaps).toBe(1);
        expect(reminders()).toHaveLength(1);
        expect(gapNotices()).toHaveLength(1);
        expect(h.spine.openGaps(String(b.id))).toHaveLength(1);
        // A third tick a minute on sends nothing new.
        await runWatchTick();
        expect(reminders()).toHaveLength(1);
        expect(gapNotices()).toHaveLength(1);
        // It never writes a holder, and never a sweep-log line.
        expect([row(a).holder_id, row(b).holder_id]).toEqual([M.mate, M.third]);
        expect(h.db.tables.sweep_actions).toEqual([]);
    });
});

describe('the reminder', () => {
    it('goes to the holder alone, generic and linked to the cover, within 15 minutes of the start', async () => {
        const w = soon(M.mate);
        const later = h.db.addWatch({ holder_id: M.third, starts_at: isoIn(30 * MIN), ends_at: isoIn(2 * HOUR) });
        await runWatchTick();
        expect(reminders()).toHaveLength(1);
        const [n] = reminders();
        expect(n).toMatchObject({ organizationId: ORG, to: { users: [M.mate] }, kind: 'fyi', category: 'ops_duty', sourceId: w.id, title: 'Your watch starts soon' });
        expect(isNotificationLink(n.link)).toBe(true);
        expect(row(later).reminded_at).toBeNull();
    });

    it('is skipped while the holder is on duty, away over the slot, on the Client role or deleted', async () => {
        h.db.startShift(M.lead);
        soon(M.lead);
        h.db.tables.member_absences.push({ id: 'ab-1', organization_id: ORG, user_id: M.mate, starts_on: today(), ends_on: new Date(Date.now() + 2 * HOUR).toISOString().slice(0, 10), ended_at: null }); // through the slot's own day (a slot 10 minutes before midnight UTC starts tomorrow)
        soon(M.mate);
        soon(M.client);
        h.db.tables.users.find((u) => u.id === M.third)!.deleted_at = isoIn(-HOUR);
        soon(M.third);
        await runWatchTick();
        expect(reminders()).toEqual([]);
        expect(h.db.tables.duty_watches.every((w) => w.reminded_at === null)).toBe(true);
    });

    it('a Client role that cannot be placed reminds nobody in the org', async () => {
        soon(M.mate);
        // No role of the org at all (getSystemRoles' name fallback would otherwise place the first role as the Client).
        h.db.tables.roles = h.db.tables.roles.filter((r) => r.organization_id !== ORG);
        await runWatchTick();
        expect(reminders()).toEqual([]);
    });

    it('a slot dropped after its reminder and taken again reminds its new holder', async () => {
        const w = soon(M.mate);
        await runWatchTick();
        await watches.dropWatch({ organizationId: ORG, userId: M.mate, watchId: w.id });
        await watches.claimWatch({ organizationId: ORG, userId: M.third, watchId: w.id });
        await runWatchTick();
        expect(reminders().map((n) => (n.to as { users: number[] }).users)).toEqual([[M.mate], [M.third]]);
    });
});

describe('the no-show', () => {
    it('a holder on duty is covering: no gap; a Client\'s live shift never covers', async () => {
        h.db.startShift(M.mate);
        const covered = noShow(M.mate);
        h.db.startShift(M.client);
        const client = noShow(M.client);
        await runWatchTick();
        expect(h.spine.openGaps(String(covered.id))).toHaveLength(0);
        expect(row(covered).gap_told_at).toBeNull();
        expect(h.spine.openGaps(String(client.id))).toHaveLength(1);
    });

    it('not before 15 minutes in', async () => {
        const w = h.db.addWatch({ holder_id: M.mate, starts_at: isoIn(-10 * MIN), ends_at: isoIn(2 * HOUR) });
        await runWatchTick();
        expect(h.spine.openGaps(String(w.id))).toHaveLength(0);
    });
});

describe('the org', () => {
    it('below Watches, suspended or locked: no reminder and no gap', async () => {
        for (const shut of ['elements', 'suspended', 'locked'] as const) {
            W.seedDutyWorld(h.db, { mode: shut === 'elements' ? 'elements' : 'watches' });
            h.db.tables.pricing_tiers = [{ tier_name: 'free', max_members: shut === 'locked' ? 1 : null, is_active: true }];
            if (shut === 'suspended') h.db.tables.organizations[0].suspended_at = isoIn(-HOUR);
            h.spine.reset();
            cache.clear();
            soon(M.mate);
            noShow(M.third);
            await runWatchTick();
            expect(h.spine.notified, shut).toEqual([]);
        }
    });
});

describe('the end', () => {
    it('clears the claim columns and resolves the gap, even for an org that is suspended', async () => {
        const w = noShow(M.third);
        const r = soon(M.mate);
        await runWatchTick();
        expect(row(w).gap_told_at).not.toBeNull();
        expect(row(r).reminded_at).not.toBeNull();
        // Both slots have ended (an hour long: 031's window CHECK holds on the end's own update).
        row(w).starts_at = isoIn(-HOUR);
        row(w).ends_at = isoIn(-MIN);
        row(r).ends_at = isoIn(-MIN);
        row(r).starts_at = isoIn(-HOUR);
        h.db.tables.organizations[0].suspended_at = isoIn(-HOUR);
        const res = await runWatchTick();
        expect(res.settled).toBe(1);
        expect([row(w).gap_told_at, row(w).reminded_at, row(r).reminded_at]).toEqual([null, null, null]);
        expect(h.spine.openGaps(String(w.id))).toHaveLength(0);
        expect(h.db.tables.notifications.find((n) => n.source_id === w.id)!.resolved_by).toBe('system:expired');
    });
});

describe('each holding owed once, and read by slot', () => {
    const gaps = (w: { id?: unknown }) => h.spine.openGaps(String(w.id));
    const inMinutes = (n: number) => new Date(Date.now() + n * MIN);

    it("the end reaches an ended slot however many keepers' copies sort ahead of it", async () => {
        // Forty keepers: M.officer and 39 more on the Dispatcher role, so every gap is forty rows (notify's step 4).
        for (let k = 0; k < 39; k++) {
            h.db.tables.users.push({ id: 1000 + k, organization_id: ORG, name: `K${k}`, avatar_url: null, role_id: W.ROLE.dispatcher, deleted_at: null, rsi_handle: `k${k}`, is_duty: false, unit_id: null, departed_at: null });
        }
        // Twenty-five dropped slots ahead, ids sorting first: 1,000 open copies.
        for (let i = 0; i < 25; i++) {
            const w = h.db.addWatch({ holder_id: M.lead, starts_at: isoIn(HOUR + i * 3 * HOUR), ends_at: isoIn(2 * HOUR + i * 3 * HOUR) });
            await watches.dropWatch({ organizationId: ORG, userId: M.lead, watchId: w.id });
        }
        expect(h.spine.openGaps()).toHaveLength(1000);
        // A later slot (its id sorts after them all), dropped, then ended.
        const last = h.db.addWatch({ holder_id: M.mate, starts_at: isoIn(10 * MIN), ends_at: isoIn(2 * HOUR) });
        await watches.dropWatch({ organizationId: ORG, userId: M.mate, watchId: last.id });
        expect(gaps(last)).toHaveLength(40);
        row(last).starts_at = isoIn(-2 * HOUR);
        row(last).ends_at = isoIn(-MIN);
        const res = await runWatchTick();
        expect(gaps(last)).toHaveLength(0);
        expect(res.settled).toBe(40);
        expect(h.spine.openGaps()).toHaveLength(1000);
    });

    it('a told no-show taken by a member who never comes on is owed again, 15 minutes after the take', async () => {
        const w = noShow(M.mate);
        await runWatchTick();
        expect(gaps(w)).toHaveLength(1);
        await watches.claimWatch({ organizationId: ORG, userId: M.third, watchId: w.id });
        expect(gaps(w)).toHaveLength(0);
        // A fresh taker is not owed at once.
        await runWatchTick();
        expect(gaps(w)).toHaveLength(0);
        await runWatchTick(inMinutes(16));
        expect(gaps(w)).toHaveLength(1);
        expect(gapNotices()).toHaveLength(2);
    });

    it('a told no-show dropped, then claimed by a member who never comes on, is owed again', async () => {
        const w = noShow(M.mate);
        await runWatchTick();
        await watches.dropWatch({ organizationId: ORG, userId: M.mate, watchId: w.id });
        // The drop of a slot already owed owes nothing new.
        expect(gapNotices()).toHaveLength(1);
        expect(gaps(w)).toHaveLength(1);
        await watches.claimWatch({ organizationId: ORG, userId: M.third, watchId: w.id });
        expect(gaps(w)).toHaveLength(0);
        await runWatchTick(inMinutes(16));
        expect(gaps(w)).toHaveLength(1);
    });

    it('a holder who comes on for a told slot and goes off mid-slot is owed again', async () => {
        const w = noShow(M.mate);
        await runWatchTick();
        await duty.startShift({ organizationId: ORG, userId: M.mate });
        expect(gaps(w)).toHaveLength(0);
        await runWatchTick();
        expect(gaps(w)).toHaveLength(0);
        await duty.endShift({ organizationId: ORG, userId: M.mate });
        await runWatchTick();
        expect(gaps(w)).toHaveLength(1);
        expect(gapNotices()).toHaveLength(2);
    });

    it("a drop landing between the tick's no-show claim and its write owes the slot once", async () => {
        const w = noShow(M.mate);
        const tell = h.spine.notify;
        let raced = false;
        h.spine.notify = async (input) => {
            if (!raced && input.type === 'duty_watch_gap' && input.sourceId === w.id) {
                raced = true;
                await watches.dropWatch({ organizationId: ORG, userId: M.mate, watchId: w.id });
            }
            return tell(input);
        };
        try {
            await runWatchTick();
        } finally {
            h.spine.notify = tell;
        }
        expect(raced).toBe(true);
        expect(row(w).holder_id).toBeNull();
        expect(gapNotices().filter((n) => n.sourceId === w.id)).toHaveLength(1);
        expect(gaps(w)).toHaveLength(1);
    });
});

describe('never throws', () => {
    it('a failed read skips the minute and the next one does the work', async () => {
        soon(M.mate);
        noShow(M.third);
        h.db.failNext.push({ table: 'duty_watches', verb: 'select' });
        await expect(runWatchTick()).resolves.toMatchObject({ reminded: 0, gaps: 0 });
        await runWatchTick();
        expect(reminders()).toHaveLength(1);
        expect(gapNotices()).toHaveLength(1);
    });
});
