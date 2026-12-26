// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb, spineModel } from './fixtures/dutyDb';

// =============================================================================
// The keeper's rota (lib/db/dutyWatches.ts), against the duty fake.
//   - add: a pattern of days and times over 1 to 4 weeks in the keeper's zone, every slot empty (nobody is assigned),
//     `created_by` the keeper; the days already started are left out and a pattern wholly past is refused; the 200 a
//     week cap is judged against what is published, and an over-cap add writes nothing;
//   - repeat: a week's slots a week on at the same wall-clock times, never a holder; refused when the week after has
//     slots, and when there is nothing to repeat;
//   - remove: a slot not yet running only; its holder told (generic, deep link); a running one refused.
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
const DAY = 24 * HOUR;
const { cache } = await import('../lib/cache');
const watches = await import('../lib/db/dutyWatches');
const { WATCH_WORDS, WATCH_CAP_PROBLEM, weekGrid } = await import('../lib/dutyWatch');
const { CAPABILITY_READ_FAILED } = await import('../lib/db/duty');
const { isNotificationLink } = await import('../lib/notificationSpine');

const all = () => h.db.tables.duty_watches ?? [];
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** The Monday of the week after next (UTC): every day of it is ahead. */
const nextWeekMonday = () => dayOf(weekGrid(Date.now(), 'UTC', 2)!.startsAt);

beforeEach(() => {
    W.seedDutyWorld(h.db, { mode: 'watches' });
    h.spine.reset();
    cache.clear();
});

describe('duty:add_watches', () => {
    it('writes one empty slot per day per week, created by the keeper', async () => {
        const res = await watches.addWatches({
            organizationId: ORG, createdBy: M.officer, capability: 'Medical', weekOf: nextWeekMonday(),
            days: [0, 2], start: '19:00', end: '23:00', weeks: 2, timeZone: 'UTC',
        });
        expect(res).toEqual({ added: 4 });
        expect(all()).toHaveLength(4);
        for (const w of all()) {
            expect(w).toMatchObject({ holder_id: null, claimed_at: null, capability: 'Medical', created_by: M.officer });
            expect(Date.parse(String(w.ends_at)) - Date.parse(String(w.starts_at))).toBe(4 * HOUR);
        }
    });

    it('leaves out the days already started, and refuses a pattern wholly past', async () => {
        // A Wednesday noon, so the week has days behind and ahead whatever day the suite runs.
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-10-21T12:00:00Z'));
        try {
            const everyDay = [0, 1, 2, 3, 4, 5, 6];
            const res = await watches.addWatches({ organizationId: ORG, createdBy: M.officer, weekOf: '2026-10-19', days: everyDay, start: '19:00', end: '23:00', weeks: 1, timeZone: 'UTC' });
            // Monday and Tuesday have passed; Wednesday 19:00 to Sunday are ahead.
            expect(res).toEqual({ added: 5 });
            expect(all().map((w) => String(w.starts_at).slice(0, 10)).sort()).toEqual(['2026-10-21', '2026-10-22', '2026-10-23', '2026-10-24', '2026-10-25']);
            await expect(watches.addWatches({ organizationId: ORG, createdBy: M.officer, weekOf: '2026-10-12', days: everyDay, start: '19:00', end: '23:00', weeks: 1, timeZone: 'UTC' }))
                .rejects.toThrow(WATCH_WORDS.allPassed);
            expect(all()).toHaveLength(5);
        } finally {
            vi.useRealTimers();
        }
    });

    it('refuses over 200 starts in a week, writing nothing', async () => {
        const monday = Date.parse(`${nextWeekMonday()}T00:00:00Z`);
        for (let i = 0; i < 200; i++) h.db.addWatch({ starts_at: new Date(monday + i * 30 * 60_000).toISOString(), ends_at: new Date(monday + i * 30 * 60_000 + HOUR).toISOString() });
        await expect(watches.addWatches({ organizationId: ORG, createdBy: M.officer, weekOf: nextWeekMonday(), days: [3], start: '19:00', end: '23:00', weeks: 1, timeZone: 'UTC' }))
            .rejects.toThrow(WATCH_CAP_PROBLEM);
        expect(all()).toHaveLength(200);
    });

    it('refuses below Watches, writing nothing', async () => {
        W.seedDutyWorld(h.db, { mode: 'elements' });
        cache.clear();
        await expect(watches.addWatches({ organizationId: ORG, createdBy: M.officer, weekOf: nextWeekMonday(), days: [0], start: '19:00', end: '23:00', weeks: 1, timeZone: 'UTC' }))
            .rejects.toThrow(WATCH_WORDS.noRota);
        expect(all()).toHaveLength(0);
    });
});

