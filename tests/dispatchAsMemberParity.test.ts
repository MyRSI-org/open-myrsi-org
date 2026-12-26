// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SESSION_READ_OMITS } from '../lib/sessionUser';
import { carryTripwire, sessionTripwire } from './helpers/sessionTripwire';
import { mockRes, storedWindow } from './fixtures/maintenanceDispatcher';

// =============================================================================
// One dispatcher, two front doors. For each BOT_ACTIONS entry and each gate: the browser's POST through the real handler and the bot through
// dispatchBotAction reach the same real gates and answer the same status and body, because the gates are one function. The handlers are stand-ins that record
// what they were handed; the full suite holds the browser path, unchanged.
//
// Mutation-proved: each gate of dispatchAsMember taken out in turn (throttle, tenant check, ban, suspension, lock, pause, Client denial, the map, the lead's
// door), BOT_ACTIONS' check removed, the close's check in dispatchBotAction removed, the actor forcing removed, a token handed to the bot's handler.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const h = vi.hoisted(() => ({
    settings: {} as Record<string, unknown>,
    ctx: null as any,
    user: null as any,
    ban: null as any,
    banThrows: false,
    enforcement: null as any,
    enforcementThrows: false,
    client: false,
    leadCovers: false,
    moduleOn: true,
    ran: [] as Array<{ action: string; payload: any; token: unknown }>,
    audits: [] as any[],
    resolved: [] as any[],
    throwFromHandler: null as unknown,
    handlerAnswer: { ok: true } as unknown,
    consoleLines: [] as unknown[][],
    snapshots: [] as Array<{ org: unknown; action: string; handlersRun: number }>,
    SNAPSHOT: { before: 'the stored blob' },
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx, contextForOrg: async () => h.ctx }));
// The org's audit log (058): what the dispatcher hands the console recorder, and when.
vi.mock('../lib/db/auditLog.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    recordConsoleChange: async (...args: unknown[]) => { h.consoleLines.push(args); },
    consoleAuditBefore: async (org: unknown, action: string) => { h.snapshots.push({ org, action, handlersRun: h.ran.length }); return h.SNAPSHOT; },
}));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id ?? 5 }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db', () => ({
    ADMIN_ROLE_TIER: 4,
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => h.settings,
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    // The session's member as the lean read hands it (a read of a dropped field throws: tests/helpers/sessionTripwire.ts).
    getUserById: async () => sessionTripwire(h.user, SESSION_READ_OMITS),
    getUserByAuthId: async () => h.user,
    liveMemberDiscordId: async () => h.user?.discordId ?? null,
    resolveActingUser: async (u: any) => { h.resolved.push(u); return carryTripwire(u, { ...u, permissions: [...(u.permissions ?? []), ...(u.officeOnly ?? [])] }); },
    hasFeature: async () => true,
    isModuleOn: async () => h.moduleOn,
    isGovernmentEnabled: async () => h.moduleOn,
    getOrgFeatures: async () => ({}),
    isClientCaller: async () => h.client,
    findActiveBan: async () => {
        if (h.banThrows) throw new Error('down');
        return h.ban;
    },
    getOrgEnforcement: async () => {
        if (h.enforcementThrows) throw new Error('down');
        return h.enforcement;
    },
    commsUnitLeadCovers: async () => h.leadCovers,
}));

const ran = (action: string) => async (payload: any, token: unknown) => {
    h.ran.push({ action, payload, token });
    if (h.throwFromHandler) throw h.throwFromHandler;
    return h.handlerAnswer;
};
vi.mock('../api/actions/duty', () => ({ dutyActions: { 'duty:start': ran('duty:start'), 'duty:end': ran('duty:end') } }));
vi.mock('../api/actions/requests', () => ({ requestActions: { 'request:accept': ran('request:accept') } }));
vi.mock('../api/actions/comms', () => ({ commsActions: { 'comms:move': ran('comms:move'), 'comms:board': ran('comms:board') } }));
vi.mock('../api/actions/eam', () => ({ eamActions: { 'broadcast:eam_ack': ran('broadcast:eam_ack') } }));
vi.mock('../api/actions/admin', () => ({ adminActions: { 'admin:update_user': ran('admin:update_user') } }));
vi.mock('../api/actions/quartermaster', () => ({ quartermasterActions: { 'qm:create_catalog_item': ran('qm:create_catalog_item') } }));

