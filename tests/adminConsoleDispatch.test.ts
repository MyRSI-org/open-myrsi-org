import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The admin console's actions, end to end through the REAL dispatcher (api/services.ts).
//
//   - every console action, and the two resets, sits on its own permission: without it, 403 and the writer never runs;
//   - a Client is refused every one BY THE SYSTEM CLIENT ROLE ID, above the permission gate, whatever its role holds
//     (CLIENT_DENIED_ACTIONS), with one `authz.client_namespace.denied` line each;
//   - the writer gets NAMED fields: the org and the caller are the server's, a forged org / caller / column in the
//     payload never reaches it;
//   - a malformed field is a 400 with the writer's words and no audit line; a foreign id reaches the writer, whose
//     SecurityDenial is audited.
//   - positions work with the HR module OFF, and the retired prune is gone.
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    modules: {} as Record<string, boolean>,
    audits: [] as any[],
    calls: [] as Array<[string, unknown[]]>,
    throwFrom: null as null | { name: string; error: Error },
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', async () => {
    const structure = await import('../lib/db/structure');
    const spy = (name: string, result: unknown) => async (...args: unknown[]) => {
        h.calls.push([name, args]);
        if (h.throwFrom?.name === name) throw h.throwFrom.error;
        return result;
    };
    return {
        // The harness's stand-in for the system Client ROLE ID check.
        isClientCaller: async (_o: any, u: any) => u?.role === 'Client',
        supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getUserById: async () => h.user,
        resolveActingUser: async (u: any) => u,
        getUserByAuthId: async () => h.user,
        findActiveBan: async () => null,
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        getFullOperationDetails: async () => null,
        isGovernmentEnabled: async () => false,
        isModuleOn: async (_oid: string, key: string) => h.modules[key] !== false,
        getOrgFeatures: async () => ({}),
        // the words the handlers share with the writers
        UNIT_NOT_IN_ORG: structure.UNIT_NOT_IN_ORG,
        RANK_NOT_IN_ORG: structure.RANK_NOT_IN_ORG,
        POSITION_NOT_IN_ORG: structure.POSITION_NOT_IN_ORG,
        STRUCTURE_REORDER_MAX: structure.STRUCTURE_REORDER_MAX,
        RANKS_NOUN: structure.RANKS_NOUN,
        UNITS_NOUN: structure.UNITS_NOUN,
        // the writers, as spies
        createPosition: spy('createPosition', { id: 99 }),
        updatePosition: spy('updatePosition', { id: 61 }),
        deletePositionChecked: spy('deletePositionChecked', undefined),
        previewPositionRequirements: spy('previewPositionRequirements', { positionId: 61 }),
        reorderRanks: spy('reorderRanks', { count: 3 }),
        reorderUnits: spy('reorderUnits', { count: 2 }),
        previewPurge: spy('previewPurge', { count: 1 }),
        runPurge: spy('runPurge', { confirmed: 1, deleted: 1 }),
        answerSetupDecision: spy('answerSetupDecision', { answered: true }),
        keepPositionAdvertising: spy('keepPositionAdvertising', { answered: true }),
        // a People Ops writer, for the contrast with the module switch
        createInterviewTemplate: spy('createInterviewTemplate', { id: 98 }),
    };
});

const services = (await import('../api/services')).default;
const { fullPermissionMap, CLIENT_DENIED_ACTIONS, perUserActionLimiter } = await import('../api/services');
const { CONSOLE_ACTION_NAMES } = await import('../api/actions/console');
const { DISPATCHER_DEFAULT_PERMS, MEMBER_DEFAULT_PERMS } = await import('../lib/db/seeder');
const { CLIENT_DEFAULT_PERMS } = await import('../lib/clientRolePermissions');
const { permissionSatisfied } = await import('../lib/permissionImplications');
const { SecurityDenial } = await import('../lib/errors');

const ORG = 'org-1';
const OTHER = 'org-2';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const member = (permissions: string[]) => ({ id: 6, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null });
const client = (permissions: string[]) => ({ id: 5, auth_user_id: 'client-auth', organizationId: ORG, role: 'Client', permissions, tokensValidFrom: null });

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

