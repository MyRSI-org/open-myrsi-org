import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { makeOfficeGrantsDb, type OfficeGrantsDb, type Row } from './fixtures/officeGrantsDb';

// =============================================================================
// The gates read side by side and judged in order. The acting user's read and the ban's are both out before either
// answers, the verdict is the same whichever comes back first, and a read nobody reached leaves nothing unhandled. While
// offices grant, the member's seats are out with Government's switch; while they do not, nothing more is read.
// tests/gateRefusalMatrix.test.ts holds every refusal's answer and cost.
//
// Mutation-proved: the ban started after the acting user (admit.ts), and the other way round (query.ts); the ban judged
// before the acting user; startRead's handler removed; the seats read after Government's; the seats started while the
// policy is off; the Client's seats read; strict's Government read swallowed.
// =============================================================================

const ORG = 'org-1';
const CLIENT_ROLE = 1;
const MEMBER_ROLE = 2;

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/officeGrantsDb').OfficeGrantsDb,
    sysThrows: false,
    audits: [] as any[],
    findActiveBan: null as unknown as (...args: unknown[]) => Promise<unknown>,
    resolveActingUser: null as unknown as (...args: unknown[]) => Promise<unknown>,
    user: null as any,
}));

vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r.event); }, auditLog: vi.fn() }));
vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: 'org-1', ownerId: 'owner-auth', slug: 'org' }) }));
vi.mock('../lib/auth', async (o) => ({ ...(await o<object>()), verifyToken: () => ({ userId: 5 }), tokenIssuedAt: () => new Date(0) }));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Row) => h.db.client.rpc(fn, a) },
    broadcastToOrg: async () => undefined,
    getSystemRoles: async () => {
        if (h.sysThrows) throw new Error('roles unreadable');
        return { client: { id: CLIENT_ROLE, name: 'Client' }, member: { id: MEMBER_ROLE, name: 'Member' } };
    },
}));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db')>()),
    getPlatformSettings: async () => ({}),
    getUserById: async () => h.user,
    findActiveBan: (...a: unknown[]) => h.findActiveBan(...a),
    resolveActingUser: (...a: unknown[]) => h.resolveActingUser(...a),
}));

const { admitResolvedMember } = await import('../lib/live/admit');
const { resolveActingUser } = await import('../lib/db/officeGrants');
const { startRead } = await import('../lib/startRead');
const query = (await import('../api/query')).default;
const { mockRes } = await import('./fixtures/maintenanceDispatcher');

/** A read answered by hand. */
function byHand<T>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}
const turn = () => new Promise<void>((r) => setImmediate(r));

const unhandled: unknown[] = [];
const onUnhandled = (e: unknown) => { unhandled.push(e); };
beforeEach(() => {
    h.audits = [];
    h.sysThrows = false;
    h.user = { id: 5, organizationId: ORG, roleId: MEMBER_ROLE, permissions: ['request:accept'], discordId: '300000000000000003', auth_user_id: null, tokensValidFrom: null };
    unhandled.length = 0;
    process.on('unhandledRejection', onUnhandled);
});
afterEach(() => { process.off('unhandledRejection', onUnhandled); });

const BAN = { id: 7, reason: 'Griefing', expiresAt: null, bannedAt: '2026-11-02T00:00:00Z' };
const CTX = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth' };

/** admitResolvedMember with both reads answered by hand. */
function admit(over: { banExempt?: boolean; user?: any } = {}) {
    const acting = byHand<any>();
    const ban = byHand<any>();
    const started: string[] = [];
    const user = over.user ?? h.user;
    const answer = admitResolvedMember({
        ctx: CTX as never, user, actorIp: undefined, action: 'request:accept', banExempt: over.banExempt === true,
        enforcement: 'skip',
        loader: {
            resolveActingUser: (async () => { started.push('acting'); return acting.promise; }) as never,
            findActiveBan: (async () => { started.push('ban'); return ban.promise; }) as never,
            getOrgEnforcement: (async () => { throw new Error('not asked'); }) as never,
        },
    });
    let settled: unknown = null;
    answer.then((v) => { settled = v; }, (e) => { settled = e; });
    return { acting, ban, started, answer, settled: () => settled, user };
}

