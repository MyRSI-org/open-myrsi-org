import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import Provenance, { ProvenanceEmpty, ProvenanceProps } from '../components/shared/ui/surface/Provenance';
import {
    CACHE_QUALIFIER,
    EMPTY_BOUNDED_SENTENCE,
    emptyDisclosure,
    isBoundedRead,
    provenanceCsvRow,
    provenanceDisclosure,
    ProvenanceInput,
} from '../lib/provenance';
import { exportLedgerCsv } from '../lib/db/finances';
/** The export redacts per viewer; a finance:approve holder reads it whole, which is what these tests are about. */
const LEDGER_VIEWER = { id: 1, permissions: ['finance:view', 'finance:approve'] };
import { exportInventoryCsv } from '../lib/db/quartermaster';

// Three states and the fourth is silence: a complete server read renders NOTHING; a cache read
// and a partial read each say, in words, what was looked at. The same function feeds the
// on-screen line and the CSV's last row, so both are pinned here — and the two exports that
// append that row (the ledger and the armoury inventory) are driven end to end through a fake
// database at the bottom of this file, so the sentence in the FILE is pinned, not just the
// helper that builds it.
//
// Midday UTC for the oldest record so the calendar date is 12 Jun in every zone the test
// runner could be in; the default-prefs rendering goes through the browser zone.
const OLDEST = '2026-06-12T12:00:00Z';
/** The shape the ledger passes: a Postgres timestamptz with microseconds. */
const OLDEST_INSTANT = '2026-06-12T14:23:11.123456+00:00';
const OLDEST_DATE_ONLY = '2026-06-12';

const ORG = '00000000-0000-4000-8000-000000000001';

const complete: ProvenanceInput = { scope: 'server', counted: 14, of: 14, what: 'requests' };
const completeUnknownTotal: ProvenanceInput = { scope: 'server', counted: 14, of: null, what: 'requests' };
const cache: ProvenanceInput = { scope: 'cache', counted: 200, of: null, what: 'requests', oldest: OLDEST, whose: 'your' };
const partial: ProvenanceInput = { scope: 'partial', counted: 5000, of: 8412, limit: 5000, what: 'entries' };
/** The ledger export at its ceiling: total unknown, count AT the cap, oldest included row named. */
const ledger: ProvenanceInput = { scope: 'partial', counted: 5000, of: null, limit: 5000, what: 'entries', oldest: OLDEST_INSTANT };

// ---------------------------------------------------------------------------------------------
// A fake database for the two CSV exporters. Serves `treasury_ledger_entries` newest-first from
// `h.ledger` and `quartermaster_inventory` as `h.inventoryTotal` generated rows; every other
// table is empty. Honours `.limit(n)` and `.range(from, to)` the way the exporters page.
// ---------------------------------------------------------------------------------------------
const h = vi.hoisted(() => ({
    ledger: [] as Array<Record<string, unknown>>,
    inventoryTotal: 0,
}));

