import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { timeBudget } from './helpers/timeBudget';

/**
 * The Client-tier "own requests only" rule lived solely in
 * components/views/operations/ServiceRequestsView.tsx, while SERVICE_REQUEST_SELECT
 * ships the free-text incident description, location, threat level, client feedback,
 * the full responder roster and every internal dispatcher note in statusHistory — so
 * the UI filter was never a boundary.
 *
 * These pin the server-side row scope: perm-derived, fail-closed, and replicated by the
 * by-id fetcher so it can't be used to read a row the list would have hidden.
 */

const rows: Record<string, unknown>[] = [
    { id: 'aaaaaaaa-0000-4000-8000-000000000001', client_id: 42, request_responders: [], statusHistory: [] },
];

// Minimal PostgREST builder that records the filters the reader chains onto it. `is` / `not` /
// `gte` are the tab head counts' predicates; they resolve the same `result`, whose missing
// `count` the reader answers as not known — the counts themselves are pinned in
// tests/requestCounts.test.ts.
function makeBuilder(result: { data: unknown; error: unknown }) {
    const calls: { fn: string; args: unknown[] }[] = [];
    const builder: Record<string, unknown> = {};
    for (const fn of ['select', 'eq', 'or', 'order', 'limit', 'in', 'is', 'not', 'gte']) {
        builder[fn] = (...args: unknown[]) => { calls.push({ fn, args }); return builder; };
    }
    builder.single = () => Promise.resolve(result);
    // `await query` on a non-single chain
    builder.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
    return { builder, calls };
}

const state: {
    requests: { data: unknown; error: unknown };
    responders: { data: unknown; error: unknown };
    calls: Record<string, { fn: string; args: unknown[] }[]>;
} = {
    requests: { data: rows, error: null },
    responders: { data: [], error: null },
    calls: {},
};

// The board rule refuses the system Client ROLE ID first: the org's roles are placed here, the board's readers carry a
// non-Client role (3, the Dispatcher), and the Client is role 1.
vi.mock('../lib/db/common.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common.js')>()),
    getSystemRoles: async () => ({ client: { id: 1, name: 'Client' }, member: { id: 2, name: 'Member' }, dispatcher: { id: 3, name: 'Dispatcher' }, admin: { id: 4, name: 'Admin' } }),
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (table: string) => {
            const result = table === 'request_responders' ? state.responders : state.requests;
            const { builder, calls } = makeBuilder(result);
            state.calls[table] = calls;
            return builder;
        },
    },
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
}));

// toServiceRequest is stubbed to identity so the row-scope tests can assert on the raw
// rows they feed in. The feedback tests at the bottom swap in the REAL mapper via this
// holder, because `clientFeedback` — the field scopeRequestFeedback blanks — only exists
// AFTER mapping: against an identity mapper every feedback assertion would pass whether
// or not lib/db.ts scopes anything, i.e. be worthless.
const mapper: { toServiceRequest: (r: unknown) => unknown } = { toServiceRequest: (r) => r };

vi.mock('../lib/db/mappers.js', async (orig) => {
    const actual = await (orig() as Promise<Record<string, unknown>>);
    return { ...actual, toServiceRequest: (r: unknown) => mapper.toServiceRequest(r) };
});

// ── The HTTP edge for the requests page (the `requests_page` describe at the bottom) ──
// api/query.ts's handler runs against the REAL lib/db.ts barrel (so the page reader
// executes end-to-end against the recording builder above); only the session/context
// plumbing the handler needs on its way to the switch is stubbed, plus a spy that
// records what the handler hands the reader before delegating to the real thing.
const hh = vi.hoisted(() => ({
    ctx: null as unknown,
    decoded: null as unknown,
    user: null as unknown,
    /** Every getRequestsPage call the handler made: [organizationId, viewer, cursor, limit]. */
    pageCalls: [] as unknown[][],
}));
vi.mock('../lib/context', () => ({ resolveContext: async () => hh.ctx }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => hh.decoded, tokenIssuedAt: () => new Date(0) };
});
vi.mock('../lib/db', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db')>();
    return {
        ...actual,
        getPlatformSettings: async () => ({}),
        getUserById: async () => hh.user,
        resolveActingUser: async (u: any) => u,
        findActiveBan: async () => null,
        isClientCaller: async () => false,
        getRequestsPage: async (...args: Parameters<typeof actual.getRequestsPage>) => {
            hh.pageCalls.push(args);
            return actual.getRequestsPage(...args);
        },
    };
});

