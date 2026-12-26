import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The `comms:` namespace through the REAL dispatcher (api/services.ts).
// =============================================================================
// What this file pins.
//   - `comms:` is a PROTECTED prefix (like tests/dutyActions.test.ts pins `duty:`) — nothing else
//     fails if it is dropped, and without it every comms:* action is authed-but-ungated;
//   - Every comms:* action is on comms:manage but the board, which is on request:dispatch
//   - a Client is refused above the permission gate however their role drifted, and so are the three
//     legacy admin:*_radio_channel aliases (CLIENT_DENIED_ACTIONS);
//   - the aliases reach the net writers, with the server's slug, not the client's;
//   - admin:update_user no longer writes voiceChannelName;
//   - The Dispatch board sends every order in the list form (DataContext moveManyToNet) and lands its answer
//     through lib/commsVoice.ts parseMoveResults; a unit lead without comms:manage reaches comms:move,
//     comms:call_reach and comms:call through the door for their own unit, and nothing else.
// lib/db and lib/radio are mocked at their module boundary (their behaviour is pinned in
// tests/commsNetWriters.test.ts and tests/commsVoiceServer.test.ts); the dispatcher is the code under test.

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    audits: [] as any[],
    calls: [] as Array<[string, unknown[]]>,
    throwNext: null as unknown,
    /** Members the stand-in for moveMembers answers `refused`. */
    refuse: [] as number[],
    /** The unit-lead door's answer (lib/db/commsHear.ts commsUnitLeadCovers): does the caller lead every target's unit? */
    leadCovers: false,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
const spy = (name: string, result: unknown) => async (...args: unknown[]) => {
    h.calls.push([name, args]);
    if (h.throwNext) { const e = h.throwNext; h.throwNext = null; throw e; }
    return result;
};
vi.mock('../lib/db', async () => ({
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
    hasFeature: async () => true,
    isGovernmentEnabled: async () => false,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    // The net writers and the one users write this file cares about, as spies.
    createStandingNet: spy('createStandingNet', { key: 'channel:tac-9', channelSlug: 'tac-9' }),
    updateNet: spy('updateNet', { key: 'channel:tac-1' }),
    reorderStandingNets: spy('reorderStandingNets', { count: 2 }),
    deleteStandingNet: spy('deleteStandingNet', { key: 'channel:tac-1' }),
    setNetAccess: spy('setNetAccess', { key: 'channel:tac-1', count: 1 }),
    // 1g "Who may hear it": the editor's own read (comms:manage).
    readNetDiscordRoles: spy('readNetDiscordRoles', { roles: [] }),
    updateUser: spy('updateUser', { id: 42 }),
    updateRadioConfig: spy('updateRadioConfig', undefined),
    // The order's target list (the real parser) and the unit-lead door (nobody here leads a unit).
    parseMoveTargets: (await import('../lib/db/commsHear')).parseMoveTargets,
    commsUnitLeadCovers: async () => h.leadCovers,
}));
vi.mock('../lib/radio', () => ({
    // Drop everyone and the stale 16.0 room read (api/actions/auth.ts), as spies: the Client belt is proved by their
    // NOT being called.
    rebootRadioNetwork: spy('rebootRadioNetwork', { count: 0 }),
    getRadioStatus: spy('getRadioStatus', { configured: false }),
    MOVE_REFUSED_WORDS: 'They can\'t join that net, so they were not moved.',
    moveMembers: async (...args: unknown[]) => {
        h.calls.push(['moveMembers', args]);
        if (h.throwNext) { const e = h.throwNext; h.throwNext = null; throw e; }
        const input = args[2] as { targetUserIds: number[] };
        return input.targetUserIds.map((targetUserId) => (h.refuse.includes(targetUserId)
            ? { targetUserId, outcome: 'refused' }
            : { targetUserId, outcome: 'moved', moveId: '0f0f0f0f-0000-4000-8000-0000000000aa', expiresAt: '2026-10-03T12:02:00.000Z' }));
    },
}));

