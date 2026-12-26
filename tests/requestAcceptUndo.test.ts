import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The Operations sweep: an Accept that loses the status race has written nothing to take back.
// Of two members claiming together, the one whose status write met the other's Accept was told "Cannot move a request
// from Accepted to Accepted" while their responder row stayed (so the bot's look said "Claimed."). The first fix took the
// loser's row back after the refusal, and that undo then deleted a row a dispatcher had KEPT for the same member (an add,
// a dispatch or an Assign lead landing in the gap saw the row already there and wrote nothing): the request read Accepted
// with that member as lead and nobody on it. acceptRequest now lands its compare-and-set first and writes the responder
// row only after it, so a loser writes nothing and never deletes anything.
//
// The harness: request_responders carries its unique key on (request_id, user_id) (an insert of a duplicate errors, an
// upsert with ignoreDuplicates is a no-op), and the status write and the acceptance stamp each run an ASYNC hook first,
// so a real concurrent writer (another member's acceptRequest, a dispatcher's addResponderToRequest or dispatchMembers)
// runs in the gap.
// =============================================================================

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        // Runs as a status write reaches service_requests: another writer landing between its read and its write.
        onStatusWrite: null as (() => Promise<void> | void) | null,
        // Runs as the acceptance stamp goes in: another writer landing after the move (and its responder row).
        onStamp: null as (() => Promise<void> | void) | null,
        failStatusWrite: false,
        // The next this-many request_responders upserts fail; `onResponderUpsertFail` runs (awaited) as one does (a writer in
        // the gap). `commitThenFail`: the failing upsert writes its row first (the row committed, its answer lost).
        failResponderUpserts: 0,
        onResponderUpsertFail: null as (() => Promise<void> | void) | null,
        // A check under these words throws this raw error (a PostgREST error reaching the stood path), never our own words.
        rawErrorFor: null as { message: string; error: Error } | null,
        commitThenFail: false,
        // The next this-many request_responders reads fail.
        failCrewReads: 0,
        // Runs (awaited, once) before the next request_responders insert or upsert that does not fail is applied: a writer
        // held after its reads and before its row, while the test lets another writer run to its end.
        beforeCrewWrite: null as (() => Promise<void> | void) | null,
        // The org's system Client role cannot be placed (getSystemRoles answers no Client slot).
        clientUnplaced: false,
    };
    const push = (table: string, row: Record<string, unknown>) => { (state.rows[table] = state.rows[table] || []).push(row); };
    const takeCrewHold = (table: string) => {
        const hold = table === 'request_responders' ? state.beforeCrewWrite : null;
        if (hold) state.beforeCrewWrite = null;
        return hold;
    };
    const dup = (table: string, row: Record<string, unknown>) => table === 'request_responders'
        && (state.rows[table] || []).some((r) => r.request_id === row.request_id && r.user_id === row.user_id);
    const runHook = async (key: 'onStatusWrite' | 'onStamp') => {
        const other = state[key];
        state[key] = null;
        if (other) await other();
    };

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        const inPreds: Array<[string, unknown[]]> = [];
        let verb: 'select' | 'update' | 'delete' | null = null;
        let payload: Record<string, unknown> = {};
        let insertError: { code: string } | null = null;
        let pendingHook: (() => Promise<void> | void) | null = null;
        let wrote = false;
        const matched = () => (state.rows[table] || []).filter((r) => preds.every(([col, val]) => (val === null ? r[col] == null : String(r[col]) === String(val)))
            && inPreds.every(([col, vals]) => vals.some((v) => String(r[col]) === String(v))));
        const settle = async () => {
            if (pendingHook) { const p = pendingHook; pendingHook = null; await p(); }
            if (insertError) return { data: null, error: insertError };
            if (verb === 'select' && !wrote && table === 'request_responders' && state.failCrewReads > 0) {
                state.failCrewReads -= 1;
                return { data: null, error: { code: 'XX000' } };
            }
            if (verb === 'update' && table === 'service_requests' && 'status' in payload) {
                if (state.failStatusWrite) return { data: null, error: { code: 'XX000' } };
                await runHook('onStatusWrite');
            }
            if (verb === 'update' && table === 'service_requests' && 'accepted_at' in payload) await runHook('onStamp');
            const rows = matched();
            if (verb === 'update') for (const r of rows) Object.assign(r, payload);
            if (verb === 'delete') state.rows[table] = (state.rows[table] || []).filter((r) => !rows.includes(r));
            // A snapshot, as PostgREST answers: a caller holding a row it read never sees a later write through it.
            return { data: verb === 'select' || verb === 'update' ? rows.map((r) => ({ ...r })) : null, error: null };
        };
        const one = async () => { const s = await settle(); return { data: (s.data as unknown[] | null)?.[0] ?? null, error: s.error }; };
        const builder: Record<string, unknown> = {
            select: () => { verb = verb ?? 'select'; return builder; },
            update: (p: Record<string, unknown>) => { verb = 'update'; payload = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            insert: (row: Record<string, unknown> | Array<Record<string, unknown>>) => {
                verb = 'select';
                wrote = true;
                const apply = () => {
                    for (const r of Array.isArray(row) ? row : [row]) {
                        if (dup(table, r)) { insertError = { code: '23505' }; break; }
                        push(table, r);
                    }
                };
                const hold = takeCrewHold(table);
                if (hold) pendingHook = async () => { await hold(); apply(); };
                else apply();
                return builder;
            },
            upsert: (row: Record<string, unknown>) => {
                verb = 'select';
                wrote = true;
                if (table === 'request_responders' && state.failResponderUpserts > 0) {
                    state.failResponderUpserts -= 1;
                    pendingHook = state.onResponderUpsertFail;
                    state.onResponderUpsertFail = null;
                    if (state.commitThenFail && !dup(table, row)) (state.rows[table] = state.rows[table] || []).push(row);
                    insertError = { code: 'XX000' };
                    return builder;
                }
                const hold = takeCrewHold(table);
                if (hold) pendingHook = async () => { await hold(); if (!dup(table, row)) push(table, row); };
                else if (!dup(table, row)) push(table, row);
                return builder;
            },
            eq: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            is: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            in: (col: string, vals: unknown[]) => { inPreds.push([col, vals]); return builder; },
            order: () => builder,
            limit: () => builder,
            single: one,
            maybeSingle: one,
            then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
                settle().then((s) => ({ data: s.data, error: s.error, count: matched().length })).then(res, rej),
        };
        return builder;
    }
    return { state, supabase: { from: (t: string) => makeBuilder(t) } };
});

vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => {
        if (!error) return;
        if (h.state.rawErrorFor?.message === message) throw h.state.rawErrorFor.error;
        throw new Error(message);
    },
    broadcastToOrg: vi.fn(),
    // Add responder and Dispatch refuse a member on the system Client role: placed, held by nobody seeded.
    getSystemRoles: async () => (h.state.clientUnplaced ? {} : { client: { id: CLIENT_ROLE_ID, name: 'Client' } }),
}));
vi.mock('../lib/db/notifications.js', () => ({
    createNotification: vi.fn().mockResolvedValue(undefined),
    notify: vi.fn().mockResolvedValue({ recipientIds: [], notificationIds: [] }),
    resolveNotifications: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/users.js', () => ({ adminAdjustUserReputation: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/duty.js', () => ({ getDutyReading: vi.fn().mockResolvedValue({ mode: 'availability', onDutyCount: 1 }) }));

const { adminAcceptAndAssignRequest, setLeadResponder, acceptRequest, addResponderToRequest, dispatchMembers, joinRequest, memberHoldsOpenRequest, updateRequestStatus, REQUEST_GONE_WORDS, RequestMoveStood } = await import('../lib/db/requests');
const notifications = await import('../lib/db/notifications.js');
const common = await import('../lib/db/common.js');

const ORG = 'org-1';
const REQ = 'req-1';
const M = 8;          // the member pressing Accept
const OTHER = 7;      // another member, or the dispatcher
const THIRD = 9;      // a member a dispatch names first
const CLIENT_ROLE_ID = 1;
const CLIENT_MEMBER = 11; // a member on the system Client role (seeded only where a test says so)
const responders = () => (h.state.rows.request_responders ?? []).map((r) => r.user_id);
const req = () => h.state.rows.service_requests[0];

beforeEach(() => {
    h.state.rows = {
        service_requests: [{ id: REQ, organization_id: ORG, status: 'Triaged', lead_responder_id: null }],
        users: [{ id: OTHER, organization_id: ORG }, { id: M, organization_id: ORG }, { id: THIRD, organization_id: ORG }],
        request_responders: [],
        notifications: [],
    };
    h.state.onStatusWrite = null;
    h.state.onStamp = null;
    h.state.failStatusWrite = false;
    h.state.failResponderUpserts = 0;
    h.state.rawErrorFor = null;
    h.state.onResponderUpsertFail = null;
    h.state.commitThenFail = false;
    h.state.failCrewReads = 0;
    h.state.beforeCrewWrite = null;
    h.state.clientUnplaced = false;
    vi.mocked(notifications.createNotification).mockClear();
    vi.mocked(notifications.resolveNotifications).mockClear();
    vi.mocked(common.broadcastToOrg).mockClear();
});

/** A writer held before its row (beforeCrewWrite): `atGate` once it is there, `open` to let it write and go on. */
function crewGate() {
    let open!: () => void;
    let reached!: () => void;
    const opened = new Promise<void>((r) => { open = r; });
    const atGate = new Promise<void>((r) => { reached = r; });
    return { open, atGate, hold: async () => { reached(); await opened; } };
}
/** The crew ask a dispatcher wrote to this member (askResponder's row), open. */
const ask = (userId: number, id: number) => ({
    id, organization_id: ORG, user_id: userId, kind: 'action', source: 'request', source_id: REQ, type: 'crew_ask', resolved_at: null, metadata: { askedBy: OTHER },
});
const told = () => vi.mocked(notifications.createNotification).mock.calls.length;

describe('an Accept that loses the status race writes nothing', () => {
    it("the other member's Accept lands between this one's status read and its write: refused in Accept's words, no row", async () => {
        h.state.onStatusWrite = async () => { await acceptRequest(REQ, OTHER, OTHER, ORG); };
        await expect(acceptRequest(REQ, M, M, ORG)).rejects.toThrow('Someone has already taken this request.');
        expect(responders()).toEqual([OTHER]);
        expect(req().lead_responder_id).toBe(OTHER);
        await expect(memberHoldsOpenRequest(ORG, REQ, M)).resolves.toBe(false);
        await expect(memberHoldsOpenRequest(ORG, REQ, OTHER)).resolves.toBe(true);
    });

    it('a status write that fails writes no row and says it failed', async () => {
        h.state.failStatusWrite = true;
        await expect(acceptRequest(REQ, M, M, ORG)).rejects.toThrow('Failed to update request status');
        expect(responders()).toEqual([]);
        expect(req().status).toBe('Triaged');
    });

    it('an Accept that lands keeps its row and takes the lead (vacuity)', async () => {
        await acceptRequest(REQ, M, M, ORG);
        expect(responders()).toEqual([M]);
        expect(req().status).toBe('Accepted');
        expect(req().lead_responder_id).toBe(M);
    });
});

describe('a losing Accept never removes the row a dispatcher kept for the same member', () => {
    it('the dispatcher adds the member (add_responder) in the gap: the add lands, and the member stays on as lead', async () => {
        let added: unknown;
        h.state.onStatusWrite = async () => { added = await addResponderToRequest(REQ, M, OTHER, ORG); };
        await expect(acceptRequest(REQ, M, M, ORG)).rejects.toThrow('Someone has already taken this request.');
        expect(added).toEqual({ moved: true });
        expect(req().status).toBe('Accepted');
        expect(req().lead_responder_id).toBe(M);
        expect(responders()).toEqual([M]);
        await expect(memberHoldsOpenRequest(ORG, REQ, M)).resolves.toBe(true);
    });

    it('the dispatcher dispatches [member] in the gap: the member stays on as lead', async () => {
        h.state.onStatusWrite = async () => { await dispatchMembers(REQ, [M], OTHER, ORG); };
        await expect(acceptRequest(REQ, M, M, ORG)).rejects.toThrow('Someone has already taken this request.');
        expect(req().status).toBe('Accepted');
        expect(req().lead_responder_id).toBe(M);
        expect(responders()).toEqual([M]);
        await expect(memberHoldsOpenRequest(ORG, REQ, M)).resolves.toBe(true);
    });

    it('the dispatcher dispatches a crew naming someone else first: the member stays on the crew', async () => {
        h.state.onStatusWrite = async () => { await dispatchMembers(REQ, [THIRD, M], OTHER, ORG); };
        await expect(acceptRequest(REQ, M, M, ORG)).rejects.toThrow('Someone has already taken this request.');
        expect(req().status).toBe('Accepted');
        expect([...responders()].sort()).toEqual([M, THIRD]);
        await expect(memberHoldsOpenRequest(ORG, REQ, M)).resolves.toBe(true);
    });

    it("the dispatcher adds the member as this Accept stamps its pickup: one row, and the Accept lands", async () => {
        let added: unknown;
        h.state.onStamp = async () => { added = await addResponderToRequest(REQ, M, OTHER, ORG); };
        await acceptRequest(REQ, M, M, ORG);
        expect(added).toEqual({ moved: false });
        expect(responders()).toEqual([M]);
        expect(req().status).toBe('Accepted');
        expect(req().lead_responder_id).toBe(M);
    });
});

describe('the other writers beside a landed Accept', () => {
    it("a responder added as another writer's Accept lands: the crew stands, and the add claims no move of its own", async () => {
        h.state.onStatusWrite = () => { req().status = 'Accepted'; };
        await expect(addResponderToRequest(REQ, M, OTHER, ORG)).resolves.toEqual({ moved: false });
        expect(responders()).toEqual([M]);
        expect(req().status).toBe('Accepted');
    });

    it('a request deleted between the status read and the write is said gone, never refused in the ladder’s words', async () => {
        h.state.onStatusWrite = () => { h.state.rows.service_requests = []; };
        await expect(updateRequestStatus(REQ, 'Accepted', M, undefined, undefined, undefined, ORG)).rejects.toThrow(REQUEST_GONE_WORDS);
        expect(REQUEST_GONE_WORDS).toBe('This request no longer exists.');
    });
});

describe('An Accept whose responder row fails puts its move back', () => {
    it('the row fails: the request is back where it was, nobody told, no stamp, and the same press lands on the retry', async () => {
        Object.assign(req(), { client_id: 3, queued_reason: 'no_one_on_duty' });
        h.state.failResponderUpserts = 1;
        await expect(acceptRequest(REQ, M, M, ORG)).rejects.toThrow('Failed to accept request');
        expect(req().status).toBe('Triaged');
        expect(req().queued_reason).toBe('no_one_on_duty');
        expect(req().accepted_at).toBeUndefined();
        expect(req().triaged_at).toBeUndefined();
        expect(req().lead_responder_id).toBeNull();
        expect(responders()).toEqual([]);
        expect(h.state.rows.status_history ?? []).toEqual([]);
        expect(notifications.createNotification).not.toHaveBeenCalled();
        // The id-only signal and nothing more, so a view that read the move in the gap reads it back.
        expect(common.broadcastToOrg).toHaveBeenCalledWith(ORG, 'request_update', { requestId: REQ });
        expect(vi.mocked(common.broadcastToOrg).mock.calls.every(([, , payload]) => !('status' in (payload as object)))).toBe(true);
        await expect(memberHoldsOpenRequest(ORG, REQ, M)).resolves.toBe(false);

        await acceptRequest(REQ, M, M, ORG);
        expect(req().status).toBe('Accepted');
        expect(req().queued_reason).toBeNull();
        expect(responders()).toEqual([M]);
        expect(req().lead_responder_id).toBe(M);
        await expect(memberHoldsOpenRequest(ORG, REQ, M)).resolves.toBe(true);
    });

    it('a dispatcher places a crew as the row fails: the move stands with the crew on it', async () => {
        h.state.failResponderUpserts = 1;
        h.state.onResponderUpsertFail = () => { h.state.rows.request_responders.push({ request_id: REQ, user_id: THIRD }); };
        await expect(acceptRequest(REQ, M, M, ORG)).rejects.toThrow('Someone has already taken this request.');
        expect(req().status).toBe('Accepted');
        expect(responders()).toEqual([THIRD]);
    });

    // A move that stands is a landed move, whatever the row came to.
    it("a dispatcher's add lands in the gap as the row fails: the move is stamped, recorded and told, and the press is refused as taken but marked as a move", async () => {
        Object.assign(req(), { client_id: 3, queued_reason: 'no_one_on_duty' });
        let added: unknown;
        h.state.failResponderUpserts = 1;
        h.state.onResponderUpsertFail = async () => { added = await addResponderToRequest(REQ, THIRD, OTHER, ORG); };
        const err = await acceptRequest(REQ, M, M, ORG).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RequestMoveStood);
        expect((err as Error).message).toBe('Someone has already taken this request.');
        expect((err as { requestMoved?: unknown }).requestMoved).toBe(true);
        expect(added).toEqual({ moved: false });
        expect(req().status).toBe('Accepted');
        expect(responders()).toEqual([THIRD]);
        expect(req().queued_reason).toBeNull();
        expect(typeof req().accepted_at).toBe('string');
        expect(typeof req().triaged_at).toBe('string');
        expect(h.state.rows.status_history).toEqual([expect.objectContaining({ request_id: REQ, status: 'Accepted', updated_by: M, client_visible: true })]);
        expect(notifications.createNotification).toHaveBeenCalledTimes(1);
        expect(vi.mocked(notifications.createNotification).mock.calls[0][1]).toBe(3);
        expect(req().lead_responder_id).not.toBe(M);
    });

    it('the row is written but its answer is lost: the Accept lands (stamped, recorded, told, the lead claimed), so the press is never refused as taken', async () => {
        Object.assign(req(), { client_id: 3 });
        h.state.commitThenFail = true;
        h.state.failResponderUpserts = 1;
        await expect(acceptRequest(REQ, M, M, ORG)).resolves.toBeUndefined();
        expect(req().status).toBe('Accepted');
        expect(responders()).toEqual([M]);
        expect(req().lead_responder_id).toBe(M);
        expect(typeof req().accepted_at).toBe('string');
        expect(h.state.rows.status_history).toHaveLength(1);
        expect(notifications.createNotification).toHaveBeenCalledTimes(1);
        await expect(memberHoldsOpenRequest(ORG, REQ, M)).resolves.toBe(true);
    });

    // The move stood unread, so the client was told "accepted"; a crew that now reads without the member takes the row once
    // more, never Accepted with nobody on it, the needs-triage row resolved and the retry refused as taken.
    it('the row fails and the crew cannot be read: the move stands and is told, and the row is written once more, so the Accept lands', async () => {
        Object.assign(req(), { client_id: 3 });
        h.state.failResponderUpserts = 1;
        h.state.failCrewReads = 1;
        await expect(acceptRequest(REQ, M, M, ORG)).resolves.toBeUndefined();
        expect(req().status).toBe('Accepted');
        expect(responders()).toEqual([M]);
        expect(req().lead_responder_id).toBe(M);
        expect(typeof req().accepted_at).toBe('string');
        expect(h.state.rows.status_history).toHaveLength(1);
        expect(told()).toBe(1);
        await expect(memberHoldsOpenRequest(ORG, REQ, M)).resolves.toBe(true);
    });

    it('the row fails and the crew cannot be read twice: the press says the row failed, marked as a move, and nothing is written blind', async () => {
        Object.assign(req(), { client_id: 3 });
        h.state.failResponderUpserts = 1;
        h.state.failCrewReads = 2;
        const err = await acceptRequest(REQ, M, M, ORG).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RequestMoveStood);
        expect((err as Error).message).toBe('Failed to accept request');
        expect((err as { crewSeen?: unknown }).crewSeen).toBe(false);
        expect(req().status).toBe('Accepted');
        expect(responders()).toEqual([]);
        expect(told()).toBe(1);
        expect(req().lead_responder_id).toBeNull();
    });

    it('the row fails, the crew cannot be read, and the row fails once more: the press says the row failed, marked as a move', async () => {
        Object.assign(req(), { client_id: 3 });
        h.state.failResponderUpserts = 2;
        h.state.failCrewReads = 1;
        const err = await acceptRequest(REQ, M, M, ORG).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RequestMoveStood);
        expect((err as Error).message).toBe('Failed to accept request');
        expect(responders()).toEqual([]);
        expect(req().lead_responder_id).toBeNull();
    });

    it('another writer moves the request on as the row fails: their move is never undone', async () => {
        h.state.failResponderUpserts = 1;
        h.state.onResponderUpsertFail = () => { Object.assign(req(), { status: 'In-Progress', updated_at: 'their-stamp' }); };
        await expect(acceptRequest(REQ, M, M, ORG)).rejects.toThrow('Failed to accept request');
        expect(req().status).toBe('In-Progress');
    });
});

