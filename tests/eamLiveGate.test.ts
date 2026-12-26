// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
// Who may read an emergency message, and how.
//   - no row, no EAM: a thread reaches a member only through their own recipient row; missing,
//     another org's, not theirs and pruned (past 90 days) are ONE answer; a Client gets nothing, by
//     the system Client ROLE ID, whatever their role drifted into;
//   - names are read when shown (a display name wins; a departed member reads 'A former member');
//     lines newest first; acknowledgements counted with the sender left out; a stood-down thread
//     stays live fifteen minutes; a read that fails is a failure, never "nothing is live";
//   - the wire: `eam_live` (no id: the list; a uuid: one thread, else 400; the one 404), Client-refused;
//     the boot carries `liveEams` only when there is one, `liveEamsUnavailable` only when the read
//     failed, and neither for a Client; `main` never carries them.
// The real lib/db/eam.ts runs over the constraint-true fake; the read router is the real api/query.ts.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as EamFakeDb,
    x: null as unknown as Harness,
    ctx: null as unknown,
    user: null as unknown as Record<string, unknown> | null,
    liveThrows: false,
    /** How many times the barrel's getLiveEamsFor was asked (the shim's own Client refusal asks it nothing). */
    liveCalls: 0,
    /** The barrel's Client check as for an org whose system Client role cannot be placed. */
    unplaced: false,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeEamDb } = await import('./fixtures/eamDb');
    h.db = makeEamDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async () => {
    const { fakeNotify } = await import('./fixtures/eamHarness');
    return { notify: (input: never) => fakeNotify(h.x, input) };
});
vi.mock('../lib/discord.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/discord.js')>();
    return { ...actual, sendDiscordChannelMessage: async () => ({ messageId: '300000000000000001' }), editDiscordChannelMessage: async () => ({ ok: true }), listGuildChannels: async () => h.x.guildChannels };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => 'bot-token' }));
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(0) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', async () => {
    const eam = await import('../lib/db/eam');
    const probe: Record<string, unknown> = {};
    for (const m of ['from', 'select', 'eq', 'is', 'not', 'order', 'limit', 'gt', 'in', 'single', 'maybeSingle']) probe[m] = () => probe;
    probe.then = (resolve: (v: unknown) => unknown) => resolve({ count: 1, data: { id: 4 }, error: null });
    return (await import('./helpers/settingsReadsMock')).withSettingsReads({
        // The harness's stand-in for the system Client ROLE ID check (the fake's Client role is 11).
        isClientCaller: async (_o: string, u: { roleId?: number | null } | null) => h.unplaced || !u || u.roleId === 11,
        // The fail-open reading (platform text only): while the role is unplaced a staff view permission reads as staff.
        isClientCallerFailOpen: async (_o: string, u: { roleId?: number | null; permissions?: string[] } | null) =>
            !u || u.roleId === 11 || (h.unplaced && !(u.permissions ?? []).includes('operations:view')),
        supabase: probe,
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getLandingStats: async () => ({}),
        getUserById: async () => h.user,
        resolveActingUser: async (u: any) => u,
        getUserByAuthId: async () => h.user,
        findActiveBan: async () => null,
        getBanNotice: async () => null,
        getAllSettings: async () => ({ brandingConfig: { name: 'Night Owls', iconUrl: '/icon.svg' } }),
        getSystemRoles: async () => ({ client: { id: 11 }, admin: { id: 14 } }),
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        getActiveTenantNotices: async () => [],
        hasFeature: async () => true,
        isModuleOn: async () => true,
        isGovernmentEnabled: async () => false,
        getOrgFeatures: async () => ({}),
        getState: async () => ({ onDutyCount: 0, dutyMode: 'availability' }),
        getMainState: async () => ({ onDutyCount: 0, dutyMode: 'availability' }),
        getDutyBoard: async () => ({ mode: 'availability', onDutyCount: 0, shifts: [] }),
        getReleaseBriefing: async () => ({ version: '16.0', seen: true, notices: [] }),
        // The EAM's readers are the real ones.
        getLiveEamsFor: (...a: Parameters<typeof eam.getLiveEamsFor>) => {
            h.liveCalls++;
            return h.liveThrows ? Promise.reject(new eam.EamReadUnavailable()) : eam.getLiveEamsFor(...a);
        },
        getEamFor: eam.getEamFor,
        EAM_WORDS: eam.EAM_WORDS,
        // The system broadcast's fetch-back (api/actions/user.ts), answered when the gate lets it through.
        getSystemBroadcast: async () => ({ message: 'Rally at the hangar.', id: '1' }),
    });
});

