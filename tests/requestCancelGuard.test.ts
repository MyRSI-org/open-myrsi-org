import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// request:cancel — ownership + state precondition (previously neither)
// =============================================================================
// `request:cancel` is seeded onto the Client role AND the Member role, and its
// own description is "Cancel Own Request". The action nonetheless dispatched
// straight into updateRequestStatus with NO owner check and NO status
// precondition, so any member could walk the request board — which hands every
// member the ids of the whole org's open missions — and cancel all of them in a
// loop. Each one fired a "Request Update: Cancelled" notification at the victim
// client and wrote a status_history row whose note said "by client". It could
// also re-transition an already-delivered request months later, corrupting
// service history and analytics.
//
// The fix routes the action through db.cancelServiceRequest, which owns three
// separate rules. The ORDER of the first two is itself a security property and
// is pinned below: ownership is resolved BEFORE status, so the action cannot be
// used as a status oracle over requests the caller cannot otherwise read.
//
// Behaviour-true stub: rows live in memory, the accumulated .eq() predicates act
// as a WHERE, and every UPDATE / INSERT that actually matched is recorded — so a
// test can assert not merely "it threw" but "nothing was written and nobody was
// notified".

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        /** Every UPDATE that matched >= 1 row, with the predicates it ran under. */
        writes: [] as Array<{ table: string; payload: Record<string, unknown>; preds: Array<[string, unknown]> }>,
        /** Every INSERT attempted (status_history is the audit trail we care about). */
        inserted: [] as Array<{ table: string; payload: Record<string, unknown> }>,
    };

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        let verb: 'select' | 'update' | 'insert' | 'delete' | null = null;
        let payload: Record<string, unknown> = {};

        const matched = () => (state.rows[table] || []).filter(r =>
            preds.every(([col, val]) => (val === null ? r[col] == null : String(r[col]) === String(val))));

        const settle = () => {
            if (verb === 'insert') { state.inserted.push({ table, payload }); return [{ id: 'inserted', ...payload }]; }
            const rows = matched();
            if (verb === 'update') {
                if (rows.length) state.writes.push({ table, payload, preds: [...preds] });
                for (const r of rows) Object.assign(r, payload);
            }
            return rows;
        };

        const builder: Record<string, unknown> = {
            select: () => { verb = verb ?? 'select'; return builder; },
            update: (p: Record<string, unknown>) => { verb = 'update'; payload = p; return builder; },
            insert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return builder; },
            upsert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            is: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            in: () => builder,
            order: () => builder,
            limit: () => builder,
            single: async () => ({ data: settle()[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()[0] ?? null, error: null }),
            then: (res: (v: unknown) => unknown) =>
                Promise.resolve({ data: settle(), error: null, count: matched().length }).then(res),
        };
        return builder;
    }

    // Recorder for the ACTION-layer half of the file (see the last describe):
    // the lib/db barrel is mocked there so the arguments the handler forwards
    // are observable. Declared inside vi.hoisted because vi.mock factories are
    // hoisted above every top-level const.
    const dbCalls: Array<{ fn: string; args: unknown[] }> = [];
    const record = (fn: string) => (...args: unknown[]) => { dbCalls.push({ fn, args }); return Promise.resolve(undefined); };

    return {
        state,
        supabase: { from: (t: string) => makeBuilder(t) },
        notify: vi.fn().mockResolvedValue(undefined),
        dbCalls,
        record,
    };
});

vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
    broadcastToOrg: vi.fn(),
}));
// requests.ts imports `notify` too (the dispatchMembers fan-out). The "nobody
// was told" assertions below cover BOTH writers through the one spy.
// resolveNotifications is the action layer's (request:cancel resolves the filed
// action after the db write — tests/requestOwedWork.test.ts pins that pair).
vi.mock('../lib/db/notifications.js', () => ({
    createNotification: h.notify,
    notify: h.notify,
    resolveNotifications: vi.fn().mockResolvedValue(0),
}));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/users.js', () => ({ adminAdjustUserReputation: vi.fn().mockResolvedValue(undefined) }));
// requests.ts imports the duty reading for the create paths; nothing here creates,
// and this stub does not know duty_shifts.
vi.mock('../lib/db/duty.js', () => ({ getDutyReading: vi.fn().mockResolvedValue({ mode: 'availability', onDutyCount: 1 }) }));

