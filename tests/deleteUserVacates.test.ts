import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore } from './fixtures/upliftRowStore';
import { capturedCutSignals } from './helpers/commsCutCapture';

// =============================================================================
// A member who leaves holds no office
// =============================================================================
// deleteUser ends the member's open government seats with the GENERIC reason 'org_left'
// (hr:view holders read position history, so a removal never says why), after the duty shift
// is closed, best-effort like its siblings: a failed vacate never fails the removal.
//
// It vacates as a departure does (holdings closed as history rows, voice leases, the unit, the sponsor-left hook), gives
// the account the org's next "Former member N" (once, per org, never users.id, safe under two concurrent deletions),
// unlinks the handle and display name (deletedHandleUnlinked: the Discord id stays as the relink key), anonymises the
// member's applications and records the deletion on their bans.

const h = vi.hoisted(() => ({
    store: null as unknown as { client: { from: (t: string) => unknown } },
    order: [] as string[],
    vacate: vi.fn(),
    release: vi.fn(),
    sponsorLeft: vi.fn(),
    courtGone: vi.fn(),
}));

// The court's member-gone end (its behaviour is tests/justiceMemberGone.test.ts; here, that deleteUser runs it).
vi.mock('../lib/db/government/justice/lifecycle', () => ({
    onMemberGone: (...args: unknown[]) => { h.order.push('courtGone'); return h.courtGone(...args); },
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.store.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: () => { h.order.push('broadcast'); return Promise.resolve(); },
}));
vi.mock('../lib/db/duty', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/duty')>()),
    endShift: async () => { h.order.push('endShift'); },
}));
vi.mock('../lib/db/blueprints', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/blueprints')>()),
    withdrawCraftingOffers: async () => { h.order.push('withdrawCraftingOffers'); },
}));
vi.mock('../lib/db/organizations', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations')>()),
    updateOrgMemberCount: async () => undefined,
}));
vi.mock('../lib/db/government/internal', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/government/internal')>()),
    vacateAllPositions: (...args: unknown[]) => { h.order.push('vacate'); return h.vacate(...args); },
}));
// A member with no seat left that votes on bills owes no bill vote.
vi.mock('../lib/db/government/notices', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/government/notices')>()),
    releaseBillVotesOf: (...args: unknown[]) => { h.order.push('release'); return h.release(...args); },
}));

vi.mock('../lib/db/departureNotices', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/departureNotices')>()),
    sponsorLeftHook: (...args: unknown[]) => { h.order.push('sponsorLeft'); return h.sponsorLeft(...args); },
}));

const { deleteUser } = await import('../lib/db/users');

const ORG = 'org-leave';
const DISCORD = '123456789012345';
const member = (over: Record<string, unknown> = {}) => ({
    id: 7, organization_id: ORG, name: 'Kell', display_name: 'Kelly', rsi_handle: 'KellRSI', rsi_handle_pending: 'Kell2',
    rsi_verification_code: 'CODE', discord_id: DISCORD, unit_id: 3, former_member_no: null, deleted_at: null, ...over,
});
let store: RowStore;
beforeEach(() => {
    store = makeRowStore({
        users: [
            member(),
            { id: 8, organization_id: ORG, name: 'Former member 4', former_member_no: 4, deleted_at: '2026-01-01T00:00:00.000Z' },
            { id: 9, organization_id: 'org-other', name: 'Former member 9', former_member_no: 9, deleted_at: '2026-01-01T00:00:00.000Z' },
        ],
        user_hr_position_history: [
            { id: 1, organization_id: ORG, user_id: 7, position_id: 11, ended_at: null, end_reason: null },
            { id: 2, organization_id: ORG, user_id: 7, position_id: 12, ended_at: '2026-02-01T00:00:00.000Z', end_reason: 'moved' },
        ],
        comms_voice_leases: [{ id: 'lease-1', organization_id: ORG, user_id: 7 }],
        hr_applications: [
            { id: 'app-linked', organization_id: ORG, linked_user_id: 7, applicant_name: 'Kell', rsi_handle: 'KellRSI', applicant_discord_id: DISCORD },
            { id: 'app-by-id', organization_id: ORG, linked_user_id: null, applicant_name: 'Kell', rsi_handle: 'KellRSI', applicant_discord_id: DISCORD },
            { id: 'app-someone', organization_id: ORG, linked_user_id: 20, applicant_name: 'Other', rsi_handle: 'OtherRSI', applicant_discord_id: '999999999999' },
            { id: 'app-elsewhere', organization_id: 'org-other', linked_user_id: null, applicant_name: 'Kell', rsi_handle: 'KellRSI', applicant_discord_id: DISCORD },
        ],
        organization_bans: [
            { id: 70, organization_id: ORG, user_id: 7, discord_id: DISCORD, subject_deleted_at: null },
            { id: 71, organization_id: ORG, user_id: null, discord_id: DISCORD, subject_deleted_at: null },
            { id: 72, organization_id: ORG, user_id: 20, discord_id: '999999999999', subject_deleted_at: null },
            { id: 73, organization_id: 'org-other', user_id: null, discord_id: DISCORD, subject_deleted_at: null },
        ],
    });
    h.store = store as unknown as typeof h.store;
    h.order = [];
    h.vacate.mockReset();
    h.vacate.mockResolvedValue(1);
    h.release.mockReset();
    h.release.mockResolvedValue(undefined);
    h.sponsorLeft.mockReset();
    h.sponsorLeft.mockResolvedValue({ raised: [], resolved: [] });
    h.courtGone.mockReset();
    h.courtGone.mockResolvedValue(undefined);
});
const row = (table: string, id: unknown) => store.tables[table].find((r) => r.id === id)!;