vi.mock('../lib/supabaseServer.js', () => {
    const makeBuilder = (table: string) => {
        let from = 0;
        let to: number | null = null;
        const settle = () => {
            if (table === 'treasury_ledger_entries') {
                const end = to === null ? h.ledger.length : to + 1;
                return { data: h.ledger.slice(from, end), error: null };
            }
            if (table === 'quartermaster_inventory') {
                const end = Math.min(to === null ? h.inventoryTotal : to + 1, h.inventoryTotal);
                const rows: Array<Record<string, unknown>> = [];
                for (let i = from; i < end; i++) {
                    rows.push({
                        id: i + 1, organization_id: '00000000-0000-4000-8000-000000000001', catalog_id: null,
                        custom_name: `item-${i + 1}`, location_id: null, condition: 'pristine',
                        acquired_at: '2026-01-01T00:00:00Z', notes: null, is_archived: false, created_at: '2026-01-01T00:00:00Z',
                    });
                }
                return { data: rows, error: null };
            }
            return { data: [], error: null };
        };
        const b: Record<string, unknown> = {
            select: () => b, eq: () => b, in: () => b, or: () => b, ilike: () => b, gte: () => b, lte: () => b,
            contains: () => b, order: () => b,
            limit: (n: number) => { to = from + n - 1; return b; },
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

const ledgerRow = (i: number, createdAt: string) => ({
    id: i, organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 100, status: 'approved',
    memo: null, counterparty_user_id: null, counterparty_text: null, operation_id: null,
    related_inventory_id: null, related_entry_id: null, transfer_group_id: null,
    created_by_user_id: 7, approved_by_user_id: null, approved_at: null, notes: null,
    created_at: createdAt, updated_at: createdAt,
    counterparty: null, created_by: null, approved_by: null,
});

/**
 * Column A of the last line of a CSV document (RFC 4180 CRLF), unquoted. The notice row is
 * full-width — the sentence in column A, an empty cell under every other header — so the file
 * stays rectangular through a spreadsheet import.
 */
const lastRow = (csv: string) => {
    const line = csv.trim().split('\r\n').at(-1) ?? '';
    return (line.split('","')[0] ?? '').replace(/^"/, '').replace(/"$/, '').replace(/""/g, '"');
};

/** Cell count of a CSV line (every cell is quoted by csvDocument, so `","` is the separator). */
const width = (line: string) => line.split('","').length;

beforeEach(() => {
    h.ledger = [];
    h.inventoryTotal = 0;
});

describe('provenanceDisclosure — the fourth state is silence', () => {
    it('a complete server read has nothing to disclose, whether or not the total is known', () => {
        expect(provenanceDisclosure(complete)).toBeNull();
        expect(provenanceDisclosure(completeUnknownTotal)).toBeNull();
        expect(isBoundedRead(complete)).toBe(false);
        expect(isBoundedRead(completeUnknownTotal)).toBe(false);
    });

    it('a server total BELOW the count is a caller inconsistency, not a bound — still silent', () => {
        expect(provenanceDisclosure({ scope: 'server', counted: 14, of: 9, what: 'requests' })).toBeNull();
    });

    it('a server read that came back short of a known total is a partial read', () => {
        const short = provenanceDisclosure({ scope: 'server', counted: 100, of: 340, what: 'events' });
        expect(short?.headline).toBe('Showing 100 of 340 events');
        expect(isBoundedRead({ scope: 'server', counted: 100, of: 340, what: 'events' })).toBe(true);
    });
});

describe('isBoundedRead — scope alone does not assert truncation', () => {
    // A `partial` read whose numbers say the cap was never reached is a complete read. It has
    // nothing to disclose and no remedy to offer: "Narrow the range" on 120 of 120 members
    // sends the reader to look for rows that do not exist.
    const atTotal: ProvenanceInput = { scope: 'partial', counted: 120, of: 120, what: 'members' };
    const underCeiling: ProvenanceInput = { scope: 'partial', counted: 120, of: null, limit: 5000, what: 'members' };
    const belowCount: ProvenanceInput = { scope: 'partial', counted: 120, of: 100, what: 'members' };

    it.each([
        ['the known total equals the count', atTotal],
        ['the total is unknown and the count sits under the ceiling', underCeiling],
        ['the known total is below the count (caller inconsistency)', belowCount],
    ])('a partial read is complete when %s — every function is silent', (_label, input) => {
        expect(isBoundedRead(input)).toBe(false);
        expect(provenanceDisclosure(input)).toBeNull();
        expect(provenanceCsvRow(input)).toBeNull();
        expect(emptyDisclosure(input)).toBeNull();
    });

    it('renders no line at all for those shapes, even with a narrow handler', () => {
        for (const input of [atTotal, underCeiling]) {
            const { container, unmount } = render(<Provenance {...input} onNarrow={vi.fn()} />);
            expect(container.firstChild).toBeNull();
            expect(screen.queryByRole('status')).toBeNull();
            expect(screen.queryByRole('button')).toBeNull();
            unmount();
        }
    });

    it('the ledger AT its ceiling (count equals the cap, total unknown) is still bounded', () => {
        expect(isBoundedRead(ledger)).toBe(true);
        expect(provenanceDisclosure({ ...ledger, oldest: undefined })?.headline).toBe('Showing the first 5,000 entries (ceiling 5,000)');
        expect(isBoundedRead({ scope: 'partial', counted: 5001, of: null, limit: 5000, what: 'entries' })).toBe(true);
    });

    it('with neither a total nor a ceiling, the scope is taken at its word', () => {
        const bare: ProvenanceInput = { scope: 'partial', counted: 120, of: null, what: 'members' };
        expect(isBoundedRead(bare)).toBe(true);
        expect(provenanceDisclosure(bare)?.headline).toBe('Showing the first 120 members');
    });

    it('a cache read is bounded whatever its numbers say — a cache cannot vouch for what it never held', () => {
        expect(isBoundedRead({ scope: 'cache', counted: 200, of: 200, what: 'requests' })).toBe(true);
        expect(isBoundedRead({ scope: 'cache', counted: 200, of: null, limit: 5000, what: 'requests' })).toBe(true);
    });
});

describe('provenanceDisclosure — cache', () => {
    it('says whose records were searched, and how many, and the oldest date looked at', () => {
        expect(provenanceDisclosure(cache)).toEqual({
            headline: 'Recent records only · 200 of your requests were searched',
            detail: 'Anything older than 2026-06-12 was not looked at.',
        });
        expect(provenanceDisclosure({ ...cache, whose: "the org's" })?.headline)
            .toBe("Recent records only · 200 of the org's requests were searched");
    });

    it('drops the owner when none is given, and the older-than sentence when no oldest is known', () => {
        const { whose: _whose, oldest: _oldest, ...bare } = cache;
        expect(provenanceDisclosure(bare)).toEqual({
            headline: 'Recent records only · 200 requests were searched',
            detail: '',
        });
    });

    it('never claims a date it cannot parse', () => {
        expect(provenanceDisclosure({ ...cache, oldest: 'not a date' })?.detail).toBe('');
    });

    it('the headline starts with the registered 9 word the chip carries', () => {
        expect(provenanceDisclosure(cache)?.headline.startsWith(`${CACHE_QUALIFIER} · `)).toBe(true);
    });

    it('lets the screen print the date in the viewer’s format without changing the words', () => {
        const d = provenanceDisclosure(cache, { formatDate: () => '12 Jun 26' });
        expect(d?.detail).toBe('Anything older than 12 Jun 26 was not looked at.');
        expect(d?.headline).toBe(provenanceDisclosure(cache)?.headline);
    });

    it('ignores a remedy — the cache remedy is the server, never a range', () => {
        const d = provenanceDisclosure({ ...cache, remedy: 'Archive the armoury.' });
        expect(d?.detail).toBe('Anything older than 2026-06-12 was not looked at.');
        expect(d?.headline).not.toContain('Archive');
    });
});

describe('provenanceDisclosure — partial', () => {
    it('"Showing 5,000 of 8,412 entries" with grouped digits, and the default remedy', () => {
        expect(provenanceDisclosure(partial)).toEqual({
            headline: 'Showing 5,000 of 8,412 entries',
            detail: 'Narrow the range to see the rest.',
        });
    });

    it('names the ceiling when the total is unknown, and omits it when no ceiling was given', () => {
        expect(provenanceDisclosure({ ...partial, of: null })?.headline).toBe('Showing the first 5,000 entries (ceiling 5,000)');
        expect(provenanceDisclosure({ ...partial, of: null, limit: undefined })?.headline).toBe('Showing the first 5,000 entries');
    });

    it('a cap LOOKED and excluded: "Entries older than X are not included", never the cache’s "was not looked at"', () => {
        expect(provenanceDisclosure({ ...partial, oldest: OLDEST })?.detail)
            .toBe('Entries older than 2026-06-12 are not included. Narrow the range to see the rest.');
        // The noun opens the sentence, capitalised, whatever it is.
        expect(provenanceDisclosure({ ...partial, what: 'requests', oldest: OLDEST })?.detail)
            .toMatch(/^Requests older than 2026-06-12 are not included\./);
        // A short server read is a partial read and says it the partial way.
        expect(provenanceDisclosure({ scope: 'server', counted: 100, of: 340, what: 'events', oldest: OLDEST })?.detail)
            .toBe('Events older than 2026-06-12 are not included. Narrow the range to see the rest.');
        // And the cache keeps its own sentence — it did not look.
        expect(provenanceDisclosure(cache)?.detail).toBe('Anything older than 2026-06-12 was not looked at.');
        expect(provenanceDisclosure(cache)?.detail).not.toContain('are not included');
    });

    it('uses the caller’s remedy when the read has no range to narrow', () => {
        const d = provenanceDisclosure({ ...partial, of: null, what: 'items', remedy: 'Archive or narrow the armoury and re-export to see the rest.' });
        expect(d?.detail).toBe('Archive or narrow the armoury and re-export to see the rest.');
        expect(d?.detail).not.toContain('Narrow the range');
        // The older-than sentence still comes first; the remedy closes.
        expect(provenanceDisclosure({ ...ledger, remedy: 'Re-export with a narrower fromDate/toDate range to see the rest.' })?.detail)
            .toBe('Entries older than 2026-06-12 are not included. Re-export with a narrower fromDate/toDate range to see the rest.');
    });

    it('an empty remedy prints no remedy sentence; the headline still discloses the bound', () => {
        expect(provenanceDisclosure({ ...partial, remedy: '' })).toEqual({ headline: 'Showing 5,000 of 8,412 entries', detail: '' });
        expect(provenanceDisclosure({ ...partial, oldest: OLDEST, remedy: '' })?.detail).toBe('Entries older than 2026-06-12 are not included.');
    });

    it('groups every number, however large', () => {
        const d = provenanceDisclosure({ scope: 'partial', counted: 1000000, of: 12345678, what: 'rows' });
        expect(d?.headline).toBe('Showing 1,000,000 of 12,345,678 rows');
    });
});

describe('provenanceDisclosure — the count and its noun agree (never "1 records")', () => {
    const records: ProvenanceInput = { scope: 'cache', counted: 1, of: null, what: 'records', whatOne: 'record' };

    it('a cache read of one record, with the singular given: "1 record was searched", on screen and in the file', () => {
        expect(provenanceDisclosure(records)?.headline).toBe('Recent records only · 1 record was searched');
        expect(provenanceCsvRow(records)).toBe('** Recent records only · 1 record was searched. **');
    });

    it('zero and many keep the plural; the singular is for exactly one', () => {
        expect(provenanceDisclosure({ ...records, counted: 0 })?.headline).toBe('Recent records only · 0 records were searched');
        expect(provenanceDisclosure({ ...records, counted: 2 })?.headline).toBe('Recent records only · 2 records were searched');
        expect(provenanceDisclosure({ ...records, counted: 1001 })?.headline).toBe('Recent records only · 1,001 records were searched');
    });

    it('whose records: "1 of your requests was searched", which needs no singular', () => {
        expect(provenanceDisclosure({ ...cache, counted: 1 })?.headline).toBe('Recent records only · 1 of your requests was searched');
        expect(provenanceDisclosure({ ...cache, counted: 1, whatOne: 'request' })?.headline).toBe('Recent records only · 1 of your requests was searched');
    });

    it('no singular given: a count of one takes the partitive, never "1 requests"', () => {
        expect(provenanceDisclosure({ scope: 'cache', counted: 1, of: null, what: 'requests' })?.headline)
            .toBe('Recent records only · 1 of the requests was searched');
    });

    it('partial reads agree too', () => {
        expect(provenanceDisclosure({ scope: 'partial', counted: 1, of: null, limit: 1, what: 'entries', whatOne: 'entry' })?.headline)
            .toBe('Showing the first 1 entry (ceiling 1)');
        expect(provenanceDisclosure({ scope: 'partial', counted: 1, of: null, limit: 1, what: 'entries' })?.headline)
            .toBe('Showing the first 1 of the entries (ceiling 1)');
        // After "of N" the noun agrees with N.
        expect(provenanceDisclosure({ scope: 'server', counted: 0, of: 1, what: 'events', whatOne: 'event' })?.headline).toBe('Showing 0 of 1 event');
        expect(provenanceDisclosure({ scope: 'server', counted: 0, of: 1, what: 'events' })?.headline).toBe('Showing 0 events of 1');
        expect(provenanceDisclosure({ scope: 'server', counted: 1, of: 340, what: 'events', whatOne: 'event' })?.headline).toBe('Showing 1 of 340 events');
    });

    it('no shape puts 1 beside the plural, or any other count beside the singular', () => {
        let checked = 0;
        for (const scope of ['cache', 'partial', 'server'] as const) {
            for (const counted of [0, 1, 2, 1000]) {
                for (const total of [null, 0, 1, 2, 3, 1001]) {
                    for (const limit of [undefined, 1, 2, 1000]) {
                        for (const whose of [undefined, 'your', "the org's"] as const) {
                            for (const whatOne of [undefined, 'entry']) {
                                const input: ProvenanceInput = { scope, counted, of: total, limit, what: 'entries', whatOne, whose };
                                const d = provenanceDisclosure(input);
                                if (!d) continue;
                                checked++;
                                for (const text of [d.headline, provenanceCsvRow(input) ?? '']) {
                                    for (const [, n] of text.matchAll(/(?<![\d,])(\d[\d,]*) entries\b/g)) expect(n, text).not.toBe('1');
                                    for (const [, n] of text.matchAll(/(?<![\d,])(\d[\d,]*) entry\b/g)) expect(n, text).toBe('1');
                                }
                                if (scope === 'cache') {
                                    expect(d.headline.endsWith(counted === 1 ? ' was searched' : ' were searched'), d.headline).toBe(true);
                                }
                            }
                        }
                    }
                }
            }
        }
        expect(checked).toBeGreaterThan(300);
    });
});

describe('provenanceCsvRow — the export’s last row', () => {
    it('is null for a complete export: a complete file never claims to be truncated', () => {
        expect(provenanceCsvRow(complete)).toBeNull();
        expect(provenanceCsvRow(completeUnknownTotal)).toBeNull();
    });

    it('keeps the word TRUNCATED on a partial row and carries the same headline as the screen', () => {
        const row = provenanceCsvRow(partial);
        expect(row).toContain('TRUNCATED');
        expect(row).toContain(provenanceDisclosure(partial)?.headline);
        expect(row).toBe('** TRUNCATED · Showing 5,000 of 8,412 entries. Narrow the range to see the rest. **');
    });

    it('a short server read is a truncated file too', () => {
        expect(provenanceCsvRow({ scope: 'server', counted: 100, of: 340, what: 'events' })).toContain('TRUNCATED');
    });

    it('carries the caller’s remedy, not the default, when one is given', () => {
        const row = provenanceCsvRow({ ...partial, of: null, what: 'items', remedy: 'Archive or narrow the armoury and re-export to see the rest.' });
        expect(row).toBe('** TRUNCATED · Showing the first 5,000 items (ceiling 5,000). Archive or narrow the armoury and re-export to see the rest. **');
        expect(row).not.toContain('Narrow the range');
    });

    it('prints the FULL UTC instant, to the second, when the oldest record carries a time', () => {
        // The ledger passes a timestamptz. A calendar date alone would let an auditor re-export
        // from "2026-06-12" and skip the same-day entries below the ceiling.
        expect(provenanceCsvRow(ledger))
            .toBe('** TRUNCATED · Showing the first 5,000 entries (ceiling 5,000). Entries older than 2026-06-12T14:23:11Z are not included. Narrow the range to see the rest. **');
        // Any zone offset is normalised to UTC; the file has one clock.
        expect(provenanceCsvRow({ ...ledger, oldest: '2026-06-12T16:23:11+02:00' })).toContain('older than 2026-06-12T14:23:11Z are');
        // The helper's default disclosure (the screen's basis) stays a calendar date.
        expect(provenanceDisclosure(ledger)?.detail).toBe('Entries older than 2026-06-12 are not included. Narrow the range to see the rest.');
    });

    it('prints the calendar date when the oldest record is date-only', () => {
        const row = provenanceCsvRow({ ...ledger, oldest: OLDEST_DATE_ONLY });
        expect(row).toContain('Entries older than 2026-06-12 are not included.');
        expect(row).not.toMatch(/2026-06-12T/);
    });

    it('writes the cache disclosure with an ISO instant, and closes the sentence when there is no detail', () => {
        expect(provenanceCsvRow(cache))
            .toBe('** Recent records only · 200 of your requests were searched. Anything older than 2026-06-12T12:00:00Z was not looked at. **');
        expect(provenanceCsvRow({ ...cache, oldest: OLDEST_DATE_ONLY }))
            .toBe('** Recent records only · 200 of your requests were searched. Anything older than 2026-06-12 was not looked at. **');
        const { oldest: _oldest, ...noOldest } = cache;
        expect(provenanceCsvRow(noOldest)).toBe('** Recent records only · 200 of your requests were searched. **');
    });
});

describe('the two exports append the sentence as their last row', () => {
    it('the ledger CSV names its own control — fromDate/toDate — and the oldest included instant', async () => {
        // Five entries newest-first; a ceiling of 3 keeps 15, 14 and 13 Jun and drops the rest.
        h.ledger = [15, 14, 13, 12, 11].map((day, i) => ledgerRow(100 - i, `2026-06-${day}T09:00:00.123456+00:00`));

        const csv = await exportLedgerCsv(ORG, LEDGER_VIEWER, { limit: 3 });
        const row = lastRow(csv);

        expect(row).toBe('** TRUNCATED · Showing the first 3 entries (ceiling 3). Entries older than 2026-06-13T09:00:00Z are not included. Re-export with a narrower fromDate/toDate range to see the rest. **');
        expect(row).not.toContain('Narrow the range');
        const lines = csv.split('\r\n');
        expect(lines).toHaveLength(1 + 3 + 1); // header, three entries, the notice
        expect(width(lines[4] ?? ''), 'the notice row is as wide as the header').toBe(width(lines[0] ?? ''));
    });

    it('the ledger CSV omits the older-than sentence rather than naming a date it does not have', async () => {
        h.ledger = [15, 14, 13, 12].map((day, i) => ledgerRow(100 - i, `2026-06-${day}T09:00:00Z`));
        const csv = await exportLedgerCsv(ORG, LEDGER_VIEWER, { limit: 3 });
        expect(lastRow(csv)).toContain('Entries older than 2026-06-13T09:00:00Z are not included.');
        // A complete export (four entries, ceiling four) has no notice row at all.
        expect(await exportLedgerCsv(ORG, LEDGER_VIEWER, { limit: 4 })).not.toContain('TRUNCATED');
    });

    it('the inventory CSV names the control IT has — archive or narrow the armoury — never a range it does not take', async () => {
        h.inventoryTotal = 5001;

        const csv = await exportInventoryCsv(ORG);
        const row = lastRow(csv);

        expect(row).toBe('** TRUNCATED · Showing the first 5,000 items (ceiling 5,000). Archive or narrow the armoury and re-export to see the rest. **');
        expect(row).not.toContain('Narrow the range');
        expect(row).not.toContain('older than');
        const lines = csv.split('\r\n');
        expect(lines).toHaveLength(1 + 5000 + 1);
        expect(width(lines.at(-1) ?? ''), 'the notice row is as wide as the header').toBe(width(lines[0] ?? ''));
    });
});

describe('emptyDisclosure — a zero from a bounded read is never "nothing found"', () => {
    it('qualifies the empty for cache, partial and short server reads', () => {
        for (const input of [cache, partial, { ...cache, counted: 0 }, { scope: 'server' as const, counted: 0, of: 12, what: 'events' }]) {
            const s = emptyDisclosure(input);
            expect(s).toBe(EMPTY_BOUNDED_SENTENCE);
            expect(s).toBe('Nothing found in what we looked at');
            expect(s).not.toMatch(/^nothing found\.?$/i);
            expect(s).not.toMatch(/no results/i);
        }
    });

    it('is null for a complete server read, whose empty state may say there is nothing', () => {
        expect(emptyDisclosure(complete)).toBeNull();
        expect(emptyDisclosure({ ...completeUnknownTotal, counted: 0 })).toBeNull();
        expect(emptyDisclosure({ scope: 'server', counted: 0, of: 0, what: 'events' })).toBeNull();
    });
});

describe('<Provenance /> — server complete renders nothing', () => {
    it('renders no element at all, with or without a known total, even when handlers are given', () => {
        const server = vi.fn();
        const narrow = vi.fn();
        const { container, rerender } = render(<Provenance {...complete} onSearchServer={server} onNarrow={narrow} />);
        expect(container.firstChild).toBeNull();
        rerender(<Provenance {...completeUnknownTotal} onSearchServer={server} onNarrow={narrow} />);
        expect(container.firstChild).toBeNull();
        expect(screen.queryByRole('status')).toBeNull();
        expect(screen.queryByRole('button')).toBeNull();
    });
});

describe('<Provenance /> — cache', () => {
    it('is a polite status line carrying the chip, the count, whose records, and the oldest date', () => {
        const { container } = render(<Provenance {...cache} />);
        const line = screen.getByRole('status');
        expect(line).toHaveAttribute('data-provenance', 'cache');
        expect(line).not.toHaveAttribute('aria-live', 'assertive');
        expect(container.querySelector('[data-status="Recent records only"]')).not.toBeNull();
        expect(line).toHaveTextContent('200 of your requests were searched.');
        // The chip says the qualifier; the sentence does not say it twice.
        expect(line.textContent?.match(/Recent records only/g)?.length).toBe(1);
        expect(line).toHaveTextContent('Anything older than 12 Jun 26 was not looked at.');
    });

    it('prints the oldest date in the viewer’s preference when prefs are given', () => {
        render(<Provenance {...cache} prefs={{ timezone: 'UTC', dateFormat: 'iso_24h' }} />);
        expect(screen.getByRole('status')).toHaveTextContent('Anything older than 2026-06-12 was not looked at.');
    });

    it('offers the server search only when a handler is given, as a real button that calls it', () => {
        const { rerender } = render(<Provenance {...cache} />);
        expect(screen.queryByRole('button')).toBeNull();

        const onSearchServer = vi.fn();
        rerender(<Provenance {...cache} onSearchServer={onSearchServer} />);
        const link = screen.getByRole('button', { name: 'Search the server instead' });
        expect(link.tagName).toBe('BUTTON');
        expect(link).toHaveAttribute('type', 'button');
        fireEvent.click(link);
        expect(onSearchServer).toHaveBeenCalledTimes(1);
    });

    it('does not offer "Narrow the range" for a cache read — that is the partial remedy', () => {
        render(<Provenance {...cache} onNarrow={vi.fn()} />);
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('agrees in number for one record, and the singular never lands on the DOM', () => {
        render(<Provenance scope="cache" counted={1} of={null} what="records" whatOne="record" data-testid="line" />);
        const line = screen.getByTestId('line');
        expect(line).toHaveTextContent('1 record was searched.');
        expect(line.textContent).not.toMatch(/1 records/);
        expect(line).not.toHaveAttribute('whatone');
    });

    it('appends the caller’s className to the line', () => {
        render(<Provenance {...cache} className="mt-2" />);
        const line = screen.getByRole('status');
        expect(line.className).toContain('py-2');
        expect(line.className.endsWith('mt-2')).toBe(true);
    });

    it('keeps role="status" and its data-provenance against a loosely typed spread', () => {
        // The type Omits role; this is the runtime half, for a spread the type cannot see.
        const loose = { role: 'alert', 'data-provenance': 'server', 'data-testid': 'line' } as unknown as Partial<ProvenanceProps>;
        render(<Provenance {...cache} {...loose} />);
        const line = screen.getByTestId('line');
        expect(line).toHaveAttribute('role', 'status');
        expect(line).toHaveAttribute('data-provenance', 'cache');
        expect(screen.queryByRole('alert')).toBeNull();
    });
});

describe('<Provenance /> — partial', () => {
    it('renders "Showing 5,000 of 8,412 entries" with no chip — the headline carries the state', () => {
        const { container } = render(<Provenance {...partial} />);
        const line = screen.getByRole('status');
        expect(line).toHaveAttribute('data-provenance', 'partial');
        expect(container.querySelector('[data-status]')).toBeNull();
        expect(line).toHaveTextContent('Showing 5,000 of 8,412 entries.');
        expect(line).toHaveTextContent('Narrow the range to see the rest.');
    });

    it('offers "Narrow the range" only with a handler, and never the server search', () => {
        const onSearchServer = vi.fn();
        const { rerender } = render(<Provenance {...partial} onSearchServer={onSearchServer} />);
        expect(screen.queryByRole('button')).toBeNull();

        const onNarrow = vi.fn();
        rerender(<Provenance {...partial} onNarrow={onNarrow} onSearchServer={onSearchServer} />);
        const buttons = screen.getAllByRole('button');
        expect(buttons).toHaveLength(1);
        expect(buttons[0]).toHaveTextContent('Narrow the range');
        fireEvent.click(buttons[0]);
        expect(onNarrow).toHaveBeenCalledTimes(1);
        expect(onSearchServer).not.toHaveBeenCalled();
    });

    it('the sentence is the caller’s remedy; the link keeps its label; the remedy never lands on the DOM', () => {
        render(<Provenance {...partial} of={null} what="items" remedy="Archive or narrow the armoury and re-export to see the rest." onNarrow={vi.fn()} />);
        const line = screen.getByRole('status');
        expect(line).toHaveTextContent('Showing the first 5,000 items (ceiling 5,000).');
        expect(line).toHaveTextContent('Archive or narrow the armoury and re-export to see the rest.');
        expect(line).not.toHaveTextContent('Narrow the range to see the rest.');
        expect(screen.getByRole('button', { name: 'Narrow the range' })).toBeInTheDocument();
        expect(line).not.toHaveAttribute('remedy');
    });

    it('says "Entries older than … are not included" in the viewer’s date, never the instant', () => {
        const { rerender } = render(<Provenance {...ledger} prefs={{ timezone: 'UTC', dateFormat: 'iso_24h' }} />);
        const line = screen.getByRole('status');
        expect(line).toHaveTextContent('Entries older than 2026-06-12 are not included.');
        expect(line).not.toHaveTextContent('T14:23');
        expect(line).not.toHaveTextContent('was not looked at');
        rerender(<Provenance {...ledger} prefs={{ timezone: 'UTC', dateFormat: 'compact_12h' }} />);
        expect(screen.getByRole('status')).toHaveTextContent('Entries older than 12 Jun 26 are not included.');
    });

    it('a short server read renders as partial', () => {
        render(<Provenance scope="server" counted={100} of={340} what="events" />);
        const line = screen.getByRole('status');
        expect(line).toHaveAttribute('data-provenance', 'partial');
        expect(line).toHaveTextContent('Showing 100 of 340 events.');
    });
});

describe('<ProvenanceEmpty /> — the honest empty', () => {
    it('says "Nothing found in what we looked at" for a bounded read, never a bare "Nothing found"', () => {
        render(<ProvenanceEmpty {...cache} />);
        const empty = screen.getByRole('status');
        expect(empty).toHaveTextContent('Nothing found in what we looked at.');
        expect(empty.textContent?.trim()).not.toMatch(/^nothing found\.?$/i);
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('offers the server search for a CACHE read with a handler, and calls it', () => {
        const onSearchServer = vi.fn();
        render(<ProvenanceEmpty {...cache} onSearchServer={onSearchServer} />);
        fireEvent.click(screen.getByRole('button', { name: 'Search the server instead' }));
        expect(onSearchServer).toHaveBeenCalledTimes(1);
    });

    it('never offers the server search for a partial read — that read already came from the server', () => {
        render(<ProvenanceEmpty {...partial} onSearchServer={vi.fn()} />);
        expect(screen.getByRole('status')).toHaveTextContent('Nothing found in what we looked at.');
        expect(screen.queryByRole('button')).toBeNull();
        // A short server read is a partial read here too.
        render(<ProvenanceEmpty scope="server" counted={0} of={12} what="events" onSearchServer={vi.fn()} />);
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('renders nothing for a complete server read — that empty belongs to the caller', () => {
        const { container } = render(<ProvenanceEmpty {...completeUnknownTotal} counted={0} onSearchServer={vi.fn()} />);
        expect(container.firstChild).toBeNull();
    });

    it('renders nothing for a partial read whose numbers say the cap was not reached', () => {
        const { container } = render(<ProvenanceEmpty scope="partial" counted={0} of={null} limit={5000} what="items" onSearchServer={vi.fn()} />);
        expect(container.firstChild).toBeNull();
    });

    it('takes the singular as an input, never as an attribute', () => {
        render(<ProvenanceEmpty scope="cache" counted={1} of={null} what="records" whatOne="record" data-testid="empty" />);
        const empty = screen.getByTestId('empty');
        expect(empty).toHaveTextContent('Nothing found in what we looked at.');
        expect(empty).not.toHaveAttribute('whatone');
    });

    it('keeps role="status" against a loosely typed spread', () => {
        const loose = { role: 'alert', 'data-testid': 'empty' } as unknown as Partial<ProvenanceProps>;
        render(<ProvenanceEmpty {...cache} {...loose} />);
        expect(screen.getByTestId('empty')).toHaveAttribute('role', 'status');
        expect(screen.queryByRole('alert')).toBeNull();
    });
});
