// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
//   - LOW 8: a payload that is null, a list, a string, a number or a boolean is refused with 400 in words before any gate
//     or door reads it. Sent to a sample of door and plain actions as several viewers, nothing answers 500; an absent
//     payload still reaches the gates (403 for a viewer without the permission).
//   - Sweep item 4: an Error whose words start with our own identifier (`hrCases: 23505`) or carry no words answers the
//     generic words and a requestId; plain words still reach the caller; a refusal answers its own status. Words whose first
//     word only holds a colon (a permission or a place named first) are the caller's, not our lead (review fix, access MEDIUM 1).
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: null as any,
    decoded: null as any,
    user: null as any,
    clientIds: new Set<number>(),
    calls: 0,
    received: null as any,
    doorReads: 0,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => h.decoded, tokenIssuedAt: () => new Date(0) };
});
vi.mock('../lib/audit', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/audit')>();
    return { ...actual, securityAudit: vi.fn() };
});
vi.mock('../lib/db', () => ({
    isClientCaller: async (_org: string, u: { id: number }) => h.clientIds.has(u.id),
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    hasFeature: async () => true,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 0, memberLimit: null, graceUntil: null }),
    // The owner and leader doors: each read counted, each answering "not theirs".
    getOperationOwnerId: async () => { h.doorReads++; return null; },
    hasLiveRunGrant: async () => { h.doorReads++; return false; },
    getUnitLeaderId: async () => { h.doorReads++; return null; },
    commsUnitLeadCovers: async () => { h.doorReads++; return false; },
}));

const { spy } = vi.hoisted(() => ({ spy: async (payload: any) => { h.calls++; h.received = payload; return { ok: true }; } }));
vi.mock('../api/actions/operations', () => ({ operationActions: { 'operation:update': spy, 'operation:add_schedule_entry': spy } }));
vi.mock('../api/actions/requests', () => ({ requestActions: { 'request:add_responder': spy } }));
vi.mock('../api/actions/comms', () => ({ commsActions: { 'comms:move': spy } }));
vi.mock('../api/actions/intel', () => ({ intelActions: { 'intel:create_report': spy } }));
vi.mock('../api/actions/user', async () => {
    const { refusedDenial, SecurityDenial } = await import('../lib/errors');
    const { cleanToolAudience } = await import('../lib/toolAudience');
    const { retiredRefusal } = await import('../lib/retiredPermissions');
    // The real throwers of three product refusals (verify MEDIUM 1): each is called as its action calls it, and refuses before
    // any read.
    const { returnIssuanceBulk, issueDirectBulk } = await import('../lib/db/quartermaster');
    const { reorderRanks, reorderUnits } = await import('../lib/db/structure');
    const { normalizeOrder } = await import('../lib/db/reorder');
    const many = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    return {
        userActions: {
            'unit:update_details': spy,
            'user:__throw_identifier': async () => { throw new Error('hrCases: 23505'); },
            'user:__throw_action_name': async () => { throw new Error('operation:create: organizationId is required'); },
            'user:__throw_empty': async () => { throw new Error(''); },
            'user:__throw_words': async () => { throw new Error('That case is closed.'); },
            'user:__throw_refused': async () => { throw refusedDenial("Removing other participants is for the operation's staff.", { auditEvent: 'authz.permission_denied' }); },
            'user:__throw_named_denial': async () => { throw new SecurityDenial('deleteUnitPost: post does not belong to this organization', { auditEvent: 'authz.cross_org.denied' }); },
            // What lib/db/system.ts toolAudienceForWrite throws for a link's retired audience, built by the real cleanToolAudience.
            'user:__throw_tool_audience_retired': async () => {
                const clean = cleanToolAudience(['warrant:view']);
                if (!clean.ok) throw new Error(clean.refusal);
                return { ok: true };
            },
            // What it throws for an audience no longer in the catalogue.
            'user:__throw_tool_audience_gone': async () => { throw new Error(`${'made:up'} is no longer a permission and can't be a link's audience. Choose who sees it.`); },
            // What the roles editor throws for a retired add (lib/db/users.ts assertCanManageRolePermissions): a plain SecurityDenial.
            'user:__throw_role_retired': async () => { throw new SecurityDenial(retiredRefusal(['warrant:view']), { auditEvent: 'authz.role_escalation.denied' }); },
            // What assertPlaceLive throws for an archived place whose name holds a colon (lib/db/places.ts archivedMessage).
            'user:__throw_place_archived': async () => { throw new Error('Lorville:Teasa is archived. Restore it to put stock there.'); },
            // qm:return_bulk (Quartermaster > Return many preselects every open issuance): 101 chosen.
            'user:__qm_return_101': async () => returnIssuanceBulk('org-A', 42, { lines: many(101).map(issuanceId => ({ issuanceId, returnedQuantity: 1, outcome: 'returned_on_time' })) } as never),
            // qm:issue_bulk (Issue kit): 101 lines.
            'user:__qm_kit_101': async () => issueDirectBulk('org-A', 42, { issuedToUserId: 43, lines: many(101).map(inventoryId => ({ inventoryId, quantity: 1 })) } as never),
            // admin:reorder_ranks and admin:reorder_units reach these writers: 501 ids.
            'user:__ranks_501': async () => reorderRanks('org-A', many(501)),
            'user:__units_501': async () => reorderUnits('org-A', many(501), null),
            // An internal caller's function-name label (lib/db/academy.ts reorderModules) stays our own name.
            'user:__modules_201': async () => normalizeOrder(many(201), 'reorderModules'),
        },
    };
});