// The Star Comms shard client (api/actions/starcomms.ts's five handlers), as spies; everything else it exports is real.
vi.mock('../lib/starcomms', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/starcomms')>()),
    getStarCommsStatus: spy('getStarCommsStatus', { configured: false }),
    getStarCommsRoster: spy('getStarCommsRoster', { configured: false }),
    setStarCommsOperation: spy('setStarCommsOperation', undefined),
    sendStarCommsAcars: spy('sendStarCommsAcars', undefined),
    assignStarCommsOperator: spy('assignStarCommsOperator', undefined),
}));

const services = await import('../api/services');
const handler = services.default;
const {
    actions, fullPermissionMap, PROTECTED_PREFIXES, PUBLIC_ACTIONS, CLIENT_DENIED_NAMESPACES, CLIENT_DENIED_ACTIONS,
    OPTIONAL_FEATURE_NAMESPACES, ACTOR_ID_FIELDS, validatePermissionMap, perUserActionLimiter,
} = services;
const { RenderableDenial } = await import('../lib/errors');

const ORG = 'org-1';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const DISPATCHER = { id: 8, auth_user_id: 'disp-auth', organizationId: ORG, role: 'Dispatcher', permissions: ['radio:manage', 'operations:view', 'admin:access'], tokensValidFrom: null };
const MEMBER = { id: 6, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', permissions: ['operations:view'], tokensValidFrom: null };
const ADMIN_ACCESS_ONLY = { ...MEMBER, id: 9, permissions: ['admin:access', 'operations:view'] };
const DRIFTED_CLIENT = { id: 5, auth_user_id: 'client-auth', organizationId: ORG, role: 'Client', permissions: ['radio:manage', 'request:create'], tokensValidFrom: null };
const USER_ADMIN = { id: 10, auth_user_id: 'admin-auth', organizationId: ORG, role: 'Admin', permissions: ['admin:user:update'], tokensValidFrom: null };

const BOT_SWITCH = ['comms:bot_turn_on', 'comms:bot_turn_off', 'comms:bot_settings'];
const COMMS_ACTIONS = ['comms:create_net', 'comms:update_net', 'comms:reorder_nets', 'comms:delete_net', 'comms:set_net_access', 'comms:discord_channels', 'comms:net_discord_roles', 'comms:board', 'comms:move', 'comms:call_reach', 'comms:call', 'comms:hail', ...BOT_SWITCH];
/** 1g "Who may hear it": the Discord role map, on the Discord page's own permission and comms:manage in the handler. */
const ROLE_MAP_READ = 'comms:net_discord_roles';
/** Every comms:* action but the board, which is Dispatch's own gate, the bot's switch and the role map read. */
const COMMS_MANAGED = COMMS_ACTIONS.filter(a => a !== 'comms:board' && !BOT_SWITCH.includes(a) && a !== ROLE_MAP_READ);
const LEGACY_ALIASES = ['admin:add_radio_channel', 'admin:update_radio_channel', 'admin:delete_radio_channel'];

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
const called = (name: string) => h.calls.filter(([n]) => n === name).map(([, args]) => args);

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = { ...DISPATCHER };
    h.audits = [];
    h.calls = [];
    h.throwNext = null;
    h.refuse = [];
    h.leadCovers = false;
    perUserActionLimiter._reset();
});

