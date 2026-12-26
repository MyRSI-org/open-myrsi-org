import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The request pair: triage IS owed work
// =============================================================================
// The `request.filed` notice is an ACTION row on the subject request:<id>
// (created in lib/db/requests.ts through sendPushToStaff) and this file pins it
// TOGETHER with its resolve path in api/actions/requests.ts, the way
// tests/owedWorkResolve.test.ts pins the five api/actions pairs.
//
//   • both doors of create carry kind:'action' + the subject + a GENERIC
//     body, and the action layer names the DOOR — client_home for the system
//     Client role, logged_by_member otherwise, logged_by_member for ad-hoc.
//   • EVERY completing handler (triage, either accept, dispatch, refuse, cancel,
//     complete, an arbitrary transition, both deletes) resolves request/<id>/group
//     with the ACTOR as resolver — and never the crew asks: a TERMINAL close
//     (refuse, cancel, complete, a transition to a terminal status, delete)
//     withdraws them in a second statement as system:request_closed; a non-terminal
//     move leaves them for the asked member to answer (tests/requestAsk.test.ts
//     executes the rows).
//   • a db `false` (nothing moved) or throw ⇒ no resolve — the write comes first;
//   • a resolve failure never fails the mutation (the request already moved);
//   • the three new actions reach the right db function with the dispatcher-
//     forced userId/org, their fullPermissionMap rows are the ones named, and a
//     Client is refused request:attach_operation AT THE GATE (the real dispatcher,
//     not a map lookup).
//
// The barrel (`../lib/db.js`) is mocked the way the handlers import it, EXCEPT
// the two create functions, which delegate to the REAL lib/db/requests.ts over a
// row-store fake — that is the only way the create half of the pair is observable
// from the action layer. resolveNotifications is mocked at
// `../lib/db/notifications.js`, which the handler imports DIRECTLY so a barrel
// mock can never hide the call.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        /** Every INSERT attempted, by table (the request row + its history row). */
        inserted: [] as Array<{ table: string; payload: Record<string, unknown> }>,
    };

    type Pred = { op: 'eq' | 'in' | 'is'; col: string; val: unknown };
    const matches = (r: Record<string, unknown>, preds: Pred[]) => preds.every(p => {
        if (p.op === 'eq') return String(r[p.col]) === String(p.val);
        if (p.op === 'in') return (p.val as unknown[]).map(String).includes(String(r[p.col]));
        return p.val === null ? (r[p.col] === null || r[p.col] === undefined) : r[p.col] === p.val;
    });

    function makeBuilder(table: string) {
        const preds: Pred[] = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let insertRows: Array<Record<string, unknown>> = [];
        let countMode = false;

        const settle = (): Array<Record<string, unknown>> => {
            if (verb === 'insert') {
                for (const r of insertRows) state.inserted.push({ table, payload: r });
                return insertRows.map((r, i) => ({ id: 1000 + i, created_at: '2026-09-20T10:00:00.000Z', updated_at: '2026-09-20T10:00:00.000Z', ...r }));
            }
            return (state.rows[table] || []).filter(r => matches(r, preds));
        };

        const builder: any = {
            select: (_cols?: unknown, opts?: { head?: boolean; count?: string }) => { if (opts && (opts.head || opts.count)) countMode = true; return builder; },
            insert: (rows: any) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            upsert: (rows: any) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            update: () => { verb = 'update'; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return builder; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return builder; },
            // The ad-hoc door resolves the walk-in's handle with ilike; not modelled
            // (every org user matches), which is enough to reach the notice.
            ilike: () => builder,
            or: () => builder,
            order: () => builder,
            limit: () => builder,
            range: () => builder,
            single: async () => ({ data: settle()[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()[0] ?? null, error: null }),
            then: (resolve: (v: { data: Array<Record<string, unknown>> | null; count?: number; error: null }) => unknown) => {
                const data = settle();
                return resolve(countMode ? { data: null, count: data.length, error: null } : { data, error: null });
            },
        };
        return builder;
    }

    return {
        state,
        supabase: { from: (t: string) => makeBuilder(t) },
        /** Every barrel call the handlers made, in order. */
        calls: [] as Array<{ fn: string; args: unknown[] }>,
        staffPush: [] as Array<{ payload: any; organizationId: unknown }>,
        broadcasts: [] as Array<{ organizationId: unknown; event: string; payload: unknown }>,
        resolves: [] as any[],
        resolveThrows: false,
        /** What the barrel's completing functions report: `false` = the status-guarded write matched nothing. */
        dbOk: true as unknown,
        /** isClientCaller's answer for the door test. */
        isClient: false,
        // --- the dispatcher harness (last describe) ---
        ctx: null as any,
        decoded: { userId: 5 } as any,
        user: null as any,
        audits: [] as any[],
    };
});

