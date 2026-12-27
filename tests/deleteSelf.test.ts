import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRecordDb } from './fixtures/personnelRecordDb';
import { ORG, SUBJECT, PEER, SECRET, seedRecordOrg } from './fixtures/personnelRecordSeed';

// =============================================================================
// user:delete_self and user:check_delete_self — leaving the org
// =============================================================================
// The copy says: "Removes your name, RSI handle, picture and profile, and takes you off every roster.
// The org keeps its records of your activity. If you sign in again, your account comes back with its
// rank and records. Your profile and RSI handle start empty." So the code must:
//   - remove the member's offered profile (member_profiles) FIRST, and refuse the removal if it
//     cannot (the copy promises it);
//   - clear display_name as well as name (toUser prefers display_name, so leaving it kept the
//     member's chosen name on every historical embed);
//   - empty the RSI handle, and drop a handle change in flight, while the Discord id — the
//     relink key bans also key on — stays.
//   - NEVER refuse, the last person who can manage roles included, and read no holder list on
//     the way: the dialog is warned by user:check_delete_self instead, which is advice and
//     never throws on a holder read.
// Real deleteSelf / deleteUser / deleteProfile / checkDeleteSelf over the 012-shaped fake; the holder
// reads and the sibling cleanups (duty, seats, bookings, offers) are stubbed.