describe('registration: the comms: namespace (the prefix pin)', () => {
    it('comms: is a PROTECTED prefix, and exactly these actions live in it: on comms:manage but the board, the bot\'s switch and the role map read', () => {
        expect(PROTECTED_PREFIXES).toContain('comms:');
        const registered = Object.keys(actions).filter(a => a.startsWith('comms:'));
        expect(registered.sort()).toEqual([...COMMS_ACTIONS].sort());
        for (const a of COMMS_MANAGED) expect(fullPermissionMap[a], a).toBe('comms:manage');
        expect(fullPermissionMap['comms:board']).toBe('request:dispatch');
        for (const a of BOT_SWITCH) expect(fullPermissionMap[a], a).toBe('admin:config:discord');
        expect(fullPermissionMap[ROLE_MAP_READ]).toBe('admin:config:discord');
        expect(registered.filter(a => fullPermissionMap[a] === 'user:manage:self')).toEqual([]);
        expect(PUBLIC_ACTIONS.some(a => a.startsWith('comms:'))).toBe(false);
    });

    it('is Client-refused as a namespace, gated by no module switch, and the map check is clean for it', () => {
        expect(CLIENT_DENIED_NAMESPACES).toContain('comms:');
        expect(OPTIONAL_FEATURE_NAMESPACES).not.toHaveProperty('comms:');
        const { missing, stale } = validatePermissionMap();
        const commsish = (a: string) => a.startsWith('comms:') || LEGACY_ALIASES.includes(a);
        expect(missing.filter(commsish)).toEqual([]);
        expect(stale.filter(commsish)).toEqual([]);
    });

    it('the three legacy aliases stay registered on comms:manage and are Client-refused one by one', () => {
        for (const a of LEGACY_ALIASES) {
            expect(Object.hasOwn(actions, a), a).toBe(true);
            expect(fullPermissionMap[a], a).toBe('comms:manage');
            expect(CLIENT_DENIED_ACTIONS.has(a), a).toBe(true);
        }
    });

    it('targetUserId is a target field, never forced to the caller', () => {
        expect(ACTOR_ID_FIELDS).toContain('userId');
        expect(ACTOR_ID_FIELDS).not.toContain('targetUserId');
    });
});

describe('1g "Who may hear it": the role map is read by someone holding admin:config:discord AND comms:manage', () => {
    const KEY = 'net:d0d0d0d0-0000-4000-8000-000000000001';

    it('the seeded Dispatcher (radio:manage, so comms:manage, but not admin:config:discord) is refused 403 and the map is never read', async () => {
        const { DISPATCHER_DEFAULT_PERMS } = await import('../lib/db/seeder');
        h.user = { ...DISPATCHER, permissions: [...DISPATCHER_DEFAULT_PERMS] };
        const res = await dispatch(ROLE_MAP_READ, { key: KEY });
        expect(res.statusCode).toBe(403);
        expect(called('readNetDiscordRoles')).toEqual([]);
    });

    it('admin:config:discord without comms:manage is refused 403 in the words of the dispatcher, audited, and the map is never read', async () => {
        h.user = { ...MEMBER, permissions: ['admin:access', 'admin:config:discord'] };
        const res = await dispatch(ROLE_MAP_READ, { key: KEY });
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('Insufficient permissions');
        expect(called('readNetDiscordRoles')).toEqual([]);
        expect(h.audits.some(a => a.event === 'authz.permission_denied' && a.organizationId === ORG)).toBe(true);
    });

    it('both: answered for the net in the tenant, a crafted organizationId overwritten', async () => {
        h.user = { ...DISPATCHER, permissions: [...DISPATCHER.permissions, 'admin:config:discord'] };
        const res = await dispatch(ROLE_MAP_READ, { key: KEY, organizationId: 'org-evil' });
        expect(res.statusCode).toBe(200);
        expect(called('readNetDiscordRoles')).toEqual([[ORG, KEY]]);
    });
});