const record = (fn: string) => vi.fn(async (...args: unknown[]) => { h.calls.push({ fn, args }); return h.dbOk; });

// The short hold (a client's one filing, a score's one mover) is this suite's: tests/oneOpenRequest.test.ts drives the rule.
vi.mock('../lib/db/shortLease.js', () => ({ withShortLease: async (_key: string, work: () => Promise<unknown>) => ({ held: true, value: await work() }) }));
vi.mock('../lib/db/notifications.js', () => ({
    notify: vi.fn(async () => ({ recipientIds: [7, 8], notificationIds: [1, 2] })),
    resolveNotifications: vi.fn(async (input: unknown) => {
        h.resolves.push(input);
        if (h.resolveThrows) throw new Error('resolve blew up');
        return 2;
    }),
    createNotification: vi.fn(async () => null),
}));

vi.mock('../lib/push.js', () => ({
    sendPushToStaff: vi.fn(async (payload: unknown, organizationId: unknown) => { h.staffPush.push({ payload, organizationId }); }),
    sendPushToPermission: vi.fn(async () => undefined),
    sendPushToUsers: vi.fn(async () => undefined),
    sendPushToUser: vi.fn(async () => undefined),
    sendPushToRole: vi.fn(async () => undefined),
    sendPushToAll: vi.fn(async () => undefined),
}));

vi.mock('../lib/audit.js', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/discord.js', () => ({ sendDiscordChannelMessage: vi.fn(async () => ({ messageId: 'm' })) }));
// The real lib/db/requests.ts reads through common.js; only the client and the
// broadcast are faked (the broadcast so the id-only payload is observable).
vi.mock('../lib/db/common.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common.js')>();
    return {
        ...actual,
        supabase: h.supabase,
        broadcastToOrg: vi.fn(async (organizationId: unknown, event: string, payload: unknown) => { h.broadcasts.push({ organizationId, event, payload }); }),
    };
});
vi.mock('../lib/db/users.js', () => ({ adminAdjustUserReputation: vi.fn(async () => undefined), memberByRsiHandle: async (...a: unknown[]) => (await vi.importActual<typeof import('../lib/db/users')>('../lib/db/users.js')).memberByRsiHandle(...(a as [string, string, string])) }));
// createServiceRequest reads the duty board to decide the queued facet; two
// on duty ⇒ a plain FILED row (the queued cases are tests/requestQueued).
vi.mock('../lib/db/duty.js', () => ({ getDutyReading: vi.fn(async () => ({ mode: 'availability', onDutyCount: 2 })) }));
// The dispatcher harness.
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => h.decoded, tokenIssuedAt: () => new Date(Date.now()) };
});

