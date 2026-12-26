// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { makeRowStore, type Row } from './fixtures/upliftRowStore';
import {
    readShareLedgerCsv, LEDGER_CSV_CAP, ledgerCsvTruncatedWords, type LedgerReadClient,
} from '../lib/db/alliances/ledger';

// =============================================================================
// The share ledger's CSV
// =============================================================================
// readShareLedgerCsv pages our ledger with one partner by a keyset on id, newest first, until a page comes back EMPTY:
// PostgREST cuts every response at 1,000 rows (and a server cap below that only shortens a page), so a loop that stops
// on a short page would hand over a file that looks whole and is not. Past the hard cap the document's last line says it
// was truncated, in words. Org-scoped, one partner only, through the shared formula-defusing writer.

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const PARTNER = '33333333-3333-4333-8333-333333333333';
const ELSEWHERE = '44444444-4444-4444-8444-444444444444';

const line = (id: number, over: Row = {}): Row => ({
    id, organization_id: ORG, partner_org_id: PARTNER, alliance_id: 'al-1', api_key_id: 'k-1',
    record_kind: 'report', record_id: `r-${id}`, level: id % 4, outcome: id % 3 === 0 ? 'withheld' : 'sent',
    reason: id % 3 === 0 ? 'ceiling' : null, at: new Date(Date.UTC(2026, 9, 1) + id * 60_000).toISOString(), ...over,
});
const many = (n: number, from = 1) => Array.from({ length: n }, (_, i) => line(from + i));

function world(rows: Row[], maxRows: number | null = 1000) {
    const store = makeRowStore({ alliance_share_ledger: rows });
    store.maxRows = maxRows;
    // A reader who clears every line (intel:manage), unless the test names one.
    const run = (opts?: Parameters<typeof readShareLedgerCsv>[3]) =>
        readShareLedgerCsv(store.client as unknown as LedgerReadClient, ORG, PARTNER, { reader: { level: 0, bypass: true }, ...opts });
    return { store, run };
}
const dataLines = (csv: string) => csv.split('\r\n').slice(1);

describe('A line above the reader names neither its record nor its level', () => {
    it('a level-1 reader: lines at 0 and 1 whole, the rest "Withheld" with an empty level, the record id nowhere', async () => {
        const { run } = world(many(8));
        const out = await run({ reader: { level: 1, bypass: false } });
        expect(out.rows).toBe(8);
        const lines = dataLines(out.csv);
        for (const l of lines) {
            const id = Number(/"r-(\d+)"/.exec(l)?.[1] ?? NaN);
            if (Number.isNaN(id)) {
                expect(l).toContain(',"Withheld","",');
            } else {
                expect(id % 4).toBeLessThanOrEqual(1);
            }
        }
        // Lines 2, 3, 6 and 7 sit at levels 2 and 3: withheld, never named.
        for (const hidden of [2, 3, 6, 7]) expect(out.csv).not.toContain(`"r-${hidden}"`);
        for (const shown of [1, 4, 5, 8]) expect(out.csv).toContain(`"r-${shown}"`);
        expect(lines.filter((l) => l.includes('"Withheld"'))).toHaveLength(4);
    });

    it('no reader is the narrowest: only level 0 is named', async () => {
        const { store } = world(many(4));
        const out = await readShareLedgerCsv(store.client as unknown as LedgerReadClient, ORG, PARTNER);
        expect(out.csv).toContain('"r-4"');
        for (const hidden of [1, 2, 3]) expect(out.csv).not.toContain(`"r-${hidden}"`);
    });
});