/** Each action, its permission, a well-formed payload, and the writer it reaches. */
const CASES: ReadonlyArray<readonly [string, string, Record<string, unknown>, string]> = [
    ['admin:create_position', 'hr:manage:positions', { name: 'Medic', unitId: 33, minRankId: 22, requirements: [{ kind: 'tenure_days', days: 30 }] }, 'createPosition'],
    ['admin:update_position', 'hr:manage:positions', { positionId: 61, name: 'Medic' }, 'updatePosition'],
    ['admin:delete_position', 'hr:manage:positions', { positionId: 61 }, 'deletePositionChecked'],
    ['admin:preview_position_requirements', 'hr:manage:positions', { positionId: 61, proposed: { minRankId: 21 } }, 'previewPositionRequirements'],
    ['admin:reorder_ranks', 'admin:config:ranks', { ids: [23, 21, 22] }, 'reorderRanks'],
    ['admin:reorder_units', 'admin:config:units', { ids: [33, 32], parentId: 31 }, 'reorderUnits'],
    ['admin:data_purge_preview', 'admin:data:purge', { target: 'requests', olderThanDays: 90 }, 'previewPurge'],
    ['admin:data_purge', 'admin:data:purge', { target: 'requests', olderThanDays: 90, phrase: 'PURGE 1 REQUESTS' }, 'runPurge'],
    ['admin:answer_setup', 'admin:config:features', { key: 'console.purge_holders' }, 'answerSetupDecision'],
    ['admin:keep_advertising', 'hr:manage:positions', {}, 'keepPositionAdvertising'],
];

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = member([]);
    h.modules = {};
    h.audits = [];
    h.calls = [];
    h.throwFrom = null;
    perUserActionLimiter._reset();
});

describe('the map', () => {
    it('names every console action with the permission the plan gives it, and the list is exactly the console\'s', () => {
        const consoleCases = CASES.filter(([a]) => CONSOLE_ACTION_NAMES.includes(a));
        expect(consoleCases.map(([a]) => a).sort()).toEqual([...CONSOLE_ACTION_NAMES].sort());
        for (const [action, permission] of CASES) expect(fullPermissionMap[action], action).toBe(permission);
    });

    it('no seeded Client or Member default reaches any of them; a seeded Dispatcher only the positions (its seeded "Manage Job Roles")', () => {
        for (const perms of [CLIENT_DEFAULT_PERMS, MEMBER_DEFAULT_PERMS]) {
            for (const [action] of CASES) expect(permissionSatisfied(perms, fullPermissionMap[action]), action).toBe(false);
        }
        const dispatcherReaches = CASES.filter(([action]) => permissionSatisfied(DISPATCHER_DEFAULT_PERMS, fullPermissionMap[action])).map(([a]) => a);
        expect(dispatcherReaches).toEqual(['admin:create_position', 'admin:update_position', 'admin:delete_position', 'admin:preview_position_requirements', 'admin:keep_advertising']);
    });

    it('the retired prune has no entry and no handler', async () => {
        expect(fullPermissionMap['admin:db:prune']).toBeUndefined();
        h.user = member(['admin:config:roles', 'admin:data:purge', 'admin:access']);
        const res = await dispatch('admin:db:prune', { retentionDays: 0, targets: ['requests'] });
        expect(res.statusCode).toBe(400);
        expect(res.body.message).toBe('Invalid action');
        expect(h.calls).toEqual([]);
    });
});

describe('the permission gate', () => {
    it.each(CASES)('%s: 403 without %s, and the writer never runs', async (action, permission, payload) => {
        // every OTHER console permission, so only the action's own is missing
        const others = [...new Set(CASES.map(([, p]) => p))].filter((p) => p !== permission);
        h.user = member([...others, 'admin:access']);
        const res = await dispatch(action, payload);
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('Insufficient permissions');
        expect(h.calls).toEqual([]);
        expect(h.audits).toEqual([expect.objectContaining({ event: 'authz.permission_denied', action, requiredPerm: permission })]);
    });

    it.each(CASES)('%s: 200 with %s, the writer runs once', async (action, permission, payload, writer) => {
        h.user = member([permission]);
        const res = await dispatch(action, payload);
        expect(res.statusCode).toBe(200);
        expect(h.calls.map(([n]) => n)).toEqual([writer]);
    });
});

