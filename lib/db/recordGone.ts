// A missing id and another org's id are answered alike, status and words, so no answer tells them apart; and a write
// answers success only when its RETURNING rows (`.select('id')`) prove it matched a row in this org. Nothing is notified
// or broadcast for a write that matched nothing.
import { RenderableDenial } from '../errors.js';

/** The words of the ONE 404 (the house's RECORD_GONE, as Academy, Alliances and Marketplace say it). */
export const RECORD_GONE_WORDS = 'That is no longer available.';

/** The ONE answer: 404, RECORD_GONE, one audit record. `fields` carry ids only. */
export function recordGoneDenial(organizationId: string, fields: Record<string, string | number | null> = {}): RenderableDenial {
    return new RenderableDenial(RECORD_GONE_WORDS, {
        auditEvent: 'authz.not_found.denied',
        outcome: 'refused',
        clientCode: 'RECORD_GONE',
        httpStatus: 404,
        fields: { organizationId, ...fields },
    });
}

/** Throws the ONE answer unless a write's RETURNING rows hold at least one row (an org-scoped write that matched). */
export function assertWroteRow(rows: unknown, organizationId: string, fields: Record<string, string | number | null> = {}): void {
    if (!Array.isArray(rows) || rows.length === 0) throw recordGoneDenial(organizationId, fields);
}

/** A client-sent id for audit fields: a positive integer or a short string, never an object or an array. */
export function auditId(v: unknown): string | number | null {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.length <= 64) return v;
    return null;
}
