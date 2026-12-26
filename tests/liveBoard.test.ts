// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FakeSink, ORG_A, ORG_B } from './helpers/liveSink';
import { trippedReads } from './helpers/sessionTripwire';

// =============================================================================
// The board's stream: GET /api/live/board/:operationId admits by running operation:board_admit through the REAL
// dispatcher (api/services.ts dispatchAsMember onto a recorder), so it meets every gate get_board_channel meets: a
// Client refused by the system Client role id, a member without operations:view refused, the Operations switch off
// refused, an operation the viewer's projection hides (a PIN stub, or none) refused, the org or accepted-ally boundary.
// A joint ally's viewer is admitted in their own org and found by operation id across orgs. The same run every 30 s
// re-judges it (a lost viewer ends, `access`). Board deltas reach only admitted streams; an update carries what the
// write persisted (its allowlist), never the client's raw data, on the hub and on the old capability channel alike; a
// message over 16 KB becomes a board resync. The org stream hears no board delta and the board stream no org signal.
//
// Mutation-proved: the Client denial removed from CLIENT_DENIED_NAMESPACES' `operation:` (the Client case goes red);
// fullPermissionMap's board_admit entry set to `user:manage:self` (the no-operations:view case); the Operations switch's
// gate skipped (the switch-off case); fullOperationFor's stub check removed (the PIN stub case); the door opening on a
// refused answer; the board pass not running the admission; the action handing p.data to broadcastBoardUpdate; the 16 KB
// rule removed; publish() not skipping board streams; the re-judging run through dispatchAsMember (the spent-bucket cases: a
// viewer who lost the board keeps it while their own throttle is spent); the door's re-judging after a cut that ran during
// its admission removed (the race cases); the hub's session-end memory removed (a sign-out or revoke mid-admission leaves
// the stream); the door's closed-socket check removed (a caller gone mid-admission holds a slot). The relay's leftovers'
// verify: the door opening with its own staff verdict when a cut began during its admission (the Client hears the signal
// published at the open), and never judging that stream again (the member still staff stays quiet). The board door opening
// loud on an admission a cut passed, and publishBoard not skipping a quiet stream (the moved and the removed viewer hear the
// deltas); a keep never giving the deltas, giving them with no `resync`, or adding one to a board that was never quiet; and
// giving them from a judgement older than the newest begun or from one that could not read the operation.
// =============================================================================

const CLIENT_ROLE = 9;
const OP = '40000000-0000-4000-8000-000000000004';
const ISSUED = new Date('2026-11-01T00:00:00Z');

const h = vi.hoisted(() => ({
    ctx: null as any,
    users: new Map<number, any>(),
    tokenUser: 5,
    opsOn: true,
    /** Which orgs may reach the operation (the host and an accepted ally). */
    reach: new Set<string>(),
    /** What the viewer's projection makes of the operation: full, a PIN stub, nothing, or a read that fails (a timeout). */
    projection: 'full' as 'full' | 'stub' | 'none' | 'fault',
    /** The dispatcher's security audit records, in order. */
    audits: [] as Array<Record<string, unknown>>,
    persisted: undefined as Record<string, unknown> | undefined,
    sentUpdates: [] as unknown[][],
    supabaseUpdate: null as Record<string, unknown> | null,
    /** Runs once inside the door's admission, after it read the member's row (a cut landing mid-admission). */
    duringAdmission: null as null | (() => Promise<void>),
    /** Runs once inside the board's admission, at its operation read. */
    duringBoardAdmit: null as null | (() => Promise<void>),
    /** The re-judging's ban read: what it waits on, and whether it fails. */
    rejudgeGate: null as null | Promise<void>,
    rejudgeFails: false,
}));

