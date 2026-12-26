import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// What an org signal about an operation or a request may name, through the real broadcastToOrg into the suite's signal
// sink (lib/db/opSignal.ts).
//   - operation_update names its operation only when it is open (no clearance, no limiting marker, not PIN, not a draft)
//     and only to the host's streams or an accepted ally's; a restricted one, a read that failed, a row gone and a pending
//     invitee's streams hear it id-less, so a member the projection hides never holds its id;
//   - operation_alert names its alert alone, never the operation;
//   - request_update and request_delete name their request alone: no status, client or actor, whatever the emitter passed
//     (whom the hub hands them to, the request's readers alone, is tests/liveRequestAddressed.test.ts);
//   - new_request names its request alone, on the staff topic, and the hub hands it to the request board's readers alone
//     (lib/liveWire.ts REQUEST_BOARD_EVENTS): no Client stream hears another member's request raised, a responder off
//     staff still does, and no stream hears its requester or service type.
// Mutation-proved: each restriction check dropped from operationOpenForSignal turns its row red; the ally check dropped
// turns the pending invitee red; the alert and request shapes passed through turn theirs red.
// =============================================================================

type Row = Record<string, unknown>;
const w = vi.hoisted(() => ({
    operations: [] as Row[],
    markers: [] as Row[],
    allies: [] as Row[],
    fail: null as null | string,
    reads: [] as string[],
}));

vi.mock('../lib/supabaseServer.js', () => {
    const answer = (table: string, filters: Array<[string, unknown]>) => {
        w.reads.push(table);
        if (w.fail === table) return { data: null, count: null, error: { code: 'XX000', message: 'down' } };
        const src = table === 'operations' ? w.operations : table === 'operation_limiting_markers' ? w.markers : table === 'operation_allied_orgs' ? w.allies : [];
        const rows = src.filter((r) => filters.every(([k, v]) => r[k] === v));
        return { data: rows, count: rows.length, error: null };
    };
    const from = (table: string) => {
        const filters: Array<[string, unknown]> = [];
        const q = {
            select: () => q,
            eq: (k: string, v: unknown) => { filters.push([k, v]); return q; },
            maybeSingle: async () => { const a = answer(table, filters); return { data: a.error ? null : (a.data?.[0] ?? null), error: a.error }; },
            then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(answer(table, filters)).then(ok, bad),
        };
        return q;
    };
    return { supabase: { from }, handleSupabaseError: () => undefined };
});

const { broadcastToOrg } = await import('../lib/db/common');
const { capturedRealtimeSignals, resetRealtimeCapture, routeRealtimeSignals } = await import('./helpers/realtimeCapture');
const { LiveHub } = await import('../lib/live/hub');
const { FakeSink, spec } = await import('./helpers/liveSink');

const HOST = '0b0e0000-0000-4000-8000-0000000000a1';
const ALLY = '0b0e0000-0000-4000-8000-0000000000a2';
const INVITEE = '0b0e0000-0000-4000-8000-0000000000a3';
const OP = 'aaaaaaaa-5173-4019-8111-000000000019';
const open = (): Row => ({ id: OP, organization_id: HOST, clearance_level: 0, is_special: false, status: 'Scheduled' });

const sent = (event: string) => capturedRealtimeSignals().filter((s) => s.event === event).map((s) => ({ channel: s.channel, payload: s.payload }));

beforeEach(() => {
    resetRealtimeCapture();
    w.operations = [open()];
    w.markers = [];
    w.allies = [
        { operation_id: OP, organization_id: ALLY, accepted: true },
        { operation_id: OP, organization_id: INVITEE, accepted: false },
    ];
    w.fail = null;
    w.reads = [];
});

describe('operation_update names an open operation, to the host and an accepted ally', () => {
    it.each(['Scheduled', 'Active', 'Concluded'])('%s, no clearance, no marker, not PIN: the id, on the staff stream', async (status) => {
        w.operations = [{ ...open(), status }];
        await broadcastToOrg(HOST, 'operation_update', { operationId: OP, extra: 'x' });
        expect(sent('operation_update')).toEqual([{ channel: `db-staff-${HOST}`, payload: { operationId: OP } }]);
    });

    it('an accepted ally hears the id too', async () => {
        await broadcastToOrg(ALLY, 'operation_update', { operationId: OP });
        expect(sent('operation_update')).toEqual([{ channel: `db-staff-${ALLY}`, payload: { operationId: OP } }]);
    });
});