vi.mock('../lib/db.js', async () => {
    // The two create doors run for REAL over the row-store fake, wrapped so the
    // door argument the handler passes is observable too.
    const real = await import('../lib/db/requests');
    const wrap = <T extends (...a: any[]) => any>(fn: string, impl: T) =>
        vi.fn(async (...args: unknown[]) => { h.calls.push({ fn, args }); return impl(...args); });
    return {
        createServiceRequest: wrap('createServiceRequest', real.createServiceRequest),
        createAdHocServiceRequest: wrap('createAdHocServiceRequest', real.createAdHocServiceRequest),
        updateRequestStatus: record('updateRequestStatus'),
        startRequest: record('startRequest'),
        adminAcceptAndAssignRequest: record('adminAcceptAndAssignRequest'),
        acceptRequest: record('acceptRequest'),
        joinRequest: vi.fn(async (...args: unknown[]) => { h.calls.push({ fn: 'joinRequest', args }); return { moved: h.dbOk !== false }; }),
        dispatchMembers: record('dispatchMembers'),
        cancelServiceRequest: record('cancelServiceRequest'),
        completeRequest: record('completeRequest'),
        deleteServiceRequest: record('deleteServiceRequest'),
        addRequestNote: record('addRequestNote'),
        rateRequest: record('rateRequest'),
        attachOperation: record('attachOperation'),
        addClientNote: record('addClientNote'),
        dismissRatingAsk: record('dismissRatingAsk'),
        isClientCaller: vi.fn(async () => h.isClient),
        getOrgTenantUrl: vi.fn(async () => 'https://lyra.myrsi.org'),
        // --- what the dispatcher reads before the gate ---
        getPlatformSettings: async () => ({}),
        getUserById: async () => h.user,
        resolveActingUser: async (u: any) => u,
        getUserByAuthId: async () => h.user,
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        findActiveBan: async () => null,
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 10, memberLimit: 20, graceUntil: null }),
        isGovernmentEnabled: async () => false,
        supabase: { from: h.supabase.from, auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    };
});

const { requestActions } = await import('../api/actions/requests');
const db = await import('../lib/db.js');
const { CLIENT_DEFAULT_PERMS } = await import('../lib/clientRolePermissions');

const ORG = 'org-1';
const REQ = 'SR-AB12CD';
const ACTOR = 3;
/** The client who files a request through their own door. */
const CLIENT = 5;
/** The member who logs an ad-hoc request for a walk-in. */
const MEMBER = 7;
const act = (name: keyof typeof requestActions) => requestActions[name] as unknown as (p: unknown) => Promise<unknown>;

/**
 * The shape every completing handler must send: same subject, group scope, a user
 * resolver — and NEVER the crew asks: `excludeTypes: ['crew_ask']`, because an asked
 * member's answer is theirs to give until the request CLOSES.
 */
const groupResolveBy = (sourceId: string, userId: number) => ({
    organizationId: ORG, source: 'request', sourceId, resolvedBy: { by: 'user', userId }, scope: 'group', excludeTypes: ['crew_ask'],
});
/** The terminal callers' SECOND statement: every open ask on the subject, withdrawn by the system. */
const askWithdrawal = (sourceId: string) => ({
    organizationId: ORG, source: 'request', sourceId, resolvedBy: { by: 'system', reason: 'request_closed' }, scope: 'group', types: ['crew_ask'],
});

const LOCATION = 'Grim HEX, pad 7';
const DESCRIPTION = 'Two crew down, one critical, pirates still on the pad';
const lastCall = (fn: string) => [...h.calls].reverse().find(c => c.fn === fn);

beforeEach(() => {
    h.calls.length = 0;
    h.staffPush.length = 0;
    h.broadcasts.length = 0;
    h.resolves.length = 0;
    h.audits.length = 0;
    h.resolveThrows = false;
    h.dbOk = true;
    h.isClient = false;
    h.state.inserted.length = 0;
    h.state.rows = {
        users: [
            { id: CLIENT, organization_id: ORG, reputation: 100, rsi_handle: 'Client_Handle' },
            { id: MEMBER, organization_id: ORG, reputation: 100, rsi_handle: 'Member_Handle' },
        ],
        service_requests: [],
        status_history: [],
        settings: [],
        service_types: [{ id: 901, organization_id: ORG, name: 'Medical', is_active: true }, { id: 902, organization_id: ORG, name: 'Rescue', is_active: true }],
    };
});

