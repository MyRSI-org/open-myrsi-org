import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// `public_openings`, the door's UNAUTHENTICATED openings read.
//
// The payload is exactly the allowlist — the opaque id, the title, the department — whatever else a row carries
// (the description, the requirements, the poster, the position, its seats, the reader's label, the internal id).
// The read lists only this org's open vacancies taking applications whose position is advertised externally or
// both and that have not closed, capped; pickPublicOpenings drops a row the filters let through by mistake.
// =============================================================================

const h = vi.hoisted(() => ({
    rows: [] as Array<Record<string, unknown>>,
    reads: [] as Array<{ table: string; cols: string; calls: Array<[string, ...unknown[]]> }>,
    error: null as null | { code: string },
}));

vi.mock('../lib/db/common', () => {
    const from = (table: string) => {
        const rec = { table, cols: '', calls: [] as Array<[string, ...unknown[]]> };
        const b: Record<string, unknown> = {};
        b.select = (cols: string) => { rec.cols = cols; h.reads.push(rec); return b; };
        for (const m of ['eq', 'in', 'or', 'order', 'limit', 'is', 'not', 'gt', 'gte']) {
            b[m] = (...args: unknown[]) => { rec.calls.push([m, ...args]); return b; };
        }
        b.then = (resolve: (v: unknown) => unknown) => resolve(h.error ? { data: null, error: h.error } : { data: h.rows, error: null });
        return b;
    };
    return {
        supabase: { from, rpc: async () => ({ data: [], error: null }) },
        handleSupabaseError: () => {},
        safeFetch: async () => [],
        broadcastToOrg: () => {},
        getSystemRoles: async () => ({}),
    };
});

import { getPublicOpeningsForOrg, pickPublicOpenings, PUBLIC_OPENINGS_LIMIT } from '../lib/db/public';
import { opaqueId } from '../lib/publicId';

const ORG = '00000000-0000-4000-8000-0000000000a1';
const NOW = Date.UTC(2026, 9, 15, 12, 0, 0);

/** A row carrying everything an hr_job_postings row (and its position) could. */
const row = (id: string, over: Record<string, unknown> = {}) => ({
    id, title: `Title ${id.slice(-1)}`, department: 'Medical', closes_at: null,
    description: 'INTERNAL-BRIEF', requirements: ['INTERNAL-REQ'], created_by_id: 7, organization_id: ORG, position_id: 61,
    seats: 2, commitment: 'Two ops a week', reader_label: 'Medic', mode: 'open', status: 'Open',
    position: { advertise: 'external', name: 'POSITION-NAME', id: 61 },
    ...over,
});

beforeEach(() => {
    h.rows = [];
    h.reads = [];
    h.error = null;
});

describe('publicOpeningsAllowlist — the unauthenticated payload is exactly the allowlist', () => {
    it('rebuilds each opening as { id (opaque), title, department, readerLabel } and nothing else', () => {
        const out = pickPublicOpenings([row('job-uuid-1'), row('job-uuid-2', { position: { advertise: 'both' }, department: 'Ops' })], NOW);
        expect(out).toEqual([
            { id: opaqueId('job-uuid-1'), title: 'Title 1', department: 'Medical', readerLabel: 'Medic' },
            { id: opaqueId('job-uuid-2'), title: 'Title 2', department: 'Ops', readerLabel: 'Medic' },
        ]);
        for (const o of out) expect(Object.keys(o).sort()).toEqual(['department', 'id', 'readerLabel', 'title']);
        const wire = JSON.stringify(out);
        for (const leak of ['job-uuid', 'INTERNAL', 'POSITION-NAME', 'Two ops', 'reader_label', 'seats', 'created_by']) {
            expect(wire).not.toContain(leak);
        }
    });

    it('drops a row whose position is not advertised externally, or that has closed (belt and braces)', () => {
        const out = pickPublicOpenings([
            row('a', { position: { advertise: 'internal' } }),
            row('b', { position: { advertise: 'none' } }),
            row('c', { position: null }),
            row('d', { closes_at: new Date(NOW - 1).toISOString() }),
            row('e', { closes_at: new Date(NOW + 86_400_000).toISOString() }),
        ], NOW);
        expect(out.map((o) => o.title)).toEqual(['Title e']);
    });

    it('the read is org-scoped, open, by application, advertised outward, not closed, capped — and its rows go through the allowlist', async () => {
        h.rows = [row('job-uuid-1'), row('job-uuid-2', { position: { advertise: 'internal' } })];
        const out = await getPublicOpeningsForOrg(ORG);
        expect(out).toEqual([{ id: opaqueId('job-uuid-1'), title: 'Title 1', department: 'Medical', readerLabel: 'Medic' }]);
        const read = h.reads.find((r) => r.table === 'hr_job_postings');
        expect(read?.cols).toBe('id, title, department, closes_at, reader_label, position:personnel_positions!inner(advertise)');
        expect(read?.calls).toContainEqual(['eq', 'organization_id', ORG]);
        expect(read?.calls).toContainEqual(['eq', 'status', 'Open']);
        expect(read?.calls).toContainEqual(['eq', 'mode', 'open']);
        expect(read?.calls).toContainEqual(['in', 'position.advertise', ['external', 'both']]);
        const or = read?.calls.find((c) => c[0] === 'or');
        expect(String(or?.[1])).toMatch(/^closes_at\.is\.null,closes_at\.gt\.\d{4}-\d{2}-\d{2}T/);
        expect(read?.calls).toContainEqual(['limit', PUBLIC_OPENINGS_LIMIT]);
    });

    it('fails closed on a missing org, and a failed read lists nothing (the door stays up)', async () => {
        await expect(getPublicOpeningsForOrg('')).rejects.toThrow(/organizationId is required/);
        h.error = { code: '42703' };
        h.rows = [row('job-uuid-1')];
        expect(await getPublicOpeningsForOrg(ORG)).toEqual([]);
    });
});
