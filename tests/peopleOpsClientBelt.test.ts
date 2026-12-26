/**
 * Through the REAL dispatcher.
 *
 *   - `hr:` is Client-denied by the system Client ROLE ID, with ONE exception set, CLIENT_PEOPLE_OPS_ACTIONS. A Client
 *     whose role drifted to hold every hr: permission is still refused every other hr: action, before any handler runs;
 *     it reaches the set's actions exactly as it does today.
 *   - The two old names no mounted screen sends (hr:apply_job, hr:get_my_interviews) answer People Ops' words, 400, with
 *     no map entry and no handler, to anyone.
 *   - Every kept v15 HR action still dispatches.
 *   - The case writers sit on their map permission, take the acting user's RESOLVED permissions (never a client field)
 *     and a target member by `memberId` (the dispatcher forces `userId` to the caller); a break-glass holder passes
 *     hr:close_case alone (a referred case is theirs to decide).
 *
 * Every db function is a spy built from the real module's exports, so a handler that calls one is observed whatever it is
 * named; the case writers (lib/db/hrCases.ts) are spies too. tests/peopleOpsCaseDispatch.test.ts runs the real writers.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    isClient: false,
    calls: [] as Array<[string, unknown[]]>,
}));

const spyAll = (actual: Record<string, unknown>, tag: string) => Object.fromEntries(Object.entries(actual).map(([k, v]) => [
    k, typeof v === 'function' ? async (...args: unknown[]) => { h.calls.push([`${tag}.${k}`, args]); return { ok: true }; } : v,
]));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db/hrCases', async (importOriginal) => spyAll(await importOriginal<Record<string, unknown>>(), 'cases'));
// hr:request_transfer routes onto the transfer writers (tests/transferLeadStages runs them).
vi.mock('../lib/db/transfers', async (importOriginal) => spyAll(await importOriginal<Record<string, unknown>>(), 'transfers'));
// Recruitment's writers and the applicant's own read (tests/hrRecruitment*.test.ts run them).
vi.mock('../lib/db/hrRecruitment', async (importOriginal) => spyAll(await importOriginal<Record<string, unknown>>(), 'recruitment'));
// The interview gate and writers, onboarding, the console setup (their own tests run them).
vi.mock('../lib/db/hrInterviews', async (importOriginal) => spyAll(await importOriginal<Record<string, unknown>>(), 'interviews'));
vi.mock('../lib/db/hrOnboarding', async (importOriginal) => spyAll(await importOriginal<Record<string, unknown>>(), 'onboarding'));
vi.mock('../lib/db/peopleOpsSetup', async (importOriginal) => spyAll(await importOriginal<Record<string, unknown>>(), 'setup'));
vi.mock('../lib/db', async (importOriginal) => ({
    ...spyAll(await importOriginal<Record<string, unknown>>(), 'db'),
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

const services = (await import('../api/services')).default;
const {
    actions, fullPermissionMap, perUserActionLimiter, CLIENT_DENIED_NAMESPACES, CLIENT_PEOPLE_OPS_ACTIONS,
    CASE_REFERRAL_DECISION_ACTIONS, RETIRED_ACTION_WORDS, PEOPLE_OPS_RETIRED_WORDS,
} = await import('../api/services');
const { hrActions } = await import('../api/actions/hr');

const ORG = 'org-1';
const CASE_ID = '00000000-0000-4000-8000-000000000001';
const ALL_HR = ['hr:view', 'hr:recruiter', 'hr:manager', 'hr:admin', 'hr:manage:positions', 'hr:case:break_glass', 'hr:case:override_recusal'];

/** The case writers part 1 built, and the permission each sits on at the dispatcher. */
const CASE_ACTIONS: ReadonlyArray<[string, string, string]> = [
    ['hr:claim_case', 'hr:recruiter', 'claimCase'],
    ['hr:open_case', 'hr:recruiter', 'openCase'],
    ['hr:add_entry', 'hr:recruiter', 'addCaseEntry'],
    ['hr:edit_entry', 'hr:recruiter', 'editCaseEntry'],
    ['hr:raise_sensitivity', 'hr:recruiter', 'raiseCaseSensitivity'],
    ['hr:add_to_access', 'hr:recruiter', 'addToCaseAccess'],
    ['hr:ask_response', 'hr:recruiter', 'askCaseResponse'],
    ['hr:chase', 'hr:recruiter', 'chaseCaseResponse'],
    ['hr:extend_due', 'hr:recruiter', 'extendCaseDue'],
    ['hr:move_case_stage', 'hr:recruiter', 'moveCaseStage'],
    ['hr:proceed_without', 'hr:recruiter', 'proceedWithoutResponse'],
    ['hr:refer_to_command', 'hr:recruiter', 'referToCommand'],
    ['hr:close_case', 'hr:recruiter', 'closeCase'],
    ['hr:reassign_case', 'hr:manager', 'reassignCase'],
    ['hr:break_glass', 'hr:case:break_glass', 'breakGlass'],
    ['hr:override_recusal', 'hr:case:override_recusal', 'overrideRecusal'],
    ['hr:respond_to_case', 'user:manage:self', 'respondToCase'],
];