// -----------------------------------------------------------------------------
// The create half — both doors carry the ACTION, and the door is named
// -----------------------------------------------------------------------------
describe('create — the filed notice is owed work, on both doors', () => {
    it("the Client's own form files through client_home and tells staff with an ACTION on request:<id>, excluding the client", async () => {
        h.isClient = true;
        const created = await act('request:create')({ newRequest: { serviceType: 'Medical', location: LOCATION, description: DESCRIPTION, urgency: 'High', threatLevel: 'High' }, userId: CLIENT, organizationId: ORG, user: { roleId: 9, permissions: [...CLIENT_DEFAULT_PERMS] } }) as { id: string };
        // The door, as the handler passed it to the db layer.
        expect(lastCall('createServiceRequest')!.args.slice(0, 4)).toEqual([expect.objectContaining({ serviceType: 'Medical' }), CLIENT, ORG, 'client_home']);
        // The notice: an action on the request, generic, the client left out.
        expect(h.staffPush).toHaveLength(1);
        const { payload, organizationId } = h.staffPush[0];
        expect(organizationId).toBe(ORG);
        expect(payload.notice).toEqual({ kind: 'action', category: 'work', source: 'request', sourceId: created.id, link: `?view=request-detail&request=${created.id}`, excludeUserIds: [CLIENT] });
        expect(JSON.stringify(payload)).not.toContain(LOCATION);
        expect(JSON.stringify(payload)).not.toContain('Two crew');
        expect(JSON.stringify(payload)).not.toContain('Client_Handle');
    });

    it('a staff member raising one for themselves files through logged_by_member', async () => {
        h.isClient = false;
        await act('request:create')({ newRequest: { serviceType: 'Medical', location: LOCATION, description: DESCRIPTION, urgency: 'Low', threatLevel: 'None' }, userId: MEMBER, organizationId: ORG, user: { roleId: 2, permissions: ['request:create', 'request:accept'] } });
        expect(lastCall('createServiceRequest')!.args[3]).toBe('logged_by_member');
        // The discriminator is the system Client ROLE, asked of the caller the dispatcher injected.
        expect(vi.mocked(db.isClientCaller)).toHaveBeenCalledWith(ORG, expect.objectContaining({ roleId: 2 }));
    });

    it('the ad-hoc door is logged_by_member and carries the same ACTION, generic', async () => {
        const created = await act('request:create_adhoc')({ newRequest: { serviceType: 'Rescue', location: LOCATION, description: 'stranded', urgency: 'Low', threatLevel: 'None', unregisteredClientRsiHandle: 'WalkIn_Handle' }, userId: MEMBER, organizationId: ORG }) as { id: string };
        expect(lastCall('createAdHocServiceRequest')!.args.slice(1, 4)).toEqual([MEMBER, ORG, 'logged_by_member']);
        expect(h.staffPush).toHaveLength(1);
        const { payload, organizationId } = h.staffPush[0];
        expect(organizationId).toBe(ORG);
        expect(payload.notice).toMatchObject({ kind: 'action', category: 'work', source: 'request', sourceId: created.id, link: `?view=request-detail&request=${created.id}` });
        expect(JSON.stringify(payload)).not.toContain('WalkIn_Handle');
        expect(JSON.stringify(payload)).not.toContain(LOCATION);
    });

    it('the realtime signal on both doors is the id alone (no requester, service type, client name or mission detail)', async () => {
        await act('request:create')({ newRequest: { serviceType: 'Medical', location: LOCATION, description: DESCRIPTION, urgency: 'High', threatLevel: 'None' }, userId: CLIENT, organizationId: ORG, user: { roleId: 9, permissions: [] } });
        await act('request:create_adhoc')({ newRequest: { serviceType: 'Rescue', location: LOCATION, description: 'stranded', urgency: 'Low', threatLevel: 'None', unregisteredClientRsiHandle: 'WalkIn_Handle' }, userId: MEMBER, organizationId: ORG });
        expect(h.broadcasts.map(b => b.event)).toEqual(['new_request', 'new_request']);
        for (const b of h.broadcasts) {
            expect(b.organizationId).toBe(ORG);
            expect(Object.keys(b.payload as object).sort()).toEqual(['id']);
            expect(JSON.stringify(b.payload)).not.toContain(LOCATION);
        }
    });

    it('the create does not read the roster (the Discord embed no longer needs a name)', async () => {
        const seen: string[] = [];
        const from = h.supabase.from;
        h.supabase.from = (t: string) => { seen.push(t); return from(t); };
        try {
            await act('request:create')({ newRequest: { serviceType: 'Medical', location: LOCATION, description: DESCRIPTION, urgency: 'High', threatLevel: 'None' }, userId: CLIENT, organizationId: ORG, user: { roleId: 9, permissions: [] } });
        } finally {
            h.supabase.from = from;
        }
        // The db layer's own standing check reads `users` (reputation); the handler's
        // former `select('name')` for the embed is gone — one users read, not two.
        expect(seen.filter(t => t === 'users')).toHaveLength(1);
    });
});