const CLIENT = { id: 42, permissions: ['request:create', 'request:cancel', 'request:rate'] };
const MEMBER = { id: 7, roleId: 3, permissions: ['request:accept', 'request:start', 'request:complete'] };
const DISPATCHER = { id: 9, roleId: 3, permissions: ['request:triage', 'request:dispatch', 'request:update'] };
// A member off the board (role 2, the Member role here, holding no board perm) who is not on the Client role.
const OFF_BOARD = { id: 42, roleId: 2, permissions: ['request:create', 'request:cancel', 'request:rate'] };

const orFilters = () => (state.calls['service_requests'] || []).filter(c => c.fn === 'or').map(c => String(c.args[0]));

beforeEach(() => {
    state.calls = {};
    state.requests = { data: rows, error: null };
    state.responders = { data: [], error: null };
    mapper.toServiceRequest = (r) => r;
});

// The first cold import of lib/db.js takes seconds under load; take it once here, on its own budget.
beforeAll(async () => {
    await import('../lib/db.js');
}, timeBudget(60_000));

describe('getRequestsState row scope', () => {
    it('does NOT row-scope a viewer holding a dispatch-board perm', async () => {
        const db = await import('../lib/db.js');
        await db.getRequestsState('org-1', DISPATCHER);
        expect(orFilters()).toEqual([]);
    });

    it('leaves the ordinary member board unchanged (accept/start/complete are board perms)', async () => {
        const db = await import('../lib/db.js');
        await db.getRequestsState('org-1', MEMBER);
        expect(orFilters()).toEqual([]);
    });

    it('a viewer on the system Client ROLE ID is row-scoped whatever their role holds, every board perm and feedback included', async () => {
        const db = await import('../lib/db.js');
        const DRIFTED = { id: 42, roleId: 1, permissions: [...DISPATCHER.permissions, 'request:view:feedback', 'request:delete'] };
        await db.getRequestsState('org-1', DRIFTED);
        expect(orFilters()).toEqual(['client_id.eq.42']);
        const { canReadRequestBoard, canViewRequestFeedback } = await import('../lib/db/requestScope.js');
        expect(canReadRequestBoard(DRIFTED, 1)).toBe(false);
        expect(canViewRequestFeedback(DRIFTED, 1)).toBe(false);
        // A Client role that cannot be placed reads no board at all (fail closed); a viewer with no role id is not a board reader.
        expect(canReadRequestBoard(DISPATCHER, null)).toBe(false);
        expect(canReadRequestBoard({ id: 9, permissions: DISPATCHER.permissions }, 1)).toBe(false);
        expect(canReadRequestBoard(DISPATCHER, 1)).toBe(true);
    });

    it('scopes a Client to their own client_id', async () => {
        const db = await import('../lib/db.js');
        await db.getRequestsState('org-1', CLIENT);
        expect(orFilters()).toEqual(['client_id.eq.42']);
    });

    it('widens a non-board viewer to requests they respond to', async () => {
        // A REAL request id (SR- + six base-36).
        state.responders = { data: [{ request_id: 'SR-B0B002' }], error: null };
        const db = await import('../lib/db.js');
        await db.getRequestsState('org-1', OFF_BOARD);
        // ONE scope string for the list and the six tab counts: every `.or()` is the same.
        expect(new Set(orFilters())).toEqual(new Set(['client_id.eq.42,id.in.(SR-B0B002)']));
        expect(orFilters()[0]).toBe('client_id.eq.42,id.in.(SR-B0B002)');
    });

    it('a Client is never widened by a crew seat: only their own requests, even with responder rows', async () => {
        state.responders = { data: [{ request_id: 'SR-B0B002' }], error: null };
        const db = await import('../lib/db.js');
        await db.getRequestsState('org-1', { ...CLIENT, roleId: 1 });
        expect(orFilters()).toEqual(['client_id.eq.42']);
        await db.getRequestsState('org-1', CLIENT);
        expect(orFilters()).toEqual(['client_id.eq.42']);
        // and the crew rows were never read for them
        expect(state.calls['request_responders']).toBeUndefined();
    });

    it('fails CLOSED to zero rows when the viewer has no resolvable identity', async () => {
        const db = await import('../lib/db.js');
        const empty = {
            requests: [],
            counts: { open: 0, needs_triage: 0, accepted: 0, en_route: 0, queued: 0, closed_today: 0, all: 0 },
            _meta: { cap: 200, returned: 0, saturated: false, oldestIncludedAt: null, oldestIncludedId: null },
        };
        await expect(db.getRequestsState('org-1', null)).resolves.toEqual(empty);
        await expect(db.getRequestsState('org-1', undefined)).resolves.toEqual(empty);
        // and it never issued the unscoped query
        expect(state.calls['service_requests']).toBeUndefined();
    });

    it('still fails closed on a missing org', async () => {
        const db = await import('../lib/db.js');
        await expect(db.getRequestsState(undefined, DISPATCHER)).rejects.toThrow(/organizationId is required/);
    });
});

