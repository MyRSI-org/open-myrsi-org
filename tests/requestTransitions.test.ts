import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// =============================================================================
// It now reads the current status IN-ORG first, guards the move against
// `allowedTransitions` (the same table the modal's menu reads — lib/requestStates.ts),
// demands a reason for every stand-down, stamps the three timestamps server-side,
// clears the queued reason once someone answers, writes ONE client-visible history row,
// and tells the client generically.
//
// Behaviour-true row store (the requestCancelGuard family): the accumulated .eq()/.is()
// predicates act as a WHERE, every matching UPDATE is recorded with its predicates, and
// every INSERT is kept — so a refusal is proved as "nothing written, nobody told".

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        writes: [] as Array<{ table: string; payload: Record<string, unknown>; preds: Array<[string, unknown]> }>,
        inserted: [] as Array<{ table: string; payload: Record<string, unknown> }>,
    };

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        let verb: 'select' | 'update' | 'insert' | 'delete' | null = null;
        let payload: Record<string, unknown> = {};
        let countMode = false;

        const matched = () => (state.rows[table] || []).filter(r =>
            preds.every(([col, val]) => (val === null ? r[col] == null : String(r[col]) === String(val))));

        const settle = () => {
            if (verb === 'insert') {
                state.inserted.push({ table, payload });
                (state.rows[table] ||= []).push({ id: `ins-${state.inserted.length}`, ...payload });
                return [{ id: 'inserted', ...payload }];
            }
            const rows = matched();
            if (verb === 'update') {
                if (rows.length) state.writes.push({ table, payload, preds: [...preds] });
                for (const r of rows) Object.assign(r, payload);
            }
            return rows;
        };

        const builder: Record<string, unknown> = {
            select: (_cols?: unknown, opts?: { head?: boolean; count?: string }) => { verb = verb ?? 'select'; if (opts?.head) countMode = true; return builder; },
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
            then: (res: (v: unknown) => unknown) => {
                const data = settle();
                return Promise.resolve(countMode ? { data: null, error: null, count: data.length } : { data, error: null, count: data.length }).then(res);
            },
        };
        return builder;
    }

    return {
        state,
        supabase: { from: (t: string) => makeBuilder(t) },
        notify: vi.fn().mockResolvedValue(undefined),
        broadcast: vi.fn(),
        // A request's net closes with the request. Never awaited by the writer; here it hangs for ever,
        // so a writer that waited on it would never return.
        closeNetRoom: vi.fn(() => new Promise<void>(() => undefined)),
    };
});

vi.mock('../lib/db/commsVoice.js', () => ({ closeNetRoom: h.closeNetRoom }));

vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
    broadcastToOrg: h.broadcast,
}));
vi.mock('../lib/db/notifications.js', () => ({ createNotification: h.notify, notify: h.notify }));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/users.js', () => ({ adminAdjustUserReputation: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/duty.js', () => ({ getDutyReading: vi.fn().mockResolvedValue({ mode: 'availability', onDutyCount: 1 }) }));

import { ServiceRequestStatus as S } from '../types';
import { SecurityDenial } from '../lib/errors';
import { allowedTransitions, TERMINAL_REQUEST_STATUSES, STOOD_DOWN_STATUSES, COMPLETED_STATUSES, canTransition } from '../lib/requestStates';

const { updateRequestStatus, acceptRequest, adminAcceptAndAssignRequest, completeRequest } = await import('../lib/db/requests');

const ORG = 'org-1';
const REQ = 'SR-LADDER';
const CLIENT = 42;
const ACTOR = 9;
const ALL = Object.values(S);
const REASON = 'Weather closed the pad';

function seed(status: S, extra: Record<string, unknown> = {}) {
    h.state.rows = {
        service_requests: [{ id: REQ, organization_id: ORG, client_id: CLIENT, service_type: 'Rescue', status, queued_reason: null, accepted_at: null, ...extra }],
        users: [{ id: ACTOR, organization_id: ORG }, { id: CLIENT, organization_id: ORG }],
        request_responders: [],
        status_history: [],
    };
    h.state.writes = [];
    h.state.inserted = [];
    h.notify.mockClear();
    h.broadcast.mockClear();
    h.closeNetRoom.mockClear();
}

