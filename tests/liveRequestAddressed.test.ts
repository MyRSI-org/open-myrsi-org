// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

// =============================================================================
// A request's own news, addressed. `request_update` and `request_delete` reach exactly the streams whose member reads the
// request they name (lib/db/requestScope.ts readsRequest, the by-id read's own rule): the request board's readers, the
// requester, and a member crewing it unless they are on the system Client ROLE ID. Decided in the hub from each stream's own
// verdicts (the admission's requestBoardVerdict and requestCrewVerdict) and the request's rows read on the server (opSignal.ts
// readRequestFacts), never from the payload; the payload stays `{ requestId }` or `{}`.
//
// The real chain runs: broadcastToOrg -> publishOrgSignal (the transport, unmocked here) -> the process hub -> fake sinks, on an
// in-memory PostgREST. Before the pass every stream of the org heard every request's news and re-read its requests: one change
// at the eight streams below was eight re-reads. After it only the addressees hear it (four for SR-1), at a cost of ONE read of
// the request's rows, made only while some open stream of the org is off the board.
//
// Mutation-proved: the hub's REQUEST_ADDRESSED_EVENTS branch removed (13 red: every stream hears every request's id);
// readsRequest's crew check made to ignore the crew verdict (5 red: the ex-crew Client hears SR-1, the parity matrix splits);
// wantsRequestFacts answering true always (3 red: the cost counts and the purge read); answering false always (8 red: the
// requester and the crew hear `{}`); requestFactsBeforeDelete honoured on request_update (1 red: the emitter names an addressee).
// =============================================================================

vi.unmock('../lib/db/realtimePublish.js');

const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest }));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    return { ...(await importOriginal<Record<string, unknown>>()), supabase: h.fake.supabase };
});

const { broadcastToOrg } = await import('../lib/db/common');
const { liveHub, LiveHub } = await import('../lib/live/hub');
const { requestBoardVerdict, requestCrewVerdict, staffVerdict } = await import('../lib/live/admit');
const { canReadRequestBoard, readsAsResponder, readsRequest, readsEveryRequest } = await import('../lib/db/requestScope');
const { deleteServiceRequest } = await import('../lib/db/requests');
const { FakeSink, spec } = await import('./helpers/liveSink');

const ORG_A = '0b0e0000-0000-4000-8000-0000000000b1';
const ORG_B = '0b0e0000-0000-4000-8000-0000000000b2';
const CLIENT_ROLE = 9;

interface Who { id: number; orgId: string; roleId: number | null; permissions: string[] }
const PEOPLE: Record<string, Who> = {
    dispatcher: { id: 1, orgId: ORG_A, roleId: 3, permissions: ['request:dispatch', 'operations:view'] },
    boardResponder: { id: 2, orgId: ORG_A, roleId: 2, permissions: ['request:accept'] },
    crew: { id: 3, orgId: ORG_A, roleId: 2, permissions: [] },
    requester: { id: 4, orgId: ORG_A, roleId: 2, permissions: [] },
    plainStaff: { id: 5, orgId: ORG_A, roleId: 2, permissions: ['hr:view'] },
    clientOwn: { id: 6, orgId: ORG_A, roleId: CLIENT_ROLE, permissions: ['request:create', 'request:accept'] },
    clientOther: { id: 7, orgId: ORG_A, roleId: CLIENT_ROLE, permissions: ['request:create'] },
    exCrewClient: { id: 8, orgId: ORG_A, roleId: CLIENT_ROLE, permissions: ['request:create'] },
    otherOrgDispatcher: { id: 21, orgId: ORG_B, roleId: 3, permissions: ['request:dispatch'] },
};

/** The verdicts the door gives this member (lib/live/admit.ts admitMember), and an open stream carrying them. */
function openFor(who: Who, clientRoleId: number | null = CLIENT_ROLE, hub: InstanceType<typeof LiveHub> = liveHub) {
    const sink = new FakeSink();
    const user = { roleId: who.roleId, permissions: who.permissions } as never;
    const opened = hub.open(spec({
        orgId: who.orgId,
        memberId: who.id,
        address: `198.51.100.${who.id}`,
        staff: staffVerdict(user, clientRoleId),
        requestBoard: requestBoardVerdict(user, clientRoleId),
        requestCrew: requestCrewVerdict(user, clientRoleId),
        client: clientRoleId === null || who.roleId === clientRoleId,
    }), sink);
    if (!opened.ok) throw new Error('refused');
    return { sink, stream: opened.stream };
}