// =============================================================================
// Verify2 (review-1121): the Accept race. Write first, read second on both sides: a put-back that lands re-reads the crew
// and moves the request forward again when someone stands on it, and a crew writer (add, dispatch, a join onto a taken
// request) decides its move on a status read taken after its row. Whichever comes second sees the other.
// =============================================================================

describe('A crew placed between the put-back\'s crew read and its write', () => {
    it("add_responder: the put-back lands over the dispatcher's crew and the request moves forward again, told once, the press refused as taken but marked as a move", async () => {
        Object.assign(req(), { client_id: 3, queued_reason: 'no_one_on_duty' });
        let added: unknown;
        h.state.failResponderUpserts = 1;
        // As M's row fails, arm the NEXT status write: the put-back, which runs after its first crew read saw nobody. The add
        // reads Accepted (the move not yet put back), writes its row and claims no move of its own.
        h.state.onResponderUpsertFail = () => {
            h.state.onStatusWrite = async () => { added = await addResponderToRequest(REQ, THIRD, OTHER, ORG); };
        };
        const err = await acceptRequest(REQ, M, M, ORG).catch((e: unknown) => e);
        expect(added).toEqual({ moved: false });
        expect(req().status).toBe('Accepted');
        expect(responders()).toEqual([THIRD]);
        expect(req().lead_responder_id).toBe(THIRD);
        expect(req().queued_reason).toBeNull();
        expect(typeof req().accepted_at).toBe('string');
        expect(h.state.rows.status_history).toEqual([expect.objectContaining({ status: 'Accepted', client_visible: true })]);
        expect(told()).toBe(1);
        expect(vi.mocked(notifications.createNotification).mock.calls[0][1]).toBe(3);
        expect(err).toBeInstanceOf(RequestMoveStood);
        expect((err as Error).message).toBe('Someone has already taken this request.');
        expect((err as { requestMoved?: unknown }).requestMoved).toBe(true);
    });

    it('dispatch_members: the same, so the needs-triage row the dispatch resolves is on a request that left triage', async () => {
        Object.assign(req(), { client_id: 3 });
        let dispatched: unknown = 'not-run';
        h.state.failResponderUpserts = 1;
        h.state.onResponderUpsertFail = () => {
            h.state.onStatusWrite = async () => { dispatched = await dispatchMembers(REQ, [THIRD], OTHER, ORG); };
        };
        const err = await acceptRequest(REQ, M, M, ORG).catch((e: unknown) => e);
        expect(dispatched).toBeUndefined();
        expect(req().status).toBe('Accepted');
        expect(responders()).toEqual([THIRD]);
        expect(req().lead_responder_id).toBe(THIRD);
        expect(told()).toBe(1);
        expect((err as { requestMoved?: unknown }).requestMoved).toBe(true);
    });

    it('add_responder: the add read Accepted before the put-back and writes its row after the put-back read nobody: the add moves the request itself', async () => {
        Object.assign(req(), { client_id: 3 });
        const gate = crewGate();
        let added: Promise<unknown> = Promise.resolve('not-run');
        h.state.failResponderUpserts = 1;
        h.state.onResponderUpsertFail = async () => {
            h.state.beforeCrewWrite = gate.hold;
            added = addResponderToRequest(REQ, THIRD, OTHER, ORG);
            await gate.atGate;
        };
        const err = await acceptRequest(REQ, M, M, ORG).catch((e: unknown) => e);
        expect(err).not.toBeInstanceOf(RequestMoveStood);
        expect((err as Error).message).toBe('Failed to accept request');
        expect(req().status).toBe('Triaged');
        expect(told()).toBe(0);
        gate.open();
        await expect(added).resolves.toEqual({ moved: true });
        expect(req().status).toBe('Accepted');
        expect(responders()).toEqual([THIRD]);
        expect(req().lead_responder_id).toBe(THIRD);
        expect(h.state.rows.status_history).toEqual([expect.objectContaining({ status: 'Accepted', updated_by: OTHER })]);
        expect(told()).toBe(1);
    });

    it('dispatch_members: the dispatch read Accepted before the put-back and writes its crew after the put-back read nobody: the dispatch moves the request itself', async () => {
        Object.assign(req(), { client_id: 3 });
        const gate = crewGate();
        let dispatched: Promise<unknown> = Promise.resolve('not-run');
        h.state.failResponderUpserts = 1;
        h.state.onResponderUpsertFail = async () => {
            h.state.beforeCrewWrite = gate.hold;
            dispatched = dispatchMembers(REQ, [THIRD], OTHER, ORG);
            await gate.atGate;
        };
        await expect(acceptRequest(REQ, M, M, ORG)).rejects.toThrow('Failed to accept request');
        expect(req().status).toBe('Triaged');
        gate.open();
        await dispatched;
        expect(req().status).toBe('Accepted');
        expect(responders()).toEqual([THIRD]);
        expect(h.state.rows.status_history).toEqual([expect.objectContaining({ status: 'Accepted', updated_by: OTHER })]);
        expect(told()).toBe(1);
    });

    it('an asked member joins what read as taken, and writes the row after the put-back read nobody: the join accepts it', async () => {
        Object.assign(req(), { client_id: 3 });
        h.state.rows.notifications.push(ask(THIRD, 52));
        const gate = crewGate();
        let joined: Promise<unknown> = Promise.resolve('not-run');
        h.state.failResponderUpserts = 1;
        h.state.onResponderUpsertFail = async () => {
            h.state.beforeCrewWrite = gate.hold;
            joined = joinRequest(REQ, THIRD, ORG);
            await gate.atGate;
        };
        await expect(acceptRequest(REQ, M, M, ORG)).rejects.toThrow('Failed to accept request');
        expect(req().status).toBe('Triaged');
        gate.open();
        await expect(joined).resolves.toEqual({ moved: true });
        expect(req().status).toBe('Accepted');
        expect(responders()).toEqual([THIRD]);
        expect(req().lead_responder_id).toBe(THIRD);
        expect(told()).toBe(1);
    });
});

