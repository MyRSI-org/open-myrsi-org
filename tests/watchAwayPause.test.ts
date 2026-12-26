// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb, spineModel } from './fixtures/dutyDb';

// =============================================================================
// Away pauses watches), against the duty fake and the REAL lib/db/absences.ts setAway and lib/db/dutyWatches.ts.
//   - a claim inside a spell is refused, at both UTC edges; a slot that only touches an edge is taken;
//   - a new spell opens every held slot it covers (one crossing an edge included) and owes the gaps of those starting
//     within 7 days; slots outside it, and other members', stay held;
//   - a change: an extension opens only the days it adds; a cut short releases nothing and a released slot never comes
//     back; the same dates again change nothing;
//   - a release that fails does not undo the saved away;
//   - awayWatchCount, the dialog's preview: the slots the save would open (a new spell, an extension's days, none for a
//     cut short), null on a failed read or unreadable days, never 0 for "could not tell"; it writes nothing.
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
// Here the member is live and the line is not the subject.
vi.mock('../lib/db/memberProfiles.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/memberProfiles')>()),
    readProfileMember: async () => ({ timezone: null }),
}));
vi.mock('../lib/db/personnelChanges.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/personnelChanges')>()),
    recordChange: async () => undefined,
}));
vi.mock('../lib/audit.js', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const W = await import('./fixtures/dutyDb');
const { ORG, M, HOUR } = W;
const MIN = 60_000;

const { cache } = await import('../lib/cache');
const watches = await import('../lib/db/dutyWatches');
const { setAway, awayWatchCount } = await import('../lib/db/absences');
const { WATCH_WORDS } = await import('../lib/dutyWatch');

/** UTC midnight `n` days from today, epoch ms; and its day string. */
const midnight = (n: number) => { const d = new Date(); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + n); };
const day = (n: number) => new Date(midnight(n)).toISOString().slice(0, 10);
const iso = (ms: number) => new Date(ms).toISOString();
/** A slot from `startMs` lasting `len`, held by `holder` (or open). */
const slotAt = (startMs: number, holder: number | null = M.mate, len = HOUR) => h.db.addWatch({ holder_id: holder, starts_at: iso(startMs), ends_at: iso(startMs + len) });
const holderOf = (w: { id?: unknown }) => h.db.tables.duty_watches.find((x) => x.id === w.id)!.holder_id;
const gaps = (slotId?: unknown) => h.spine.openGaps(slotId === undefined ? undefined : String(slotId));
const openSpell = (startsOn: string, endsOn: string, userId: number = M.mate) => {
    h.db.tables.member_absences.push({ id: `ab-${userId}`, organization_id: ORG, user_id: userId, starts_on: startsOn, ends_on: endsOn, ended_at: null, ended_by: null, notified_at: null, updated_at: null, created_by: userId });
};

beforeEach(() => {
    W.seedDutyWorld(h.db, { mode: 'watches' });
    h.spine.reset();
    cache.clear();
});

describe('a claim inside a spell is refused, at both UTC edges', () => {
    it('crossing the first day\'s 00:00Z or the day after the last day\'s 00:00Z is inside; touching either is not', async () => {
        openSpell(day(3), day(4));
        const startEdge = slotAt(midnight(3) - 30 * MIN, null);       // runs over the spell's first instant
        const endEdge = slotAt(midnight(5) - 30 * MIN, null);         // runs over its last instant
        const before = slotAt(midnight(3) - HOUR, null);             // ends at the first instant: clear of it
        const after = slotAt(midnight(5), null);                     // starts at the instant after: clear of it
        await expect(watches.claimWatch({ organizationId: ORG, userId: M.mate, watchId: startEdge.id })).rejects.toThrow(WATCH_WORDS.away);
        await expect(watches.claimWatch({ organizationId: ORG, userId: M.mate, watchId: endEdge.id })).rejects.toThrow(WATCH_WORDS.away);
        expect([holderOf(startEdge), holderOf(endEdge)]).toEqual([null, null]);
        await watches.claimWatch({ organizationId: ORG, userId: M.mate, watchId: before.id });
        await watches.claimWatch({ organizationId: ORG, userId: M.mate, watchId: after.id });
        expect([holderOf(before), holderOf(after)]).toEqual([M.mate, M.mate]);
    });
});

describe('a new spell opens the held slots it covers', () => {
    it('inside and across an edge opened, within 7 days owed; outside, touching and another member\'s stay held', async () => {
        const inside = slotAt(midnight(2) + 19 * HOUR);
        const acrossStart = slotAt(midnight(2) - 30 * MIN);
        const far = slotAt(midnight(9) + 2 * HOUR);                   // inside, but more than 7 days off: opened, not owed
        const touching = slotAt(midnight(11));                       // starts the instant after the last day
        const before = slotAt(midnight(2) - 2 * HOUR);                // ends before the first instant
        const others = slotAt(midnight(2) + 19 * HOUR, M.third);
        await setAway(ORG, M.mate, { startsOn: day(2), endsOn: day(10) });
        expect([holderOf(inside), holderOf(acrossStart), holderOf(far)]).toEqual([null, null, null]);
        expect([holderOf(touching), holderOf(before), holderOf(others)]).toEqual([M.mate, M.mate, M.third]);
        expect(gaps(inside.id)).toHaveLength(1);
        expect(gaps(acrossStart.id)).toHaveLength(1);
        expect(gaps(far.id)).toHaveLength(0);
        expect(gaps()).toHaveLength(2);
    });
});