describe('getRequestDetail read-parity', () => {
    it('returns the row to a board viewer', async () => {
        const db = await import('../lib/db.js');
        const out = await db.getRequestDetail('org-1', 'aaaaaaaa-0000-4000-8000-000000000001', DISPATCHER);
        expect(out).not.toBeNull();
    });

    it('returns the row to the requesting client', async () => {
        state.requests = { data: rows[0], error: null };
        const db = await import('../lib/db.js');
        const out = await db.getRequestDetail('org-1', 'aaaaaaaa-0000-4000-8000-000000000001', CLIENT);
        expect(out).not.toBeNull();
    });

    it('returns null for a non-board viewer who is neither client nor responder', async () => {
        state.requests = { data: rows[0], error: null };
        const db = await import('../lib/db.js');
        const stranger = { id: 99, permissions: ['request:create'] };
        expect(await db.getRequestDetail('org-1', 'aaaaaaaa-0000-4000-8000-000000000001', stranger)).toBeNull();
    });

    it('returns the row to a non-board viewer who IS a responder on it', async () => {
        state.requests = {
            data: { ...rows[0], client_id: 1, request_responders: [{ user: { id: 99 } }] },
            error: null,
        };
        const db = await import('../lib/db.js');
        const responder = { id: 99, roleId: 2, permissions: ['request:create'] };
        expect(await db.getRequestDetail('org-1', 'aaaaaaaa-0000-4000-8000-000000000001', responder)).not.toBeNull();
    });

    it('returns null to a Client on its crew who did not ask for it (a seat left on a closed request opens nothing)', async () => {
        state.requests = {
            data: { ...rows[0], client_id: 1, request_responders: [{ user: { id: 99 } }] },
            error: null,
        };
        const db = await import('../lib/db.js');
        expect(await db.getRequestDetail('org-1', 'aaaaaaaa-0000-4000-8000-000000000001', { id: 99, roleId: 1, permissions: ['request:create'] })).toBeNull();
        expect(await db.getRequestDetail('org-1', 'aaaaaaaa-0000-4000-8000-000000000001', { id: 99, permissions: ['request:create'] })).toBeNull();
    });

    it('fails closed on a missing org', async () => {
        const db = await import('../lib/db.js');
        await expect(db.getRequestDetail(undefined, 'aaaaaaaa-0000-4000-8000-000000000001', DISPATCHER))
            .rejects.toThrow(/organizationId is required/);
    });
});

