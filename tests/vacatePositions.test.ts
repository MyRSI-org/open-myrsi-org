import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { makeGovDb as makeRowStore, type Row } from './fixtures/govClockDb';

// =============================================================================
// A member who leaves, or is permanently banned, leaves their offices
// =============================================================================
// vacateAllPositions existed with no caller, so a departed member kept their seat:
// the seat stayed "full" (appointPositionHolder counts open rows), the government
// view showed "Deleted User" in office, and a member who came back resumed it.
//
// It is called best-effort from deleteUser ('org_left') and from ban:place for a
// PERMANENT ban only ('removed'): a temporary ban is a lockout, not a removal, and
// lifting it restores access. The reason is generic on purpose — hr:view holders
// read position history, end_reason included, so 'banned' would tell the org about
// the ban.
//
// The fake is the Government row store (it honours eq / is / in / or, resolves the
// position embed and PROJECTS the returning select), so an ended seat is ended in the
// store, not just asserted on a call log.

const h = vi.hoisted(() => ({
    store: null as unknown as import('./fixtures/govClockDb').GovDb,
    broadcasts: [] as Array<{ org: unknown; event: string }>,
    vacateCalls: [] as unknown[][],
    /** The order the seat end and the bill-vote release ran in. */
    seq: [] as string[],
    releaseCalls: [] as unknown[][],
    createdBan: null as null | { id: number; userId: number; reason: string; expiresAt: string | null },
    audits: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    // removePositionHolder reads the holder with its position embedded
    // (`position:government_positions!inner(…)`); the store resolves it from its own rows.
    const from = (t: string) => h.store.client.from(t);
    return {
        ...actual,
        supabase: { from },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
        broadcastToOrg: (org: unknown, event: string) => { h.broadcasts.push({ org, event }); return Promise.resolve(); },
        getSystemRoles: async () => ({}),
    };
});

vi.mock('../lib/audit.js', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); } }));
vi.mock('../lib/db/notifications.js', () => ({
    notify: async () => ({ recipientIds: [], notificationIds: [] }),
    resolveNotifications: async () => 0,
}));
// ban:place and gov:remove_holder reach the data layer through the lib/db barrel.
// Everything they call is faked EXCEPT vacateAllPositions and removePositionHolder, the
// real functions running against the row store — so "the seat ended" is read off the store.
vi.mock('../lib/db.js', async () => {
    const internal = await import('../lib/db/government/internal');
    const structure = await import('../lib/db/government/structure');
    return {
        removePositionHolder: (...args: Parameters<typeof structure.removePositionHolder>) => structure.removePositionHolder(...args),
        loadBanTarget: async () => ({ id: 42, discordId: '123456789' }),
        getBanReviewerIds: async () => [7, 8],
        filterActivelyBanned: async () => new Set<number>(),
        createBan: async () => h.createdBan,
        dropPushSubscriptions: async () => undefined,
        vacateAllPositions: async (...args: Parameters<typeof internal.vacateAllPositions>) => {
            h.vacateCalls.push(args);
            h.seq.push('vacate');
            return internal.vacateAllPositions(...args);
        },
        releaseBillVotesOf: async (...args: unknown[]) => { h.releaseCalls.push(args); h.seq.push('release'); },
    };
});

const { vacateAllPositions } = await import('../lib/db/government/internal');
const { banActions } = await import('../api/actions/bans');
const { governmentActions } = await import('../api/actions/government');

const ORG = 'org-1';
const OTHER = 'org-2';
const OLD_END = '2026-01-01T00:00:00.000Z';

const holders = (): Row[] => [
    { id: 1, organization_id: ORG, position_id: 3, user_id: 42, ended_at: null, end_reason: null },
    { id: 2, organization_id: ORG, position_id: 9, user_id: 42, ended_at: null, end_reason: null },
    // already ended: must keep its original stamp and reason
    { id: 3, organization_id: ORG, position_id: 4, user_id: 42, ended_at: OLD_END, end_reason: 'term_ended' },
    // someone else's seat in the same org
    { id: 4, organization_id: ORG, position_id: 3, user_id: 50, ended_at: null, end_reason: null },
    // the same member id in another org (ids are global, but the guard must not rely on it)
    { id: 5, organization_id: OTHER, position_id: 70, user_id: 42, ended_at: null, end_reason: null },
];