describe('comms:move — the TARGETS are ordered, the caller and the org are the server\'s', () => {
    it('a crafted userId and organizationId are overwritten; the order names the targets, the forced caller and the tenant', async () => {
        const res = await dispatch('comms:move', { userId: 999, organizationId: 'org-evil', targetUserIds: [42, 43], roomName: 'radio-dispatch', reason: '  Need you  ' });
        expect(res.statusCode).toBe(200);
        expect((res.body.data as Array<{ targetUserId: number }>).map(r => r.targetUserId)).toEqual([42, 43]);
        expect(called('moveMembers')).toEqual([[ORG, DISPATCHER.id, { targetUserIds: [42, 43], roomName: 'radio-dispatch', reason: 'Need you' }]]);
        const audit = h.audits.find(a => a.event === 'comms.move');
        expect(audit).toMatchObject({ organizationId: ORG, actorUserId: DISPATCHER.id, targetUserIds: [42, 43], action: 'comms:move' });
        expect(JSON.stringify(audit)).not.toContain('radio-dispatch');
    });

    it("a stale 16.0 tab's single targetUserId is one order of one", async () => {
        const res = await dispatch('comms:move', { targetUserId: 42, roomName: 'radio-dispatch' });
        expect(res.statusCode).toBe(200);
        expect(called('moveMembers')).toEqual([[ORG, DISPATCHER.id, { targetUserIds: [42], roomName: 'radio-dispatch', reason: null }]]);
    });

    it.each([
        [{ roomName: 'radio-dispatch' }, 'Pick 1 to 25 members to move.'],
        [{ targetUserId: '42', roomName: 'radio-dispatch' }, 'Pick 1 to 25 members to move.'],
        [{ targetUserId: -1, roomName: 'radio-dispatch' }, 'Pick 1 to 25 members to move.'],
        [{ targetUserIds: [42], targetUserId: 42, roomName: 'radio-dispatch' }, 'Pick 1 to 25 members to move.'],
        [{ targetUserId: 42 }, 'Pick a net to move them to.'],
        [{ targetUserId: 42, roomName: `radio-${'x'.repeat(300)}` }, 'Pick a net to move them to.'],
        [{ targetUserId: 42, roomName: 'radio-dispatch', reason: 'x'.repeat(141) }, 'Keep it to 140 characters.'],
    ])('refuses %j in words (a 400), and orders nobody', async (payload, message) => {
        const res = await dispatch('comms:move', payload);
        expect(res.statusCode).toBe(400);
        expect(res.body.message).toBe(message);
        expect(called('moveMembers')).toEqual([]);
    });

    it("a refusal of the whole order (an operation's net) reaches the caller in its words and status", async () => {
        h.throwNext = new RenderableDenial('They can\'t join that net, so they were not moved.', { auditEvent: 'authz.radio.move.denied', clientCode: 'MOVE_REFUSED', httpStatus: 409 });
        const res = await dispatch('comms:move', { targetUserIds: [42], roomName: 'radio-unit-3' });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ message: 'They can\'t join that net, so they were not moved.', code: 'MOVE_REFUSED' });
        expect(h.audits.some(a => a.event === 'comms.move')).toBe(false);
    });

    it("On the list form it is a result", async () => {
        h.refuse = [42];
        const single = await dispatch('comms:move', { targetUserId: 42, roomName: 'radio-unit-3' });
        expect(single.statusCode).toBe(409);
        expect(single.body).toMatchObject({ code: 'MOVE_REFUSED', message: 'They can\'t join that net, so they were not moved.' });
        expect(h.audits.some(a => a.event === 'comms.move')).toBe(false);
        const list = await dispatch('comms:move', { targetUserIds: [42], roomName: 'radio-unit-3' });
        expect(list.statusCode).toBe(200);
        expect(list.body.data).toEqual([{ targetUserId: 42, outcome: 'refused' }]);
    });

    it.each([
        ['a member without comms:manage (and leading no unit)', MEMBER],
        ['admin:access alone (a seeded Dispatcher default, never a radio grant)', ADMIN_ACCESS_ONLY],
    ])('%s is refused 403 and nothing runs', async (_label, who) => {
        h.user = { ...who };
        for (const action of [...COMMS_MANAGED, ROLE_MAP_READ]) {
            const res = await dispatch(action, { targetUserId: 42, roomName: 'radio-dispatch', key: 'channel:tac-1', name: 'x', carrier: 'livekit' });
            expect(res.statusCode, action).toBe(403);
        }
        expect(h.calls).toEqual([]);
    });

    it('a Client whose role drifted to radio:manage is refused every comms action (the board included) and every alias, above the permission gate', async () => {
        h.user = { ...DRIFTED_CLIENT };
        for (const action of [...COMMS_ACTIONS, ...LEGACY_ALIASES]) {
            const res = await dispatch(action, { targetUserId: 42, roomName: 'radio-dispatch', key: 'channel:tac-1', id: 'tac-1', channelId: 'tac-1', name: 'x' });
            expect(res.statusCode, action).toBe(403);
            expect(res.body.message, action).toBe('This area is not available to clients.');
        }
        expect(h.audits.filter(a => a.event === 'authz.client_namespace.denied')).toHaveLength(COMMS_ACTIONS.length + LEGACY_ALIASES.length);
        expect(h.calls).toEqual([]);
    });

    it('off a tenant dashboard the namespace is refused', async () => {
        h.ctx = { type: 'PORTAL' };
        const res = await dispatch('comms:move', { targetUserId: 42, roomName: 'radio-dispatch' });
        expect(res.statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });
});