// The lib/db BARREL (what api/actions/requests.ts imports). Mocking it leaves the
// direct `lib/db/requests` import above untouched — the two halves of this file
// exercise different layers.
vi.mock('../lib/db', () => ({
    cancelServiceRequest: h.record('cancelServiceRequest'),
    updateRequestStatus: h.record('updateRequestStatus'),
    completeRequest: h.record('completeRequest'),
}));
vi.mock('../lib/discord', () => ({ sendDiscordChannelMessage: vi.fn().mockResolvedValue(undefined) }));

import { ServiceRequestStatus } from '../types';
import { SecurityDenial } from '../lib/errors';
import { CLIENT_DEFAULT_PERMS } from '../lib/clientRolePermissions';
import { MEMBER_DEFAULT_PERMS, DISPATCHER_DEFAULT_PERMS } from '../lib/db/seeder';

const { cancelServiceRequest } = await import('../lib/db/requests');

const ORG = 'org-1';
const REQ = 'SR-OPEN1';
const OWNER = 42;       // the client who raised REQ
const STRANGER = 7;     // an ordinary member holding request:cancel and nothing more
const DISPATCH = 9;     // holds request:dispatch
/** A dispatch stand-down carries the dispatcher's reason; the client reads it. */
const REASON = 'Crew unavailable tonight';

/** Statuses a completion report may close a request into — terminal for everyone. */
const TERMINAL = [
    ServiceRequestStatus.Success,
    ServiceRequestStatus.Failed,
    ServiceRequestStatus.Cancelled,
    ServiceRequestStatus.Refused,
    ServiceRequestStatus.Aborted,
    ServiceRequestStatus.GameError,
];

/** Seed one in-org request. `clientId: null` is the ad-hoc walk-in shape. */
function seed(status: ServiceRequestStatus = ServiceRequestStatus.Submitted, clientId: number | null = OWNER) {
    h.state.rows = {
        service_requests: [
            { id: REQ, organization_id: ORG, client_id: clientId, status, service_type: 'Rescue' },
        ],
        status_history: [],
    };
    h.state.writes = [];
    h.state.inserted = [];
    h.notify.mockClear();
}

const statusOf = () => h.state.rows.service_requests[0].status;
const statusWrites = () => h.state.writes.filter(w => w.table === 'service_requests');
const historyRows = () => h.state.inserted.filter(i => i.table === 'status_history').map(i => i.payload as { note: unknown; updated_by: unknown; client_visible: unknown; status: unknown });

/** Nothing was written and nobody was told — the shape a denial must leave behind. */
function expectUntouched(originalStatus: ServiceRequestStatus) {
    expect(statusWrites()).toEqual([]);
    expect(h.state.inserted).toEqual([]);
    expect(h.notify).not.toHaveBeenCalled();
    expect(statusOf()).toBe(originalStatus);
}

/** The denial's audit classification, which is what the dispatcher records. */
async function denialOf(p: Promise<unknown>): Promise<SecurityDenial> {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err, 'expected a rejection').toBeInstanceOf(SecurityDenial);
    return err as SecurityDenial;
}

beforeEach(() => seed());

// -----------------------------------------------------------------------------
// The premise: the permission grants nothing about WHOSE request this is.
// -----------------------------------------------------------------------------
describe('request:cancel is a broadly-granted permission, so it is not the boundary', () => {
    it('is a Client AND a Member default, while request:dispatch is Dispatcher-only', () => {
        expect(CLIENT_DEFAULT_PERMS).toContain('request:cancel');
        expect(MEMBER_DEFAULT_PERMS).toContain('request:cancel');
        // The dispatcher-tier override this guard keys off is NOT handed to the
        // two roles above — that asymmetry is the whole point of the check.
        expect(MEMBER_DEFAULT_PERMS).not.toContain('request:dispatch');
        expect(CLIENT_DEFAULT_PERMS).not.toContain('request:dispatch');
        expect(DISPATCHER_DEFAULT_PERMS).toContain('request:dispatch');
    });
});