describe('deleteUser vacates the member\'s offices', () => {
    it('ends their open seats as org_left, after the shift is closed', async () => {
        await deleteUser(7, ORG);
        expect(h.vacate).toHaveBeenCalledTimes(1);
        expect(h.vacate).toHaveBeenCalledWith(7, ORG, 'org_left');
        expect(h.order.indexOf('vacate')).toBeGreaterThan(h.order.indexOf('endShift'));
        // Then the bill votes those seats owed are released (a reactivated member must not come back to one).
        expect(h.release).toHaveBeenCalledWith(ORG, [7]);
        expect(h.order.indexOf('release')).toBeGreaterThan(h.order.indexOf('vacate'));
        expect(store.tables.users[0].deleted_at).not.toBeNull();
    });

    it("Their court cases end and their benches redraw (onMemberGone), once their seats have ended", async () => {
        await deleteUser(7, ORG);
        expect(h.courtGone).toHaveBeenCalledTimes(1);
        expect(h.courtGone).toHaveBeenCalledWith(ORG, 7);
        expect(h.order.indexOf('courtGone')).toBeGreaterThan(h.order.indexOf('vacate'));
    });

    it('a failed vacate never fails the removal', async () => {
        h.vacate.mockRejectedValue(new Error('boom'));
        await expect(deleteUser(7, ORG)).resolves.toBeUndefined();
        expect(store.tables.users[0].deleted_at).not.toBeNull();
        expect(h.order).toContain('broadcast');
    });

    it('a member of another org is refused before anything is vacated', async () => {
        await expect(deleteUser(7, 'org-other')).rejects.toThrow(/not found in this organization/);
        expect(h.vacate).not.toHaveBeenCalled();
        expect(h.release).not.toHaveBeenCalled();
    });
});

describe('deleteUserVacates: it ends what a departure ends', () => {
    it('closes the open holdings as history (never deleted), reaches the cut for their voice nets, ends the unit, and raises the sponsor hook', async () => {
        await deleteUser(7, ORG);
        expect(row('user_hr_position_history', 1)).toMatchObject({ end_reason: 'departed' });
        expect(row('user_hr_position_history', 1).ended_at).not.toBeNull();
        expect(row('user_hr_position_history', 2)).toMatchObject({ end_reason: 'moved', ended_at: '2026-02-01T00:00:00.000Z' });
        expect(store.tables.user_hr_position_history).toHaveLength(2);
        // The cut takes the rows, and LiveKit's rooms with them (tests/commsCutOff.test.ts).
        expect(capturedCutSignals()).toEqual([{ kind: 'cut', org: ORG, ids: [7], reason: 'removed' }]);
        expect(row('users', 7).unit_id).toBeNull();
        expect(h.sponsorLeft).toHaveBeenCalledWith(ORG, 7, { by: 'system', reason: 'member_deleted' });
    });

    it("releases the open cases they own to nobody; a decided case and another org's stay", async () => {
        store.tables.hr_applications.push(
            { id: 'case-open', organization_id: ORG, assigned_recruiter_id: 7, outcome: null, sensitivity: 'routine', claimed_at: '2026-10-01T00:00:00.000Z' },
            { id: 'case-decided', organization_id: ORG, assigned_recruiter_id: 7, outcome: 'hired', sensitivity: 'routine', claimed_at: '2026-10-01T00:00:00.000Z' },
            { id: 'case-elsewhere', organization_id: 'org-other', assigned_recruiter_id: 7, outcome: null, sensitivity: 'routine', claimed_at: '2026-10-01T00:00:00.000Z' },
        );
        store.tables.hr_application_logs = [];
        await deleteUser(7, ORG);
        expect(row('hr_applications', 'case-open')).toMatchObject({ assigned_recruiter_id: null, claimed_at: null });
        expect(row('hr_applications', 'case-decided').assigned_recruiter_id).toBe(7);
        expect(row('hr_applications', 'case-elsewhere').assigned_recruiter_id).toBe(7);
        expect(store.tables.hr_application_logs.map((l) => l.application_id)).toEqual(['case-open']);
    });

    it('a failed sponsor hook never fails the removal', async () => {
        h.sponsorLeft.mockRejectedValue(new Error('down'));
        await expect(deleteUser(7, ORG)).resolves.toBeUndefined();
        expect(row('users', 7).deleted_at).not.toBeNull();
    });
});