describe('a restricted operation, or one that cannot be told, signals with no id', () => {
    const cases: Array<[string, () => void]> = [
        ['a clearance above none', () => { w.operations = [{ ...open(), clearance_level: 2 }]; }],
        ['a limiting marker', () => { w.markers = [{ operation_id: OP, marker_id: 7 }]; }],
        ['PIN', () => { w.operations = [{ ...open(), is_special: true }]; }],
        ['a draft (Planning)', () => { w.operations = [{ ...open(), status: 'Planning' }]; }],
        ['a status this does not know', () => { w.operations = [{ ...open(), status: null }]; }],
        ['the operation read failed', () => { w.fail = 'operations'; }],
        ['the marker read failed', () => { w.fail = 'operation_limiting_markers'; }],
        ['no row (a delete)', () => { w.operations = []; }],
    ];
    it.each(cases)('%s: {} on the host staff stream', async (_label, arrange) => {
        arrange();
        await broadcastToOrg(HOST, 'operation_update', { operationId: OP });
        expect(sent('operation_update')).toEqual([{ channel: `db-staff-${HOST}`, payload: {} }]);
    });

    it("a pending invitee's streams hear it with no id; so does an org that is no ally, and a failed ally read", async () => {
        await broadcastToOrg(INVITEE, 'operation_update', { operationId: OP });
        await broadcastToOrg('0b0e0000-0000-4000-8000-0000000000a4', 'operation_update', { operationId: OP });
        w.fail = 'operation_allied_orgs';
        await broadcastToOrg(ALLY, 'operation_update', { operationId: OP });
        expect(sent('operation_update').map((s) => s.payload)).toEqual([{}, {}, {}]);
    });

    it('a signal naming no operation reads nothing and stays id-less', async () => {
        await broadcastToOrg(HOST, 'operation_update', {});
        await broadcastToOrg(HOST, 'operation_update', { operationId: 42 });
        expect(sent('operation_update').map((s) => s.payload)).toEqual([{}, {}]);
        expect(w.reads).toEqual([]);
    });
});

describe('operation_alert, request_update and request_delete name their own record alone', () => {
    it("an alert carries its alert's id, never the operation's, whatever the operation", async () => {
        w.operations = [{ ...open(), clearance_level: 3 }];
        await broadcastToOrg(HOST, 'operation_alert', { alertId: 'al-1', operationId: OP, message: 'Push now.' });
        expect(sent('operation_alert')).toEqual([{ channel: `db-staff-${HOST}`, payload: { alertId: 'al-1' } }]);
        expect(w.reads).toEqual([]);
    });

    it('request_update is exactly { requestId } on the base stream, whatever the emitter passed', async () => {
        await broadcastToOrg(HOST, 'request_update', { requestId: 'SR-AB12CD', status: 'Refused', clientId: 6111, updatedBy: 1111 });
        await broadcastToOrg(HOST, 'request_update', {});
        expect(sent('request_update')).toEqual([
            { channel: `db-changes-${HOST}`, payload: { requestId: 'SR-AB12CD' } },
            { channel: `db-changes-${HOST}`, payload: {} },
        ]);
    });

    it('request_delete is exactly { requestId } on the base stream, whatever the emitter passed', async () => {
        await broadcastToOrg(HOST, 'request_delete', { requestId: 'SR-AB12CD', clientId: 6111, responders: [1111] });
        expect(sent('request_delete')).toEqual([{ channel: `db-changes-${HOST}`, payload: { requestId: 'SR-AB12CD' } }]);
    });
});

describe('new_request names its request alone, to the request board\'s readers', () => {
    it('exactly { id } on the staff topic, whatever the emitter passed', async () => {
        await broadcastToOrg(HOST, 'new_request', { id: 'SR-AB12CD', serviceType: 'medical', clientId: 6111 });
        await broadcastToOrg(HOST, 'new_request', { id: { nested: 1 } });
        expect(sent('new_request')).toEqual([
            { channel: `db-staff-${HOST}`, payload: { id: 'SR-AB12CD' } },
            { channel: `db-staff-${HOST}`, payload: {} },
        ]);
        expect(w.reads).toEqual([]);
    });

    it('through the real hub: the board\'s readers hear the id alone, a responder off staff included; a Client and a staff stream off the board hear nothing', async () => {
        const hub = new LiveHub();
        try {
            const client = new FakeSink();
            const staffOffBoard = new FakeSink();
            const responder = new FakeSink();
            const dispatcher = new FakeSink();
            hub.open(spec({ orgId: HOST, memberId: 6111, staff: false, requestBoard: false, client: true }), client);
            hub.open(spec({ orgId: HOST, memberId: 1111, staff: true, requestBoard: false, address: '198.51.100.2' }), staffOffBoard);
            hub.open(spec({ orgId: HOST, memberId: 2222, staff: false, requestBoard: true, address: '198.51.100.3' }), responder);
            hub.open(spec({ orgId: HOST, memberId: 3333, staff: true, requestBoard: true, address: '198.51.100.4' }), dispatcher);
            routeRealtimeSignals((s) => hub.publish(s.channel, s.event, s.payload));
            await broadcastToOrg(HOST, 'new_request', { id: 'SR-AB12CD', serviceType: 'medical', clientId: 6111 });
            expect(client.signals()).toEqual([]);
            expect(staffOffBoard.signals()).toEqual([]);
            expect(responder.signals()).toEqual([{ event: 'new_request', payload: { id: 'SR-AB12CD' } }]);
            expect(dispatcher.signals()).toEqual([{ event: 'new_request', payload: { id: 'SR-AB12CD' } }]);
        } finally {
            routeRealtimeSignals(null);
            hub.resetForTests();
        }
    });
});
