import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A landed move writes its stamps and its movement row together, then the note, each write's error looked at
// =============================================================================
// The REAL updateRequestStatus over a row store whose every statement waits at a gate (tests/helpers/statementWaves.ts): all
// that is in flight is answered together, a wave at a time, so a wave is one round trip.
//
// Measured here, before (e879f09) and after, from the compare-and-set on: an Accept with a staff note was 4 round trips after
// it (accepted_at, triaged_at, the movement row, the note, one at a time) -> 2 (the two stamps and the movement row together,
// then the note); a Triage 2 -> 1; a move with no stamp and no note 1 -> 1.
//   - the note is written after the movement row, never beside it (it reads behind the movement);
//   - a stamp that cannot be written fails the call as it always did, once every write has answered, and the move is not told;
//   - a movement row or a note that cannot be written is logged and the move is told as before.

type Row = Record<string, unknown>;
const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Row[]>,
        inserted: [] as Array<{ table: string; payload: Row }>,
        fail: [] as Array<(table: string, verb: string, payload: Row) => boolean>,
    };
    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        let verb: 'select' | 'update' | 'insert' | null = null;
        let payload: Row = {};
        const matched = () => (state.rows[table] || []).filter((r) => preds.every(([c, v]) => (v === null ? r[c] == null : String(r[c]) === String(v))));
        const settle = (): { data: Row[] | null; error: { code: string } | null } => {
            if (state.fail.some((f) => f(table, verb ?? 'select', payload))) return { data: null, error: { code: 'XX000' } };
            if (verb === 'insert') {
                state.inserted.push({ table, payload });
                (state.rows[table] ||= []).push({ id: `ins-${state.inserted.length}`, ...payload });
                return { data: [payload], error: null };
            }
            const rows = matched();
            if (verb === 'update') for (const r of rows) Object.assign(r, payload);
            return { data: rows, error: null };
        };
        const one = () => Promise.resolve().then(settle).then((r) => ({ data: r.data?.[0] ?? null, error: r.error }));
        const builder: Record<string, unknown> = {
            select: () => { verb = verb ?? 'select'; return builder; },
            update: (p: Row) => { verb = 'update'; payload = p; return builder; },
            insert: (p: Row) => { verb = 'insert'; payload = p; return builder; },
            eq: (c: string, v: unknown) => { preds.push([c, v]); return builder; },
            is: (c: string, v: unknown) => { preds.push([c, v]); return builder; },
            in: () => builder, order: () => builder, limit: () => builder,
            maybeSingle: one,
            single: one,
            then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve().then(settle).then(res, rej),
        };
        return builder;
    }
    return {
        state,
        from: (t: string) => makeBuilder(t),
        notify: vi.fn().mockResolvedValue(undefined),
        broadcast: vi.fn(),
        warn: vi.fn(),
    };
});

vi.mock('../lib/db/commsVoice.js', () => ({ closeNetRoom: vi.fn(() => new Promise<void>(() => undefined)) }));
vi.mock('../lib/db/common.js', async () => {
    const { heldFrom } = await import('./helpers/statementWaves');
    return {
        supabase: { from: heldFrom(h.from) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
        broadcastToOrg: h.broadcast,
    };
});
vi.mock('../lib/db/notifications.js', () => ({ createNotification: h.notify, notify: h.notify }));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/users.js', () => ({ adminAdjustUserReputation: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/duty.js', () => ({ getDutyReading: vi.fn().mockResolvedValue({ mode: 'availability', onDutyCount: 1 }) }));
vi.mock('../lib/log.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/log.js')>();
    const child = () => ({ warn: h.warn, info: () => undefined, error: () => undefined, debug: () => undefined, child });
    return { ...actual, log: { ...actual.log, child } };
});

import { inWaves } from './helpers/statementWaves';
import { ServiceRequestStatus as S } from '../types';

const { updateRequestStatus } = await import('../lib/db/requests');

const ORG = 'org-1';
const REQ = 'SR-MOVE01';

function seed(status: S): void {
    h.state.rows = {
        service_requests: [{ id: REQ, organization_id: ORG, client_id: 42, service_type: 'Rescue', status, queued_reason: null, accepted_at: null, triaged_at: null }],
        status_history: [],
    };
    h.state.inserted = [];
    h.state.fail = [];
    h.notify.mockClear();
    h.broadcast.mockClear();
    h.warn.mockClear();
}

/** The round trips from the compare-and-set on (the first two are the read and the compare-and-set). */
const afterMove = (waves: string[][]) => waves.slice(2);
const history = () => h.state.inserted.filter((i) => i.table === 'status_history').map((i) => i.payload);

beforeEach(() => seed(S.Submitted));

describe('the writes after a landed move', () => {
    it('an Accept with a note: both stamps and the movement row in one round trip, then the note', async () => {
        const { waves } = await inWaves(() => updateRequestStatus(REQ, S.Accepted, 9, 'Taking it', undefined, undefined, ORG));
        const after = afterMove(waves);
        expect(after).toHaveLength(2);
        expect(after[0]).toEqual(['service_requests', 'service_requests', 'status_history']);
        expect(after[1]).toEqual(['status_history']);
        expect(history().map((p) => [p.note, p.client_visible])).toEqual([[null, true], ['Taking it', false]]);
        expect(h.state.rows.service_requests[0]).toMatchObject({ status: S.Accepted, accepted_at: expect.any(String), triaged_at: expect.any(String) });
        expect(h.notify).toHaveBeenCalledTimes(1);
    });

    it('a Triage: its stamp beside the movement row; a move with neither stamp nor note writes the movement alone', async () => {
        const triaged = await inWaves(() => updateRequestStatus(REQ, S.Triaged, 9, undefined, undefined, undefined, ORG));
        expect(afterMove(triaged.waves)).toEqual([['service_requests', 'status_history']]);
        seed(S.Accepted);
        const started = await inWaves(() => updateRequestStatus(REQ, S.InProgress, 9, undefined, undefined, undefined, ORG));
        expect(afterMove(started.waves)).toEqual([['status_history']]);
    });

    it('a stamp that cannot be written fails the call once every write has answered: nobody is told', async () => {
        h.state.fail.push((t, verb, p) => t === 'service_requests' && verb === 'update' && 'accepted_at' in p);
        await expect(updateRequestStatus(REQ, S.Accepted, 9, 'Taking it', undefined, undefined, ORG)).rejects.toThrow('Failed to stamp acceptance');
        // The triage stamp and the movement row answered beside it; the note and the notice did not follow.
        expect(h.state.rows.service_requests[0].triaged_at).toEqual(expect.any(String));
        expect(history().map((p) => p.note)).toEqual([null]);
        expect(h.notify).not.toHaveBeenCalled();
        expect(h.broadcast).not.toHaveBeenCalled();
    });

    it('a movement row or a note that cannot be written is logged, and the move is told as before', async () => {
        h.state.fail.push((t) => t === 'status_history');
        await expect(updateRequestStatus(REQ, S.Accepted, 9, 'Taking it', undefined, undefined, ORG)).resolves.toBeUndefined();
        const said = h.warn.mock.calls.map((c) => c[0]);
        expect(said).toContain('updateRequestStatus: the movement row could not be written');
        expect(said).toContain('updateRequestStatus: the staff note could not be written');
        for (const c of h.warn.mock.calls.filter((x) => String(x[0]).startsWith('updateRequestStatus: the'))) expect(c[1]).toEqual({ organizationId: ORG, requestId: REQ, code: 'XX000' });
        expect(h.notify).toHaveBeenCalledTimes(1);
        expect(h.broadcast).toHaveBeenCalled();
    });
});