describe('cancelServiceRequest — fail-closed opener', () => {
    it('throws on a missing organizationId instead of running unscoped', async () => {
        await expect(cancelServiceRequest(REQ, OWNER, undefined, false))
            .rejects.toThrow(/cancelServiceRequest: organizationId is required/);
        expectUntouched(ServiceRequestStatus.Submitted);
    });

    it('throws for dispatch too — the override does not skip the org scope', async () => {
        await expect(cancelServiceRequest(REQ, DISPATCH, undefined, true))
            .rejects.toThrow(/organizationId is required/);
        expectUntouched(ServiceRequestStatus.Submitted);
    });
});

describe('the request must resolve inside the caller‘s org', () => {
    it('denies an unknown id as a cross-org denial', async () => {
        const err = await denialOf(cancelServiceRequest('SR-NOPE', OWNER, ORG, false));
        expect(err.auditEvent).toBe('authz.cross_org.denied');
        expect(err.message).toMatch(/not found or access denied/i);
        expectUntouched(ServiceRequestStatus.Submitted);
    });

    it('denies a foreign tenant‘s request even to a dispatcher', async () => {
        h.state.rows.service_requests = [
            { id: REQ, organization_id: 'other-org', client_id: OWNER, status: ServiceRequestStatus.Submitted },
        ];
        const err = await denialOf(cancelServiceRequest(REQ, DISPATCH, ORG, true));
        expect(err.auditEvent).toBe('authz.cross_org.denied');
        expect(statusWrites()).toEqual([]);
        expect(h.state.rows.service_requests[0].status).toBe(ServiceRequestStatus.Submitted);
    });

    it('carries only non-identifying ids in the audit fields', async () => {
        const err = await denialOf(cancelServiceRequest('SR-NOPE', STRANGER, ORG, false));
        expect(err.auditFields).toEqual({ organizationId: ORG, requestId: 'SR-NOPE', userId: STRANGER });
    });
});

// -----------------------------------------------------------------------------
// The board-walk: the actual reported hole.
// -----------------------------------------------------------------------------
describe('only the owning client (or dispatch) may cancel', () => {
    it('lets the owning client cancel their own submitted request', async () => {
        await cancelServiceRequest(REQ, OWNER, ORG, false);
        expect(statusOf()).toBe(ServiceRequestStatus.Cancelled);
    });

    it('denies an ordinary member cancelling somebody else‘s request', async () => {
        const err = await denialOf(cancelServiceRequest(REQ, STRANGER, ORG, false));
        expect(err.auditEvent).toBe('authz.ownership.denied');
        // A missing request's words, so another's request id is no oracle.
        expect(err.message).toBe('Request not found or access denied.');
        expectUntouched(ServiceRequestStatus.Submitted);
    });

    // The regression in one shot: the member walks the whole board and lands
    // nothing — no status change, no status_history row falsely signed "by
    // client", and no notification fired at any victim.
    it('a member cannot clear the board: every foreign request survives untouched', async () => {
        h.state.rows.service_requests = [1, 2, 3].map(n => ({
            id: `SR-${n}`, organization_id: ORG, client_id: 100 + n,
            status: ServiceRequestStatus.Submitted, service_type: 'Rescue',
        }));
        for (const n of [1, 2, 3]) {
            await expect(cancelServiceRequest(`SR-${n}`, STRANGER, ORG, false)).rejects.toThrow(SecurityDenial);
        }
        expect(h.state.rows.service_requests.map(r => r.status))
            .toEqual([ServiceRequestStatus.Submitted, ServiceRequestStatus.Submitted, ServiceRequestStatus.Submitted]);
        expect(h.state.writes).toEqual([]);
        expect(h.state.inserted).toEqual([]);
        expect(h.notify).not.toHaveBeenCalled();
    });

    it('lets a dispatcher stand down a request they do not own', async () => {
        await cancelServiceRequest(REQ, DISPATCH, ORG, true, REASON);
        expect(statusOf()).toBe(ServiceRequestStatus.Cancelled);
    });

    it('scopes the cancelling write to the org', async () => {
        await cancelServiceRequest(REQ, OWNER, ORG, false);
        const write = statusWrites()[0];
        expect(write.payload.status).toBe(ServiceRequestStatus.Cancelled);
        expect(write.preds).toContainEqual(['organization_id', ORG]);
        expect(write.preds).toContainEqual(['id', REQ]);
    });
});

