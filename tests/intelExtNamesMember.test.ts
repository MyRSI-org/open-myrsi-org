// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, systemRoleRows, type Row, type RowStore } from './fixtures/upliftRowStore';
import { reportsNamingOurPeople, FeedScopeUnavailable, type FeedClient, type ReportPerson } from '../lib/db/feedScope';

// The matcher tests above it inject their own.
const h = vi.hoisted(() => ({
    store: null as unknown as RowStore,
    notices: [] as Array<Record<string, unknown>>,
    /** intel:manage holders, and those holding it by an exact grant (the clearance bypass). */
    managers: [] as number[],
    exact: [] as number[],
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => (h.store.client as unknown as { from: (t: string) => unknown }).from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: Record<string, unknown>) => { h.notices.push(input); return { recipientIds: [], notificationIds: [] }; }),
    resolveNotifications: vi.fn(async () => 0),
}));
vi.mock('../lib/db/permissionHolders', () => ({
    usersHoldingPermission: vi.fn(async (_org: string, permission: string, opts?: { match?: unknown }) => ({
        ids: permission !== 'intel:manage' ? [] : opts?.match ? h.exact : h.managers, saturated: false,
    })),
}));
vi.mock('../lib/discord', () => ({ sendDiscordChannelMessage: vi.fn(async () => undefined) }));

// =============================================================================
// A record that names our member or Client never leaves
// =============================================================================
// The matcher behind the never-member rule every feed key obeys (lib/db/feedScope.ts reportsNamingOurPeople), on the row
// store: a report names a person by its subject (an intel_subjects person) and by the handle the wire carries (target_id
// on a Person report). Either matching a LIVE user's RSI handle (the database's ILIKE on the escaped handle, any case)
// keeps it home: `client` when every match is on the system Client ROLE, else `member`. A member who left or was deleted
// is no longer ours; an org subject is not a person; a wildcard in a handle matches only itself; a cut answer withholds
// its whole batch; a failed read throws (the pull fails closed). And the pull's own alert: a record a partner's feed
// brought in that names our live member tells the intel:manage holders who CLEAR it (its level and every caveat; an
// exact grant is the bypass), once per pull, in fixed words with a link to Sources, signalled to intel:manage's whole
// audience; never the handle, never the words.

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER = 'bbbbbbbb-0000-4000-8000-000000000002';
const CLIENT_ROLE = 1;
const MEMBER_ROLE = 7;

const user = (id: number, handle: string, over: Row = {}): Row => ({
    id, organization_id: ORG, role_id: MEMBER_ROLE, rsi_handle: handle, deleted_at: null, departed_at: null, ...over,
});
const subj = (id: string, handle: string, kind = 'person', org = ORG): Row => ({ id, organization_id: org, kind, handle });

function world(users: Row[], subjects: Row[] = []) {
    const store = makeRowStore({ users, intel_subjects: subjects });
    const run = (reports: ReportPerson[]) => reportsNamingOurPeople(store.client as unknown as FeedClient, ORG, reports, async () => CLIENT_ROLE);
    return { store, run };
}
const rep = (id: string, subjectId: string | null, targetId: string | null = null, subjectType = 'Person'): ReportPerson =>
    ({ id, subject_id: subjectId, target_id: targetId, subject_type: subjectType });