/**
 * `client_feedback` is a SECOND boundary living inside the board. The row scope above
 * decides WHICH requests a viewer reads; `request:view:feedback` decides whether the
 * free-text the client wrote about the mission — and about the members who ran it —
 * comes with them. It was shipping to every board viewer through subset=requests,
 * subset=request_detail and the boot bundle (getState → getRequestsState); the only gate
 * was a render-time `&& canViewFeedback` in ServiceRequestDetailView.tsx, which never
 * stopped the text reaching the browser. lib/db.ts now blanks the MAPPED field through
 * scopeRequestFeedback(), applied identically by the list and the by-id reader.
 */
describe('client feedback scope', () => {
    const FEEDBACK = 'Lead responder turned up drunk and rammed my Cutlass.';

    // client_id matches CLIENT.id so this row is readable by the ownership branch too.
    const RATED_ROW = {
        id: 'cccccccc-0000-4000-8000-000000000003',
        client_id: 42,
        client_rating: 5,
        client_feedback: FEEDBACK,
        rated: true,
        request_responders: [],
        statusHistory: [],
    };

    // A board viewer who additionally holds the feedback perm (Dispatcher-and-above).
    const FEEDBACK_READER = { id: 9, roleId: 3, permissions: ['request:triage', 'request:view:feedback'] };

    type MaybeScoped = { clientFeedback?: string; clientRating?: number };

    beforeEach(async () => {
        // The real mapper — see the `mapper` holder at the top of the file for why.
        const actual = await vi.importActual<{ toServiceRequest: (r: unknown) => unknown }>('../lib/db/mappers.js');
        mapper.toServiceRequest = actual.toServiceRequest;
        state.requests = { data: [RATED_ROW], error: null };
    });

    const listOne = async (viewer: unknown): Promise<MaybeScoped> => {
        state.requests = { data: [RATED_ROW], error: null };   // a bare `await query` yields rows
        const db = await import('../lib/db.js');
        const { requests } = await db.getRequestsState('org-1', viewer as never);
        expect(requests).toHaveLength(1);   // the row itself must still arrive
        return requests[0] as MaybeScoped;
    };

    const detailOne = async (viewer: unknown): Promise<MaybeScoped> => {
        state.requests = { data: RATED_ROW, error: null };   // .single() resolves an object
        const db = await import('../lib/db.js');
        const out = await db.getRequestDetail('org-1', RATED_ROW.id, viewer as never);
        expect(out).not.toBeNull();
        return out as MaybeScoped;
    };

    it('still ships the feedback to a viewer holding request:view:feedback', async () => {
        // Over-restriction is the failure mode this repo cares about most: a Dispatcher
        // reading an AAR must still get the text on both paths.
        expect((await listOne(FEEDBACK_READER)).clientFeedback).toBe(FEEDBACK);
        expect((await detailOne(FEEDBACK_READER)).clientFeedback).toBe(FEEDBACK);
    });

    it('blanks it for a board viewer without the perm — from the list AND by id', async () => {
        // MEMBER holds accept/start/complete, so canReadRequestBoard() is true and the row
        // is NOT hidden — only the free-text column goes. Pre-fix both of these returned
        // FEEDBACK verbatim. The by-id assertion is the read-parity half: a detail fetcher
        // that returns a field the list blanked is just a slower leak.
        const listed = await listOne(MEMBER);
        const byId = await detailOne(MEMBER);

        expect(listed.clientFeedback).toBeUndefined();
        expect(byId.clientFeedback).toBeUndefined();

        // …and gone off the wire, not merely `undefined` in-process: JSON.stringify is what
        // api/query.ts actually hands the browser, and it drops undefined-valued keys.
        expect(JSON.parse(JSON.stringify(listed))).not.toHaveProperty('clientFeedback');
        expect(JSON.parse(JSON.stringify(byId))).not.toHaveProperty('clientFeedback');
    });

    it('never strips the numeric clientRating from either viewer', async () => {
        // ServiceRequestsView and MdtRequestRow read clientRating with no perm check — blanking
        // it alongside the text would empty every rating badge.
        expect((await listOne(MEMBER)).clientRating).toBe(5);
        expect((await detailOne(MEMBER)).clientRating).toBe(5);
        expect((await listOne(FEEDBACK_READER)).clientRating).toBe(5);
    });

    it('withholds it from an ordinary Member seeded with MEMBER_DEFAULT_PERMS', async () => {
        // The population the fix actually changes. Pinned against the REAL seed arrays so
        // this cannot be quietly undone by granting the perm to Member, and so the other
        // direction stays true too: Dispatcher must keep it, or the fix would blank the
        // feedback for literally everyone below the owner.
        const { MEMBER_DEFAULT_PERMS, DISPATCHER_DEFAULT_PERMS } = await import('../lib/db/seeder.js');
        expect(MEMBER_DEFAULT_PERMS).not.toContain('request:view:feedback');
        expect(DISPATCHER_DEFAULT_PERMS).toContain('request:view:feedback');

        const seededMember = { id: 7, roleId: 3, permissions: [...MEMBER_DEFAULT_PERMS] };
        const listed = await listOne(seededMember);

        expect(orFilters()).toEqual([]);            // board itself unchanged for a Member
        expect(listed.clientFeedback).toBeUndefined();
    });

    // A client sees the words they wrote with their own rating, on their own request only. The perm still decides
    // for everybody else; authorship is the row's client_id against the viewer's id.
    describe('the author reads their own words back, and nobody else gains anything', () => {
        // Real Clients: on the system Client role (1 here), holding the client defaults and no feedback perm.
        const AUTHOR = { id: 42, roleId: 1, permissions: ['request:create', 'request:cancel', 'request:rate'] };
        const OTHER_CLIENT = { id: 43, roleId: 1, permissions: ['request:create', 'request:cancel', 'request:rate'] };

        it('the author, on the Client role, reads their own words from the list AND by id', async () => {
            expect((await listOne(AUTHOR)).clientFeedback).toBe(FEEDBACK);
            expect((await detailOne(AUTHOR)).clientFeedback).toBe(FEEDBACK);
            // An author whose permissions failed to hydrate is still the author.
            expect((await detailOne({ id: 42, roleId: 1 })).clientFeedback).toBe(FEEDBACK);
        });

        it('another Client never reads them: by id the row is not theirs (null), and a row that reached them is blanked', async () => {
            const db = await import('../lib/db.js');
            state.requests = { data: RATED_ROW, error: null };
            expect(await db.getRequestDetail('org-1', RATED_ROW.id, OTHER_CLIENT as never)).toBeNull();
            // The recording builder answers whatever the filter asked, so the list hands this Client somebody else's row:
            // the words still do not ride it.
            const listed = await listOne(OTHER_CLIENT);
            expect(listed.clientFeedback).toBeUndefined();
            expect(JSON.parse(JSON.stringify(listed))).not.toHaveProperty('clientFeedback');
        });

        it('a member without request:view:feedback reads nothing, on the board or as the row\'s responder', async () => {
            expect((await listOne(MEMBER)).clientFeedback).toBeUndefined();
            expect((await detailOne(MEMBER)).clientFeedback).toBeUndefined();
            const OFF_BOARD_MEMBER = { id: 11, roleId: 2, permissions: ['request:create'] };
            state.requests = { data: { ...RATED_ROW, request_responders: [{ user: { id: 11 } }] }, error: null };
            const db = await import('../lib/db.js');
            const asResponder = await db.getRequestDetail('org-1', RATED_ROW.id, OFF_BOARD_MEMBER as never) as MaybeScoped | null;
            expect(asResponder).not.toBeNull();
            expect(asResponder?.clientFeedback).toBeUndefined();
        });

        it('a viewer whose id is not a number is never the author', async () => {
            const db = await import('../lib/db.js');
            state.requests = { data: RATED_ROW, error: null };
            expect(await db.getRequestDetail('org-1', RATED_ROW.id, { id: '42', roleId: 1, permissions: [] } as never)).toBeNull();
        });
    });

    it('fails closed for a viewer with no permissions array at all', async () => {
        // canViewRequestFeedback guards with Array.isArray, so a viewer whose perms failed
        // to hydrate reads as "no perms" rather than throwing past the gate.
        const { canViewRequestFeedback } = await import('../lib/db/requestScope.js');
        expect(canViewRequestFeedback({ id: 9, roleId: 3 } as never, 1)).toBe(false);
        expect(canViewRequestFeedback({ id: 9, roleId: 3, permissions: null } as never, 1)).toBe(false);
    });
});