const row = () => h.state.rows.service_requests[0];
const requestWrites = () => h.state.writes.filter(w => w.table === 'service_requests');
const historyRows = () => h.state.inserted.filter(i => i.table === 'status_history').map(i => i.payload);
const responderRows = () => h.state.inserted.filter(i => i.table === 'request_responders');

/** The shape every refusal must leave behind: nothing written, nobody told, nothing broadcast. */
function expectUntouched(status: S) {
    expect(h.state.writes).toEqual([]);
    expect(h.state.inserted).toEqual([]);
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.broadcast).not.toHaveBeenCalled();
    expect(row().status).toBe(status);
}

/** A reason for the stand-downs, nothing for the rest — so the guard, not the reason rule, is what refuses. */
const reasonFor = (next: S) => (STOOD_DOWN_STATUSES.includes(next) ? REASON : undefined);

beforeEach(() => seed(S.Submitted));

// -----------------------------------------------------------------------------
// The guard
// -----------------------------------------------------------------------------
describe('the transition guard — every illegal move is refused before any write', () => {
    const illegal: Array<[S, S]> = [];
    for (const from of ALL) for (const to of ALL) if (!canTransition(from, to)) illegal.push([from, to]);

    it('covers every pair the guard forbids (every same-status re-write but a re-triage, and every exit from a terminal status)', () => {
        // The menu (allowedTransitions) never offers a same-status move; the guard (canTransition)
        // admits exactly one — a re-triage — so the two differ by that single pair.
        expect(illegal.length).toBe(ALL.length * ALL.length - ALL.flatMap(f => allowedTransitions(f)).length - 1);
        for (const from of ALL) if (from !== S.Triaged) expect(illegal).toContainEqual([from, from]);
        expect(illegal).not.toContainEqual([S.Triaged, S.Triaged]);
        for (const t of TERMINAL_REQUEST_STATUSES) for (const to of ALL) expect(illegal).toContainEqual([t, to]);
    });

    it('a re-triage (Triaged → Triaged) is not a move: it is written, and triaged_at keeps its first value', async () => {
        seed(S.Triaged, { triaged_at: '2026-09-20T10:00:00.000Z', urgency: 'Low' });
        await updateRequestStatus(REQ, S.Triaged, ACTOR, 'now critical', undefined, { urgency: 'Critical' }, ORG);
        expect(row().status).toBe(S.Triaged);
        expect(row().urgency).toBe('Critical');
        expect(row().triaged_at).toBe('2026-09-20T10:00:00.000Z');
    });

    it.each(illegal)('refuses %s → %s and writes nothing', async (from, to) => {
        seed(from);
        await expect(updateRequestStatus(REQ, to, ACTOR, undefined, undefined, undefined, ORG, reasonFor(to)))
            .rejects.toThrow(`Cannot move a request from ${from} to ${to}`);
        expectUntouched(from);
    });

    it('refuses a word the ladder does not know (request:update_status takes a string)', async () => {
        await expect(updateRequestStatus(REQ, 'Queued', ACTOR, undefined, undefined, undefined, ORG))
            .rejects.toThrow(/Cannot move a request from Submitted to Queued/);
        expectUntouched(S.Submitted);
    });

    it('refuses a foreign request as a cross-org SecurityDenial before the guard runs', async () => {
        h.state.rows.service_requests[0].organization_id = 'other-org';
        const err = await updateRequestStatus(REQ, S.Triaged, ACTOR, undefined, undefined, undefined, ORG).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as SecurityDenial).auditEvent).toBe('authz.cross_org.denied');
        expect(h.state.writes).toEqual([]);
        expect(h.state.inserted).toEqual([]);
    });

    it('fails closed on a missing org', async () => {
        await expect(updateRequestStatus(REQ, S.Triaged, ACTOR)).rejects.toThrow(/updateRequestStatus: organizationId is required/);
        expectUntouched(S.Submitted);
    });

    const legal: Array<[S, S]> = ALL.flatMap(from => allowedTransitions(from).map(to => [from, to] as [S, S]));
    it.each(legal)('allows %s → %s', async (from, to) => {
        seed(from);
        await updateRequestStatus(REQ, to, ACTOR, undefined, undefined, undefined, ORG, reasonFor(to));
        expect(row().status).toBe(to);
        expect(requestWrites()[0].preds).toContainEqual(['organization_id', ORG]);
    });
});

