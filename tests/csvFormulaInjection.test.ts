// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { csvCell, csvDocument } from '../lib/csv';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// CSV formula injection — every export routes through one defusing helper
// =============================================================================
// THE BUG: lib/csv.ts's csvCell defuses the leading characters Excel, LibreOffice
// and Google Sheets treat as the start of a FORMULA — but its own docstring
// recorded that the warehouse and portal exporters were "deliberately NOT
// migrated… tracked separately", and the two server-built documents were never
// migrated either. Four hand-rolled escapers remained, each doing RFC-4180
// quoting and none doing formula defusal:
//
//   lib/db/finances.ts          exportLedgerCsv      (memo, notes, counterparty)
//   lib/db/quartermaster.ts     exportInventoryCsv   (item name, location, notes)
//
// Every cell in those is member- or customer-controlled free text, the file is
// opened by the org's own staff in a spreadsheet, and none of the app's CSP or
// HTML-sanitiser work touches it — the payload executes in Excel, not the browser.
//
// THE REAL FAILURE MODE is not a regression inside csvCell. It is the NEXT export
// helper being written by hand, which is how four of these appeared. So the
// load-bearing test here is the RATCHET at the bottom, not the unit tests.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

describe('csvCell defuses the formula lead-ins', () => {
    // The four characters a spreadsheet treats as "this cell is a formula", plus
    // the two whitespace lead-ins that let an attacker hide one from a reader.
    for (const lead of ['=', '+', '-', '@', '\t', '\r']) {
        it(`prefixes an apostrophe before a leading ${JSON.stringify(lead)}`, () => {
            const out = csvCell(`${lead}cmd|'/c calc'!A1`);
            expect(out.startsWith(`"'${lead}`)).toBe(true);
        });
    }

    it('leaves an ordinary value alone apart from quoting', () => {
        expect(csvCell('Kestrel')).toBe('"Kestrel"');
    });

    it('only defuses a LEADING lead-in, not one mid-string', () => {
        expect(csvCell('a=b')).toBe('"a=b"');
    });

    it('still does the RFC 4180 job: embedded quotes, commas and newlines', () => {
        expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
        expect(csvCell('two\nlines')).toBe('"two\nlines"');
    });

    it('renders null and undefined as an empty quoted cell, not "null"', () => {
        expect(csvCell(null)).toBe('""');
        expect(csvCell(undefined)).toBe('""');
    });

    it('defuses a numeric-looking string that is actually a formula', () => {
        // A negative number and a formula share a lead-in; quoting the defused
        // form keeps the value readable while making it inert.
        expect(csvCell('-1+1')).toBe(`"'-1+1"`);
    });

    it('csvDocument routes the header as well as the body', () => {
        const doc = csvDocument(['=header'], [['=body']]);
        expect(doc).toContain(`"'=header"`);
        expect(doc).toContain(`"'=body"`);
    });
});

// ---------------------------------------------------------------------------
// The ratchet
// ---------------------------------------------------------------------------
const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-server', '.git', 'coverage', '.vite']);

function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        if (SKIP_DIRS.has(name)) continue;
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) walk(full, out);
        else if (/\.(ts|tsx)$/.test(name)) out.push(full);
    }
    return out;
}