const services = await import('../api/services');
const handler = services.default;
const { BOT_ACTIONS, dispatchAsMember, dispatchBotAction, fullPermissionMap, isLockExemptAction, perUserActionLimiter } = services;
const { answerRecorder, refusalWords } = await import('../lib/commsBot/reply');
const { BOT_CLOSED, BOT_REFUSAL, BOT_SOMETHING_WRONG } = await import('../lib/commsBot/words');

const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const PERM_OF = (action: string) => fullPermissionMap[action];
const holding = (...perms: string[]) => ({ id: 5, organizationId: ORG, roleId: 2, permissions: perms, role: 'Member', tokensValidFrom: null, discordId: '300000000000000003', auth_user_id: null });

const browser = async (action: string, payload: Record<string, unknown> = {}) => {
    const res = mockRes();
    await handler({ method: 'POST', body: { action, payload: { ...payload } }, headers: { cookie: 'myrsi_session=tok' } } as never, res);
    return { status: res.statusCode, body: res.body };
};
const bot = (action: string, payload: Record<string, unknown> = {}) =>
    dispatchBotAction({ ctx: h.ctx, user: sessionTripwire(h.user, SESSION_READ_OMITS), action, payload: { ...payload }, actorIp: '198.51.100.1' });

/** requestId is per call on a thrown error; nothing else may differ. */
const same = (a: { status: number; body: any }) => ({ status: a.status, body: a.body && typeof a.body === 'object' ? { ...a.body, requestId: undefined } : a.body });

/** Both doors, the same arrange: their answers equal, and whether the handler ran the same. */
async function bothDoors(action: string, arrange: () => void = () => undefined, payload: Record<string, unknown> = {}) {
    arrange();
    h.ran = [];
    const viaBrowser = await browser(action, payload);
    const ranBrowser = h.ran.length;
    h.ran = [];
    const viaBot = await bot(action, payload);
    const ranBot = h.ran.length;
    expect(same(viaBot)).toEqual(same(viaBrowser));
    expect(ranBot).toBe(ranBrowser);
    return { answer: viaBot, ran: ranBot };
}

beforeEach(() => {
    // Every case acts as the same member: a table this long would otherwise reach the throttle it also tests.
    perUserActionLimiter.prune(Number.MAX_SAFE_INTEGER);
    h.settings = {};
    h.ctx = { ...TENANT };
    h.user = holding();
    h.ban = null;
    h.banThrows = false;
    h.enforcement = { suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 10, memberLimit: 20, graceUntil: null };
    h.enforcementThrows = false;
    h.client = false;
    h.leadCovers = false;
    h.moduleOn = true;
    h.ran = [];
    h.audits = [];
    h.resolved = [];
    h.throwFromHandler = null;
    h.handlerAnswer = { ok: true };
    h.consoleLines = [];
    h.snapshots = [];
});

describe("the org's audit log: the dispatcher records a console change only after its handler succeeded", () => {
    it('a change that succeeded is handed over once, with the org, the member, the action, the payload and the answer', async () => {
        h.user = holding(PERM_OF('admin:update_user'));
        const r = await browser('admin:update_user', { targetUserId: 9 });
        expect(r.status).toBe(200);
        expect(h.consoleLines).toEqual([[ORG, 5, 'admin:update_user', expect.objectContaining({ targetUserId: 9 }), { ok: true }, h.SNAPSHOT]]);
    });

    it('reads what a blob save needs BEFORE the handler runs, and hands that read to the recorder', async () => {
        h.user = holding(PERM_OF('admin:update_user'));
        await browser('admin:update_user', { targetUserId: 9 });
        expect(h.snapshots).toEqual([{ org: ORG, action: 'admin:update_user', handlersRun: 0 }]);
        expect(h.ran).toHaveLength(1);
        expect(h.consoleLines[0][5]).toBe(h.SNAPSHOT);
    });

    it('a handler that threw, or a gate that refused, records nothing', async () => {
        h.user = holding(PERM_OF('admin:update_user'));
        h.throwFromHandler = new Error('no');
        expect((await browser('admin:update_user', { targetUserId: 9 })).status).toBe(500);
        h.throwFromHandler = null;
        h.user = holding();
        expect((await browser('admin:update_user', { targetUserId: 9 })).status).toBe(403);
        expect(h.consoleLines).toEqual([]);
    });
});