describe('the net writers get the forced caller and the tenant, and only the named fields', () => {
    it('comms:create_net', async () => {
        const res = await dispatch('comms:create_net', {
            userId: 999, organizationId: 'org-evil', createdById: 999, name: 'Tac 9', carrier: 'livekit', purpose: 'p',
            channelSlug: 'unit-1', organization_id: 'org-evil', created_by: 999,
        });
        expect(res.statusCode).toBe(200);
        const [[org, actor, input]] = called('createStandingNet');
        expect(org).toBe(ORG);
        expect(actor).toBe(DISPATCHER.id);
        expect(Object.keys(input as object).sort()).toEqual(['address', 'callsign', 'carrier', 'discordChannelId', 'frequency', 'name', 'port', 'purpose', 'url']);
        expect(input).toMatchObject({ name: 'Tac 9', carrier: 'livekit', purpose: 'p' });
    });

    it('comms:update_net, comms:set_net_access, comms:reorder_nets, comms:delete_net', async () => {
        await dispatch('comms:update_net', { userId: 999, organizationId: 'org-evil', key: 'channel:tac-1', patch: { purpose: 'x' } });
        await dispatch('comms:set_net_access', { userId: 999, key: 'unit:3', mode: 'hear', rules: [{ preset: 'everyone' }], baseRuleKeys: ['on_duty|||'], extra: 'dropped' });
        await dispatch('comms:reorder_nets', { organizationId: 'org-evil', keys: ['channel:tac-1', 'channel:dispatch'] });
        await dispatch('comms:delete_net', { organizationId: 'org-evil', key: 'channel:tac-1' });
        expect(called('updateNet')).toEqual([[ORG, DISPATCHER.id, 'channel:tac-1', { purpose: 'x' }]]);
        // The base the editor loaded rides to the writer, which refuses a stale one (409 STALE_LIST).
        expect(called('setNetAccess')).toEqual([[ORG, DISPATCHER.id, 'unit:3', 'hear', [{ preset: 'everyone' }], ['on_duty|||']]]);
        expect(called('reorderStandingNets')).toEqual([[ORG, ['channel:tac-1', 'channel:dispatch']]]);
        expect(called('deleteStandingNet')).toEqual([[ORG, 'channel:tac-1']]);
    });

    it('a stale list save reaches the editor as 409 STALE_LIST in its words', async () => {
        h.throwNext = new RenderableDenial('Someone changed this list while you had it open. Reload it and try again.', {
            auditEvent: 'comms.access.stale_refused', outcome: 'refused', clientCode: 'STALE_LIST', httpStatus: 409,
        });
        const res = await dispatch('comms:set_net_access', { key: 'unit:3', mode: 'hear', rules: [], baseRuleKeys: [] });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'STALE_LIST', message: 'Someone changed this list while you had it open. Reload it and try again.' });
    });

    it('a delete refused as in use reaches the editor as 409 NET_IN_USE with its counts', async () => {
        h.throwNext = new RenderableDenial('2 units use this as their unit net. Someone who manages units can unlink them in Admin › Units.', {
            auditEvent: 'comms.delete.in_use_refused', outcome: 'refused', clientCode: 'NET_IN_USE', httpStatus: 409,
            data: { startNet: false, linkedUnits: 2 },
        });
        const res = await dispatch('comms:delete_net', { key: 'channel:tac-1' });
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'NET_IN_USE', startNet: false, linkedUnits: 2, message: '2 units use this as their unit net. Someone who manages units can unlink them in Admin › Units.' });
    });
});

