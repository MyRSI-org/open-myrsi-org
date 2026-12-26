// =============================================================================
// The share ledger
// =============================================================================
// APPEND-ONLY. The one writer is appendShareLedger, called by serveFeed (lib/db/feedGate.ts) for an alliance key AFTER the
// response is built and BEFORE it is handed back, and by shareBulletinWithAllies (lib/db/intel.ts) for every partner a
// bulletin copy was decided for (no key: `api_key_id` NULL): each record once per outcome and reason (037's UNIQUE NULLS
// NOT DISTINCT (organization_id, partner_org_id, record_kind, record_id, outcome, reason)), as INSERT ... ON CONFLICT DO
// NOTHING, so a later pull of the same record for the same outcome and reason adds nothing and never rewrites the row the
// first one wrote, and one for another reason (a full send after a send with its place cut) is its own line. The six
// columns here and 037's key ship together (either alone is 42P10 on every write). A failed write throws, and serveFeed
// then serves NOTHING (the pull fails closed). There is no update or delete path on this table anywhere
// (tests/allianceLedgerAppendOnly); a partner's departure keeps our rows (035: alliance_id and api_key_id SET NULL).
// The client is injected for the reason feedGate's is: its callers' suites mock different layers.

import type { ShareOutcome, ShareReason, ShareRecordKind } from '../../alliances.js';
import { csvDocument } from '../../csv.js';

/** One line: a record our feed sent a partner or withheld from it. */
export interface ShareLedgerEntry {
    readonly kind: ShareRecordKind;
    readonly recordId: string;
    readonly level: number;
    readonly outcome: ShareOutcome;
    readonly reason: ShareReason | null;
}

/** Whose ledger and which pull. */
export interface ShareLedgerPull {
    readonly organizationId: string;
    readonly partnerOrgId: string;
    readonly allianceId: string;
    /** The key the partner pulled with; null only for a copy written straight into their org (shareBulletinWithAllies). */
    readonly keyId: string | null;
}

/** The only verb the writer has. */
export interface LedgerClient {
    from(table: string): {
        upsert(rows: readonly Record<string, unknown>[], options: { onConflict: string; ignoreDuplicates: boolean }): PromiseLike<{ error: unknown }>;
    };
}

export const SHARE_LEDGER_TABLE = 'alliance_share_ledger';
/** 037's key: once per outcome AND reason (a NULL reason one value). */
const ONCE_PER_OUTCOME = 'organization_id,partner_org_id,record_kind,record_id,outcome,reason';
/** Rows per insert. */
const LEDGER_BATCH = 500;

/** 035's reason pair: a record sent carries no reason or places_stripped; one withheld always its reason. */
function pairHolds(e: ShareLedgerEntry): boolean {
    if (e.outcome === 'sent') return e.reason === null || e.reason === 'places_stripped';
    return e.reason !== null && e.reason !== 'places_stripped';
}

/**
 * Append the pull's lines. Malformed input (a reason that breaks 035's pair, a negative or fractional level, no record
 * id) throws before anything is written. Throws on any failed write: the caller fails the pull closed.
 */
export async function appendShareLedger(client: LedgerClient, pull: ShareLedgerPull, entries: readonly ShareLedgerEntry[]): Promise<number> {
    if (!pull.organizationId) throw new Error('appendShareLedger: organizationId is required');
    if (!pull.partnerOrgId || !pull.allianceId || (pull.keyId !== null && !pull.keyId)) throw new Error('appendShareLedger: the pull must name its partner, alliance and key');
    const seen = new Set<string>();
    const rows: Record<string, unknown>[] = [];
    for (const e of entries) {
        if (typeof e.recordId !== 'string' || e.recordId === '') throw new Error('appendShareLedger: a line must name its record');
        if (!Number.isSafeInteger(e.level) || e.level < 0) throw new Error('appendShareLedger: a level is a whole number from 0');
        if (!pairHolds(e)) throw new Error('appendShareLedger: an outcome and its reason do not agree');
        const k = `${e.kind}:${e.recordId}:${e.outcome}:${e.reason ?? ''}`;
        if (seen.has(k)) continue;
        seen.add(k);
        rows.push({
            organization_id: pull.organizationId,
            partner_org_id: pull.partnerOrgId,
            alliance_id: pull.allianceId,
            api_key_id: pull.keyId,
            record_kind: e.kind,
            record_id: e.recordId,
            level: e.level,
            outcome: e.outcome,
            reason: e.reason,
        });
    }
    for (let i = 0; i < rows.length; i += LEDGER_BATCH) {
        const { error } = await client.from(SHARE_LEDGER_TABLE).upsert(rows.slice(i, i + LEDGER_BATCH), { onConflict: ONCE_PER_OUTCOME, ignoreDuplicates: true });
        if (error) throw new Error('The share ledger could not be written.');
    }
    return rows.length;
}

// ── The CSV ─────────────────────

/** Rows per page: PostgREST's own cut. The loop runs to an EMPTY page, so a server cap below this only adds pages. */
export const LEDGER_CSV_PAGE = 1000;
/** The most rows one download holds. */
export const LEDGER_CSV_CAP = 50_000;
/** The download's last line when the cap cut it (never a confident "complete" for a cut answer). */
export const ledgerCsvTruncatedWords = (cap: number): string => `Truncated at ${cap.toLocaleString('en-GB')} rows; narrow the dates`;
export const LEDGER_CSV_HEADER = ['When', 'Kind', 'Record', 'Level', 'Outcome', 'Reason'] as const;