describe('Two asked members answer the ask at once', () => {
    it("the second join is not refused as taken: both are on the crew, the move is the first one's, the client told once", async () => {
        Object.assign(req(), { client_id: 3 });
        h.state.rows.notifications.push(ask(M, 51), ask(THIRD, 52));
        let firstJoin: unknown;
        h.state.onStatusWrite = async () => { firstJoin = await joinRequest(REQ, THIRD, ORG); };
        await expect(joinRequest(REQ, M, ORG)).resolves.toEqual({ moved: false });
        expect(firstJoin).toEqual({ moved: true });
        expect(req().status).toBe('Accepted');
        expect([...responders()].sort()).toEqual([M, THIRD]);
        expect(req().lead_responder_id).toBe(THIRD);
        expect(told()).toBe(1);
        // Each member's own ask resolves, by them.
        const resolvedFor = vi.mocked(notifications.resolveNotifications).mock.calls.map(([a]) => (a as { userId?: number }).userId);
        expect(resolvedFor.sort()).toEqual([M, THIRD]);
    });

    it("the join's own move stood on a crew a dispatcher placed as its row failed: the member joins that crew and the move is reported as theirs", async () => {
        Object.assign(req(), { client_id: 3 });
        h.state.rows.notifications.push(ask(M, 51));
        h.state.failResponderUpserts = 1;
        h.state.onResponderUpsertFail = async () => { await addResponderToRequest(REQ, THIRD, OTHER, ORG); };
        await expect(joinRequest(REQ, M, ORG)).resolves.toEqual({ moved: true });
        expect(req().status).toBe('Accepted');
        expect([...responders()].sort()).toEqual([M, THIRD]);
        expect(told()).toBe(1);
    });

    it("a join whose move stood and whose join then fails keeps the move's mark, so the action layer still resolves the filed work", async () => {
        h.state.rows.notifications.push(ask(M, 51));
        h.state.failResponderUpserts = 2;
        h.state.onResponderUpsertFail = async () => { h.state.rows.request_responders.push({ request_id: REQ, user_id: THIRD }); };
        const err = await joinRequest(REQ, M, ORG).catch((e: unknown) => e);
        expect((err as { requestMoved?: unknown }).requestMoved).toBe(true);
        expect((err as Error).message).toBe('Failed to join the crew');
        expect(req().status).toBe('Accepted');
        expect(responders()).toEqual([THIRD]);
    });
});