describe('who is ours', () => {
    it('a subject whose handle is a live member\'s, in any case, is `member`; a Client\'s is `client`', async () => {
        const { run } = world(
            [user(1, 'Halvorsen'), user(2, 'Ruiz', { role_id: CLIENT_ROLE })],
            [subj('s1', 'HALVORSEN'), subj('s2', 'ruiz'), subj('s3', 'Stranger')],
        );
        const out = await run([rep('r1', 's1'), rep('r2', 's2'), rep('r3', 's3')]);
        expect(Object.fromEntries(out)).toEqual({ r1: 'member', r2: 'client' });
    });

    it('the wire\'s handle alone names a person too (a Person report with no subject); an Organization report does not', async () => {
        const { run } = world([user(1, 'Halvorsen')]);
        const out = await run([rep('r1', null, 'halvorsen'), rep('r2', null, 'Halvorsen', 'Organization')]);
        expect(Object.fromEntries(out)).toEqual({ r1: 'member' });
    });

    it('either name is enough: a stranger\'s subject on a report whose wire handle is our member\'s stays home', async () => {
        const { run } = world([user(1, 'Halvorsen')], [subj('s3', 'Stranger')]);
        expect(Object.fromEntries(await run([rep('r1', 's3', 'Halvorsen')]))).toEqual({ r1: 'member' });
    });

    it('a member who left or was deleted is no longer ours; another org\'s member never was', async () => {
        const { run } = world([
            user(1, 'Gone', { departed_at: '2026-10-01T00:00:00.000Z' }), user(2, 'Deleted', { deleted_at: '2026-10-01T00:00:00.000Z' }),
            user(3, 'Elsewhere', { organization_id: OTHER }),
        ], [subj('s1', 'Gone'), subj('s2', 'Deleted'), subj('s3', 'Elsewhere')]);
        expect(Object.fromEntries(await run([rep('r1', 's1'), rep('r2', 's2'), rep('r3', 's3')]))).toEqual({});
    });

    it('an org subject is not a person, whatever its name', async () => {
        const { run } = world([user(1, 'Halvorsen')], [subj('s1', 'Halvorsen', 'org')]);
        expect(Object.fromEntries(await run([rep('r1', 's1', null, 'Organization')]))).toEqual({});
    });

    it('a wildcard in a handle matches only itself (escaped), never every member', async () => {
        const { run } = world([user(1, 'Halvorsen'), user(2, 'Ruiz')], [subj('s1', '%'), subj('s2', 'H_lvorsen')]);
        expect(Object.fromEntries(await run([rep('r1', 's1'), rep('r2', 's2')]))).toEqual({});
    });

    it('another org\'s subject id names nobody of ours', async () => {
        const { run } = world([user(1, 'Halvorsen')], [subj('s-theirs', 'Halvorsen', 'person', OTHER)]);
        expect(Object.fromEntries(await run([rep('r1', 's-theirs')]))).toEqual({});
    });
});

describe('fail closed', () => {
    it('an answer cut at its cap withholds every report of the batch (a match may have fallen off it)', async () => {
        const many = Array.from({ length: 12 }, (_, i) => user(i + 1, 'Alpha')); // three handles: a cap of 12 rows
        const { run } = world([...many, user(99, 'Bravo')], [subj('sa', 'Alpha'), subj('sb', 'Bravo'), subj('sc', 'Charlie')]);
        const out = await run([rep('ra', 'sa'), rep('rb', 'sb'), rep('rc', 'sc')]);
        expect(out.get('ra')).toBe('member');
        expect(out.get('rb')).toBe('member');
        expect(out.get('rc')).toBe('member');
    });

    it('a failed read of our members or of the subjects throws', async () => {
        for (const table of ['users', 'intel_subjects']) {
            const { store, run } = world([user(1, 'Halvorsen')], [subj('s1', 'Halvorsen')]);
            store.fail = (c) => (c.table === table ? { code: '08006', message: 'connection failure' } : null);
            await expect(run([rep('r1', 's1')])).rejects.toBeInstanceOf(FeedScopeUnavailable);
        }
    });

    it('a Client role that cannot be placed still withholds (as a member)', async () => {
        const store = makeRowStore({ users: [user(2, 'Ruiz', { role_id: CLIENT_ROLE })], intel_subjects: [subj('s2', 'Ruiz')] });
        const out = await reportsNamingOurPeople(store.client as unknown as FeedClient, ORG, [rep('r2', 's2')], async () => null);
        expect(Object.fromEntries(out)).toEqual({ r2: 'member' });
    });
});

// ── The quiet alert's audience ────────────────────────────────────────────────────────────────────────────────

const { noticePulledNamesOurPeople, EXT_NAMES_MEMBER_WORDS } = await import('../lib/db/intelNotices');
const ALERT_ORG = '11111111-1111-4111-8111-111111111111';
const BYPASS = 20;      // intel:manage by an exact grant: clears everything
const CLEARED = 21;     // intel:manage by the ladder at level 3, holds caveat 7
const LOW_LEVEL = 22;   // intel:manage by the ladder at level 1
const NO_CAVEAT = 23;   // intel:manage by the ladder at level 3, lacks caveat 7
const pulledRec = (id: string, handle: string, level = 0, markers: number[] = []) =>
    ({ id, target_id: handle, subject_type: 'Person', level, markers });