describe('admitResolvedMember: the acting user and the ban read together, judged in order', () => {
    it('both reads are out before either answers', async () => {
        const a = admit();
        await turn();
        expect(a.started).toEqual(['acting', 'ban']);
        a.acting.resolve(a.user);
        a.ban.resolve(null);
        expect((await a.answer).ok).toBe(true);
    });

    it('a ban that comes back first refuses nothing until the acting user has answered', async () => {
        const a = admit();
        a.ban.resolve(BAN);
        await turn();
        expect(a.settled()).toBeNull();
        expect(h.audits).toEqual([]);
        a.acting.resolve(a.user);
        expect(await a.answer).toMatchObject({ ok: false, status: 403, body: { code: 'ORG_BANNED' } });
        expect(h.audits).toEqual(['authz.org_ban.denied']);
    });

    it('a ban read that REJECTS first is held, then refuses as a retryable fault, never a ban', async () => {
        const a = admit();
        a.ban.reject(new Error('could not tell'));
        await turn();
        expect(a.settled()).toBeNull();
        a.acting.resolve(a.user);
        expect(await a.answer).toMatchObject({ ok: false, status: 503, body: { code: 'BAN_CHECK_UNAVAILABLE' } });
        await turn();
        expect(unhandled).toEqual([]);
    });

    it('the acting user failing is judged before the ban: a resolve that rejects is thrown as it was, a missing one is the 401, whatever the ban said, and neither leaves a rejection behind', async () => {
        const thrown = admit();
        thrown.ban.reject(new Error('could not tell'));
        thrown.acting.reject(new Error('the resolve failed'));
        await expect(thrown.answer).rejects.toThrow('the resolve failed');

        const missing = admit();
        missing.ban.resolve(BAN);
        missing.acting.resolve(null);
        expect(await missing.answer).toEqual({ ok: false, status: 401, body: { message: 'Unauthorized: User data unavailable.' } });

        const late = admit();
        late.acting.resolve(null);
        expect((await late.answer).ok).toBe(false);
        late.ban.reject(new Error('after the answer left'));
        await turn();
        await turn();
        expect(h.audits).toEqual([]);
        expect(unhandled).toEqual([]);
    });

    it('a member of another org costs neither read', async () => {
        const a = admit({ user: { ...h.user, organizationId: 'org-2' } });
        expect(await a.answer).toMatchObject({ ok: false, status: 403 });
        expect(a.started).toEqual([]);
        expect(h.audits).toEqual(['authz.cross_org.denied']);
    });

    it('an exempt act still reads the ban and still refuses when it cannot be read', async () => {
        const held = admit({ banExempt: true });
        held.acting.resolve(held.user);
        held.ban.reject(new Error('could not tell'));
        expect(await held.answer).toMatchObject({ ok: false, status: 503 });
        const past = admit({ banExempt: true });
        past.acting.resolve(past.user);
        past.ban.resolve(BAN);
        expect((await past.answer).ok).toBe(true);
    });
});

