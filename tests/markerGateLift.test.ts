import { describe, it, expect } from 'vitest';
import { applyMarkerGate, markerGateOf, unheldMarkerEmbed, UNHELD_MARKER_ALIAS, type MarkerGate } from '../lib/db/markerGate';
import { makeRecordDb } from './fixtures/personnelRecordDb';

// =============================================================================
// The limiting-marker anti-join, lifted out of lib/db/intel.ts for the member record
// =============================================================================
// One rule, two readers: intel's list/search and the record's operations
// (tests/personnelRecordSections.test.ts). Here the helper itself: what it sends, and — run through a
// PostgREST-shaped fake — what the database keeps.

function recorder() {
    const calls: Array<[string, ...unknown[]]> = [];
    const q = {
        not: (...a: unknown[]) => { calls.push(['not', ...a]); return q; },
        is: (...a: unknown[]) => { calls.push(['is', ...a]); return q; },
    };
    return { q, calls };
}

describe('the gate a viewer gets', () => {
    it('a bypass viewer is not gated at all', () => {
        const { q, calls } = recorder();
        applyMarkerGate(q, markerGateOf(true, [{ id: 3 }]));
        expect(calls).toEqual([]);
    });

    it('held markers: the unheld embed is filtered to markers outside the set, and must come back empty', () => {
        const { q, calls } = recorder();
        applyMarkerGate(q, markerGateOf(false, [{ id: 5 }, { id: 3 }, { id: 5 }]));
        expect(calls).toEqual([['not', 'unheld.marker_id', 'in', '(5,3)'], ['is', 'unheld', null]]);
    });

    it('nothing held: no not.in leg, so any marked record drops', () => {
        const { q, calls } = recorder();
        applyMarkerGate(q, markerGateOf(false, []));
        expect(calls).toEqual([['is', 'unheld', null]]);
    });

    it('only safe integers are ever interpolated (anything else only narrows)', () => {
        const gate = markerGateOf(false, [{ id: 3 }, { id: '4) or (1=1' }, { id: 1.5 }, { id: Number.MAX_SAFE_INTEGER + 2 }, null, {}]) as Extract<MarkerGate, { bypass: false }>;
        expect(gate.held).toEqual([3]);
    });

    it('the embed is the aliased marker-link relation', () => {
        expect(UNHELD_MARKER_ALIAS).toBe('unheld');
        expect(unheldMarkerEmbed('operation_limiting_markers')).toBe('unheld:operation_limiting_markers(marker_id)');
        expect(unheldMarkerEmbed('intel_report_limiting_markers')).toBe('unheld:intel_report_limiting_markers(marker_id)');
    });
});

describe('what the database keeps (through the fake)', () => {
    const run = async (gate: MarkerGate): Promise<string[]> => {
        const db = makeRecordDb();
        db.state.tables.operations = ['plain', 'held3', 'held3and5', 'unheld9'].map((id) => ({ id, organization_id: 'o', name: id, created_at: '2026-01-01T00:00:00.000Z' }));
        db.state.tables.operation_limiting_markers = [
            { operation_id: 'held3', marker_id: 3 },
            { operation_id: 'held3and5', marker_id: 3 }, { operation_id: 'held3and5', marker_id: 5 },
            { operation_id: 'unheld9', marker_id: 9 }, { operation_id: 'unheld9', marker_id: 3 },
        ];
        const select = gate.bypass ? 'id' : `id, ${unheldMarkerEmbed('operation_limiting_markers')}`;
        type Chain = { select: (s: string) => Chain; eq: (c: string, v: unknown) => Chain };
        const from = db.client.from('operations') as unknown as Chain;
        const q = from.select(select).eq('organization_id', 'o') as unknown as Parameters<typeof applyMarkerGate>[0];
        const { data, error } = await (applyMarkerGate(q, gate) as unknown as PromiseLike<{ data: Array<{ id: string }> | null; error: unknown }>);
        if (error) throw new Error(JSON.stringify(error));
        return (data ?? []).map((r) => r.id).sort();
    };

    it('holding 3 and 5 keeps everything but the record that also needs 9 (AND-all)', async () => {
        expect(await run(markerGateOf(false, [{ id: 3 }, { id: 5 }]))).toEqual(['held3', 'held3and5', 'plain']);
    });

    it('holding 3 keeps the unmarked record and the one that needs only 3', async () => {
        expect(await run(markerGateOf(false, [{ id: 3 }]))).toEqual(['held3', 'plain']);
    });

    it('holding nothing keeps only the unmarked record', async () => {
        expect(await run(markerGateOf(false, []))).toEqual(['plain']);
    });

    it('a bypass viewer keeps every record', async () => {
        expect(await run(markerGateOf(true, []))).toEqual(['held3', 'held3and5', 'plain', 'unheld9']);
    });
});