describe('the Client belt — the system Client ROLE ID, whatever the role holds', () => {
    it('a Client holding every console permission is refused every action, one audit line each, no writer', async () => {
        h.user = client([...new Set(CASES.map(([, p]) => p)), 'admin:access']);
        for (const [action, , payload] of CASES) {
            const res = await dispatch(action, payload);
            expect(res.statusCode, action).toBe(403);
            expect(res.body.message, action).toBe('This area is not available to clients.');
        }
        expect(h.calls).toEqual([]);
        const denials = h.audits.filter((a) => a.event === 'authz.client_namespace.denied');
        expect(denials.map((a) => a.action)).toEqual(CASES.map(([a]) => a));
        for (const a of denials) expect(a).toMatchObject({ outcome: 'denied', actorUserId: 5, organizationId: ORG });
    });

    it('every case is in CLIENT_DENIED_ACTIONS (the belt is by name)', () => {
        for (const [action] of CASES) expect(CLIENT_DENIED_ACTIONS.has(action), action).toBe(true);
    });
});

describe('named fields — the org and the caller are the server\'s', () => {
    const forged = { organizationId: OTHER, organization_id: OTHER, userId: 999, user: { id: 999, permissions: ['*'] }, sort_order: 1, deleted_at: null };

    it('create / update position: exactly the six fields, the tenant org', async () => {
        h.user = member(['hr:manage:positions']);
        await dispatch('admin:create_position', { ...forged, name: 'Medic', description: 'd', icon: 'i', unitId: 33, minRankId: null, requirements: [] });
        await dispatch('admin:update_position', { ...forged, positionId: 61, name: 'Medic' });
        expect(h.calls).toEqual([
            ['createPosition', [ORG, { name: 'Medic', description: 'd', icon: 'i', unitId: 33, minRankId: null, requirements: [] }]],
            ['updatePosition', [ORG, 61, { name: 'Medic', description: undefined, icon: undefined, unitId: undefined, minRankId: undefined, requirements: undefined }]],
        ]);
    });

    it('the purge: the tenant org and the authenticated caller, never the payload\'s', async () => {
        h.user = member(['admin:data:purge']);
        await dispatch('admin:data_purge', { ...forged, target: 'requests', olderThanDays: 90, phrase: 'PURGE 1 REQUESTS' });
        expect(h.calls).toEqual([
            // The runner the advisories are judged against is the authenticated member too (id 6, no forged '*').
            ['runPurge', [ORG, 6, 'requests', 90, 'PURGE 1 REQUESTS', expect.any(Number), expect.objectContaining({ id: 6, level: 0, held: [], bypass: false })]],
        ]);
    });

    it('the set-up answer: the caller\'s own resolved permissions, never the payload\'s', async () => {
        h.user = member(['admin:config:features']);
        await dispatch('admin:answer_setup', { ...forged, key: 'roles.emergency_senders' });
        expect(h.calls).toEqual([['answerSetupDecision', [ORG, { id: 6, permissions: ['admin:config:features'] }, 'roles.emergency_senders']]]);
    });

    it('the reorders: the ids, the order they were made from and the parent, nothing else', async () => {
        h.user = member(['admin:config:ranks', 'admin:config:units']);
        await dispatch('admin:reorder_ranks', { ...forged, ids: [23, 21, 22], parentId: 5 });
        await dispatch('admin:reorder_units', { ...forged, ids: [33, 32], parentId: 31 });
        // An older page sends no `baseIds`: nothing is compared.
        expect(h.calls).toEqual([['reorderRanks', [ORG, [23, 21, 22], undefined]], ['reorderUnits', [ORG, [33, 32], 31, undefined]]]);
        h.calls.length = 0;
        await dispatch('admin:reorder_ranks', { ...forged, ids: [23, 21, 22], baseIds: [21, 22, 23] });
        await dispatch('admin:reorder_units', { ...forged, ids: [33, 32], baseIds: [32, 33], parentId: 31 });
        expect(h.calls).toEqual([['reorderRanks', [ORG, [23, 21, 22], [21, 22, 23]]], ['reorderUnits', [ORG, [33, 32], 31, [32, 33]]]]);
    });
});