function openEveryone(): Record<string, InstanceType<typeof FakeSink>> {
    const out: Record<string, InstanceType<typeof FakeSink>> = {};
    for (const [name, who] of Object.entries(PEOPLE)) out[name] = openFor(who).sink;
    return out;
}

const requestSignals = (sink: InstanceType<typeof FakeSink>) => sink.signals().filter((s) => s.event === 'request_update' || s.event === 'request_delete');
const hearers = (sinks: Record<string, InstanceType<typeof FakeSink>>, event: string, payload: Record<string, unknown>) =>
    Object.entries(sinks).filter(([, s]) => requestSignals(s).some((f) => f.event === event && JSON.stringify(f.payload) === JSON.stringify(payload))).map(([n]) => n).sort();
const factReads = () => h.fake.calls.filter((c) => c.table === 'service_requests' && c.op === 'select').length;

beforeEach(() => {
    h.fake.reset();
    h.fake.project = true;
    h.fake.children = { service_requests: 'request_id' };
    h.fake.tables.service_requests = [
        { id: 'SR-1', organization_id: ORG_A, client_id: PEOPLE.requester.id },
        { id: 'SR-2', organization_id: ORG_A, client_id: PEOPLE.clientOwn.id },
        { id: 'SR-B', organization_id: ORG_B, client_id: PEOPLE.otherOrgDispatcher.id },
    ];
    h.fake.tables.request_responders = [
        { request_id: 'SR-1', user_id: PEOPLE.crew.id },
        { request_id: 'SR-1', user_id: PEOPLE.exCrewClient.id },
    ];
    h.fake.tables.treasury_ledger_entries = [];
});

afterEach(() => {
    liveHub.resetForTests();
});