describe('the legacy admin:*_radio_channel actions are aliases onto the net writers', () => {
    it('add: the SERVER\'s slug, a LiveKit net named as sent; the client\'s id and colour go nowhere', async () => {
        const res = await dispatch('admin:add_radio_channel', { id: 'req-SR-X', name: 'Tac 9', color: '#ff0000', type: 'public', sort_order: 999 });
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual({ id: 'tac-9', key: 'channel:tac-9' });
        const [[org, actor, input]] = called('createStandingNet');
        expect([org, actor]).toEqual([ORG, DISPATCHER.id]);
        expect(input).toMatchObject({ name: 'Tac 9', carrier: 'livekit' });
        expect(JSON.stringify(input)).not.toMatch(/req-SR-X|ff0000|999/);
    });

    it('update renames through the net writer by channel key; delete deletes through it', async () => {
        await dispatch('admin:update_radio_channel', { id: 'tac-1', name: 'Tac One', color: '#00ff00', sort_order: 5 });
        await dispatch('admin:delete_radio_channel', { channelId: 'tac-1' });
        expect(called('updateNet')).toEqual([[ORG, DISPATCHER.id, 'channel:tac-1', { name: 'Tac One' }]]);
        expect(called('deleteStandingNet')).toEqual([[ORG, 'channel:tac-1']]);
    });

    it('a non-string id is not turned into a key', async () => {
        await dispatch('admin:update_radio_channel', { id: { $ne: 1 }, name: 'x' });
        await dispatch('admin:delete_radio_channel', { channelId: 7 });
        expect(called('updateNet')[0][2]).toBeUndefined();
        expect(called('deleteStandingNet')[0][1]).toBeUndefined();
    });
});

describe('admin:update_radio_config — the start-net write is Client-refused like the net writers', () => {
    it('is on comms:manage (radio:manage its alias) and in CLIENT_DENIED_ACTIONS', () => {
        expect(fullPermissionMap['admin:update_radio_config']).toBe('comms:manage');
        expect(CLIENT_DENIED_ACTIONS.has('admin:update_radio_config')).toBe(true);
    });

    it('a Client whose role drifted to radio:manage is refused above the permission gate, and nothing is written', async () => {
        h.user = { ...DRIFTED_CLIENT };
        const res = await dispatch('admin:update_radio_config', { channelName: 'tac-1', enabled: true });
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('This area is not available to clients.');
        expect(h.audits.filter(a => a.event === 'authz.client_namespace.denied').map(a => a.action)).toEqual(['admin:update_radio_config']);
        expect(called('updateRadioConfig')).toEqual([]);
    });

    it('a radio manager still reaches it, for their own org only', async () => {
        const res = await dispatch('admin:update_radio_config', { channelName: 'tac-1', organizationId: 'org-evil' });
        expect(res.statusCode).toBe(200);
        expect(called('updateRadioConfig')).toEqual([[{ channelName: 'tac-1' }, ORG]]);
    });
});

describe('radio:reboot, radio:status and starcomms:* — Client-refused like the net writers', () => {
    // Every radio: action but the member's own voice (any session: a Client's request net rides them), and the whole
    // Star Comms namespace. All on comms:manage, which no Client default carries: this is the belt over drift.
    const STAFF_RADIO = ['radio:reboot', 'radio:status'];
    const STAR_COMMS = ['starcomms:status', 'starcomms:roster', 'starcomms:operation', 'starcomms:acars', 'starcomms:assign'];
    const WRITERS = ['rebootRadioNetwork', 'getRadioStatus', 'getStarCommsStatus', 'getStarCommsRoster', 'setStarCommsOperation', 'sendStarCommsAcars', 'assignStarCommsOperator'];
    const payload = { open: true, text: 'Form up on Command.', targetUserId: 42, netUid: 'net-1', action: 'assign' };

    it('every radio: action that is not the member\'s own, and every starcomms: action, is in CLIENT_DENIED_ACTIONS (a new one cannot slip past)', () => {
        const staffRadio = Object.keys(fullPermissionMap).filter(a => a.startsWith('radio:') && fullPermissionMap[a] !== 'user:manage:self');
        const starComms = Object.keys(fullPermissionMap).filter(a => a.startsWith('starcomms:'));
        expect(staffRadio.sort()).toEqual([...STAFF_RADIO].sort());
        expect(starComms.sort()).toEqual([...STAR_COMMS].sort());
        for (const a of [...staffRadio, ...starComms]) expect(CLIENT_DENIED_ACTIONS.has(a), a).toBe(true);
    });

    it('a Client whose role drifted to radio:manage is refused each one above the permission gate, and nothing runs', async () => {
        h.user = { ...DRIFTED_CLIENT };
        for (const action of [...STAFF_RADIO, ...STAR_COMMS]) {
            const res = await dispatch(action, payload);
            expect(res.statusCode, action).toBe(403);
            expect(res.body.message, action).toBe('This area is not available to clients.');
        }
        expect(h.audits.filter(a => a.event === 'authz.client_namespace.denied').map(a => a.action)).toEqual([...STAFF_RADIO, ...STAR_COMMS]);
        expect(h.calls.map(([n]) => n).filter(n => WRITERS.includes(n))).toEqual([]);
    });

    it('a comms manager still reaches every one of them (the belt is for Clients only)', async () => {
        for (const action of [...STAFF_RADIO, ...STAR_COMMS]) {
            const res = await dispatch(action, payload);
            expect(res.statusCode, `${action}: ${JSON.stringify(res.body)}`).toBe(200);
        }
        expect(h.calls.map(([n]) => n)).toEqual(WRITERS);
        expect(h.audits.filter(a => a.event === 'authz.client_namespace.denied')).toEqual([]);
    });
});