beforeEach(() => {
    const officer = (id: number, clearanceId: number): Row => ({
        id, organization_id: ALERT_ORG, role_id: 8, rsi_handle: `Officer${id}`, deleted_at: null, departed_at: null,
        clearance_level_id: clearanceId, clearance_reviewed_at: null,
    });
    h.store = makeRowStore({
        roles: systemRoleRows(ALERT_ORG, 1),
        users: [
            { id: 1, organization_id: ALERT_ORG, role_id: 2, rsi_handle: 'Halvorsen', deleted_at: null, departed_at: null, clearance_level_id: null, clearance_reviewed_at: null },
            officer(BYPASS, 901), officer(CLEARED, 903), officer(LOW_LEVEL, 901), officer(NO_CAVEAT, 903),
        ],
        security_clearances: [{ id: 901, organization_id: ALERT_ORG, level: 1 }, { id: 903, organization_id: ALERT_ORG, level: 3 }],
        user_limiting_markers: [{ user_id: CLEARED, marker_id: 7 }],
        intel_subjects: [],
    });
    h.notices = [];
    h.managers = [BYPASS, CLEARED, LOW_LEVEL, NO_CAVEAT];
    h.exact = [BYPASS];
});

describe('A pulled record that names our member tells the intel officers who clear it, quietly', () => {
    it('the audience is the intel:manage holders who clear its level and every caveat (the exact grant bypasses)', async () => {
        const told = await noticePulledNamesOurPeople(ALERT_ORG, [pulledRec('r1', 'halvorsen', 2, [7])]);
        expect(told).toBe(2);
        expect(h.notices).toHaveLength(1);
        expect((h.notices[0].to as { users: number[] }).users).toEqual([BYPASS, CLEARED]);
    });

    it('a record at a level they all clear, with no caveat, tells every intel:manage holder', async () => {
        await noticePulledNamesOurPeople(ALERT_ORG, [pulledRec('r1', 'Halvorsen', 1)]);
        expect((h.notices[0].to as { users: number[] }).users).toEqual([BYPASS, CLEARED, LOW_LEVEL, NO_CAVEAT]);
    });

    it('once per pull: several records are one notice to everyone who clears at least one', async () => {
        await noticePulledNamesOurPeople(ALERT_ORG, [pulledRec('r1', 'Halvorsen', 2, [7]), pulledRec('r2', 'HALVORSEN', 3)]);
        expect(h.notices).toHaveLength(1);
        expect((h.notices[0].to as { users: number[] }).users).toEqual([BYPASS, CLEARED, NO_CAVEAT]);
    });

    it('quiet and generic: fyi, bell only, the whole permission audience signalled, never the handle or the record', async () => {
        await noticePulledNamesOurPeople(ALERT_ORG, [pulledRec('r1', 'Halvorsen', 0)]);
        const n = h.notices[0];
        expect(n).toMatchObject({
            organizationId: ALERT_ORG, kind: 'fyi', push: false, type: 'intel_ext_names_member', link: '?view=intel&page=sources',
            title: EXT_NAMES_MEMBER_WORDS.title, body: EXT_NAMES_MEMBER_WORDS.body,
            signal: 'audience', signalAudience: { permission: 'intel:manage' },
        });
        expect(JSON.stringify(n)).not.toMatch(/halvorsen|r1/i);
    });

    it('a record about nobody of ours (a stranger, an org) tells nobody', async () => {
        await noticePulledNamesOurPeople(ALERT_ORG, [
            pulledRec('r1', 'Stranger'),
            { id: 'r2', target_id: 'Halvorsen', subject_type: 'Organization', level: 0, markers: [] },
        ]);
        expect(h.notices).toEqual([]);
    });

    it('nobody clears it: nobody is told', async () => {
        h.managers = [LOW_LEVEL];
        h.exact = [];
        expect(await noticePulledNamesOurPeople(ALERT_ORG, [pulledRec('r1', 'Halvorsen', 3)])).toBe(0);
        expect(h.notices).toEqual([]);
    });

    it('a failed read tells nobody and never throws (the pull is not failed by its alert)', async () => {
        h.store.fail = (c) => (c.table === 'users' ? { code: '08006', message: 'connection failure' } : null);
        await expect(noticePulledNamesOurPeople(ALERT_ORG, [pulledRec('r1', 'Halvorsen')])).resolves.toBe(0);
        expect(h.notices).toEqual([]);
    });
});