/**
 * Who reads the ledger: a line whose record sits above the reader's clearance is drawn as a withheld line, its record
 * id and level never handed over, on screen and in the CSV alike. intel:manage reads every level.
 */
export interface LedgerReader { readonly level: number; readonly bypass: boolean }
/** The narrowest reader: level 0, no bypass (what an absent reader is). */
export const NARROWEST_LEDGER_READER: LedgerReader = Object.freeze({ level: 0, bypass: false });
/** Does the reader clear a line at `level`? A level that is not a whole number from 0 is never cleared. */
export function ledgerLineClears(reader: LedgerReader, level: unknown): boolean {
    if (reader.bypass === true) return true;
    const n = Number(level);
    return Number.isSafeInteger(n) && n >= 0 && n <= reader.level;
}
/** The record cell of a line above the reader (the CSV's; the screen says the same). */
export const LEDGER_WITHHELD_WORD = 'Withheld';

/** The slice of a PostgREST builder the reader uses. */
export interface LedgerReadQuery extends PromiseLike<{ data: unknown; error: unknown }> {
    eq(column: string, value: string): LedgerReadQuery;
    lt(column: string, value: number | string): LedgerReadQuery;
    gte(column: string, value: string): LedgerReadQuery;
    order(column: string, options: { ascending: boolean }): LedgerReadQuery;
    limit(count: number): LedgerReadQuery;
}
export interface LedgerReadClient {
    from(table: string): { select(columns: string): LedgerReadQuery };
}

interface LedgerCsvRow { id: number; at: string; record_kind: string; record_id: string; level: number; outcome: string; reason: string | null }
const LEDGER_CSV_COLS = 'id, at, record_kind, record_id, level, outcome, reason';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isIso = (v: string): boolean => Number.isFinite(Date.parse(v));

export interface LedgerCsv { readonly csv: string; readonly rows: number; readonly truncated: boolean }

/**
 * Our ledger with one partner as a CSV document (the shared formula-defusing writer, lib/csv.ts), newest first: a keyset
 * loop on `id` (descending, strictly below the last page's last id) of LEDGER_CSV_PAGE-row pages until a page comes back
 * EMPTY (so PostgREST's 1,000-row cut, or a lower server cap, never ends it early), to a hard cap; past the cap the
 * document's last line says it was truncated, in words. `since` (an ISO time) keeps only lines at or after it. Org-scoped
 * (fail closed); the partner is an id. Any failed read throws: never a short file that looks whole. A line above `reader`
 * (absent: the narrowest) names neither its record nor its level: "Withheld" and an empty cell.
 */
export async function readShareLedgerCsv(
    client: LedgerReadClient,
    organizationId: string,
    partnerOrgId: string,
    opts: { since?: string; cap?: number; reader?: LedgerReader } = {},
): Promise<LedgerCsv> {
    if (!organizationId) throw new Error('readShareLedgerCsv: organizationId is required');
    if (typeof partnerOrgId !== 'string' || !UUID.test(partnerOrgId)) throw new Error('readShareLedgerCsv: a partner org id is required');
    if (opts.since !== undefined && !isIso(opts.since)) throw new Error('readShareLedgerCsv: since is a time');
    const cap = opts.cap ?? LEDGER_CSV_CAP;
    if (!Number.isSafeInteger(cap) || cap < 1) throw new Error('readShareLedgerCsv: the cap is a whole number from 1');

    const rows: LedgerCsvRow[] = [];
    let cursor: number | null = null;
    let truncated = false;
    for (;;) {
        // One row past the cap is asked for, so a ledger of exactly `cap` rows is whole and one of `cap + 1` is cut.
        const want = Math.min(LEDGER_CSV_PAGE, cap + 1 - rows.length);
        let q = client.from(SHARE_LEDGER_TABLE).select(LEDGER_CSV_COLS)
            .eq('organization_id', organizationId).eq('partner_org_id', partnerOrgId);
        if (opts.since !== undefined) q = q.gte('at', opts.since);
        if (cursor !== null) q = q.lt('id', cursor);
        const { data, error } = await q.order('id', { ascending: false }).limit(want);
        if (error) throw new Error('The share ledger could not be read.');
        if (data !== null && data !== undefined && !Array.isArray(data)) throw new Error('The share ledger could not be read.');
        const page = (data ?? []) as LedgerCsvRow[];
        if (page.length === 0) break;
        const last = Number(page[page.length - 1].id);
        // The keyset must move down, or the loop would read one page for ever.
        if (!Number.isSafeInteger(last) || (cursor !== null && last >= cursor)) throw new Error('The share ledger could not be read.');
        rows.push(...page);
        cursor = last;
        if (rows.length > cap) { truncated = true; rows.length = cap; break; }
    }
    const reader = opts.reader ?? NARROWEST_LEDGER_READER;
    const body: unknown[][] = rows.map((r) => (ledgerLineClears(reader, r.level)
        ? [r.at, r.record_kind, r.record_id, Number(r.level), r.outcome, r.reason ?? '']
        : [r.at, r.record_kind, LEDGER_WITHHELD_WORD, '', r.outcome, r.reason ?? '']));
    if (truncated) body.push([ledgerCsvTruncatedWords(cap)]);
    return { csv: csvDocument(LEDGER_CSV_HEADER, body), rows: rows.length, truncated };
}