// -----------------------------------------------------------------------------
// The reason rule
// -----------------------------------------------------------------------------
describe('a stand-down needs a reason, stored on the row — never in the push', () => {
    const standDowns: Array<[S, S]> = [
        [S.Submitted, S.Refused], [S.Submitted, S.Cancelled],
        [S.Triaged, S.Refused], [S.Triaged, S.Cancelled],
        [S.Accepted, S.Cancelled], [S.Accepted, S.Aborted],
        [S.InProgress, S.Aborted],
    ];

    it.each(standDowns)('%s → %s without a reason throws before any write', async (from, to) => {
        seed(from);
        await expect(updateRequestStatus(REQ, to, ACTOR, 'note', undefined, undefined, ORG)).rejects.toThrow(/A stand-down needs a reason/);
        expectUntouched(from);
    });

    it.each(['', '   ', '<b></b>', '\n\t'])('an empty-after-strip reason (%j) is no reason', async (reason) => {
        seed(S.Triaged);
        await expect(updateRequestStatus(REQ, S.Refused, ACTOR, undefined, undefined, undefined, ORG, reason)).rejects.toThrow(/A stand-down needs a reason/);
        expectUntouched(S.Triaged);
    });

    it.each(standDowns)('%s → %s stores the trimmed reason and closes the row', async (from, to) => {
        seed(from);
        await updateRequestStatus(REQ, to, ACTOR, undefined, undefined, undefined, ORG, `  ${REASON}  `);
        const write = requestWrites()[0];
        expect(write.payload.stood_down_reason).toBe(REASON);
        expect(write.payload.closed_at).toEqual(expect.any(String));
        expect(row().status).toBe(to);
    });

    it('bounds the reason at 500 and strips tags', async () => {
        seed(S.Triaged);
        await updateRequestStatus(REQ, S.Refused, ACTOR, undefined, undefined, undefined, ORG, `<script>x</script>${'r'.repeat(700)}`);
        const stored = String(requestWrites()[0].payload.stood_down_reason);
        expect(stored).not.toContain('<');
        expect(stored.length).toBe(500);
    });

    it('a completion never writes a reason, even if one is passed', async () => {
        seed(S.InProgress);
        await updateRequestStatus(REQ, S.Success, ACTOR, undefined, undefined, undefined, ORG, 'ignored');
        expect(requestWrites()[0].payload).not.toHaveProperty('stood_down_reason');
    });

    it('the reason is on the row and never in the client notice', async () => {
        seed(S.Triaged);
        await updateRequestStatus(REQ, S.Refused, ACTOR, undefined, undefined, undefined, ORG, REASON);
        expect(h.notify).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(h.notify.mock.calls[0][2])).not.toContain(REASON);
    });
});