describe('no hand-rolled CSV escaper may be re-forked', () => {
    it('the RFC-4180 quote-doubling idiom appears ONLY in lib/csv.ts', () => {
        // `.replace(/"/g, '""')` is the fingerprint of a hand-written CSV escaper —
        // it is what all four of the removed ones had in common, and it does not
        // occur in HTML or URL escaping (those emit &quot; or %22). If this fires,
        // someone has written a fifth escaper: route it through csvCell instead,
        // which quotes AND defuses.
        const offenders = walk(ROOT)
            .filter(f => !f.endsWith(`${path.sep}csv.ts`))
            .filter(f => !f.endsWith('csvFormulaInjection.test.ts'))
            .filter(f => /replace\(\/"\/g,\s*'""'\)/.test(readFileSync(f, 'utf8')))
            .map(f => path.relative(ROOT, f));

        expect(offenders).toEqual([]);
    }, timeBudget(60_000));

});

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// This replaces `every known CSV-producing file imports the shared helper`, which
// was deleted in the same commit that added tests/csvExportDefusal.test.ts.
//
// WHY THAT TEST WAS NOT LOAD-BEARING. It asserted that each producing FILE imports
// csvCell. Seven of the nine export sites call the helper more than once — WhStockTab
// had eight, one per column — so removing a single call left the import used and the
// assertion green. It could only ever have caught a producer that imported nothing at
// all, and the fingerprint ratchet above already catches the version of that which
// hand-rolls an escaper.
//
// THE DIVISION OF LABOUR is now explicit, and each part catches something the others
// cannot:
//   * the fingerprint ratchet above — someone RE-FORKS an escaper;
//   * this inventory — someone adds a TENTH export site (a new producer appears in
//     the tree and is not in the table, so it goes red until it is classified and,
//     if it produces, given a behavioural test);
//   * tests/csvExportDefusal.test.ts — someone LOSES defusal inside an existing
//     producer, which is the mutation the deleted test could not see.
//
// A repo-wide ban on `.join(',')` was considered and rejected: lib/db/quartermaster.ts
// and lib/db.ts use it to build PostgREST `or` strings, so the check has to be scoped
// to producers, which is what `every PRODUCER assembles through csvDocument` does.
describe('the CSV surface inventory is complete and classified', () => {
    /**
     * Every file in the tree that touches CSV, with its ROLE.
     *
     *   PRODUCER      assembles cells from data — the only role that can leak a live
     *                 formula, so each names the behavioural test covering it.
     *   ROW_SOURCE    returns row OBJECTS; a client assembles them.
     *   SINK          downloads a string somebody else built.
     *   FILENAME_ONLY names a .csv file and handles no cells.
     */
    const INVENTORY: Record<string, { role: 'PRODUCER' | 'ROW_SOURCE' | 'SINK' | 'FILENAME_ONLY'; coveredBy?: string }> = {
        'lib/db/finances.ts': { role: 'PRODUCER', coveredBy: 'csvExportDefusal.test.ts' },
        'lib/db/quartermaster.ts': { role: 'PRODUCER', coveredBy: 'csvExportDefusal.test.ts' },
        'components/views/warehouse/stockExportCsv.ts': { role: 'PRODUCER', coveredBy: 'csvExportDefusal.test.ts' },
        // The Stock page took the stock export over from WhStockTab.
        'components/views/warehouse/stock/StockPage.tsx': { role: 'SINK' },
        // The Logistics ledger and the buy list.
        'components/views/logistics/logisticsModel.ts': { role: 'PRODUCER', coveredBy: 'logisticsCsv.test.ts' },
        'components/views/logistics/ledger/LedgerPage.tsx': { role: 'SINK' },
        'components/views/logistics/short/ShortListPage.tsx': { role: 'SINK' },
        // Records' three bands, each through csvDocument (no per-member rate column).
        'lib/academyCsv.ts': { role: 'PRODUCER', coveredBy: 'csvExportDefusal.test.ts' },
        // The share ledger's CSV (readShareLedgerCsv), through csvDocument.
        'lib/db/alliances/ledger.ts': { role: 'PRODUCER', coveredBy: 'allianceLedgerCsv.test.ts' },
        // Records downloads those documents; it assembles no cell itself.
        'components/views/academy/records/RecordsPage.tsx': { role: 'SINK' },

        'lib/db/warehouse.ts': { role: 'ROW_SOURCE' },

        'components/views/finances/ledger/exportLedger.ts': { role: 'SINK' },
        'components/views/quartermaster/armoury/ArmouryPage.tsx': { role: 'SINK' },

        'api/actions/finances.ts': { role: 'FILENAME_ONLY' },
        'api/actions/quartermaster.ts': { role: 'FILENAME_ONLY' },
    };

    /** Anything that imports lib/csv, emits the CSV mime type, or names a .csv file. */
    function csvTouchingFiles(): string[] {
        return walk(ROOT)
            .filter(f => !f.endsWith(`${path.sep}csv.ts`))
            .filter(f => !f.includes(`${path.sep}tests${path.sep}`))
            .filter(f => {
                const src = readFileSync(f, 'utf8');
                return /from ['"][^'"]*\/csv(\.js)?['"]/.test(src)
                    || src.includes('text/csv')
                    || /['"`][^'"`]*\.csv['"`]/.test(src);
            })
            .map(f => path.relative(ROOT, f).split(path.sep).join('/'))
            .sort();
    }

    it('no CSV surface exists outside the table', () => {
        const found = csvTouchingFiles();
        const undeclared = found.filter(f => !(f in INVENTORY));
        expect(
            undeclared,
            'new CSV surface(s) with no entry in INVENTORY. Classify each: a PRODUCER ' +
            'assembles cells and needs a behavioural test in tests/csvExportDefusal.test.ts; ' +
            'a SINK/ROW_SOURCE/FILENAME_ONLY only needs the entry:\n  ' + undeclared.join('\n  '),
        ).toEqual([]);
    }, timeBudget(60_000));

    it('the table names no file that has stopped touching CSV', () => {
        // The other direction — a stale entry makes the inventory look more complete
        // than it is, and would let a genuinely new producer inherit a stale row.
        const found = new Set(csvTouchingFiles());
        const stale = Object.keys(INVENTORY).filter(f => !found.has(f)).sort();
        expect(stale, 'INVENTORY entries that no longer touch CSV — remove them:\n  ' + stale.join('\n  ')).toEqual([]);
    }, timeBudget(60_000));

    /**
     * Strip `//` and block comments before scanning for a code pattern.
     *
     * Not optional. The hand-assembly check below fired on the sentence in
     * lib/db/finances.ts that EXPLAINS why the file no longer hand-assembles.
     * Either way the scanner must read code, not commentary.
     */
    // CRLF-SAFE, and it has to be. The previous form split on '\n' and applied /\/\/.*$/
    // per line, which strips nothing at all on a CRLF checkout: '.' does not match '\r',
    // and '$' without the m flag anchors to end-of-string, so the match fails after the
    // comment text and backtracking cannot rescue it. Every file in INVENTORY is 100% CRLF
    // in a Windows working tree, so on that machine this scanner was reading commentary as
    // code — a false RED on the explanatory comment below at lib/db/finances.ts:708, and,
    // in the direction that matters, a false GREEN for a new producer whose only mention of
    // csvDocument is a TODO comment. Git stores LF, so CI never saw it. Same idiom as
    // tests/rosterFieldMinimisation.test.ts:182.
    const stripComments = (src: string) =>
        src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n\r]*/g, '');

    it('every PRODUCER assembles through csvDocument, so there is no per-cell opt-out', () => {
        // csvCell is per-cell and therefore losable one column at a time; csvDocument
        // takes the whole row and cannot be. WhStockTab was the last hand-assembler
        // (eight csvCell calls plus a raw header join), which is exactly why its
        // mutation was invisible to lint and to the deleted import-presence test.
        const offenders: string[] = [];
        for (const [rel, meta] of Object.entries(INVENTORY)) {
            if (meta.role !== 'PRODUCER') continue;
            const src = stripComments(readFileSync(path.join(ROOT, ...rel.split('/')), 'utf8'));
            // A CALL, not a mention. `\bcsvDocument\b` is satisfied by the import line
            // alone, so deleting the real call while leaving the import kept this green.
            if (!/csvDocument\s*\(/.test(src)) offenders.push(`${rel} — does not call csvDocument`);
            if (/\[\s*\w*[Hh]eader\w*\.join\(','\)\s*\]/.test(src)) offenders.push(`${rel} — hand-assembles a document`);
        }
        expect(offenders, 'producers must build documents with csvDocument:\n  ' + offenders.join('\n  ')).toEqual([]);
    });

    it('the comment stripper actually strips, on both line endings', () => {
        // Guard the guard: without this, a stripper that silently matched nothing
        // would make the check above pass on prose again, in the other direction.
        expect(stripComments("const a = 1; // [header.join(',')]\n/* x */const b = 2;"))
            .toBe('const a = 1; \nconst b = 2;');

        // The case that was missing, and the reason the bug survived: the old fixture was
        // LF-only while every file this scanner reads is CRLF on a Windows checkout, so the
        // guard passed on a stripper that was a total no-op against the real inputs.
        expect(stripComments("const a = 1; // [header.join(',')]\r\n/* x */const b = 2;"))
            .toBe('const a = 1; \r\nconst b = 2;');

        // And prove it strips a REAL file with the line endings that file actually has —
        // a synthetic fixture cannot go stale, but it also cannot notice that it stopped
        // resembling the input. Pattern borrowed from tests/opStartNotice.test.ts:227.
        const real = readFileSync(path.join(ROOT, 'lib', 'db', 'finances.ts'), 'utf8');
        expect(stripComments(real).length, 'stripComments removed nothing from lib/db/finances.ts')
            .toBeLessThan(real.length);
    });

    it('every PRODUCER names the test that covers it', () => {
        const uncovered = Object.entries(INVENTORY)
            .filter(([, m]) => m.role === 'PRODUCER' && !m.coveredBy)
            .map(([f]) => f);
        expect(uncovered, 'a producer with no named behavioural coverage:\n  ' + uncovered.join('\n  ')).toEqual([]);
    });

    it('and the named test FILE actually imports it', () => {
        // `coveredBy` was unverified free text, and it was already false in the commit
        // that introduced it: whMovementsCsv.ts was recorded as covered by
        // csvExportDefusal.test.ts, which never imported buildMovementsCsv. A ratchet
        // that only checks the field is non-empty ratchets nothing — it records an
        // intention and calls it coverage. Follow the string.
        const wrong: string[] = [];
        for (const [file, meta] of Object.entries(INVENTORY)) {
            if (meta.role !== 'PRODUCER' || !meta.coveredBy) continue;
            // Some producers are covered by a named group of unit tests rather than by
            // importing the module — csvDocument's own assembly tests. Those name a
            // describe, not a file, and are excluded by the .test.ts suffix.
            if (!meta.coveredBy.endsWith('.test.ts')) continue;

            const suite = path.join(HERE, meta.coveredBy);
            if (!existsSync(suite)) { wrong.push(`${file} — names ${meta.coveredBy}, which does not exist`); continue; }
            const src = readFileSync(suite, 'utf8');
            // The producer's own module specifier, however it is spelled relative to
            // tests/ — matching on the basename is enough to tell "imported" from "not
            // mentioned at all", which is the failure that actually happened.
            const base = file.split('/').pop()!.replace(/\.tsx?$/, '');
            const imported = new RegExp(`from '[^']*${base}'`).test(src);
            if (!imported) wrong.push(`${file} — ${meta.coveredBy} never imports it`);
        }
        expect(wrong, 'coveredBy names a suite that does not exercise the producer:\n  ' + wrong.join('\n  ')).toEqual([]);
    });
});
