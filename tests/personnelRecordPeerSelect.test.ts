import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

// =============================================================================
// The member record's subject select is its viewer's (lib/db/users.ts recordPlanFor), chosen where the read starts, beside
// the gates (api/query.ts startSubjectBeside), from the session member alone: their ROLE grants and whether the record is
// their own. A column leaves the select only where the strip (lib/db/userFilters.ts) could not keep its field for that viewer
// whatever their offices grant: admin_notes and discord_id without admin:user:update, the markers without
// admin:user:manage_clearance (both NEVER_OFFICE_GRANTABLE, nothing implies either), and the member's own fields for anyone
// else (date_format, voice_channel_name, the RSI verification pair, tokens_valid_from, home_layout). Not timezone: another
// viewer's profile reads its offset. The personnel notes, the conduct record and probation stay read.
//
// The REAL `personnel_record` handler over the record's evaluating world (tests/fixtures/personnelRecordWavesWorld.ts), each
// viewer opened twice, with the plan and with the select it read before (USER_SELECT_QUERY, the widest plan), asserting:
//   - the answer is byte-identical: the member, a peer, an Admin (both permissions), a Dispatcher, a clearance officer (the
//     markers' permission alone), and a member granted the conduct record by an office (grants on, a live seat);
//   - the statements are the same, one for one: N, was M per viewer, and a refused caller still sends exactly the one
//     subject statement (tests/personnelRecordWaves.test.ts holds the refusal's bytes and timing);
//   - the subject statement's bytes: N, was M (body and gzip, the meter), frozen below.
// The per-viewer answer equality cannot hold personnel_notes or the row's probation dates: the record sends the notes on the
// member's own record alone (lib/db/memberRecord.ts, ownNotes), and its probation end comes from the onboarding track, never
// the row. What keeps those columns in a peer's select is the plan test's literal kept list and the frozen bytes.
// =============================================================================

type Fake = import('./helpers/fakePostgrest').FakePostgrest;
const h = vi.hoisted(() => ({ fake: null as unknown as Fake, wide: false }));

vi.mock('../lib/db/platformBanList.js', () => ({ platformBanned: async () => false, forgetPlatformBans: () => undefined }));
vi.mock('../lib/installation.js', async (real) => ({ ...(await real<typeof import('../lib/installation.js')>()), THE_ORG_ID: '11111111-1111-4111-8111-111111111111' }));
vi.mock('../lib/supabaseServer.js', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    const { worldFrom } = await import('./fixtures/personnelRecordWavesWorld');
    h.fake = makeFakePostgrest();
    const from = worldFrom(h.fake);
    return {
        ...(await importOriginal<object>()),
        supabase: {
            from,
            rpc: async () => ({ data: null, error: null }),
            channel: () => ({ httpSend: async () => ({ success: true }) }),
            removeChannel: () => undefined,
            auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } },
        },
    };
});
// "Was": the select every viewer's record read before, the widest plan (USER_SELECT_QUERY), when `h.wide` is set.
vi.mock('../lib/db/users.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/users')>();
    return {
        ...actual,
        recordPlanFor: (viewer: Parameters<typeof actual.recordPlanFor>[0], targetId: number) => (h.wide
            ? actual.recordPlanFor({ id: targetId, permissions: ['admin:user:update', 'admin:user:manage_clearance'] }, targetId)
            : actual.recordPlanFor(viewer, targetId)),
    };
});

const { cache } = await import('../lib/cache');
const { _resetOrgContextCache } = await import('../lib/context');
const { signToken } = await import('../lib/auth');
const { MEMBER_DEFAULT_PERMS, DISPATCHER_DEFAULT_PERMS } = await import('../lib/db/seeder');
const { default: handler } = await import('../api/query');
const W = await import('./fixtures/personnelRecordWavesWorld');
const { USER_SELECT_QUERY, recordPlanFor } = await import('../lib/db/users');
const { meterOf } = await import('./helpers/egressMeter');