// -----------------------------------------------------------------------------
// The stamps and the queued reason
// -----------------------------------------------------------------------------
describe('the stamps are server-derived from the move', () => {
    it('Triaged clears the queued reason and stamps triaged_at through a null-guarded second UPDATE', async () => {
        seed(S.Submitted, { queued_reason: 'no_units' });
        await updateRequestStatus(REQ, S.Triaged, ACTOR, undefined, undefined, undefined, ORG);
        const [write, stamp] = requestWrites();
        expect(write.payload).not.toHaveProperty('triaged_at');
        expect(write.payload.queued_reason).toBeNull();
        expect(write.payload).not.toHaveProperty('closed_at');
        expect(write.payload).not.toHaveProperty('accepted_at');
        expect(stamp.payload).toEqual({ triaged_at: expect.any(String) });
        expect(stamp.preds).toContainEqual(['triaged_at', null]);
        expect(stamp.preds).toContainEqual(['organization_id', ORG]);
        expect(row().queued_reason).toBeNull();
        expect(row().triaged_at).toEqual(expect.any(String));
    });

    it('Accepted clears the queued reason and stamps accepted_at through a null-guarded second UPDATE', async () => {
        seed(S.Submitted, { queued_reason: 'duty_off' });
        await updateRequestStatus(REQ, S.Accepted, ACTOR, undefined, undefined, undefined, ORG);
        const [statusWrite, stamp] = requestWrites();
        expect(statusWrite.payload.queued_reason).toBeNull();
        expect(statusWrite.payload).not.toHaveProperty('accepted_at');
        expect(stamp.payload).toEqual({ accepted_at: expect.any(String) });
        expect(stamp.preds).toContainEqual(['accepted_at', null]);
        expect(stamp.preds).toContainEqual(['organization_id', ORG]);
        expect(row().accepted_at).toEqual(expect.any(String));
    });

    // An acceptance straight from FILED is a triage too (the row was looked at and taken).
    it('Accepted from FILED stamps triaged_at as well, null-guarded; a row triaged first keeps its earlier stamp', async () => {
        seed(S.Submitted, { triaged_at: null });
        await updateRequestStatus(REQ, S.Accepted, ACTOR, undefined, undefined, undefined, ORG);
        const triageStamp = requestWrites().find(w => 'triaged_at' in w.payload);
        expect(triageStamp?.payload).toEqual({ triaged_at: expect.any(String) });
        expect(triageStamp?.preds).toContainEqual(['triaged_at', null]);
        expect(row().triaged_at).toEqual(expect.any(String));

        const FIRST = '2026-09-19T10:00:00.000Z';
        seed(S.Triaged, { triaged_at: FIRST });
        await updateRequestStatus(REQ, S.Accepted, ACTOR, undefined, undefined, undefined, ORG);
        expect(row().triaged_at).toBe(FIRST);
    });

    // The pickup clock stops ONCE. A row that already carries its first acceptance (the
    // 003 back-fill) keeps it — the compare-and-swap matches nothing.
    it('never restarts the pickup clock: an existing accepted_at survives a second acceptance write', async () => {
        const FIRST = '2026-09-19T10:00:00.000Z';
        seed(S.Triaged, { accepted_at: FIRST });
        await updateRequestStatus(REQ, S.Accepted, ACTOR, undefined, undefined, undefined, ORG);
        expect(requestWrites().filter(w => 'accepted_at' in w.payload)).toEqual([]);
        expect(row().accepted_at).toBe(FIRST);
    });

    it('Triaged and In-Progress do not stamp accepted_at; In-Progress and a close do not stamp triaged_at', async () => {
        seed(S.Submitted);
        await updateRequestStatus(REQ, S.Triaged, ACTOR, undefined, undefined, undefined, ORG);
        seed(S.Accepted);
        await updateRequestStatus(REQ, S.InProgress, ACTOR, undefined, undefined, undefined, ORG);
        expect(requestWrites().some(w => 'accepted_at' in w.payload)).toBe(false);
        expect(requestWrites().some(w => 'triaged_at' in w.payload)).toBe(false);
        seed(S.InProgress);
        await updateRequestStatus(REQ, S.Success, ACTOR, undefined, undefined, undefined, ORG);
        expect(requestWrites().some(w => 'triaged_at' in w.payload)).toBe(false);
    });

    it.each(TERMINAL_REQUEST_STATUSES)('closing as %s stamps closed_at', async (terminal) => {
        const from = COMPLETED_STATUSES.includes(terminal) ? S.InProgress : terminal === S.Aborted ? S.Accepted : S.Triaged;
        seed(from);
        await updateRequestStatus(REQ, terminal, ACTOR, undefined, undefined, undefined, ORG, reasonFor(terminal));
        expect(requestWrites()[0].payload.closed_at).toEqual(expect.any(String));
    });

    it('never carries a stamp in from the updates bag — they are derived from the move', async () => {
        seed(S.Accepted);
        await updateRequestStatus(REQ, S.InProgress, ACTOR, undefined, undefined,
            { urgency: 'High', accepted_at: '1999-01-01T00:00:00.000Z', closed_at: 'x', queued_reason: 'no_units', stood_down_reason: 'x' }, ORG);
        const payload = requestWrites()[0].payload;
        expect(payload.urgency).toBe('High');
        expect(payload).not.toHaveProperty('accepted_at');
        expect(payload).not.toHaveProperty('closed_at');
        expect(payload).not.toHaveProperty('queued_reason');
        expect(payload).not.toHaveProperty('stood_down_reason');
    });
});