const { sendEam, standDownEam, getLiveEamsFor, getEamFor, ackEam, EamReadUnavailable } = await import('../lib/db/eam');
const query = (await import('../api/query')).default;
const { userActions } = await import('../api/actions/user');
const { SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_PERMISSION, SUBSET_REQUIRED_FEATURE } = await import('../api/query');
const { freshHarness, seedOrg, rid } = await import('./fixtures/eamHarness');
const { ORG, OTHER_ORG, DB_SECRET_TEXT } = await import('./fixtures/eamDb');
const { EAM_STOOD_DOWN_SHOW_MS, EAM_RETENTION_DAYS, EAM_LIVE_LINES_MAX } = await import('../lib/eam');
const { cache } = await import('../lib/cache');

const T0 = Date.parse('2026-10-02T20:14:00.000Z');
const MIN = 60_000;
const viewer = (id: number, roleId: number, permissions: string[] = ['user:receive:eam']) =>
    ({ id, roleId, permissions, organizationId: ORG, auth_user_id: `u${id}`, tokensValidFrom: null, role: 'Member', clearanceLevel: null, limitingMarkers: [] });
const WREN = viewer(2, 12);
const CLARA = viewer(7, 11, ['user:receive:eam', 'admin:broadcast:eam']);    // a Client, drifted
const NOBODY = viewer(40, 12);                                                // a member with no row

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.db.reset();
    h.x = freshHarness(h.db);
    cache.clear();
    seedOrg(h.db, T0);
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'owls' };
    h.user = { ...WREN };
    h.liveThrows = false;
    h.unplaced = false;
});
afterEach(() => { vi.useRealTimers(); });

async function thread(body = 'Break off and RTB. Rally at Olisar.'): Promise<string> {
    const out = await sendEam(ORG, { id: 1, name: 'Kael' }, { body, requestId: rid(1) });
    // A member who joined after the send: no row on it.
    h.db.tables.users.push({ id: 40, organization_id: ORG, role_id: 12, name: 'Latecomer', display_name: null, deleted_at: null });
    return String(out.eamId);
}

