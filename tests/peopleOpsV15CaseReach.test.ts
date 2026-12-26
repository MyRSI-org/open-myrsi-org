/**
 * The v15 HR names kept while their screens are mounted act by id on 028's case table: two remain, the vetting record's
 * read and save (hr:get_application_data, hr:update_application_data; a vetting case's checks, VettingChecks). The v15
 * application file's six (hr:get_application_logs, hr:add_log, hr:update_app_status, hr:assign_recruiter,
 * hr:delete_application, hr:process_job_approval) retired with it: each answers 400 in words, nothing read or written.
 * Through the REAL dispatcher and the REAL lib/db barrel.
 *   - a viewer caseAccess refuses (the subject, a caseworker short of full, a party, a recused reader) gets ONE 404 and
 *     nothing is read, written or broadcast;
 *   - a caseworker who reads a Routine case in full still gets the v15 answers; a plain application (kind application,
 *     Routine) is no exception: its file (the log, internal lines included, and the vetting and interview data) is read and
 *     written only at caseAccess full, so its own applicant and a recused reader get the ONE 404 on every name (fixes4);
 *   - no case's id rides hr_update, whatever its tier (every change is { kind: 'case' }).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({ ctx: null as any, user: null as any, isClient: false }));

vi.mock('../lib/db/common', async (o) => {
    const world = await import('./fixtures/peopleOpsCaseWorld');
    const base = world.mockCommon(await o()) as any;
    return {
        ...base,
        supabase: {
            ...base.supabase,
            // The store does not model the logs' user embed (hinted by its key): drop it so the real reader runs. The embed
            // itself is held by tests/hrApplicationFileLogRead.test.ts.
            from: (t: string) => {
                const b = world.W.db.client.from(t) as any;
                const sel = b.select;
                b.select = (cols?: string, opts?: unknown) => sel(typeof cols === 'string' ? cols.replace(/,\s*user:users(?:![a-z_]+)?\([^)]*\)/, '') : cols, opts);
                return b;
            },
        },
    };
});
vi.mock('../lib/db/notifications', async (o) => ({
    ...(await o() as object),
    ...(await import('./fixtures/peopleOpsCaseWorld')).mockNotifications(),
    createNotification: async () => null,
}));
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (o) => ({
    ...(await o() as object), verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()),
}));
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', async (o) => ({
    ...(await o() as object),
    isClientCaller: async () => h.isClient,
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    getFullOperationDetails: async () => null,
    isGovernmentEnabled: async () => true,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
}));

const { W, ORG, U, CASE, SECRET, resetWorld, rows, writesSoFar } = await import('./fixtures/peopleOpsCaseWorld');
const services = (await import('../api/services')).default;
const { perUserActionLimiter } = await import('../api/services');
const { CASE_WORDS } = await import('../lib/db/hrCases');

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown>) {
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}
const as = (id: number, permissions: string[]) => {
    h.user = { id, auth_user_id: `auth-${id}`, organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null };
    h.isClient = false;
};
const VET = '00000000-0000-4000-8000-000000000077';

/** Every kept by-id name, its payload on a case id, and whether it writes. */
const NAMES: Array<[string, (id: string) => Record<string, unknown>]> = [
    ['hr:get_application_data', (id) => ({ applicationId: id })],
    ['hr:update_application_data', (id) => ({ id, data: { verdict: 'overwritten' } })],
];

/** The v15 application file's six, retired with it, each with the payload its file sent. */
const RETIRED_NAMES: Array<[string, (id: string) => Record<string, unknown>]> = [
    ['hr:get_application_logs', (id) => ({ applicationId: id })],
    ['hr:add_log', (id) => ({ applicationId: id, actionType: 'NOTE', message: 'I was here' })],
    ['hr:update_app_status', (id) => ({ id, status: 'Hired', notes: 'Decision: Approve' })],
    ['hr:assign_recruiter', (id) => ({ id, recruiterId: U.worker })],
    ['hr:delete_application', (id) => ({ id })],
    ['hr:process_job_approval', (id) => ({ applicationId: id })],
];

