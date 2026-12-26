import { csvDocument } from '../../../lib/csv';

/**
 * The warehouse stock CSV, as a module of its own.
 *
 * It lives here rather than in WhStockTab.tsx for two reasons, and the second is the
 * one that matters. The shallow reason is that react-refresh requires a component
 * file to export only components.
 *
 * csvDocument takes whole rows and has no per-cell opt-out, so after this there is
 * exactly one decision left to get wrong and it lives in lib/csv.ts.
 * tests/csvExportDefusal.test.ts calls this directly with a hostile row.
 */
const CSV_HEADER = ['Commodity', 'Quality', 'Category', 'Unit', 'Location', 'On Hand', 'Reserved', 'Notes'] as const;

export interface StockExportRow {
    commodity: string;
    quality: string;
    category: string;
    unit: string;
    location: string;
    onHand: number;
    reserved: number;
    notes: string;
}

/**
 * Assemble the warehouse stock CSV.
 *
 * EXPORTED, and at module scope, so the formula defusal can be tested without
 * rendering the tab. That check could not fail: with eight call sites, dropping one
 * (say `csvCell(r.notes)` -> `r.notes`, and notes are member-authored free text)
 * leaves the import used, lint quiet and the regex green.
 *
 * csvDocument has no per-cell opt-out, so after this there is exactly one decision
 * left to get wrong and it lives in lib/csv.ts. tests/csvExportDefusal.test.ts calls
 * this function directly with a hostile row.
 */
export function stockExportCsv(rows: readonly StockExportRow[]): string {
    return csvDocument(CSV_HEADER, rows.map(r => [
        r.commodity, r.quality, r.category, r.unit, r.location, r.onHand, r.reserved, r.notes,
    ]));
}