describe('a subset read: the ban and the acting user read together, the ban judged first', () => {
    async function read() {
        const acting = byHand<any>();
        const ban = byHand<any>();
        const started: string[] = [];
        h.findActiveBan = async () => { started.push('ban'); return ban.promise; };
        h.resolveActingUser = async () => { started.push('acting'); return acting.promise; };
        const res = mockRes();
        const done = query({ method: 'GET', query: { target: 'state', subset: 'warrants' }, headers: { cookie: 'myrsi_session=tok', host: 'org.myrsi.org' } } as never, res);
        await turn();
        await turn();
        return { acting, ban, started, res, done };
    }

    it('both are out before either answers; admitted, the read goes on with the acting user', async () => {
        const r = await read();
        expect(r.started).toEqual(['ban', 'acting']);
        r.ban.resolve(null);
        await turn();
        expect(r.res.statusCode).toBe(0);
        r.acting.resolve(h.user);
        await r.done;
        expect(r.res.statusCode).toBe(410);
    });

    it('a ban answers 403 without waiting for the acting user, and a later rejection of that read is nobody\'s', async () => {
        const r = await read();
        r.ban.resolve(BAN);
        await r.done;
        expect(r.res.statusCode).toBe(403);
        expect(r.res.body.code).toBe('ORG_BANNED');
        r.acting.reject(new Error('after the answer left'));
        await turn();
        await turn();
        expect(unhandled).toEqual([]);
    });

    it('the acting user failing first answers nothing: the ban that cannot be read is still the 503', async () => {
        const r = await read();
        r.acting.reject(new Error('the resolve failed'));
        await turn();
        expect(r.res.statusCode).toBe(0);
        r.ban.reject(new Error('could not tell'));
        await r.done;
        expect(r.res.statusCode).toBe(503);
        expect(r.res.body.code).toBe('BAN_CHECK_UNAVAILABLE');
        await turn();
        expect(unhandled).toEqual([]);
    });

    it('a member of another org costs neither read', async () => {
        h.user = { ...h.user, organizationId: 'org-2' };
        const r = await read();
        await r.done;
        expect(r.res.statusCode).toBe(403);
        expect(r.started).toEqual([]);
    });
});

describe('startRead', () => {
    it('holds a rejection nobody awaits, still rejects for who does, and turns a throw before the first await into one', async () => {
        void startRead(() => Promise.reject(new Error('unwatched')));
        const thrown = startRead<number>(() => { throw new Error('at once'); });
        await turn();
        await turn();
        expect(unhandled).toEqual([]);
        await expect(thrown).rejects.toThrow('at once');
        await expect(startRead(() => 4)).resolves.toBe(4);
    });
});

// ── The office grants ────────────────────────────────────────────────────────────────────────────

const iso = (ms: number) => new Date(ms).toISOString();
const policy = (on: boolean): Row => ({ organization_id: ORG, grants_enabled: on, released: ['intel:view'], updated_by_id: null, updated_at: '2026-10-01T00:00:00.000+00:00' });
const actor = (roleId: number) => ({ id: 42, organizationId: ORG, roleId, permissions: ['request:accept'], discordId: '1' }) as never;
const READS = ['office_grant_policy', 'settings', 'government_position_holders'];

/** The office store with every gate statement held until released: what is out at once is what the code started at once. */
function held(on: boolean, governmentOn = true) {
    h.db = makeOfficeGrantsDb({
        office_grant_policy: [policy(on)],
        government_positions: [{ id: 10, organization_id: ORG, name: 'Office', fill_method: 'Appointed', archived_at: null, permissions_granted: ['intel:view'] }],
        government_position_holders: [{ id: 100, organization_id: ORG, position_id: 10, user_id: 42, started_at: iso(Date.now() - 1000), term_ends_at: null, ended_at: null, end_reason: null }],
    });
    h.db.governmentOn = governmentOn;
    const store: OfficeGrantsDb['client'] = h.db.client;
    const out: string[] = [];
    const gates: Array<() => void> = [];
    const wrap = (b: any, table: string): any => new Proxy(b, {
        get(target, prop) {
            const v = target[prop];
            if (prop !== 'then') return typeof v === 'function' ? (...a: unknown[]) => { const r = v.apply(target, a); return r && typeof r === 'object' ? wrap(r, table) : r; } : v;
            return (ok: any, bad: any) => {
                out.push(table);
                return new Promise<void>((r) => { gates.push(r); }).then(() => v.call(target, ok, bad));
            };
        },
    });
    h.db.client = { ...store, from: (t: string) => (READS.includes(t) ? wrap(store.from(t), t) : store.from(t)) } as never;
    /** Let everything out now answer; answers what was out. */
    const release = async () => {
        for (let i = 0; i < 10; i++) await turn();
        const now = out.splice(0);
        for (const go of gates.splice(0)) go();
        for (let i = 0; i < 10; i++) await turn();
        return now.sort();
    };
    return { release };
}

