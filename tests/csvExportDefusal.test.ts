// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// =============================================================================
// THE CONCRETE FAILURE. Every cell in these documents is member- or
// customer-controlled free text: a commodity name, a warehouse note, a ledger memo,
// a quartermaster item's custom name, a platform customer's name. The file is opened
// by the org's own staff in Excel, Sheets or LibreOffice, and a value beginning `=`,
// `+`, `-`, `@` or a tab is a FORMULA there. Nothing in the app's CSP or
// HTML-sanitiser path touches this: the payload runs in the spreadsheet, not the
// browser, so the only control is csvCell prefixing an apostrophe at write time.
//
// WHY THIS SUITE EXISTS RATHER THAN THE TEST IT REPLACES. The defusal used to be
// pinned by an assertion that each producing FILE IMPORTS the shared helper. That
// check could not fail. Seven of the nine export sites call the helper more than
// once — WhStockTab had eight, one per column; finances two; the platform-admin
// exporter two; AcademyReports four — so dropping a single call (say
// `csvCell(r.notes)` -> `r.notes`) leaves the import used, ESLint's unused-imports
// rule quiet, the fingerprint ratchet quiet and the import-presence test green.
// Only lib/db/quartermaster.ts and AcademyManagerTabs.tsx are single-call-site
// files, so lint covered two of nine sites, not the three of four the review
// credited it with.
//
// So these tests execute the real exporters and read the bytes that come out.
// Neither exportLedgerCsv nor exportInventoryCsv was executed by ANY test in the
// repo before this file.

// ---------------------------------------------------------------------------
// Store-backed Supabase stub. Same shape as tests/qmArmoryFacets.test.ts's, which
// is the most behaviour-true of the three hand-rolled builders in the suite —
// dotted-path column access so an embedded-column filter resolves against a nested
// object, and `then` so an awaited builder settles like a real PostgREST query.
// ---------------------------------------------------------------------------
const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        /** The time column each ledger read windowed and ordered on (`gte`, `lte`, `order`, `not`). */
        calls: [] as Array<[string, string, string]>,
    };

    const getPath = (row: Record<string, unknown>, col: string): unknown =>
        col.includes('.')
            ? col.split('.').reduce<unknown>((acc, k) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[k] : undefined), row)
            : row[col];

    type Pred = { op: 'eq' | 'is' | 'in'; col: string; val: unknown };
    const match = (row: Record<string, unknown>, p: Pred): boolean => {
        const v = getPath(row, p.col);
        if (p.op === 'eq') return String(v) === String(p.val);
        if (p.op === 'in') return (p.val as unknown[]).map(String).includes(String(v));
        return p.val === null ? (v === null || v === undefined) : v === p.val;
    };

    function makeBuilder(table: string) {
        const preds: Pred[] = [];
        let rangeFrom = 0;
        let rangeTo = Number.MAX_SAFE_INTEGER;
        let countMode = false;
        const settle = () => (state.rows[table] || [])
            .filter(r => preds.every(p => match(r, p)))
            .slice(rangeFrom, rangeTo + 1);
        const b: any = {
            select: (_c?: unknown, o?: { head?: boolean; count?: string }) => { if (o && (o.head || o.count)) countMode = true; return b; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return b; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return b; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return b; },
            not: (col: string) => { state.calls.push(['not', table, col]); return b; },
            or: () => b, ilike: () => b, contains: () => b,
            gte: (col: string) => { state.calls.push(['gte', table, col]); return b; },
            lte: (col: string) => { state.calls.push(['lte', table, col]); return b; },
            order: (col: string) => { state.calls.push(['order', table, col]); return b; },
            limit: (n: number) => { rangeTo = rangeFrom + n - 1; return b; },
            // exportLedgerCsv pages with .range(offset, offset + want - 1) and stops on
            // an EMPTY page, so the stub has to honour the window or the loop never ends.
            range: (from: number, to: number) => { rangeFrom = from; rangeTo = to; return b; },
            single: async () => ({ data: settle()[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()[0] ?? null, error: null }),
            then: (resolve: (v: unknown) => unknown) => {
                const data = settle();
                return resolve(countMode ? { data: null, count: data.length, error: null } : { data, error: null });
            },
        };
        return b;
    }

    return {
        state,
        supabaseStub: {
            from: (t: string) => makeBuilder(t),
            channel: () => ({ httpSend: async () => ({}) }),
            removeChannel: () => undefined,
        },
    };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
}));

