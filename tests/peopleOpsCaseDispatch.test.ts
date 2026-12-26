/**
 * The REAL case writers through the REAL dispatcher, on the case world (tests/fixtures/peopleOpsCaseWorld.ts). What the
 * dispatcher adds is proven end to end here.
 *   - a break-glass holder passes hr:close_case's gate, and that is no widening: on a case not referred to command the
 *     writer answers ONE 404 and writes nothing; on a referred case they decide it;
 *   - the Client belt refuses a case writer to a Client before it runs, whatever the role holds;
 *   - a client-supplied member from another org, or another org's case, is refused and nothing is written;
 *   - the realtime signal is `hr_update { kind: 'case' }`, never an id (a Routine case is withheld from a recused reader).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({ ctx: null as any, user: null as any, isClient: false }));

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', () => ({
    isClientCaller: async () => h.isClient,
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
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

const { W, ORG, U, CASE, HELD, resetWorld, writesSoFar, rows } = await import('./fixtures/peopleOpsCaseWorld');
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
const as = (id: number, permissions: string[] = HELD[id] ?? [], isClient = false) => {
    h.user = { id, auth_user_id: `auth-${id}`, organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null };
    h.isClient = isClient;
};
const theCase = (id: string) => rows('hr_applications', { id })[0];

beforeEach(() => {
    resetWorld();
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    perUserActionLimiter._reset();
});

describe('a break-glass holder decides a referred case, and only a referred case', () => {
    it('on a case not referred: ONE 404 in words, nothing written; once referred: closed by them', async () => {
        as(U.glass, ['hr:case:break_glass']);
        const before = writesSoFar();
        const refused = await dispatch('hr:close_case', { caseId: CASE.routine, reason: 'Handled by command' });
        expect(refused.statusCode).toBe(404);
        expect(refused.body).toMatchObject({ success: false, message: CASE_WORDS.notFound });
        expect(writesSoFar()).toBe(before);

        as(U.owner);
        expect((await dispatch('hr:refer_to_command', { caseId: CASE.routine })).statusCode).toBe(200);
        as(U.glass, ['hr:case:break_glass']);
        const closed = await dispatch('hr:close_case', { caseId: CASE.routine, reason: 'Handled by command' });
        expect(closed.statusCode).toBe(200);
        expect(closed.body).toEqual({ success: true, data: { caseId: CASE.routine } });
        expect(theCase(CASE.routine)).toMatchObject({ outcome: 'closed', decided_by: U.glass });
    });
});

describe('the belt and the org boundary hold on the real writers', () => {
    it('a Client holding casework is refused before the writer: 403, nothing written', async () => {
        as(U.owner, ['hr:recruiter', 'hr:case:break_glass'], true);
        const before = writesSoFar();
        const res = await dispatch('hr:add_entry', { caseId: CASE.routine, kind: 'note', message: 'x', internal: true });
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('This area is not available to clients.');
        expect(writesSoFar()).toBe(before);
    });

    it("another org's member, or another org's case, is refused and nothing is written", async () => {
        as(U.owner);
        const before = writesSoFar();
        const foreignMember = await dispatch('hr:add_to_access', { caseId: CASE.routine, memberId: U.foreign, canWrite: false });
        expect(foreignMember.statusCode).toBe(404);
        expect(foreignMember.body.message).toBe('That is no longer available.');
        expect(W.audits.map((a) => a.event)).toContain('authz.not_found.denied');
        const foreignCase = await dispatch('hr:claim_case', { caseId: CASE.foreign });
        expect(foreignCase.statusCode).toBe(404);
        expect(foreignCase.body.message).toBe(CASE_WORDS.notFound);
        expect(writesSoFar()).toBe(before);
    });
});

describe('break glass and the override take a withheld row\'s handle (opened for its member, then caseAccess as for an id)', () => {
    it('a caseworker holding break glass opens a Sealed case by its handle; another member\'s handle is the ONE 404, writing nothing', async () => {
        const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');
        const holder = { userId: U.worker, permissions: ['hr:recruiter', 'hr:case:break_glass'] };
        const read = await readPeopleCase(ORG, holder, CASE.sealed, null, undefined, 'handle') as { view: string; caseRow: { handle: string } };
        expect(read.view).toBe('withheld');
        as(U.other, ['hr:recruiter', 'hr:case:break_glass']);
        const before = writesSoFar();
        const foreign = await dispatch('hr:break_glass', { caseId: read.caseRow.handle, reason: 'A reason of well over twenty characters' });
        expect(foreign.statusCode).toBe(404);
        expect(foreign.body.message).toBe(CASE_WORDS.notFound);
        expect(writesSoFar()).toBe(before);
        as(U.worker, holder.permissions);
        const own = await dispatch('hr:break_glass', { caseId: read.caseRow.handle, reason: 'A reason of well over twenty characters' });
        expect(own.statusCode).toBe(200);
        expect(rows('hr_case_glass', { case_id: CASE.sealed, actor_id: U.worker })).toHaveLength(1);
        expect((await readPeopleCase(ORG, holder, CASE.sealed))?.view).toBe('full');
    });

    // wh-handle review HIGH 1: the override's answer names the case only when caseAccess, with the override counted, lets
    // the holder read it at row level or more.
    it('the override by handle on a Sealed case the member is not on answers no id: the recusal is lifted, the case stays withheld', async () => {
        const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');
        const lead = { userId: U.lead, permissions: ['hr:recruiter', 'hr:case:override_recusal'] };
        const handleOf = async (id: string) => ((await readPeopleCase(ORG, lead, id, null, undefined, 'handle')) as { view: string; caseRow: { handle: string } });
        const sealed = await handleOf(CASE.sealed);
        expect(sealed.view).toBe('withheld');
        as(U.lead, lead.permissions);
        const res = await dispatch('hr:override_recusal', { caseId: sealed.caseRow.handle, reason: 'Needed for the review' });
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ success: true, data: { caseId: null } });
        expect(JSON.stringify(res.body)).not.toContain(CASE.sealed);
        expect(rows('hr_case_overrides', { case_id: CASE.sealed, user_id: U.lead })).toHaveLength(1);
        expect((await handleOf(CASE.sealed)).view).toBe('withheld');
        // Control: on a Routine case the override lets them read it, so the answer names it.
        const routine = await handleOf(CASE.routine);
        expect(routine.view).toBe('withheld');
        const opened = await dispatch('hr:override_recusal', { caseId: routine.caseRow.handle, reason: 'Needed for the review' });
        expect(opened.body).toEqual({ success: true, data: { caseId: CASE.routine } });
    });

    // wh-handle review HIGH 2: a raw id the member reads withheld is the ONE 404 a missing case gives, in every writer
    // that takes one from a withheld reader; only the handle they were given reaches the act.
    it('by its raw id a case the member reads withheld answers as a missing case, in break glass, the override and claim; nothing written', async () => {
        as(U.worker, ['hr:recruiter', 'hr:case:break_glass', 'hr:case:override_recusal']);
        const MISSING = '00000000-0000-4000-8000-0000000000ff';
        rows('hr_applications', { id: CASE.sealed })[0].assigned_recruiter_id = null;
        const before = writesSoFar();
        for (const [action, extra] of [
            ['hr:break_glass', { reason: 'A reason of well over twenty characters' }],
            ['hr:override_recusal', { reason: 'Needed for the review' }],
            ['hr:claim_case', {}],
        ] as const) {
            const missing = await dispatch(action, { caseId: MISSING, ...extra });
            const raw = await dispatch(action, { caseId: CASE.sealed, ...extra });
            expect(missing.statusCode).toBe(404);
            // The same answer, but for the request's own id.
            const same = (r: { statusCode: number; body: Record<string, unknown> }) => [r.statusCode, { ...r.body, requestId: null }];
            expect(same(raw)).toEqual(same(missing));
            expect(raw.body.message).toBe(CASE_WORDS.notFound);
        }
        expect(writesSoFar()).toBe(before);
        expect(W.audits.map((a) => a.event)).not.toEqual(expect.arrayContaining(['hr.case.break_glass']));
        expect(W.audits.map((a) => a.event)).not.toEqual(expect.arrayContaining(['hr.case.recusal_overridden']));
    });
});

describe('the realtime signal', () => {
    it('hr_update never carries a case id, a Routine case included (its recused readers read it withheld)', async () => {
        as(U.worker);
        expect((await dispatch('hr:claim_case', { caseId: CASE.external })).statusCode).toBe(200);
        as(U.owner);
        expect((await dispatch('hr:add_entry', { caseId: CASE.routine, kind: 'note', message: 'A note', internal: true })).statusCode).toBe(200);
        expect(W.broadcasts.map((b) => [b.event, b.payload])).toEqual([
            ['hr_update', { kind: 'case' }],
            ['hr_update', { kind: 'case' }],
        ]);
    });
});