// -----------------------------------------------------------------------------
// The movement row + the client notice
// -----------------------------------------------------------------------------
describe('every movement writes one client-visible history row and tells the client generically', () => {
    const legal: Array<[S, S]> = ALL.flatMap(from => allowedTransitions(from).map(to => [from, to] as [S, S]));

    // The movement is the client's; the words a member typed while making it are not. The
    // movement row carries NO note and is visible; the note is its own HIDDEN row behind it.
    // (v15 fused the two, and the client read every triage note and after-action report.)
    it.each(legal)('%s → %s: a note-less visible movement row, then the note as a hidden row, both attributed to the actor', async (from, to) => {
        seed(from);
        await updateRequestStatus(REQ, to, ACTOR, 'the note', undefined, undefined, ORG, reasonFor(to));
        expect(historyRows()).toEqual([
            { request_id: REQ, status: to, updated_by: ACTOR, note: null, client_visible: true },
            { request_id: REQ, status: to, updated_by: ACTOR, note: 'the note', client_visible: false },
        ]);
    });

    it('a movement without notes writes exactly one row with a null note — never the string "undefined", never an empty hidden row', async () => {
        await updateRequestStatus(REQ, S.Triaged, ACTOR, undefined, undefined, undefined, ORG);
        expect(historyRows()).toHaveLength(1);
        expect(historyRows()[0].note).toBeNull();
        seed(S.Submitted);
        await updateRequestStatus(REQ, S.Triaged, ACTOR, '   ', undefined, undefined, ORG);
        expect(historyRows()).toHaveLength(1);
    });

    it('the note behind a movement passes the same boundary as every other note: tags stripped, bounded at 4000', async () => {
        await updateRequestStatus(REQ, S.Triaged, ACTOR, `<img src=x onerror=alert(1)>${'n'.repeat(5000)}`, undefined, undefined, ORG);
        const note = String(historyRows()[1].note);
        expect(note).not.toContain('<');
        expect(note.length).toBe(4000);
        expect(historyRows()[1].client_visible).toBe(false);
    });

    it.each(legal)('%s → %s: exactly one about_me notice to the client, generic, keyed to the request', async (from, to) => {
        seed(from);
        await updateRequestStatus(REQ, to, ACTOR, 'Grim HEX pad 7, two down', undefined, undefined, ORG, reasonFor(to));
        expect(h.notify).toHaveBeenCalledTimes(1);
        const [org, uid, input] = h.notify.mock.calls[0];
        expect(org).toBe(ORG);
        expect(uid).toBe(CLIENT);
        expect(input).toMatchObject({ type: 'request', category: 'about_me', source: 'request', sourceId: REQ, link: `?view=request-detail&request=${REQ}` });
        const text = `${input.title} ${input.body}`;
        expect(text).not.toContain(REQ);
        expect(text).not.toContain('Grim HEX');
        expect(text).not.toContain(REASON);
    });

    it('says each step in the words My requests shows the client (a failed close is never "completed")', async () => {
        const bodies: Record<string, string> = {};
        for (const [from, to] of [[S.Submitted, S.Triaged], [S.Triaged, S.Accepted], [S.Accepted, S.InProgress], [S.InProgress, S.Success], [S.InProgress, S.Failed], [S.InProgress, S.GameError], [S.Triaged, S.Refused], [S.Accepted, S.Aborted]] as Array<[S, S]>) {
            seed(from);
            await updateRequestStatus(REQ, to, ACTOR, undefined, undefined, undefined, ORG, reasonFor(to));
            bodies[to] = String(h.notify.mock.calls[0][2].body);
        }
        expect(bodies[S.Triaged]).toBe('Your request has been seen.');
        expect(bodies[S.Accepted]).toBe('Your request was accepted.');
        expect(bodies[S.InProgress]).toBe('A crew is on the way for your request.');
        expect(bodies[S.Success]).toBe('Your request was completed.');
        expect(bodies[S.Failed]).toBe('The crew could not complete your request.');
        expect(bodies[S.GameError]).toBe('The crew could not complete your request.');
        expect(bodies[S.Refused]).toBe('Your request was stood down.');
        expect(bodies[S.Aborted]).toBe('Your request was stood down.');
    });

    // The move's signal leaves before the client's notice is written, so a list read begun after the write never lands ahead
    // of the signal while the notice is still being written.
    it("the request's signal is sent before the client's notice is written", async () => {
        seed(S.Submitted);
        await updateRequestStatus(REQ, S.Triaged, ACTOR, undefined, undefined, undefined, ORG);
        expect(h.notify).toHaveBeenCalledTimes(1);
        expect(h.broadcast).toHaveBeenCalledTimes(1);
        expect(h.broadcast.mock.invocationCallOrder[0]).toBeLessThan(h.notify.mock.invocationCallOrder[0]);
    });

    it('does not tell the client about a movement they made themselves', async () => {
        await updateRequestStatus(REQ, S.Cancelled, CLIENT, undefined, undefined, undefined, ORG, REASON);
        expect(h.notify).not.toHaveBeenCalled();
        expect(historyRows()).toHaveLength(1);
    });

    it('a walk-in (no client account) gets no notice, but the row and the broadcast still happen', async () => {
        seed(S.Submitted, { client_id: null });
        await updateRequestStatus(REQ, S.Triaged, ACTOR, undefined, undefined, undefined, ORG);
        expect(h.notify).not.toHaveBeenCalled();
        expect(historyRows()).toHaveLength(1);
        expect(h.broadcast).toHaveBeenCalledTimes(1);
    });

    // Security stage 3: the signal reaches every stream, Clients' included.
    it('broadcasts the request id alone: never the status word, the client id, the actor, the reason or the note', async () => {
        seed(S.Triaged);
        await updateRequestStatus(REQ, S.Refused, ACTOR, 'internal note', undefined, undefined, ORG, REASON);
        expect(h.broadcast).toHaveBeenCalledTimes(1);
        const [org, event, payload] = h.broadcast.mock.calls[0];
        expect(org).toBe(ORG);
        expect(event).toBe('request_update');
        expect(payload).toEqual({ requestId: REQ });
    });
});