vi.mock('../lib/context', () => ({
    resolveContext: async () => h.ctx,
    contextForOrg: async (org: string) => ({ type: 'TENANT', organizationId: org, ownerId: 'owner-auth', slug: org === ORG_A ? 'host' : 'ally' }),
    contextAndEnforcementForOrg: async (org: string) => ({
        ctx: { type: 'TENANT', organizationId: org, ownerId: 'owner-auth', slug: org === ORG_A ? 'host' : 'ally' },
        enforcement: async () => ({ suspended: false, locked: false, lockedSince: null }),
    }),
}));
vi.mock('../lib/db/auditLog.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    recordConsoleChange: async () => undefined,
    consoleAuditBefore: async () => ({}),
}));
vi.mock('../lib/audit', () => ({ securityAudit: (fields: Record<string, unknown>) => { h.audits.push(fields); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return {
        ...actual,
        verifyToken: (t: string | undefined) => (t ? { userId: Number(t.slice(1)) || h.tokenUser, exp: Date.now() + 3_600_000 } : null),
        tokenIssuedAt: () => ISSUED,
    };
});
vi.mock('../lib/db', () => ({
    ADMIN_ROLE_TIER: 4,
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async (id: number) => {
        const row = h.users.get(id) ?? null;
        const hook = h.duringAdmission;
        if (hook) {
            h.duringAdmission = null;
            await hook();
        }
        return row;
    },
    getUserByAuthId: async () => null,
    resolveActingUser: async (u: any) => u,
    hasFeature: async () => h.opsOn,
    isModuleOn: async () => h.opsOn,
    isGovernmentEnabled: async () => true,
    getOrgFeatures: async () => ({}),
    isClientCaller: async (_org: string, u: any) => u?.roleId === CLIENT_ROLE,
    getSystemRoles: async () => ({ client: { id: CLIENT_ROLE, name: 'Client' } }),
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, locked: false, lockedSince: null }),
    commsUnitLeadCovers: async () => false,
    getOperationOwnerId: async () => null,
    hasLiveRunGrant: async () => false,
    // As re-judging hands them, each a copy armed against LIVE_RECHECK_OMITS (a gate that reads one goes red).
    getMembersForLiveRecheck: async (org: string, ids: number[]) => {
        const { sessionTripwire } = await import('./helpers/sessionTripwire');
        const { LIVE_RECHECK_OMITS } = await import('../lib/sessionUser');
        return new Map(ids.map(id => [id, h.users.get(id)]).filter(([, u]) => u && u.organizationId === org).map(([id, u]) => [id, sessionTripwire({ ...u }, LIVE_RECHECK_OMITS)]) as Array<[number, any]>);
    },
    findActiveBansFor: async () => {
        if (h.rejudgeGate) await h.rejudgeGate;
        if (h.rejudgeFails) throw new Error('down');
        return new Map();
    },
    grantingPolicyMemo: () => new Map(),
    batchedSeatSource: () => async () => [],
    LIVE_RECHECK_MEMBER_CHUNK: 200,
    // lib/db/ops.ts's own refusals: a SecurityDenial in the same words, not found anywhere or another org's.
    verifyOperationAccess: async (operationId: string, org: string) => {
        const { SecurityDenial } = await import('../lib/errors');
        if (operationId !== OP) throw new SecurityDenial('Operation not found or access denied.', { auditEvent: 'authz.not_found.denied', fields: { organizationId: org, operationId } });
        if (!h.reach.has(org)) throw new SecurityDenial('Operation not found or access denied.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId: org, operationId, hostOrgId: ORG_A } });
        return { isJoint: org !== ORG_A, hostOrgId: ORG_A };
    },
    // The board's admission verdict (lib/db/ops.ts operationBoardVerdict: getOperationById's access decision, read lean).
    operationBoardVerdict: async () => {
        const hook = h.duringBoardAdmit;
        if (hook) {
            h.duringBoardAdmit = null;
            await hook();
        }
        if (h.projection === 'fault') throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
        return h.projection === 'none' ? 'none' : h.projection === 'stub' ? 'stub' : 'full';
    },
    updateBoardElement: async () => h.persisted,
    broadcastBoardUpdate: async (...args: unknown[]) => { h.sentUpdates.push(args); },
}));
// The action's write guard and guest keys pass through (tests/opPhaseRules holds the guard itself).
vi.mock('../lib/db/opPhase.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    loadOpForWrite: async (input: { operationId: string; callerOrg: string }) => ({ operationId: input.operationId, hostOrgId: ORG_A, callerOrg: input.callerOrg, op: { status: 'Active' } }),
}));
vi.mock('../lib/db/opGuests.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    withGuestTargets: async (_o: string, _h: string, _c: string, p: unknown) => p,
    guestKeysInAnswer: async (a: unknown) => a,
}));
// The real updateBoardElement writes to a stub.
vi.mock('../lib/db/common.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    const chain: any = {
        update: (row: Record<string, unknown>) => { h.supabaseUpdate = row; return chain; },
        eq: () => chain,
        select: async () => ({ data: [{ id: 5 }], error: null }),
    };
    return { ...actual, supabase: { from: () => chain } };
});

const services = await import('../api/services');
const { fullPermissionMap, perUserActionLimiter } = services;
const { handleLiveBoard } = await import('../api/liveBoard');
const { handleLive } = await import('../api/live');
const { LiveHub, liveHub } = await import('../lib/live/hub');
const recheck = await import('../lib/live/recheck');
const { operationActions } = await import('../api/actions/operations');
const ops = await import('../lib/db/ops');
const { OPERATION_ACTION_RULES } = await import('../lib/operations/phase');
const { LIVE_NOT_FOUND_WORDS } = await import('../lib/liveWire');

const member = (id: number, over: Record<string, unknown> = {}) => ({
    id, organizationId: ORG_A, roleId: 2, permissions: ['operations:view'], role: 'Member', tokensValidFrom: null,
    discordId: `40000000000000000${id}`, auth_user_id: null, ...over,
});

function streamRes() {
    const sink = new FakeSink();
    const res: any = { statusCode: 0, body: undefined, headers: {} as Record<string, unknown>, writableLength: 0, headersSent: false };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { res.headers[k.toLowerCase()] = v; return res; };
    res.removeHeader = (k: string) => { delete res.headers[k.toLowerCase()]; };
    res.flushHeaders = () => { res.headersSent = true; };
    res.write = (c: string) => sink.write(c);
    res.end = () => sink.end();
    const listeners = new Map<string, Array<() => void>>();
    res.on = (event: string, cb: () => void) => { listeners.set(event, [...(listeners.get(event) ?? []), cb]); return res; };
    /** The response's own event (a client that went away: 'close'). */
    res.emit = (event: string) => { for (const cb of listeners.get(event) ?? []) cb(); };
    return { res, sink };
}

let hub = new LiveHub();