type Tables = Record<string, Array<Record<string, unknown>>>;
const CLEARANCE_OFFICER = 43;
const CONDUCT_BY_OFFICE = 44;
/** The world's Dispatcher (personnelRecordWavesWorld's HRLEAD, not exported). */
const DISPATCHER = 41;

/** A clearance officer (a role with a staff view and the markers' permission, not admin:user:update), and a Member whose live seat grants the conduct record (grants on). */
function seedExtra(t: Tables): void {
    t.roles.push({ id: 8, name: 'Clearance', description: 'Clearance', organization_id: W.ORG, is_system: false, role_permissions: ['user:view:roster', 'admin:user:manage_clearance'].map((name) => ({ permission: { name } })) });
    const like = (id: number, roleId: number, perms: string[]) => {
        const base = t.users.find((u) => u.id === W.PEER)!;
        return { ...base, id, discord_id: `99887766554433${id}`, name: `Discord ${id}`, display_name: `Name ${id}`, role_id: roleId, role: { id: roleId, name: `Role ${roleId}`, description: `Role ${roleId}`, role_permissions: perms.map((name) => ({ permission: { name } })) } };
    };
    t.users.push(like(CLEARANCE_OFFICER, 8, ['user:view:roster', 'admin:user:manage_clearance']));
    t.users.push(like(CONDUCT_BY_OFFICE, 2, [...MEMBER_DEFAULT_PERMS]));
    t.office_grant_policy = [{ organization_id: W.ORG, grants_enabled: true, released: ['hr:view', 'admin:view:roster', 'user:manage:conduct_record'], updated_at: '2026-01-01T00:00:00+00:00' }];
    t.government_position_holders.push({ id: 9, organization_id: W.ORG, user_id: CONDUCT_BY_OFFICE, position_id: 6, term_ends_at: null, ended_at: null, position: { organization_id: W.ORG, archived_at: null, permissions_granted: ['user:manage:conduct_record'] } });
}

const VIEWERS: ReadonlyArray<[string, number]> = [
    ['the member', W.SUBJECT], ['a peer', W.PEER], ['an Admin', W.STAFF], ['a Dispatcher', DISPATCHER],
    ['a clearance officer', CLEARANCE_OFFICER], ['an office-granted conduct reader', CONDUCT_BY_OFFICE],
];

const isSubject = (c: { table: string; select?: string }) => c.table === 'users' && typeof c.select === 'string' && c.select.includes('conductRecord:conduct_records');

async function openAs(viewer: number, wide: boolean) {
    W.seedWorld(h.fake, { member: [...MEMBER_DEFAULT_PERMS], dispatcher: [...DISPATCHER_DEFAULT_PERMS] }, { grants: true });
    seedExtra(h.fake.tables as Tables);
    cache.clear();
    _resetOrgContextCache();
    const token = signToken({ userId: viewer, memberCreatedAt: W.SESSION_CREATED });
    h.wide = wide;
    try {
        await W.openDirect(handler as never, token, W.SUBJECT);
        const from = h.fake.calls.length;
        const got = await W.openDirect(handler as never, token, W.SUBJECT);
        const calls = h.fake.calls.slice(from);
        const subject = calls.filter(isSubject);
        const m = meterOf({ calls: subject }).total;
        return { ...got, statements: calls.length, subjectSelects: subject.map((c) => c.select), subjectBytes: [m.body, m.gzip] };
    } finally {
        h.wide = false;
    }
}

beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(W.NOW));
});
afterAll(() => { vi.useRealTimers(); });