beforeEach(() => {
    resetWorld();
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    perUserActionLimiter._reset();
    W.db.tables.hr_application_logs.push({
        id: 'log-s', organization_id: ORG, application_id: CASE.sealed, user_id: U.owner, action_type: 'entry',
        message: `SEALED ${SECRET}`, entry_kind: 'note', internal: true, statement_by_user_id: null, named_user_ids: null,
        link_source: null, link_id: null, edited_at: null, created_at: '2026-01-02T00:00:00.000Z',
    });
    W.db.tables.hr_applications.push({
        id: VET, organization_id: ORG, kind: 'vetting', sensitivity: 'restricted', assigned_recruiter_id: null,
        subject_user_id: U.other, linked_user_id: U.other, complainant_user_id: null, complainant_withheld: false,
        outcome: null, ladder_stage: 'requested', court_from_stage: null, ban_id: null, stage_due_at: null,
        vetting_data: { verdict: `VET ${SECRET}` }, created_at: '2026-01-01T00:00:00.000Z',
    });
});

const refusedAlike = async (who: [number, string[]], caseId: string) => {
    for (const [name, payload] of NAMES) {
        as(...who);
        const before = writesSoFar();
        const broadcasts = W.broadcasts.length;
        const res = await dispatch(name, payload(caseId));
        expect(res.statusCode, `${name} by ${who[0]}`).toBe(404);
        expect(res.body, name).toMatchObject({ success: false, message: CASE_WORDS.notFound });
        expect(JSON.stringify(res.body), name).not.toContain(SECRET);
        expect(writesSoFar(), name).toBe(before);
        expect(W.broadcasts.length, name).toBe(broadcasts);
    }
};

describe('a viewer caseAccess refuses is refused by every kept v15 name: ONE 404, nothing done', () => {
    it('the subject (holding hr:manager, so every name passes the map) on their own Routine case', async () => {
        await refusedAlike([U.subject, ['hr:manager']], CASE.routine);
    });
    it('the subject on their own Sealed case', async () => {
        await refusedAlike([U.subject, ['hr:manager']], CASE.sealed);
    });
    it('a caseworker on a Sealed case (withheld) and on a Restricted vetting case (its row only)', async () => {
        await refusedAlike([U.worker, ['hr:manager']], CASE.sealed);
        await refusedAlike([U.worker, ['hr:manager']], VET);
    });
    it('the complainant, a party, on the Sealed case', async () => {
        await refusedAlike([U.complainant, ['hr:manager']], CASE.sealed);
    });
    it('the recused unit lead on the Routine case', async () => {
        await refusedAlike([U.lead, ['hr:manager']], CASE.routine);
    });
    it("a plain application's own applicant (holding hr:manager) and the applicant's recused squad lead", async () => {
        const app = rows('hr_applications', { id: CASE.external })[0];
        app.linked_user_id = U.other;
        await refusedAlike([U.other, ['hr:manager']], CASE.external);
        app.linked_user_id = U.subject;
        await refusedAlike([U.subject, ['hr:manager']], CASE.external);
        await refusedAlike([U.lead, ['hr:manager']], CASE.external);
    });
    it('a refused case answers exactly as a missing one', async () => {
        as(U.worker, ['hr:manager']);
        const sealed = await dispatch('hr:get_application_data', { applicationId: CASE.sealed });
        const missing = await dispatch('hr:get_application_data', { applicationId: '00000000-0000-4000-8000-000000000777' });
        const foreign = await dispatch('hr:get_application_data', { applicationId: CASE.foreign });
        expect([sealed.statusCode, foreign.statusCode]).toEqual([missing.statusCode, missing.statusCode]);
        const words = (b: Record<string, unknown>) => ({ ...b, requestId: undefined });
        expect(words(sealed.body)).toEqual(words(missing.body));
        expect(words(foreign.body)).toEqual(words(missing.body));
    });
});