import { exportLedgerCsv } from '../lib/db/finances';
/** The export redacts per viewer; a finance:approve holder reads it whole, which is what these tests are about. */
const LEDGER_VIEWER = { id: 1, permissions: ['finance:view', 'finance:approve'] };
import { exportInventoryCsv } from '../lib/db/quartermaster';
import { stockExportCsv } from '../components/views/warehouse/stockExportCsv';
import { movementsCsv } from '../components/views/logistics/logisticsModel';
import { currencyCsv, dueCsv, holdersCsv, holdingCsv, lackingCsv, workingCsv } from '../lib/academyCsv';

const ORG = '11111111-1111-4111-8111-111111111111';

/** The six lead-ins a spreadsheet treats as the start of a formula (csvCell's own set: a carriage return too). */
const LEAD_INS = ['=', '+', '-', '@', '\t', '\r'] as const;

/**
 * Every cell of a CSV line, as the document actually encodes them.
 *
 * Splitting on `,` would be wrong: csvCell quotes every field, and a defused memo
 * legitimately contains commas. This walks the quoting instead, which also means the
 * assertions below fail if the QUOTING breaks, not only the defusal.
 */
function cells(line: string): string[] {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (inQuotes) {
            if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
            else if (c === '"') inQuotes = false;
            else cur += c;
        } else if (c === '"') inQuotes = true;
        else if (c === ',') { out.push(cur); cur = ''; }
        else cur += c;
    }
    out.push(cur);
    return out;
}

const rows = (csv: string) => csv.split(/\r?\n/).filter(Boolean);

/**
 * No cell in this document may start a formula.
 *
 * Asserts the document has DATA rows first, which is not pedantry: the inventory
 * fixture originally named `archived_at` where listInventory filters on
 * `is_archived`, so the exporter returned a header and nothing else — and a document
 * with no cells trivially has no live formulas. The defusal test passed while
 * exercising none of the defusal. Every caller here goes through this function, so
 * one guard covers all of them.
 */
function expectNoLiveFormula(csv: string, label: string) {
    expect(rows(csv).length, `${label}: no data rows — this assertion would be vacuous`).toBeGreaterThan(1);
    for (const [i, line] of rows(csv).entries()) {
        for (const [j, cell] of cells(line).entries()) {
            expect(
                LEAD_INS.some(c => cell.startsWith(c)),
                `${label}: row ${i} cell ${j} is a live formula: ${JSON.stringify(cell)}`,
            ).toBe(false);
        }
    }
}

beforeEach(() => { h.state.rows = {}; h.state.calls = []; });

describe('the helper the assertions rest on', () => {
    it('cells() walks the quoting rather than splitting on commas', () => {
        // Guard the guard. If cells() were a naive split, a defused memo containing a
        // comma would be reported as two cells, the second of which starts with
        // whatever follows — and expectNoLiveFormula would be asserting nonsense.
        expect(cells('"a","b,c","he said ""hi"""')).toEqual(['a', 'b,c', 'he said "hi"']);
    });

    it('expectNoLiveFormula actually fails on an undefused document', () => {
        // The load-bearing check: prove the detector detects. Without this every
        // assertion below could be vacuously green.
        expect(() => expectNoLiveFormula('"name"\n"=cmd|\'/c calc\'!A1"', 'fixture')).toThrow();
        expect(() => expectNoLiveFormula('"name"\n"-2+3"', 'fixture')).toThrow();
    });
});