import handler, { dispatchBotAction, fullPermissionMap, PAYLOAD_NOT_OBJECT_WORDS } from '../api/services';

const ORG = 'org-A';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'a' };
const plain = { id: 42, organizationId: ORG, role: 'Member', roleId: 3, permissions: [] as string[], auth_user_id: 'plain-auth' };
const admin = { id: 43, organizationId: ORG, role: 'Admin', roleId: 4, permissions: [...new Set(Object.values(fullPermissionMap))], auth_user_id: 'admin-auth' };
const client = { id: 44, organizationId: ORG, role: 'Client', roleId: 1, permissions: [] as string[], auth_user_id: 'client-auth' };
const VIEWERS = { plain, admin, client, stranger: null } as const;

/** Every action with an owner or leader door the dispatcher reads before its handler, and two with none. */
const DOOR_ACTIONS = ['operation:update', 'operation:add_schedule_entry', 'unit:update_details', 'comms:move', 'request:add_responder'];
const PLAIN_ACTIONS = ['intel:create_report'];
const NOT_OBJECTS: Array<[string, unknown]> = [['null', null], ['[]', []], ["'x'", 'x'], ['1', 1], ['true', true]];

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: string) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}

/** One POST through the real handler as `viewer`. A throw out of the handler is Express's 500, recorded as one. */
async function post(viewer: keyof typeof VIEWERS, action: string, body: Record<string, unknown>): Promise<{ status: number; body: any }> {
    const user = VIEWERS[viewer];
    h.user = user;
    h.decoded = user ? { userId: user.id } : null;
    const res = mockRes();
    try {
        await handler({ method: 'POST', body: { action, ...body }, headers: user ? { cookie: 'myrsi_session=tok' } : {} } as never, res);
    } catch (e) {
        return { status: 500, body: { message: (e as Error).message } };
    }
    return { status: res.statusCode, body: res.body };
}

beforeEach(() => {
    h.ctx = TENANT;
    h.clientIds = new Set([client.id]);
    h.calls = 0;
    h.received = null;
    h.doorReads = 0;
});