describe('the v15 application file\'s names are retired with it (2026-12-10)', () => {
    it.each(RETIRED_NAMES)('%s answers 400 in words to the case\'s owner holding everything: nothing read, written or broadcast', async (name, payload) => {
        as(U.owner, ['hr:recruiter', 'hr:manager', 'hr:admin']);
        const before = writesSoFar();
        const broadcasts = W.broadcasts.length;
        const res = await dispatch(name, payload(CASE.sealed));
        expect(res.statusCode, JSON.stringify(res.body)).toBe(400);
        expect(res.body).toMatchObject({ success: false, code: 'RETIRED_ACTION', message: 'People Ops was updated. Reload to see it.' });
        expect(JSON.stringify(res.body)).not.toContain(SECRET);
        expect(writesSoFar()).toBe(before);
        expect(W.broadcasts.length).toBe(broadcasts);
        expect(rows('hr_applications', { id: CASE.sealed })).toHaveLength(1);
    });

    it('a caller with no session is refused before the retired words (authentication first)', async () => {
        h.user = null;
        const res = await dispatch('hr:update_app_status', { id: CASE.routine, status: 'Hired' });
        expect(res.statusCode).toBe(401);
        expect(res.body?.code).not.toBe('RETIRED_ACTION');
    });
});

describe('the names keep answering on the cases their caller may see', () => {
    it("the owner of the Sealed case reads its vetting record; a caseworker reads a Routine case's", async () => {
        as(U.owner, ['hr:manager']);
        const sealed = await dispatch('hr:get_application_data', { applicationId: CASE.sealed });
        expect(sealed.statusCode, JSON.stringify(sealed.body)).toBe(200);
        as(U.worker, ['hr:manager']);
        const routine = await dispatch('hr:get_application_data', { applicationId: CASE.routine });
        expect(routine.statusCode, JSON.stringify(routine.body)).toBe(200);
        expect(JSON.stringify(W.broadcasts)).not.toContain(CASE.routine);
    });
});

describe("a plain application's file (its log, internal lines included, and its vetting data) is read and written only at caseAccess full", () => {
    const INTERNAL = 'Panel: weak on comms, do not progress past interview';
    const VETTING = 'Background: two prior orgs, left one under a cloud';
    const MISSING = '00000000-0000-4000-8000-000000000777';
    const FILE_NAMES: Array<[string, (id: string) => Record<string, unknown>]> = [
        ['hr:get_application_data', (id) => ({ applicationId: id })],
    ];
    beforeEach(() => {
        // A plain application (kind application, Routine) filed by U.subject, whose squad U.lead heads.
        const app = rows('hr_applications', { id: CASE.external })[0];
        app.linked_user_id = U.subject;
        app.vetting_data = { background: VETTING };
        W.db.tables.hr_application_logs.push({
            id: 'log-int', organization_id: ORG, application_id: CASE.external, user_id: U.owner, action_type: 'NOTE',
            message: INTERNAL, entry_kind: 'note', internal: true, statement_by_user_id: null, named_user_ids: null,
            link_source: null, link_id: null, edited_at: null, created_at: '2026-01-02T00:00:00.000Z',
        });
    });
    for (const [label, who] of [['its own applicant, holding hr:recruiter', U.subject], ["the applicant's recused squad lead", U.lead]] as const) {
        for (const [name, payload] of FILE_NAMES) {
            it(`${label}: ${name} is the ONE 404, the same as a missing case; nothing read or written`, async () => {
                as(who, ['hr:recruiter']);
                const missing = await dispatch(name, payload(MISSING));
                const before = writesSoFar();
                const broadcasts = W.broadcasts.length;
                const res = await dispatch(name, payload(CASE.external));
                expect(res.statusCode, JSON.stringify(res.body)).toBe(404);
                expect(JSON.stringify(res.body)).not.toContain(INTERNAL);
                expect(JSON.stringify(res.body)).not.toContain(VETTING);
                expect({ ...res.body, requestId: undefined }).toEqual({ ...missing.body, requestId: undefined });
                expect(writesSoFar()).toBe(before);
                expect(W.broadcasts.length).toBe(broadcasts);
                expect(rows('hr_application_logs', { application_id: CASE.external, user_id: who })).toEqual([]);
            });
        }
    }
    it('a caseworker who reads it in full still reads its vetting data', async () => {
        as(U.worker, ['hr:recruiter']);
        const data = await dispatch('hr:get_application_data', { applicationId: CASE.external });
        expect(data.statusCode).toBe(200);
        expect(JSON.stringify(data.body)).toContain(VETTING);
    });
});

