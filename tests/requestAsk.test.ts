import { describe, it, expect, beforeEach, vi } from 'vitest';
import { capturedCutSignals, resetCutCapture } from './helpers/commsCutCapture';

// =============================================================================
// Assigning an off-duty crew produces a request, not an assignment
// =============================================================================
// Three server functions in lib/db/requests.ts and their handlers in
// api/actions/requests.ts, executed for REAL over a behaviour-true row store:
//
//   • askResponder writes ONE action row (kind action, subject request/<id>, type
//     crew_ask, a GENERIC body) and NO responder row; it is idempotent while the ask is
//     open; it refuses the asker themselves, a member already on the crew, a closed row,
//     and a foreign request or member (SecurityDenial);
//   • joinRequest is self-only and ONLY with an open ask — a join without one is the
//     widening the action must not become (SecurityDenial authz.escalation.denied). On a
//     FILED / TRIAGED row it is the acceptance (responder + Accepted + lead + the client's
//     notice); on an Accepted / en-route row it takes the responder and moves nothing; it
//     resolves the member's own ask (scope self) and tells the asker once;
//   • declineAsk resolves the ask and tells the asker; nothing else moves;
//   • A crew placed on a FILED / TRIAGED row IS the acceptance, `{ moved }` is
//     reported, and only the ladder's own refusal of a race is tolerated.
//   • the handlers resolve the filed owed work exactly when the row moved, the three map
//     rows are the ones named, and the isRequestLead bypass is NOT widened to the ask.
//
// The ask's LIFECYCLE, executed over the REAL spine.
//
//   • an open ask survives every NON-terminal move (a triage or re-triage, another
//     member's accept, a dispatch, an add_responder, another asked member's join) and is
//     withdrawn ONLY by a terminal close (cancel, refuse, delete, complete, a transition to
//     a terminal status) as `system:request_closed`;
//   • the member's own answer resolves ONLY their own ask row — their other action rows on
//     the request (their copy of the staff "needs triage" action) stand;
//   • a join or decline that finds a RESOLVED ask is the plain "This ask was withdrawn.",
//     never a SecurityDenial; the never-asked case keeps the escalation denial;
//   • a join on a CLOSED row withdraws the member's own ask before it refuses;
//   • only a member who can ANSWER can be asked — request:accept, not the Client role,
//     not departed — "They cannot accept requests.";
//   • home_layout: see tests/homeLayoutProjection.test.ts.
//
// The spine (`../lib/db/notifications.js`) is NOT mocked: the real notify() and
// resolveNotifications() run over the SAME row store (its audience resolver reads the
// users rows; only the push transport is stubbed), wrapped in spies so every call's shape
// is observable. So the idempotency read (findOpenCrewAsk), the type-aware resolves and the
// "a resolved ask no longer admits a join" cases run against real rows AND the real UPDATE
// predicates — a filter the spine mis-built would show here, not only in production.

const h = vi.hoisted(() => {
    type Pred = { op: 'eq' | 'in' | 'is' | 'notin' | 'notnull' | 'gte' | 'gt'; col: string; val: unknown };
    type Row = Record<string, unknown>;
    const NOW = '2026-09-21T10:00:00.000Z';
    const state = {
        rows: {} as Record<string, Row[]>,
        /** Every UPDATE that matched >= 1 row, in order, with its WHERE predicates. */
        writes: [] as Array<{ table: string; payload: Row; preds: Pred[] }>,
        /** When set, an UPDATE whose payload satisfies it fails with a DB error instead of applying. */
        failUpdateWhen: null as null | ((table: string, payload: Row) => boolean),
        /** When set, a head count on this table answers an error. */
        failCountOf: null as null | string,
        /** Runs once, straight after a DELETE on request_responders lands (a write that crosses a leave). */
        afterCrewDelete: null as null | (() => void),
        nextId: 1,
    };

    const matches = (r: Row, preds: Pred[]) => preds.every(p => {
        // The one embed filter the code under test builds (leaveRequestCrewsOnDemote): `responders:request_responders!inner`
        // with `.eq('responders.user_id', id)` keeps the request rows with such a responder row, as PostgREST's !inner does.
        if (p.op === 'eq' && p.col === 'responders.user_id') {
            return (state.rows.request_responders ?? []).some(rr => String(rr.request_id) === String(r.id) && String(rr.user_id) === String(p.val));
        }
        if (p.op === 'eq') return String(r[p.col]) === String(p.val);
        if (p.op === 'in') return (p.val as unknown[]).map(String).includes(String(r[p.col]));
        if (p.op === 'notin') return !(p.val as unknown[]).map(String).includes(String(r[p.col]));
        if (p.op === 'gte') return String(r[p.col]) >= String(p.val);
        if (p.op === 'gt') return Number(r[p.col]) > Number(p.val);
        if (p.op === 'notnull') return r[p.col] !== null && r[p.col] !== undefined;
        return p.val === null ? (r[p.col] === null || r[p.col] === undefined) : r[p.col] === p.val;
    });
    /** `.not(col, 'is', null)` and `.not(col, 'in', '(a,b)')` — the two shapes the code under test builds. */
    const notPred = (col: string, op: string, val: unknown): Pred => {
        if (op === 'is' && val === null) return { op: 'notnull', col, val: null };
        if (op === 'in' && typeof val === 'string' && /^\(.*\)$/.test(val)) return { op: 'notin', col, val: val.slice(1, -1).split(',').map(s => s.trim().replace(/^"|"$/g, '')) };
        throw new Error(`stub: unmodelled not(${col}, ${op}, ${String(val)})`);
    };

    function makeBuilder(table: string) {
        const preds: Pred[] = [];
        let verb: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
        let rowsIn: Row[] = [];
        let onConflict: string[] = [];
        let payload: Row = {};
        let countMode = false;

        /** The column DEFAULTS the real table supplies on insert (001-notification-spine: nullable, default NULL). */
        const defaults = (): Row => table === 'notifications' ? { resolved_at: null, resolved_by: null, read_at: null } : {};
        const settle = (): Row[] => {
            const tableRows = (state.rows[table] ||= []);
            if (verb === 'insert') {
                return rowsIn.map(r => { const row = { id: state.nextId++, created_at: NOW, ...defaults(), ...r }; tableRows.push(row); return row; });
            }
            if (verb === 'upsert') {
                return rowsIn.map(r => {
                    const dup = onConflict.length > 0 ? tableRows.find(t => onConflict.every(c => String(t[c]) === String(r[c]))) : undefined;
                    if (dup) return dup;
                    const row = { id: state.nextId++, created_at: NOW, ...r }; tableRows.push(row); return row;
                });
            }
            const matched = tableRows.filter(r => matches(r, preds));
            if (verb === 'update') {
                if (state.failUpdateWhen && state.failUpdateWhen(table, payload)) throw new Error('update failed');
                if (matched.length) state.writes.push({ table, payload, preds: [...preds] });
                for (const r of matched) Object.assign(r, payload);
                return matched;
            }
            if (verb === 'delete') {
                state.rows[table] = tableRows.filter(r => !matched.includes(r));
                if (table === 'request_responders' && state.afterCrewDelete) { const cross = state.afterCrewDelete; state.afterCrewDelete = null; cross(); }
                return matched;
            }
            return matched;
        };
        const result = (): { data: Row[] | null; error: unknown; count: number | null } => {
            if (countMode && state.failCountOf === table) return { data: null, error: { code: '57014' }, count: null };
            try { const data = settle(); return countMode ? { data: null, error: null, count: data.length } : { data, error: null, count: data.length }; }
            catch (e) { return { data: null, error: e, count: 0 }; }
        };

        const builder: Record<string, unknown> = {
            select: (_cols?: unknown, opts?: { head?: boolean; count?: string }) => { if (opts && (opts.head || opts.count)) countMode = true; return builder; },
            insert: (rows: Row | Row[]) => { verb = 'insert'; rowsIn = Array.isArray(rows) ? rows : [rows]; return builder; },
            upsert: (rows: Row | Row[], opts?: { onConflict?: string }) => { verb = 'upsert'; rowsIn = Array.isArray(rows) ? rows : [rows]; onConflict = (opts?.onConflict ?? '').split(',').map(s => s.trim()).filter(Boolean); return builder; },
            update: (p: Row) => { verb = 'update'; payload = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return builder; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return builder; },
            not: (col: string, op: string, val: unknown) => { preds.push(notPred(col, op, val)); return builder; },
            gte: (col: string, val: unknown) => { preds.push({ op: 'gte', col, val }); return builder; },
            gt: (col: string, val: unknown) => { preds.push({ op: 'gt', col, val }); return builder; },
            ilike: () => builder,
            or: () => builder,
            order: () => builder,
            limit: () => builder,
            range: () => builder,
            single: async () => { const r = result(); return { data: r.data?.[0] ?? null, error: r.error }; },
            maybeSingle: async () => { const r = result(); return { data: r.data?.[0] ?? null, error: r.error }; },
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(result()).then(resolve, reject),
        };
        return builder;
    }

    return {
        NOW,
        state,
        supabase: { from: (t: string) => makeBuilder(t) },
        /** Every notify() call (the spine's fan-out), in order. */
        notifies: [] as Array<Record<string, unknown> & { to: { users?: number[] }; organizationId: string; kind: string; type: string }>,
        /** Every createNotification() call (the single-recipient wrapper), in order. */
        singles: [] as Array<{ organizationId: string; userId: number; input: Record<string, unknown> }>,
        /** Every resolveNotifications() call, in order. */
        resolves: [] as Array<Record<string, unknown>>,
        broadcasts: [] as Array<{ organizationId: unknown; event: string; payload: Record<string, unknown> }>,
        /** Every barrel call the handlers made, in order (the handler harness). */
        calls: [] as Array<{ fn: string; args: unknown[] }>,
        // --- the dispatcher harness ---
        ctx: null as unknown,
        decoded: { userId: 7 } as unknown,
        user: null as unknown,
        audits: [] as Array<Record<string, unknown>>,
    };
});

/** The org's four system roles, by id — what getSystemRoles resolves (mocked: the roles table is not modelled). */
const SYSTEM_ROLES = {
    client: { id: 1, name: 'Client' },
    member: { id: 2, name: 'Member' },
    dispatcher: { id: 3, name: 'Dispatcher' },
    admin: { id: 4, name: 'Admin' },
};

vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
    broadcastToOrg: vi.fn(async (organizationId: unknown, event: string, payload: Record<string, unknown>) => { h.broadcasts.push({ organizationId, event, payload }); }),
    getSystemRoles: vi.fn(async () => SYSTEM_ROLES),
}));

// The spine runs for REAL over the row store (its `supabase` is the common.js one above);
// notify() resolves the audience off the users rows, writes one row per recipient and emits
// the id-only signal; resolveNotifications() runs its real UPDATE predicates. The two are
// wrapped in spies so every call's SHAPE is recorded (h.notifies / h.resolves) and a single
// call can be made to fail. createNotification (the single-recipient wrapper the status
// writer and the responder notice use) stays a recorder: its rows are not under test.
vi.mock('../lib/db/notifications.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/db/notifications.js')>();
    return {
        ...real,
        createNotification: vi.fn(async (organizationId: string, userId: number, input: Record<string, unknown>) => {
            h.singles.push({ organizationId, userId, input });
            return null;
        }),
        notify: vi.fn(async (input: Parameters<typeof real.notify>[0]) => {
            h.notifies.push(input as unknown as (typeof h.notifies)[number]);
            return real.notify(input);
        }),
        resolveNotifications: vi.fn(async (input: Parameters<typeof real.resolveNotifications>[0]) => {
            h.resolves.push(input as unknown as Record<string, unknown>);
            return real.resolveNotifications(input);
        }),
    };
});
// The push transport — the spine's one leaf that leaves the process.
vi.mock('../lib/pushTransport.js', () => ({
    deliverPush: vi.fn(async () => undefined),
    loadRecipientProfiles: vi.fn(async () => new Map()),
}));

vi.mock('../lib/push.js', () => ({ sendPushToStaff: vi.fn(async () => undefined) }));
vi.mock('../lib/db/users.js', () => ({ adminAdjustUserReputation: vi.fn(async () => undefined) }));
vi.mock('../lib/db/duty.js', () => ({ getDutyReading: vi.fn(async () => ({ mode: 'availability', onDutyCount: 1 })) }));
vi.mock('../lib/discord.js', () => ({ sendDiscordChannelMessage: vi.fn(async () => ({ messageId: 'm' })) }));
vi.mock('../lib/audit.js', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: vi.fn() }));
// The dispatcher harness.
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => h.decoded, tokenIssuedAt: () => new Date(Date.now()) };
});