describe('The record reads its subject as its viewer may be shown it', () => {
    it('the dispatcher fixture is the world\'s Dispatcher (the viewer list holds what it says)', () => {
        W.seedWorld(h.fake, { member: [...MEMBER_DEFAULT_PERMS], dispatcher: [...DISPATCHER_DEFAULT_PERMS] });
        expect((h.fake.tables.users as Tables[string]).find((u) => u.id === DISPATCHER)?.role_id).toBe(3);
    });

    const figures: Record<string, unknown> = {};
    it.each(VIEWERS)('%s: the same answer, byte for byte, in the same statements, one subject statement', async (name, viewer) => {
        const now = await openAs(viewer, false);
        const was = await openAs(viewer, true);
        expect(now.status).toBe(200);
        expect(now.bytes).toBe(was.bytes);
        expect(now.statements).toBe(was.statements);
        expect(now.subjectSelects).toHaveLength(1);
        expect(was.subjectSelects).toEqual([USER_SELECT_QUERY]);
        // The viewers are what they say: the office's conduct reader is shown the conduct record, a peer is not.
        if (viewer === CONDUCT_BY_OFFICE) expect(now.bytes).toContain('"conduct":[');
        if (viewer === W.PEER) expect(now.bytes).not.toContain('"conduct":');
        if (viewer === CLEARANCE_OFFICER) expect(now.bytes).toContain('"markers":[');
        figures[name] = { statements: [now.statements, was.statements], subject: { now: now.subjectBytes, was: was.subjectBytes } };
    });

    it('the subject statement\'s bytes, N, was M ([body, gzip]); the statements, N, was M', () => {
        // The world's rows are lean (a short staff note, no RSI pair); a veteran's record saves more (the plan's probe: 10,008 B
        // to 6,764 B with the conduct record, which stays read here).
        const was = [5495, 1331];
        expect(figures).toEqual({
            'the member': { statements: [32, 32], subject: { now: [5468, 1319], was } },
            'a peer': { statements: [18, 18], subject: { now: [5168, 1179], was } },
            'an Admin': { statements: [26, 26], subject: { now: [5346, 1267], was } },
            'a Dispatcher': { statements: [23, 23], subject: { now: [5168, 1179], was } },
            'a clearance officer': { statements: [15, 15], subject: { now: [5287, 1233], was } },
            'an office-granted conduct reader': { statements: [24, 24], subject: { now: [5168, 1179], was } },
        });
    });

    it('the plan: the widest for the member who holds both, never narrower than the strip, timezone always read', () => {
        const all = ['admin:user:update', 'admin:user:manage_clearance'];
        expect(recordPlanFor({ id: 5, permissions: all }, 5).select).toBe(USER_SELECT_QUERY);
        expect(recordPlanFor(null, 5).select).toBe(USER_SELECT_QUERY);
        const peer = recordPlanFor({ id: 6, permissions: ['user:view:roster'] }, 5).select;
        for (const gone of ['admin_notes', 'discord_id', 'limiting_markers', 'home_layout', 'date_format', 'voice_channel_name', 'rsi_verification_code', 'rsi_handle_pending', 'tokens_valid_from']) expect(peer, gone).not.toMatch(new RegExp(`\\b${gone}\\b`));
        for (const kept of ['personnel_notes', 'conductRecord', 'probation_start', 'probation_end', 'timezone', 'clearance_level', 'role:roles!inner', 'profile:member_profiles']) expect(peer, kept).toContain(kept);
        const self = recordPlanFor({ id: 5, permissions: ['user:view:roster'] }, 5).select;
        for (const kept of ['discord_id', 'limiting_markers', 'home_layout', 'date_format', 'rsi_verification_code', 'tokens_valid_from']) expect(self, kept).toContain(kept);
        expect(self).not.toMatch(/\badmin_notes\b/);
        // An office never grants these two: a viewer's office-granted set changes nothing here.
        const editor = recordPlanFor({ id: 6, permissions: ['admin:user:update'] }, 5).select;
        expect(editor).toMatch(/\badmin_notes\b/);
        expect(editor).toMatch(/\bdiscord_id\b/);
        expect(editor).not.toMatch(/limiting_markers/);
    });
});