// -----------------------------------------------------------------------------
// The two accept paths guard BEFORE the responder row lands
// -----------------------------------------------------------------------------
describe('acceptRequest / adminAcceptAndAssignRequest refuse an illegal Accept before touching responders', () => {
    // The refusal is in a member's words (a Claim in Discord answers with them too), never the ladder's machine words.
    const ACCEPT_REFUSED: Record<string, string> = {
        [S.Accepted]: 'Someone has already taken this request.',
        [S.InProgress]: 'This request is already under way.',
        [S.Success]: 'This request has closed.',
        [S.Cancelled]: 'This request has closed.',
        [S.Refused]: 'This request has closed.',
    };

    it.each([S.Accepted, S.InProgress, S.Success, S.Cancelled])('acceptRequest from %s leaves no responder row behind', async (from) => {
        seed(from);
        const err = await acceptRequest(REQ, ACTOR, ACTOR, ORG).then(() => null, (e: Error) => e);
        expect(err?.message).toBe(ACCEPT_REFUSED[from]);
        expect(responderRows()).toEqual([]);
        expectUntouched(from);
    });

    it.each([S.Accepted, S.InProgress, S.Refused])('adminAcceptAndAssignRequest from %s leaves no responder row behind', async (from) => {
        seed(from);
        const err = await adminAcceptAndAssignRequest(REQ, ACTOR, ACTOR, 'assigned', undefined, ORG).then(() => null, (e: Error) => e);
        expect(err?.message).toBe(ACCEPT_REFUSED[from]);
        expect(responderRows()).toEqual([]);
        expectUntouched(from);
    });

    it.each([S.Submitted, S.Triaged])('acceptRequest from %s lands the responder and the move', async (from) => {
        seed(from);
        await acceptRequest(REQ, ACTOR, ACTOR, ORG);
        expect(responderRows()).toHaveLength(1);
        expect(row().status).toBe(S.Accepted);
    });
});