/** The v15 HR actions the mounted v15 screens still send. */
const KEPT_V15 = [
    'hr:get_eligible_officers', 'hr:create_application', 'hr:update_application_data',
    'hr:create_interview', 'hr:update_interview',
    'hr:update_interview_interviewer', 'hr:delete_interview', 'hr:reopen_interview', 'hr:create_job',
    'hr:update_job', 'hr:update_job_status', 'hr:delete_job', 'hr:my_application', 'hr:request_transfer',
    'hr:create_template', 'hr:update_template', 'hr:delete_template',
    'hr:get_application_data',
] as const;
/** The v15 application file's six went with it (the case file does each). */
const RETIRED = [
    'hr:apply_job', 'hr:get_my_interviews', 'user:submit_application', 'user:apply_job', 'hr:save_interview',
    'hr:update_app_status', 'hr:delete_application', 'hr:assign_recruiter', 'hr:add_log', 'hr:get_application_logs', 'hr:process_job_approval',
    // 16.0.9: replaced by the lead stages, the console's positions and the protocol reads.
    'hr:process_transfer', 'hr:get_template_details', 'hr:create_position', 'hr:update_position', 'hr:delete_position',
] as const;

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown> = {}) {
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}
const as = (permissions: string[], isClient = false) => {
    h.user = { ...h.user, permissions };
    h.isClient = isClient;
};
const ran = () => h.calls.map(([n]) => n);

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    h.user = { id: 6, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', permissions: [], tokensValidFrom: null };
    h.isClient = false;
    h.calls = [];
    perUserActionLimiter._reset();
});

describe('the Client belt', () => {
    const hrRegistered = Object.keys(actions).filter((a) => a.startsWith('hr:'));
    const deniedToClient = hrRegistered.filter((a) => !CLIENT_PEOPLE_OPS_ACTIONS.has(a));

    it('hr: is a Client-denied namespace with exactly one exception set, each a registered user:manage:self action', () => {
        expect(CLIENT_DENIED_NAMESPACES).toContain('hr:');
        // The plan's three (hr:apply and hr:withdraw_request joined); the v15 pair left with their screens.
        expect([...CLIENT_PEOPLE_OPS_ACTIONS].sort()).toEqual(['hr:apply', 'hr:my_application', 'hr:withdraw_request']);
        for (const a of CLIENT_PEOPLE_OPS_ACTIONS) {
            expect(typeof actions[a], a).toBe('function');
            expect(fullPermissionMap[a], a).toBe('user:manage:self');
        }
        // Vacuity: the belt has a real population to refuse.
        expect(deniedToClient.length).toBeGreaterThan(40);
    });

    it('a Client whose role holds every hr: permission is refused every other hr: action, and no handler runs', async () => {
        as(ALL_HR, true);
        for (const action of deniedToClient) {
            const res = await dispatch(action, { caseId: CASE_ID, id: CASE_ID, reason: 'A reason long enough to pass.' });
            expect(res.statusCode, action).toBe(403);
            expect(res.body.message, action).toBe('This area is not available to clients.');
        }
        expect(ran()).toEqual([]);
    });

    it('a Client reaches each action in the set, as it does today', async () => {
        as([], true);
        for (const action of CLIENT_PEOPLE_OPS_ACTIONS) {
            h.calls = [];
            const res = await dispatch(action, { rsiHandle: 'h', name: 'n', targetUnitId: 1, reason: 'r' });
            expect(res.statusCode, action).toBe(200);
            expect(ran(), action).toHaveLength(1);
        }
    });

    it('the belt keys on the Client role, not on hr: (a member is not refused by it)', async () => {
        as(['hr:recruiter']);
        const res = await dispatch('hr:claim_case', { caseId: CASE_ID });
        expect(res.statusCode).toBe(200);
        expect(ran()).toEqual(['cases.claimCase']);
    });
});