const row = (id: number) => h.store.tables.government_position_holders.find(r => r.id === id);

// Ordinary (non-apex) offices, so a gov:manage holder may unseat from them.
const positions = (): Row[] => [3, 4, 9].map(id => ({
    id, organization_id: ORG, fill_method: 'Appointed', can_veto_legislation: false, can_call_elections: false, can_issue_orders: false,
}));

beforeEach(() => {
    h.store = makeRowStore({ government_position_holders: holders(), government_positions: positions() });
    h.broadcasts = [];
    h.vacateCalls = [];
    h.seq = [];
    h.releaseCalls = [];
    h.audits = [];
    h.createdBan = { id: 77, userId: 42, reason: 'spam', expiresAt: null };
});

describe('vacateAllPositions', () => {
    it("ends every open seat the member holds in this org, with the caller's reason, and returns the count", async () => {
        const ended = await vacateAllPositions(42, ORG, 'org_left');
        expect(ended).toBe(2);
        for (const id of [1, 2]) {
            expect(row(id)?.end_reason).toBe('org_left');
            expect(typeof row(id)?.ended_at).toBe('string');
            expect(Number.isNaN(Date.parse(String(row(id)?.ended_at)))).toBe(false);
        }
    });

    it('writes the reason it is given — removed for a ban, never banned', async () => {
        await vacateAllPositions(42, ORG, 'removed');
        expect([row(1)?.end_reason, row(2)?.end_reason]).toEqual(['removed', 'removed']);
    });

    it('leaves a seat that already ended exactly as it was', async () => {
        await vacateAllPositions(42, ORG, 'org_left');
        expect(row(3)).toMatchObject({ ended_at: OLD_END, end_reason: 'term_ended' });
    });

    it("leaves another member's seat and the same member's seat in another org open", async () => {
        await vacateAllPositions(42, ORG, 'org_left');
        expect(row(4)).toMatchObject({ ended_at: null, end_reason: null });
        expect(row(5)).toMatchObject({ ended_at: null, end_reason: null });
    });

    it('broadcasts government_update once when it ended something', async () => {
        await vacateAllPositions(42, ORG, 'org_left');
        expect(h.broadcasts).toEqual([{ org: ORG, event: 'government_update' }]);
    });

    it('returns 0 and stays silent when the member holds nothing', async () => {
        expect(await vacateAllPositions(99, ORG, 'org_left')).toBe(0);
        expect(h.broadcasts).toEqual([]);
        // a second run over the same member ends nothing more
        await vacateAllPositions(42, ORG, 'org_left');
        h.broadcasts = [];
        expect(await vacateAllPositions(42, ORG, 'org_left')).toBe(0);
        expect(h.broadcasts).toEqual([]);
    });

    it('throws on a missing org before touching the database', async () => {
        await expect(vacateAllPositions(42, '', 'org_left')).rejects.toThrow(/organizationId is required/);
        await expect(vacateAllPositions(42, undefined as unknown as string, 'org_left')).rejects.toThrow(/organizationId is required/);
        expect(h.store.calls).toEqual([]);
        expect(row(1)?.ended_at).toBeNull();
    });

    it('refuses a reason outside the generic two, before touching the database', async () => {
        for (const reason of ['banned', 'kicked', '']) {
            await expect(vacateAllPositions(42, ORG, reason as 'removed')).rejects.toThrow(/unknown reason/);
        }
        expect(h.store.calls).toEqual([]);
    });

    it('refuses a missing or malformed member id, before touching the database', async () => {
        for (const id of [0, -1, 1.5, NaN, undefined as unknown as number]) {
            await expect(vacateAllPositions(id, ORG, 'org_left')).rejects.toThrow(/member id/);
        }
        expect(h.store.calls).toEqual([]);
    });

    // A seat whose recorded term ran out before the departure, but which the terms job has not
    // written down yet, is not live. It ended at its term_ends_at as 'term_ended', and is closed that
    // way — never as 'removed' at now, which would date it wrong and (since a lapsed seat can no
    // longer be unseated by hand) mark it as a ban to every hr:view reader.
    it('closes a lapsed, unrecorded seat at its recorded end as term_ended; a live seat ends now with the reason', async () => {
        const lapsedEnd = '2026-09-01T00:00:00.000Z';
        h.store.tables.government_position_holders.push(
            { id: 6, organization_id: ORG, position_id: 11, user_id: 42, started_at: '2026-06-01T00:00:00.000Z', term_ends_at: lapsedEnd, ended_at: null, end_reason: null },
            { id: 7, organization_id: ORG, position_id: 12, user_id: 42, started_at: '2026-06-01T00:00:00.000Z', term_ends_at: '2099-01-01T00:00:00.000Z', ended_at: null, end_reason: null },
            // someone else's lapsed seat is not this member's to close
            { id: 8, organization_id: ORG, position_id: 11, user_id: 50, started_at: '2026-06-01T00:00:00.000Z', term_ends_at: lapsedEnd, ended_at: null, end_reason: null },
        );
        // Their offices name no permission, so no member's office grants change.
        h.store.tables.government_positions.push(
            { id: 11, organization_id: ORG, fill_method: 'Appointed', permissions_granted: [] },
            { id: 12, organization_id: ORG, fill_method: 'Appointed', permissions_granted: [] },
        );
        const before = Date.now();
        const ended = await vacateAllPositions(42, ORG, 'removed');
        expect(ended).toBe(4);
        expect(row(6)).toMatchObject({ ended_at: lapsedEnd, end_reason: 'term_ended' });
        for (const id of [1, 2, 7]) {
            expect(row(id)?.end_reason, String(id)).toBe('removed');
            expect(Date.parse(String(row(id)?.ended_at)), String(id)).toBeGreaterThanOrEqual(before);
        }
        expect(row(8)).toMatchObject({ ended_at: null, end_reason: null });
        expect(h.broadcasts).toEqual([{ org: ORG, event: 'government_update' }]);
        // A second run finds nothing left open.
        expect(await vacateAllPositions(42, ORG, 'removed')).toBe(0);
    });

    it('a lapsed seat alone still counts and broadcasts; the other org\'s lapsed seat is untouched', async () => {
        h.store = makeRowStore({
            government_position_holders: [
                { id: 1, organization_id: ORG, position_id: 3, user_id: 42, started_at: '2026-06-01T00:00:00.000Z', term_ends_at: '2026-09-01T00:00:00.000Z', ended_at: null, end_reason: null },
                { id: 2, organization_id: OTHER, position_id: 70, user_id: 42, started_at: '2026-06-01T00:00:00.000Z', term_ends_at: '2026-09-01T00:00:00.000Z', ended_at: null, end_reason: null },
            ],
            government_positions: positions(),
        });
        expect(await vacateAllPositions(42, ORG, 'org_left')).toBe(1);
        expect(row(1)).toMatchObject({ ended_at: '2026-09-01T00:00:00.000Z', end_reason: 'term_ended' });
        expect(row(2)).toMatchObject({ ended_at: null, end_reason: null });
        expect(h.broadcasts).toEqual([{ org: ORG, event: 'government_update' }]);
    });

    it('THROWS when the write fails, and does not broadcast — the caller decides', async () => {
        h.store.fail = c => (c.table === 'government_position_holders' && c.verb === 'update' ? { code: 'XX000', message: 'down' } : null);
        await expect(vacateAllPositions(42, ORG, 'org_left')).rejects.toThrow();
        expect(h.broadcasts).toEqual([]);
    });
});

