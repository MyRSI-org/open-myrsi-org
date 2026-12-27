// =============================================================================
// The share ledger
// =============================================================================
// APPEND-ONLY. The one writer is appendShareLedger, called by serveFeed (lib/db/feedGate.ts) for an alliance key AFTER the
// response is built and BEFORE it is handed back, by shareBulletinWithAllies (lib/db/intel.ts) for every partner a bulletin
// copy was decided for (no key; each record once per outcome and reason (037's UNIQUE NULLS NOT DISTINCT (organization_id,
// partner_org_id, record_kind, record_id, outcome, reason)), as INSERT ... ON CONFLICT DO NOTHING, so a later pull of the same
// record for the same outcome and reason adds nothing and never rewrites the row the first one wrote, and one for another
// reason (a full send after a send with its place cut) is its own line. The six columns here and 037's key ship together
// (either alone is 42P10 on every write). A failed write throws, and serveFeed then serves NOTHING (the pull fails closed).
// There is no update or delete path on this table anywhere (tests/allianceLedgerAppendOnly); a partner's departure keeps our
// rows (035: alliance_id and api_key_id SET NULL). The client is injected for the reason feedGate's is: its callers' suites
// mock different layers.

import type { ShareOutcome, ShareReason, ShareRecordKind } from '../../alliances.js';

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
    /** The alliance. */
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
