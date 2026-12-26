import apiService from '../../../../../services/apiService';
import {
    auditAreaOf, isAuditActionKey, isAuditArea, isAuditTargetKind,
    type AuditActor, type AuditArea, type AuditLine,
} from '../../../../../lib/auditLog/vocabulary';
import type { CursorPage } from '../../../../shared/ui/surface/useCursorPages';

/**
 * Platform › Audit log's one read: subset `audit_log` (admin:audit:view, Client-refused by the role id; lib/db/auditLog.ts
 * readAuditLog), newest first, 50 a page by the server's keyset. Both filters run in SQL: `area` (a vocabulary area) and
 * `signer` (`owner` for the account owner, or a member's numeric id). A malformed answer throws (the page says it could not
 * read), never an empty log; a line this build cannot read is left out, as the server leaves one out.
 */
export interface AuditFilter {
    area: AuditArea | null;
    /** `owner`, or a member's id as the facet carries it (a string of digits). */
    signer: string | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isMemberId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

function actorOf(v: unknown): AuditActor | null {
    if (!isObj(v)) return null;
    if (v.kind === 'account_owner') return { kind: 'account_owner' };
    if (v.kind === 'platform') return { kind: 'platform' };
    if (v.kind === 'member' && isMemberId(v.memberId)) return { kind: 'member', memberId: v.memberId };
    return null;
}

/** One line off the wire, rebuilt key by key (a stray key never rides on), or null when it is not one. */
export function landAuditLine(v: unknown): AuditLine | null {
    if (!isObj(v) || typeof v.id !== 'string' || typeof v.at !== 'string' || !isAuditActionKey(v.action)) return null;
    const actor = actorOf(v.actor);
    if (!actor) return null;
    let target: AuditLine['target'] = null;
    if (isObj(v.target) && isAuditTargetKind(v.target.kind) && typeof v.target.id === 'string') target = { kind: v.target.kind, id: v.target.id };
    return {
        id: v.id,
        at: v.at,
        actor,
        action: v.action,
        // The area is the key's own first segment, whatever the wire says.
        area: auditAreaOf(v.action),
        target,
        detail: typeof v.detail === 'string' && v.detail !== '' ? v.detail : null,
    };
}

/** The subset's query: `audit_log`, then each set filter and the cursor, each encoded. */
export function auditLogQuery(cursor: string | null, filter: AuditFilter): string {
    let q = 'audit_log';
    if (cursor !== null) q += `&after=${encodeURIComponent(cursor)}`;
    if (filter.area !== null && isAuditArea(filter.area)) q += `&area=${encodeURIComponent(filter.area)}`;
    if (filter.signer !== null && (filter.signer === 'owner' || /^[1-9]\d{0,9}$/.test(filter.signer))) q += `&actor=${encodeURIComponent(filter.signer)}`;
    return q;
}

export async function readAuditPage(cursor: string | null, filter: AuditFilter): Promise<CursorPage<AuditLine, string>> {
    const raw: unknown = await apiService.getStateSubset(auditLogQuery(cursor, filter));
    if (!isObj(raw) || !Array.isArray(raw.lines)) throw new Error('audit_log: unexpected answer');
    const rows: AuditLine[] = [];
    for (const l of raw.lines) {
        const line = landAuditLine(l);
        if (line) rows.push(line);
    }
    return { rows, next: typeof raw.next === 'string' && raw.next !== '' ? raw.next : null };
}