describe('A dispatch that drops the presser mid-Accept', () => {
    it("the dispatch replaces the crew between the press's row and its lead claim: the presser does not keep the lead of a crew they are not on", async () => {
        const gate = crewGate();
        let dispatched: Promise<unknown> = Promise.resolve('not-run');
        // As the Accept stamps its pickup (its row written, its lead not yet claimed), the dispatch reads the crew {M}, drops
        // M, finds no lead to clear, and is held before it writes THIRD; the press then claims the vacant lead.
        h.state.onStamp = async () => {
            h.state.beforeCrewWrite = gate.hold;
            dispatched = dispatchMembers(REQ, [THIRD], OTHER, ORG);
            await gate.atGate;
        };
        await expect(acceptRequest(REQ, M, M, ORG)).resolves.toBeUndefined();
        expect(req().lead_responder_id).toBeNull();
        gate.open();
        await dispatched;
        expect(responders()).toEqual([THIRD]);
        expect(req().lead_responder_id).toBe(THIRD);
        expect(req().status).toBe('Accepted');
        // No "assigned" signal for a member the dispatch already took off.
        const assigned = vi.mocked(common.broadcastToOrg).mock.calls.filter(([, ev, p]) => ev === 'responder_change'
            && (p as { userId?: number }).userId === M && (p as { action?: string }).action === 'assigned');
        expect(assigned).toEqual([]);
    });

    it('a lead named since the claim stands: the take-back is a compare-and-set on the presser', async () => {
        const gate = crewGate();
        let dispatched: Promise<unknown> = Promise.resolve('not-run');
        h.state.onStamp = async () => {
            h.state.beforeCrewWrite = gate.hold;
            dispatched = dispatchMembers(REQ, [THIRD], OTHER, ORG);
            await gate.atGate;
            // Another writer names THIRD as lead before the press claims: the press claims nothing, and takes nothing back.
            req().lead_responder_id = THIRD;
        };
        await acceptRequest(REQ, M, M, ORG);
        expect(req().lead_responder_id).toBe(THIRD);
        gate.open();
        await dispatched;
        expect(req().lead_responder_id).toBe(THIRD);
    });
});