// -----------------------------------------------------------------------------
// The ordering property. This is deliberate and load-bearing.
// -----------------------------------------------------------------------------
describe('ownership is resolved BEFORE status — the action is not a status oracle', () => {
    // Reversing the two checks would let any member probe the board: "already
    // closed" vs "not yours" distinguishes a delivered mission from a live one
    // on a request they are not permitted to read at all.
    it.each([
        ServiceRequestStatus.Submitted,
        ServiceRequestStatus.Triaged,
        ServiceRequestStatus.Accepted,
        ServiceRequestStatus.InProgress,
        ServiceRequestStatus.Success,
        ServiceRequestStatus.Failed,
        ServiceRequestStatus.Cancelled,
        ServiceRequestStatus.Refused,
        ServiceRequestStatus.Aborted,
        ServiceRequestStatus.GameError,
    ])('a non-owner gets the SAME ownership denial from %s', async (status) => {
        seed(status);
        const err = await denialOf(cancelServiceRequest(REQ, STRANGER, ORG, false));
        expect(err.auditEvent).toBe('authz.ownership.denied');
        // A missing request's words, so another's request id is no oracle.
        expect(err.message).toBe('Request not found or access denied.');
        // Nothing about the row's state may leak through the copy.
        expect(err.message).not.toMatch(/already closed/i);
        expect(err.message).not.toMatch(/already been accepted/i);
        expectUntouched(status);
    });

    it('so a closed request and a live one are indistinguishable to a stranger', async () => {
        seed(ServiceRequestStatus.Success);
        const closed = await denialOf(cancelServiceRequest(REQ, STRANGER, ORG, false));
        seed(ServiceRequestStatus.Submitted);
        const live = await denialOf(cancelServiceRequest(REQ, STRANGER, ORG, false));
        expect(closed.message).toBe(live.message);
        expect(closed.auditEvent).toBe(live.auditEvent);
    });
});

// -----------------------------------------------------------------------------
// The state precondition.
// -----------------------------------------------------------------------------
describe('a terminal status is closed to EVERYONE, dispatch included', () => {
    it.each(TERMINAL)('refuses the owning client from %s', async (status) => {
        seed(status);
        await expect(cancelServiceRequest(REQ, OWNER, ORG, false)).rejects.toThrow(/already closed/i);
        expectUntouched(status);
    });

    // The dispatch override widens WHOSE requests may be cancelled, never
    // whether history may be rewritten: re-cancelling a delivered mission fires
    // a bogus "Cancelled" notification at a client weeks after the fact.
    it.each(TERMINAL)('refuses a dispatcher from %s too', async (status) => {
        seed(status, 100);
        await expect(cancelServiceRequest(REQ, DISPATCH, ORG, true)).rejects.toThrow(/already closed/i);
        expectUntouched(status);
    });
});

// Canon 4b "Stand it down and the crew turns around": the client may stand down until
// the crew is actually moving — CLIENT_CANCELLABLE (lib/requestStates.ts) now includes
// Accepted. Once en route it is a dispatcher's call.
describe('a client may cancel until the crew is on the way', () => {
    it.each([ServiceRequestStatus.Submitted, ServiceRequestStatus.Triaged, ServiceRequestStatus.Accepted])(
        'allows the owner from %s', async (status) => {
            seed(status);
            await cancelServiceRequest(REQ, OWNER, ORG, false);
            expect(statusOf()).toBe(ServiceRequestStatus.Cancelled);
        });

    it('refuses the owner once the crew is en route and points them at a dispatcher', async () => {
        seed(ServiceRequestStatus.InProgress);
        await expect(cancelServiceRequest(REQ, OWNER, ORG, false))
            .rejects.toThrow(/ask a dispatcher to stand it down/i);
        expectUntouched(ServiceRequestStatus.InProgress);
    });

    // A stand-down always carries a reason the client reads. The client's own is the
    // FIXED words (never their free text), stored on the row — not in a note; the
    // movement row's updated_by says who did it.
    it('stores the fixed client reason on the row', async () => {
        seed(ServiceRequestStatus.Accepted);
        await cancelServiceRequest(REQ, OWNER, ORG, false);
        const write = statusWrites()[0];
        expect(write.payload.stood_down_reason).toBe('No longer needed');
        expect(write.payload.closed_at).toEqual(expect.any(String));
        expect(historyRows()).toEqual([expect.objectContaining({ note: null, updated_by: OWNER })]);
    });

    it('ignores any free text the client passes as a reason', async () => {
        await cancelServiceRequest(REQ, OWNER, ORG, false, 'the crew were rude');
        expect(statusWrites()[0].payload.stood_down_reason).toBe('No longer needed');
    });
});

