import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The dispatcher around Intelligence's writes
// =============================================================================
//   - the Client belt: `intel:` (and the retiring `warrant:`) are in CLIENT_DENIED_NAMESPACES, refused by the system
//     Client ROLE ID above the permission gate, whatever a drifted Client role holds; no handler runs;
//   - the module switch gates every `intel:` action, the advisory writers included (they left `warrant:` for this);
//   - the v15 bulletin-author bypass is gone: a delete is intel:manage's alone (an author ENDS their bulletin);
//   - the filer's own acts (edit, withdraw) and the bulletin author's (renew, end) sit on intel:create so the handler can
//     decide; review sits on intel:verify; the advisory writers on warrant:create / warrant:manage.

const h = vi.hoisted(() => ({ ctx: null as any, user: null as any, audits: [] as any[], ran: [] as string[], intelOn: true }));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: any, u: any) => u?.role === 'Client',
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) }, from: () => { throw new Error('the dispatcher read a table'); } },
    getPlatformSettings: async () => ({}),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    hasFeature: async () => h.intelOn,
    isModuleOn: async (_o: string, feature: string) => (feature === 'intel' ? h.intelOn : true),
    getOrgFeatures: async () => ({}),
    isGovernmentEnabled: async () => true,
    getFullOperationDetails: async () => null,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 0, memberLimit: null, graceUntil: null }),
}));
// Every real intel action replaced by a spy of the same name: a gate is proven only if NONE runs.
vi.mock('../api/actions/intel', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../api/actions/intel')>();
    const spied: Record<string, unknown> = {};
    for (const name of Object.keys(actual.intelActions)) spied[name] = async () => { h.ran.push(name); return { ok: true }; };
    return { intelActions: spied };
});

const handler = (await import('../api/services')).default;
const { fullPermissionMap, CLIENT_DENIED_NAMESPACES, OPTIONAL_FEATURE_NAMESPACES, perUserActionLimiter, RETIRED_ACTION_WORDS } = await import('../api/services');
const { PERMISSION_SATISFIED_BY, permissionSatisfied } = await import('../lib/permissionImplications');