describe('the retired People Ops names answer in words', () => {
    it.each(RETIRED)('%s: no map entry, no handler; 400 in People Ops words to a member holding everything and to a Client', async (action) => {
        expect(fullPermissionMap[action]).toBeUndefined();
        expect(Object.hasOwn(hrActions, action)).toBe(false);
        expect(Object.hasOwn(actions, action)).toBe(false);
        expect(RETIRED_ACTION_WORDS[action]).toBe(PEOPLE_OPS_RETIRED_WORDS);
        for (const client of [false, true]) {
            as(ALL_HR, client);
            const res = await dispatch(action, { jobId: 'j', statement: 's' });
            expect(res.statusCode).toBe(400);
            expect(res.body).toMatchObject({ success: false, code: 'RETIRED_ACTION', message: 'People Ops was updated. Reload to see it.' });
        }
        expect(ran()).toEqual([]);
    });
});

describe('every kept v15 HR action still dispatches', () => {
    it.each(KEPT_V15)('%s reaches its handler for a member holding its permission', async (action) => {
        expect(typeof actions[action], action).toBe('function');
        as(ALL_HR);
        const res = await dispatch(action, {
            id: CASE_ID, applicationId: CASE_ID, interviewId: CASE_ID, jobId: CASE_ID, scope: 'officers', status: 'Pending',
            data: {}, results: {}, updates: {}, title: 't', department: 'd', name: 'n', rsiHandle: 'h', message: 'm',
            actionType: 'note', recruiterId: 7, newInterviewerId: 7, targetUnitId: 1, reason: 'r', statement: 's',
        });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        // The by-id names on the case table pass the case gate first (tests/peopleOpsV15CaseReach.test.ts), then their handler.
        const calls = ran();
        if (CASE_REACH_GATED.has(action)) expect(calls[0], action).toBe('cases.legacyCaseReach');
        // The interview names pass the interview gate (caseAccess on the interview's case) first.
        if (INTERVIEW_GATED.has(action)) expect(calls[0], action).toMatch(/^interviews.authorizeInterview(Schedule)?$/);
        const gates = new Set(['cases.legacyCaseReach']);
        expect(calls.filter((n) => !gates.has(n) && !n.startsWith('interviews.authorizeInterview')), action).toHaveLength(1);
    });
});

const INTERVIEW_GATED = new Set([
    'hr:create_interview', 'hr:update_interview', 'hr:update_interview_interviewer', 'hr:delete_interview', 'hr:save_interview', 'hr:reopen_interview',
]);

const CASE_REACH_GATED = new Set(['hr:get_application_data', 'hr:update_application_data']);