// A join whose own move stood and whose join then fails with a PostgREST error says our words, never the database's.
describe("a stood join's failure says only our own words", () => {
    it('a PostgREST error on the join answers "Failed to join the crew" with the mark, the original kept as the cause', async () => {
        h.state.rows.notifications.push(ask(M, 51));
        h.state.failResponderUpserts = 2;
        h.state.onResponderUpsertFail = async () => { h.state.rows.request_responders.push({ request_id: REQ, user_id: THIRD }); };
        const pg = Object.assign(new Error('duplicate key value violates unique constraint "zq7_request_responders_pkey"'), { code: '23505', details: 'Key (request_id)=(x) already exists.', hint: null });
        h.state.rawErrorFor = { message: 'Failed to join the crew', error: pg };
        const err = await joinRequest(REQ, M, ORG).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RequestMoveStood);
        expect([(err as Error).message, (err as { requestMoved?: unknown }).requestMoved, (err as Error).cause]).toEqual(['Failed to join the crew', true, pg]);
        expect(String((err as Error).message)).not.toContain('zq7');
    });

    it('one of our own refusals keeps its words', async () => {
        h.state.rows.notifications.push(ask(M, 51));
        h.state.failResponderUpserts = 2;
        h.state.onResponderUpsertFail = async () => { h.state.rows.request_responders.push({ request_id: REQ, user_id: THIRD }); };
        h.state.rawErrorFor = { message: 'Failed to join the crew', error: new Error('The crew is full.') };
        const err = await joinRequest(REQ, M, ORG).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RequestMoveStood);
        expect((err as Error).message).toBe('The crew is full.');
    });
});