/** Open the board stream as member `id` from `org`'s host. */
async function board(id: number, opts: { org?: string; op?: string; address?: string } = {}) {
    h.ctx = { type: 'TENANT', organizationId: opts.org ?? ORG_A, ownerId: 'owner-auth', slug: 'x' };
    const { res, sink } = streamRes();
    const req = {
        method: 'GET',
        params: { operationId: opts.op ?? OP },
        headers: { 'x-myrsi-live': '1', host: 'x.myrsi.org', cookie: `myrsi_session=m${id}` },
        socket: { remoteAddress: opts.address ?? `198.51.100.${id}` },
    };
    await handleLiveBoard(req as never, res as never, hub);
    const stream = hub.streams(s => s.memberId === id && !!s.operationId).at(-1);
    return { status: res.statusCode, body: res.body, sink, stream };
}

beforeEach(() => {
    hub = new LiveHub();
    h.users = new Map([[5, member(5)], [6, member(6)], [7, member(7, { organizationId: ORG_B })]]);
    h.opsOn = true;
    h.reach = new Set([ORG_A]);
    h.projection = 'full';
    h.persisted = undefined;
    h.sentUpdates = [];
    h.supabaseUpdate = null;
    h.duringAdmission = null;
    h.duringBoardAdmit = null;
    h.rejudgeGate = null;
    h.rejudgeFails = false;
    h.audits = [];
    perUserActionLimiter._reset();
});
afterEach(() => {
    hub.resetForTests();
});

describe('operation:board_admit takes get_board_channel\'s places, and get_board_channel is retired', () => {
    it('operations:view in the permission map, a read rule, lock-exempt (the pause leaves streams alone)', () => {
        expect(fullPermissionMap['operation:board_admit']).toBe('operations:view');
        expect(fullPermissionMap['operation:get_board_channel']).toBeUndefined();
        expect(OPERATION_ACTION_RULES['operation:get_board_channel']).toBeUndefined();
        expect(services.RETIRED_ACTION_WORDS['operation:get_board_channel']).toBe(services.BOARD_CHANNEL_RETIRED_WORDS);
        expect(OPERATION_ACTION_RULES['operation:board_admit']).toMatchObject({ cls: 'read', hostOnly: false, staffOnly: false });
        expect(services.isLockExemptAction('operation:board_admit')).toBe(true);
    });
});

describe('the door admits through the dispatcher\'s gates', () => {
    it('a member with operations:view on their org\'s operation: 200, `ready`, a board stream for that operation', async () => {
        const opened = await board(5);
        expect(opened.status).toBe(200);
        expect(opened.sink.controls()[0]).toEqual({ control: 'ready', data: { heartbeatMs: 25_000 } });
        expect(opened.stream).toMatchObject({ operationId: OP, orgId: ORG_A, staff: false });
    });

    it.each([
        ['a Client (by the system Client role id)', () => { h.users.set(5, member(5, { roleId: CLIENT_ROLE })); }, 403],
        ['a member without operations:view', () => { h.users.set(5, member(5, { permissions: ['request:view'] })); }, 403],
        ['the Operations switch off', () => { h.opsOn = false; }, 403],
        ['an operation the projection shows only as a PIN stub', () => { h.projection = 'stub'; }, 404],
        ['an operation the projection hides', () => { h.projection = 'none'; }, 404],
        ['an operation of another org that is not an accepted ally', () => { h.reach = new Set([ORG_B]); }, 404],
    ])('%s is refused, with the dispatcher\'s answer and no stream', async (_n, arrange, status) => {
        arrange();
        const opened = await board(5);
        expect(opened.status).toBe(status);
        expect(opened.stream).toBeUndefined();
        expect(opened.sink.chunks).toEqual([]);
        expect(hub.size).toBe(0);
    });

    it('an id that is not an operation id is 404, before any admission', async () => {
        const opened = await board(5, { op: 'not-an-op' });
        expect(opened.status).toBe(404);
        expect(hub.size).toBe(0);
        // The bare words the board never prints (tests/opBoardLive.test.tsx), from both of the door's own 404s.
        expect(opened.body).toEqual({ message: LIVE_NOT_FOUND_WORDS });
        h.ctx = { type: 'UNKNOWN' };
        const { res } = streamRes();
        await handleLive({ method: 'GET', headers: { 'x-myrsi-live': '1', host: 'x.myrsi.org', cookie: 'myrsi_session=m5' }, socket: {} } as never, res as never, hub);
        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({ message: LIVE_NOT_FOUND_WORDS });
    });

    it('no live header: 400, as the org stream', async () => {
        h.ctx = { type: 'TENANT', organizationId: ORG_A };
        const { res } = streamRes();
        await handleLiveBoard({ method: 'GET', params: { operationId: OP }, headers: { host: 'x.myrsi.org', cookie: 'myrsi_session=m5' }, socket: {} } as never, res as never, hub);
        expect(res.statusCode).toBe(400);
    });
});