describe('a malformed field is 400 with the writer\'s words, and no audit line', () => {
    const BAD: ReadonlyArray<readonly [string, string, Record<string, unknown>, string]> = [
        ['admin:create_position', 'hr:manage:positions', { name: 'X', unitId: '33' }, 'That unit is not in this organization.'],
        ['admin:create_position', 'hr:manage:positions', { name: 'X', minRankId: 0 }, 'That rank is not in this organization.'],
        ['admin:create_position', 'hr:manage:positions', { name: 'X', requirements: [{ kind: 'tenure_days', days: 0 }] }, 'Time in the org is 1 to 3650 days.'],
        ['admin:update_position', 'hr:manage:positions', { positionId: '61', name: 'X' }, 'That position is not in this organization.'],
        ['admin:delete_position', 'hr:manage:positions', {}, 'That position is not in this organization.'],
        ['admin:preview_position_requirements', 'hr:manage:positions', { positionId: 61, proposed: { unitId: -1 } }, 'That unit is not in this organization.'],
        ['admin:reorder_ranks', 'admin:config:ranks', { ids: [21, 21] }, 'The new order names a rank twice.'],
        ['admin:reorder_units', 'admin:config:units', { ids: [32], parentId: 'top' }, 'That unit is not in this organization.'],
        ...[null, [], 'all', { 0: 21 }, ['21'], [21, 21], [21.5], [-1], [2 ** 60], [Number.NaN], [[21]], Array.from({ length: 501 }, (_, i) => i + 1)].flatMap((baseIds) => [
            ['admin:reorder_ranks', 'admin:config:ranks', { ids: [21], baseIds }, 'The order of ranks this move was made from is not one. Reload and try again.'],
            ['admin:reorder_units', 'admin:config:units', { ids: [32], baseIds }, 'The order of units this move was made from is not one. Reload and try again.'],
        ] as const),
        ['admin:data_purge_preview', 'admin:data:purge', { target: 'users', olderThanDays: 90 }, 'Select what to delete.'],
        ['admin:data_purge', 'admin:data:purge', { target: 'requests', olderThanDays: 0, phrase: 'PURGE 9 REQUESTS' }, 'Select an age: 30, 90, 180, 365 or 730 days.'],
        ['admin:answer_setup', 'admin:config:features', { key: 'Bad Key' }, 'That is not on the set-up list.'],
    ];
    it.each(BAD)('%s %j', async (action, permission, payload, words) => {
        h.user = member([permission]);
        const res = await dispatch(action, payload);
        expect(res.statusCode).toBe(400);
        expect(res.body.message).toBe(words);
        expect(h.calls).toEqual([]);
        expect(h.audits).toEqual([]);
    });

    it('a well-formed foreign id reaches the writer, whose refusal IS audited (same words)', async () => {
        h.user = member(['hr:manage:positions']);
        h.throwFrom = { name: 'createPosition', error: new SecurityDenial('That unit is not in this organization.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId: ORG, unitId: 39 } }) };
        const res = await dispatch('admin:create_position', { name: 'X', unitId: 39 });
        expect(res.body.message).toBe('That unit is not in this organization.');
        expect(h.audits).toEqual([expect.objectContaining({ event: 'authz.cross_org.denied', action: 'admin:create_position', unitId: 39, organizationId: ORG })]);
    });
});

describe('positions are off the HR switch', () => {
    it('with every module off, the console\'s position actions still run; a People Ops write is refused by the switch', async () => {
        h.modules = { hr: false, operations: false, wiki: false, intel: false, fleet: false, alliances: false };
        h.user = member(['hr:manage:positions']);
        expect((await dispatch('admin:create_position', { name: 'Medic' })).statusCode).toBe(200);
        expect((await dispatch('admin:update_position', { positionId: 61, name: 'Medic' })).statusCode).toBe(200);
        expect((await dispatch('admin:delete_position', { positionId: 61 })).statusCode).toBe(200);
        expect(h.calls.map(([n]) => n)).toEqual(['createPosition', 'updatePosition', 'deletePositionChecked']);
        h.user = member(['hr:admin', 'hr:manager', 'hr:recruiter', 'hr:manage:positions']);
        const hr = await dispatch('hr:create_template', { name: 'Medic' });
        expect(hr.statusCode).toBe(403);
        expect(h.calls.map(([n]) => n)).not.toContain('createInterviewTemplate');
    });
});