describe('a change to the open spell', () => {
    it('an extension opens only the days it adds', async () => {
        openSpell(day(1), day(2));
        const oldDays = slotAt(midnight(2) + 10 * HOUR);              // inside the spell as it stood: not this change's
        const added = slotAt(midnight(3) + 10 * HOUR);
        const beyond = slotAt(midnight(5) + 10 * HOUR);
        await setAway(ORG, M.mate, { startsOn: day(1), endsOn: day(4) });
        expect(holderOf(added)).toBeNull();
        expect(gaps(added.id)).toHaveLength(1);
        expect([holderOf(oldDays), holderOf(beyond)]).toEqual([M.mate, M.mate]);
        expect(gaps()).toHaveLength(1);
    });

    it('an earlier first day on a spell ahead opens the days it adds before', async () => {
        openSpell(day(4), day(5));
        const addedBefore = slotAt(midnight(3) + 10 * HOUR);
        await setAway(ORG, M.mate, { startsOn: day(3), endsOn: day(5) });
        expect(holderOf(addedBefore)).toBeNull();
        expect(gaps(addedBefore.id)).toHaveLength(1);
    });

    it('a cut short releases nothing, and a slot already released never comes back', async () => {
        openSpell(day(1), day(5));
        const released = slotAt(midnight(2) + 10 * HOUR, null);
        const stillHeld = slotAt(midnight(4) + 10 * HOUR);
        await setAway(ORG, M.mate, { startsOn: day(1), endsOn: day(2) });
        expect(holderOf(released)).toBeNull();
        expect(holderOf(stillHeld)).toBe(M.mate);
        expect(h.spine.notified).toHaveLength(0);
    });

    it('the same dates again change nothing', async () => {
        openSpell(day(1), day(3));
        const held = slotAt(midnight(2) + 10 * HOUR);
        await setAway(ORG, M.mate, { startsOn: day(1), endsOn: day(3) });
        expect(holderOf(held)).toBe(M.mate);
        expect(h.db.writes('duty_watches')).toHaveLength(0);
    });
});

describe('a release that fails', () => {
    it('does not undo the saved away', async () => {
        const held = slotAt(midnight(2) + 10 * HOUR);
        h.db.failNext.push({ table: 'duty_watches', verb: 'update' });
        await expect(setAway(ORG, M.mate, { startsOn: day(2), endsOn: day(3) })).resolves.toEqual({ startsOn: day(2), endsOn: day(3) });
        expect(h.db.tables.member_absences.filter((a) => a.user_id === M.mate && a.ended_at === null)).toHaveLength(1);
        expect(holderOf(held)).toBe(M.mate);
    });
});

describe('awayWatchCount, the preview', () => {
    it('a new spell counts every held slot it covers, across an edge too, and nothing else', async () => {
        slotAt(midnight(2) + 10 * HOUR);
        slotAt(midnight(2) - 30 * MIN);
        slotAt(midnight(5));                                         // after the last day
        slotAt(midnight(2) + 12 * HOUR, M.third);                    // another member's
        slotAt(midnight(3) + 10 * HOUR, null);                       // open
        await expect(awayWatchCount(ORG, M.mate, { startsOn: day(2), endsOn: day(4) })).resolves.toBe(2);
        expect(h.db.writes()).toHaveLength(0);
    });

    it('a change counts the days it adds; a cut short counts none', async () => {
        openSpell(day(1), day(2));
        slotAt(midnight(2) + 10 * HOUR);                             // in the spell as it stands
        slotAt(midnight(3) + 10 * HOUR);                             // in the added day
        await expect(awayWatchCount(ORG, M.mate, { startsOn: day(1), endsOn: day(3) })).resolves.toBe(1);
        await expect(awayWatchCount(ORG, M.mate, { startsOn: day(1), endsOn: day(1) })).resolves.toBe(0);
    });

    it('a failed read, or days it cannot read, is null, never 0', async () => {
        slotAt(midnight(2) + 10 * HOUR);
        h.db.failNext.push({ table: 'duty_watches', verb: 'select' });
        await expect(awayWatchCount(ORG, M.mate, { startsOn: day(2), endsOn: day(3) })).resolves.toBeNull();
        h.db.failNext.push({ table: 'member_absences', verb: 'select' });
        await expect(awayWatchCount(ORG, M.mate, { startsOn: day(2), endsOn: day(3) })).resolves.toBeNull();
        await expect(awayWatchCount(ORG, M.mate, { startsOn: 'soon', endsOn: day(3) })).resolves.toBeNull();
        await expect(awayWatchCount(ORG, M.mate, { startsOn: day(3), endsOn: day(2) })).resolves.toBeNull();
        await expect(awayWatchCount(ORG, M.mate, { startsOn: day(2), endsOn: day(3) })).resolves.toBe(1);
    });
});