describe('joint operations and the deltas', () => {
    it('an accepted ally\'s viewer is admitted in their own org and found by operation id; deltas reach both orgs\' admitted streams only', async () => {
        h.reach = new Set([ORG_A, ORG_B]);
        const host = await board(5);
        const ally = await board(7, { org: ORG_B });
        expect(ally.status).toBe(200);
        expect(ally.stream?.orgId).toBe(ORG_B);
        expect(hub.boardStreamsOf(OP)).toHaveLength(2);
        hub.publishBoard(OP, { operationId: OP, op: 'delete', elementId: 3 });
        for (const s of [host, ally]) expect(s.sink.signals()).toEqual([{ event: 'board_element_update', payload: { operationId: OP, op: 'delete', elementId: 3 } }]);
    });

    it('the board stream hears no org signal, and an org stream hears no board delta', async () => {
        const opened = await board(5);
        const orgSink = new FakeSink();
        hub.open({ orgId: ORG_A, memberId: 6, sessionIssuedAtMs: 1, expiresAtMs: Date.now() + 60_000, address: '198.51.100.60', staff: true, passesWindow: false }, orgSink);
        hub.publish(`db-changes-${ORG_A}`, 'request_update', { id: 'r1' });
        hub.publish(`db-staff-${ORG_A}`, 'operation_update', { id: OP });
        hub.publishBoard(OP, { operationId: OP, op: 'delete', elementId: 3 });
        expect(opened.sink.events()).toEqual(['board_element_update']);
        expect(orgSink.events()).toEqual(['request_update', 'operation_update']);
    });

    it('a message over 16 KB goes as a board resync (the board re-reads)', async () => {
        const opened = await board(5);
        hub.publishBoard(OP, { operationId: OP, op: 'add', element: { id: 9, label: 'x'.repeat(17 * 1024) } });
        expect(opened.sink.signals()).toEqual([]);
        expect(opened.sink.controls().at(-1)).toEqual({ control: 'resync' });
    });

    it('an update carries what the write persisted, never the client\'s raw data: the action, the write and both paths', async () => {
        // The action hands on updateBoardElement's answer.
        h.persisted = { label: 'Alpha', posX: 3 };
        const update = operationActions['operation:update_board_element'] as (p: unknown) => Promise<unknown>;
        await update({ operationId: OP, elementId: 5, data: { label: 'Alpha', posX: 3, smuggled: '<script>' }, userId: 5, organizationId: ORG_A, user: member(5) });
        expect(h.sentUpdates).toEqual([[OP, 5, { label: 'Alpha', posX: 3 }]]);

        // The write answers exactly its allowlist, by the client's names.
        const persisted = await ops.updateBoardElement(5, { label: 'Alpha', posX: 3, smuggled: '<script>', organization_id: 'other' }, OP);
        expect(persisted).toEqual({ label: 'Alpha', posX: 3 });
        expect(h.supabaseUpdate).toEqual({ label: 'Alpha', pos_x: 3 });

        // The admitted stream carries it (lib/db/ops.ts hands it to the process's hub), and nothing else does.
        hub = liveHub;
        const opened = await board(5);
        await ops.broadcastBoardUpdate(OP, 5, persisted ?? {});
        expect(opened.sink.signals()).toEqual([{ event: 'board_element_update', payload: { operationId: OP, op: 'update', elementId: 5, changes: { label: 'Alpha', posX: 3 } } }]);
    });

    it('an add relays only a well-formed echo nonce', async () => {
        hub = liveHub;
        const opened = await board(5);
        await ops.broadcastBoardAdd(OP, { id: 1 }, 'a1b2c3d4-0000-4000-8000-00000000000a');
        await ops.broadcastBoardAdd(OP, { id: 2 }, '<img src=x onerror=alert(1)>');
        expect(opened.sink.signals().map(s => s.payload.clientNonce)).toEqual(['a1b2c3d4-0000-4000-8000-00000000000a', undefined]);
    });
});

describe('re-judged every 30 s and on the operation\'s room', () => {
    it('the board pass runs the admission again: a viewer who lost operations:view ends (`access`), another stays', async () => {
        const five = await board(5);
        const six = await board(6);
        expect(hub.boardStreamsOf(OP)).toHaveLength(2);
        h.users.set(5, member(5, { permissions: [] }));
        await recheck.boardPass(hub);
        const last = five.sink.controls().at(-1);
        expect(five.sink.ended).toBe(true);
        expect(last).toEqual({ control: 'end', data: { reason: 'access' } });
        expect(six.sink.ended).toBe(false);
    });

    it('an ally whose access ended is ended at the room check; the host\'s viewer stays', async () => {
        h.reach = new Set([ORG_A, ORG_B]);
        const host = await board(5);
        const ally = await board(7, { org: ORG_B });
        h.reach = new Set([ORG_A]);
        await recheck.onRoomCheck(ORG_A, `op-radio-${OP}`, hub);
        expect(ally.sink.controls().at(-1)).toEqual({ control: 'end', data: { reason: 'access' } });
        expect(host.sink.ended).toBe(false);
    });

    it('the Operations switch turned off ends the org\'s board streams at the org check', async () => {
        const five = await board(5);
        h.opsOn = false;
        await recheck.onOrgCheck(ORG_A, hub);
        expect(five.sink.controls().at(-1)).toEqual({ control: 'end', data: { reason: 'access' } });
    });
});