const ORG = 'org-1';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const INTEL_ACTIONS = Object.keys(fullPermissionMap).filter((a) => a.startsWith('intel:'));
const EVERY_INTEL_PERM = [...new Set(INTEL_ACTIONS.map((a) => fullPermissionMap[a]))];
const member = (permissions: string[], role = 'Member') => ({ id: 6, auth_user_id: 'member-auth', organizationId: ORG, role, permissions, tokensValidFrom: null });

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
    await handler({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

beforeEach(() => { h.ctx = { ...TENANT }; h.audits = []; h.ran = []; h.intelOn = true; perUserActionLimiter._reset(); });

describe('the Client belt', () => {
    it('vacuity: the actions are there, and both namespaces are on the belt', () => {
        expect(INTEL_ACTIONS.length).toBeGreaterThanOrEqual(44);
        expect(CLIENT_DENIED_NAMESPACES).toEqual(expect.arrayContaining(['intel:', 'warrant:']));
    });

    it('403s every intel: action for a Client whose role holds every permission they sit on; none runs', async () => {
        h.user = member(EVERY_INTEL_PERM, 'Client');
        for (const action of INTEL_ACTIONS) {
            const res = await dispatch(action);
            expect(res.statusCode, action).toBe(403);
            expect(res.body.message, action).toBe('This area is not available to clients.');
        }
        expect(h.ran).toEqual([]);
    });
});

describe('the module switch gates every intel: action, the advisory writers included', () => {
    it('Intelligence off: 403 in words for every one, none runs', async () => {
        expect(OPTIONAL_FEATURE_NAMESPACES['intel:']).toMatchObject({ feature: 'intel' });
        h.intelOn = false;
        h.user = member(EVERY_INTEL_PERM);
        for (const action of INTEL_ACTIONS) {
            const res = await dispatch(action);
            expect(res.statusCode, action).toBe(403);
            expect(res.body.message, action).toBe('Intelligence is not enabled for this organization.');
        }
        expect(h.ran).toEqual([]);
    });
});

describe('the gates', () => {
    it('the bulletin author\'s delete bypass is gone: intel:create alone is refused delete_bulletin, nothing read', async () => {
        h.user = member(['intel:view', 'intel:create']);
        const res = await dispatch('intel:delete_bulletin', { bulletinId: 'aaaaaaaa-0000-4000-8000-000000000001' });
        expect(res.statusCode).toBe(403);
        expect(h.ran).toEqual([]);
    });

    it('a member (intel:create) reaches the acts whose handler decides: file, edit, withdraw, answer, raise, renew, end, seen, take, leave', async () => {
        h.user = member(['intel:view', 'intel:create']);
        const acts = ['intel:file_report', 'intel:log_encounter', 'intel:update_report', 'intel:withdraw_report', 'intel:answer_question', 'intel:create_bulletin', 'intel:renew_bulletin', 'intel:end_bulletin', 'intel:bulletin_seen', 'intel:take_task', 'intel:leave_task'];
        for (const a of acts) expect((await dispatch(a)).statusCode, a).toBe(200);
        expect(h.ran).toEqual(acts);
    });

    it('a member is refused review, override, collection and every officer act at the gate', async () => {
        h.user = member(['intel:view', 'intel:create']);
        for (const a of ['intel:accept_report', 'intel:preview_accept', 'intel:reject_report', 'intel:reopen_report', 'intel:move_report', 'intel:ask_report', 'intel:override_standing', 'intel:clear_override', 'intel:post_task', 'intel:answer_eyes', 'intel:dismiss_eyes', 'intel:delete_report', 'intel:set_source_tier', 'intel:add_feed', 'intel:issue_advisory', 'intel:rescind_advisory']) {
            expect((await dispatch(a)).statusCode, a).toBe(403);
        }
        expect(h.ran).toEqual([]);
    });

    it('admin:access opens nothing in Intelligence', async () => {
        h.user = member(['admin:access']);
        for (const a of INTEL_ACTIONS) {
            perUserActionLimiter._reset();
            expect((await dispatch(a)).statusCode, a).toBe(403);
        }
        expect(h.ran).toEqual([]);
    });

    it('a verifier reaches review; the advisory writers need warrant:create / warrant:manage', async () => {
        h.user = member(['intel:view', 'intel:verify']);
        expect((await dispatch('intel:accept_report')).statusCode).toBe(200);
        expect((await dispatch('intel:issue_advisory')).statusCode).toBe(403);
        h.user = member(['intel:view', 'warrant:create']);
        expect((await dispatch('intel:issue_advisory')).statusCode).toBe(200);
        expect((await dispatch('intel:amend_advisory')).statusCode).toBe(403);
        h.user = member(['intel:verify']);
        expect((await dispatch('intel:move_report')).statusCode).toBe(200);
        expect(h.ran).toEqual(['intel:accept_report', 'intel:issue_advisory', 'intel:move_report']);
    });

    // Is two acts: the accept (intel:verify) and the raise, which is intel:create's alone. Neither intel:verify nor
    // intel:manage implies it, so the raise is refused at the gate, unrun.
    it('a verifier, or a Manage-only role, without intel:create is refused the raise (and renew, end) at the gate', async () => {
        for (const perms of [['intel:view', 'intel:verify'], ['intel:manage']]) {
            h.user = member(perms);
            for (const a of ['intel:create_bulletin', 'intel:renew_bulletin', 'intel:end_bulletin']) {
                perUserActionLimiter._reset();
                const res = await dispatch(a, { title: 'Pirates', body: 'b', severity: 'hostile', durationMinutes: 60 });
                expect(res.statusCode, `${perms.join('+')} ${a}`).toBe(403);
            }
            expect((await dispatch('intel:accept_report')).statusCode, perms.join('+')).toBe(200);
        }
        expect(h.ran).toEqual(['intel:accept_report', 'intel:accept_report']);
    });

    // Manage Intelligence includes Verify Intelligence. A role with intel:manage alone works the queue.
    it('a holder of intel:manage alone reaches every intel:verify act at the gate', async () => {
        const VERIFY_ACTIONS = INTEL_ACTIONS.filter((a) => fullPermissionMap[a] === 'intel:verify');
        expect(VERIFY_ACTIONS).toEqual(expect.arrayContaining(['intel:accept_report', 'intel:reject_report', 'intel:ask_report', 'intel:preview_accept']));
        h.user = member(['intel:manage']);
        for (const a of VERIFY_ACTIONS) {
            perUserActionLimiter._reset();
            expect((await dispatch(a)).statusCode, a).toBe(200);
        }
        expect(h.ran).toEqual(VERIFY_ACTIONS);
    });

    it('a role with neither intel:manage nor intel:verify is refused every intel:verify act; none runs', async () => {
        const VERIFY_ACTIONS = INTEL_ACTIONS.filter((a) => fullPermissionMap[a] === 'intel:verify');
        h.user = member(['intel:view', 'intel:view:clearance', 'intel:create', 'warrant:create', 'warrant:manage']);
        for (const a of VERIFY_ACTIONS) {
            perUserActionLimiter._reset();
            expect((await dispatch(a)).statusCode, a).toBe(403);
        }
        expect(h.ran).toEqual([]);
    });
});

describe('nothing implies intel:manage', () => {
    const MANAGE_ACTIONS = INTEL_ACTIONS.filter((a) => fullPermissionMap[a] === 'intel:manage');

    it('no entry of the ladder satisfies intel:manage, and a holder of every other Intelligence grant does not hold it', () => {
        expect(MANAGE_ACTIONS.length).toBeGreaterThanOrEqual(10);
        expect(PERMISSION_SATISFIED_BY['intel:manage']).toBeUndefined();
        const everyOther = [...new Set(Object.values(fullPermissionMap))].filter((p) => p !== 'intel:manage');
        expect(permissionSatisfied(everyOther, 'intel:manage')).toBe(false);
    });

    it('a verifier is refused every intel:manage action at the gate; none runs', async () => {
        h.user = member(['intel:view', 'intel:create', 'intel:verify', 'intel:view:clearance', 'warrant:create', 'warrant:manage']);
        for (const a of MANAGE_ACTIONS) {
            perUserActionLimiter._reset();
            const res = await dispatch(a, { reportId: 'aaaaaaaa-0000-4000-8000-000000000001' });
            expect(res.statusCode, a).toBe(403);
        }
        expect(h.ran).toEqual([]);
    });
});

describe("intel:deduplicate is retired (v15's dedupe deleted members' encounters and accepted reports)", () => {
    it('400 in words to an intel:manage holder; no handler, no map entry, nothing runs', async () => {
        h.user = member(['intel:view', 'intel:manage']);
        const res = await dispatch('intel:deduplicate');
        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({ code: 'RETIRED_ACTION', message: RETIRED_ACTION_WORDS['intel:deduplicate'] });
        expect(fullPermissionMap['intel:deduplicate']).toBeUndefined();
        expect(h.ran).toEqual([]);
    });
});