describe('dispatch may stand down from any non-terminal status — with a reason', () => {
    // The stood-down word follows the ladder: Cancelled where the transition table allows
    // it, Aborted once a crew is en route. Both read "Stood down" (requestWord).
    it.each([
        [ServiceRequestStatus.Submitted, ServiceRequestStatus.Cancelled],
        [ServiceRequestStatus.Triaged, ServiceRequestStatus.Cancelled],
        [ServiceRequestStatus.Accepted, ServiceRequestStatus.Cancelled],
        [ServiceRequestStatus.InProgress, ServiceRequestStatus.Aborted],
    ])('stands down a request in %s as %s', async (status, closesAs) => {
        seed(status, 100);
        await cancelServiceRequest(REQ, DISPATCH, ORG, true, REASON);
        expect(statusOf()).toBe(closesAs);
        expect(statusWrites()[0].payload.stood_down_reason).toBe(REASON);
    });

    // 3d "never stand down without a reason, or silently": refused BEFORE any write.
    it.each([
        ['no reason', undefined],
        ['an empty reason', ''],
        ['a whitespace reason', '   '],
        ['a tags-only reason', '<b></b>'],
    ])('refuses a dispatch stand-down with %s', async (_label, reason) => {
        seed(ServiceRequestStatus.Triaged, 100);
        await expect(cancelServiceRequest(REQ, DISPATCH, ORG, true, reason)).rejects.toThrow(/stand-down needs a reason/i);
        expectUntouched(ServiceRequestStatus.Triaged);
    });

    it('bounds and tag-strips the dispatch reason', async () => {
        seed(ServiceRequestStatus.Triaged, 100);
        await cancelServiceRequest(REQ, DISPATCH, ORG, true, `<i>x</i>${'y'.repeat(600)}`);
        const stored = String(statusWrites()[0].payload.stood_down_reason);
        expect(stored.startsWith('xyyy')).toBe(true);
        expect(stored.length).toBe(500);
    });
});

// -----------------------------------------------------------------------------
// Ad-hoc walk-ins have no owner at all.
// -----------------------------------------------------------------------------
describe('ad-hoc walk-in requests (client_id NULL) are dispatch-only to cancel', () => {
    it('denies a member: a NULL client_id can never match the caller', async () => {
        seed(ServiceRequestStatus.Submitted, null);
        const err = await denialOf(cancelServiceRequest(REQ, STRANGER, ORG, false));
        expect(err.auditEvent).toBe('authz.ownership.denied');
        expectUntouched(ServiceRequestStatus.Submitted);
    });

    // Not even the member who filed it: there is no account to own the row, so
    // "own request" is not a question the data can answer.
    it('denies the member who raised it on the walk-in‘s behalf', async () => {
        seed(ServiceRequestStatus.Submitted, null);
        await expect(cancelServiceRequest(REQ, DISPATCH, ORG, false)).rejects.toThrow(SecurityDenial);
        expectUntouched(ServiceRequestStatus.Submitted);
    });

    it('allows dispatch, and records it as a dispatch cancellation', async () => {
        seed(ServiceRequestStatus.Submitted, null);
        await cancelServiceRequest(REQ, DISPATCH, ORG, true, REASON);
        expect(statusOf()).toBe(ServiceRequestStatus.Cancelled);
        expect(historyRows()).toEqual([expect.objectContaining({ note: null, updated_by: DISPATCH })]);
        expect(statusWrites()[0].payload.stood_down_reason).toBe(REASON);
        // Nobody to tell: a walk-in has no account, so no client notice is written.
        expect(h.notify).not.toHaveBeenCalled();
    });
});

