import type { LedgerEntry } from '../../../../types';

/** The Treasury's recent entries: as many as the overview carried (lib/db/finances.ts OVERVIEW_RECENT_ENTRIES). */
export const RECENT_ENTRIES = 10;

/**
 * 16.0.6 — the newest entries of the bundle's ledger, in the server's order (newest first, the id breaking a tie): what the
 * overview's `recentEntries` held (the first ten of the same redacted page), kept live by the ledger's own patches, so no
 * overview is read again after a signal. A patched row from beyond the bundle's page (an old entry confirmed) lands at the
 * slice's head; ordering here keeps it where the ledger has it.
 */
export function newestEntries(ledger: readonly LedgerEntry[], n: number = RECENT_ENTRIES): LedgerEntry[] {
    const at = (e: LedgerEntry) => createdAtMicros(e.createdAt);
    return [...ledger]
        .sort((a, b) => (at(b) - at(a)) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
        .slice(0, n);
}

/**
 * A created time to the microsecond, as the database orders it: Date.parse keeps only the millisecond, so two entries in the
 * same millisecond would fall to the id where the server has them by time. Postgres prints a timestamp with up to six
 * fraction digits (trailing zeros dropped); the digits past the third are the microseconds.
 */
export function createdAtMicros(iso: string): number {
    const ms = Date.parse(iso);
    const fraction = /T[^.]*\.(\d+)/.exec(iso)?.[1] ?? '';
    return ms * 1000 + Number(`${fraction}000000`.slice(3, 6));
}