// -----------------------------------------------------------------------------
// The resolve half — every completing handler, the actor as resolver
// -----------------------------------------------------------------------------
/** [action, payload extras, the db function it reaches, terminal?] — a terminal close also withdraws the asks. */
const COMPLETING: Array<[string, Record<string, unknown>, string, boolean]> = [
    ['request:triage', { notes: 'ok', urgency: 'High' }, 'updateRequestStatus', false],
    ['request:admin_accept', { leadResponderId: 8, notes: 'go' }, 'adminAcceptAndAssignRequest', false],
    ['request:accept', { memberId: ACTOR }, 'acceptRequest', false],
    ['request:dispatch_members', { memberIds: [8, 9] }, 'dispatchMembers', false],
    ['request:update_status', { status: 'Triaged' }, 'updateRequestStatus', false],
    ['request:refuse', { notes: 'Out of range' }, 'updateRequestStatus', true],
    ['request:cancel', { user: { permissions: ['request:dispatch'] }, reason: 'Client no-show' }, 'cancelServiceRequest', true],
    ['request:complete', { report: { outcome: 'Success' }, user: { permissions: ['request:dispatch'] } }, 'completeRequest', true],
    ['request:update_status', { status: 'Aborted', reason: 'Weather closed the pad' }, 'updateRequestStatus', true],
    ['request:update_status', { status: 'Cancelled', reason: 'stood down' }, 'updateRequestStatus', true],
    ['request:delete', {}, 'deleteServiceRequest', true],
    ['admin:delete_request', {}, 'deleteServiceRequest', true],
];
const NON_TERMINAL = COMPLETING.filter(([, , , terminal]) => !terminal);
const TERMINAL = COMPLETING.filter(([, , , terminal]) => terminal);