// A move that stood carries only our own refusal words to the caller; an engine's message is the generic sentence.
describe('a move that stood says only our own words', () => {
    const standing = (thrown: unknown) => async () => {
        h.state.rows.request_responders.push({ request_id: REQ, user_id: THIRD });
        throw thrown;
    };

    it('an engine error under the stood path reaches the caller as the generic words, the original kept as the cause', async () => {
        const engine = new TypeError("Cannot read properties of undefined (reading 'id')");
        const err = await updateRequestStatus(REQ, 'Accepted', M, undefined, undefined, undefined, ORG, undefined, undefined, standing(engine)).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RequestMoveStood);
        expect((err as Error).message).toBe('Failed to update request status');
        expect((err as Error).cause).toBe(engine);
        expect(req().status).toBe('Accepted');
    });

    it("a database's error is the generic words too", async () => {
        const db = Object.assign(new Error('duplicate key value violates unique constraint "request_responders_pkey"'), { code: '23505' });
        const err = await updateRequestStatus(REQ, 'Accepted', M, undefined, undefined, undefined, ORG, undefined, undefined, standing(db)).catch((e: unknown) => e);
        expect((err as Error).message).toBe('Failed to update request status');
    });

    it('one of our own refusals passes its words through', async () => {
        const err = await updateRequestStatus(REQ, 'Accepted', M, undefined, undefined, undefined, ORG, undefined, undefined, standing(new Error('Failed to accept request'))).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RequestMoveStood);
        expect((err as Error).message).toBe('Failed to accept request');
    });
});