describe('BOT_ACTIONS', () => {
    it('is exactly the five the plan names, and the board for a dispatcher\'s /nets', () => {
        expect([...BOT_ACTIONS].sort()).toEqual(['broadcast:eam_ack', 'comms:board', 'comms:move', 'duty:end', 'duty:start', 'request:accept']);
    });

    it('each is a real, registered, mapped action', () => {
        for (const a of BOT_ACTIONS) {
            expect(Object.hasOwn(services.actions, a), a).toBe(true);
            expect(typeof fullPermissionMap[a], a).toBe('string');
        }
    });

    it('anything else is refused before any gate reads anything, and never runs', async () => {
        h.user = holding(...Object.values(fullPermissionMap));
        const answer = await bot('admin:update_user');
        expect(answer).toEqual({ status: 403, body: { message: 'Insufficient permissions' } });
        expect(h.ran).toEqual([]);
        expect(h.resolved).toEqual([]);
    });

    for (const proto of ['constructor', '__proto__', 'toString']) {
        it(`a name off the prototype (${proto}) is refused the same way`, async () => {
            expect((await bot(proto)).status).toBe(403);
            expect(h.ran).toEqual([]);
        });
    }
});

for (const action of ['duty:start', 'duty:end', 'request:accept', 'comms:move', 'comms:board', 'broadcast:eam_ack']) {
    const anyone = PERM_OF(action) === 'user:manage:self';
    const exempt = isLockExemptAction(action);
    const clientDenied = action !== 'request:accept';

    describe(`${action}, through the real gates on both doors`, () => {
        it('a holder runs it, once, with success', async () => {
            const { answer, ran: runs } = await bothDoors(action, () => { h.user = holding(PERM_OF(action)); });
            expect(answer).toEqual({ status: 200, body: { success: true, data: { ok: true } } });
            expect(runs).toBe(1);
        });

        it(anyone ? 'any member runs it: the map says so' : 'no permission: refused, and it never runs', async () => {
            const { answer, ran: runs } = await bothDoors(action);
            expect(answer.status).toBe(anyone ? 200 : 403);
            expect(runs).toBe(anyone ? 1 : 0);
            if (!anyone) {
                expect(answer.body).toEqual({ message: 'Insufficient permissions' });
                expect(h.audits.some((r) => r.event === 'authz.permission_denied' && r.action === action)).toBe(true);
            }
        });

        it('an office-granted permission holds on both: the gates read the set resolveActingUser answers', async () => {
            const { answer } = await bothDoors(action, () => { h.user = { ...holding(), officeOnly: [PERM_OF(action)] }; });
            expect(answer.status).toBe(200);
        });

        it('a member of another org: refused by the tenant check', async () => {
            const { answer, ran: runs } = await bothDoors(action, () => { h.user = { ...holding(PERM_OF(action)), organizationId: OTHER }; });
            expect(answer).toEqual({ status: 403, body: { message: 'Forbidden: You do not have access to this organization.' } });
            expect(runs).toBe(0);
        });

        it('banned: ORG_BANNED, and it never runs', async () => {
            const { answer, ran: runs } = await bothDoors(action, () => { h.user = holding(PERM_OF(action)); h.ban = { id: 'b', reason: 'r', expiresAt: null, bannedAt: 't' }; });
            expect(answer.status).toBe(403);
            expect((answer.body as any).code).toBe('ORG_BANNED');
            expect(runs).toBe(0);
        });

        it('a ban read failing: refused as a retryable fault', async () => {
            const { answer, ran: runs } = await bothDoors(action, () => { h.user = holding(PERM_OF(action)); h.banThrows = true; });
            expect(answer.status).toBe(503);
            expect((answer.body as any).code).toBe('BAN_CHECK_UNAVAILABLE');
            expect(runs).toBe(0);
        });

        it('a suspended org: ORG_SUSPENDED', async () => {
            const { answer, ran: runs } = await bothDoors(action, () => { h.user = holding(PERM_OF(action)); h.enforcement = { ...h.enforcement, suspended: true }; });
            expect((answer.body as any).code).toBe('ORG_SUSPENDED');
            expect(runs).toBe(0);
        });

        it(exempt ? 'a locked org: lock-exempt, it runs' : 'a locked org: ORG_LOCKED', async () => {
            const { answer, ran: runs } = await bothDoors(action, () => { h.user = holding(PERM_OF(action)); h.enforcement = { ...h.enforcement, locked: true, lockedSince: 't' }; });
            expect(answer.status).toBe(exempt ? 200 : 403);
            expect(runs).toBe(exempt ? 1 : 0);
            if (!exempt) expect((answer.body as any).code).toBe('ORG_LOCKED');
        });

        it(exempt ? 'the pause: lock-exempt, it runs' : 'the pause: PLATFORM_PAUSED, its words, and nobody passes on a command', async () => {
            const { answer, ran: runs } = await bothDoors(action, () => { h.user = holding(PERM_OF(action)); h.settings = { maintenance_window: storedWindow('paused') }; });
            expect(answer.status).toBe(exempt ? 200 : 403);
            expect(runs).toBe(exempt ? 1 : 0);
            if (!exempt) expect((answer.body as any).code).toBe('PLATFORM_PAUSED');
        });

        it(clientDenied ? 'a Client, whatever the role holds: refused by the role id' : 'a Client: the action\'s own permission decides, as on the browser', async () => {
            const { answer, ran: runs } = await bothDoors(action, () => { h.user = holding(PERM_OF(action)); h.client = true; });
            expect(answer.status).toBe(clientDenied ? 403 : 200);
            expect(runs).toBe(clientDenied ? 0 : 1);
            if (clientDenied) expect(answer.body).toEqual({ message: 'This area is not available to clients.' });
        });

        it('a module switched off: none of the five sits in an optional namespace, so both doors run it', async () => {
            const { answer } = await bothDoors(action, () => { h.user = holding(PERM_OF(action)); h.moduleOn = false; });
            expect(answer.status).toBe(200);
        });

        it('a thrown denial and a thrown fault answer alike', async () => {
            const { SecurityDenial } = await import('../lib/errors');
            const denied = await bothDoors(action, () => { h.user = holding(PERM_OF(action)); h.throwFromHandler = new SecurityDenial('Not in your org.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId: ORG } }); });
            expect((denied.answer.body as any).message).toBe('Not in your org.');
            const fault = await bothDoors(action, () => { h.throwFromHandler = Object.assign(new Error('relation users does not exist'), { code: '42P01' }); });
            expect((fault.answer.body as any).message).toBe('An internal server error occurred.');
        });

        it("a thrown plain PostgREST-shaped object (not an Error): the generic words and a requestId on both doors, never the database's message", async () => {
            const plain = { code: '23505', message: 'duplicate key value violates unique constraint "x_pkey"', details: 'Key (id)=(1) already exists.', hint: null };
            const viaBrowser = await (async () => { h.user = holding(PERM_OF(action)); h.throwFromHandler = plain; return browser(action); })();
            const { answer } = await bothDoors(action, () => { h.user = holding(PERM_OF(action)); h.throwFromHandler = plain; });
            for (const a of [viaBrowser, answer]) {
                expect(a.status).toBe(500);
                expect((a.body as any).message).toBe('An internal server error occurred.');
                expect((a.body as any).requestId).toEqual(expect.any(String));
                expect(JSON.stringify(a.body)).not.toMatch(/duplicate key|x_pkey|already exists/);
            }
        });
    });
}

describe("the lead's door", () => {
    it('comms:move: a lead with no comms:manage is let through to the handler, on both doors', async () => {
        const { answer, ran: runs } = await bothDoors('comms:move', () => { h.leadCovers = true; }, { targetUserIds: [9], roomName: 'radio-unit-1' });
        expect(answer.status).toBe(200);
        expect(runs).toBe(1);
    });

    it('it opens nothing else: a lead is still refused request:accept', async () => {
        const { answer } = await bothDoors('request:accept', () => { h.leadCovers = true; });
        expect(answer.status).toBe(403);
    });
});

describe('what only the bot\'s door adds', () => {
    it('a close refuses on the bot\'s door as on the browser\'s, in its words, and nothing runs (a command deferred before the close saves nothing after it)', async () => {
        const { answer, ran: runs } = await bothDoors('duty:start', () => { h.user = holding(PERM_OF('duty:start')); h.settings = { maintenance_mode: true, maintenance_scope: 'platform_wide' }; });
        expect(answer.status).toBe(503);
        expect((answer.body as any).code).toBe('PLATFORM_CLOSED');
        expect(runs).toBe(0);
        expect(h.resolved.length).toBe(0);
    });

    it('a command carries no session: the handler is handed no token, where the browser\'s is', async () => {
        h.user = holding(PERM_OF('duty:end'));
        await browser('duty:end');
        expect(h.ran[0].token).toBe('tok');
        h.ran = [];
        await bot('duty:end');
        expect(h.ran).toHaveLength(1);
        expect(h.ran[0].token).toBeUndefined();
    });

    it('the actor and the org are forced: a crafted payload names nobody', async () => {
        h.user = holding(PERM_OF('comms:move'));
        await bot('comms:move', { userId: 999, organizationId: OTHER, actorId: 999, adminId: 999, user: { id: 999 }, targetUserIds: [9] });
        const { payload } = h.ran[0];
        expect(payload.userId).toBe(5);
        expect(payload.organizationId).toBe(ORG);
        expect(payload.adminId).toBe(5);
        expect(payload.user.id).toBe(5);
        // A target is not an actor: it reaches the handler, which authorises it.
        expect(payload.targetUserIds).toEqual([9]);
    });

    it('the member is resolved once, inside, after the throttle and the tenant check', async () => {
        h.user = { ...holding(PERM_OF('duty:end')), organizationId: OTHER };
        await bot('duty:end');
        expect(h.resolved.length).toBe(0);
        h.user = holding(PERM_OF('duty:end'));
        await bot('duty:end');
        expect(h.resolved.length).toBe(1);
    });

    it('the per-user throttle is the same bucket as the browser\'s: both doors count, and the recorder takes its Retry-After', async () => {
        h.user = { ...holding(PERM_OF('duty:end')), id: 7777 };
        for (let i = 0; i < 149; i++) perUserActionLimiter.check('u:7777');
        expect((await bot('duty:end')).status).toBe(200);
        const refused = await bot('duty:end');
        expect(refused).toEqual({ status: 429, body: { message: 'Too many requests. Please slow down and try again shortly.' } });
        expect((await browser('duty:end')).status).toBe(429);
    });

    it('the feature gate is in the run: an optional namespace off refuses on dispatchAsMember itself', async () => {
        h.user = holding(PERM_OF('qm:create_catalog_item'));
        h.moduleOn = false;
        const res = answerRecorder();
        await dispatchAsMember({ ctx: h.ctx, user: h.user, action: 'qm:create_catalog_item', payload: {}, actorIp: undefined, reqSecure: true, token: undefined, platformSettings: {} as never, platformPhase: 'none', maintenanceNowMs: Date.now(), res });
        expect(res.recorded()).toEqual({ status: 403, body: { message: 'Quartermaster is not enabled for this organization.' } });
        expect(h.ran).toEqual([]);
    });
});

describe('the bot\'s handlers take no token', () => {
    afterEach(() => { vi.restoreAllMocks(); });
    it('each real handler declares one parameter, so a command with no session runs what a browser runs', async () => {
        const [duty, requests, comms, eam] = await Promise.all([
            vi.importActual<typeof import('../api/actions/duty')>('../api/actions/duty'),
            vi.importActual<typeof import('../api/actions/requests')>('../api/actions/requests'),
            vi.importActual<typeof import('../api/actions/comms')>('../api/actions/comms'),
            vi.importActual<typeof import('../api/actions/eam')>('../api/actions/eam'),
        ]);
        const real: Record<string, (...args: never[]) => unknown> = {
            'duty:start': duty.dutyActions['duty:start'],
            'duty:end': duty.dutyActions['duty:end'],
            'request:accept': requests.requestActions['request:accept'],
            'comms:move': comms.commsActions['comms:move'],
            'comms:board': comms.commsActions['comms:board'],
            'broadcast:eam_ack': eam.eamActions['broadcast:eam_ack'],
        };
        for (const a of BOT_ACTIONS) expect(real[a]?.length, a).toBe(1);
    });
});

describe('the words a member reads for an answer', () => {
    const ROWS: Array<[string, { status: number; body: unknown }, string | null]> = [
        ['a success', { status: 200, body: { success: true, data: {} } }, null],
        ['a bare 403 from the map', { status: 403, body: { message: 'Insufficient permissions' } }, BOT_REFUSAL],
        ['the Client denial', { status: 403, body: { message: 'This area is not available to clients.' } }, BOT_REFUSAL],
        ['the tenant check', { status: 403, body: { message: 'Forbidden: You do not have access to this organization.' } }, BOT_REFUSAL],
        ['a ban, whose body holds its reason', { status: 403, body: { code: 'ORG_BANNED', message: 'You are banned from this organization.', ban: { reason: 'r' } } }, BOT_REFUSAL],
        ['a suspension', { status: 403, body: { code: 'ORG_SUSPENDED', message: 'This organization has been suspended by the platform.' } }, BOT_REFUSAL],
        ['a 401', { status: 401, body: { message: 'Session expired.' } }, BOT_REFUSAL],
        ['the plan lock, the app\'s words', { status: 403, body: { code: 'ORG_LOCKED', message: 'This organization is over its plan member limit.' } }, 'This organization is over its plan member limit.'],
        ['the pause, the app\'s words', { status: 403, body: { code: 'PLATFORM_PAUSED', message: 'Saving is paused.' } }, 'Saving is paused.'],
        ['a module off, the app\'s words', { status: 403, body: { message: 'Finances is not enabled for this organization.' } }, 'Finances is not enabled for this organization.'],
        ['a BadRequest, the app\'s words', { status: 400, body: { success: false, message: 'Pick a net to move them to.' } }, 'Pick a net to move them to.'],
        ['a refused order, the app\'s words', { status: 409, body: { success: false, code: 'MOVE_REFUSED', message: 'They cannot join that net.' } }, 'They cannot join that net.'],
        ['a handler\'s own sentence', { status: 500, body: { success: false, message: 'This org does not run shifts.' } }, 'This org does not run shifts.'],
        ['the throttle', { status: 429, body: { message: 'Too many requests. Please slow down and try again shortly.' } }, 'Too many requests. Please slow down and try again shortly.'],
        ['an opaque fault', { status: 500, body: { success: false, message: 'An internal server error occurred.' } }, BOT_SOMETHING_WRONG],
        ['a 500 with no words', { status: 500, body: {} }, BOT_SOMETHING_WRONG],
        ['a read that failed', { status: 503, body: { code: 'BAN_CHECK_UNAVAILABLE', message: 'Unable to verify account status.' } }, BOT_SOMETHING_WRONG],
        ['the close', { status: 503, body: { code: 'PLATFORM_CLOSED', message: 'MyRSI is closed for maintenance until about 02:00 UTC.' } }, BOT_CLOSED],
        ['no answer at all', { status: 0, body: undefined }, BOT_SOMETHING_WRONG],
        ['Invalid action', { status: 400, body: { message: 'Invalid action' } }, BOT_SOMETHING_WRONG],
    ];
    for (const [what, answer, words] of ROWS) {
        it(`${what}: ${words === null ? 'nothing' : JSON.stringify(words)}`, () => {
            expect(refusalWords(answer)).toBe(words);
        });
    }
});