describe('hr:reassign_case gives a case only to a member doing casework', () => {
    const owner = (id: string) => rows('hr_applications', { id })[0].assigned_recruiter_id;
    it('refuses a departed member who still holds casework, in words; no owner written', async () => {
        const { HELD } = await import('./fixtures/peopleOpsCaseWorld');
        HELD[U.departed] = ['hr:recruiter'];
        try {
            as(U.worker, ['hr:manager']);
            const res = await dispatch('hr:reassign_case', { caseId: CASE.routine, toUserId: U.departed });
            expect(res.statusCode, JSON.stringify(res.body)).toBe(409);
            expect(res.body).toMatchObject({ success: false, message: CASE_WORDS.targetNotMember });
            expect(owner(CASE.routine)).toBe(U.owner);
        } finally {
            delete HELD[U.departed];
        }
    });
});

describe('a v15 filing (hr:create_application) writes its owner by the case owner rule, as every other door', () => {
    const file = async (who: number, perms: string[], payload: Record<string, unknown>, rsiHandle?: string) => {
        as(who, perms);
        if (rsiHandle) h.user.rsiHandle = rsiHandle;
        const before = new Set(W.db.tables.hr_applications.map((r) => r.id));
        const res = await dispatch('hr:create_application', { name: 'x', notes: 'n', ...payload });
        const made = W.db.tables.hr_applications.filter((r) => !before.has(r.id));
        return { res, made };
    };

    it("the subject's recused squad lead files a vetting case on them: it opens unowned", async () => {
        const { res, made } = await file(U.lead, ['hr:recruiter'], { rsiHandle: 'handle20', referral: 'SECURITY_VETTING' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(made).toHaveLength(1);
        expect(made[0]).toMatchObject({ subject_user_id: U.subject, assigned_recruiter_id: null });
    });

    it('a recruiter filing on their own handle does not own it; a free recruiter filing on someone else does', async () => {
        const own = await file(U.worker, ['hr:recruiter'], { rsiHandle: `handle${U.worker}`, referral: 'Ad-hoc Interview' });
        expect(own.res.statusCode, JSON.stringify(own.res.body)).toBe(200);
        expect(own.made[0]).toMatchObject({ linked_user_id: U.worker, assigned_recruiter_id: null });
        const free = await file(U.worker, ['hr:recruiter'], { rsiHandle: 'handle20', referral: 'SECURITY_VETTING' });
        expect(free.res.statusCode, JSON.stringify(free.res.body)).toBe(200);
        expect(free.made[0]).toMatchObject({ subject_user_id: U.subject, assigned_recruiter_id: U.worker });
    });

    it('a named owner the rule refuses (a Client, the subject, a non-caseworker) is a 409 in words and nothing is filed', async () => {
        for (const [to, words] of [
            [U.client, CASE_WORDS.targetNotMember], [U.subject, CASE_WORDS.targetRecused], [U.other, CASE_WORDS.notCaseworker],
        ] as const) {
            perUserActionLimiter._reset();
            const { res, made } = await file(U.worker, ['hr:recruiter'], { rsiHandle: 'handle20', referral: 'SECURITY_VETTING', assignedRecruiterId: to });
            expect(res.statusCode, JSON.stringify(res.body)).toBe(409);
            expect(res.body).toMatchObject({ success: false, message: words });
            expect(made).toEqual([]);
        }
    });

    it('a self filer never owns their own filing, nor names its owner', async () => {
        const { res, made } = await file(U.other, [], { rsiHandle: `handle${U.other}`, referral: 'SECURITY_VETTING', assignedRecruiterId: U.worker }, `handle${U.other}`);
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(made).toHaveLength(1);
        expect(made[0]).toMatchObject({ linked_user_id: U.other, assigned_recruiter_id: null });
    });
});