// The handlers import the barrel; the four functions under test run for REAL over the
// row store, wrapped so the arguments the handler passes are observable too.
vi.mock('../lib/db.js', async () => {
    const real = await import('../lib/db/requests');
    const wrap = <T extends (...a: never[]) => unknown>(fn: string, impl: T) =>
        vi.fn(async (...args: unknown[]) => { h.calls.push({ fn, args }); return (impl as unknown as (...a: unknown[]) => unknown)(...args); });
    return {
        addResponderToRequest: wrap('addResponderToRequest', real.addResponderToRequest),
        askResponder: wrap('askResponder', real.askResponder),
        joinRequest: wrap('joinRequest', real.joinRequest),
        declineAsk: wrap('declineAsk', real.declineAsk),
        leaveRequestCrew: wrap('leaveRequestCrew', real.leaveRequestCrew),
        addCrewNote: wrap('addCrewNote', real.addCrewNote),
        addRequestNote: wrap('addRequestNote', real.addRequestNote),
        removeResponderFromRequest: wrap('removeResponderFromRequest', real.removeResponderFromRequest),
        // The lifecycle: every other handler that can meet an open ask runs its REAL db
        // function too, so what withdraws an ask is decided by the real ladder + the real
        // spine, never by a stub's answer.
        updateRequestStatus: wrap('updateRequestStatus', real.updateRequestStatus),
        startRequest: wrap('startRequest', real.startRequest),
        acceptRequest: wrap('acceptRequest', real.acceptRequest),
        adminAcceptAndAssignRequest: wrap('adminAcceptAndAssignRequest', real.adminAcceptAndAssignRequest),
        dispatchMembers: wrap('dispatchMembers', real.dispatchMembers),
        completeRequest: wrap('completeRequest', real.completeRequest),
        cancelServiceRequest: wrap('cancelServiceRequest', real.cancelServiceRequest),
        deleteServiceRequest: wrap('deleteServiceRequest', real.deleteServiceRequest),
        getOrgTenantUrl: vi.fn(async () => 'https://lyra.myrsi.org'),
        isClientCaller: vi.fn(async () => false),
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

const {
    askResponder, joinRequest, declineAsk, addResponderToRequest, leaveRequestCrewsOnDemote, leaveRequestCrew, addCrewNote,
    CREW_NOTES_PER_REQUEST_MAX, CREW_NOTES_PER_HOUR_MAX, CREW_NOTES_FULL_WORDS, CREW_NOTES_PACE_WORDS, CREW_NOTES_UNREAD_WORDS, NOT_ON_CREW_WORDS,
} = await import('../lib/db/requests');
const spine = await import('../lib/db/notifications.js');
const { SecurityDenial } = await import('../lib/errors');
const { ServiceRequestStatus } = await import('../types');

const S = ServiceRequestStatus;
const ORG = 'org-1';
const OTHER_ORG = 'org-2';
const REQ = 'SR-AB12CD';
const FOREIGN_REQ = 'SR-FOREIGN';
const OTHER_REQ = 'SR-OTHER1';
/** The asking dispatcher. */
const ACTOR = 7;
/** The off-duty member asked. */
const MEMBER = 8;
/** A member already on the crew. */
const THIRD = 9;
/** The request's client. */
const CLIENT = 5;
/** A member of another org. */
const FOREIGN_USER = 99;
/** A member of a CUSTOM role that holds user:toggle_duty but not request:accept — the picker offers them. */
const PILOT = 10;
/** A member of a custom role whose grants imply nothing about requests (hr:admin only). */
const HR_ONLY = 11;
/** A departed (soft-deleted) Member. */
const DEPARTED = 12;
/** A member of a custom role that DOES hold request:accept — askable, whatever the role is called. */
const PILOT_OK = 13;
const PILOT_ROLE = 5;
const HR_ROLE = 6;
const PILOT_OK_ROLE = 7;
const isActive = (status: string) => [S.Submitted, S.Triaged, S.Accepted, S.InProgress].includes(status as typeof S.Submitted);
const ADDRESS = `?view=request-detail&request=${REQ}`;
const LOCATION = 'Grim HEX, pad 7';
const HANDLE = 'Client_Handle';
/** The word lib/push.ts writes as the filed triage action's type (the push tag). */
const FILED_TYPE = 'new-request';

/** One role's grants, as the role_permissions read embeds them (`permission:permissions(name)`). */
const grants = (roleId: number, names: string[]) => names.map((name, i) => ({ id: roleId * 100 + i, role_id: roleId, permission_id: i + 1, permission: { name } }));

function seed(status: string = S.Submitted, opts: { lead?: number | null; crew?: number[] } = {}) {
    h.state.rows = {
        service_requests: [
            { id: REQ, organization_id: ORG, status, client_id: CLIENT, service_type: 'Medical', location: LOCATION, unregistered_client_rsi_handle: HANDLE, lead_responder_id: opts.lead ?? null, queued_reason: status === S.Submitted ? 'no_units' : null, accepted_at: null, triaged_at: null },
            { id: OTHER_REQ, organization_id: ORG, status: S.Triaged, client_id: CLIENT, service_type: 'Rescue', lead_responder_id: null, queued_reason: null, accepted_at: null, triaged_at: null },
            { id: FOREIGN_REQ, organization_id: OTHER_ORG, status: S.Submitted, client_id: FOREIGN_USER, service_type: 'Medical', lead_responder_id: null, queued_reason: null, accepted_at: null, triaged_at: null },
        ],
        users: [
            { id: ACTOR, organization_id: ORG, reputation: 100, role_id: SYSTEM_ROLES.dispatcher.id, deleted_at: null },
            { id: MEMBER, organization_id: ORG, reputation: 100, role_id: SYSTEM_ROLES.member.id, deleted_at: null },
            { id: THIRD, organization_id: ORG, reputation: 100, role_id: SYSTEM_ROLES.member.id, deleted_at: null },
            { id: CLIENT, organization_id: ORG, reputation: 100, role_id: SYSTEM_ROLES.client.id, deleted_at: null },
            { id: FOREIGN_USER, organization_id: OTHER_ORG, reputation: 100, role_id: SYSTEM_ROLES.member.id, deleted_at: null },
            { id: PILOT, organization_id: ORG, reputation: 100, role_id: PILOT_ROLE, deleted_at: null },
            { id: HR_ONLY, organization_id: ORG, reputation: 100, role_id: HR_ROLE, deleted_at: null },
            { id: DEPARTED, organization_id: ORG, reputation: 100, role_id: SYSTEM_ROLES.member.id, deleted_at: '2026-09-01T00:00:00.000Z' },
            { id: PILOT_OK, organization_id: ORG, reputation: 100, role_id: PILOT_OK_ROLE, deleted_at: null },
        ],
        role_permissions: [
            ...grants(SYSTEM_ROLES.client.id, ['request:create', 'request:cancel', 'request:rate']),
            ...grants(SYSTEM_ROLES.member.id, ['request:create', 'request:accept', 'user:toggle_duty']),
            ...grants(SYSTEM_ROLES.dispatcher.id, ['request:accept', 'request:manage_responders', 'request:dispatch', 'user:toggle_duty']),
            ...grants(PILOT_ROLE, ['user:toggle_duty', 'fleet:view']),
            ...grants(HR_ROLE, ['hr:admin']),
            ...grants(PILOT_OK_ROLE, ['user:toggle_duty', 'request:accept']),
        ],
        request_responders: (opts.crew ?? []).map(uid => ({ id: h.state.nextId++, request_id: REQ, user_id: uid })),
        status_history: [],
        notifications: [],
    };
    h.state.writes = [];
    h.state.failUpdateWhen = null;
    h.state.failCountOf = null;
    h.state.afterCrewDelete = null;
    h.notifies.length = 0;
    h.singles.length = 0;
    h.resolves.length = 0;
    h.broadcasts.length = 0;
    h.calls.length = 0;
    h.audits.length = 0;
    // A queued `mockRejectedValueOnce` a test did not consume must not leak into the next
    // one: mockReset drops the once-queue and returns the spy to its wrapping implementation.
    vi.mocked(spine.notify).mockReset();
    vi.mocked(spine.resolveNotifications).mockReset();
}

const request = () => h.state.rows.service_requests.find(r => r.id === REQ) as Record<string, unknown>;
const crew = () => (h.state.rows.request_responders ?? []).filter(r => r.request_id === REQ).map(r => r.user_id as number);
const askRows = (userId = MEMBER) => (h.state.rows.notifications ?? []).filter(r => r.user_id === userId && r.type === 'crew_ask');
const openAsk = (userId = MEMBER) => askRows(userId).filter(r => r.resolved_at === null);
const statusWrites = () => h.state.writes.filter(w => w.table === 'service_requests' && 'status' in w.payload);
const events = (event: string) => h.broadcasts.filter(b => b.event === event);
/** The signals on the REQUEST — everything but the spine's own id-only `notification_update`. */
const requestSignals = () => h.broadcasts.filter(b => b.event !== 'notification_update');
const answers = () => h.notifies.filter(n => n.type === 'crew_ask_answered');

/** Seed an OPEN ask for (user, request) directly, as askResponder would have written it. */
function seedAsk(userId = MEMBER, requestId = REQ, extra: Record<string, unknown> = {}) {
    (h.state.rows.notifications ||= []).push({
        id: h.state.nextId++, organization_id: ORG, user_id: userId, kind: 'action', category: 'ops_duty',
        source: 'request', source_id: requestId, type: 'crew_ask', title: 'You were asked to crew a request',
        body: 'A dispatcher asked you to join the crew. Open it to answer.', link: `?view=request-detail&request=${requestId}`,
        metadata: { requestId, askedBy: ACTOR, recipients: 1 }, resolved_at: null, resolved_by: null, created_at: h.NOW, ...extra,
    });
}

/** Seed the member's copy of the staff "needs triage" ACTION on the same subject, as createServiceRequest fans it. */
function seedFiledAction(userId: number, requestId = REQ) {
    (h.state.rows.notifications ||= []).push({
        id: h.state.nextId++, organization_id: ORG, user_id: userId, kind: 'action', category: 'work',
        source: 'request', source_id: requestId, type: FILED_TYPE, title: 'New Request: Medical', body: null,
        link: `?view=request-detail&request=${requestId}`, metadata: { requestId, recipients: 3 },
        resolved_at: null, resolved_by: null, created_at: h.NOW,
    });
}
const filedRow = (userId: number) => (h.state.rows.notifications ?? []).find(r => r.user_id === userId && r.type === FILED_TYPE) as Record<string, unknown>;

/** The member's own answer: their ask row and nothing else of theirs (scope self, this type only). */
const selfResolve = (userId: number) => ({ organizationId: ORG, source: 'request', sourceId: REQ, resolvedBy: { by: 'user', userId }, scope: 'self', userId, types: ['crew_ask'] });
/** The closed-row withdrawal of the member's OWN ask, before the refusal. */
const selfWithdrawal = (userId: number) => ({ organizationId: ORG, source: 'request', sourceId: REQ, resolvedBy: { by: 'system', reason: 'request_closed' }, scope: 'self', userId, types: ['crew_ask'] });
/** The action layer's group resolve: the member's work, never the asks. */
const groupResolve = (userId: number) => ({ organizationId: ORG, source: 'request', sourceId: REQ, resolvedBy: { by: 'user', userId }, scope: 'group', excludeTypes: ['crew_ask'] });
/** The terminal callers' second statement: every open ask on the request, withdrawn by the system. */
const askWithdrawal = () => ({ organizationId: ORG, source: 'request', sourceId: REQ, resolvedBy: { by: 'system', reason: 'request_closed' }, scope: 'group', types: ['crew_ask'] });

beforeEach(() => seed());

// -----------------------------------------------------------------------------
// askResponder — one action row, no responder row
// -----------------------------------------------------------------------------
describe('askResponder — the ask is a request, not an assignment', () => {
    it('writes ONE action row on the subject with a generic body, and NO responder row', async () => {
        await expect(askResponder(REQ, MEMBER, ACTOR, ORG)).resolves.toEqual({ asked: true });

        expect(h.notifies).toHaveLength(1);
        expect(h.notifies[0]).toEqual({
            organizationId: ORG,
            to: { users: [MEMBER] },
            kind: 'action',
            category: 'ops_duty',
            source: 'request',
            sourceId: REQ,
            type: 'crew_ask',
            title: 'You were asked to crew a request',
            body: 'A dispatcher asked you to join the crew. Open it to answer.',
            link: ADDRESS,
            metadata: { requestId: REQ, askedBy: ACTOR },
        });
        expect(askRows()).toHaveLength(1);
        // The row the REAL spine wrote: the subject, the type, open, the asker on the metadata.
        expect(askRows()[0]).toMatchObject({ organization_id: ORG, user_id: MEMBER, kind: 'action', source: 'request', source_id: REQ, type: 'crew_ask', resolved_at: null, metadata: { requestId: REQ, askedBy: ACTOR, recipients: 1 } });
        // The egress rule: nothing the request holds rides the row.
        const text = `${h.notifies[0].title} ${h.notifies[0].body}`;
        expect(text).not.toContain('Medical');
        expect(text).not.toContain(LOCATION);
        expect(text).not.toContain(HANDLE);
        expect(text).not.toContain(REQ);
        // Nothing else moved: no crew, no status, no signal on the request — only the
        // spine's own id-only notification_update to the one recipient.
        expect(crew()).toEqual([]);
        expect(request().status).toBe(S.Submitted);
        expect(h.state.writes).toEqual([]);
        expect(requestSignals()).toEqual([]);
        expect(events('notification_update')).toEqual([expect.objectContaining({ organizationId: ORG, payload: { targetUserIds: [MEMBER] } })]);
        expect(h.singles).toEqual([]);
        expect(h.resolves).toEqual([]);
    });

    it.each([S.Submitted, S.Triaged, S.Accepted, S.InProgress])('asks on an active row (%s)', async (status) => {
        seed(status);
        await expect(askResponder(REQ, MEMBER, ACTOR, ORG)).resolves.toEqual({ asked: true });
        expect(askRows()).toHaveLength(1);
    });

    it('is idempotent while the ask is OPEN — a second ask writes no second row', async () => {
        await askResponder(REQ, MEMBER, ACTOR, ORG);
        await expect(askResponder(REQ, MEMBER, ACTOR, ORG)).resolves.toEqual({ asked: false });
        await expect(askResponder(REQ, MEMBER, THIRD, ORG)).resolves.toEqual({ asked: false });   // another dispatcher, same member
        expect(h.notifies).toHaveLength(1);
        expect(askRows()).toHaveLength(1);
    });

    it('an ANSWERED ask (resolved) does not block a fresh one', async () => {
        await askResponder(REQ, MEMBER, ACTOR, ORG);
        askRows()[0].resolved_at = h.NOW;
        await expect(askResponder(REQ, MEMBER, ACTOR, ORG)).resolves.toEqual({ asked: true });
        expect(askRows()).toHaveLength(2);
    });

    it('an open ask on ANOTHER request, or for ANOTHER member, is not this ask', async () => {
        seedAsk(MEMBER, OTHER_REQ);
        seedAsk(THIRD, REQ);
        await expect(askResponder(REQ, MEMBER, ACTOR, ORG)).resolves.toEqual({ asked: true });
        expect(h.notifies).toHaveLength(1);
    });

    it('refuses the asker themselves — "Crew yourself with Accept."', async () => {
        await expect(askResponder(REQ, ACTOR, ACTOR, ORG)).rejects.toThrow('Crew yourself with Accept.');
        expect(h.notifies).toEqual([]);
    });

    it('refuses a member already on the crew', async () => {
        seed(S.Accepted, { crew: [THIRD] });
        await expect(askResponder(REQ, THIRD, ACTOR, ORG)).rejects.toThrow('Already on the crew.');
        expect(h.notifies).toEqual([]);
        expect(crew()).toEqual([THIRD]);
    });

    it.each([S.Success, S.Failed, S.Cancelled, S.Refused, S.Aborted, S.GameError])('refuses a closed row (%s) with a plain refusal, not a denial', async (status) => {
        seed(status);
        const err = await askResponder(REQ, MEMBER, ACTOR, ORG).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).toBe('This request is closed.');
        expect(h.notifies).toEqual([]);
    });

    it('refuses a request of another org with a SecurityDenial (cross_org) before any read of it', async () => {
        const err = await askResponder(FOREIGN_REQ, MEMBER, ACTOR, ORG).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.cross_org.denied');
        expect((err as InstanceType<typeof SecurityDenial>).auditFields).toEqual({ organizationId: ORG, requestId: FOREIGN_REQ, userId: ACTOR });
        expect(h.notifies).toEqual([]);
    });

    it('refuses a member of another org with a SecurityDenial — the ask would be an identity oracle', async () => {
        const err = await askResponder(REQ, FOREIGN_USER, ACTOR, ORG).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.not_found.denied');
        expect(h.notifies).toEqual([]);
    });

    it('refuses a non-id member value instead of skipping the org check', async () => {
        await expect(askResponder(REQ, '8' as unknown as number, ACTOR, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.notifies).toEqual([]);
    });

    it('fails closed without an org', async () => {
        await expect(askResponder(REQ, MEMBER, ACTOR, undefined)).rejects.toThrow('askResponder: organizationId is required');
    });

    it('reports asked: false when the spine wrote nothing (a departed recipient, migration lag)', async () => {
        const { notify } = await import('../lib/db/notifications.js');
        vi.mocked(notify).mockResolvedValueOnce({ recipientIds: [], notificationIds: [] });
        await expect(askResponder(REQ, MEMBER, ACTOR, ORG)).resolves.toEqual({ asked: false });
    });
});

// -----------------------------------------------------------------------------
// joinRequest — self only, and only with an open ask
// -----------------------------------------------------------------------------
describe('joinRequest — without an ask it is the widening the action must not become', () => {
    it('refuses with SecurityDenial authz.escalation.denied and writes nothing', async () => {
        const err = await joinRequest(REQ, MEMBER, ORG).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as InstanceType<typeof SecurityDenial>).message).toBe('You were not asked to crew this request.');
        expect((err as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.escalation.denied');
        expect((err as InstanceType<typeof SecurityDenial>).auditFields).toEqual({ organizationId: ORG, requestId: REQ, userId: MEMBER });
        expect(crew()).toEqual([]);
        expect(request().status).toBe(S.Submitted);
        expect(h.state.writes).toEqual([]);
        expect(h.resolves).toEqual([]);
        expect(h.notifies).toEqual([]);
        expect(h.broadcasts).toEqual([]);
    });

    it('an ask for ANOTHER request does not admit this join', async () => {
        seedAsk(MEMBER, OTHER_REQ);
        await expect(joinRequest(REQ, MEMBER, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        expect(crew()).toEqual([]);
    });

    it("another member's ask does not admit this join", async () => {
        seedAsk(THIRD, REQ);
        await expect(joinRequest(REQ, MEMBER, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        expect(crew()).toEqual([]);
    });

    // The member WAS asked — an honest member answering a dead ask is a plain refusal,
    // never an escalation record against them.
    it.each([
        ['already answered', `user:${MEMBER}`],
        ['withdrawn by the system', 'system:request_closed'],
    ])('a RESOLVED ask (%s) refuses the join with the plain "This ask was withdrawn." — no SecurityDenial, nothing written', async (_label, resolvedBy) => {
        seedAsk(MEMBER, REQ, { resolved_at: h.NOW, resolved_by: resolvedBy });
        const err = await joinRequest(REQ, MEMBER, ORG).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).toBe('This ask was withdrawn.');
        expect(crew()).toEqual([]);
        expect(request().status).toBe(S.Submitted);
        expect(h.state.writes).toEqual([]);
        expect(h.resolves).toEqual([]);
        expect(h.notifies).toEqual([]);
        expect(h.broadcasts).toEqual([]);
    });

    it("a RESOLVED ask of another org, another request, or another member is not this member's ask — still the denial", async () => {
        seedAsk(MEMBER, REQ, { organization_id: OTHER_ORG, resolved_at: h.NOW, resolved_by: `user:${MEMBER}` });
        seedAsk(MEMBER, OTHER_REQ, { resolved_at: h.NOW, resolved_by: `user:${MEMBER}` });
        seedAsk(THIRD, REQ, { resolved_at: h.NOW, resolved_by: `user:${THIRD}` });
        await expect(joinRequest(REQ, MEMBER, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        expect(crew()).toEqual([]);
    });

    it("an ask row of another org (same ids) does not admit a join — the read is org-scoped", async () => {
        seedAsk(MEMBER, REQ, { organization_id: OTHER_ORG });
        await expect(joinRequest(REQ, MEMBER, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        expect(crew()).toEqual([]);
    });

    it('an fyi row shaped like an ask is not an ask (kind action only)', async () => {
        seedAsk(MEMBER, REQ, { kind: 'fyi' });
        await expect(joinRequest(REQ, MEMBER, ORG)).rejects.toBeInstanceOf(SecurityDenial);
    });

    it('fails closed without an org', async () => {
        await expect(joinRequest(REQ, MEMBER, undefined)).rejects.toThrow('joinRequest: organizationId is required');
    });
});

describe('joinRequest — on a FILED / TRIAGED row the join IS the acceptance', () => {
    it.each([S.Submitted, S.Triaged])('from %s: responder + Accepted + lead + the client is told; moved: true', async (from) => {
        seed(from);
        seedAsk();
        await expect(joinRequest(REQ, MEMBER, ORG)).resolves.toEqual({ moved: true });

        const row = request();
        expect(row.status).toBe(S.Accepted);
        expect(row.queued_reason).toBeNull();
        expect(row.accepted_at).toEqual(expect.any(String));
        expect(row.lead_responder_id).toBe(MEMBER);
        expect(crew()).toEqual([MEMBER]);
        // The movement row, client-visible, by the joiner.
        expect(h.state.rows.status_history).toContainEqual(expect.objectContaining({ request_id: REQ, status: S.Accepted, updated_by: MEMBER, client_visible: true }));
        // The client's generic notice — from the status writer, not a second one.
        const clientNotice = h.singles.filter(s => s.userId === CLIENT);
        expect(clientNotice).toHaveLength(1);
        expect(clientNotice[0].input).toMatchObject({ category: 'about_me', source: 'request', sourceId: REQ, link: ADDRESS, title: 'Request accepted' });
        // The signals: the responder and the status.
        expect(events('responder_change')).toEqual([expect.objectContaining({ payload: { requestId: REQ, userId: MEMBER, action: 'assigned' } })]);
        // The request's id alone.
        expect(events('request_update')).toEqual([expect.objectContaining({ payload: { requestId: REQ } })]);
    });

    it('does not steal the lead from an existing lead responder', async () => {
        seed(S.Triaged, { lead: THIRD });
        seedAsk();
        await joinRequest(REQ, MEMBER, ORG);
        expect(request().lead_responder_id).toBe(THIRD);
    });

    it('a self-join never notifies the joiner as a responder (the assignment notice is for others)', async () => {
        seedAsk();
        await joinRequest(REQ, MEMBER, ORG);
        expect(h.singles.some(s => s.userId === MEMBER)).toBe(false);
    });
});

describe('joinRequest — on an Accepted / en-route row the join takes the responder and moves nothing', () => {
    it.each([S.Accepted, S.InProgress])('from %s: the responder row, the lead if none, the two signals; moved: false', async (from) => {
        seed(from, { crew: [THIRD] });
        seedAsk();
        await expect(joinRequest(REQ, MEMBER, ORG)).resolves.toEqual({ moved: false });

        expect(request().status).toBe(from);
        expect(statusWrites()).toEqual([]);
        expect(crew()).toEqual([THIRD, MEMBER]);
        expect(request().lead_responder_id).toBe(MEMBER);   // none was set
        expect(h.singles).toEqual([]);                       // nobody is told about a self-add, and the client saw no movement
        expect(events('responder_change')).toEqual([expect.objectContaining({ payload: { requestId: REQ, userId: MEMBER, action: 'assigned' } })]);
        expect(events('request_update')).toEqual([expect.objectContaining({ payload: { requestId: REQ } })]);
    });

    it('keeps an existing lead', async () => {
        seed(S.Accepted, { lead: THIRD, crew: [THIRD] });
        seedAsk();
        await joinRequest(REQ, MEMBER, ORG);
        expect(request().lead_responder_id).toBe(THIRD);
    });

    it('a member somehow already on the crew joins without a second responder row', async () => {
        seed(S.Accepted, { crew: [MEMBER] });
        seedAsk();
        await expect(joinRequest(REQ, MEMBER, ORG)).resolves.toEqual({ moved: false });
        expect(crew()).toEqual([MEMBER]);
    });

    // A stale ask can never pin a badge. The closed-row refusal first withdraws the
    // member's OWN ask as the system's request_closed (self, this type only), and the
    // asker is NOT told "declined" about a request that was over.
    it.each([S.Success, S.Cancelled, S.Refused, S.Aborted])('a closed row (%s) withdraws the member\'s own ask (system:request_closed) and then refuses the join', async (status) => {
        seed(status);
        seedAsk();
        seedAsk(THIRD);
        seedFiledAction(MEMBER);
        await expect(joinRequest(REQ, MEMBER, ORG)).rejects.toThrow('This request is closed.');
        expect(crew()).toEqual([]);
        expect(h.resolves).toEqual([selfWithdrawal(MEMBER)]);
        expect(askRows()[0]).toMatchObject({ resolved_at: expect.any(String), resolved_by: 'system:request_closed' });
        expect(openAsk(THIRD)).toHaveLength(1);              // another member's ask is theirs to answer
        expect(filedRow(MEMBER).resolved_at).toBeNull();     // the member's other action on the subject stands
        expect(answers()).toEqual([]);
        expect(h.notifies).toEqual([]);
        expect(requestSignals()).toEqual([]);
        // A second join now finds the withdrawn ask — the plain refusal, no denial.
        await expect(joinRequest(REQ, MEMBER, ORG)).rejects.toThrow('This ask was withdrawn.');
    });
});

describe('joinRequest — the ask resolves for the member and the asker hears back once', () => {
    it('resolves the ask with scope self AND this type only, by the joiner, and the row is stamped', async () => {
        seedAsk();
        await joinRequest(REQ, MEMBER, ORG);
        expect(h.resolves).toEqual([selfResolve(MEMBER)]);
        expect(askRows()[0]).toMatchObject({ resolved_at: expect.any(String), resolved_by: `user:${MEMBER}` });
    });

    // The member's copy of the staff "needs triage" action rides the same subject; an
    // answer to the ASK is not a triage, so it stands (the handler's group resolve earns it
    // when the row moved — see the handlers below).
    it("leaves the member's OTHER action rows on the request open (their filed-triage copy)", async () => {
        seed(S.Accepted, { crew: [THIRD] });
        seedAsk();
        seedFiledAction(MEMBER);
        await expect(joinRequest(REQ, MEMBER, ORG)).resolves.toEqual({ moved: false });
        expect(openAsk()).toHaveLength(0);
        expect(filedRow(MEMBER).resolved_at).toBeNull();
    });

    it('sends ONE generic fyi to the asker, on the subject, with the link', async () => {
        seedAsk();
        await joinRequest(REQ, MEMBER, ORG);
        const answers = h.notifies.filter(n => n.type === 'crew_ask_answered');
        expect(answers).toHaveLength(1);
        expect(answers[0]).toEqual({
            organizationId: ORG,
            to: { users: [ACTOR] },
            kind: 'fyi',
            category: 'ops_duty',
            source: 'request',
            sourceId: REQ,
            type: 'crew_ask_answered',
            title: 'A crew request was answered',
            body: 'Somebody you asked joined the crew.',
            link: ADDRESS,
            metadata: { requestId: REQ },
        });
        expect(h.notifies).toHaveLength(1);
    });

    it('the ask written by askResponder is the ask joinRequest finds (the two agree on the row)', async () => {
        await askResponder(REQ, MEMBER, ACTOR, ORG);
        await expect(joinRequest(REQ, MEMBER, ORG)).resolves.toEqual({ moved: true });
        expect(askRows()[0].resolved_at).toEqual(expect.any(String));
        // The answer went to the dispatcher recorded on the ask's metadata.
        expect(answers()[0].to).toEqual({ users: [ACTOR] });
        // A second join now finds the answered ask — the plain refusal, not an escalation.
        await expect(joinRequest(REQ, MEMBER, ORG)).rejects.toThrow('This ask was withdrawn.');
    });

    it('no fyi when the ask carries no asker id, or a non-numeric one', async () => {
        seedAsk(MEMBER, REQ, { metadata: { requestId: REQ } });
        await joinRequest(REQ, MEMBER, ORG);
        expect(h.notifies.filter(n => n.type === 'crew_ask_answered')).toEqual([]);

        seed(); seedAsk(MEMBER, REQ, { metadata: { requestId: REQ, askedBy: '7' } });
        await joinRequest(REQ, MEMBER, ORG);
        expect(h.notifies.filter(n => n.type === 'crew_ask_answered')).toEqual([]);
    });

    it('no fyi when the asker is the joiner', async () => {
        seedAsk(MEMBER, REQ, { metadata: { requestId: REQ, askedBy: MEMBER } });
        await joinRequest(REQ, MEMBER, ORG);
        expect(h.notifies.filter(n => n.type === 'crew_ask_answered')).toEqual([]);
    });

    it('a failed answer notice never fails the join (the crew already stands)', async () => {
        seedAsk();
        const { notify } = await import('../lib/db/notifications.js');
        vi.mocked(notify).mockRejectedValueOnce(new Error('spine down'));
        await expect(joinRequest(REQ, MEMBER, ORG)).resolves.toEqual({ moved: true });
        expect(crew()).toEqual([MEMBER]);
        expect(askRows()[0].resolved_at).toEqual(expect.any(String));
    });
});

// -----------------------------------------------------------------------------
// declineAsk — resolves and tells the asker; nothing else moves
// -----------------------------------------------------------------------------
describe('declineAsk', () => {
    it('resolves the ask (scope self) and sends ONE generic fyi to the asker; no responder, no status, no signal', async () => {
        seedAsk();
        await expect(declineAsk(REQ, MEMBER, ORG)).resolves.toBeUndefined();
        expect(h.resolves).toEqual([selfResolve(MEMBER)]);
        expect(askRows()[0]).toMatchObject({ resolved_at: expect.any(String), resolved_by: `user:${MEMBER}` });
        expect(h.notifies).toEqual([{
            organizationId: ORG,
            to: { users: [ACTOR] },
            kind: 'fyi',
            category: 'ops_duty',
            source: 'request',
            sourceId: REQ,
            type: 'crew_ask_answered',
            title: 'A crew request was answered',
            body: 'Somebody you asked declined.',
            link: ADDRESS,
            metadata: { requestId: REQ },
        }]);
        expect(crew()).toEqual([]);
        expect(request().status).toBe(S.Submitted);
        expect(request().lead_responder_id).toBeNull();
        // The one UPDATE is the spine's stamp on the ask row; nothing on the request moved,
        // and the only signals are the spine's own (the member's fade, the asker's fyi).
        expect(h.state.writes).toEqual([expect.objectContaining({ table: 'notifications' })]);
        expect(requestSignals()).toEqual([]);
        expect(h.singles).toEqual([]);
    });

    it('without an ask — never asked — it is the same SecurityDenial as a join', async () => {
        const err = await declineAsk(REQ, MEMBER, ORG).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.escalation.denied');
        expect((err as InstanceType<typeof SecurityDenial>).auditFields).toEqual({ organizationId: ORG, requestId: REQ, userId: MEMBER });
        expect(h.resolves).toEqual([]);
        expect(h.notifies).toEqual([]);
    });

    it('a second decline finds the answered ask, and so does a join after a decline — the plain refusal, no denial', async () => {
        seedAsk();
        await declineAsk(REQ, MEMBER, ORG);
        await expect(declineAsk(REQ, MEMBER, ORG)).rejects.toThrow('This ask was withdrawn.');
        await expect(joinRequest(REQ, MEMBER, ORG)).rejects.toThrow('This ask was withdrawn.');
        expect(h.notifies).toHaveLength(1);
        expect(crew()).toEqual([]);
    });

    it('a decline of a WITHDRAWN ask (the request closed) is the same plain refusal and tells the asker nothing', async () => {
        seedAsk(MEMBER, REQ, { resolved_at: h.NOW, resolved_by: 'system:request_closed' });
        const err = await declineAsk(REQ, MEMBER, ORG).catch((e: unknown) => e);
        expect(err).not.toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).toBe('This ask was withdrawn.');
        expect(h.notifies).toEqual([]);
        expect(h.resolves).toEqual([]);
    });

    it('resolves only the member\'s own copy — a different member\'s ask on the same request stays open', async () => {
        seedAsk(MEMBER);
        seedAsk(THIRD);
        await declineAsk(REQ, MEMBER, ORG);
        expect(askRows(MEMBER)[0].resolved_at).toEqual(expect.any(String));
        expect(askRows(THIRD)[0].resolved_at).toBeNull();
    });

    // A Submitted request (the primary ask case), the member declines, and their copy of
    // the staff "needs triage" action must NOT be stamped by the decline (the request is
    // still Submitted; the triage is still owed).
    it("resolves only the member's ASK — their filed-triage action on the same subject stays open", async () => {
        seedAsk(MEMBER);
        seedFiledAction(MEMBER);
        seedFiledAction(THIRD);
        await declineAsk(REQ, MEMBER, ORG);
        expect(openAsk(MEMBER)).toHaveLength(0);
        expect(filedRow(MEMBER).resolved_at).toBeNull();
        expect(filedRow(THIRD).resolved_at).toBeNull();
        // The statement was scoped to the type — this is the real UPDATE's predicate set.
        expect(h.resolves).toEqual([selfResolve(MEMBER)]);
        expect(h.state.writes.filter(w => w.table === 'notifications')).toHaveLength(1);
    });

    it('fails closed without an org', async () => {
        await expect(declineAsk(REQ, MEMBER, undefined)).rejects.toThrow('declineAsk: organizationId is required');
    });
});

// -----------------------------------------------------------------------------
// addResponderToRequest — a crew placed on a FILED / TRIAGED row IS the acceptance
// -----------------------------------------------------------------------------
describe('addResponderToRequest — the rule, one responder at a time', () => {
    it.each([S.Submitted, S.Triaged])('from %s: the row moves to Accepted, stamps, clears the queued reason, tells the client; moved: true', async (from) => {
        seed(from);
        await expect(addResponderToRequest(REQ, MEMBER, ACTOR, ORG)).resolves.toEqual({ moved: true });

        const row = request();
        expect(row.status).toBe(S.Accepted);
        expect(row.queued_reason).toBeNull();
        expect(row.accepted_at).toEqual(expect.any(String));
        expect(row.triaged_at).toEqual(expect.any(String));
        expect(row.lead_responder_id).toBe(MEMBER);
        expect(crew()).toEqual([MEMBER]);
        // The status writer's movement row by the ACTOR, and the client's notice.
        expect(h.state.rows.status_history).toContainEqual(expect.objectContaining({ request_id: REQ, status: S.Accepted, updated_by: ACTOR, client_visible: true }));
        expect(h.singles.filter(s => s.userId === CLIENT)).toHaveLength(1);
        // The responder's own notice (a different member) still lands once (the shared after-add half's notify()).
        expect(h.notifies.filter(n => n.type === 'responder' && n.to.users?.includes(MEMBER))).toHaveLength(1);
        expect(h.singles.filter(s => s.userId === MEMBER)).toEqual([]);
        // One request_update — the status writer's, naming the request alone; no second one.
        expect(events('request_update')).toEqual([expect.objectContaining({ payload: { requestId: REQ } })]);
        expect(events('responder_change')).toEqual([expect.objectContaining({ payload: { requestId: REQ, userId: MEMBER, action: 'assigned' } })]);
    });

    it.each([S.Accepted, S.InProgress])('from %s: the responder lands and nothing moves; moved: false; the bare request_update still fires', async (from) => {
        seed(from, { crew: [THIRD], lead: THIRD });
        await expect(addResponderToRequest(REQ, MEMBER, ACTOR, ORG)).resolves.toEqual({ moved: false });
        expect(request().status).toBe(from);
        expect(statusWrites()).toEqual([]);
        expect(crew()).toEqual([THIRD, MEMBER]);
        expect(request().lead_responder_id).toBe(THIRD);
        expect(h.singles.filter(s => s.userId === CLIENT)).toEqual([]);
        expect(events('request_update')).toEqual([expect.objectContaining({ payload: { requestId: REQ } })]);
    });

    it('a closed row takes the responder as before and moves nothing', async () => {
        seed(S.Success);
        await expect(addResponderToRequest(REQ, MEMBER, ACTOR, ORG)).resolves.toEqual({ moved: false });
        expect(request().status).toBe(S.Success);
        expect(statusWrites()).toEqual([]);
    });

    it('a re-add of an existing responder moves nothing and signals nobody twice', async () => {
        seed(S.Accepted, { crew: [MEMBER] });
        await expect(addResponderToRequest(REQ, MEMBER, ACTOR, ORG)).resolves.toEqual({ moved: false });
        expect(crew()).toEqual([MEMBER]);
        expect(events('responder_change')).toEqual([]);
        expect(h.singles).toEqual([]);
    });

    // The acceptance is decided on a FRESH read inside the status writer: a member's Accept
    // landing between the first read and the move must not turn a crew that stands into a
    // failure — the row is Accepted either way.
    it('tolerates the ladder refusal of a race — the row moved under the add — as moved: false', async () => {
        seed(S.Triaged);
        // The lead claim lands AFTER the responder and BEFORE the move: a setter flips the
        // row to Accepted as a concurrent Accept would.
        const target = request();
        let lead: unknown = target.lead_responder_id;
        let flipped = false;
        Object.defineProperty(target, 'lead_responder_id', {
            configurable: true, enumerable: true,
            get: () => lead,
            set(v: unknown) { lead = v; if (!flipped && v != null) { flipped = true; target.status = S.Accepted; target.accepted_at = '2026-09-21T09:00:00.000Z'; } },
        });
        await expect(addResponderToRequest(REQ, MEMBER, ACTOR, ORG)).resolves.toEqual({ moved: false });
        expect(request().status).toBe(S.Accepted);
        expect(request().accepted_at).toBe('2026-09-21T09:00:00.000Z');   // the racer's stamp stands
        expect(crew()).toEqual([MEMBER]);
        // The no-move branch still signals the board.
        expect(events('request_update')).toEqual([expect.objectContaining({ payload: { requestId: REQ } })]);
    });

    it('a DB error on the acceptance write still fails the add — only a ladder refusal is tolerated', async () => {
        seed(S.Triaged);
        h.state.failUpdateWhen = (table, payload) => table === 'service_requests' && 'status' in payload;
        await expect(addResponderToRequest(REQ, MEMBER, ACTOR, ORG)).rejects.toThrow(/update failed/);
    });

    it('refuses a foreign request before touching the crew (SecurityDenial cross_org)', async () => {
        const err = await addResponderToRequest(FOREIGN_REQ, MEMBER, ACTOR, ORG).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.cross_org.denied');
        expect(h.state.rows.request_responders).toEqual([]);
    });
});

// -----------------------------------------------------------------------------
// The handlers — the filed owed work resolves exactly when the row moved
// -----------------------------------------------------------------------------
const { requestActions } = await import('../api/actions/requests');
const act = (name: keyof typeof requestActions) => requestActions[name] as unknown as (p: unknown) => Promise<unknown>;
const lastCall = (fn: string) => [...h.calls].reverse().find(c => c.fn === fn);

describe('the handlers', () => {
    it('request:add_responder resolves request/<id>/group by the actor when the row moved', async () => {
        seed(S.Triaged);
        await expect(act('request:add_responder')({ requestId: REQ, memberId: MEMBER, userId: ACTOR, organizationId: ORG })).resolves.toEqual({ moved: true });
        expect(lastCall('addResponderToRequest')!.args.slice(0, 4)).toEqual([REQ, MEMBER, ACTOR, ORG]);
        expect(h.resolves).toEqual([groupResolve(ACTOR)]);
    });

    it('request:add_responder resolves NOTHING when the row was already taken', async () => {
        seed(S.Accepted, { crew: [THIRD] });
        await expect(act('request:add_responder')({ requestId: REQ, memberId: MEMBER, userId: ACTOR, organizationId: ORG })).resolves.toEqual({ moved: false });
        expect(h.resolves).toEqual([]);
    });

    it('request:add_responder rejects and resolves nothing when the db refuses (the write comes first)', async () => {
        await expect(act('request:add_responder')({ requestId: FOREIGN_REQ, memberId: MEMBER, userId: ACTOR, organizationId: ORG })).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.resolves).toEqual([]);
    });

    it('request:ask_responder reaches db.askResponder(requestId, memberId, userId, org)', async () => {
        await expect(act('request:ask_responder')({ requestId: REQ, memberId: MEMBER, userId: ACTOR, organizationId: ORG })).resolves.toEqual({ asked: true });
        expect(lastCall('askResponder')!.args).toEqual([REQ, MEMBER, ACTOR, ORG]);
        expect(h.resolves).toEqual([]);
    });

    it('request:join on a FILED row: the member\'s ask resolves (self) AND the filed work resolves for the group', async () => {
        seedAsk();
        await expect(act('request:join')({ requestId: REQ, userId: MEMBER, organizationId: ORG })).resolves.toEqual({ moved: true });
        expect(lastCall('joinRequest')!.args.slice(0, 3)).toEqual([REQ, MEMBER, ORG]);
        expect(h.resolves).toEqual([selfResolve(MEMBER), groupResolve(MEMBER)]);
    });

    it('request:join on an Accepted row resolves only the member\'s own ask', async () => {
        seed(S.Accepted, { crew: [THIRD] });
        seedAsk();
        await expect(act('request:join')({ requestId: REQ, userId: MEMBER, organizationId: ORG })).resolves.toEqual({ moved: false });
        expect(h.resolves).toEqual([selfResolve(MEMBER)]);
    });

    it('request:join without an ask rejects and resolves nothing', async () => {
        await expect(act('request:join')({ requestId: REQ, userId: MEMBER, organizationId: ORG })).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.resolves).toEqual([]);
    });

    it('request:decline_ask reaches db.declineAsk(requestId, userId, org) and resolves only the member\'s ask', async () => {
        seedAsk();
        await expect(act('request:decline_ask')({ requestId: REQ, userId: MEMBER, organizationId: ORG })).resolves.toBeUndefined();
        expect(lastCall('declineAsk')!.args).toEqual([REQ, MEMBER, ORG]);
        expect(h.resolves).toEqual([selfResolve(MEMBER)]);
    });
});

// -----------------------------------------------------------------------------
// The ask's lifecycle: an open ask survives every NON-terminal move
// -----------------------------------------------------------------------------
// Each case runs the REAL handler → the REAL db function → the REAL spine over the row
// store, and reads the ask row back: open, still answerable, and the answer lands.
describe('the ask lifecycle — a non-terminal move leaves the ask for the member to answer', () => {
    it('(G) two asks on a Submitted row: A joins, B\'s ask is STILL open and B\'s join succeeds onto the Accepted row', async () => {
        await askResponder(REQ, MEMBER, ACTOR, ORG);
        await askResponder(REQ, THIRD, ACTOR, ORG);
        seedFiledAction(ACTOR);   // the dispatcher's own filed-triage copy — earned by the first join

        await expect(act('request:join')({ requestId: REQ, userId: MEMBER, organizationId: ORG })).resolves.toEqual({ moved: true });
        expect(request().status).toBe(S.Accepted);
        expect(crew()).toEqual([MEMBER]);
        expect(openAsk(MEMBER)).toHaveLength(0);
        expect(openAsk(THIRD)).toHaveLength(1);                 // B's ask survived A's join
        expect(filedRow(ACTOR).resolved_by).toBe(`user:${MEMBER}`);   // the filed work WAS earned
        expect(h.resolves).toEqual([selfResolve(MEMBER), groupResolve(MEMBER)]);

        await expect(act('request:join')({ requestId: REQ, userId: THIRD, organizationId: ORG })).resolves.toEqual({ moved: false });
        expect(crew()).toEqual([MEMBER, THIRD]);
        expect(openAsk(THIRD)).toHaveLength(0);
        expect(askRows(THIRD)[0].resolved_by).toBe(`user:${THIRD}`);
        // The asker heard back twice — one answer per member, nothing audited.
        expect(answers().map(a => a.to)).toEqual([{ users: [ACTOR] }, { users: [ACTOR] }]);
        expect(h.audits).toEqual([]);
    });

    it('(A) ask off-duty A, then request:add_responder of on-duty B (the row moves) — A\'s ask survives and A can still join', async () => {
        await askResponder(REQ, MEMBER, ACTOR, ORG);
        seedFiledAction(THIRD);
        await expect(act('request:add_responder')({ requestId: REQ, memberId: THIRD, userId: ACTOR, organizationId: ORG })).resolves.toEqual({ moved: true });
        expect(request().status).toBe(S.Accepted);
        expect(openAsk(MEMBER)).toHaveLength(1);
        expect(filedRow(THIRD).resolved_by).toBe(`user:${ACTOR}`);
        expect(h.resolves).toEqual([groupResolve(ACTOR)]);

        await expect(joinRequest(REQ, MEMBER, ORG)).resolves.toEqual({ moved: false });
        expect(crew()).toEqual([THIRD, MEMBER]);
    });

    it('(B) the reverse order — add B, then ask A — is the same outcome (click order does not decide it)', async () => {
        await act('request:add_responder')({ requestId: REQ, memberId: THIRD, userId: ACTOR, organizationId: ORG });
        await askResponder(REQ, MEMBER, ACTOR, ORG);
        expect(openAsk(MEMBER)).toHaveLength(1);
        await expect(joinRequest(REQ, MEMBER, ORG)).resolves.toEqual({ moved: false });
        expect(crew()).toContain(MEMBER);
    });

    it('(C) request:triage on a Submitted row, and a re-triage of a Triaged row — the ask survives both', async () => {
        await askResponder(REQ, MEMBER, ACTOR, ORG);
        seedFiledAction(THIRD);
        await act('request:triage')({ requestId: REQ, notes: 'looked at it', urgency: 'High', userId: ACTOR, organizationId: ORG });
        expect(request().status).toBe(S.Triaged);
        expect(openAsk(MEMBER)).toHaveLength(1);
        expect(filedRow(THIRD).resolved_at).toEqual(expect.any(String));   // the triage IS the filed work
        expect(h.resolves).toEqual([groupResolve(ACTOR)]);

        await act('request:triage')({ requestId: REQ, notes: 'again', urgency: 'Critical', userId: ACTOR, organizationId: ORG });
        expect(request().status).toBe(S.Triaged);
        expect(openAsk(MEMBER)).toHaveLength(1);

        await expect(joinRequest(REQ, MEMBER, ORG)).resolves.toEqual({ moved: true });
        expect(request().status).toBe(S.Accepted);
    });

    it.each([
        ['request:accept by another member', (p: Record<string, unknown>) => act('request:accept')({ ...p, userId: THIRD })],
        ['request:admin_accept', (p: Record<string, unknown>) => act('request:admin_accept')({ ...p, leadResponderId: THIRD, notes: 'go' })],
        ['request:dispatch_members', (p: Record<string, unknown>) => act('request:dispatch_members')({ ...p, memberIds: [THIRD] })],
        ['request:update_status → Triaged', (p: Record<string, unknown>) => act('request:update_status')({ ...p, status: S.Triaged })],
    ])('%s on a Submitted row — the ask survives, the filed work is earned, and the member\'s join still lands', async (_label, move) => {
        await askResponder(REQ, MEMBER, ACTOR, ORG);
        seedFiledAction(ACTOR);
        await move({ requestId: REQ, userId: ACTOR, organizationId: ORG });
        expect(isActive(request().status as string)).toBe(true);
        expect(openAsk(MEMBER)).toHaveLength(1);
        expect(filedRow(ACTOR).resolved_at).toEqual(expect.any(String));
        expect(h.resolves).toHaveLength(1);
        expect(h.resolves[0]).toMatchObject({ scope: 'group', excludeTypes: ['crew_ask'] });
        await expect(joinRequest(REQ, MEMBER, ORG)).resolves.toMatchObject({ moved: expect.any(Boolean) });
        expect(crew()).toContain(MEMBER);
    });

    it('request:start (Accepted → In-Progress) touches no owed work at all', async () => {
        seed(S.Accepted, { crew: [THIRD], lead: THIRD });
        await askResponder(REQ, MEMBER, ACTOR, ORG);
        await act('request:start')({ requestId: REQ, userId: THIRD, organizationId: ORG });
        expect(request().status).toBe(S.InProgress);
        expect(openAsk(MEMBER)).toHaveLength(1);
        expect(h.resolves).toEqual([]);
    });
});

// -----------------------------------------------------------------------------
// request:start is the crew's act, as completing is
// -----------------------------------------------------------------------------
describe('request:start: a responder or the lead, or the dispatch override; nobody else moves the request', () => {
    it("a member who is neither on the crew nor its lead is refused (authz.ownership.denied) and the request stays Accepted", async () => {
        seed(S.Accepted, { crew: [THIRD], lead: THIRD });
        const e = await act('request:start')({ requestId: REQ, userId: MEMBER, organizationId: ORG, user: { id: MEMBER, permissions: ['request:start'] } })
            .then(() => null, (err: unknown) => err);
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ message: 'Only a responder on this request can start it.', auditEvent: 'authz.ownership.denied' });
        expect(request().status).toBe(S.Accepted);
        expect(statusWrites()).toEqual([]);
        expect(requestSignals()).toEqual([]);
    });

    it('a responder who is not the lead starts it', async () => {
        seed(S.Accepted, { crew: [THIRD, MEMBER], lead: THIRD });
        await act('request:start')({ requestId: REQ, userId: MEMBER, organizationId: ORG, user: { id: MEMBER, permissions: ['request:start'] } });
        expect(request().status).toBe(S.InProgress);
    });

    it('the dispatch override starts a request it is not on', async () => {
        seed(S.Accepted, { crew: [THIRD], lead: THIRD });
        await act('request:start')({ requestId: REQ, userId: ACTOR, organizationId: ORG, user: { id: ACTOR, permissions: ['request:start', 'request:dispatch'] } });
        expect(request().status).toBe(S.InProgress);
    });

    it("another org's request is refused, never moved, even for a member who names its id", async () => {
        seed(S.Accepted, { crew: [THIRD], lead: THIRD });
        const e = await act('request:start')({ requestId: FOREIGN_REQ, userId: THIRD, organizationId: ORG, user: { id: THIRD, permissions: ['request:start'] } })
            .then(() => null, (err: unknown) => err);
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(h.state.rows.service_requests.find(r => r.id === FOREIGN_REQ)!.status).toBe(S.Submitted);
    });
});

// -----------------------------------------------------------------------------
// The ask's lifecycle: ONLY a terminal close withdraws it
// -----------------------------------------------------------------------------
describe('the ask lifecycle — a terminal close withdraws every open ask as system:request_closed', () => {
    const dispatcher = { permissions: ['request:dispatch', 'request:manage_responders'] };

    it.each([
        ['request:complete (Success)', S.InProgress, (p: Record<string, unknown>) => act('request:complete')({ ...p, user: dispatcher, report: { notes: 'done', outcome: S.Success } })],
        ['request:complete (Aborted, with a reason)', S.InProgress, (p: Record<string, unknown>) => act('request:complete')({ ...p, user: dispatcher, report: { outcome: S.Aborted, reason: 'Weather closed the pad' } })],
        ['request:cancel (dispatch stand-down)', S.Accepted, (p: Record<string, unknown>) => act('request:cancel')({ ...p, user: dispatcher, reason: 'Client no-show' })],
        ['request:refuse', S.Submitted, (p: Record<string, unknown>) => act('request:refuse')({ ...p, reason: 'Out of range' })],
        ['request:update_status → Aborted', S.Accepted, (p: Record<string, unknown>) => act('request:update_status')({ ...p, status: S.Aborted, reason: 'stood down' })],
        ['request:update_status → Cancelled', S.Triaged, (p: Record<string, unknown>) => act('request:update_status')({ ...p, status: S.Cancelled, reason: 'stood down' })],
        ['request:delete', S.Accepted, (p: Record<string, unknown>) => act('request:delete')(p)],
        ['admin:delete_request', S.Accepted, (p: Record<string, unknown>) => act('admin:delete_request')(p)],
    ])('%s: every open ask resolves system:request_closed, the filed work by the actor, and a join afterwards is the plain refusal', async (_label, from, close) => {
        seed(from, from === S.Submitted ? {} : { crew: [THIRD], lead: THIRD });
        await askResponder(REQ, MEMBER, ACTOR, ORG);
        await askResponder(REQ, PILOT_OK, ACTOR, ORG);
        seedFiledAction(ACTOR);
        seedAsk(THIRD, OTHER_REQ);   // an ask on ANOTHER request is untouched

        await close({ requestId: REQ, userId: ACTOR, organizationId: ORG });

        // The asks: both withdrawn by the system, not by the actor.
        expect(openAsk(MEMBER)).toHaveLength(0);
        expect(openAsk(PILOT_OK)).toHaveLength(0);
        expect(askRows(MEMBER)[0].resolved_by).toBe('system:request_closed');
        expect(askRows(PILOT_OK)[0].resolved_by).toBe('system:request_closed');
        // The member's work: by the actor.
        expect(filedRow(ACTOR).resolved_by).toBe(`user:${ACTOR}`);
        // The other request's ask stands.
        expect(openAsk(THIRD)).toHaveLength(1);
        // Two statements, in that order: the work, then the asks.
        expect(h.resolves).toEqual([groupResolve(ACTOR), askWithdrawal()]);

        // The member's join afterwards: a plain refusal, nothing written, nothing audited.
        h.state.writes = [];
        const err = await joinRequest(REQ, MEMBER, ORG).catch((e: unknown) => e);
        expect(err).not.toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).toBe('This ask was withdrawn.');
        expect(crew()).not.toContain(MEMBER);
        expect(h.state.writes).toEqual([]);
        expect(answers()).toEqual([]);
        // …and so is a decline — the asker is never told "declined" about a request that was over.
        await expect(declineAsk(REQ, MEMBER, ORG)).rejects.toThrow('This ask was withdrawn.');
        expect(answers()).toEqual([]);
    });

    it('a resolve failure on the ask withdrawal never fails the close (the request already moved)', async () => {
        seed(S.InProgress, { crew: [THIRD], lead: THIRD });
        await askResponder(REQ, MEMBER, ACTOR, ORG);
        const { resolveNotifications } = await import('../lib/db/notifications.js');
        vi.mocked(resolveNotifications).mockRejectedValueOnce(new Error('spine down')).mockRejectedValueOnce(new Error('spine down'));
        await expect(act('request:complete')({ requestId: REQ, userId: THIRD, user: dispatcher, report: { outcome: S.Success }, organizationId: ORG })).resolves.toBeUndefined();
        expect(request().status).toBe(S.Success);
        // The ask is still open — and the closed-row join withdraws it itself (belt-and-braces).
        expect(openAsk(MEMBER)).toHaveLength(1);
        await expect(joinRequest(REQ, MEMBER, ORG)).rejects.toThrow('This request is closed.');
        expect(askRows(MEMBER)[0].resolved_by).toBe('system:request_closed');
    });
});

// -----------------------------------------------------------------------------
// Who can be asked: only a member who can answer
// -----------------------------------------------------------------------------
describe('askResponder — only a member who can answer can be asked', () => {
    it.each([
        ['a custom role without request:accept (user:toggle_duty only)', PILOT],
        ['a custom role whose grants imply nothing about requests (hr:admin)', HR_ONLY],
        ['the system Client role', CLIENT],
        ['a departed (soft-deleted) Member', DEPARTED],
    ])('refuses %s with the plain "They cannot accept requests." and writes nothing', async (_label, target) => {
        const err = await askResponder(REQ, target, ACTOR, ORG).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).toBe('They cannot accept requests.');
        expect(h.notifies).toEqual([]);
        expect(h.state.rows.notifications).toEqual([]);
        expect(h.broadcasts).toEqual([]);
    });

    it('the Client role is refused by IDENTITY even if its grants somehow carried request:accept', async () => {
        h.state.rows.role_permissions.push(...grants(SYSTEM_ROLES.client.id, ['request:accept']).map(g => ({ ...g, id: g.id + 50 })));
        await expect(askResponder(REQ, CLIENT, ACTOR, ORG)).rejects.toThrow('They cannot accept requests.');
        expect(h.notifies).toEqual([]);
    });

    it('a custom role that DOES hold request:accept can be asked (the check is the permission, never the role name)', async () => {
        await expect(askResponder(REQ, PILOT_OK, ACTOR, ORG)).resolves.toEqual({ asked: true });
        expect(openAsk(PILOT_OK)).toHaveLength(1);
    });

    it('the check runs AFTER the org assertion and the self refusal, and BEFORE the idempotency read', async () => {
        // A foreign target is still the identity-oracle denial, not "cannot accept".
        await expect(askResponder(REQ, FOREIGN_USER, ACTOR, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        // The asker themselves (a dispatcher who CAN accept) still hears "Crew yourself".
        await expect(askResponder(REQ, ACTOR, ACTOR, ORG)).rejects.toThrow('Crew yourself with Accept.');
        // An open ask seeded for a target who cannot answer does not turn the refusal into asked:false.
        seedAsk(PILOT);
        await expect(askResponder(REQ, PILOT, ACTOR, ORG)).rejects.toThrow('They cannot accept requests.');
    });

    it('through the dispatcher: a request:manage_responders holder asking a Client is refused inside the handler, not at the gate', async () => {
        h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth-uid', slug: 'org' };
        h.user = { auth_user_id: 'a', organizationId: ORG, discordId: '1', tokensValidFrom: null, id: ACTOR, roleId: 3, role: 'Dispatcher', permissions: ['request:manage_responders'] };
        h.decoded = { userId: ACTOR };
        const services = await import('../api/services');
        const res: Record<string, unknown> & { statusCode: number; body: unknown } = { statusCode: 0, body: undefined };
        res.status = (c: number) => { res.statusCode = c; return res; };
        res.json = (b: unknown) => { res.body = b; return res; };
        res.setHeader = () => res;
        res.getHeader = () => undefined;
        await services.default({ method: 'POST', body: { action: 'request:ask_responder', payload: { requestId: REQ, memberId: CLIENT } }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
        expect(res.statusCode).toBe(500);
        expect(res.body).toMatchObject({ message: 'They cannot accept requests.' });
        expect(h.audits).toEqual([]);   // a plain refusal, not a security record
        expect(h.state.rows.notifications).toEqual([]);
    });
});

// -----------------------------------------------------------------------------
// The map rows, and the gate: the lead bypass is NOT widened to the ask
// -----------------------------------------------------------------------------
describe('the map rows and the dispatcher gate', () => {
    const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth-uid', slug: 'org' };
    const baseUser = { auth_user_id: 'member-auth', organizationId: ORG, discordId: '123456789', tokensValidFrom: null };
    /** A Member: request:accept but no crew management. */
    const memberUser = { ...baseUser, id: MEMBER, roleId: 2, role: 'Member', permissions: ['request:accept', 'request:create'] };
    /** A Dispatcher: crew management. */
    const dispatcherUser = { ...baseUser, id: ACTOR, roleId: 3, role: 'Dispatcher', permissions: ['request:accept', 'request:manage_responders', 'request:dispatch'] };

    function mockRes() {
        const res: Record<string, unknown> & { statusCode: number; body: unknown; headers: Record<string, unknown> } = { statusCode: 0, body: undefined, headers: {} };
        res.status = (c: number) => { res.statusCode = c; return res; };
        res.json = (b: unknown) => { res.body = b; return res; };
        res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; return res; };
        res.getHeader = (k: string) => res.headers[k];
        return res;
    }
    async function dispatch(action: string, payload: Record<string, unknown>) {
        const services = await import('../api/services');
        const res = mockRes();
        await services.default({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
        return res;
    }

    beforeEach(() => { h.ctx = { ...TENANT }; });

    it('the three rows are the ones named, under the protected request: prefix', async () => {
        const { fullPermissionMap, PROTECTED_PREFIXES } = await import('../api/services');
        expect(PROTECTED_PREFIXES).toContain('request:');
        expect(fullPermissionMap['request:ask_responder']).toBe('request:manage_responders');
        expect(fullPermissionMap['request:join']).toBe('request:accept');
        expect(fullPermissionMap['request:decline_ask']).toBe('request:accept');
        // The ask sits on the SAME string as add_responder — crew management, one perm.
        expect(fullPermissionMap['request:ask_responder']).toBe(fullPermissionMap['request:add_responder']);
    });

    it('a Member is refused request:ask_responder at the gate — the handler never runs', async () => {
        h.user = { ...memberUser }; h.decoded = { userId: MEMBER };
        const res = await dispatch('request:ask_responder', { requestId: REQ, memberId: THIRD });
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({ message: 'Insufficient permissions' });
        expect(lastCall('askResponder')).toBeUndefined();
        expect(h.audits).toEqual([expect.objectContaining({ event: 'authz.permission_denied', action: 'request:ask_responder', requiredPerm: 'request:manage_responders', actorUserId: MEMBER, organizationId: ORG })]);
    });

    it('the request LEAD without the perm passes add_responder through the isRequestLead bypass but NOT the ask (the bypass is not widened)', async () => {
        seed(S.Accepted, { lead: MEMBER, crew: [MEMBER] });
        h.user = { ...memberUser }; h.decoded = { userId: MEMBER };

        const add = await dispatch('request:add_responder', { requestId: REQ, memberId: THIRD, riskReason: 'Paid up front.' });
        expect(add.statusCode).toBe(200);
        expect(lastCall('addResponderToRequest')!.args.slice(0, 4)).toEqual([REQ, THIRD, MEMBER, ORG]);
        // The caution's actor is the dispatcher's resolved member, never the payload's. riskReason is the rail's free
        // text, never an actor-identity field: the dispatcher passes it through untouched.
        expect(lastCall('addResponderToRequest')!.args[4]).toEqual({ actor: expect.objectContaining({ id: MEMBER }), riskReason: 'Paid up front.' });

        const ask = await dispatch('request:ask_responder', { requestId: REQ, memberId: THIRD });
        expect(ask.statusCode).toBe(403);
        expect(lastCall('askResponder')).toBeUndefined();
    });

    it('a request:manage_responders holder reaches db.askResponder with the SERVER identity, whatever the payload said', async () => {
        h.user = { ...dispatcherUser }; h.decoded = { userId: ACTOR };
        const res = await dispatch('request:ask_responder', { requestId: REQ, memberId: MEMBER, userId: 999, organizationId: 'org-EVIL' });
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ success: true, data: { asked: true } });
        expect(lastCall('askResponder')!.args).toEqual([REQ, MEMBER, ACTOR, ORG]);
        expect(askRows()[0].metadata).toEqual({ requestId: REQ, askedBy: ACTOR, recipients: 1 });
    });

    it.each([
        ['request:join', 'joinRequest'],
        ['request:decline_ask', 'declineAsk'],
    ])('a Member reaches %s with the dispatcher-forced userId — the ask found is THEIR own', async (action, dbFn) => {
        seedAsk(MEMBER);
        h.user = { ...memberUser }; h.decoded = { userId: MEMBER };
        const res = await dispatch(action, { requestId: REQ, userId: THIRD, organizationId: 'org-EVIL' });
        expect(res.statusCode).toBe(200);
        expect(lastCall(dbFn)!.args.slice(0, 3)).toEqual([REQ, MEMBER, ORG]);
        expect(askRows(MEMBER)[0].resolved_at).toEqual(expect.any(String));
    });

    it('a Member with no ask is refused request:join INSIDE the handler as an escalation, and the audit says so', async () => {
        h.user = { ...memberUser }; h.decoded = { userId: MEMBER };
        const res = await dispatch('request:join', { requestId: REQ });
        expect(res.statusCode).toBe(500);
        expect(res.body).toMatchObject({ message: 'You were not asked to crew this request.' });
        expect(crew()).toEqual([]);
        expect(h.audits).toContainEqual(expect.objectContaining({ event: 'authz.escalation.denied', action: 'request:join', actorUserId: MEMBER, organizationId: ORG, requestId: REQ }));
    });
});

// -----------------------------------------------------------------------------
// A request's lead later moved to the Client role
// -----------------------------------------------------------------------------
// Every move to the Client role left duty crews, watches, Academy and the rest, and never the request crews: the member stayed
// lead, and the dispatcher's isRequestLead bypass still opened request:add_responder / request:remove_responder to them
// (neither sits in a Client namespace). Both are now refused to a Client by name (CLIENT_DENIED_ACTIONS, the real gate
// below), and the move clears their leads and crew rows on the org's open requests (leaveRequestCrewsOnDemote, run for real
// over the row store; tests/crewDemoteWires, portalRoleToolsFailClosed and departureRecord prove each move calls it).
describe('a lead moved to the Client role', () => {
    const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth-uid', slug: 'org' };
    const CLOSED_REQ = 'SR-CLOSED';
    function mockRes() {
        const res: Record<string, unknown> & { statusCode: number; body: unknown; headers: Record<string, unknown> } = { statusCode: 0, body: undefined, headers: {} };
        res.status = (c: number) => { res.statusCode = c; return res; };
        res.json = (b: unknown) => { res.body = b; return res; };
        res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; return res; };
        res.getHeader = (k: string) => res.headers[k];
        return res;
    }
    async function dispatch(action: string, payload: Record<string, unknown>) {
        const services = await import('../api/services');
        const res = mockRes();
        await services.default({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
        return res;
    }
    const crewOf = (requestId: string) => (h.state.rows.request_responders ?? []).filter(r => r.request_id === requestId).map(r => r.user_id as number);
    const row = (requestId: string) => h.state.rows.service_requests.find(r => r.id === requestId) as Record<string, unknown>;
    const byRequest = (a: Record<string, unknown>, b: Record<string, unknown>) => String(a.requestId).localeCompare(String(b.requestId));

    it('is refused add and remove responder by name, before the lead bypass: nothing is written or signalled', async () => {
        seed(S.Accepted, { lead: MEMBER, crew: [MEMBER, THIRD] });
        (h.state.rows.users.find(u => u.id === MEMBER) as Record<string, unknown>).role_id = SYSTEM_ROLES.client.id;
        const dbm = await import('../lib/db.js');
        vi.mocked(dbm.isClientCaller).mockImplementation(async (_o: unknown, u: unknown) => (u as { roleId?: number } | null)?.roleId === SYSTEM_ROLES.client.id);
        try {
            h.ctx = { ...TENANT };
            // Resolved as a Client resolves: the Client set alone (lib/permissionResolver.ts).
            h.user = { auth_user_id: 'member-auth', organizationId: ORG, discordId: '123456789', tokensValidFrom: null, id: MEMBER, roleId: SYSTEM_ROLES.client.id, role: 'Client', permissions: ['request:create', 'request:cancel', 'request:rate'] };
            h.decoded = { userId: MEMBER };
            const add = await dispatch('request:add_responder', { requestId: REQ, memberId: PILOT_OK });
            expect(add.statusCode, JSON.stringify(add.body)).toBe(403);
            expect(add.body).toEqual({ message: 'This area is not available to clients.' });
            const remove = await dispatch('request:remove_responder', { requestId: REQ, memberId: THIRD });
            expect(remove.statusCode, JSON.stringify(remove.body)).toBe(403);
            expect(crew()).toEqual([MEMBER, THIRD]);
            expect(lastCall('addResponderToRequest')).toBeUndefined();
            expect(requestSignals()).toEqual([]);
            expect(h.audits.filter(a => a.event === 'authz.client_namespace.denied').map(a => a.action)).toEqual(['request:add_responder', 'request:remove_responder']);
        } finally {
            vi.mocked(dbm.isClientCaller).mockImplementation(async () => false);
        }
    });

    it('the move takes them off the lead and the crew of each open request of the org, with the crew writers\' signals', async () => {
        seed(S.Accepted, { lead: MEMBER, crew: [MEMBER, THIRD] });
        row(OTHER_REQ).lead_responder_id = MEMBER;
        h.state.rows.service_requests.push({ id: CLOSED_REQ, organization_id: ORG, status: S.Success, client_id: CLIENT, service_type: 'Medical', lead_responder_id: MEMBER });
        row(FOREIGN_REQ).lead_responder_id = MEMBER;
        for (const requestId of [OTHER_REQ, CLOSED_REQ, FOREIGN_REQ]) h.state.rows.request_responders.push({ id: h.state.nextId++, request_id: requestId, user_id: MEMBER });
        resetCutCapture();

        const out = await leaveRequestCrewsOnDemote(ORG, MEMBER);

        expect([...out.leadCleared].sort()).toEqual([OTHER_REQ, REQ].sort());
        expect([...out.crewLeft].sort()).toEqual([OTHER_REQ, REQ].sort());
        expect(request().lead_responder_id).toBeNull();
        expect(row(OTHER_REQ).lead_responder_id).toBeNull();
        expect(crew()).toEqual([THIRD]);
        expect(crewOf(OTHER_REQ)).toEqual([]);
        // A closed request keeps its record; another org's rows are never touched.
        expect(row(CLOSED_REQ).lead_responder_id).toBe(MEMBER);
        expect(crewOf(CLOSED_REQ)).toEqual([MEMBER]);
        expect(row(FOREIGN_REQ).lead_responder_id).toBe(MEMBER);
        expect(crewOf(FOREIGN_REQ)).toEqual([MEMBER]);
        // The lead clear is a compare-and-set on the member, within the org, on open requests only.
        const leadWrite = h.state.writes.find(w => w.table === 'service_requests' && 'lead_responder_id' in w.payload)!;
        expect(leadWrite.payload).toEqual({ lead_responder_id: null });
        expect(leadWrite.preds).toEqual(expect.arrayContaining([
            { op: 'eq', col: 'organization_id', val: ORG },
            { op: 'eq', col: 'lead_responder_id', val: MEMBER },
            { op: 'in', col: 'status', val: [S.Submitted, S.Triaged, S.Accepted, S.InProgress] },
        ]));
        // The crew writers' signals: off each crew is off its net (the cut), responder_change per crew, request_update per request.
        expect(capturedCutSignals()).toEqual([{ kind: 'cut', org: ORG, ids: [MEMBER], reason: 'responder_removed' }]);
        expect(events('responder_change').map(b => b.payload).sort(byRequest))
            .toEqual([OTHER_REQ, REQ].sort().map(requestId => ({ requestId, userId: MEMBER, action: 'unassigned' })));
        expect(events('request_update').map(b => b.payload).sort(byRequest))
            .toEqual([OTHER_REQ, REQ].sort().map(requestId => ({ requestId })));
        expect(h.broadcasts.every(b => b.organizationId === ORG)).toBe(true);
    });

    it('a step that fails leaves the next to run, and nothing throws', async () => {
        seed(S.Accepted, { lead: MEMBER, crew: [MEMBER] });
        h.state.failUpdateWhen = (table, payload) => table === 'service_requests' && 'lead_responder_id' in payload;
        resetCutCapture();
        await expect(leaveRequestCrewsOnDemote(ORG, MEMBER)).resolves.toEqual({ leadCleared: [], crewLeft: [REQ] });
        expect(request().lead_responder_id).toBe(MEMBER);
        expect(crew()).toEqual([]);
        expect(capturedCutSignals()).toEqual([{ kind: 'cut', org: ORG, ids: [MEMBER], reason: 'responder_removed' }]);
    });

    it('a member on no open request: nothing written, nothing signalled; no org is refused', async () => {
        seed(S.Accepted, { lead: THIRD, crew: [THIRD] });
        resetCutCapture();
        await expect(leaveRequestCrewsOnDemote(ORG, MEMBER)).resolves.toEqual({ leadCleared: [], crewLeft: [] });
        expect(request().lead_responder_id).toBe(THIRD);
        expect(crew()).toEqual([THIRD]);
        expect(h.broadcasts).toEqual([]);
        expect(capturedCutSignals()).toEqual([]);
        await expect(leaveRequestCrewsOnDemote('', MEMBER)).rejects.toThrow('leaveRequestCrewsOnDemote: organizationId is required');
    });
});

// -----------------------------------------------------------------------------
// A responder's own acts: request:leave_crew and request:crew_note
// -----------------------------------------------------------------------------
describe("a responder's own acts", () => {
    const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth-uid', slug: 'org' };
    const LEAVE = 'request:leave_crew';
    const NOTE = 'request:crew_note';
    const CLOSED = 'This request is closed.';
    /** Who holds request:dispatch, as the holder walk reads it (in pieces: this double embeds no filter). */
    const seedRoles = () => {
        const DISPATCH = 990;
        h.state.rows.permissions = [{ id: DISPATCH, name: 'request:dispatch' }];
        h.state.rows.roles = [SYSTEM_ROLES.dispatcher.id, SYSTEM_ROLES.client.id, SYSTEM_ROLES.member.id].map(id => ({ id, organization_id: ORG }));
        // The Client role holds it too (a drifted grant): the audience leaves it out by role id.
        for (const role_id of [SYSTEM_ROLES.dispatcher.id, SYSTEM_ROLES.client.id]) h.state.rows.role_permissions.push({ id: 9000 + role_id, role_id, permission_id: DISPATCH });
    };
    const as = (id: number, permissions: string[], roleId = 2) => {
        h.ctx = { ...TENANT };
        h.user = { auth_user_id: 'member-auth', organizationId: ORG, discordId: '123456789', tokensValidFrom: null, id, roleId, role: 'Member', permissions };
        h.decoded = { userId: id };
    };
    async function dispatch(action: string, payload: Record<string, unknown>) {
        const services = await import('../api/services');
        const res: Record<string, unknown> & { statusCode: number; body: unknown } = { statusCode: 0, body: undefined };
        res.status = (c: number) => { res.statusCode = c; return res; };
        res.json = (b: unknown) => { res.body = b; return res; };
        res.setHeader = () => res;
        res.getHeader = () => undefined;
        await services.default({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
        return res;
    }
    const emptyNotices = () => h.notifies.filter(n => n.type === 'crew_empty');
    const log = () => h.state.rows.status_history ?? [];
    const crossing = (status: string) => () => { request().status = status; };
    const seatOf = (userId: number) => (h.state.rows.request_responders ?? []).find(r => r.request_id === REQ && r.user_id === userId);

    describe('leaving the crew', () => {
        beforeEach(() => { seed(S.InProgress, { lead: MEMBER, crew: [MEMBER, THIRD] }); seedRoles(); resetCutCapture(); });

        it('takes the caller off, clears the lead they held, cuts the net and signals; the status stays and nobody is told', async () => {
            await leaveRequestCrew(REQ, MEMBER, ORG);
            expect(crew()).toEqual([THIRD]);
            expect(request()).toMatchObject({ lead_responder_id: null, status: S.InProgress });
            expect(capturedCutSignals()).toEqual([{ kind: 'cut', org: ORG, ids: [MEMBER], reason: 'responder_removed' }]);
            expect(events('responder_change').map(b => b.payload)).toEqual([{ requestId: REQ, userId: MEMBER, action: 'unassigned' }]);
            expect(events('request_update').map(b => b.payload)).toEqual([{ requestId: REQ }]);
            expect(h.notifies).toEqual([]);
            expect(log()).toEqual([]);
        });

        it("leaves another member's lead standing", async () => {
            await leaveRequestCrew(REQ, THIRD, ORG);
            expect(crew()).toEqual([MEMBER]);
            expect(request().lead_responder_id).toBe(MEMBER);
        });

        it.each([
            ['somebody not on the crew', REQ, PILOT],
            ["another org's request", FOREIGN_REQ, MEMBER],
            ['a request that is not there', 'SR-NOWHERE', MEMBER],
        ])('refuses %s in the same words, with an audit, and changes nothing', async (_what, requestId, userId) => {
            const err = await leaveRequestCrew(requestId, userId, ORG).then(() => null, (e: unknown) => e);
            expect(err).toBeInstanceOf(SecurityDenial);
            expect((err as Error).message).toBe(NOT_ON_CREW_WORDS);
            expect(crew()).toEqual([MEMBER, THIRD]);
            expect(requestSignals()).toEqual([]);
            expect(capturedCutSignals()).toEqual([]);
        });

        it.each([S.Success, S.Cancelled, S.Aborted, S.Refused])('a closed request (%s) keeps its crew and says so', async (status) => {
            request().status = status;
            await expect(leaveRequestCrew(REQ, MEMBER, ORG)).rejects.toThrow(CLOSED);
            expect(crew()).toEqual([MEMBER, THIRD]);
            expect(requestSignals()).toEqual([]);
        });

        it('a request that closes while they leave keeps their seat as it stood, their lead too; whoever read it meanwhile reads it again', async () => {
            Object.assign(seatOf(MEMBER)!, { created_at: '2026-01-02T00:00:00.000Z', element_id: 'el-1', crew_callsign: 'RESCUE 1' });
            h.state.afterCrewDelete = crossing(S.Success);
            await expect(leaveRequestCrew(REQ, MEMBER, ORG)).rejects.toThrow(CLOSED);
            expect(seatOf(MEMBER)).toMatchObject({ created_at: '2026-01-02T00:00:00.000Z', element_id: 'el-1', crew_callsign: 'RESCUE 1' });
            expect(request().lead_responder_id).toBe(MEMBER);
            expect(requestSignals().map((s) => s.event)).toEqual(['request_update']);
            expect(capturedCutSignals()).toEqual([]);
            expect(h.notifies).toEqual([]);
        });

        it('settles their own open ask on it and no other row', async () => {
            seedAsk(MEMBER);
            seedAsk(THIRD);
            seedAsk(MEMBER, OTHER_REQ);
            await leaveRequestCrew(REQ, MEMBER, ORG);
            expect(h.resolves).toEqual([selfResolve(MEMBER)]);
            expect(askRows(MEMBER).map(r => [r.source_id, r.resolved_at !== null])).toEqual([[REQ, true], [OTHER_REQ, false]]);
            expect(openAsk(THIRD)).toHaveLength(1);
        });

        it('the last of the crew: dispatch is told once, generically, never the leaver or a Client', async () => {
            seed(S.Accepted, { lead: MEMBER, crew: [MEMBER] });
            seedRoles();
            await leaveRequestCrew(REQ, MEMBER, ORG);
            expect(crew()).toEqual([]);
            expect(request().status).toBe(S.Accepted);
            expect(emptyNotices()).toEqual([{
                organizationId: ORG, to: { permission: 'request:dispatch' }, excludeUserIds: [MEMBER], kind: 'fyi', category: 'ops_duty',
                source: 'request', sourceId: REQ, type: 'crew_empty', title: 'A request has nobody on it',
                body: 'Its crew has left. Open it to put somebody on.', link: ADDRESS, metadata: { requestId: REQ },
            }]);
            expect(h.state.rows.notifications.map(r => r.user_id)).toEqual([ACTOR]);
        });

        it('a dispatcher who leaves is not told about themselves', async () => {
            seed(S.Accepted, { crew: [ACTOR] });
            seedRoles();
            await leaveRequestCrew(REQ, ACTOR, ORG);
            expect(emptyNotices()).toHaveLength(1);
            expect(h.state.rows.notifications).toEqual([]);
        });

        it.each<[string, () => void]>([
            ['a count that could not be read', () => { h.state.failCountOf = 'request_responders'; }],
            ['somebody who joined meanwhile', () => { h.state.afterCrewDelete = () => { h.state.rows.request_responders.push({ id: 999, request_id: REQ, user_id: THIRD }); }; }],
            ['a lead still named on it', () => { request().lead_responder_id = THIRD; }],
        ])('tells nobody on %s', async (_what, arrange) => {
            seed(S.Accepted, { lead: MEMBER, crew: [MEMBER] });
            seedRoles();
            arrange();
            await leaveRequestCrew(REQ, MEMBER, ORG);
            expect(crew()).not.toContain(MEMBER);
            expect(emptyNotices()).toEqual([]);
        });

        it('a notice or a settle that fails never fails the leave', async () => {
            seed(S.Accepted, { lead: MEMBER, crew: [MEMBER] });
            vi.mocked(spine.resolveNotifications).mockRejectedValueOnce(new Error('spine down'));
            vi.mocked(spine.notify).mockRejectedValueOnce(new Error('spine down'));
            await expect(leaveRequestCrew(REQ, MEMBER, ORG)).resolves.toBeUndefined();
            expect(crew()).toEqual([]);
        });

        it('needs no permission (placed without request:accept), and a member id in the payload takes nobody else off', async () => {
            seed(S.Accepted, { lead: THIRD, crew: [PILOT, THIRD] });
            as(PILOT, ['user:toggle_duty'], PILOT_ROLE);
            const res = await dispatch(LEAVE, { requestId: REQ, memberId: THIRD, userId: THIRD, targetUserId: THIRD });
            expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
            expect(lastCall('leaveRequestCrew')!.args).toEqual([REQ, PILOT, ORG]);
            expect(crew()).toEqual([THIRD]);
            // Taking somebody else off is still the crew permission's.
            expect((await dispatch('request:remove_responder', { requestId: REQ, memberId: THIRD })).statusCode).toBe(403);
            expect(crew()).toEqual([THIRD]);
        });
    });

    describe('an entry on the log', () => {
        beforeEach(() => { seed(S.InProgress, { lead: MEMBER, crew: [MEMBER, THIRD] }); });
        /** Entries of the member's, all this hour's, on `requestId`. */
        const seedEntries = (n: number, requestId = REQ) => {
            for (let i = 0; i < n; i++) log().push({ id: 10_000 + log().length, request_id: requestId, updated_by: THIRD, note: 'x', client_visible: false, updated_at: new Date().toISOString() });
        };

        it('a responder writes at the status it stands at: internal by default, to the client when they say so', async () => {
            await addCrewNote(REQ, ' <b>Two</b> aboard ', THIRD, ORG);
            await addCrewNote(REQ, 'Ten minutes', THIRD, ORG, true);
            await addCrewNote(REQ, 'hmm', THIRD, ORG, 'yes' as unknown as boolean);
            expect(log()).toEqual([
                expect.objectContaining({ request_id: REQ, status: S.InProgress, updated_by: THIRD, note: 'Two aboard', client_visible: false }),
                expect.objectContaining({ note: 'Ten minutes', client_visible: true }),
                expect.objectContaining({ note: 'hmm', client_visible: false }),
            ]);
            expect(events('request_update')).toHaveLength(3);
        });

        it('the lead writes without a responder row', async () => {
            seed(S.Accepted, { lead: PILOT, crew: [] });
            await addCrewNote(REQ, 'On my way', PILOT, ORG);
            expect(log()).toHaveLength(1);
        });

        it.each([
            ['a member not on it', REQ, PILOT],
            ['its own requester, not on the crew', REQ, CLIENT],
            ["another org's request", FOREIGN_REQ, THIRD],
        ])('refuses %s with a denial, and writes nothing', async (_what, requestId, userId) => {
            const err = await addCrewNote(requestId, 'hi', userId, ORG).then(() => null, (e: unknown) => e);
            expect(err).toBeInstanceOf(SecurityDenial);
            expect((err as Error).message).toBe('Only a responder on this request can add to its log.');
            expect(log()).toEqual([]);
        });

        it('refuses a closed request, an empty entry and one past either bound in words; an old hour counts for nothing', async () => {
            await expect(addCrewNote(REQ, '<p></p>', THIRD, ORG)).rejects.toThrow(/needs some text/);
            request().status = S.Success;
            await expect(addCrewNote(REQ, 'late', THIRD, ORG)).rejects.toThrow(CLOSED);
            request().status = S.Accepted;
            seedEntries(CREW_NOTES_PER_REQUEST_MAX);
            await expect(addCrewNote(REQ, 'one more', THIRD, ORG)).rejects.toThrow(CREW_NOTES_FULL_WORDS);
            h.state.rows.status_history = [];
            seedEntries(CREW_NOTES_PER_HOUR_MAX, OTHER_REQ);
            await expect(addCrewNote(REQ, 'one more', THIRD, ORG)).rejects.toThrow(CREW_NOTES_PACE_WORDS);
            for (const r of log()) r.updated_at = '2020-01-01T00:00:00.000Z';
            await addCrewNote(REQ, 'one more', THIRD, ORG);
            expect(log().filter(r => r.note === 'one more')).toHaveLength(1);
        });

        it('a count that could not be read refuses, and nothing is written', async () => {
            h.state.failCountOf = 'status_history';
            await expect(addCrewNote(REQ, 'hi', THIRD, ORG)).rejects.toThrow(CREW_NOTES_UNREAD_WORDS);
            expect(log()).toEqual([]);
        });

        it('reaches the writer as the signed-in member without request:update; request:add_note stays refused to them', async () => {
            as(THIRD, ['request:accept']);
            const res = await dispatch(NOTE, { requestId: REQ, note: 'Landed', toClient: 'yes', userId: MEMBER });
            expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
            expect(lastCall('addCrewNote')!.args).toEqual([REQ, 'Landed', THIRD, ORG, false]);
            expect((await dispatch('request:add_note', { requestId: REQ, note: 'Landed' })).statusCode).toBe(403);
            expect(lastCall('addRequestNote')).toBeUndefined();
        });
    });

    it.each([[LEAVE, 'leaveRequestCrew'], [NOTE, 'addCrewNote']])('%s is refused to a Client by role id, on a crew or not', async (action, fn) => {
        seed(S.Accepted, { lead: MEMBER, crew: [MEMBER] });
        const dbm = await import('../lib/db.js');
        vi.mocked(dbm.isClientCaller).mockImplementation(async (_o: unknown, u: unknown) => (u as { roleId?: number } | null)?.roleId === SYSTEM_ROLES.client.id);
        try {
            as(MEMBER, ['request:create', 'request:accept', 'request:update'], SYSTEM_ROLES.client.id);
            const res = await dispatch(action, { requestId: REQ, note: 'hi' });
            expect(res.statusCode).toBe(403);
            expect(res.body).toEqual({ message: 'This area is not available to clients.' });
            expect(lastCall(fn)).toBeUndefined();
            expect(crew()).toEqual([MEMBER]);
        } finally {
            vi.mocked(dbm.isClientCaller).mockImplementation(async () => false);
        }
    });
});
