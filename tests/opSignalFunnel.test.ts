import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The operation signal funnel: every operation writer signals through lib/db/ops.ts broadcastOpChange AFTER its write, and
// one wave decides every org it reaches (lib/db/opSignal.ts decideOperationSignal: the row in its host org with its ally
// links embedded, beside its markers' head-only count). The decision is the per-signal path's own rule (operationRowOpen), so
// the two cannot drift: this file drives both over every case and asks the same answer of each, then proves a verdict cannot
// be forged and measures the waves.
//
// Measured (tests/helpers/statementWaves.ts over tests/helpers/fakePostgrest.ts, the select projected):
//   one signal, a host operation:  3 statements in 3 waves -> 2 statements in 1 wave
//   one signal, a joint operation with an accepted ally and a pending invitee: 10 statements in 6 waves -> 2 in 1
//   a save (operation:set_live_status, warm access cache): 5 waves -> 3, its actor read the full member select
//     (USER_SELECT_QUERY, 1,925 characters of columns and embeds; 3.5 to 10 KB a row, perf/new-since-pass rowbytes)
//     -> `name` alone, beside the write
// Mutation-proved: the funnel deciding by its own copy of the rule (the clearance check dropped from it) turns the parity
// red; broadcastToOrg trusting any object as a verdict turns the forgery cases red.
// =============================================================================