describe('the re-judging never runs on the viewer\'s own throttle', () => {
    /** The viewer's own requests have spent their action bucket (150 a minute, u:<id>). */
    const spend = (id: number, n = 200) => { for (let i = 0; i < n; i++) perUserActionLimiter.check(`u:${id}`); };

    it('a viewer moved to the Client role is ended at the cut while their bucket is spent, and hears no later delta', async () => {
        const five = await board(5);
        expect(five.status).toBe(200);
        h.users.set(5, member(5, { roleId: CLIENT_ROLE }));
        spend(5);
        await recheck.onCutOff(ORG_A, [5], hub);
        expect(five.sink.controls().at(-1)).toEqual({ control: 'end', data: { reason: 'access' } });
        hub.publishBoard(OP, { operationId: OP, op: 'add', element: { id: 77, label: 'Rally point' } });
        expect(five.sink.signals()).toEqual([]);
    });

    it('an ally whose joint access ended is ended at the room check while their bucket is spent (the host\'s deltas stop)', async () => {
        h.reach = new Set([ORG_A, ORG_B]);
        const ally = await board(7, { org: ORG_B });
        expect(ally.status).toBe(200);
        h.reach = new Set([ORG_A]);
        spend(7);
        await recheck.onRoomCheck(ORG_A, `op-radio-${OP}`, hub);
        expect(ally.sink.controls().at(-1)).toEqual({ control: 'end', data: { reason: 'access' } });
        hub.publishBoard(OP, { operationId: OP, op: 'update', elementId: 3, changes: { label: 'Host only' } });
        expect(ally.sink.signals()).toEqual([]);
    });

    it('the board pass spends nothing of the member\'s bucket; the door\'s open still does, and is refused when it is spent', async () => {
        const five = await board(5);
        spend(5, 149 - 1);              // the open spent one: one left
        await recheck.boardPass(hub);
        await recheck.boardPass(hub);
        expect(five.sink.ended).toBe(false);
        expect(perUserActionLimiter.check('u:5').ok).toBe(true);   // the 150th, still the member's own
        const again = await board(5, { address: '198.51.100.55' });
        expect(again.status).toBe(429);
    });
});