describe('LOW 8: a payload that is no object is refused before any gate or door reads it', () => {
    for (const viewer of Object.keys(VIEWERS) as Array<keyof typeof VIEWERS>) {
        for (const action of [...DOOR_ACTIONS, ...PLAIN_ACTIONS]) {
            it.each(NOT_OBJECTS)(`${viewer}, ${action}, payload %s: 400 in words, never 500, no door read, no handler`, async (_n, payload) => {
                const r = await post(viewer, action, { payload });
                expect(r.status).not.toBe(500);
                expect(r.status).toBe(400);
                expect(r.body).toEqual({ success: false, message: PAYLOAD_NOT_OBJECT_WORDS });
                expect(h.doorReads).toBe(0);
                expect(h.calls).toBe(0);
            });
        }
    }

    it.each(DOOR_ACTIONS)('an absent payload still reaches the gates: a member without the permission is refused 403 on %s, never 500', async (action) => {
        const r = await post('plain', action, {});
        expect(r.status).toBe(403);
        expect(h.calls).toBe(0);
    });

    it.each(DOOR_ACTIONS)('an absent payload reads as an empty one: a holder of the permission reaches %s with the server\'s org and id', async (action) => {
        const r = await post('admin', action, {});
        expect(r.status).toBe(200);
        expect(h.calls).toBe(1);
        expect(h.received).toMatchObject({ organizationId: ORG, userId: admin.id });
    });

    it('the bot\'s door refuses it the same way (dispatchAsMember, whatever the door)', async () => {
        const answer = await dispatchBotAction({ ctx: TENANT as never, user: plain, action: 'comms:move', payload: null as never, actorIp: undefined });
        expect(answer.status).toBe(400);
        expect(answer.body).toEqual({ success: false, message: PAYLOAD_NOT_OBJECT_WORDS });
        expect(h.doorReads).toBe(0);
        expect(h.calls).toBe(0);
    });

    it('PAYLOAD_NOT_OBJECT_WORDS are plain words', () => {
        expect(PAYLOAD_NOT_OBJECT_WORDS).toBe('The request could not be read.');
    });
});

describe('Our own names never reach the caller\'s 500', () => {
    it.each([
        ['an Error starting with a function name and a Postgres code', 'user:__throw_identifier'],
        ['an Error starting with an action name', 'user:__throw_action_name'],
        ['an Error with no words', 'user:__throw_empty'],
        ['a SecurityDenial that slipped through naming a function', 'user:__throw_named_denial'],
    ])('%s: the generic words and a requestId', async (_n, action) => {
        const r = await post('plain', action, { payload: {} });
        expect(r.status).toBe(500);
        expect(r.body.message).toBe('An internal server error occurred.');
        expect(typeof r.body.requestId).toBe('string');
    });

    it('plain words still reach the caller (the codebase\'s refusal idiom)', async () => {
        const r = await post('plain', 'user:__throw_words', { payload: {} });
        expect(r.status).toBe(500);
        expect(r.body.message).toBe('That case is closed.');
    });

    it.each([
        ['a link saved with a retired audience (Console > Links)', 'user:__throw_tool_audience_retired', /^warrant:view is no longer used/],
        ['a link saved with an audience no longer in the catalogue', 'user:__throw_tool_audience_gone', /^made:up is no longer a permission/],
        ['a role save adding a retired permission (a SecurityDenial)', 'user:__throw_role_retired', /^warrant:view is no longer used and can't be given to a role\.$/],
        ['an archived place whose name holds a colon', 'user:__throw_place_archived', /^Lorville:Teasa is archived\./],
    ])("a name with a colon first is the caller's words, never the generic words: %s", async (_n, action, words) => {
        const r = await post('plain', action, { payload: {} });
        expect(r.body.message).toMatch(words);
        expect(r.body.message).not.toBe('An internal server error occurred.');
    });

    it.each([
        ['Return many over 101 open issuances', 'user:__qm_return_101', 'Close at most 100 issuances at once. 101 are chosen.'],
        ['Issue kit with 101 lines', 'user:__qm_kit_101', 'A kit takes at most 100 lines. This one has 101.'],
        ['a ranks reorder of 501', 'user:__ranks_501', 'At most 500 ranks can be reordered at once.'],
        ['a units reorder of 501', 'user:__units_501', 'At most 500 units can be reordered at once.'],
    ])('a product refusal from its real thrower reaches the caller in plain words (verify MEDIUM 1): %s', async (_n, action, words) => {
        const r = await post('plain', action, { payload: {} });
        expect(r.status).toBe(500);
        expect(r.body.message).toBe(words);
    });

    it("an internal caller's function-name label stays our own name: the generic words", async () => {
        const r = await post('plain', 'user:__modules_201', { payload: {} });
        expect(r.status).toBe(500);
        expect(r.body.message).toBe('An internal server error occurred.');
    });

    it('a refusal answers its own status and words', async () => {
        const r = await post('plain', 'user:__throw_refused', { payload: {} });
        expect(r.status).toBe(403);
        expect(r.body).toMatchObject({ success: false, code: 'REFUSED', message: "Removing other participants is for the operation's staff." });
    });
});
