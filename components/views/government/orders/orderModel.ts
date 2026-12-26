/**
 * Standing orders' pure half: the status words, "Applies to" from the order's explicit scope, how `gov_order` lands, and
 * which verbs this viewer has. The author while holding the office, whoever holds the office now with the power to issue,
 * or gov:admin. Every verb is read from the viewer's permissions and LIVE seats; the server decides again. No React.
 */
import type { GovOrderRecord, GovOrderRow } from '../../../../lib/governmentReads';
import type { GovernmentPosition } from '../../../../types';
import { orderStatusAt } from '../../../../lib/governmentReadTime';

/** An order as read NOW: one in force past its expiry reads expired the moment it passes (the server reads it the same way). */
export const orderNow = <T extends Pick<GovOrderRow, 'status' | 'expiresAt'>>(o: T, nowMs: number): T => {
    const status = orderStatusAt({ status: o.status, expires_at: o.expiresAt }, nowMs);
    return status === o.status ? o : { ...o, status };
};

/** An order's status as a word the status vocabulary carries (In force, Draft, Expired, Revoked). */
export const ORDER_STATUS_WORDS: Readonly<Record<string, string>> = Object.freeze({ active: 'In force', draft: 'Draft', expired: 'Expired', revoked: 'Revoked' });
export const orderStatusWord = (status: string): string => ORDER_STATUS_WORDS[status] ?? status;

/** "Everyone", or the units by their snapshot labels ("Medical det."); none left reads "No units". */
export function appliesToWords(row: Pick<GovOrderRow, 'appliesToAll' | 'appliesTo'>): string {
    if (row.appliesToAll) return 'Everyone';
    const labels = row.appliesTo.map((u) => u.label).filter((l) => l.trim() !== '');
    if (labels.length === 0) return 'No units';
    return labels.length <= 2 ? labels.join(' and ') : `${labels.slice(0, 2).join(', ')} and ${labels.length - 2} more`;
}

export function landOrderRecord(raw: unknown, id: string): GovOrderRecord | null {
    if (!raw || typeof raw !== 'object') return null;
    const o = (raw as Partial<GovOrderRecord>).order;
    if (!o || typeof o !== 'object' || String(o.id).toLowerCase() !== id.toLowerCase() || typeof o.title !== 'string' || typeof o.status !== 'string') return null;
    if (typeof o.appliesToAll !== 'boolean' || !Array.isArray(o.appliesTo) || typeof o.body !== 'string') return null;
    return raw as GovOrderRecord;
}

export const isOrderRow = (r: unknown): r is GovOrderRow => !!r && typeof r === 'object'
    && typeof (r as GovOrderRow).id === 'string' && typeof (r as GovOrderRow).title === 'string' && typeof (r as GovOrderRow).status === 'string'
    && typeof (r as GovOrderRow).appliesToAll === 'boolean' && Array.isArray((r as GovOrderRow).appliesTo);

type Office = Pick<GovernmentPosition, 'id' | 'canIssueOrders'>;

export interface OrderVerbs {
    /** The draft's author, from a live seat in its office that can issue orders: edit it, put it in force. */
    edit: boolean;
    publish: boolean;
    /** The draft's author: delete it (no seat needed). */
    remove: boolean;
    /** An order in force: its author while in the office, the office's current issuing holder, or gov:admin. */
    revoke: boolean;
}

export function orderVerbs(
    order: Pick<GovOrderRow, 'status' | 'issuer' | 'issuerOffice'>,
    viewer: { id: number | null | undefined; isAdmin: boolean; liveOffices: readonly Office[] },
): OrderVerbs {
    const author = viewer.id != null && order.issuer?.id === viewer.id;
    const officeId = order.issuerOffice?.id ?? null;
    const inOffice = officeId !== null && viewer.liveOffices.some((o) => o.id === officeId);
    const issuesThere = officeId !== null && viewer.liveOffices.some((o) => o.id === officeId && o.canIssueOrders === true);
    const draft = order.status === 'draft';
    return {
        edit: draft && author && issuesThere,
        publish: draft && author && issuesThere,
        remove: draft && author,
        revoke: order.status === 'active' && (viewer.isAdmin || issuesThere || (author && inOffice)),
    };
}

/** "Medical det. A", "A and B", "A, B and C". */
export const andList = (names: readonly string[]): string => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** A unit as the org's units list carries it (DataContext `units`): enough to walk the tree. */
export type UnitRef = { id: number; name: string; parentUnitId?: number | null };

/**
 * The preview of "and the units under it" (the form, and the record's Issue): every unit under the chosen ones (a loop
 * walked once), by name, level by level, the chosen left out. The server walks the tree again on the call that carries the
 * choice; its walk decides.
 */
export function unitsUnderChosen(units: readonly UnitRef[], chosen: readonly number[]): UnitRef[] {
    const kids = new Map<number, UnitRef[]>();
    for (const u of units) {
        if (typeof u.parentUnitId !== 'number') continue;
        kids.set(u.parentUnitId, [...(kids.get(u.parentUnitId) ?? []), u]);
    }
    const seen = new Set<number>(chosen);
    const out: UnitRef[] = [];
    let frontier = [...chosen];
    while (frontier.length > 0) {
        const next: number[] = [];
        for (const id of frontier) {
            for (const k of kids.get(id) ?? []) {
                if (seen.has(k.id)) continue;
                seen.add(k.id);
                out.push(k);
                next.push(k.id);
            }
        }
        frontier = next;
    }
    return out;
}

/** The order scopes a page is (the address's page): In force, All orders, My drafts. */
export const ORDER_SCOPE_OF: Readonly<Record<string, 'in_force' | 'all' | 'mine'>> = Object.freeze({ orders: 'in_force', 'all-orders': 'all', 'my-drafts': 'mine' });