describe('resolveActingUser: the seats beside Government\'s switch', () => {
    it('grants off: the policy alone, and nothing else is read', async () => {
        const g = held(false);
        const done = resolveActingUser(actor(MEMBER_ROLE)) as Promise<any>;
        expect(await g.release()).toEqual(['office_grant_policy']);
        expect((await done).officePermissions).toEqual([]);
        expect(await g.release()).toEqual([]);
    });

    it('grants on: the policy, then the switch and the seats together (two steps, not three), and the grant is given', async () => {
        const g = held(true);
        const done = resolveActingUser(actor(MEMBER_ROLE)) as Promise<any>;
        expect(await g.release()).toEqual(['office_grant_policy']);
        expect(await g.release()).toEqual(['government_position_holders', 'settings']);
        expect((await done).officePermissions).toEqual(['intel:view']);
        expect(await g.release()).toEqual([]);
    });

    it('Government off: a live seat read beside it gives nothing', async () => {
        const g = held(true, false);
        const done = resolveActingUser(actor(MEMBER_ROLE)) as Promise<any>;
        await g.release();
        await g.release();
        expect((await done).officePermissions).toEqual([]);
        expect((await done).permissions).toEqual(['request:accept']);
    });

    it('a Client\'s seats are never read', async () => {
        const g = held(true);
        const done = resolveActingUser(actor(CLIENT_ROLE)) as Promise<any>;
        await g.release();
        expect(await g.release()).toEqual(['settings']);
        expect((await done).officePermissions).toEqual([]);
    });

    it('the seats failing beside Government off, or the switch failing beside good seats: role grants only, nothing unhandled; strict throws the switch\'s fault first', async () => {
        const seatsDown = held(true, false);
        h.db.fail = (c) => (c.table === 'government_position_holders' ? { code: '57014', message: 'timeout' } : null);
        const a = resolveActingUser(actor(MEMBER_ROLE), { strict: true }) as Promise<any>;
        await seatsDown.release();
        await seatsDown.release();
        expect((await a).officePermissions).toEqual([]);

        const switchDown = held(true);
        h.db.fail = (c) => (c.table === 'settings' ? { code: '57014', message: 'timeout' } : null);
        const b = resolveActingUser(actor(MEMBER_ROLE)) as Promise<any>;
        await switchDown.release();
        await switchDown.release();
        expect((await b).officePermissions).toEqual([]);

        const both = held(true);
        h.db.fail = (c) => (c.table === 'office_grant_policy' ? null : { code: '57014', message: 'timeout' });
        const c = resolveActingUser(actor(MEMBER_ROLE), { strict: true });
        const judged = expect(c).rejects.toThrow('The office grant policy could not be read.');
        await both.release();
        await both.release();
        await judged;
        await turn();
        expect(unhandled).toEqual([]);
    });

    it('the Client role that cannot be placed reads no seats: role grants only, and strict throws', async () => {
        h.sysThrows = true;
        const g = held(true);
        const done = resolveActingUser(actor(MEMBER_ROLE)) as Promise<any>;
        await g.release();
        expect(await g.release()).toEqual(['settings']);
        expect((await done).officePermissions).toEqual([]);
        const strict = held(true);
        const judged = expect(resolveActingUser(actor(MEMBER_ROLE), { strict: true })).rejects.toThrow('The Client role could not be placed.');
        await strict.release();
        await strict.release();
        await judged;
    });

    it('a walk that shares its policy read still asks it, and Government, once for all its members', async () => {
        const g = held(true);
        const memo = (await import('../lib/db/officeGrants')).grantingPolicyMemo();
        const done = Promise.all([resolveActingUser(actor(MEMBER_ROLE), { grantingPolicy: memo }), resolveActingUser(actor(MEMBER_ROLE), { grantingPolicy: memo })]) as Promise<any[]>;
        expect(await g.release()).toEqual(['office_grant_policy']);
        expect(await g.release()).toEqual(['settings']);
        expect(await g.release()).toEqual(['government_position_holders', 'government_position_holders']);
        for (const u of await done) expect(u.officePermissions).toEqual(['intel:view']);
    });
});