describe('the completing handlers resolve request/<id>/group by the actor', () => {
    it.each(NON_TERMINAL)('%s resolves the SAME subject for the whole group — the member\'s work, never the asks (ONE statement)', async (action, extra) => {
        await act(action as keyof typeof requestActions)({ requestId: REQ, userId: ACTOR, organizationId: ORG, ...extra });
        expect(h.resolves).toEqual([groupResolveBy(REQ, ACTOR)]);
    });

    // A closed request owes nobody anything, asks included — TWO statements, in this
    // order: the member's work by the actor, then every open ask withdrawn by the system.
    it.each(TERMINAL)('%s (terminal, %o) resolves the work by the actor AND withdraws the asks as system:request_closed', async (action, extra) => {
        await act(action as keyof typeof requestActions)({ requestId: REQ, userId: ACTOR, organizationId: ORG, ...extra });
        expect(h.resolves).toEqual([groupResolveBy(REQ, ACTOR), askWithdrawal(REQ)]);
    });

    it.each(COMPLETING)('%s does NOT resolve when the db reported nothing moved (false)', async (action, extra, dbFn) => {
        h.dbOk = false;
        await act(action as keyof typeof requestActions)({ requestId: REQ, userId: ACTOR, organizationId: ORG, ...extra });
        expect(lastCall(dbFn)).toBeTruthy();
        expect(h.resolves).toHaveLength(0);
    });

    it.each(COMPLETING)('%s rejects and does NOT resolve when the db call throws (the write comes first)', async (action, extra, dbFn) => {
        vi.mocked((db as unknown as Record<string, ReturnType<typeof vi.fn>>)[dbFn]).mockRejectedValueOnce(new Error('Request not found or access denied.'));
        await expect(act(action as keyof typeof requestActions)({ requestId: REQ, userId: ACTOR, organizationId: ORG, ...extra }))
            .rejects.toThrow('Request not found or access denied.');
        expect(h.resolves).toHaveLength(0);
    });

    it.each(COMPLETING)('%s still succeeds when the resolve fails (the request already moved)', async (action, extra, _dbFn, terminal) => {
        h.resolveThrows = true;
        await expect(act(action as keyof typeof requestActions)({ requestId: REQ, userId: ACTOR, organizationId: ORG, ...extra })).resolves.not.toThrow();
        // A terminal caller still ATTEMPTS the ask withdrawal after the work resolve failed.
        expect(h.resolves).toHaveLength(terminal ? 2 : 1);
    });

    // An Accept (or a join that accepts) whose own row failed while the move stood took the request out of "needs triage": the
    // owed work resolves, and the refusal still reaches the member.
    it.each([
        ['request:accept', 'acceptRequest'],
        ['request:join', 'joinRequest'],
    ] as const)('%s rejects with a move that stood and still resolves the group by the actor', async (action, dbFn) => {
        const { RequestMoveStood } = await vi.importActual<typeof import('../lib/db/requests')>('../lib/db/requests');
        vi.mocked((db as unknown as Record<string, ReturnType<typeof vi.fn>>)[dbFn]).mockRejectedValueOnce(new RequestMoveStood('Someone has already taken this request.', true));
        await expect(act(action)({ requestId: REQ, userId: ACTOR, organizationId: ORG, memberId: ACTOR }))
            .rejects.toThrow('Someone has already taken this request.');
        expect(h.resolves).toEqual([groupResolveBy(REQ, ACTOR)]);
    });

    it('request:join resolves the group when the db reports the move, and nothing when it does not', async () => {
        await act('request:join')({ requestId: REQ, userId: ACTOR, organizationId: ORG });
        expect(h.resolves).toEqual([groupResolveBy(REQ, ACTOR)]);
        h.resolves.length = 0;
        h.dbOk = false;
        await act('request:join')({ requestId: REQ, userId: ACTOR, organizationId: ORG });
        expect(h.resolves).toHaveLength(0);
    });

    // A crew on the row is the acceptance and earns the resolve; an empty set (a pure clear)
    // takes nothing out of "needs triage" and must not silence the group's owed work.
    it('request:dispatch_members with an empty set resolves nothing', async () => {
        await act('request:dispatch_members')({ requestId: REQ, memberIds: [], userId: ACTOR, organizationId: ORG });
        expect(lastCall('dispatchMembers')).toBeTruthy();
        expect(h.resolves).toHaveLength(0);
    });

    it('the create subject and the resolve subject are the same string', async () => {
        const created = await act('request:create')({ newRequest: { serviceType: 'Medical', location: LOCATION, description: DESCRIPTION, urgency: 'High', threatLevel: 'None' }, userId: CLIENT, organizationId: ORG, user: { roleId: 9, permissions: [] } }) as { id: string };
        await act('request:triage')({ requestId: created.id, userId: ACTOR, organizationId: ORG });
        expect(h.resolves[0].source).toBe(h.staffPush[0].payload.notice.source);
        expect(h.resolves[0].sourceId).toBe(h.staffPush[0].payload.notice.sourceId);
    });

    it.each([
        ['request:start', {}],
        ['request:add_note', { note: 'n' }],
        ['request:rate', { rating: 5, feedback: '' }],
        ['request:attach_operation', { operationId: 'op-1' }],
        ['request:client_note', { note: 'n' }],
        ['request:dismiss_rating', {}],
    ] as const)('%s is not a completing handler and resolves nothing', async (action, extra) => {
        await act(action)({ requestId: REQ, userId: ACTOR, organizationId: ORG, ...extra });
        expect(h.resolves).toHaveLength(0);
    });
});