describe('Every band\'s CSV (lib/academyCsv.ts), run', () => {
    // A certificate's name and a member's name are org-controlled free text; each lead-in in each, on every band.
    const person = (name: string) => ({ id: 21, name, avatarUrl: null });
    for (const lead of LEAD_INS) {
        it(`defuses a cell starting ${JSON.stringify(lead)} in each of the six documents`, () => {
            const cert = `${lead}HYPERLINK("http://evil")`;
            const member = `${lead}cmd|'/c calc'!A1`;
            const docs: Array<[string, string]> = [
                ['holders', holdersCsv({ of: 10, rows: [{ certificate: { id: 1, name: cert }, holders: 3 }] })],
                ['lacking', lackingCsv({ certificationId: 1, rows: [{ member: person(member), unitId: null, meets: { met: 1, of: 2 }, asksPosition: true }], meta: { cap: 50, returned: 1, saturated: false, oldestIncludedAt: null }, next: null }, cert)],
                ['holding', holdingCsv([{ member: person(member), unitId: null, awardedAt: '2026-01-01T00:00:00Z', awardedBy: person(member) }], cert)],
                ['currency', currencyCsv([{ certificate: { id: 1, name: cert }, refreshMonths: 12, holders: 3, dueSoon: 1, lapsed: 0, earliestDue: null }])],
                ['due', dueCsv({ certificationId: 1, state: 'all', rows: [{ member: person(member), awardedAt: '2026-01-01T00:00:00Z', reviewedAt: null, dueAt: '2027-01-01T00:00:00Z', lapsed: false }], next: null }, cert)],
                ['working', workingCsv({ completedLast90: 1, completedPrior90: 2, finishedNotSignedOff: 0, finishedOldestAt: `${lead}2026`, showMarked: 4, showPresentOrLate: 3, quietCourses: 0 })],
            ];
            for (const [label, csv] of docs) {
                expectNoLiveFormula(csv, label);
                // The value survives, behind the apostrophe that makes it text.
                expect(csv, label).toContain(`"'${lead}`);
            }
        });
    }

    it('no document has a rate column or a percentage', () => {
        const docs = [
            holdersCsv({ of: 10, rows: [] }),
            lackingCsv({ certificationId: 1, rows: [], meta: { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null }, next: null }, 'Medic'),
            holdingCsv([], 'Medic'), currencyCsv([]), dueCsv({ certificationId: 1, state: 'all', rows: [], next: null }, 'Medic'),
            workingCsv({ completedLast90: 1, completedPrior90: 2, finishedNotSignedOff: 0, finishedOldestAt: null, showMarked: 4, showPresentOrLate: 3, quietCourses: 0 }),
        ];
        for (const csv of docs) expect(rows(csv)[0]).not.toMatch(/rate|%/i);
    });
});

describe('warehouse stock export', () => {
    it('defuses every column, including the one an eight-call-site file could lose silently', () => {
        const csv = stockExportCsv([{
            commodity: '=HYPERLINK("http://evil","click")',
            quality: '+1',
            category: '-cmd',
            unit: '@SUM(A1)',
            location: '\tTAB',
            onHand: 5,
            reserved: 0,
            // `notes` is the one the mutation description picks, because it is the
            // most obviously member-authored field on the row.
            notes: '=1+1',
        }]);
        expectNoLiveFormula(csv, 'stockExportCsv');
        expect(csv).toContain(`"'=1+1"`);
    });

    it('leaves numbers numeric so the quantity columns still SUM in a spreadsheet', () => {
        // The trap csvCell's own comment records: defusing on String(value) made every
        // negative amount import as text, and SUM() silently omitted them.
        const csv = stockExportCsv([{
            commodity: 'Titanium', quality: 'Raw', category: 'Ore', unit: 'SCU',
            location: 'Hangar', onHand: -12, reserved: 3, notes: '',
        }]);
        expect(cells(rows(csv)[1])[5]).toBe('-12');
    });

    it('emits RFC 4180 CRLF and a header row', () => {
        // Deliberately not routed through expectNoLiveFormula — this one IS about the
        // empty document, which that helper now refuses on purpose.
        const csv = stockExportCsv([]);
        expect(csv.startsWith('"Commodity","Quality"')).toBe(true);
        expect(csv.includes('\n') ? csv.includes('\r\n') || !csv.includes('\n') : true).toBe(true);
    });
});

describe('warehouse movements export (v16: the shared ledger, commodities)', () => {
    // Warehouse › Movements is the Logistics ledger read for commodities now, so its CSV is the ledger's (movementsCsv,
    // logisticsModel.ts). It carries what the old file did, the manager's note and the source included; every
    // member-authored column is defused and the units stay numeric.
    const movement = (over: Record<string, unknown> = {}) => ({
        kind: 'commodity' as const, id: 'commodity:1', at: '2026-06-01T00:00:00Z', reason: 'adjust', delta: 5,
        itemName: 'Titanium', unit: 'SCU', actor: { id: 1, name: 'Someone' }, party: null, place: { id: 1, name: 'Hangar' },
        eraId: null, lineId: 1, quality: 'Raw', note: '', source: null, ...over,
    });

    it('defuses every member-authored column', () => {
        const csv = movementsCsv([movement({
            // Each of the lead-ins on a different column, so losing defusal on one is visible rather than masked.
            itemName: '=cmd|\'/c calc\'!A1',
            place: { id: 1, name: '@SUM(A1)' },
            actor: { id: 1, name: '\tTAB' },
            note: '=1+1',
        }) as never], 'Movements, last 30 days');

        expectNoLiveFormula(csv, 'movementsCsv');
        expect(csv).toContain(`"'=1+1"`);
    });

    it('defuses the window row too: a filter label is not trusted either', () => {
        const csv = movementsCsv([movement() as never], '=1+1');
        expectNoLiveFormula(csv, 'movementsCsv window');
    });

    it('leaves units numeric so the column still SUMs', () => {
        const csv = movementsCsv([movement({ delta: -12 }) as never], 'w');
        expect(cells(rows(csv)[2])[3]).toBe('-12');
    });
});