/**
 * GET /api/query?target=state&subset=requests_page — the ALL tab's page past the window,
 * at the HTTP edge. The two cursor halves are interpolated into a PostgREST filter by the
 * reader, so the handler shape-checks BOTH before any db call and answers 400 `{ message:
 * 'Invalid cursor' }`; a good cursor rides through VERBATIM (never Date-canonicalised —
 * that drops PostgREST's microseconds and skips a tie row) with the raw `Number(limit)`,
 * which the reader clamps. The reader itself is pinned in tests/requestsPage.test.ts; here
 * the handler runs it end-to-end against the recording builder so the row scope is
 * provable at the edge too.
 */
describe('GET /api/query?subset=requests_page — the handler', () => {
    const TENANT = { type: 'TENANT', organizationId: 'org-1', ownerId: 'owner-auth-id', slug: 'lyra' };
    const dispatcherUser = { ...DISPATCHER, organizationId: 'org-1', role: 'Member', auth_user_id: 'u9' };
    const clientUser = { ...CLIENT, organizationId: 'org-1', role: 'Client', auth_user_id: 'u42' };
    const BEFORE = '2026-09-19T08:00:00.000001+00:00';   // the PostgREST form, microseconds and all
    const PAGE_ROW = { id: 'SR-B0B001', client_id: 42, created_at: '2026-09-18T07:00:00.000002+00:00', request_responders: [], statusHistory: [] };

    function mockRes() {
        const res = { statusCode: 0, body: undefined as unknown, headers: {} as Record<string, string> } as Record<string, unknown> & { statusCode: number; body: unknown };
        res.status = (c: number) => { res.statusCode = c; return res; };
        res.json = (b: unknown) => { res.body = b; return res; };
        res.setHeader = (k: string, v: string) => { (res.headers as Record<string, string>)[k] = v; return res; };
        return res;
    }
    const pageReq = (query: Record<string, unknown>) => ({
        method: 'GET',
        query: { target: 'state', subset: 'requests_page', ...query },
        headers: { cookie: 'myrsi_session=tok' },
    });
    const run = async (query: Record<string, unknown>, user: unknown = dispatcherUser) => {
        hh.ctx = TENANT; hh.decoded = { userId: (user as { id: number }).id }; hh.user = user;
        state.requests = { data: [PAGE_ROW], error: null };
        const { default: handler } = await import('../api/query.js');
        const res = mockRes();
        await handler(pageReq(query) as never, res as never);
        return res;
    };
    const listCalls = (fn: string) => (state.calls['service_requests'] || []).filter(c => c.fn === fn).map(c => c.args);

    beforeEach(() => {
        hh.pageCalls = [];
    });

    it.each([
        ['a missing before_id', { before: BEFORE }],
        ['a missing before', { before_id: 'SR-B0B001' }],
        ['no cursor at all', {}],
        ['a malformed before', { before: 'yesterday', before_id: 'SR-B0B001' }],
        // Shape-valid but calendar-impossible: past the regex, refused by the Date.parse gate
        // (Postgres would refuse the cast and the handler would answer a 500 instead).
        ['a calendar-impossible before', { before: '2026-13-45', before_id: 'SR-B0B001' }],
        ['an impossible clock in before', { before: '2026-09-20T99:99:99+99:99', before_id: 'SR-B0B001' }],
        // The other way round: Date.parse ACCEPTS these, but neither is the ISO shape the
        // filter string admits — the regex is the gate here, not the Date; without it the
        // reader would throw and the handler answer 500.
        ['a prose date Date.parse accepts', { before: 'September 20, 2026', before_id: 'SR-B0B001' }],
        ['a slashed date Date.parse accepts', { before: '2026/09/20', before_id: 'SR-B0B001' }],
        ['a filter smuggled into before', { before: `${BEFORE},id.eq.SR-000001`, before_id: 'SR-B0B001' }],
        ['a malformed before_id', { before: BEFORE, before_id: 'SR-1' }],
        ['a seven-character before_id', { before: BEFORE, before_id: 'SR-ABCDEFG' }],
        ['a duplicated before (an array)', { before: [BEFORE, BEFORE], before_id: 'SR-B0B001' }],
        ['a duplicated before_id (an array)', { before: BEFORE, before_id: ['SR-B0B001', 'SR-B0B002'] }],
    ])('%s → 400 Invalid cursor, before any db call', async (_label, query) => {
        const res = await run(query);
        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({ message: 'Invalid cursor' });
        expect(hh.pageCalls).toEqual([]);
        expect(state.calls['service_requests']).toBeUndefined();
    });

    it('a good cursor → 200 passthrough: the reader gets the VERBATIM cursor and the raw limit, and clamps it', async () => {
        const res = await run({ before: BEFORE, before_id: 'SR-B0B001', limit: '500' });
        expect(res.statusCode).toBe(200);
        // What the handler handed the reader — the stamp untouched, the id untouched, Number('500').
        expect(hh.pageCalls).toEqual([['org-1', dispatcherUser, { before: BEFORE, beforeId: 'SR-B0B001' }, 500]]);
        // …and what the reader did with it: the keyset carries the stamp byte-for-byte, the cap is REQUEST_PAGE_MAX.
        expect(listCalls('or')).toEqual([[`created_at.lt.${BEFORE},and(created_at.eq.${BEFORE},id.lt.SR-B0B001)`]]);
        expect(listCalls('limit')).toEqual([[100]]);
        // The reader's shape rides through as-is.
        const body = res.body as { requests: unknown[]; _meta: unknown };
        expect(body.requests).toHaveLength(1);
        expect(body._meta).toEqual({ limit: 100, returned: 1, hasMore: false, next: { before: PAGE_ROW.created_at, beforeId: PAGE_ROW.id } });
    });

    it('a non-numeric limit is the page size; an absent one too', async () => {
        await run({ before: BEFORE, before_id: 'SR-B0B001', limit: 'abc' });
        expect(hh.pageCalls[0][3]).toBeNaN();
        expect(listCalls('limit')).toEqual([[50]]);
        state.calls = {};
        await run({ before: BEFORE, before_id: 'SR-B0B001' });
        expect(listCalls('limit')).toEqual([[50]]);
    });

    it('is not permission-gated — a Client pages under THEIR row scope, the same .or() as their window', async () => {
        const res = await run({ before: BEFORE, before_id: 'SR-B0B001' }, clientUser);
        expect(res.statusCode).toBe(200);
        expect(hh.pageCalls[0][1]).toBe(clientUser);
        // The viewer's scope FIRST, then the keyset — two `.or()`s PostgREST ANDs.
        expect(listCalls('or')).toEqual([
            ['client_id.eq.42'],
            [`created_at.lt.${BEFORE},and(created_at.eq.${BEFORE},id.lt.SR-B0B001)`],
        ]);
    });
});