describe("Former member N: the org's next number, once, never users.id", () => {
    it("the first deletion takes the org's max + 1 (another org's numbers do not count) and is named by it", async () => {
        await deleteUser(7, ORG);
        expect(row('users', 7)).toMatchObject({ former_member_no: 5, name: 'Former member 5' });
        expect(String(row('users', 7).name)).not.toContain('7');
    });

    it('an account that already carries a number keeps it (a returner deleted again)', async () => {
        Object.assign(row('users', 7), { former_member_no: 2 });
        await deleteUser(7, ORG);
        expect(row('users', 7)).toMatchObject({ former_member_no: 2, name: 'Former member 2' });
        expect(store.writes().filter((c) => c.table === 'users' && c.rows?.[0] && 'former_member_no' in c.rows[0])).toEqual([]);
    });

    it('two deletions racing for one number: the loser meets the unique key, re-reads, and takes the next', async () => {
        let raced = false;
        store.fail = (c) => {
            if (!raced && c.table === 'users' && c.verb === 'update' && c.rows?.[0]?.former_member_no === 5) {
                raced = true;
                // The other deletion landed number 5 first.
                store.tables.users.push({ id: 30, organization_id: ORG, former_member_no: 5, deleted_at: '2026-10-17T00:00:00.000Z' });
                return { code: '23505', message: 'duplicate key value violates unique constraint "users_former_member_no_key"' };
            }
            return null;
        };
        await deleteUser(7, ORG);
        expect(raced).toBe(true);
        expect(row('users', 7)).toMatchObject({ former_member_no: 6, name: 'Former member 6' });
    });

    it('a failed numbering stops the removal before anything is deleted', async () => {
        store.fail = (c) => (c.table === 'users' && c.verb === 'update' ? { code: 'XX000', message: 'down' } : null);
        await expect(deleteUser(7, ORG)).rejects.toThrow();
        expect(row('users', 7).deleted_at).toBeNull();
        expect(row('hr_applications', 'app-linked').applicant_name).toBe('Kell');
    });
});

describe('deletedHandleUnlinked: the account keeps only its Discord id', () => {
    it('the handle, a handle change in flight, its code and the display name go; the Discord id stays as the relink key', async () => {
        await deleteUser(7, ORG);
        expect(row('users', 7)).toMatchObject({
            rsi_handle: '', rsi_handle_pending: null, rsi_verification_code: null, display_name: null, discord_id: DISCORD,
        });
        expect(row('users', 7).deleted_at).not.toBeNull();
    });

    it("the member's applications (by account or by Discord id) lose name, handle and Discord id; nobody else's, no other org's", async () => {
        await deleteUser(7, ORG);
        for (const id of ['app-linked', 'app-by-id']) {
            expect(row('hr_applications', id)).toMatchObject({ applicant_name: 'Former member 5', rsi_handle: '', applicant_discord_id: '' });
        }
        expect(row('hr_applications', 'app-someone')).toMatchObject({ applicant_name: 'Other', rsi_handle: 'OtherRSI', applicant_discord_id: '999999999999' });
        expect(row('hr_applications', 'app-elsewhere')).toMatchObject({ applicant_name: 'Kell', rsi_handle: 'KellRSI', applicant_discord_id: DISCORD });
    });
});

describe("The deletion is recorded on the member's bans", () => {
    it("every ban on the account or the identity in this org is stamped; nobody else's, no other org's", async () => {
        await deleteUser(7, ORG);
        expect(row('organization_bans', 70).subject_deleted_at).toBe(row('users', 7).deleted_at);
        expect(row('organization_bans', 71).subject_deleted_at).toBe(row('users', 7).deleted_at);
        expect(row('organization_bans', 72).subject_deleted_at).toBeNull();
        expect(row('organization_bans', 73).subject_deleted_at).toBeNull();
    });
});