describe('duty:repeat_week', () => {
    it("copies a week's slots a week on at the same times, never a holder", async () => {
        const monday = Date.parse(`${nextWeekMonday()}T19:00:00Z`);
        h.db.addWatch({ capability: 'Medical', holder_id: M.lead, starts_at: new Date(monday).toISOString(), ends_at: new Date(monday + 4 * HOUR).toISOString() });
        h.db.addWatch({ starts_at: new Date(monday + DAY).toISOString(), ends_at: new Date(monday + DAY + 2 * HOUR).toISOString() });
        const res = await watches.repeatWatchWeek({ organizationId: ORG, createdBy: M.officer, weekOf: nextWeekMonday(), timeZone: 'UTC' });
        expect(res).toEqual({ added: 2 });
        const copies = all().filter((w) => Date.parse(String(w.starts_at)) >= monday + 7 * DAY - HOUR);
        expect(copies).toHaveLength(2);
        for (const c of copies) expect(c.holder_id).toBeNull();
        expect(copies.map((c) => c.starts_at).sort()).toEqual([new Date(monday + 7 * DAY).toISOString(), new Date(monday + 8 * DAY).toISOString()]);
        expect(copies.find((c) => c.capability === 'Medical')).toBeTruthy();
    });

    it('a capability the org has since retired is not copied forward: the new slot names none; a current one in the org\'s words', async () => {
        const monday = Date.parse(`${nextWeekMonday()}T19:00:00Z`);
        h.db.addWatch({ capability: 'Retired Role', starts_at: new Date(monday).toISOString(), ends_at: new Date(monday + HOUR).toISOString() });
        h.db.addWatch({ capability: 'medical', starts_at: new Date(monday + DAY).toISOString(), ends_at: new Date(monday + DAY + HOUR).toISOString() });
        await watches.repeatWatchWeek({ organizationId: ORG, createdBy: M.officer, weekOf: nextWeekMonday(), timeZone: 'UTC' });
        const copies = all().filter((w) => Date.parse(String(w.starts_at)) >= monday + 7 * DAY - HOUR)
            .sort((a, b) => String(a.starts_at).localeCompare(String(b.starts_at)));
        expect(copies.map((c) => c.capability)).toEqual([null, 'Medical']);
    });

    it("a failed read of the org's capability words refuses the repeat and writes nothing, never a copy with the word dropped", async () => {
        const monday = Date.parse(`${nextWeekMonday()}T19:00:00Z`);
        h.db.addWatch({ capability: 'Medical', starts_at: new Date(monday).toISOString(), ends_at: new Date(monday + HOUR).toISOString() });
        h.db.failNext.push({ table: 'service_types', verb: 'select' });
        await expect(watches.repeatWatchWeek({ organizationId: ORG, createdBy: M.officer, weekOf: nextWeekMonday(), timeZone: 'UTC' }))
            .rejects.toThrow(CAPABILITY_READ_FAILED);
        expect(all()).toHaveLength(1);
        // The read good again: the word carries.
        await expect(watches.repeatWatchWeek({ organizationId: ORG, createdBy: M.officer, weekOf: nextWeekMonday(), timeZone: 'UTC' })).resolves.toEqual({ added: 1 });
        expect(all().filter((w) => Date.parse(String(w.starts_at)) >= monday + 7 * DAY - HOUR).map((c) => c.capability)).toEqual(['Medical']);
    });

    it('refuses when the week after already has slots, and when there is nothing to repeat', async () => {
        const monday = Date.parse(`${nextWeekMonday()}T19:00:00Z`);
        h.db.addWatch({ starts_at: new Date(monday).toISOString(), ends_at: new Date(monday + HOUR).toISOString() });
        h.db.addWatch({ starts_at: new Date(monday + 7 * DAY).toISOString(), ends_at: new Date(monday + 7 * DAY + HOUR).toISOString() });
        await expect(watches.repeatWatchWeek({ organizationId: ORG, createdBy: M.officer, weekOf: nextWeekMonday(), timeZone: 'UTC' })).rejects.toThrow(WATCH_WORDS.weekHasSlots);
        const empty = dayOf(weekGrid(Date.now(), 'UTC', 3)!.startsAt + 7 * DAY);
        await expect(watches.repeatWatchWeek({ organizationId: ORG, createdBy: M.officer, weekOf: empty, timeZone: 'UTC' })).rejects.toThrow(WATCH_WORDS.nothingToRepeat);
        expect(all()).toHaveLength(2);
    });
});

describe('duty:remove_watch', () => {
    it('removes a slot not yet running and tells its holder, generically', async () => {
        const w = h.db.addWatch({ holder_id: M.lead });
        await expect(watches.removeWatch({ organizationId: ORG, removedBy: M.officer, watchId: w.id })).resolves.toEqual({ removed: true });
        expect(all()).toHaveLength(0);
        const told = h.spine.notified.find((n) => n.type === 'duty_watch_removed')!;
        expect(told).toMatchObject({ kind: 'fyi', to: { users: [M.lead] }, title: 'A watch you held was removed' });
        expect(isNotificationLink(told.link)).toBe(true);
    });

    it('a holder who could not hold it now (a Client by role id, a departed member) is not told; the slot still goes', async () => {
        const users = h.db.tables.users;
        for (const holder of [M.client, M.lead]) {
            if (holder === M.lead) for (const u of users) if (u.id === M.lead) u.deleted_at = isoIn(-HOUR);
            const w = h.db.addWatch({ holder_id: holder });
            await expect(watches.removeWatch({ organizationId: ORG, removedBy: M.officer, watchId: w.id })).resolves.toEqual({ removed: true });
        }
        expect(all()).toHaveLength(0);
        expect(h.spine.notified.filter((n) => n.type === 'duty_watch_removed')).toEqual([]);
    });

    it('the Client role unplaced: nobody is told', async () => {
        h.db.tables.roles = h.db.tables.roles.filter((r) => r.name !== 'Client' || r.organization_id !== ORG);
        cache.clear();
        const w = h.db.addWatch({ holder_id: M.mate });
        await expect(watches.removeWatch({ organizationId: ORG, removedBy: M.officer, watchId: w.id })).resolves.toEqual({ removed: true });
        expect(h.spine.notified.filter((n) => n.type === 'duty_watch_removed')).toEqual([]);
    });

    it('refuses a running slot, which stays', async () => {
        const w = h.db.addWatch({ holder_id: M.lead, starts_at: isoIn(-HOUR), ends_at: isoIn(HOUR) });
        await expect(watches.removeWatch({ organizationId: ORG, removedBy: M.officer, watchId: w.id })).rejects.toThrow(WATCH_WORDS.running);
        expect(all()).toHaveLength(1);
        expect(h.spine.notified).toHaveLength(0);
    });
});