describe('admin:update_user no longer moves anyone', () => {
    it('drops voiceChannelName (presence) and keeps the other fields', async () => {
        h.user = { ...USER_ADMIN };
        const res = await dispatch('admin:update_user', { targetUserId: 42, voiceChannelName: 'radio-secret', name: 'Renamed' });
        expect(res.statusCode).toBe(200);
        const [[target, details, org]] = called('updateUser');
        expect(target).toBe(42);
        expect(org).toBe(ORG);
        expect(details).toEqual({ name: 'Renamed' });
        expect(details).not.toHaveProperty('voiceChannelName');
    });
});

describe('the Dispatch board\'s order', () => {
    it('what the board sends — the list form, never the stale single one — is ONE order, and its answer lands through the client\'s guard', async () => {
        const { parseMoveResults } = await import('../lib/commsVoice');
        h.refuse = [43];
        const res = await dispatch('comms:move', { targetUserIds: [42, 43], roomName: 'radio-dispatch' });
        expect(res.statusCode).toBe(200);
        expect(called('moveMembers')).toEqual([[ORG, DISPATCHER.id, { targetUserIds: [42, 43], roomName: 'radio-dispatch', reason: null }]]);
        expect(parseMoveResults(res.body.data)).toEqual([
            { targetUserId: 42, outcome: 'moved', moveId: '0f0f0f0f-0000-4000-8000-0000000000aa', expiresAt: '2026-10-03T12:02:00.000Z' },
            { targetUserId: 43, outcome: 'refused' },
        ]);
    });

    it('a unit lead without comms:manage reaches comms:move through the door for their own unit\'s members (the board\'s lead path)', async () => {
        h.user = { ...MEMBER };
        h.leadCovers = true;
        const res = await dispatch('comms:move', { targetUserIds: [42], roomName: 'radio-unit-7' });
        expect(res.statusCode).toBe(200);
        expect(called('moveMembers')).toEqual([[ORG, MEMBER.id, { targetUserIds: [42], roomName: 'radio-unit-7', reason: null }]]);
    });

    it('the door opens nothing else: a lead is refused every net writer, and a member outside it is refused the order', async () => {
        h.user = { ...MEMBER };
        h.leadCovers = true;
        for (const action of ['comms:create_net', 'comms:update_net', 'comms:reorder_nets', 'comms:delete_net', 'comms:set_net_access']) {
            const res = await dispatch(action, { key: 'channel:tac-1', name: 'x', carrier: 'livekit' });
            expect(res.statusCode, action).toBe(403);
        }
        h.leadCovers = false;
        const res = await dispatch('comms:move', { targetUserIds: [42], roomName: 'radio-unit-7' });
        expect(res.statusCode).toBe(403);
        expect(called('moveMembers')).toEqual([]);
    });
});
