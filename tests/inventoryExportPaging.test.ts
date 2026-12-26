import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// exportInventoryCsv pages until the server stops giving rows
// =============================================================================
// The loop then carried a short-page break — `if (page.length < want) break;` —
// justified by listInventory's own JS clamp never returning fewer rows than
// asked for.
//
// That reasoning is about OUR clamp, and the clamp is not the only ceiling in the
// path. PostgREST enforces a server-side max-rows of its own, so a request for
// 1000 can come back with 500 rows and NO error. On such a page the loop exited
// with `truncated` still false: no warning, no notice row, and a file that looks
// like the complete armoury inventory but is not.
//
// The loop now advances by the rows actually received and stops only on an EMPTY
// page — the same rule exportLedgerCsv states in its own comment.

const h = vi.hoisted(() => ({
    /** Total inventory rows the fake database holds. */
    total: 0,
    /** PostgREST's server-side max-rows: the ceiling OUR clamp does not know about. */
    serverMaxRows: 1000,
    /** Every (offset, limit) the exporter actually asked for. */
    requests: [] as Array<{ offset: number; limit: number; returned: number }>,
}));

vi.mock('../lib/supabaseServer.js', () => {
    const makeBuilder = (table: string) => {
        let from = 0;
        let to = -1;
        const settle = () => {
            if (table !== 'quartermaster_inventory') return { data: [], error: null };
            const limit = to - from + 1;
            const available = Math.max(0, h.total - from);
            const returned = Math.max(0, Math.min(limit, h.serverMaxRows, available));
            h.requests.push({ offset: from, limit, returned });
            const rows = Array.from({ length: returned }, (_, i) => ({
                id: from + i + 1,
                organization_id: '00000000-0000-4000-8000-000000000001',
                catalog_id: null,
                custom_name: `item-${from + i + 1}`,
                location_id: null,
                condition: 'pristine',
                acquired_at: '2026-01-01T00:00:00Z',
                notes: null,
                is_archived: false,
                created_at: '2026-01-01T00:00:00Z',
            }));
            return { data: rows, error: null };
        };
        const b: Record<string, unknown> = {
            select: () => b, eq: () => b, in: () => b, or: () => b, ilike: () => b,
            contains: () => b, order: () => b, limit: () => b,
            range: (f: number, t: number) => { from = f; to = t; return b; },
            then: (resolve: (v: unknown) => unknown) => resolve(settle()),
        };
        return b;
    };
    return {
        supabase: { from: (t: string) => makeBuilder(t) },
        handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw new Error('db error'); },
    };
});

const ORG = '00000000-0000-4000-8000-000000000001';

const { exportInventoryCsv } = await import('../lib/db/quartermaster');

/** CSV data rows: everything after the header, excluding the notice row. */
const dataRows = (csv: string) =>
    csv.trim().split('\n').slice(1).filter(line => !line.includes('TRUNCATED'));

beforeEach(() => {
    h.requests = [];
    h.serverMaxRows = 1000;
    h.total = 0;
});

describe('a short page is not the end of the inventory', () => {
    it('keeps paging when the server caps a page below what was asked for', async () => {
        // 1200 items, a server that never returns more than 500 at a time. The
        // short-page break stopped at the first page and wrote a 500-row file with
        // nothing saying it was partial.
        h.total = 1200;
        h.serverMaxRows = 500;

        const csv = await exportInventoryCsv(ORG);

        expect(dataRows(csv), 'every item must be in the export').toHaveLength(1200);
        expect(csv, 'and a complete export must NOT claim to be truncated').not.toContain('TRUNCATED');
    });

    it('advances the offset by the rows RECEIVED, never by the rows requested', async () => {
        // Advancing by `want` after a short page would skip the rows the server
        // withheld — a silent hole in the middle of the file rather than a short tail.
        h.total = 1200;
        h.serverMaxRows = 500;

        await exportInventoryCsv(ORG);

        const offsets = h.requests.map(r => r.offset);
        expect(offsets).toEqual([0, 500, 1000, 1200]);
    });

    it('stops on an EMPTY page rather than looping for ever', async () => {
        h.total = 300;
        h.serverMaxRows = 500;

        const csv = await exportInventoryCsv(ORG);

        expect(dataRows(csv)).toHaveLength(300);
        expect(h.requests.at(-1)?.returned, 'the loop ends on a page with no rows').toBe(0);
    });

    it('still reports truncation honestly when the ceiling IS the reason', async () => {
        // The guard-the-guard: removing the short-page break must not cost the
        // TRUNCATED notice, which is the whole point of.
        h.total = 6000;
        h.serverMaxRows = 500;

        const csv = await exportInventoryCsv(ORG);

        expect(dataRows(csv), 'clipped to the 5000-row ceiling').toHaveLength(5000);
        expect(csv).toContain('TRUNCATED');
    });
});
