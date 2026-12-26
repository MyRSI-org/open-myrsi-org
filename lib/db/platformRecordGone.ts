// the operator's one answer for an id an operator sent that matched no row: the portal's own refusal in words
// (PlatformRefusal: no audit record, no 403, no "FAILED" row), 404, in the house's RECORD_GONE words. A portal write answers
// success only when its RETURNING rows (`.select('id')`) prove it matched a row.
import { PlatformRefusal } from '../errors.js';
import { RECORD_GONE_WORDS } from './recordGone.js';

/** The ONE portal answer for a record that is gone (or never was): 404, RECORD_GONE. */
export function platformRecordGone(): PlatformRefusal {
    return new PlatformRefusal(RECORD_GONE_WORDS, { httpStatus: 404, clientCode: 'RECORD_GONE' });
}

/** Throws the ONE portal answer unless a write's RETURNING rows hold at least one row. */
export function assertPlatformWroteRow(rows: unknown): void {
    if (!Array.isArray(rows) || rows.length === 0) throw platformRecordGone();
}