describe('the addressees: board readers, the requester, the crew (never a Client by crew), no one else', () => {
    it('SR-1 (a member asked, a member and an ex-crew Client on its crew): the board, the requester and the crew hear { requestId }', async () => {
        const sinks = openEveryone();
        await broadcastToOrg(ORG_A, 'request_update', { requestId: 'SR-1', status: 'Completed', clientId: 4 });
        expect(hearers(sinks, 'request_update', { requestId: 'SR-1' })).toEqual(['boardResponder', 'crew', 'dispatcher', 'requester']);
        // Nobody else hears anything of it: not the plain staff member, neither Client (the ex-crew one included), not the other org.
        for (const name of ['plainStaff', 'clientOwn', 'clientOther', 'exCrewClient', 'otherOrgDispatcher']) expect(requestSignals(sinks[name])).toEqual([]);
        // One read of the request's rows, its columns and scope as the hub needs them.
        expect(h.fake.calls.filter((c) => c.table === 'service_requests')).toHaveLength(1);
        expect(h.fake.calls[0].filters).toEqual([['eq', 'id', 'SR-1'], ['eq', 'organization_id', ORG_A]]);
    });

    it("SR-2 (a Client's own request): the board and that Client alone; the other Client never", async () => {
        const sinks = openEveryone();
        await broadcastToOrg(ORG_A, 'request_update', { requestId: 'SR-2' });
        expect(hearers(sinks, 'request_update', { requestId: 'SR-2' })).toEqual(['boardResponder', 'clientOwn', 'dispatcher']);
        expect(requestSignals(sinks.clientOther)).toEqual([]);
        expect(requestSignals(sinks.otherOrgDispatcher)).toEqual([]);
    });

    it('a request of another org named in this org reads no row here: no one off the board hears its id', async () => {
        const sinks = openEveryone();
        await broadcastToOrg(ORG_A, 'request_update', { requestId: 'SR-B' });
        for (const [name, sink] of Object.entries(sinks)) {
            for (const f of requestSignals(sink)) {
                if (f.payload.requestId !== undefined) expect(['dispatcher', 'boardResponder']).toContain(name);
            }
        }
        expect(requestSignals(sinks.otherOrgDispatcher)).toEqual([]);
    });

    it('a Client role that cannot be placed: nobody reads the board or by crew; the requester still hears their own', async () => {
        const hub = new LiveHub();
        const sinks: Record<string, InstanceType<typeof FakeSink>> = {};
        for (const [name, who] of Object.entries(PEOPLE)) if (who.orgId === ORG_A) sinks[name] = openFor(who, null, hub).sink;
        hub.publish(`db-changes-${ORG_A}`, 'request_update', { requestId: 'SR-1' }, { requesterId: PEOPLE.requester.id, responderIds: [PEOPLE.crew.id] });
        expect(hearers(sinks, 'request_update', { requestId: 'SR-1' })).toEqual(['requester']);
        hub.resetForTests();
    });

    it('a crew member taken off the request stops hearing it at the next signal; one moved onto the Client role too', async () => {
        const crew = openFor(PEOPLE.crew);
        openFor(PEOPLE.dispatcher);
        await broadcastToOrg(ORG_A, 'request_update', { requestId: 'SR-1' });
        expect(requestSignals(crew.sink)).toEqual([{ event: 'request_update', payload: { requestId: 'SR-1' } }]);
        // Off the crew: the rows read at the next signal no longer name them.
        h.fake.tables.request_responders = h.fake.tables.request_responders.filter((r) => r.user_id !== PEOPLE.crew.id);
        await broadcastToOrg(ORG_A, 'request_update', { requestId: 'SR-1' });
        expect(requestSignals(crew.sink)).toHaveLength(1);
        // Back on the crew, then moved onto the Client role: the re-judging takes the crew verdict away (setVerdict), so the
        // crew row left behind opens nothing.
        h.fake.tables.request_responders.push({ request_id: 'SR-1', user_id: PEOPLE.crew.id });
        liveHub.setVerdict(crew.stream, false, false, requestCrewVerdict({ roleId: CLIENT_ROLE } as never, CLIENT_ROLE));
        await broadcastToOrg(ORG_A, 'request_update', { requestId: 'SR-1' });
        expect(requestSignals(crew.sink)).toHaveLength(1);
    });

    it('the payload is the request id alone whatever the emitter passed, and an emitter cannot name an addressee', async () => {
        const sinks = openEveryone();
        // A request_update writer passing the delete's option, a member id and a target list: the rows decide, nothing else.
        await broadcastToOrg(ORG_A, 'request_update', { requestId: 'SR-1', userId: 5, targetUserIds: [5, 7] }, {
            requestFactsBeforeDelete: { requesterId: PEOPLE.plainStaff.id, responderIds: [PEOPLE.clientOther.id] },
        });
        expect(requestSignals(sinks.plainStaff)).toEqual([]);
        expect(requestSignals(sinks.clientOther)).toEqual([]);
        for (const sink of Object.values(sinks)) for (const f of requestSignals(sink)) expect(f.payload).toEqual({ requestId: 'SR-1' });
    });
});

describe('could not tell, and a signal naming no request', () => {
    it('the rows read failed: the board hears the id; every other stream of the org hears it naming no request ({}): late, never wrong', async () => {
        const sinks = openEveryone();
        h.fake.failOn('service_requests', 1);
        await broadcastToOrg(ORG_A, 'request_update', { requestId: 'SR-1' });
        expect(hearers(sinks, 'request_update', { requestId: 'SR-1' })).toEqual(['boardResponder', 'dispatcher']);
        expect(hearers(sinks, 'request_update', {})).toEqual(['clientOther', 'clientOwn', 'crew', 'exCrewClient', 'plainStaff', 'requester']);
        expect(requestSignals(sinks.otherOrgDispatcher)).toEqual([]);
    });

    it('a purge ({}): every stream of the org re-reads its own requests, as before', async () => {
        const sinks = openEveryone();
        await broadcastToOrg(ORG_A, 'request_update', {});
        expect(hearers(sinks, 'request_update', {})).toEqual(Object.keys(PEOPLE).filter((n) => n !== 'otherOrgDispatcher').sort());
        expect(factReads()).toBe(0);
    });

    it('the hub writes only { requestId } or {}: a payload carrying anything else is cut to its id', () => {
        const hub = new LiveHub();
        const board = openFor(PEOPLE.dispatcher, CLIENT_ROLE, hub);
        hub.publish(`db-changes-${ORG_A}`, 'request_delete', { requestId: 'SR-1', status: 'x', clientId: 4 });
        hub.publish(`db-changes-${ORG_A}`, 'request_update', { id: 'SR-1' });
        expect(board.sink.signals()).toEqual([
            { event: 'request_delete', payload: { requestId: 'SR-1' } },
            { event: 'request_update', payload: {} },
        ]);
        hub.resetForTests();
    });
});