describe('a cut that lands while the door is admitting', () => {
    /** Open the org stream (GET /api/live) as member `id`. */
    async function orgStream(id: number) {
        h.ctx = { type: 'TENANT', organizationId: ORG_A, ownerId: 'owner-auth', slug: 'x' };
        const { res, sink } = streamRes();
        const req = { method: 'GET', headers: { 'x-myrsi-live': '1', host: 'x.myrsi.org', cookie: `myrsi_session=m${id}` }, socket: { remoteAddress: `198.51.100.${id}` } };
        await handleLive(req as never, res as never, hub);
        return { status: res.statusCode, sink, stream: hub.streams(s => s.memberId === id && !s.operationId).at(-1) };
    }

    const moveToClientMidAdmission = (id: number) => {
        h.duringAdmission = async () => {
            h.users.set(id, member(id, { roleId: CLIENT_ROLE }));
            await recheck.onCutOff(ORG_A, [id], hub);     // finds no stream yet: the door is still admitting
        };
    };

    const staffSignal = (id: number) => hub.publish(`db-staff-${ORG_A}`, 'hr_update', { id });
    /** The staff signals a stream heard, by id. */
    const heard = (sink: FakeSink) => sink.signals().filter(x => x.event === 'hr_update').map(x => (x.payload as { id: number }).id);

    // The hub knows the cut began, so the door gives no staff on the read it may have passed: not even at the open.
    it.each([
        ['reads', (): void => undefined],
        ['is slow', (): void => { h.rejudgeGate = new Promise<void>(() => undefined); }],
        ['cannot read', (): void => { h.rejudgeFails = true; }],
    ] as const)('a member made a Client mid-admission hears no staff signal from the open on (the judgement at the open %s)', async (_name, arrange) => {
        h.duringAdmission = async () => {
            h.users.set(5, member(5, { roleId: CLIENT_ROLE }));
            await recheck.onCutOff(ORG_A, [5], hub);     // it answers: it finds no stream yet
            arrange();
        };
        const opened = await orgStream(5);
        expect(opened.status).toBe(200);
        staffSignal(41);
        await new Promise((r) => setTimeout(r, 20));
        staffSignal(42);
        expect(heard(opened.sink)).toEqual([]);
        expect(opened.stream?.staff).toBe(false);
        // The base signals are theirs throughout; the request board's news never was (a Client reads no board).
        hub.publish(`db-changes-${ORG_A}`, 'duty_update', { id: 'r1' });
        hub.publish(`db-staff-${ORG_A}`, 'new_request', { id: 'r2' });
        expect(opened.sink.events()).toEqual(['duty_update']);
        expect(opened.stream?.requestBoard).toBe(false);
    });

    it('a member still staff when someone else is cut mid-admission: staff from the judgement at the open, with one resync', async () => {
        let release: () => void = () => undefined;
        h.duringAdmission = async () => {
            await recheck.onCutOff(ORG_A, [6], hub);
            h.rejudgeGate = new Promise<void>((r) => { release = r; });
        };
        const opened = await orgStream(5);
        expect(opened.stream?.staff).toBe(false);
        staffSignal(41);     // missed: the resync re-reads it
        release();
        await vi.waitFor(() => expect(opened.stream?.staff).toBe(true));
        staffSignal(42);
        await new Promise((r) => setTimeout(r, 20));
        expect(heard(opened.sink)).toEqual([42]);
        expect(opened.sink.controls().map(c => c.control)).toEqual(['ready', 'resync']);
    });

    it('the judgement at the open could not tell: a member still staff has the signals at the next pass that reads, with one resync', async () => {
        h.duringAdmission = async () => {
            await recheck.onCutOff(ORG_A, [6], hub);
            h.rejudgeFails = true;
        };
        const opened = await orgStream(5);
        await vi.waitFor(() => expect(opened.stream?.holds).toBe(1));
        expect(opened.stream?.staff).toBe(false);
        h.rejudgeFails = false;
        await recheck.minutePass(hub);
        expect(opened.stream?.staff).toBe(true);
        expect(opened.sink.controls().map(c => c.control)).toEqual(['ready', 'resync']);
    });

    it('the board stream is judged again at the open: a member made a Client mid-admission is ended (`access`)', async () => {
        moveToClientMidAdmission(5);
        const opened = await board(5);
        expect(opened.status).toBe(200);
        await vi.waitFor(() => expect(opened.sink.controls().at(-1)).toEqual({ control: 'end', data: { reason: 'access' } }));
    });

    const delta = (id: number) => hub.publishBoard(OP, { operationId: OP, op: 'add', element: { id, label: 'Rally point' } });
    /** The board deltas a stream heard, by the mark's id. */
    const marks = (sink: FakeSink) => sink.signals().map(x => (x.payload as { element: { id: number } }).element.id);

    // A board's deltas are row content: the door, knowing a cut has passed its admission, gives none on it, whatever becomes
    // of the judgement at the open.
    describe.each([['the member admission', 'duringAdmission'], ['the board admission', 'duringBoardAdmit']] as const)('a board opened on %s a cut passed', (_when, hook) => {
        it.each([
            ['reads', (): void => undefined],
            ['is slow', (): void => { h.rejudgeGate = new Promise<void>(() => undefined); }],
            ['cannot read', (): void => { h.rejudgeFails = true; }],
        ] as const)('a viewer made a Client hears no delta from the open on (the judgement at the open %s)', async (_name, arrange) => {
            h[hook] = async () => {
                h.users.set(5, member(5, { roleId: CLIENT_ROLE }));
                await recheck.onCutOff(ORG_A, [5], hub);     // it answers: it finds no stream yet
                arrange();
            };
            const opened = await board(5);
            expect(opened.status).toBe(200);
            delta(1);
            await new Promise((r) => setTimeout(r, 20));
            delta(2);
            h.rejudgeGate = null;
            h.rejudgeFails = false;
            await recheck.boardPass(hub);
            delta(3);
            expect(marks(opened.sink)).toEqual([]);
            expect(opened.sink.controls()).toEqual([{ control: 'ready', data: { heartbeatMs: 25_000 } }, { control: 'end', data: { reason: 'access' } }]);
            expect(hub.size).toBe(0);
        });

        it('a viewer still admitted (someone else was cut): the deltas from the judgement at the open, with one resync', async () => {
            let release: () => void = () => undefined;
            h[hook] = async () => {
                await recheck.onCutOff(ORG_A, [6], hub);
                h.rejudgeGate = new Promise<void>((r) => { release = r; });
            };
            const opened = await board(5);
            delta(1);     // missed: the resync re-reads it
            expect(marks(opened.sink)).toEqual([]);
            release();
            await vi.waitFor(() => expect(opened.sink.controls().at(-1)).toEqual({ control: 'resync' }));
            delta(2);
            h.rejudgeGate = null;
            await recheck.boardPass(hub);
            delta(3);
            expect(marks(opened.sink)).toEqual([2, 3]);
            expect(opened.sink.controls().map(c => c.control)).toEqual(['ready', 'resync']);
        });

        it('a viewer still admitted, and the judgement at the open could not tell: the deltas from the next pass that reads, with one resync', async () => {
            h[hook] = async () => {
                await recheck.onCutOff(ORG_A, [6], hub);
                h.rejudgeFails = true;
            };
            const opened = await board(5);
            await vi.waitFor(() => expect(opened.stream?.holds).toBe(1));
            delta(1);
            h.rejudgeFails = false;
            await recheck.boardPass(hub);
            delta(2);
            expect(marks(opened.sink)).toEqual([2]);
            expect(opened.sink.controls().map(c => c.control)).toEqual(['ready', 'resync']);
            expect(opened.stream?.holds).toBe(0);
        });
    });

    it('the judgement at the open keeps the member and cannot read the operation: still no delta, and the pass that hides it ends the board', async () => {
        let release: () => void = () => undefined;
        h.duringAdmission = async () => {
            await recheck.onCutOff(ORG_A, [6], hub);
            h.rejudgeGate = new Promise<void>((r) => { release = r; });
        };
        const opened = await board(5);
        h.projection = 'fault';
        release();
        await vi.waitFor(() => expect(opened.stream?.holds).toBe(1));
        delta(1);
        h.rejudgeGate = null;
        h.projection = 'none';
        await recheck.boardPass(hub);
        expect(marks(opened.sink)).toEqual([]);
        expect(opened.sink.controls().map(c => c.control)).toEqual(['ready', 'end']);
    });

    it('an ally removed from the operation mid-admission hears no delta, and after two holds goes back through the door', async () => {
        h.reach = new Set([ORG_A, ORG_B]);
        h.duringBoardAdmit = async () => {
            h.reach = new Set([ORG_A]);
            await recheck.onRoomCheck(ORG_A, `op-radio-${OP}`, hub);
            h.rejudgeFails = true;
        };
        const opened = await board(7, { org: ORG_B });
        expect(opened.status).toBe(200);
        delta(1);
        await vi.waitFor(() => expect(opened.stream?.holds).toBe(1));
        delta(2);
        await recheck.boardPass(hub);
        delta(3);
        expect(marks(opened.sink)).toEqual([]);
        expect(opened.sink.controls().map(c => c.control)).toEqual(['ready', 'reconnect']);
        expect(hub.size).toBe(0);
    });

    // The judgement at the open read the member's row before a second cut: its keep applies (it is newer than the door's
    // verdict) and gives no delta, because a newer judgement of the stream has begun.
    it.each([
        ['is still out', (): void => { h.rejudgeGate = new Promise<void>(() => undefined); }],
        ['could only hold', (): void => { h.rejudgeGate = null; h.rejudgeFails = true; }],
    ] as const)('a keep that read before a second cut gives no delta while that cut %s', async (_name, arrange) => {
        let release: () => void = () => undefined;
        h.duringAdmission = async () => {
            await recheck.onCutOff(ORG_A, [6], hub);
            h.rejudgeGate = new Promise<void>((r) => { release = r; });
        };
        const opened = await board(5);
        const atTheDoor = opened.stream?.verdictSeq ?? 0;
        await new Promise((r) => setTimeout(r, 10));     // it has read the row and waits on the bans
        h.users.set(5, member(5, { roleId: CLIENT_ROLE }));
        arrange();
        void recheck.onCutOff(ORG_A, [5], hub);
        await new Promise((r) => setTimeout(r, 10));
        h.rejudgeFails = false;
        release();
        await vi.waitFor(() => expect(opened.stream?.verdictSeq).toBeGreaterThan(atTheDoor));
        delta(1);
        expect(marks(opened.sink)).toEqual([]);
        expect(opened.sink.controls().map(c => c.control)).toEqual(['ready']);
        // The next pass that reads ends it.
        h.rejudgeGate = null;
        await recheck.boardPass(hub);
        expect(opened.sink.controls().at(-1)).toEqual({ control: 'end', data: { reason: 'access' } });
        expect(marks(opened.sink)).toEqual([]);
    });

    it('a sign-out while the door admits ends the org stream at the open (`signed_out`), before it hears anything', async () => {
        h.duringAdmission = async () => { hub.endMemberStreams(ORG_A, 5, 'signed_out'); };
        const opened = await orgStream(5);
        expect(opened.status).toBe(200);
        expect(opened.sink.controls()).toEqual([{ control: 'end', data: { reason: 'signed_out' } }]);
        expect(opened.sink.ended).toBe(true);
        expect(hub.size).toBe(0);
    });

    it('a manager\'s revoke while the board door admits ends the board stream at the open (`revoked`)', async () => {
        h.duringAdmission = async () => { hub.endMemberStreams(ORG_A, 5, 'revoked'); };
        const opened = await board(5);
        expect(opened.status).toBe(200);
        expect(opened.sink.controls()).toEqual([{ control: 'end', data: { reason: 'revoked' } }]);
        expect(hub.size).toBe(0);
    });

    it('a caller who went away while the door admitted is never opened into the hub (no slot held)', async () => {
        h.ctx = { type: 'TENANT', organizationId: ORG_A, ownerId: 'owner-auth', slug: 'x' };
        const { res, sink } = streamRes();
        h.duringAdmission = async () => { res.emit('close'); };
        const req = { method: 'GET', headers: { 'x-myrsi-live': '1', host: 'x.myrsi.org', cookie: 'myrsi_session=m5' }, socket: { remoteAddress: '198.51.100.5' } };
        await handleLive(req as never, res as never, hub);
        expect(hub.size).toBe(0);
        expect(res.headersSent).toBe(false);
        expect(sink.chunks).toEqual([]);
        // The same caller staying: the stream opens.
        const stays = await orgStream(5);
        expect(stays.stream).toBeDefined();
        expect(hub.size).toBe(1);
    });

    // keyless-a2 verify LOW 1: the client aborts an open 10 s after asking; a door still admitting must not then hold a slot
    // and, past the session's cap, end that session's oldest stream as `replaced`.
    it.each([
        ['the org door', 'org', 'admission'],
        ['the board door, in the member admission', 'board', 'admission'],
        ['the board door, in the board admission', 'board', 'board'],
    ] as const)('%s: an open aborted mid-admission evicts nobody at the session cap, and takes no slot', async (_name, door, when) => {
        const six = [] as Array<Awaited<ReturnType<typeof orgStream>>>;
        for (let i = 0; i < 6; i++) six.push(await orgStream(5));
        expect(hub.size).toBe(6);
        h.ctx = { type: 'TENANT', organizationId: ORG_A, ownerId: 'owner-auth', slug: 'x' };
        const { res, sink } = streamRes();
        const leaves = async () => { res.emit('close'); };
        if (when === 'admission') h.duringAdmission = leaves; else h.duringBoardAdmit = leaves;
        const req = { method: 'GET', params: { operationId: OP }, headers: { 'x-myrsi-live': '1', host: 'x.myrsi.org', cookie: 'myrsi_session=m5' }, socket: { remoteAddress: '198.51.100.5' } };
        await (door === 'org' ? handleLive : handleLiveBoard)(req as never, res as never, hub);
        expect(h.duringAdmission ?? h.duringBoardAdmit).toBeNull();
        expect(res.headersSent).toBe(false);
        expect(sink.chunks).toEqual([]);
        expect(hub.size).toBe(6);
        for (const s of six) expect(s.sink.ended).toBe(false);
        // One that stays is the seventh: it opens, and the oldest makes way.
        const seventh = door === 'org' ? await orgStream(5) : await board(5);
        expect(seventh.status).toBe(200);
        expect(six[0].sink.controls().at(-1)).toEqual({ control: 'end', data: { reason: 'replaced' } });
        expect(hub.size).toBe(6);
    });

    it('no cut since the admission began: the open is not judged again', async () => {
        const opened = await orgStream(5);
        expect(opened.stream?.staff).toBe(true);
        await new Promise((r) => setTimeout(r, 10));
        expect(opened.stream?.staff).toBe(true);
        expect(opened.sink.ended).toBe(false);
        // The board alike: its deltas from the open, and no pass adds a resync.
        const onBoard = await board(6);
        delta(1);
        await recheck.boardPass(hub);
        delta(2);
        expect(marks(onBoard.sink)).toEqual([1, 2]);
        expect(onBoard.sink.controls().map(c => c.control)).toEqual(['ready']);
    });
});