// -----------------------------------------------------------------------------
// The threaded fields — the reason and the client-visible flag
// -----------------------------------------------------------------------------
describe('what the handlers thread through to the db layer', () => {
    it("request:update_status passes the caller's reason as the last argument", async () => {
        await act('request:update_status')({ requestId: REQ, status: 'Aborted', notes: 'n', reason: 'Weather closed the pad', userId: ACTOR, organizationId: ORG });
        expect(lastCall('updateRequestStatus')!.args.slice(0, 8)).toEqual([REQ, 'Aborted', ACTOR, 'n', undefined, undefined, ORG, 'Weather closed the pad']);
    });

    it('request:refuse passes the reason as the stand-down reason and never ALSO as a note; `notes` alone is read as the reason', async () => {
        await act('request:refuse')({ requestId: REQ, reason: 'Out of range', userId: ACTOR, organizationId: ORG });
        let args = lastCall('updateRequestStatus')!.args;
        expect(args[1]).toBe('Refused');
        expect(args[3]).toBeUndefined();
        expect(args[7]).toBe('Out of range');

        // A distinct internal note beside the reason rides as the note.
        await act('request:refuse')({ requestId: REQ, reason: 'Out of range', notes: 'Third time this week', userId: ACTOR, organizationId: ORG });
        args = lastCall('updateRequestStatus')!.args;
        expect(args[3]).toBe('Third time this week');
        expect(args[7]).toBe('Out of range');

        // The pre-v16 shape: only `notes`. It is the reason, not a second hidden copy of it.
        await act('request:refuse')({ requestId: REQ, notes: 'Out of range', userId: ACTOR, organizationId: ORG });
        args = lastCall('updateRequestStatus')!.args;
        expect(args[3]).toBeUndefined();
        expect(args[7]).toBe('Out of range');
    });

    it("request:cancel passes dispatch's reason, and none for the client's own cancel", async () => {
        await act('request:cancel')({ requestId: REQ, userId: ACTOR, organizationId: ORG, user: { permissions: ['request:dispatch'] }, reason: 'Client no-show' });
        expect(lastCall('cancelServiceRequest')!.args).toEqual([REQ, ACTOR, ORG, true, 'Client no-show']);
        await act('request:cancel')({ requestId: REQ, userId: CLIENT, organizationId: ORG, user: { permissions: [...CLIENT_DEFAULT_PERMS] }, reason: 'I typed one anyway' });
        expect(lastCall('cancelServiceRequest')!.args).toEqual([REQ, CLIENT, ORG, false, undefined]);
    });

    it('request:add_note is internal unless the author said "to the client" — a boolean, never a truthy string', async () => {
        await act('request:add_note')({ requestId: REQ, note: 'internal', userId: ACTOR, organizationId: ORG });
        expect(lastCall('addRequestNote')!.args).toEqual([REQ, 'internal', ACTOR, ORG, false]);
        await act('request:add_note')({ requestId: REQ, note: 'for you', userId: ACTOR, organizationId: ORG, toClient: true });
        expect(lastCall('addRequestNote')!.args[4]).toBe(true);
        await act('request:add_note')({ requestId: REQ, note: 'sneaky', userId: ACTOR, organizationId: ORG, toClient: 'yes' });
        expect(lastCall('addRequestNote')!.args[4]).toBe(false);
    });
});

// -----------------------------------------------------------------------------
// The three new actions — the right db function, the forced identity, the gate
// -----------------------------------------------------------------------------
describe('the three new actions', () => {
    it('request:attach_operation → db.attachOperation(requestId, operationId, org); null detaches', async () => {
        await act('request:attach_operation')({ requestId: REQ, operationId: 'op-uuid-1', userId: ACTOR, organizationId: ORG });
        // The dispatcher's member rides along (absent here; null), so a hidden operation is refused.
        expect(lastCall('attachOperation')!.args).toEqual([REQ, 'op-uuid-1', ORG, null]);
        await act('request:attach_operation')({ requestId: REQ, operationId: null, userId: ACTOR, organizationId: ORG });
        expect(lastCall('attachOperation')!.args).toEqual([REQ, null, ORG, null]);
        await act('request:attach_operation')({ requestId: REQ, userId: ACTOR, organizationId: ORG });
        expect(lastCall('attachOperation')!.args).toEqual([REQ, null, ORG, null]);
    });

    it('request:client_note → db.addClientNote(requestId, note, userId, org)', async () => {
        await act('request:client_note')({ requestId: REQ, note: 'Bring a medbed', userId: CLIENT, organizationId: ORG });
        expect(lastCall('addClientNote')!.args).toEqual([REQ, 'Bring a medbed', CLIENT, ORG]);
    });

    it('request:dismiss_rating → db.dismissRatingAsk(requestId, userId, org)', async () => {
        await act('request:dismiss_rating')({ requestId: REQ, userId: CLIENT, organizationId: ORG });
        expect(lastCall('dismissRatingAsk')!.args).toEqual([REQ, CLIENT, ORG]);
    });
});

