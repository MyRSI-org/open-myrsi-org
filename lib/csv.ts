/**
 * CSV export helpers.
 *
 * There were several hand-rolled escapers in the tree with different safety
 * properties, and only ONE of them neutralised spreadsheet formula injection.
 * Adding a report without a shared helper forked another. This is that helper.
 *
 * MIGRATION COMPLETE. Every CSV-producing surface now routes through csvCell —
 * the Academy reports, the warehouse stock export, the platform-admin exports
 * and the two server-built documents (lib/db/finances.ts exportLedgerCsv,
 * lib/db/quartermaster.ts exportInventoryCsv). The four local escapers are gone.
 *
 * tests/csvFormulaInjection.test.ts pins that: it asserts csvCell's behaviour AND
 * greps the tree for a re-forked escaper, because the failure mode here is not a
 * regression in this file — it is the next export helper being written by hand.
 */

/**
 * Quote a value for CSV, and defuse it as a formula.
 *
 * Two separate jobs:
 *  1. RFC 4180 quoting so commas, quotes and newlines survive a round trip.
 *  2. Neutralising the leading characters Excel, LibreOffice and Google Sheets
 *     treat as the start of a FORMULA. Prefixing an apostrophe forces the cell to
 *     text; the apostrophe is not displayed by the spreadsheet.
 */
export function csvCell(value: unknown): string {
    const s = value == null ? '' : String(value);
    // Defuse STRINGS only. A number has no formula risk — its string form just
    // happens to share a lead-in character with one.
    //
    // The first cut defused on String(value) regardless of type, which quietly
    // broke the finance ledger: withdrawal amounts are stored NEGATIVE
    // (lib/db/finances.ts), so every withdrawal exported as "'-2500" while
    // deposits stayed numeric. Excel, Sheets and LibreOffice then import a
    // mixed-type amount column and SUM() silently omits every withdrawal — the
    // ledger's net is wrong, with nothing on screen to say so. The Academy
    // exports that justified this helper carried no signed money, which is why
    // it surfaced only when finances and quartermaster were migrated onto it.
    //
    // bigint is included because a JS bigint is likewise a number the caller
    // meant as a quantity. Booleans and dates stringify to values that cannot
    // start a formula, so they need no special case.
    const isNumeric = typeof value === 'number' || typeof value === 'bigint';
    const defused = !isNumeric && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${defused.replace(/"/g, '""')}"`;
}

/** Build a CSV document. Every cell goes through csvCell — there is no opt-out. */
export function csvDocument(header: readonly string[], rows: readonly (readonly unknown[])[]): string {
    const lines = [header.map(csvCell).join(',')];
    for (const row of rows) lines.push(row.map(csvCell).join(','));
    // CRLF is what RFC 4180 specifies and what Excel expects.
    return lines.join('\r\n');
}

/** A filesystem-safe filename stem from a human label. */
export function csvFilename(label: string, fallback = 'export'): string {
    const stem = label.replace(/[^a-z0-9]+/gi, '-').toLowerCase().replace(/^-+|-+$/g, '');
    return `${stem || fallback}.csv`;
}

/** Trigger a browser download of a CSV document. Client-only. */
export function downloadCsv(filename: string, content: string): void {
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}