describe('request_delete: the rows read before the row goes', () => {
    it('with a stream off the board open: one read before the delete, then the board, the requester and the crew hear { requestId }', async () => {
        const sinks = openEveryone();
        await deleteServiceRequest('SR-1', ORG_A);
        expect(h.fake.tables.service_requests.map((r) => r.id)).toEqual(['SR-2', 'SR-B']);
        const ops = h.fake.calls.filter((c) => c.table === 'service_requests').map((c) => c.op);
        expect(ops).toEqual(['select', 'delete']);
        expect(hearers(sinks, 'request_delete', { requestId: 'SR-1' })).toEqual(['boardResponder', 'crew', 'dispatcher', 'requester']);
        for (const name of ['plainStaff', 'clientOwn', 'clientOther', 'exCrewClient', 'otherOrgDispatcher']) expect(requestSignals(sinks[name])).toEqual([]);
    });

    it('only board streams open: no read before the delete; the board hears it', async () => {
        const board = openFor(PEOPLE.dispatcher);
        await deleteServiceRequest('SR-1', ORG_A);
        expect(h.fake.calls.filter((c) => c.table === 'service_requests').map((c) => c.op)).toEqual(['delete']);
        expect(requestSignals(board.sink)).toEqual([{ event: 'request_delete', payload: { requestId: 'SR-1' } }]);
    });

    it('a delete whose rows could not be read: off the board it is heard naming no request', async () => {
        const sinks = openEveryone();
        h.fake.failOn('service_requests', 1);
        await deleteServiceRequest('SR-1', ORG_A);
        expect(hearers(sinks, 'request_delete', { requestId: 'SR-1' })).toEqual(['boardResponder', 'dispatcher']);
        expect(hearers(sinks, 'request_delete', {})).toContain('requester');
    });
});

describe('what it costs (requests to the database per signal, tabs that re-read)', () => {
    it('no stream open: no read; only board streams: no read; one stream off the board: one read', async () => {
        await broadcastToOrg(ORG_A, 'request_update', { requestId: 'SR-1' });
        expect(factReads()).toBe(0);
        const a = openFor(PEOPLE.dispatcher);
        const b = openFor(PEOPLE.boardResponder);
        await broadcastToOrg(ORG_A, 'request_update', { requestId: 'SR-1' });
        expect(factReads()).toBe(0);
        expect(requestSignals(a.sink)).toHaveLength(1);
        expect(requestSignals(b.sink)).toHaveLength(1);
        // Another org's streams off the board ask nothing of this org's signal.
        openFor(PEOPLE.otherOrgDispatcher);
        openFor({ ...PEOPLE.requester, orgId: ORG_B, id: 22 });
        await broadcastToOrg(ORG_A, 'request_update', { requestId: 'SR-1' });
        expect(factReads()).toBe(0);
        openFor(PEOPLE.plainStaff);
        await broadcastToOrg(ORG_A, 'request_update', { requestId: 'SR-1' });
        expect(factReads()).toBe(1);
    });

    it('one change at the eight streams of org A: eight re-reads before (every stream heard it), four after (its readers)', async () => {
        const sinks = openEveryone();
        const orgA = Object.entries(sinks).filter(([n]) => PEOPLE[n].orgId === ORG_A);
        expect(orgA).toHaveLength(8);
        await broadcastToOrg(ORG_A, 'request_update', { requestId: 'SR-1' });
        const heard = orgA.filter(([, s]) => requestSignals(s).length > 0);
        expect(heard).toHaveLength(4);
        expect(factReads()).toBe(1);
    });
});