describe('ban:place vacates on a PERMANENT ban only', () => {
    const place = (extra: Record<string, unknown> = {}) =>
        banActions['ban:place']({ organizationId: ORG, userId: 3, targetUserId: 42, reason: 'spam', ...extra } as never);

    it("a permanent ban ends the member's seats with the generic reason", async () => {
        const ban = await place();
        expect(ban.id).toBe(77);
        expect(h.vacateCalls).toEqual([[42, ORG, 'removed']]);
        expect([row(1)?.end_reason, row(2)?.end_reason]).toEqual(['removed', 'removed']);
        // With no seat left that votes on bills, they owe no bill vote (a lifted ban must not bring one back).
        expect(h.releaseCalls).toEqual([[ORG, [42]]]);
        expect(h.seq).toEqual(['vacate', 'release']);
        expect(row(4)?.ended_at).toBeNull();
    });

    it('a temporary ban leaves every seat open — lifting it restores access', async () => {
        h.createdBan = { id: 78, userId: 42, reason: 'cool off', expiresAt: '2099-01-01T00:00:00.000Z' };
        await place({ expiresAt: '2099-01-01T00:00:00.000Z' });
        expect(h.vacateCalls).toEqual([]);
        expect(h.releaseCalls).toEqual([]);
        expect([row(1)?.ended_at, row(2)?.ended_at]).toEqual([null, null]);
        expect(h.store.writes()).toEqual([]);
    });

    it('decides on the ban AS STORED, not on what the request said', async () => {
        h.createdBan = { id: 79, userId: 42, reason: 'x', expiresAt: '2099-01-01T00:00:00.000Z' };
        await place();   // no expiresAt in the request
        expect(h.vacateCalls).toEqual([]);
    });

    it('a failed vacate never fails the ban', async () => {
        h.store.fail = c => (c.table === 'government_position_holders' ? { code: 'XX000', message: 'down' } : null);
        const ban = await place();
        expect(ban).toEqual(h.createdBan);
        expect(h.vacateCalls).toHaveLength(1);
        expect(h.audits.some(a => a.event === 'authz.org_ban.placed' && a.banId === 77)).toBe(true);
        expect(row(1)?.ended_at).toBeNull();
    });
});