function mockRes() {
    const res: Record<string, unknown> & { statusCode: number; body: unknown } = { statusCode: 0, body: undefined };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = () => res;
    return res;
}
async function get(q: Record<string, string>) {
    const res = mockRes();
    await query({ method: 'GET', query: q, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res as unknown as { statusCode: number; body: Record<string, unknown> };
}
const wire = (b: unknown) => JSON.parse(JSON.stringify(b)) as Record<string, unknown>;

describe('the reader: no row, no EAM', () => {
    it('a recipient reads the thread: lines newest first, names read now, the acknowledgement count', async () => {
        const id = await thread();
        vi.setSystemTime(T0 + 2 * MIN);
        await sendEam(ORG, { id: 14, name: 'Ada' }, { body: 'Regroup on me at the gate.', requestId: rid(2) });
        await ackEam(ORG, 3, { eamId: id, rev: 2 });
        // A name changed since the send is shown as it is now.
        for (const u of h.db.tables.users) if (u.id === 14) u.display_name = 'Ada Vance';
        const [live] = await getLiveEamsFor(ORG, WREN);
        expect(live).toMatchObject({ id, rev: 2, live: true, you: { ackedRev: null, sender: false }, stoodDown: null });
        expect(live.lines.map((l) => [l.kind, l.rev, l.sender.name])).toEqual([['update', 2, 'Ada Vance'], ['send', 1, 'Kael']]);
        expect(live.acks).toEqual({ count: 2, of: 10 });   // Wren is not one; Ada (the merge) and Ash
        expect(live.sentAt).toBe(new Date(T0).toISOString());
    });

    it('several live threads are read together, at most four at once, and answered newest first whatever came back when', async () => {
        const id = await thread();
        const head = h.db.tables.eam_messages.find((m) => m.id === id) as Record<string, unknown>;
        const own = h.db.tables.eam_recipients.find((r) => r.eam_id === id && r.user_id === WREN.id) as Record<string, unknown>;
        // Five more of them (a send within the window merges into the live one, so they are rows here), each a little older.
        for (let i = 1; i <= 5; i++) {
            const at = new Date(T0 - i * 10_000).toISOString();
            const other = `e1000000-0000-4000-8000-00000000000${i}`;
            h.db.tables.eam_messages.push({ ...head, id: other, created_at: at, last_line_at: at });
            h.db.tables.eam_recipients.push({ ...own, eam_id: other });
        }
        const whole = await getLiveEamsFor(ORG, WREN);
        expect(whole).toHaveLength(6);
        let open = 0;
        let most = 0;
        const from = h.db.client.from;
        h.db.client.from = ((t: string) => {
            const b = from(t) as any;
            if (t !== 'eam_recipients') return b;
            const then = b.then;
            b.then = (ok: any, bad: any) => {
                open += 1;
                most = Math.max(most, open);
                return new Promise((r) => setImmediate(r)).then(() => { open -= 1; return then.call(b, ok, bad); });
            };
            return b;
        }) as typeof from;
        try {
            expect(await getLiveEamsFor(ORG, WREN)).toEqual(whole);
        } finally {
            h.db.client.from = from;
        }
        expect(most).toBe(4);
        expect(whole.map((t) => t.updatedAt)).toEqual([...whole.map((t) => t.updatedAt)].sort().reverse());
    });

    it('the sender sees their own thread as theirs, acknowledged', async () => {
        const id = await thread();
        const [mine] = await getLiveEamsFor(ORG, viewer(1, 13));
        expect(mine).toMatchObject({ id, you: { ackedRev: 1, sender: true } });
    });

    it('a member with no row, and a Client, get nothing — the Client before any thread is read', async () => {
        await thread();
        expect(await getLiveEamsFor(ORG, NOBODY)).toEqual([]);
        const before = h.db.reads('eam_messages').length;
        expect(await getLiveEamsFor(ORG, CLARA)).toEqual([]);
        expect(h.db.reads('eam_messages').length).toBe(before);
    });

    it('a Client role that cannot be placed: the reader says it could not tell, never an empty list or the one 404', async () => {
        const id = await thread();
        h.db.fail = (call) => (call.table === 'roles' ? { code: 'XX000', message: DB_SECRET_TEXT } : null);
        cache.clear();
        await expect(getLiveEamsFor(ORG, WREN)).rejects.toBeInstanceOf(EamReadUnavailable);
        await expect(getEamFor(ORG, WREN, id)).rejects.toBeInstanceOf(EamReadUnavailable);
        // Placed again: the member reads the thread, the Client still nothing.
        h.db.fail = () => null;
        expect((await getLiveEamsFor(ORG, WREN)).map((e) => e.id)).toEqual([id]);
        expect(await getLiveEamsFor(ORG, CLARA)).toEqual([]);
    });

    it('by id: the ONE answer for missing, another org\'s, not theirs, pruned and a Client', async () => {
        const id = await thread();
        expect(await getEamFor(ORG, WREN, id)).not.toBeNull();
        expect(await getEamFor(ORG, WREN, 'e0000000-0000-4000-8000-0000000000ff')).toBeNull();     // missing
        expect(await getEamFor(OTHER_ORG, { ...WREN, organizationId: OTHER_ORG } as never, id)).toBeNull(); // another org's
        expect(await getEamFor(ORG, NOBODY, id)).toBeNull();                                       // not theirs
        expect(await getEamFor(ORG, CLARA, id)).toBeNull();                                        // a Client
        vi.setSystemTime(T0 + (EAM_RETENTION_DAYS + 1) * 86_400_000);
        expect(await getEamFor(ORG, WREN, id)).toBeNull();                                         // past its 90 days
    });

    it('by id within 90 days, a thread past its live window reads with live: false', async () => {
        const id = await thread();
        vi.setSystemTime(T0 + 4 * 3_600_000);
        expect(await getLiveEamsFor(ORG, WREN)).toEqual([]);
        expect(await getEamFor(ORG, WREN, id)).toMatchObject({ id, live: false });
    });

    it('a stood-down thread stays live fifteen minutes, then goes', async () => {
        const id = await thread();
        vi.setSystemTime(T0 + MIN);
        await standDownEam(ORG, { id: 14, name: 'Ada' }, { eamId: id, requestId: rid(3) });
        vi.setSystemTime(T0 + MIN + EAM_STOOD_DOWN_SHOW_MS - 1000);
        const [still] = await getLiveEamsFor(ORG, WREN);
        expect(still.stoodDown).toMatchObject({ by: { id: 14, name: 'Ada' }, rev: 2 });
        vi.setSystemTime(T0 + MIN + EAM_STOOD_DOWN_SHOW_MS + 1000);
        expect(await getLiveEamsFor(ORG, WREN)).toEqual([]);
    });

    it('a thread with twenty updates still carries its first send: the thread is never named by the oldest update', async () => {
        const id = await thread('Break off and RTB.');
        for (let i = 1; i <= 20; i += 1) {
            vi.setSystemTime(T0 + i * 20_000);
            await sendEam(ORG, { id: 14, name: 'Ada' }, { body: `Update ${i}.`, requestId: rid(100 + i) });
        }
        const [live] = await getLiveEamsFor(ORG, WREN);
        expect(live.id).toBe(id);
        expect(live.lines.length).toBeLessThanOrEqual(EAM_LIVE_LINES_MAX);
        const last = live.lines[live.lines.length - 1];
        expect(last).toMatchObject({ kind: 'send', rev: 1, sender: { id: 1, name: 'Kael' }, at: new Date(T0).toISOString() });
        // The newest words are still the newest update's.
        expect(live.lines[0]).toMatchObject({ kind: 'update', rev: 21, body: 'Update 20.' });
        const byId = await getEamFor(ORG, WREN, id);
        expect(byId?.lines.some((l) => l.kind === 'send')).toBe(true);
    });

    it('a departed sender reads as "A former member"', async () => {
        await thread();
        for (const u of h.db.tables.users) if (u.id === 1) u.deleted_at = new Date(T0).toISOString();
        const [live] = await getLiveEamsFor(ORG, WREN);
        expect(live.lines[0].sender).toEqual({ id: 1, name: 'A former member' });
    });

    it('a read that fails is a failure, never "nothing is live"', async () => {
        await thread();
        h.db.fail = (c) => (c.table === 'eam_recipients' && c.verb === 'select' ? { code: 'PGRST000', message: DB_SECRET_TEXT } : null);
        await expect(getLiveEamsFor(ORG, WREN)).rejects.toBeInstanceOf(EamReadUnavailable);
    });
});

describe('the wire: eam_live', () => {
    it('is Client-refused, and in neither the permission nor the feature map', () => {
        expect(SUBSET_DENIED_TO_CLIENTS).toEqual(expect.arrayContaining(['eam_live', 'eam_log', 'eam_delivery']));
        expect(SUBSET_REQUIRED_PERMISSION).not.toHaveProperty('eam_live');
        expect(SUBSET_REQUIRED_FEATURE).not.toHaveProperty('eam_live');
        expect(SUBSET_REQUIRED_FEATURE).not.toHaveProperty('eam_log');
        expect(SUBSET_REQUIRED_FEATURE).not.toHaveProperty('eam_delivery');
    });

    it('no id: the viewer\'s live threads', async () => {
        const id = await thread();
        const res = await get({ target: 'state', subset: 'eam_live' });
        expect(res.statusCode).toBe(200);
        expect((res.body.liveEams as Array<{ id: string }>).map((e) => e.id)).toEqual([id]);
    });

    it('an id: that thread, or 400 for a malformed id, or the one 404', async () => {
        const id = await thread();
        expect((await get({ target: 'state', subset: 'eam_live', id })).body.eam).toMatchObject({ id });
        expect((await get({ target: 'state', subset: 'eam_live', id: 'not-a-uuid' })).statusCode).toBe(400);
        const missing = await get({ target: 'state', subset: 'eam_live', id: 'e0000000-0000-4000-8000-0000000000ff' });
        expect(missing.statusCode).toBe(404);
        expect(missing.body.message).toBe('That message is no longer available.');
        h.user = { ...NOBODY };
        const notYours = await get({ target: 'state', subset: 'eam_live', id });
        expect(notYours.statusCode).toBe(404);
        expect(notYours.body).toEqual(missing.body);
    });

    it('a Client is refused before any read', async () => {
        await thread();
        h.user = { ...CLARA };
        const before = h.db.calls.length;
        const res = await get({ target: 'state', subset: 'eam_live' });
        expect(res.statusCode).toBe(403);
        expect(h.db.calls.length).toBe(before);
    });
});

describe('the boot key', () => {
    it('`liveEams` only while the viewer holds a live thread', async () => {
        expect('liveEams' in wire((await get({ target: 'initial-state' })).body)).toBe(false);
        const id = await thread();
        const body = wire((await get({ target: 'initial-state' })).body);
        expect((body.liveEams as Array<{ id: string }>).map((e) => e.id)).toEqual([id]);
        expect('liveEamsUnavailable' in body).toBe(false);
    });

    it('`liveEamsUnavailable` when the read failed — never a calm boot', async () => {
        await thread();
        h.liveThrows = true;
        const res = await get({ target: 'initial-state' });
        expect(res.statusCode).toBe(200);
        const body = wire(res.body);
        expect(body.liveEamsUnavailable).toBe(true);
        expect('liveEams' in body).toBe(false);
    });

    it('a Client gets neither key, even when the read would fail', async () => {
        await thread();
        h.user = { ...CLARA };
        h.liveThrows = true;
        const body = wire((await get({ target: 'initial-state' })).body);
        expect('liveEams' in body).toBe(false);
        expect('liveEamsUnavailable' in body).toBe(false);
    });

    it('`main` never carries them', async () => {
        await thread();
        const body = wire((await get({ target: 'state', subset: 'main' })).body);
        expect('liveEams' in body).toBe(false);
        expect('liveEamsUnavailable' in body).toBe(false);
    });
});

describe('the 16.0 shim (user:get_active_eam) and the system broadcast\'s fetch-back', () => {
    const asks = (u: ReturnType<typeof viewer>) => ({ organizationId: ORG, userId: u.id, user: u });

    it('answers a stale tab in the old shape: the newest line of the thread the viewer has not acknowledged', async () => {
        const id = await thread('Break off and RTB.');
        vi.setSystemTime(T0 + 2 * MIN);
        await sendEam(ORG, { id: 14, name: 'Ada' }, { body: 'Regroup on me at the gate.', requestId: rid(2) });
        await expect(userActions['user:get_active_eam'](asks(WREN))).resolves.toEqual({ message: 'Regroup on me at the gate.', timestamp: new Date(T0).toISOString() });
        await ackEam(ORG, 2, { eamId: id, rev: 2 });
        await expect(userActions['user:get_active_eam'](asks(WREN))).resolves.toBeNull();
    });

    it('nothing for the sender, for a member with no row, and for a Client — the Client before any read', async () => {
        await thread();
        await expect(userActions['user:get_active_eam'](asks(viewer(1, 13)))).resolves.toBeNull();
        await expect(userActions['user:get_active_eam'](asks(NOBODY))).resolves.toBeNull();
        const reads = h.db.reads('eam_messages').length;
        const asked = h.liveCalls;
        await expect(userActions['user:get_active_eam'](asks(CLARA))).resolves.toBeNull();
        expect(h.db.reads('eam_messages').length).toBe(reads);
        // The shim refuses the Client itself, by role id, before it asks for any thread.
        expect(h.liveCalls).toBe(asked);
    });

    it('the system broadcast\'s body: to the receive set, never to a Client (by role id), whatever they hold', async () => {
        await expect(userActions['user:get_system_broadcast'](asks(WREN))).resolves.toEqual({ message: 'Rally at the hangar.', id: '1' });
        await expect(userActions['user:get_system_broadcast'](asks(CLARA))).resolves.toBeNull();
        await expect(userActions['user:get_system_broadcast'](asks(viewer(41, 16, [])))).resolves.toBeNull();
    });
});

describe('a Client role that cannot be placed fails closed: no EAM for anyone', () => {
    // A recipient holding a staff view permission: the old fallback read them as "not a Client".
    const STAFF = viewer(2, 12, ['user:receive:eam', 'operations:view']);
    const asks = (u: ReturnType<typeof viewer>) => ({ organizationId: ORG, userId: u.id, user: u });
    const unplace = () => { h.db.tables.roles = h.db.tables.roles.filter((r) => r.organization_id !== ORG); cache.clear(); };

    it('the readers: a recipient reads the thread while the role is placed, then could not tell, before any thread is read', async () => {
        const id = await thread();
        expect(await getLiveEamsFor(ORG, STAFF)).toHaveLength(1);
        unplace();
        const before = h.db.reads('eam_messages').length;
        await expect(getLiveEamsFor(ORG, STAFF)).rejects.toBeInstanceOf(EamReadUnavailable);
        await expect(getEamFor(ORG, STAFF, id)).rejects.toBeInstanceOf(EamReadUnavailable);
        expect(h.db.reads('eam_messages').length).toBe(before);
    });

    it('the boot: no thread for a staff recipient while the role is unplaced, and it says it could not tell; liveEams once it is placed', async () => {
        await thread();
        h.user = { ...STAFF };
        h.unplaced = true;
        const refused = wire((await get({ target: 'initial-state' })).body);
        expect('liveEams' in refused).toBe(false);
        // An unplaceable Client role is "could not tell", never a calm boot (the client keeps asking).
        expect(refused.liveEamsUnavailable).toBe(true);
        h.unplaced = false;
        const placed = wire((await get({ target: 'initial-state' })).body);
        expect(placed.liveEams).toHaveLength(1);
        expect('liveEamsUnavailable' in placed).toBe(false);
    });

    it('…while a viewer ON the placed Client role still gets neither key', async () => {
        await thread();
        h.user = { ...CLARA };
        const body = wire((await get({ target: 'initial-state' })).body);
        expect('liveEams' in body).toBe(false);
        expect('liveEamsUnavailable' in body).toBe(false);
    });

    it('the shim and the broadcast: nothing for a staff recipient, before any read; answered once the role is placed', async () => {
        await thread();
        h.unplaced = true;
        const asked = h.liveCalls;
        await expect(userActions['user:get_active_eam'](asks(STAFF))).resolves.toBeNull();
        expect(h.liveCalls).toBe(asked);
        await expect(userActions['user:get_system_broadcast'](asks(STAFF))).resolves.toBeNull();
        h.unplaced = false;
        await expect(userActions['user:get_active_eam'](asks(STAFF))).resolves.not.toBeNull();
        await expect(userActions['user:get_system_broadcast'](asks(STAFF))).resolves.toEqual({ message: 'Rally at the hangar.', id: '1' });
        await expect(userActions['user:get_system_broadcast'](asks(CLARA))).resolves.toBeNull();
    });
});