describe('the whole ledger, past PostgREST\'s cut', () => {
    it('2,350 lines come back whole, newest first, in pages of at most 1,000', async () => {
        const { store, run } = world(many(2350));
        const out = await run();
        expect(out.rows).toBe(2350);
        expect(out.truncated).toBe(false);
        const lines = dataLines(out.csv);
        expect(lines).toHaveLength(2350);
        expect(lines[0]).toContain('"r-2350"');
        expect(lines[2349]).toContain('"r-1"');
        const reads = store.calls.filter((c) => c.table === 'alliance_share_ledger');
        expect(reads.every((c) => (c.limit ?? Infinity) <= 1000)).toBe(true);
        // The loop ends only on an empty page.
        expect(reads.length).toBe(4);
    });

    it('a server cap BELOW the page (400 rows a response) only adds pages: nothing is lost', async () => {
        const { run } = world(many(1234), 400);
        const out = await run();
        expect(out.rows).toBe(1234);
        expect(new Set(dataLines(out.csv)).size).toBe(1234);
    });

    it('only our org\'s lines with that partner: another org\'s ledger and another partner never appear', async () => {
        const { store, run } = world([
            ...many(5),
            line(900, { organization_id: OTHER, record_id: 'theirs' }),
            line(901, { partner_org_id: ELSEWHERE, record_id: 'another-partner' }),
        ]);
        const out = await run();
        expect(out.rows).toBe(5);
        expect(out.csv).not.toContain('theirs');
        expect(out.csv).not.toContain('another-partner');
        for (const c of store.calls) {
            expect(c.preds).toEqual(expect.arrayContaining([
                { op: 'eq', col: 'organization_id', val: ORG }, { op: 'eq', col: 'partner_org_id', val: PARTNER },
            ]));
        }
    });

    it('since keeps the lines at or after it', async () => {
        const { run } = world(many(10));
        const out = await run({ since: line(7).at as string });
        expect(out.rows).toBe(4);
    });
});

describe('the cap, said in words', () => {
    it('past the cap the file holds the cap and its last line says it was truncated', async () => {
        const { run } = world(many(1600));
        const out = await run({ cap: 1500 });
        expect(out.truncated).toBe(true);
        expect(out.rows).toBe(1500);
        const lines = dataLines(out.csv);
        expect(lines).toHaveLength(1501);
        expect(lines[1500]).toBe('"Truncated at 1,500 rows; narrow the dates"');
        expect(lines[1499]).toContain('"r-101"');
    });

    it('a ledger of exactly the cap is whole: no truncated line', async () => {
        const { run } = world(many(1500));
        const out = await run({ cap: 1500 });
        expect(out.truncated).toBe(false);
        expect(dataLines(out.csv)).toHaveLength(1500);
        expect(out.csv).not.toContain('Truncated');
    });

    it('the download\'s cap is 50,000 rows, in the plan\'s words', () => {
        expect(LEDGER_CSV_CAP).toBe(50_000);
        expect(ledgerCsvTruncatedWords(LEDGER_CSV_CAP)).toBe('Truncated at 50,000 rows; narrow the dates');
    });
});

describe('fail closed and defused', () => {
    it('a failed page throws: never a short file that looks whole', async () => {
        const { store, run } = world(many(1500));
        let n = 0;
        store.fail = (c) => (c.table === 'alliance_share_ledger' && ++n === 2 ? { code: '08006', message: 'connection failure' } : null);
        await expect(run()).rejects.toThrow('The share ledger could not be read.');
    });

    it('a cell that opens like a formula is written as text', async () => {
        const { run } = world([line(1, { record_id: '=HYPERLINK("x")' })]);
        const out = await run();
        expect(out.csv).toContain(`"'=HYPERLINK(""x"")"`);
    });

    it('no org or a malformed partner is refused before any read', async () => {
        const { store } = world(many(3));
        await expect(readShareLedgerCsv(store.client as unknown as LedgerReadClient, '', PARTNER)).rejects.toThrow('organizationId is required');
        await expect(readShareLedgerCsv(store.client as unknown as LedgerReadClient, ORG, 'not-a-uuid')).rejects.toThrow('partner org id');
        expect(store.calls).toEqual([]);
    });
});