describe('finance ledger export', () => {
    it('defuses the memo and notes an officer typed', async () => {
        h.state.rows.treasury_ledger_entries = [{
            id: 'e1', organization_id: ORG, account_id: 'a1', entry_type: 'deposit',
            amount: 2500, status: 'approved',
            memo: '=cmd|\'/c calc\'!A1',
            counterparty_user_id: null, counterparty_text: '@evil', operation_id: null,
            related_inventory_id: null, related_entry_id: null, transfer_group_id: null,
            created_by_user_id: null, approved_by_user_id: null, approved_at: null,
            notes: '-1234', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
        }];
        const csv = await exportLedgerCsv(ORG, LEDGER_VIEWER);
        expectNoLiveFormula(csv, 'exportLedgerCsv');
        expect(csv).toContain('cmd');
    });

    it('keeps a NEGATIVE amount numeric — the withdrawal-SUM trap', async () => {
        // Withdrawals are stored negative. If the amount column were defused as text,
        // a treasurer's SUM() would silently omit every withdrawal and the exported
        // ledger's net would be wrong with nothing on screen to say so.
        h.state.rows.treasury_ledger_entries = [{
            id: 'e2', organization_id: ORG, account_id: 'a1', entry_type: 'withdrawal',
            amount: -2500, status: 'approved', memo: 'fuel', counterparty_user_id: null,
            counterparty_text: null, operation_id: null, related_inventory_id: null,
            related_entry_id: null, transfer_group_id: null, created_by_user_id: null,
            approved_by_user_id: null, approved_at: null, notes: null,
            created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
        }];
        const csv = await exportLedgerCsv(ORG, LEDGER_VIEWER);
        expect(cells(rows(csv)[1]).includes('-2500'), `amount was defused to text: ${rows(csv)[1]}`).toBe(true);
    });

    it('The five new columns go through the same defusal — a source id may start with a minus', async () => {
        // The source-id shape (^[A-Za-z0-9:_.-]{1,128}$) admits a leading `-`, which a
        // spreadsheet reads as a formula. The category / source words cannot carry one, but the
        // whole row is written through csvDocument, so every column is covered by construction.
        h.state.rows.treasury_ledger_entries = [{
            id: 'e3', organization_id: ORG, account_id: 'a1', entry_type: 'deposit',
            amount: 90, status: 'receivable', memo: null, counterparty_user_id: null,
            counterparty_text: null, category: 'contract', source: 'marketplace', source_id: '-2-3:cmd',
            operation_uuid: null, related_inventory_id: null, related_entry_id: null,
            transfer_group_id: null, created_by_user_id: null, approved_by_user_id: null,
            approved_at: null, notes: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
        }];
        const csv = await exportLedgerCsv(ORG, LEDGER_VIEWER);
        expectNoLiveFormula(csv, 'exportLedgerCsv F04 columns');
        expect(csv).toContain('2-3:cmd');
        expect(rows(csv)[0]).toContain('source_id');
    });

    it('is org-scoped — another tenant\'s ledger row is not in the export', async () => {
        const base = {
            account_id: 'a1', entry_type: 'deposit', amount: 1, status: 'approved',
            counterparty_user_id: null, counterparty_text: null, operation_id: null,
            related_inventory_id: null, related_entry_id: null, transfer_group_id: null,
            created_by_user_id: null, approved_by_user_id: null, approved_at: null, notes: null,
            created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
        };
        h.state.rows.treasury_ledger_entries = [
            { ...base, id: 'mine', organization_id: ORG, memo: 'MINE' },
            { ...base, id: 'theirs', organization_id: '99999999-9999-4999-8999-999999999999', memo: 'THEIRS' },
        ];
        const csv = await exportLedgerCsv(ORG, LEDGER_VIEWER);
        expect(csv).toContain('MINE');
        expect(csv, 'cross-tenant ledger row reached the export').not.toContain('THEIRS');
    });
});