// -----------------------------------------------------------------------------
// The audit trail must say who actually did it — through the movement row's actor and
// the reason on the row, never a fixed note (v15's "Request cancelled by client." was
// written for a dispatcher's stand-down, into the client's own history, as their decision).
// -----------------------------------------------------------------------------
describe('the movement row names the real actor and the reason says whose call it was', () => {
    it('the owner: attributed to them, the fixed client words', async () => {
        await cancelServiceRequest(REQ, OWNER, ORG, false);
        expect(historyRows()).toEqual([expect.objectContaining({ note: null, updated_by: OWNER, client_visible: true })]);
        expect(statusWrites()[0].payload.stood_down_reason).toBe('No longer needed');
    });

    it('dispatch: attributed to them, their own reason — never the client\'s words', async () => {
        await cancelServiceRequest(REQ, DISPATCH, ORG, true, REASON);
        expect(historyRows()).toEqual([expect.objectContaining({ note: null, updated_by: DISPATCH, client_visible: true })]);
        expect(statusWrites()[0].payload.stood_down_reason).toBe(REASON);
        expect(statusWrites()[0].payload.stood_down_reason).not.toBe('No longer needed');
    });

    // The reason is derived from OWNERSHIP, not from the permission tier: a
    // dispatcher cancelling their own request is still the client doing it —
    // the fixed client words, no free text needed.
    it('a dispatcher cancelling a request they raised themselves is the client: the fixed words', async () => {
        seed(ServiceRequestStatus.Submitted, DISPATCH);
        await cancelServiceRequest(REQ, DISPATCH, ORG, true);
        expect(historyRows()).toEqual([expect.objectContaining({ note: null, updated_by: DISPATCH })]);
        expect(statusWrites()[0].payload.stood_down_reason).toBe('No longer needed');
    });

    it('attributes the history row to the acting user, visible to the client', async () => {
        await cancelServiceRequest(REQ, DISPATCH, ORG, true, REASON);
        const row = h.state.inserted.find(i => i.table === 'status_history')!;
        expect(row.payload.updated_by).toBe(DISPATCH);
        expect(row.payload.status).toBe(ServiceRequestStatus.Cancelled);
        expect(row.payload.client_visible).toBe(true);
    });

    // The reason is on the ROW for the thread to show; the push is generic (v16 egress).
    it('tells the client generically — the reason never rides the notice', async () => {
        await cancelServiceRequest(REQ, DISPATCH, ORG, true, REASON);
        expect(h.notify).toHaveBeenCalledTimes(1);
        const [org, uid, input] = h.notify.mock.calls[0] as [string, number, { title: string; body: string; category: string; sourceId: string }];
        expect(org).toBe(ORG);
        expect(uid).toBe(OWNER);
        expect(input.category).toBe('about_me');
        expect(input.sourceId).toBe(REQ);
        expect(JSON.stringify(input)).not.toContain(REASON);
    });

    it('does not tell the client about their own stand-down', async () => {
        await cancelServiceRequest(REQ, OWNER, ORG, false);
        expect(h.notify).not.toHaveBeenCalled();
    });
});

// =============================================================================
// Action layer — the guard is only reachable if the handler actually calls it
// =============================================================================
// Every rule above lives in db.cancelServiceRequest, so the handler forwarding
// the wrong function (the old dispatch straight into updateRequestStatus) or
// dropping the dispatch flag would silently disarm the whole thing. `user` is
// injected by the dispatcher (api/services.ts PAYLOAD INJECTION overwrites
// payload.user unconditionally), never client-supplied.

const { requestActions } = await import('../api/actions/requests');

