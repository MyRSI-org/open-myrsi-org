import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The People Ops reads' gates and wiring, end to end through the REAL read router. The readers are spies here;
// tests/caseworkRegisterWithheld, needsYouOwnOnly, peopleCase404 and peopleOpsSearchHonest prove them.
//   - every People Ops read sits behind the People Ops switch (`hr`) and is Client-denied by the Client ROLE ID, but
//     `people_openings`, which the reader decides: a Client reads external openings only, an hr:view member internal
//     and external, anyone else nothing.
//   - the three core ban reads are admin:user:ban's, Client-denied, and answer with People Ops switched off;
//   - the handler-gated reads (casework: hr:recruiter or admin:user:ban; all interviews: hr:recruiter) and the map-gated
//     ones refuse before any reader runs;
//   - every query value is shape-checked first (a 400, never a silent empty); a record a reader did not find is ONE 404
//     in its words; a reader that throws is a 500, never a 200 with nothing;
//   - no v15 HR subset is retired.
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    hrOn: true,
    calls: [] as Array<[string, unknown[]]>,
    answer: {} as Record<string, unknown>,
    throwIn: null as string | null,
    /** The org's system Client role id; null = it cannot be placed. */
    clientRoleId: 5 as number | null,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: any, u: any) => h.clientRoleId === null || u?.roleId === h.clientRoleId,
    placedClientRoleId: async () => h.clientRoleId,
    // Openings' advertising prompt (tests/consoleHome.test.ts): none here.
    readAdvertisingPrompt: async () => null,
    // The fail-open reading (platform text only): unplaced, a staff view permission reads as staff.
    isClientCallerFailOpen: async (_o: any, u: any) => (h.clientRoleId === null ? !(u?.permissions ?? []).some((p: string) => p.endsWith(':view')) : u?.roleId === h.clientRoleId),
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    isGovernmentEnabled: async () => true,
    isModuleOn: async (_o: string, feature: string) => (feature === 'hr' ? h.hrOn : true),
    hasFeature: async () => true,
    getOrgFeatures: async () => ({}),
}));
const spy = (name: string) => async (...args: unknown[]) => {
    h.calls.push([name, args]);
    if (h.throwIn === name) throw new Error('read failed');
    return name in h.answer ? h.answer[name] : DEFAULTS[name];
};
const DEFAULTS: Record<string, unknown> = {
    readNeedsYou: { owed: { rows: [], meta: null } },
    readCaseworkPage: { rows: [], meta: null, next: null },
    readPeopleCase: { view: 'withheld', caseRow: { handle: 'h1_x', withheld: true, sensitivity: 'sealed', createdAt: 't' } },
    readPeopleCaseDecide: { decide: null },
    readRecruitment: { rows: [], meta: null, next: null, stages: [] },
    readMyInterviewRows: { rows: [], meta: null, next: null },
    readAllInterviewRows: { rows: [], meta: null, next: null },
    readOnboarding: { tracks: [], tracksMeta: null, tracksNext: null, checklist: [] },
    readOnboardingTrack: null,
    readMyRequests: { open: [] },
    readPeopleOpsSearch: { rows: [], cut: false },
    readPeopleOpsSetup: { settings: {} },
    readMemberCasework: { rows: [], meta: null, next: null },
    readPeopleOpenings: { audience: 'member', rows: [], meta: null },
    readBanAppealsPage: { rows: [], meta: null, next: null },
    readBanAppeal: { appeal: { id: 70 }, record: { view: 'full' } },
    readMemberPlatformBan: { banned: false, bannedAt: null, reason: null },
    readOwedRemovals: { rows: [], cut: false },
};
vi.mock('../lib/db/peopleOpsReads/index', () => Object.fromEntries(Object.keys(DEFAULTS).map((n) => [n, spy(n)])));
// The apply form's policy rides people_openings for an audience that reads one.
const POLICY = { general: true, named: true, sponsorship: 'referral' };
DEFAULTS.readApplyPolicy = POLICY;
vi.mock('../lib/db/hrRecruitment', () => ({ readApplyPolicy: spy('readApplyPolicy') }));