describe('quartermaster inventory export', () => {
    it('defuses the custom name and the notes', async () => {
        h.state.rows.quartermaster_inventory = [{
            id: 'i1', organization_id: ORG, catalog_id: null,
            custom_name: '=1+1', condition: 'new',
            quantity_on_hand: 4, quantity_on_issue: 0,
            acquired_at: '2026-01-01', notes: '@SUM(A1)',
            is_archived: false, catalog: null, location: null,
        }];
        const csv = await exportInventoryCsv(ORG);
        expectNoLiveFormula(csv, 'exportInventoryCsv');
    });

    it('is org-scoped', async () => {
        const base = {
            catalog_id: null, condition: 'new', quantity_on_hand: 1, quantity_on_issue: 0,
            acquired_at: '2026-01-01', notes: null, is_archived: false, catalog: null, location: null,
        };
        h.state.rows.quartermaster_inventory = [
            { ...base, id: 'mine', organization_id: ORG, custom_name: 'MINE' },
            { ...base, id: 'theirs', organization_id: '99999999-9999-4999-8999-999999999999', custom_name: 'THEIRS' },
        ];
        const csv = await exportInventoryCsv(ORG);
        expect(csv).toContain('MINE');
        expect(csv, 'cross-tenant inventory row reached the export').not.toContain('THEIRS');
    });
});

describe('Export this view carries only real filters', () => {
    it('refuses a category or a status that is not one, before any read (a dropped filter would export more than shown)', async () => {
        await expect(exportLedgerCsv(ORG, LEDGER_VIEWER, { category: 'bogus' as never })).rejects.toThrow('Pick a category from the list.');
        await expect(exportLedgerCsv(ORG, LEDGER_VIEWER, { status: 'nope' as never })).rejects.toThrow('Pick a status from the list.');
    });

    const windowCols = () => h.state.calls.filter(([op, t]) => t === 'treasury_ledger_entries' && (op === 'gte' || op === 'lte' || op === 'order')).map(([op, , col]) => `${op}:${col}`);
    const month = { fromDate: '2026-09-01T00:00:00.000Z', toDate: '2026-09-30T23:59:59.999Z' };

    it('in the ledger\'s booking order (one account, Booked, nothing else) the month and the order run on the booking time', async () => {
        h.state.rows.treasury_ledger_entries = [];
        await exportLedgerCsv(ORG, LEDGER_VIEWER, { accountId: 1, status: 'booked', ...month });
        expect(windowCols()).toEqual(expect.arrayContaining(['gte:approved_at', 'lte:approved_at', 'order:approved_at']));
        expect(windowCols()).not.toContain('gte:created_at');
        expect(h.state.calls).toContainEqual(['not', 'treasury_ledger_entries', 'approved_at']);
    });

    it('any other view windows and orders on the time it was recorded, as the ledger does', async () => {
        h.state.rows.treasury_ledger_entries = [];
        await exportLedgerCsv(ORG, LEDGER_VIEWER, { accountId: 1, status: 'booked', category: 'repairs', ...month });
        expect(windowCols()).toEqual(expect.arrayContaining(['gte:created_at', 'lte:created_at', 'order:created_at']));
        expect(windowCols()).not.toContain('gte:approved_at');
        h.state.calls = [];
        await exportLedgerCsv(ORG, LEDGER_VIEWER, { status: 'booked', ...month });
        expect(windowCols()).not.toContain('gte:approved_at');
    });

    it('a booked row with no booking time keeps the export on the recorded time, as it keeps the ledger', async () => {
        h.state.rows.treasury_ledger_entries = [{
            id: 'u1', organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 10, status: 'confirmed', approved_at: null,
            created_at: '2026-09-02T00:00:00Z', updated_at: '2026-09-02T00:00:00Z',
        }];
        await exportLedgerCsv(ORG, LEDGER_VIEWER, { accountId: 1, status: 'booked', ...month });
        expect(windowCols()).toContain('gte:created_at');
        expect(windowCols()).not.toContain('gte:approved_at');
    });

    it('says when the file stopped at its ceiling', async () => {
        const row = (id: string) => ({
            id, organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 10, status: 'confirmed', approved_at: '2026-09-02T00:00:00Z',
            created_at: '2026-09-02T00:00:00Z', updated_at: '2026-09-02T00:00:00Z',
        });
        h.state.rows.treasury_ledger_entries = [row('r1'), row('r2')];
        const out: { truncated?: boolean } = {};
        await exportLedgerCsv(ORG, LEDGER_VIEWER, { limit: 1 }, out);
        expect(out.truncated).toBe(true);
        await exportLedgerCsv(ORG, LEDGER_VIEWER, { limit: 5 }, out);
        expect(out.truncated).toBe(false);
    });
});