const h = vi.hoisted(() => ({
    db: null as unknown as ReturnType<typeof import('./fixtures/personnelRecordDb').makeRecordDb>,
    holds: false,
    others: { ids: [] as number[], saturated: false },
    holdsThrows: null as Error | null,
    othersThrows: null as Error | null,
    holderCalls: [] as unknown[],
    onlyAdmin: false,
    broadcasts: [] as Array<{ event: string; payload: unknown }>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.db.client.from(t), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: async (_org: unknown, event: string, payload: unknown) => { h.broadcasts.push({ event, payload }); },
}));
vi.mock('../lib/db/permissionHolders', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (...args: unknown[]) => { h.holderCalls.push(['userHoldsPermission', ...args]); if (h.holdsThrows) throw h.holdsThrows; return h.holds; },
    usersHoldingPermission: async (...args: unknown[]) => { h.holderCalls.push(['usersHoldingPermission', ...args]); if (h.othersThrows) throw h.othersThrows; return h.others; },
}));
vi.mock('../lib/db/duty', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/db/duty')>()), endShift: async () => undefined }));
vi.mock('../lib/db/government/internal', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/db/government/internal')>()), vacateAllPositions: async () => 0 }));
vi.mock('../lib/db/fleetBookings', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/db/fleetBookings')>()), cancelOwnerHullBookings: async () => 0 }));
vi.mock('../lib/db/blueprints', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/db/blueprints')>()), withdrawCraftingOffers: async () => undefined }));
vi.mock('../lib/db/organizations', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/db/organizations')>()), updateOrgMemberCount: async () => undefined }));

vi.mock('../lib/adminRole', () => ({ isOnlyAdmin: async () => h.onlyAdmin }));

const users = await import('../lib/db/users');
const { deleteSelf, deleteUser, checkDeleteSelf, USER_SELECT_QUERY } = users;
const { HolderLookupUnavailable } = await import('../lib/db/permissionHolders');

const userRow = (id: number) => h.db.state.tables.users.find((u) => u.id === id);
const profileOf = (id: number) => h.db.state.tables.member_profiles.find((p) => p.user_id === id);
const writes = () => h.db.state.writes;
const ROLES = 'admin:config:roles';

beforeEach(() => {
    h.db = makeRecordDb();
    seedRecordOrg(h.db.state, USER_SELECT_QUERY);
    // The subject chose a display name and has a handle change in flight; the peer has a profile of
    // their own. The seed's plain users rows carry no identity columns, so both get theirs here.
    const identity = (id: number) => ({ discord_id: `${SECRET.discordId}-${id}`, rsi_handle: `Handle${id}`, rsi_verification_code: SECRET.rsiCode });
    Object.assign(userRow(SUBJECT) as object, { ...identity(SUBJECT), display_name: 'Tess', name: 'tess_discord', rsi_handle_pending: 'NewHandle' });
    Object.assign(userRow(PEER) as object, { ...identity(PEER), rsi_handle_pending: null });
    h.db.state.tables.member_profiles.push({ user_id: PEER, organization_id: ORG, callsign: 'Magpie', intro: null, intro_shown: false, week_days: null, week_note: null, week_shown: false, tz_shown: false });
    h.holds = false;
    h.others = { ids: [], saturated: false };
    h.holdsThrows = null;
    h.othersThrows = null;
    h.holderCalls = [];
    h.broadcasts = [];
});

describe('leaving removes what the copy says it removes', () => {
    it('name AND display name, picture, profile — and nobody else\'s profile', async () => {
        await deleteSelf(ORG, SUBJECT);
        // The name becomes the org's stable label, never the old "Deleted User".
        expect(userRow(SUBJECT)).toMatchObject({ display_name: null, avatar_url: 'https://cdn.discordapp.com/embed/avatars/0.png' });
        expect(userRow(SUBJECT)?.name).toMatch(/^Former member [1-9]\d*$/);
        expect(userRow(SUBJECT)?.deleted_at).toEqual(expect.any(String));
        expect(profileOf(SUBJECT)).toBeUndefined();
        expect(profileOf(PEER)).toMatchObject({ callsign: 'Magpie' });
        expect(h.broadcasts).toContainEqual({ event: 'user_update', payload: { userId: SUBJECT, deleted: true } });
    });

    it('the RSI handle goes, and a handle change in flight with it; the Discord link stays; the peer is untouched', async () => {
        expect(userRow(SUBJECT)).toMatchObject({ rsi_handle: `Handle${SUBJECT}`, rsi_handle_pending: 'NewHandle', rsi_verification_code: SECRET.rsiCode });
        await deleteSelf(ORG, SUBJECT);
        const row = userRow(SUBJECT);
        // rsi_handle is NOT NULL: emptied, never nulled.
        expect(row?.rsi_handle).toBe('');
        expect(row?.rsi_handle_pending).toBeNull();
        expect(row?.rsi_verification_code).toBeNull();
        expect(row?.discord_id).toBe(`${SECRET.discordId}-${SUBJECT}`);
        expect(userRow(PEER)).toMatchObject({ rsi_handle: `Handle${PEER}`, rsi_verification_code: SECRET.rsiCode, deleted_at: null });
        // Two users writes: the org's number, once, then the deletion with the three handle columns; each is scoped
        // by id AND org.
        const w = writes().filter((x) => x.table === 'users');
        expect(w).toHaveLength(2);
        for (const x of w) expect(x.calls).toEqual(expect.arrayContaining([['eq', 'id', SUBJECT], ['eq', 'organization_id', ORG]]));
    });

    it('the profile goes FIRST, and a profile that cannot be removed stops the removal', async () => {
        h.db.state.fail.member_profiles = { code: '57014', message: 'timeout' };
        await expect(deleteSelf(ORG, SUBJECT)).rejects.toThrow('Could not remove the profile.');
        expect(userRow(SUBJECT)).toMatchObject({ name: 'tess_discord', display_name: 'Tess', rsi_handle: `Handle${SUBJECT}`, deleted_at: null });
        expect(writes().some((w) => w.table === 'users')).toBe(false);
    });

    it('the profile delete names the member AND the org', async () => {
        await deleteUser(SUBJECT, ORG);
        const del = writes().find((w) => w.table === 'member_profiles' && w.verb === 'delete');
        expect(del?.calls).toEqual(expect.arrayContaining([['eq', 'user_id', SUBJECT], ['eq', 'organization_id', ORG]]));
    });
});

// The only holder reads a delete makes are the signals of the owed work it closes about the member (resolveOwedDeparture and
// resolveClearanceOwedWork, `signal: 'audience'`, lib/db/notifications.ts): each names its desk's WHOLE audience whether or not a
// row was open, so the signal never says what was owed (a clearance grant's row goes only to the writers its level allows, a
// statement in itself). Each read runs after its rows are closed, inside resolveNotifications' own catch (a read that fails
// sends nothing), so it decides nothing and refuses nothing. They were on this path before the owed-work lane too: this fake
// did not model `notifications` until then, so every resolve failed before its signal. Ruling 1 is that no holder read DECIDES
// a delete (the roles check is gone); any other holder read on the path turns these red.
const SIGNAL_AUDIENCES = ['personnel:record_departure', 'hr:manager', 'admin:user:manage_clearance'];
const signalReadsOnly = () => {
    expect(h.holderCalls).toHaveLength(SIGNAL_AUDIENCES.length);
    expect(h.holderCalls).toEqual(expect.arrayContaining(SIGNAL_AUDIENCES.map((p) => ['usersHoldingPermission', ORG, p, { cap: 2000 }])));
};

describe('a delete is never refused, the last person who can manage roles included', () => {
    it('the last holder of admin:config:roles is deleted, and no holder read decides it (only the closed work\'s signals read one)', async () => {
        h.holds = true;
        h.others = { ids: [], saturated: false };
        await deleteSelf(ORG, SUBJECT);
        expect(userRow(SUBJECT)?.deleted_at).toEqual(expect.any(String));
        expect(profileOf(SUBJECT)).toBeUndefined();
        signalReadsOnly();
    });

    it('a holder read that would fail cannot stop a deletion, nor the close of the work owed about them', async () => {
        h.holds = true;
        h.holdsThrows = new HolderLookupUnavailable('users', '57014');
        h.othersThrows = new HolderLookupUnavailable('users', '57014');
        // A departure owed about them is open: it is closed, though its signal's read fails.
        h.db.state.tables.notifications = [{
            id: 900, organization_id: ORG, user_id: PEER, kind: 'action', category: 'work', source: 'member_departure',
            source_id: String(SUBJECT), type: 'member_departure', title: 'A departure to record', resolved_at: null, resolved_by: null,
            created_at: '2026-12-01T00:00:00.000Z',
        }];
        await deleteSelf(ORG, SUBJECT);
        expect(userRow(SUBJECT)?.deleted_at).toEqual(expect.any(String));
        expect(h.db.state.tables.notifications[0].resolved_at).toEqual(expect.any(String));
        signalReadsOnly();
    });

    it('the old refusal is gone from the module', () => {
        expect('LAST_ROLES_ADMIN_MESSAGE' in users).toBe(false);
    });

    it('a missing org or member id fails closed before anything is read', async () => {
        await expect(deleteSelf('', SUBJECT)).rejects.toThrow(/organizationId is required/);
        await expect(deleteSelf(ORG, 0)).rejects.toThrow(/member id is required/);
        expect(h.holderCalls).toEqual([]);
        expect(h.db.state.requests).toEqual([]);
    });
});

describe('checkDeleteSelf: what the dialog warns about (advice, never a gate)', () => {
    it('a non-holder gets not_last after ONE self read: the holder list is never read for them', async () => {
        expect(await checkDeleteSelf(ORG, SUBJECT)).toEqual({ rolesAdmin: 'not_last' });
        expect(h.holderCalls).toEqual([['userHoldsPermission', ORG, SUBJECT, ROLES, { source: 'role' }]]);
    });

    it('a holder with another live, unbanned holder in sight gets not_last; the list excludes the banned and the caller', async () => {
        h.holds = true;
        h.others = { ids: [PEER], saturated: false };
        expect(await checkDeleteSelf(ORG, SUBJECT)).toEqual({ rolesAdmin: 'not_last' });
        expect(h.holderCalls).toEqual([
            ['userHoldsPermission', ORG, SUBJECT, ROLES, { source: 'role' }],
            ['usersHoldingPermission', ORG, ROLES, { excludeBanned: true, excludeUserIds: [SUBJECT], source: 'role' }],
        ]);
    });

    it('the only one on the Admin role gets last, though somebody on another role manages roles too', async () => {
        h.holds = true;
        h.others = { ids: [PEER], saturated: false };
        h.onlyAdmin = true;
        try { expect(await checkDeleteSelf(ORG, SUBJECT)).toEqual({ rolesAdmin: 'last' }); } finally { h.onlyAdmin = false; }
    });

    it('a holder with nobody else on a complete answer gets last', async () => {
        h.holds = true;
        expect(await checkDeleteSelf(ORG, SUBJECT)).toEqual({ rolesAdmin: 'last' });
    });

    it('nobody else on a capped answer is unknown (a cut list is not proof)', async () => {
        h.holds = true;
        h.others = { ids: [], saturated: true };
        expect(await checkDeleteSelf(ORG, SUBJECT)).toEqual({ rolesAdmin: 'unknown' });
    });

    it('someone else on a capped answer is proof enough: not_last', async () => {
        h.holds = true;
        h.others = { ids: [PEER], saturated: true };
        expect(await checkDeleteSelf(ORG, SUBJECT)).toEqual({ rolesAdmin: 'not_last' });
    });

    it('the self read failing answers unknown and never throws', async () => {
        h.holdsThrows = new HolderLookupUnavailable('users', '57014');
        expect(await checkDeleteSelf(ORG, SUBJECT)).toEqual({ rolesAdmin: 'unknown' });
        expect(h.holderCalls).toEqual([['userHoldsPermission', ORG, SUBJECT, ROLES, { source: 'role' }]]);
    });

    it('the holder list failing answers unknown and never throws', async () => {
        h.holds = true;
        h.othersThrows = new HolderLookupUnavailable('role_permissions', '57014');
        expect(await checkDeleteSelf(ORG, SUBJECT)).toEqual({ rolesAdmin: 'unknown' });
    });

    it('it only reads: nothing is written, nobody is deleted, nothing is broadcast', async () => {
        h.holds = true;
        await checkDeleteSelf(ORG, SUBJECT);
        expect(writes()).toEqual([]);
        expect(userRow(SUBJECT)?.deleted_at).toBeNull();
        expect(h.broadcasts).toEqual([]);
    });

    it('a missing org or member id throws before any read', async () => {
        await expect(checkDeleteSelf('', SUBJECT)).rejects.toThrow(/checkDeleteSelf: organizationId is required/);
        await expect(checkDeleteSelf(undefined as unknown as string, SUBJECT)).rejects.toThrow(/organizationId is required/);
        await expect(checkDeleteSelf(ORG, 0)).rejects.toThrow(/member id is required/);
        await expect(checkDeleteSelf(ORG, 1.5)).rejects.toThrow(/member id is required/);
        await expect(checkDeleteSelf(ORG, Number.NaN)).rejects.toThrow(/member id is required/);
        expect(h.holderCalls).toEqual([]);
        expect(h.db.state.requests).toEqual([]);
    });
});
