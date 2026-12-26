/**
 * The treasury's one CSV sink (tests/csvFormulaInjection.test.ts. The server builds every cell (lib/db/finances.ts
 * exportLedgerCsv, defused there and redacted per viewer); this only hands the file it returned to the browser. The
 * Treasury's Export and the Ledger's "Export this view" both come through here.
 */
import type { LedgerSearchGap } from '../../../../types';
import { LEDGER_SEARCH_OPERATIONS_WORDS } from '../../../../lib/ledger';

export interface LedgerExportResult {
    csv: string;
    filename?: string;
    /** The file stopped at its ceiling (the server says so in the file too). */
    truncated?: boolean;
    /** Its search could not reach every row it may match (a read failed or a cap was reached). */
    partial?: boolean;
}

/** The most entries one file carries. */
export const LEDGER_EXPORT_LIMIT = 5000;

/** The toast's second line: said only when the file stopped short, or its search could not reach every entry. */
export function exportedWords(res: LedgerExportResult): string | undefined {
    const words = [
        res.truncated === true ? `Stopped at ${LEDGER_EXPORT_LIMIT.toLocaleString('en-GB')} entries.` : null,
        res.partial === true ? LEDGER_SEARCH_PARTIAL : null,
    ].filter((w): w is string => w !== null);
    return words.length > 0 ? words.join(' ') : undefined;
}

/** Said once when a search could not reach every entry it may match (never a confident "no matches"). */
export const LEDGER_SEARCH_PARTIAL = 'Some entries could not be searched.';

/**
 * The partial line with its next step, by why it was partial (the server's `gaps`): a read that failed is "just now"
 * (the screen offers Try again) and too many members named asks for a longer search. Unknown or none: the plain line.
 */
export function ledgerSearchGapWords(gaps: readonly LedgerSearchGap[] | undefined): string {
    const g = new Set(gaps ?? []);
    const parts: string[] = [];
    if (g.has('names')) parts.push(LEDGER_SEARCH_PARTIAL, 'Try a longer search.');
    else if (g.has('reads')) parts.push('Some entries could not be searched just now.');
    // The search judged the latest 500 operations the ledger names, and says so.
    if (g.has('operations')) parts.push(LEDGER_SEARCH_OPERATIONS_WORDS);
    return parts.length > 0 ? parts.join(' ') : LEDGER_SEARCH_PARTIAL;
}

export function downloadLedgerCsv(res: LedgerExportResult): void {
    const blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = res.filename || 'ledger.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
}

export function isLedgerExportResult(v: unknown): v is LedgerExportResult {
    return typeof v === 'object' && v !== null && typeof (v as { csv?: unknown }).csv === 'string';
}