describe('parity: one rule for the read, the pre-read and the fan-out', () => {
    // Every viewer shape against both requests' rows: the stream's verdicts (the admission's) through the hub deliver the id
    // exactly when the request read's rule (canReadRequestBoard, readsAsResponder, readsRequest; lib/db.ts's by-id read asks
    // readsRequest) lets that viewer read the request.
    const FACTS = [
        { requesterId: 4, responderIds: [3, 8] },
        { requesterId: 6, responderIds: [] },
        { requesterId: null, responderIds: [4] },
    ];
    const VIEWERS: Array<{ id: number; roleId: number | null; permissions: string[] }> = [];
    for (const id of [3, 4, 6, 8, 30]) {
        for (const roleId of [2, CLIENT_ROLE, null]) {
            for (const permissions of [[], ['request:accept'], ['hr:view'], ['request:view:feedback']]) VIEWERS.push({ id, roleId, permissions });
        }
    }

    it.each([CLIENT_ROLE, null])('Client role %s: the hub delivers the id exactly when the read rule reads the request', (clientRoleId) => {
        for (const facts of FACTS) {
            for (const v of VIEWERS) {
                const one = new LiveHub();
                const { sink } = openFor({ ...v, orgId: ORG_A } as Who, clientRoleId, one);
                one.publish(`db-changes-${ORG_A}`, 'request_update', { requestId: 'SR-X' }, facts);
                const delivered = requestSignals(sink).some((f) => f.payload.requestId === 'SR-X');
                const reads = readsRequest({ viewerId: v.id, board: canReadRequestBoard(v, clientRoleId), crew: readsAsResponder(v, clientRoleId) }, facts);
                expect({ v, facts, delivered }).toEqual({ v, facts, delivered: reads });
                one.resetForTests();
            }
        }
    });

    it('the pre-read is asked by the fan-out\'s own first test: where no read is wanted, the fan-out without rows equals the fan-out with any', () => {
        // Every set of up to three streams over the verdict shapes: wantsRequestFacts false means each stream reads every request
        // on its verdict alone (readsEveryRequest), so the rows cannot change what it hears.
        const shapes = [
            { requestBoard: true, requestCrew: true }, { requestBoard: true, requestCrew: false },
            { requestBoard: false, requestCrew: true }, { requestBoard: false, requestCrew: false },
        ];
        const run = (picked: typeof shapes, facts: { requesterId: number | null; responderIds: number[] } | null) => {
            const hub = new LiveHub();
            const sinks = picked.map((shape, i) => {
                const sink = new FakeSink();
                hub.open(spec({ orgId: ORG_A, memberId: 40 + i, address: `198.51.100.${40 + i}`, ...shape }), sink);
                return sink;
            });
            const wants = hub.wantsRequestFacts(ORG_A);
            hub.publish(`db-changes-${ORG_A}`, 'request_update', { requestId: 'SR-X' }, facts);
            const out = sinks.map((s) => JSON.stringify(requestSignals(s)));
            hub.resetForTests();
            return { wants, out };
        };
        let checked = 0;
        for (let mask = 1; mask < 4 ** 3; mask++) {
            const picked = [mask % 4, Math.floor(mask / 4) % 4, Math.floor(mask / 16) % 4].map((k) => shapes[k]);
            const without = run(picked, null);
            expect(without.wants).toBe(!picked.every((s) => readsEveryRequest({ board: s.requestBoard })));
            if (without.wants) continue;
            for (const facts of [{ requesterId: 40, responderIds: [41, 42] }, { requesterId: null, responderIds: [] }]) {
                expect(run(picked, facts).out).toEqual(without.out);
            }
            checked++;
        }
        expect(checked).toBeGreaterThan(0);
    });
});