// The dispatcher answered 500 both for "not yours" and for a database fault, so the board knocked for ever on a real
// refusal and one fault in the 30 s pass ended an admitted viewer for `access`. Now the refusal is the ONE 404 in the same
// words with its one audit record, a fault is a 500 that holds, and the board's client is driven by the real door's answers
// here (no fake refusal list).
describe('a refusal stops the board, a fault holds it', () => {
    const NOT_FOUND = 'Operation not found or access denied.';

    it.each([
        ['a PIN stub', () => { h.projection = 'stub'; }, 'authz.not_found.denied'],
        ['an operation the projection hides', () => { h.projection = 'none'; }, 'authz.not_found.denied'],
        ['another org\'s operation, not an accepted ally', () => { h.reach = new Set([ORG_B]); }, 'authz.cross_org.denied'],
        ['an operation that does not exist', () => undefined, 'authz.not_found.denied'],
    ])('%s: the ONE 404 in the same words, one audit record', async (name, arrange, event) => {
        arrange();
        const opened = await board(5, name === 'an operation that does not exist' ? { op: '40000000-0000-4000-8000-0000000000ff' } : {});
        expect(opened.status).toBe(404);
        expect(opened.body).toMatchObject({ success: false, message: NOT_FOUND, code: 'OP_NOT_FOUND' });
        expect(Object.keys(opened.body as object).sort()).toEqual(['code', 'message', 'requestId', 'success']);
        expect(h.audits.filter(a => a.action === 'operation:board_admit')).toHaveLength(1);
        expect(h.audits.filter(a => a.action === 'operation:board_admit')[0]).toMatchObject({ event, outcome: 'denied' });
        expect(hub.size).toBe(0);
    });

    it('a database fault at the door is a 500 with no stream and no audit record (could not tell, never a refusal)', async () => {
        h.projection = 'fault';
        const opened = await board(5);
        expect(opened.status).toBe(500);
        expect(opened.stream).toBeUndefined();
        expect(h.audits.filter(a => a.action === 'operation:board_admit')).toEqual([]);
    });

    it('a transient fault in the board pass holds an admitted viewer; two in a row send it back through the door, never `access`', async () => {
        const five = await board(5);
        expect(five.status).toBe(200);
        h.projection = 'fault';
        await recheck.boardPass(hub);
        expect(five.sink.ended).toBe(false);
        h.projection = 'full';
        await recheck.boardPass(hub);
        expect(five.sink.ended).toBe(false);
        h.projection = 'fault';
        await recheck.boardPass(hub);
        await recheck.boardPass(hub);
        expect(five.sink.ended).toBe(true);
        expect(five.sink.controls().at(-1)).toEqual({ control: 'reconnect' });
        expect(five.sink.controls().some(c => c.control === 'end')).toBe(false);
    });

    it('the real door\'s refusal stops the board\'s client after one knock; the door\'s fault is retried', async () => {
        const { createLiveClient } = await import('../lib/liveClient');
        const { LIVE_BOARD_REFUSALS, LIVE_BOARD_PATH } = await import('../lib/liveWire');
        // The door's answer, made by the real door and dispatcher, handed to the client as its fetch's response.
        const doorAnswer = async () => {
            const opened = await board(5);
            const res = { status: opened.status, ok: false, body: null, headers: { get: () => null }, json: async () => opened.body };
            return { ...res, clone: () => res } as unknown as Response;
        };
        const drive = async () => {
            let knocks = 0;
            const ends: Array<{ why: string; words?: string }> = [];
            vi.useFakeTimers();
            const client = createLiveClient({
                path: `${LIVE_BOARD_PATH}/${OP}`,
                refusals: LIVE_BOARD_REFUSALS,
                fetch: (async () => { knocks += 1; return doorAnswer(); }) as unknown as typeof fetch,
                random: () => 0.5,
                onRecover: () => undefined,
                onDegradedRead: () => undefined,
                onSessionEnd: (why, words) => { ends.push({ why, words }); },
                onPlatformClosed: () => undefined,
            });
            try {
                client.start();
                await vi.advanceTimersByTimeAsync(10 * 60_000);
                return { knocks, ends, state: client.state() };
            } finally {
                client.stop();
                vi.useRealTimers();
            }
        };

        h.projection = 'stub';
        const refused = await drive();
        expect(refused.knocks).toBe(1);
        expect(refused.ends).toEqual([{ why: 'forbidden', words: NOT_FOUND }]);
        expect(refused.state).toBe('closed');

        h.projection = 'fault';
        const faulted = await drive();
        expect(faulted.ends).toEqual([]);
        expect(faulted.knocks).toBeGreaterThan(1);
    });
});

// No gate the suite drives reads a field the member read leaves out (a gate's catch would hide the throw: the record shows it).
beforeEach(() => { trippedReads.length = 0; });
afterEach(() => { expect(trippedReads).toEqual([]); });