const query = (await import('../api/query')).default;
const {
    SUBSET_REQUIRED_PERMISSION, SUBSET_REQUIRED_FEATURE, SUBSET_DENIED_TO_CLIENTS, RETIRED_SUBSETS, PEOPLE_OPS_SUBSETS, CORE_BAN_SUBSETS,
} = await import('../api/query');
const { CLIENT_DENIED_NAMESPACES } = await import('../api/services');
const { PEOPLE_CASE_GONE, PEOPLE_MEMBER_GONE, BAN_APPEAL_GONE } = await import('../lib/peopleOpsReads');
const { CASE_HANDLE_TTL_MS, sealCaseHandle } = await import('../lib/caseHandle');

const ORG = 'org-1';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const ALL = ['hr:view', 'hr:admin', 'admin:user:ban'];
const member = (permissions: string[] = ALL) => ({ id: 6, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', roleId: 2, permissions, tokensValidFrom: null });
const client = () => ({ id: 5, auth_user_id: 'client-auth', organizationId: ORG, role: 'Client', roleId: 5, permissions: [...ALL, 'hr:case:break_glass'], tokensValidFrom: null });
const CASE_ID = 'aaaaaaaa-0000-4000-8000-000000000001';

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function read(q: Record<string, unknown>) {
    const res = mockRes();
    await query({ method: 'GET', query: { target: 'state', ...q }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

/** The member (id 6) every GOOD read runs as: the three lists' cursors are sealed for them, as the readers send them. */
const SELF = { organizationId: ORG, userId: 6 };
/** Every new read, with a request that is well-formed for it. */
const GOOD: Record<string, Record<string, string>> = {
    people_needs_you: {},
    people_casework: { kind: 'conduct', tier: 'sealed', owner: 'me', state: 'open', q: ' smith ', after: sealCaseHandle(SELF, 'casework-cursor', `o|2026-10-01T00:00:00.123456+00:00|${CASE_ID}|2026-10-02T00:00:00.000Z`) },
    people_case: { id: CASE_ID },
    people_recruitment: { view: 'list', vacancy: CASE_ID, source: 'discord', limit: '50', state: 'held' },
    people_interviews: { scope: 'mine' },
    people_onboarding: {},
    people_my_requests: {},
    people_ops_search: { q: 'smith' },
    people_ops_setup: {},
    member_casework: { id: '20' },
    people_openings: {},
    ban_appeals: { state: 'pending', before: sealCaseHandle(SELF, 'appeals-cursor', '2026-10-01T00:00:00Z|70') },
    ban_appeal: { id: '70' },
    member_platform_ban: { id: '20' },
    owed_removals: {},
};
const SUBSETS = Object.keys(GOOD);

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = member();
    h.hrOn = true;
    h.calls = [];
    h.answer = {};
    h.throwIn = null;
    h.clientRoleId = 5;
});

describe('the maps', () => {
    it('every People Ops read is behind the switch; every one but the openings is denied to Clients', () => {
        expect([...PEOPLE_OPS_SUBSETS, ...CORE_BAN_SUBSETS].sort()).toEqual([...SUBSETS].sort());
        for (const s of PEOPLE_OPS_SUBSETS) {
            expect(SUBSET_REQUIRED_FEATURE[s], s).toBe('hr');
            if (s === 'people_openings') expect(SUBSET_DENIED_TO_CLIENTS, s).not.toContain(s);
            else expect(SUBSET_DENIED_TO_CLIENTS, s).toContain(s);
        }
        expect(CLIENT_DENIED_NAMESPACES).toContain('hr:');
    });

    it('the openings are in no permission map entry and no Client denial: the reader decides', () => {
        expect(SUBSET_REQUIRED_PERMISSION.people_openings).toBeUndefined();
        expect(SUBSET_DENIED_TO_CLIENTS).not.toContain('people_openings');
    });

    it('the core ban reads: admin:user:ban, Client-denied, outside every switch', () => {
        for (const s of CORE_BAN_SUBSETS) {
            expect(SUBSET_REQUIRED_PERMISSION[s], s).toBe('admin:user:ban');
            expect(SUBSET_DENIED_TO_CLIENTS, s).toContain(s);
            expect(SUBSET_REQUIRED_FEATURE[s], s).toBeUndefined();
        }
    });

    it('the v15 HR reads the mounted screens still read stay; the application and interview details retired', () => {
        for (const s of ['hr_application_detail', 'hr_interview_detail']) {
            expect(RETIRED_SUBSETS[s], s).toMatch(/Reload/);
            expect(SUBSET_REQUIRED_PERMISSION[s], s).toBeUndefined();
            expect(SUBSET_REQUIRED_FEATURE[s], s).toBeUndefined();
        }
        for (const s of ['hr', 'hr_job_detail', 'hr_transfer_detail', 'hr_template_detail', 'hr_position_detail']) {
            expect(RETIRED_SUBSETS[s], s).toBeUndefined();
            expect(SUBSET_REQUIRED_PERMISSION[s], s).toBe('hr:view');
            expect(SUBSET_REQUIRED_FEATURE[s], s).toBe('hr');
        }
    });
});

describe('the openings, decided by the reader\'s audience', () => {
    it('a Client reads external openings only, whatever their role drifted into', async () => {
        h.user = client();
        h.answer = { readPeopleOpenings: { audience: 'client', rows: [], meta: null } };
        const res = await read({ subset: 'people_openings' });
        expect(res.statusCode).toBe(200);
        // A Client is measured against nothing: no viewer is passed (their read carries no bar).
        expect(h.calls).toEqual([['readPeopleOpenings', [ORG, 'client', expect.any(Number), undefined]], ['readApplyPolicy', [ORG]]]);
    });
    it('a member holding hr:view reads internal and external', async () => {
        h.user = member(['hr:view']);
        // The viewer measured against each bar is the caller as resolved, never a value the request names.
        await read({ subset: 'people_openings', userId: '99' });
        expect(h.calls).toEqual([['readPeopleOpenings', [ORG, 'member', expect.any(Number), 6]], ['readApplyPolicy', [ORG]]]);
    });
    it('a Client role that cannot be placed fails closed to the narrowest answer: nothing, an hr:view member included', async () => {
        h.clientRoleId = null;
        h.user = member(['hr:view', 'operations:view']);
        h.answer = { readPeopleOpenings: { audience: 'none', rows: [], meta: null } };
        const res = await read({ subset: 'people_openings' });
        expect(res.statusCode).toBe(200);
        expect(h.calls).toEqual([['readPeopleOpenings', [ORG, 'none', expect.any(Number), undefined]]]);
        expect(res.body.peopleOpeningsPolicy).toBeNull();
        // A member holding a staff view permission but not hr:view never gains the Client's external openings.
        h.calls = [];
        h.user = member(['operations:view']);
        await read({ subset: 'people_openings' });
        expect(h.calls).toEqual([['readPeopleOpenings', [ORG, 'none', expect.any(Number), undefined]]]);
    });
    it('anyone else reads nothing', async () => {
        h.user = member([]);
        h.answer = { readPeopleOpenings: { audience: 'none', rows: [], meta: null } };
        const res = await read({ subset: 'people_openings' });
        // Nothing, the policy included.
        expect(h.calls).toEqual([['readPeopleOpenings', [ORG, 'none', expect.any(Number), undefined]]]);
        expect(res.body.peopleOpeningsPolicy).toBeNull();
    });
    it('the answer carries the rows, their meta and the audience', async () => {
        h.answer = { readPeopleOpenings: { audience: 'client', rows: [{ id: 'v1' }], meta: null } };
        h.user = client();
        expect((await read({ subset: 'people_openings' })).body).toEqual({ peopleOpenings: [{ id: 'v1' }], peopleOpeningsMeta: null, peopleOpeningsAudience: 'client', peopleOpeningsPolicy: POLICY });
    });
});

describe('the gates, before any reader runs', () => {
    it('a Client is refused every read but the openings', async () => {
        h.user = client();
        for (const s of SUBSETS.filter((x) => x !== 'people_openings')) {
            const res = await read({ subset: s, ...GOOD[s] });
            expect(res.statusCode, s).toBe(403);
            expect(res.body.message, s).toBe('This area is not available to clients.');
        }
        expect(h.calls).toEqual([]);
    });

    it('a Client role that cannot be placed refuses every Client-denied read to everyone, a staff holder of every permission included', async () => {
        h.clientRoleId = null;
        h.user = member([...ALL, 'operations:view', 'hr:recruiter']);
        for (const s of SUBSETS.filter((x) => x !== 'people_openings')) {
            const res = await read({ subset: s, ...GOOD[s] });
            expect(res.statusCode, s).toBe(403);
            expect(res.body.message, s).toBe('This area is not available to clients.');
        }
        expect(h.calls).toEqual([]);
        // The same member of an org whose Client role is placed reads them.
        h.clientRoleId = 5;
        expect((await read({ subset: 'people_needs_you' })).statusCode).toBe(200);
    });

    it('People Ops switched off refuses every People Ops read; the core ban reads still answer', async () => {
        h.hrOn = false;
        for (const s of PEOPLE_OPS_SUBSETS) {
            const res = await read({ subset: s, ...GOOD[s] });
            expect(res.statusCode, s).toBe(403);
            expect(res.body.message, s).toBe('This module is not enabled for this organization.');
        }
        expect(h.calls).toEqual([]);
        for (const s of CORE_BAN_SUBSETS) expect((await read({ subset: s, ...GOOD[s] })).statusCode, s).toBe(200);
    });

    it('the casework register: hr:recruiter or admin:user:ban, nothing else', async () => {
        h.user = member(['hr:view']);
        expect((await read({ subset: 'people_casework' })).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
        h.user = member(['admin:user:ban']);
        expect((await read({ subset: 'people_casework' })).statusCode).toBe(200);
        h.user = member(['hr:manager']);
        expect((await read({ subset: 'people_casework' })).statusCode).toBe(200);
    });

    it('every interview: hr:recruiter; my interviews: any panellist', async () => {
        h.user = member([]);
        expect((await read({ subset: 'people_interviews', scope: 'all' })).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
        expect((await read({ subset: 'people_interviews' })).statusCode).toBe(200);
        expect(h.calls).toEqual([['readMyInterviewRows', [ORG, { userId: 6, permissions: [] }, { limit: 25, after: null, recusedSeats: true }]]]);
    });

    it('the map-gated reads refuse a member without their permission', async () => {
        h.user = member(['hr:view', 'hr:recruiter']);
        expect((await read({ subset: 'people_ops_setup' })).statusCode).toBe(403);
        h.user = member(['hr:view']);
        for (const s of ['people_recruitment', 'people_onboarding', 'people_ops_search', 'member_casework']) {
            expect((await read({ subset: s, ...GOOD[s] })).statusCode, s).toBe(403);
        }
        h.user = member(['hr:admin']);
        for (const s of CORE_BAN_SUBSETS) expect((await read({ subset: s, ...GOOD[s] })).statusCode, s).toBe(403);
        expect(h.calls).toEqual([]);
    });

    it('a member with the permissions reaches each read, as themselves, in their org', async () => {
        for (const s of SUBSETS) {
            h.calls = [];
            const res = await read({ subset: s, ...GOOD[s] });
            expect(res.statusCode, s).toBe(200);
            // One reader each; people_openings adds the apply form's policy, in the same org.
            expect(h.calls, s).toHaveLength(s === 'people_openings' ? 2 : 1);
            for (const c of h.calls) expect(c[1][0], s).toBe(ORG);
        }
    });
});

describe('every query value is checked first', () => {
    const BAD: Array<[string, Record<string, unknown>]> = [
        ['people_casework', { kind: 'warrant' }], ['people_casework', { tier: 'secret' }], ['people_casework', { owner: '0' }],
        ['people_casework', { owner: 'someone' }], ['people_casework', { state: 'all' }], ['people_casework', { limit: '30' }],
        ['people_casework', { after: `x|2026-10-01T00:00:00Z|${CASE_ID}` }], ['people_casework', { after: '2026-10-01T00:00:00Z' }],
        ['people_casework', { after: `o|2026-10-01T00:00:00Z),or(id.gt.0|${CASE_ID}` }], ['people_casework', { q: 'x'.repeat(81) }],
        ['people_casework', { kind: ['conduct', 'vetting'] }],
        // Action required takes Home's view alone (it turns the Open mark off), never another word or a repeat.
        ['people_needs_you', { view: 'full' }], ['people_needs_you', { view: 'marks' }], ['people_needs_you', { view: ['home', 'home'] }],
        // A repeated `case` is a 400, never the Mine list under a case file's tab.
        ['people_interviews', { case: [CASE_ID, CASE_ID] }],
        ['people_case', {}], ['people_case', { id: '12' }], ['people_case', { id: CASE_ID, before: 'yesterday' }],
        // The Decide facts alone take no other view and no cursor (they ride the log's first page only).
        ['people_case', { id: CASE_ID, view: 'full' }], ['people_case', { id: CASE_ID, view: ['decide', 'decide'] }],
        ['people_case', { id: CASE_ID, view: 'decide', before: `2026-10-01T00:00:00Z|${CASE_ID}` }], ['people_case', { id: '12', view: 'decide' }],
        ['people_onboarding', { id: '7' }], ['people_onboarding', { id: [CASE_ID, CASE_ID] }],
        ['people_recruitment', { view: 'kanban' }], ['people_recruitment', { vacancy: '7' }], ['people_recruitment', { source: 'mars' }],
        ['people_recruitment', { state: 'closed' }], ['people_recruitment', { state: 'declined' }], ['people_recruitment', { state: 'Decided' }],
        ['people_recruitment', { view: 'board', state: 'any' }],
        ['people_interviews', { scope: 'everyone' }], ['people_ops_search', {}], ['people_ops_search', { q: '   ' }],
        ['member_casework', {}], ['member_casework', { id: 'abc' }], ['ban_appeal', { id: '0' }], ['member_platform_ban', { id: '-1' }],
        ['ban_appeals', { state: 'open' }], ['ban_appeals', { before: `2026-10-01T00:00:00Z|${CASE_ID}` }],
        ['people_interviews', { after: `soon|${CASE_ID}` }], ['people_interviews', { scope: 'all', after: '-|7' }], ['people_interviews', { limit: '7' }],
        ['people_onboarding', { after: '2026-10-01T00:00:00Z|7' }], ['people_onboarding', { limit: '1000' }],
        ['member_casework', { id: '20', before: 'yesterday' }], ['member_casework', { id: '20', limit: '30' }],
        // A well-formed RAW cursor on the three sealed lists (wh-handle-2 HIGH): the keyset's (created_at, id) tie-break
        // would answer whether a held id is a withheld row's, so only a cursor the server sealed for this viewer is taken.
        ['people_casework', { after: `o|2026-10-01T00:00:00.123456+00:00|${CASE_ID}` }], ['people_casework', { after: `r|2026-10-01T00:00:00Z|${CASE_ID}` }],
        ['ban_appeals', { before: '2026-10-01T00:00:00Z|70' }], ['people_interviews', { after: `-|${CASE_ID}` }],
        ['people_interviews', { scope: 'all', after: `2026-10-01T00:00:00Z|${CASE_ID}` }],
        // The two lists that drop withheld rows after the read (wh-handle-2 verify HIGH): how many rounds the scan takes,
        // and past its ceiling how many rows it answers, depends on where a withheld row sits, so a raw cursor is refused too.
        ['member_casework', { id: '20', before: `2026-10-01T00:00:00Z|${CASE_ID}` }],
        ['people_recruitment', { view: 'list', before: `2026-10-01T00:00:00Z|${CASE_ID}` }],
        ['people_recruitment', { view: 'board', before: `2026-10-01T00:00:00.123456+00:00|${CASE_ID}` }],
    ];
    it.each(BAD)('%s %j is a 400 and reads nothing', async (subset, q) => {
        const res = await read({ subset, ...q });
        expect(res.statusCode).toBe(400);
        expect(h.calls).toEqual([]);
    });
});

describe('answers', () => {
    it('a record a reader did not find is ONE 404 in its words', async () => {
        h.answer = { readPeopleCase: null, readMemberCasework: null, readBanAppeal: null, readMemberPlatformBan: null };
        const expected: Record<string, string> = {
            people_case: PEOPLE_CASE_GONE, member_casework: PEOPLE_MEMBER_GONE, ban_appeal: BAN_APPEAL_GONE, member_platform_ban: PEOPLE_MEMBER_GONE,
        };
        for (const [s, words] of Object.entries(expected)) {
            const res = await read({ subset: s, ...GOOD[s] });
            expect(res.statusCode, s).toBe(404);
            expect(res.body, s).toEqual({ message: words });
        }
    });

    it('a reader that throws is a 500, never a 200 with nothing', async () => {
        for (const [s, fn] of [['people_needs_you', 'readNeedsYou'], ['people_casework', 'readCaseworkPage'], ['people_case', 'readPeopleCase'], ['ban_appeals', 'readBanAppealsPage']] as const) {
            h.throwIn = fn;
            const res = await read({ subset: s, ...GOOD[s] });
            expect(res.statusCode, s).toBe(500);
            expect(res.body, s).toEqual({ message: 'Database Error' });
        }
    });

    it('the values reach the reader parsed, as the caller', async () => {
        await read({ subset: 'people_casework', ...GOOD.people_casework });
        expect(h.calls[0][1]).toEqual([ORG, { userId: 6, permissions: ALL }, {
            state: 'open', kind: 'conduct', tier: 'sealed', owner: 'me', search: 'smith', limit: 25,
            after: { band: 'o', at: '2026-10-01T00:00:00.123456+00:00', id: CASE_ID, asOf: '2026-10-02T00:00:00.000Z' },
        }]);
        h.calls = [];
        await read({ subset: 'ban_appeals', ...GOOD.ban_appeals });
        expect(h.calls[0][1][2]).toEqual({ state: 'pending', limit: 25, before: { at: '2026-10-01T00:00:00Z', id: '70' } });
        h.calls = [];
        await read({ subset: 'people_my_requests', userId: '99' });
        expect(h.calls[0][1]).toEqual([ORG, 6]);
        // Action required: the page's read asks the transfers' Open mark; Home's (`view=home`) only ever turns it off.
        h.calls = [];
        await read({ subset: 'people_needs_you' });
        expect(h.calls[0][1]).toEqual([ORG, { userId: 6, permissions: ALL }, expect.any(Number), { marks: true }]);
        h.calls = [];
        await read({ subset: 'people_needs_you', view: 'home' });
        expect(h.calls[0][1]).toEqual([ORG, { userId: 6, permissions: ALL }, expect.any(Number), { marks: false }]);
    });

    it('the register rides with its meta and cursor', async () => {
        const meta = { cap: 25, returned: 1, saturated: false, oldestIncludedAt: null };
        h.answer = { readCaseworkPage: { rows: [{ id: 'c' }], meta, next: 'r|t|c' } };
        expect((await read({ subset: 'people_casework' })).body).toEqual({ peopleCasework: [{ id: 'c' }], peopleCaseworkMeta: meta, peopleCaseworkNext: 'r|t|c' });
    });
});

describe('a withheld row\'s handle at the boundary (lib/caseHandle.ts): opened for its viewer, then the reader runs as for an id', () => {
    const ME = { organizationId: ORG, userId: 6 };

    it('people_case: a case handle reaches the reader as its case id; one that does not open is the ONE 404, reading nothing', async () => {
        await read({ subset: 'people_case', id: sealCaseHandle(ME, 'case', CASE_ID) });
        expect(h.calls).toEqual([['readPeopleCase', [ORG, { userId: 6, permissions: ALL }, CASE_ID, null, expect.any(Number), 'handle']]]);
        // The raw id reaches the reader as named by its id (a withheld answer is then the ONE 404 there).
        h.calls = [];
        await read({ subset: 'people_case', id: CASE_ID });
        expect(h.calls).toEqual([['readPeopleCase', [ORG, { userId: 6, permissions: ALL }, CASE_ID, null, expect.any(Number), 'id']]]);
        for (const h2 of [
            sealCaseHandle({ ...ME, userId: 7 }, 'case', CASE_ID),
            sealCaseHandle({ ...ME, organizationId: 'org-2' }, 'case', CASE_ID),
            sealCaseHandle(ME, 'interview', CASE_ID),
            sealCaseHandle(ME, 'case', CASE_ID, Date.now() - CASE_HANDLE_TTL_MS - 1),
            `h1_${'A'.repeat(104)}`,
        ]) {
            h.calls = [];
            const res = await read({ subset: 'people_case', id: h2 });
            expect(res.statusCode).toBe(404);
            expect(res.body).toEqual({ message: PEOPLE_CASE_GONE });
            expect(h.calls).toEqual([]);
        }
    });

    it('a sealed cursor reaches the reader parsed; one that does not open is a 400, never page one', async () => {
        await read({ subset: 'people_casework', after: sealCaseHandle(ME, 'casework-cursor', `r|2026-10-01T00:00:00Z|${CASE_ID}|2026-10-02T00:00:00Z`) });
        expect(h.calls[0][1][2]).toMatchObject({ after: { band: 'r', at: '2026-10-01T00:00:00Z', id: CASE_ID, asOf: '2026-10-02T00:00:00Z' } });
        h.calls = [];
        await read({ subset: 'people_interviews', scope: 'all', after: sealCaseHandle(ME, 'interviews-cursor', `-|${CASE_ID}`) });
        expect(h.calls[0][1][2]).toEqual({ limit: 25, after: { at: null, id: CASE_ID } });
        h.calls = [];
        await read({ subset: 'ban_appeals', before: sealCaseHandle(ME, 'appeals-cursor', '2026-10-01T00:00:00Z|71') });
        expect(h.calls[0][1][2]).toMatchObject({ before: { at: '2026-10-01T00:00:00Z', id: '71' } });
        for (const [subset, q] of [
            ['people_casework', { after: sealCaseHandle({ ...ME, userId: 7 }, 'casework-cursor', `r|2026-10-01T00:00:00Z|${CASE_ID}`) }],
            ['people_casework', { after: sealCaseHandle(ME, 'interviews-cursor', `r|2026-10-01T00:00:00Z|${CASE_ID}`) }],
            ['ban_appeals', { before: sealCaseHandle(ME, 'appeals-cursor', 'not|a cursor') }],
        ] as const) {
            h.calls = [];
            expect((await read({ subset, ...q })).statusCode, subset).toBe(400);
            expect(h.calls).toEqual([]);
        }
    });

    it('ban_appeal: an appeal handle reaches the reader as its id; another viewer\'s is the ONE 404', async () => {
        await read({ subset: 'ban_appeal', id: sealCaseHandle(ME, 'appeal', '71') });
        expect(h.calls).toEqual([['readBanAppeal', [ORG, { userId: 6, permissions: ALL }, 71, 'handle']]]);
        h.calls = [];
        await read({ subset: 'ban_appeal', id: '71' });
        expect(h.calls).toEqual([['readBanAppeal', [ORG, { userId: 6, permissions: ALL }, 71, 'id']]]);
        h.calls = [];
        const res = await read({ subset: 'ban_appeal', id: sealCaseHandle({ ...ME, userId: 7 }, 'appeal', '71') });
        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({ message: BAN_APPEAL_GONE });
        expect(h.calls).toEqual([]);
    });
});

describe("Recruitment's state filter (the List's State facet; the board's ON HOLD outcome)", () => {
    it('state=held reaches the reader as held; no state reads every application', async () => {
        expect((await read({ subset: 'people_recruitment', view: 'list', state: 'held' })).statusCode).toBe(200);
        expect((await read({ subset: 'people_recruitment', view: 'list' })).statusCode).toBe(200);
        const asked = h.calls.filter(([name]) => name === 'readRecruitment').map(([, args]) => (args as unknown[])[2]);
        expect(asked).toEqual([expect.objectContaining({ state: 'held' }), expect.objectContaining({ state: null })]);
    });

    it('open and decided reach the reader as themselves, on either view', async () => {
        for (const view of ['list', 'board']) {
            for (const state of ['open', 'decided']) {
                expect((await read({ subset: 'people_recruitment', view, state })).statusCode, `${view} ${state}`).toBe(200);
            }
        }
        const asked = h.calls.filter(([name]) => name === 'readRecruitment').map(([, args]) => (args as unknown[])[2]);
        expect(asked).toEqual([
            expect.objectContaining({ view: 'list', state: 'open' }), expect.objectContaining({ view: 'list', state: 'decided' }),
            expect.objectContaining({ view: 'board', state: 'open' }), expect.objectContaining({ view: 'board', state: 'decided' }),
        ]);
    });

    it('any other state is a 400 in words, before any read', async () => {
        for (const state of ['declined', 'accepted', 'on_hold', 'all', ' open']) {
            const res = await read({ subset: 'people_recruitment', view: 'list', state });
            expect(res.statusCode, state).toBe(400);
            expect(res.body, state).toEqual({ message: 'Invalid state' });
        }
        expect(h.calls).toEqual([]);
    });
});

// 12-10 fix 2: the screens read only what they show. Recruitment's Accept dialog reads the Decide facts alone, and the case
// file's outcome reads its own track by the id the case read carries (no scan of the open tracks).
describe('the narrow reads: the Decide facts alone, one onboarding track', () => {
    it('people_case?view=decide runs the facts reader alone, as the caller, behind people_case\'s gates', async () => {
        h.answer = { readPeopleCaseDecide: { decide: 'unreadable' } };
        const res = await read({ subset: 'people_case', id: CASE_ID.toUpperCase(), view: 'decide' });
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ peopleCaseDecide: 'unreadable' });
        expect(h.calls).toEqual([['readPeopleCaseDecide', [ORG, { userId: 6, permissions: ALL }, CASE_ID]]]);
    });

    it('a case the reader does not read in full is the ONE 404 in the case\'s words; a handle that does not open reads nothing', async () => {
        h.answer = { readPeopleCaseDecide: null };
        const res = await read({ subset: 'people_case', id: CASE_ID, view: 'decide' });
        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({ message: PEOPLE_CASE_GONE });
        h.calls = [];
        const bad = await read({ subset: 'people_case', id: sealCaseHandle({ organizationId: ORG, userId: 7 }, 'case', CASE_ID), view: 'decide' });
        expect(bad.statusCode).toBe(404);
        expect(h.calls).toEqual([]);
    });

    it('people_case?view=decide is shut where people_case is: People Ops off, a Client by the ROLE ID', async () => {
        h.hrOn = false;
        expect((await read({ subset: 'people_case', id: CASE_ID, view: 'decide' })).statusCode).toBe(403);
        h.hrOn = true;
        h.user = client();
        expect((await read({ subset: 'people_case', id: CASE_ID, view: 'decide' })).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });

    it('people_onboarding?id= runs the one-track reader as the caller; none answers null with no checklist', async () => {
        const res = await read({ subset: 'people_onboarding', id: CASE_ID.toUpperCase() });
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ peopleOnboardingTrack: null, peopleChecklist: [] });
        expect(h.calls).toEqual([['readOnboardingTrack', [ORG, { userId: 6, permissions: ALL }, CASE_ID]]]);
        h.calls = [];
        h.answer = { readOnboardingTrack: { track: { id: CASE_ID }, checklist: [{ id: 1 }] } };
        expect((await read({ subset: 'people_onboarding', id: CASE_ID })).body).toEqual({ peopleOnboardingTrack: { id: CASE_ID }, peopleChecklist: [{ id: 1 }] });
    });

    it('people_onboarding?id= is shut where the list is: a reader without hr:recruiter reads nothing', async () => {
        h.user = member(['hr:view']);
        expect((await read({ subset: 'people_onboarding', id: CASE_ID })).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });
});