type Row = Record<string, unknown>;
type Fake = { supabase: { from(t: string): unknown }; tables: Record<string, Row[]>; project: boolean; children: Record<string, string>; failOn(t: string, n: number, code?: string): void };
const h = vi.hoisted(() => ({ fake: null as null | Fake, selects: [] as Array<{ table: string; cols: string }> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { heldFrom } = await import('./helpers/statementWaves');
    const from = (table: string) => {
        const b = h.fake!.supabase.from(table) as Record<string, unknown>;
        // The fake has no insert: the log line's write answers as written.
        b.insert = () => {
            const done = { data: null, error: null };
            const q: Record<string, unknown> = { select: () => q, single: async () => done, maybeSingle: async () => done, then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(done).then(ok, bad) };
            return q;
        };
        const select = b.select as (c?: string, o?: unknown) => unknown;
        b.select = (cols?: string, opts?: unknown) => { h.selects.push({ table, cols: String(cols ?? '') }); return select(cols, opts); };
        return b;
    };
    return {
        supabase: { from: heldFrom(from), rpc: async () => ({ data: null, error: null }) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
const { inWaves } = await import('./helpers/statementWaves');
const { broadcastOpChange, updateParticipantLiveStatus, removeAllyFromOperation } = await import('../lib/db/ops');
const { broadcastToOrg } = await import('../lib/db/common');
const { decideOperationSignal } = await import('../lib/db/opSignal');
const { capturedRealtimeSignals, resetRealtimeCapture } = await import('./helpers/realtimeCapture');

const HOST = 'a0000000-0000-4000-8000-00000000000a';
const ALLY = 'b0000000-0000-4000-8000-00000000000b';
const INVITEE = 'c0000000-0000-4000-8000-00000000000c';
const STRANGER = 'e0000000-0000-4000-8000-00000000000e';
const OP = 'd0000000-0000-4000-8000-000000000001';
const OTHER_OP = 'd0000000-0000-4000-8000-000000000002';
const ME = 501;

const openRow = (): Row => ({ id: OP, organization_id: HOST, is_joint: true, clearance_level: 0, is_special: false, status: 'Active' });

function seed(arrange: (f: Fake) => void = () => undefined): Fake {
    const f = makeFakePostgrest() as unknown as Fake;
    f.project = true;
    f.children = { operations: 'operation_id' };
    f.tables.operations = [openRow(), { id: OTHER_OP, organization_id: HOST, is_joint: false, clearance_level: 3, is_special: false, status: 'Active' }];
    f.tables.operation_limiting_markers = [];
    f.tables.operation_allied_orgs = [
        { id: 1, operation_id: OP, organization_id: ALLY, accepted: true },
        { id: 2, operation_id: OP, organization_id: INVITEE, accepted: false },
    ];
    f.tables.operation_participants = [{ operation_id: OP, user_id: ME, live_status: null }];
    f.tables.users = [{ id: ME, organization_id: HOST, name: 'Hana Host', role_id: 2 }];
    arrange(f);
    h.fake = f;
    return f;
}

beforeEach(() => { seed(); resetRealtimeCapture(); h.selects = []; });

const sentByOrg = (): Record<string, Row[]> => {
    const out: Record<string, Row[]> = {};
    for (const s of capturedRealtimeSignals().filter((x) => x.event === 'operation_update')) {
        const org = s.channel.replace(/^db-(staff|changes)-/, '');
        (out[org] ??= []).push(s.payload as Row);
    }
    return out;
};

const CASES: Array<[string, (f: Fake) => void]> = [
    ['open', () => undefined],
    ['Scheduled', (f) => { f.tables.operations[0].status = 'Scheduled'; }],
    ['Concluded', (f) => { f.tables.operations[0].status = 'Concluded'; }],
    ['a clearance above none', (f) => { f.tables.operations[0].clearance_level = 2; }],
    ['a limiting marker', (f) => { f.tables.operation_limiting_markers = [{ operation_id: OP, marker_id: 7 }]; }],
    ['PIN', (f) => { f.tables.operations[0].is_special = true; }],
    ['a draft (Planning)', (f) => { f.tables.operations[0].status = 'Planning'; }],
    ['a status this does not know', (f) => { f.tables.operations[0].status = null; }],
    ['the markers count failed', (f) => { f.failOn('operation_limiting_markers', 1); }],
];

describe('the funnel decides every org as the per-signal path does (one rule, operationRowOpen)', () => {
    it.each(CASES)('%s: the host, the accepted ally and the pending invitee hear the same from both paths', async (_label, arrange) => {
        seed(arrange);
        resetRealtimeCapture();
        await broadcastOpChange(OP, HOST);
        const funnel = sentByOrg();
        // The per-signal path, org by org, its reads made at the publish (fresh fakes so a failure lands on its first read too).
        const perSignal: Record<string, Row[]> = {};
        for (const org of [HOST, ALLY, INVITEE]) {
            seed(arrange);
            resetRealtimeCapture();
            await broadcastToOrg(org, 'operation_update', { operationId: OP });
            perSignal[org] = sentByOrg()[org];
        }
        expect(funnel).toEqual(perSignal);
        expect(Object.keys(funnel).sort()).toEqual([HOST, ALLY, INVITEE].sort());
    });

    it('the open case names it to the host and the accepted ally only', async () => {
        await broadcastOpChange(OP, HOST);
        expect(sentByOrg()).toEqual({ [HOST]: [{ operationId: OP }], [ALLY]: [{ operationId: OP }], [INVITEE]: [{}] });
    });

    it('no row (a delete, its links gone with it): the host hears {}, no ally is told, never a throw', async () => {
        seed((f) => { f.tables.operations = []; });
        await broadcastOpChange(OP, HOST);
        expect(sentByOrg()).toEqual({ [HOST]: [{}] });
    });

    it('a row read that FAILED decides nothing: today\'s per-org path, every ally link told, each signal read at the publish', async () => {
        // The funnel's one read fails; the fallback reads the links on their own and each org's signal is shaped by its own read.
        seed((f) => f.failOn('operations', 1));
        const verdict = await decideOperationSignal(OP, HOST);
        expect(verdict.decided).toBe(false);
        seed((f) => f.failOn('operations', 1));
        resetRealtimeCapture();
        await broadcastOpChange(OP, HOST);
        expect(sentByOrg()).toEqual({ [HOST]: [{ operationId: OP }], [ALLY]: [{ operationId: OP }], [INVITEE]: [{}] });
        // And a failed links read as well still tells the host.
        seed((f) => { f.failOn('operations', 1); f.failOn('operation_allied_orgs', 1); });
        resetRealtimeCapture();
        await broadcastOpChange(OP, HOST);
        expect(Object.keys(sentByOrg())).toContain(HOST);
    });

    it('an undecided verdict is never trusted: a signal carrying one is read as before', async () => {
        // An open operation whose funnel read failed: trusting the undecided verdict (no org open) would send {}; the signal's
        // own read at the publish finds it open and names it.
        seed((f) => f.failOn('operations', 1));
        const verdict = await decideOperationSignal(OP, HOST);
        expect(verdict.openTo.size).toBe(0);
        resetRealtimeCapture();
        await broadcastToOrg(HOST, 'operation_update', { operationId: OP }, { operationVerdict: verdict });
        expect(sentByOrg()).toEqual({ [HOST]: [{ operationId: OP }] });
    });

    it('the read is scoped to the host org it is handed: an org that is not the host reads no row and is told {}', async () => {
        await broadcastOpChange(OP, STRANGER);
        expect(sentByOrg()).toEqual({ [STRANGER]: [{}] });
        const ops = h.selects.filter((s) => s.table === 'operations');
        expect(ops).toHaveLength(1);
    });
});

describe('a verdict cannot be forged or carried to another operation', () => {
    it('an object the funnel did not make is ignored: the signal is read as before', async () => {
        const forged = Object.freeze({ operationId: OTHER_OP, orgs: [HOST], openTo: new Set([HOST]) });
        await broadcastToOrg(HOST, 'operation_update', { operationId: OTHER_OP }, { operationVerdict: forged as never });
        expect(sentByOrg()).toEqual({ [HOST]: [{}] });
    });

    it("the funnel's verdict for one operation decides nothing for another", async () => {
        const verdict = await decideOperationSignal(OP, HOST);
        expect(verdict.openTo.has(HOST)).toBe(true);
        await broadcastToOrg(HOST, 'operation_update', { operationId: OTHER_OP }, { operationVerdict: verdict });
        expect(sentByOrg()).toEqual({ [HOST]: [{}] });
    });

    it('a verdict is frozen: its orgs cannot be widened after it is made', async () => {
        const verdict = await decideOperationSignal(OP, HOST);
        expect(Object.isFrozen(verdict)).toBe(true);
        expect(() => { (verdict.orgs as string[]).push(STRANGER); }).toThrow();
    });
});

describe('the waves (measured)', () => {
    it('one signal: the row, the markers count and the copies in ONE wave, two statements, host or joint', async () => {
        seed((f) => { f.tables.operations[0].is_joint = false; f.tables.operation_allied_orgs = []; });
        const host = await inWaves(() => broadcastOpChange(OP, HOST));
        expect(host.waves).toEqual([['operation_limiting_markers', 'operations']]);
        seed();
        const joint = await inWaves(() => broadcastOpChange(OP, HOST));
        expect(joint.waves).toEqual([['operation_limiting_markers', 'operations']]);
    });

    it('a save: the actor name beside the write, the signal one wave after the log line (5 waves to 3)', async () => {
        await updateParticipantLiveStatus(OP, ME, 'Engaged', HOST);
        h.selects = [];
        resetRealtimeCapture();
        const save = await inWaves(() => updateParticipantLiveStatus(OP, ME, 'Engaged', HOST));
        expect(save.waves).toEqual([['operation_participants', 'users'], ['operation_log_entries'], ['operation_limiting_markers', 'operations']]);
        // The actor read is the name alone, never the full member select.
        expect(h.selects.filter((s) => s.table === 'users').map((s) => s.cols)).toEqual(['name']);
        expect(sentByOrg()[HOST]).toEqual([{ operationId: OP }]);
    });
});