const CLIENT_USER = { role: 'Client', permissions: [...CLIENT_DEFAULT_PERMS] };
const MEMBER_USER = { role: 'Member', permissions: [...MEMBER_DEFAULT_PERMS] };
const DISPATCH_USER = { role: 'Dispatcher', permissions: [...DISPATCHER_DEFAULT_PERMS] };
// The org Admin role really does hold request:dispatch — it is in
// GLOBAL_PERMISSIONS and seedNewOrganization/repairDatabase sync the entire
// permissions table onto the Admin role — so that is how it gets the override.
const ADMIN_USER = { permissions: ['request:dispatch'] };
// A role merely NAMED "Admin" (or Commander/Director — inferUserRoleTier maps all
// of them to UserRole.Admin from the NAME alone) holding no permissions.
const NAME_ONLY_ADMIN = { role: 'Admin', permissions: [] as string[] };

const lastDbCall = (fn: string) => [...h.dbCalls].reverse().find(c => c.fn === fn);
/** The `canDispatch` argument the handler forwarded on the last cancel. */
const forwardedCanDispatch = () => lastDbCall('cancelServiceRequest')!.args[3];

describe('request:cancel action wiring', () => {
    beforeEach(() => { h.dbCalls.length = 0; });

    it('routes through cancelServiceRequest, not the unguarded status update', async () => {
        await requestActions['request:cancel']({ requestId: REQ, userId: OWNER, organizationId: ORG, user: CLIENT_USER });
        expect(lastDbCall('cancelServiceRequest')).toBeTruthy();
        // The pre-fix path. Reaching it would skip ownership and status entirely.
        expect(lastDbCall('updateRequestStatus')).toBeUndefined();
    });

    it('forwards (requestId, userId, organizationId, canDispatch) in that order', async () => {
        await requestActions['request:cancel']({ requestId: REQ, userId: OWNER, organizationId: ORG, user: CLIENT_USER });
        expect(lastDbCall('cancelServiceRequest')!.args.slice(0, 3)).toEqual([REQ, OWNER, ORG]);
    });

    it.each([
        ['a Client', CLIENT_USER],
        ['an ordinary Member', MEMBER_USER],
    ])('gives %s no dispatch override', async (_label, user) => {
        await requestActions['request:cancel']({ requestId: REQ, userId: STRANGER, organizationId: ORG, user });
        expect(forwardedCanDispatch()).toBe(false);
    });

    it('gives a request:dispatch holder the override', async () => {
        await requestActions['request:cancel']({ requestId: REQ, userId: DISPATCH, organizationId: ORG, user: DISPATCH_USER });
        expect(forwardedCanDispatch()).toBe(true);
    });

    it('gives the org Admin role the override through the permission it holds', async () => {
        await requestActions['request:cancel']({ requestId: REQ, userId: DISPATCH, organizationId: ORG, user: ADMIN_USER });
        expect(forwardedCanDispatch()).toBe(true);
    });

    it('gives a role merely NAMED Admin no override', async () => {
        // Role names are free text and inferUserRoleTier maps admin/administrator/
        // commander/director to UserRole.Admin before any permission is consulted,
        // so a name compare here handed request:dispatch to any org that named a
        // role "Commander". The permission is now the only way in.
        await requestActions['request:cancel']({ requestId: REQ, userId: STRANGER, organizationId: ORG, user: NAME_ONLY_ADMIN });
        expect(forwardedCanDispatch()).toBe(false);
    });

    // Fail closed: an unresolved actor is not a dispatcher.
    it.each([
        ['no user at all', undefined],
        ['a user with no permissions array', { permissions: undefined }],
        ['a permissions array without request:dispatch', { permissions: ['request:cancel'] }],
    ])('defaults canDispatch to false for %s', async (_label, user) => {
        await requestActions['request:cancel']({ requestId: REQ, userId: STRANGER, organizationId: ORG, user });
        expect(forwardedCanDispatch()).toBe(false);
    });

    // Same derivation as request:complete, which already relies on it — if these
    // ever diverge one of the two guards is reading a different tier.
    it('derives the override identically to request:complete', async () => {
        await requestActions['request:cancel']({ requestId: REQ, userId: DISPATCH, organizationId: ORG, user: DISPATCH_USER });
        await requestActions['request:complete']({ requestId: REQ, report: {}, userId: DISPATCH, organizationId: ORG, user: DISPATCH_USER });
        expect(lastDbCall('completeRequest')!.args[4]).toBe(forwardedCanDispatch());
    });
});