describe('the case writers at the dispatcher', () => {
    it.each(CASE_ACTIONS)('%s sits on %s and reaches %s', async (action, perm, writer) => {
        expect(fullPermissionMap[action]).toBe(perm);
        as(perm === 'user:manage:self' ? [] : [perm]);
        const res = await dispatch(action, { caseId: CASE_ID });
        expect(res.statusCode).toBe(200);
        expect(ran()).toEqual([`cases.${writer}`]);
    });

    /** Everything short of the permission (and of every rung or alternative that satisfies it). */
    const SHORT_OF: Record<string, string[]> = {
        'hr:recruiter': ['hr:view', 'hr:manage:positions', 'hr:case:override_recusal'],
        'hr:manager': ['hr:view', 'hr:recruiter', 'hr:manage:positions', 'hr:case:break_glass', 'hr:case:override_recusal'],
        'hr:case:break_glass': ['hr:view', 'hr:admin', 'hr:case:override_recusal'],
        'hr:case:override_recusal': ['hr:view', 'hr:admin', 'hr:case:break_glass'],
    };
    it.each(CASE_ACTIONS.filter(([, perm]) => perm !== 'user:manage:self'))('%s: a member without %s is refused, no writer runs', async (action, perm) => {
        as(SHORT_OF[perm]);
        const res = await dispatch(action, { caseId: CASE_ID });
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('Insufficient permissions');
        expect(ran()).toEqual([]);
    });

    it('hr:open_vetting sits on hr:recruiter; a member short of it is refused before any writer runs', async () => {
        expect(fullPermissionMap['hr:open_vetting']).toBe('hr:recruiter');
        as(SHORT_OF['hr:recruiter']);
        const res = await dispatch('hr:open_vetting', { subjectUserId: 12, levelId: 3, reason: 'Why.' });
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('Insufficient permissions');
        expect(ran()).toEqual([]);
    });

    it('a break-glass holder passes hr:close_case alone; every other casework action still refuses them', async () => {
        expect(CASE_REFERRAL_DECISION_ACTIONS).toEqual(['hr:close_case']);
        as(['hr:case:break_glass']);
        const close = await dispatch('hr:close_case', { caseId: CASE_ID, reason: 'Handled by command' });
        expect(close.statusCode).toBe(200);
        expect(ran()).toEqual(['cases.closeCase']);
        h.calls = [];
        for (const [action, perm] of CASE_ACTIONS) {
            if (action === 'hr:close_case' || perm === 'hr:case:break_glass' || perm === 'user:manage:self') continue;
            const res = await dispatch(action, { caseId: CASE_ID });
            expect(res.statusCode, action).toBe(403);
        }
        expect(ran()).toEqual([]);
    });

    it("the writer gets the server's acting user and permissions, and the target by memberId (never the forced userId)", async () => {
        as(['hr:recruiter']);
        const res = await dispatch('hr:add_to_access', {
            caseId: CASE_ID, memberId: 12, userId: 77, canWrite: true, reason: 'Needed', permissions: ['hr:admin', 'hr:case:break_glass'],
        });
        expect(res.statusCode).toBe(200);
        const [[name, args]] = h.calls;
        expect(name).toBe('cases.addToCaseAccess');
        expect(args).toEqual([ORG, CASE_ID, { userId: 6, permissions: ['hr:recruiter'] }, { userId: 12, canWrite: true, reason: 'Needed' }]);
    });

    it('open, reassign and the response pass their own fields through, the org and actor from the server', async () => {
        as(['hr:manager']);
        await dispatch('hr:open_case', {
            organizationId: 'org-evil', kind: 'conduct', subjectUserId: 20, complainantUserId: 21, complainantWithheld: true, tier: 'restricted', statement: 'S',
        });
        await dispatch('hr:reassign_case', { caseId: CASE_ID, toUserId: 11 });
        await dispatch('hr:respond_to_case', { caseId: CASE_ID, message: 'My answer' });
        const actor = { userId: 6, permissions: ['hr:manager'] };
        expect(h.calls).toEqual([
            ['cases.openCase', [ORG, actor, { kind: 'conduct', subjectUserId: 20, complainantUserId: 21, complainantWithheld: true, tier: 'restricted', statement: 'S' }]],
            ['cases.reassignCase', [ORG, CASE_ID, actor, 11]],
            ['cases.respondToCase', [ORG, CASE_ID, actor, 'My answer']],
        ]);
    });
});