// -----------------------------------------------------------------------------
// completeRequest — the outcome set
// -----------------------------------------------------------------------------
describe('completeRequest closes with a completion outcome, or Aborted with a reason', () => {
    beforeEach(() => seed(S.InProgress));

    it('defaults an absent outcome to Success', async () => {
        await completeRequest(REQ, {}, ACTOR, ORG, true);
        expect(row().status).toBe(S.Success);
    });

    it.each(COMPLETED_STATUSES)('closes as %s', async (outcome) => {
        await completeRequest(REQ, { outcome }, ACTOR, ORG, true);
        expect(row().status).toBe(outcome);
    });

    it('Aborted is a stand-down: refused without a reason, stored with one', async () => {
        await expect(completeRequest(REQ, { outcome: S.Aborted }, ACTOR, ORG, true)).rejects.toThrow(/A stand-down needs a reason/);
        expectUntouched(S.InProgress);
        await completeRequest(REQ, { outcome: S.Aborted, reason: REASON }, ACTOR, ORG, true);
        expect(row().status).toBe(S.Aborted);
        expect(requestWrites()[0].payload.stood_down_reason).toBe(REASON);
    });

    it.each([S.Cancelled, S.Refused, 'Queued', 'Submitted'])('refuses %s as a completion outcome and writes nothing', async (outcome) => {
        await expect(completeRequest(REQ, { outcome }, ACTOR, ORG, true)).rejects.toThrow(/not a completion outcome/);
        expectUntouched(S.InProgress);
    });

    // The Complete dialog's abort now travels on request:complete (a Member default), so
    // the thing between a Member and "stand down any Accepted/en-route request in the org,
    // with a client-visible reason" is this responder/lead guard — pinned WITHOUT the
    // dispatch override, which every other case here passes.
    describe('without the dispatch override, only a responder or the lead may close — an abort included', () => {
        const STRANGER = 77;
        beforeEach(() => { h.state.rows.users.push({ id: STRANGER, organization_id: ORG }); });

        it('a member who is neither is an ownership denial, and nothing is written', async () => {
            const err = await completeRequest(REQ, { outcome: S.Aborted, reason: REASON }, STRANGER, ORG, false).then(() => null, (e: unknown) => e);
            expect(err).toBeInstanceOf(SecurityDenial);
            expect((err as SecurityDenial).auditEvent).toBe('authz.ownership.denied');
            expectUntouched(S.InProgress);
        });

        it('a responder on the request may abort it with a reason', async () => {
            h.state.rows.request_responders = [{ request_id: REQ, user_id: STRANGER }];
            await completeRequest(REQ, { outcome: S.Aborted, reason: REASON }, STRANGER, ORG, false);
            expect(row().status).toBe(S.Aborted);
            expect(requestWrites()[0].payload.stood_down_reason).toBe(REASON);
        });

        it('the lead may, even off the responder list', async () => {
            seed(S.Accepted, { lead_responder_id: STRANGER });
            h.state.rows.users.push({ id: STRANGER, organization_id: ORG });
            await completeRequest(REQ, { outcome: S.Aborted, reason: REASON }, STRANGER, ORG, false);
            expect(row().status).toBe(S.Aborted);
        });
    });
});

// -----------------------------------------------------------------------------
// A request's net closes with the request
// -----------------------------------------------------------------------------
describe("leaving the open set closes the request's net — after the write, never awaited", () => {
    const OPEN = [S.Submitted, S.Triaged, S.Accepted, S.InProgress];

    it.each(TERMINAL_REQUEST_STATUSES.filter(next => OPEN.some(from => canTransition(from, next))))('a move into %s closes radio-req-<id> once, in this org', async (next) => {
        const from = OPEN.find(f => canTransition(f, next))!;
        seed(from);
        // closeNetRoom never settles here: the status write must not wait on it.
        await updateRequestStatus(REQ, next, ACTOR, undefined, undefined, undefined, ORG, reasonFor(next));
        expect(row().status).toBe(next);
        expect(h.closeNetRoom).toHaveBeenCalledTimes(1);
        expect(h.closeNetRoom).toHaveBeenCalledWith(ORG, `radio-req-${REQ}`);
    });

    it('a move inside the open set closes nothing', async () => {
        seed(S.Submitted);
        await updateRequestStatus(REQ, S.Triaged, ACTOR, undefined, undefined, undefined, ORG);
        await updateRequestStatus(REQ, S.Accepted, ACTOR, undefined, undefined, undefined, ORG);
        expect(h.closeNetRoom).not.toHaveBeenCalled();
    });

    it('a refused move closes nothing (a foreign id, an illegal step)', async () => {
        seed(S.Success);
        await expect(updateRequestStatus(REQ, S.Cancelled, ACTOR, undefined, undefined, undefined, ORG, REASON)).rejects.toThrow();
        await expect(updateRequestStatus('SR-FOREIGN', S.Cancelled, ACTOR, undefined, undefined, undefined, ORG, REASON)).rejects.toThrow();
        expect(h.closeNetRoom).not.toHaveBeenCalled();
    });

    it('completing and standing down route through it', async () => {
        seed(S.InProgress);
        await completeRequest(REQ, { outcome: S.Success }, ACTOR, ORG, true);
        expect(h.closeNetRoom).toHaveBeenCalledWith(ORG, `radio-req-${REQ}`);
    });
});