describe('the three new actions at the dispatcher gate', () => {
    const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth-uid', slug: 'org' };
    const baseUser = { id: 5, auth_user_id: 'member-auth', organizationId: ORG, discordId: '123456789', tokensValidFrom: null };
    const clientUser = { ...baseUser, roleId: 9, role: 'Client', permissions: [...CLIENT_DEFAULT_PERMS] };
    const dispatcherUser = { ...baseUser, roleId: 3, role: 'Dispatcher', permissions: ['request:update', 'request:dispatch'] };

    function mockRes() {
        const res: any = { statusCode: 0, body: undefined, headers: {} };
        res.status = (c: number) => { res.statusCode = c; return res; };
        res.json = (b: any) => { res.body = b; return res; };
        res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
        res.getHeader = (k: string) => res.headers[k];
        return res;
    }
    async function dispatch(action: string, payload: Record<string, unknown>) {
        const services = await import('../api/services');
        const res = mockRes();
        await services.default({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
        return res;
    }

    beforeEach(() => {
        h.ctx = { ...TENANT };
        h.decoded = { userId: 5 };
    });

    it('the map rows are the ones named, under the protected request: prefix', async () => {
        const { fullPermissionMap, PROTECTED_PREFIXES } = await import('../api/services');
        expect(PROTECTED_PREFIXES).toContain('request:');
        expect(fullPermissionMap['request:attach_operation']).toBe('request:update');
        expect(fullPermissionMap['request:client_note']).toBe('request:create');
        expect(fullPermissionMap['request:dismiss_rating']).toBe('request:rate');
        // The two client acts sit on Client DEFAULT perms; the board write does not.
        expect(CLIENT_DEFAULT_PERMS).toContain('request:create');
        expect(CLIENT_DEFAULT_PERMS).toContain('request:rate');
        expect(CLIENT_DEFAULT_PERMS).not.toContain('request:update');
    });

    it('a Client is refused request:attach_operation at the gate — the handler never runs', async () => {
        h.user = { ...clientUser };
        const res = await dispatch('request:attach_operation', { requestId: REQ, operationId: 'op-uuid-1' });
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({ message: 'Insufficient permissions' });
        expect(lastCall('attachOperation')).toBeUndefined();
        expect(h.audits).toEqual([expect.objectContaining({ event: 'authz.permission_denied', action: 'request:attach_operation', requiredPerm: 'request:update', actorUserId: 5, organizationId: ORG })]);
    });

    it('a request:update holder reaches db.attachOperation with the SERVER org, whatever the payload said', async () => {
        h.user = { ...dispatcherUser };
        const res = await dispatch('request:attach_operation', { requestId: REQ, operationId: 'op-uuid-1', organizationId: 'org-EVIL' });
        expect(res.statusCode).toBe(200);
        // The server's own member (never the payload's) is the actor the operation is checked for.
        expect(lastCall('attachOperation')!.args).toEqual([REQ, 'op-uuid-1', ORG, expect.objectContaining({ id: dispatcherUser.id })]);
    });

    it.each([
        ['request:client_note', { requestId: REQ, note: 'Bring a medbed', userId: 999 }, 'addClientNote', [REQ, 'Bring a medbed', 5, ORG]],
        ['request:dismiss_rating', { requestId: REQ, userId: 999 }, 'dismissRatingAsk', [REQ, 5, ORG]],
    ] as const)('a Client reaches %s with the dispatcher-forced userId, never the payload one', async (action, payload, dbFn, expected) => {
        h.user = { ...clientUser };
        const res = await dispatch(action, { ...payload });
        expect(res.statusCode).toBe(200);
        expect(lastCall(dbFn)!.args).toEqual(expected);
    });
});