// Add responder, Dispatch, Assign lead and Set lead refuse a member on the system Client ROLE ID in the tasking's words, before
// anything is written (no row, no lead, no signal, no move); the Client role not placed refuses in words too (fail closed). A
// lead passes the dispatcher's lead bypass for add and remove responder, so naming a Client lead is the same door. Every other
// suite above runs a non-Client through the same check with the role placed. Mutation-proved: any of the four calls removed (the
// Client is written as a responder or the lead); the unplaced branch passing (the add lands).
describe('Add responder, Dispatch, Assign lead and Set lead refuse a member on the Client role', () => {
    beforeEach(() => {
        h.state.rows.users.push({ id: CLIENT_MEMBER, organization_id: ORG, role_id: CLIENT_ROLE_ID });
    });

    it('add_responder: refused in words, nothing written, nobody told', async () => {
        await expect(addResponderToRequest(REQ, CLIENT_MEMBER, OTHER, ORG)).rejects.toThrow('They cannot accept requests.');
        expect(responders()).toEqual([]);
        expect(req().status).toBe('Triaged');
        expect(vi.mocked(common.broadcastToOrg)).not.toHaveBeenCalled();
    });

    it('dispatch_members: a crew with a Client in it is refused whole, nothing written', async () => {
        await expect(dispatchMembers(REQ, [THIRD, CLIENT_MEMBER], OTHER, ORG)).rejects.toThrow('They cannot accept requests.');
        expect(responders()).toEqual([]);
        expect(req().status).toBe('Triaged');
        expect(req().lead_responder_id).toBeNull();
        expect(vi.mocked(common.broadcastToOrg)).not.toHaveBeenCalled();
    });

    it('admin_accept (Assign lead): refused in words, no crew row, no lead, no move, nobody told', async () => {
        await expect(adminAcceptAndAssignRequest(REQ, CLIENT_MEMBER, OTHER, '', undefined, ORG)).rejects.toThrow('They cannot accept requests.');
        expect(responders()).toEqual([]);
        expect(req().status).toBe('Triaged');
        expect(req().lead_responder_id).toBeNull();
        expect(told()).toBe(0);
        expect(vi.mocked(common.broadcastToOrg)).not.toHaveBeenCalled();
    });

    it('set_lead: refused in words, the lead stays as it was, nobody told', async () => {
        req().lead_responder_id = THIRD;
        await expect(setLeadResponder(REQ, CLIENT_MEMBER, OTHER, ORG)).rejects.toThrow('They cannot accept requests.');
        expect(req().lead_responder_id).toBe(THIRD);
        expect(told()).toBe(0);
        expect(vi.mocked(common.broadcastToOrg)).not.toHaveBeenCalled();
    });

    it('a member who is not on the Client role is still made lead by Assign lead and Set lead', async () => {
        await adminAcceptAndAssignRequest(REQ, THIRD, OTHER, '', undefined, ORG);
        expect(responders()).toEqual([THIRD]);
        expect(req().lead_responder_id).toBe(THIRD);
        await setLeadResponder(REQ, M, OTHER, ORG);
        expect(req().lead_responder_id).toBe(M);
    });

    it('the Client role cannot be placed: all four refuse in words (fail closed)', async () => {
        h.state.rows.users = h.state.rows.users.filter((u) => u.id !== CLIENT_MEMBER);
        h.state.clientUnplaced = true;
        await expect(addResponderToRequest(REQ, THIRD, OTHER, ORG)).rejects.toThrow("MyRSI couldn't check the crew just now. Try again.");
        await expect(dispatchMembers(REQ, [THIRD], OTHER, ORG)).rejects.toThrow("MyRSI couldn't check the crew just now. Try again.");
        await expect(adminAcceptAndAssignRequest(REQ, THIRD, OTHER, '', undefined, ORG)).rejects.toThrow("MyRSI couldn't check the crew just now. Try again.");
        await expect(setLeadResponder(REQ, THIRD, OTHER, ORG)).rejects.toThrow("MyRSI couldn't check the crew just now. Try again.");
        expect(responders()).toEqual([]);
        expect(req().lead_responder_id).toBeNull();
    });

    it('clearing the lead names nobody, so it asks nothing of the Client role', async () => {
        h.state.clientUnplaced = true;
        req().lead_responder_id = THIRD;
        await setLeadResponder(REQ, undefined, OTHER, ORG);
        expect(req().lead_responder_id).toBeNull();
    });

    it('a pure clear names nobody, so it asks nothing of the Client role', async () => {
        h.state.clientUnplaced = true;
        await expect(dispatchMembers(REQ, [], OTHER, ORG)).resolves.toBeUndefined();
    });
});