// The ban's 'removed' only hides the ban if an ordinary unseat writes the same thing. The UI's
// unseat used to send 'Removed by admin' and the handler stored it, so 'removed' on a live
// member's history read as "permanently banned" to every hr:view holder.
describe('an unseat and a permanent ban leave the same row', () => {
    const GOV_MANAGER = { id: 1, permissions: ['gov:manage'] };
    const unseat = (holderId: number, reason?: unknown) =>
        governmentActions['gov:remove_holder']({
            holderId, organizationId: ORG, user: GOV_MANAGER, ...(reason === undefined ? {} : { reason }),
        } as never);
    const place = () => banActions['ban:place']({ organizationId: ORG, userId: 3, targetUserId: 42, reason: 'spam' } as never);
    // Everything but who: the seat's identity columns are blanked, every other column compared.
    const anonymous = (r: Row | undefined) => ({ ...r, id: null, user_id: null });

    afterEach(() => { vi.useRealTimers(); });

    it("gov:remove_holder writes 'removed' whatever reason the client sends", async () => {
        for (const reason of ['Removed by admin', 'banned', 'Removed for misconduct', '', undefined, 42]) {
            h.store = makeRowStore({ government_position_holders: holders(), government_positions: positions() });
            await unseat(4, reason);
            expect(row(4)?.end_reason, String(reason)).toBe('removed');
            expect(typeof row(4)?.ended_at, String(reason)).toBe('string');
        }
    });

    it('the unseated seat and the banned member\'s seat are the same row, but for who held it', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-09-23T12:00:00.000Z'));
        await unseat(4, 'Removed by admin');   // member 50, unseated by hand from position 3
        await place();                          // member 42, permanently banned: their position-3 seat ends too
        expect(row(1)?.end_reason).toBe('removed');
        expect(anonymous(row(4))).toEqual(anonymous(row(1)));
        // and the two writes set the same columns
        const patches = h.store.writes()
            .filter(c => c.table === 'government_position_holders' && c.verb === 'update')
            .map(c => Object.keys(c.rows?.[0] ?? {}).sort());
        expect(patches).toEqual([['end_reason', 'ended_at'], ['end_reason', 'ended_at']]);
    });
});

