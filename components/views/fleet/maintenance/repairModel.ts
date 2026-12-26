import type { FleetHull, FleetMaintenanceView, FleetRepairChargeState, FleetRepairListRow } from '../../../../types';
import { REPAIR_CHARGE_WORDS } from '../../../../lib/fleet/repairs';
import { formatAuec, AUEC } from '../../../../lib/money';
import { hullTitle } from '../fleetModel';

/** Maintenance › Repairs' words and order. Pure. */

/** The question before a repair is withdrawn: Maintenance › Repairs and the hull record ask it alike. */
export const withdrawQuestion = (hull: FleetHull) => ({
    title: `Withdraw the repair on ${hullTitle(hull)}?`, message: 'The job ends and the ship is marked flyable.', confirmText: 'Withdraw', variant: 'danger' as const,
});

/** Open repairs oldest first (the longest waiting leads), then by id, whatever order they arrived in. */
export function repairOrder(rows: readonly FleetRepairListRow[]): FleetRepairListRow[] {
    return [...rows].sort((a, b) => Date.parse(a.raisedAt) - Date.parse(b.raisedAt) || a.id.localeCompare(b.id));
}

/** Closed repairs newest first. */
export function closedOrder(rows: readonly FleetRepairListRow[]): FleetRepairListRow[] {
    return [...rows].sort((a, b) => Date.parse(b.closedAt ?? b.raisedAt) - Date.parse(a.closedAt ?? a.raisedAt) || a.id.localeCompare(b.id));
}

/**
 * 1k's Maintenance header fact: "6 need work · 2 in repair · 1 claim open", from the `fleet_maintenance` block's exact
 * counts. A part that is zero is left out; a count that could not be read is never drawn (no 0 in its place); with the
 * conditions unread there is no fact at all. Claims that could not be read are said: never "Nothing needs work" over an
 * unknown claim count, only what the conditions did tell.
 */
export const CLAIMS_NOT_COUNTED = "couldn't count the claims";

export function maintenanceFact(view: FleetMaintenanceView | null): string | null {
    if (!view || view.conditions.status !== 'ok') return null;
    const { needsWork, inRepair } = view.conditions;
    const claimsUnread = view.claims?.status === 'unavailable';
    const claims = view.claims?.status === 'ok' ? view.claims.rows.length + view.claims.withheld : null;
    const parts = [
        needsWork > 0 ? `${needsWork.toLocaleString('en-GB')} ${needsWork === 1 ? 'needs' : 'need'} work` : null,
        inRepair > 0 ? `${inRepair.toLocaleString('en-GB')} in repair` : null,
        claims !== null && claims > 0 ? `${claims.toLocaleString('en-GB')} ${claims === 1 ? 'claim' : 'claims'} open` : null,
    ].filter(Boolean);
    if (claimsUnread) return [parts.length > 0 ? parts.join(' · ') : 'No hull needs work', CLAIMS_NOT_COUNTED].join(' · ');
    return parts.length > 0 ? parts.join(' · ') : 'Nothing needs work';
}

/** The open card's mark: "Raised today", "Raised 1 day ago", "Raised 11 days ago". */
export function raisedWords(days: number | null): string {
    if (days === null || days <= 0) return 'Raised today';
    return days === 1 ? 'Raised 1 day ago' : `Raised ${days.toLocaleString('en-GB')} days ago`;
}

/** The words before the report: the operation it followed only where the read names it. */
export function reportLead(op: FleetRepairListRow['operation']): string {
    return op && op.visible ? `Reported after Op ${op.name}:` : 'Reported:';
}

export const NOBODY_HAS_IT = 'Nobody has picked the job up.';

/** The model and whose it is: "Aegis Vulture · M. Sovik", "MISC Freelancer · org-owned". */
export function repairModelLine(h: Pick<FleetHull, 'ship' | 'orgOwned' | 'owner' | 'mine'>): string | null {
    const model = h.ship ? `${h.ship.manufacturer} ${h.ship.name}` : null;
    const whose = h.orgOwned ? 'org-owned' : h.mine ? 'yours' : h.owner?.name ?? null;
    return [model, whose].filter(Boolean).join(' · ') || null;
}

/** "<name> has it" ("You have it" for the viewer); a name not held: "Someone has it". */
export function hasItWords(assigneeId: number | null, meId: number | null, name: string | null): string {
    if (assigneeId !== null && assigneeId === meId) return 'You have it';
    return `${name ?? 'Someone'} has it`;
}

/** An amount as the sentence says it: "240,000 aUEC". */
export const auecWords = (n: number): string => `${formatAuec(n) ?? String(n)} ${AUEC}`;

/**
 * Logistics' own word for the parts request, in the reader's words; `unread`: the request is there, its state could
 * not be read (Unavailable, never "none").
 */
export function partsWords(parts: FleetRepairListRow['parts']): { text: string; tone: 'ok' | 'warn' | 'risk' | 'mute' } | null {
    if (!parts) return null;
    switch (parts.status) {
        case 'pending': return { text: 'Asked of Logistics', tone: 'warn' };
        case 'approved': return { text: 'Approved by Logistics', tone: 'ok' };
        case 'fulfilled': return { text: 'Drawn from Logistics', tone: 'ok' };
        case 'denied': return { text: 'Refused by Logistics', tone: 'risk' };
        case 'cancelled': return { text: 'Request cancelled', tone: 'mute' };
        default: return { text: 'Unavailable', tone: 'mute' };
    }
}

/** Parts may be asked again only when no ask stands (none, or one Logistics ended); an unread state offers nothing. */
export function partsAskable(parts: FleetRepairListRow['parts']): boolean {
    if (!parts) return true;
    return parts.status === 'denied' || parts.status === 'cancelled' || parts.status === 'fulfilled';
}

/** The charge's state in words; a ledger that could not be read: Unavailable, never "not sent". */
export function chargeWords(state: FleetRepairChargeState): { text: string; tone: 'ok' | 'warn' | 'risk' | 'mute' } {
    if (state === 'unknown') return { text: 'Charge unavailable', tone: 'mute' };
    const tone = state === 'approved' ? 'ok' : state === 'rejected' ? 'risk' : state === 'reversed' ? 'mute' : 'warn';
    return { text: REPAIR_CHARGE_WORDS[state], tone };
}

/**
 * The named account when the active accounts read does not carry it: archived since it was named (the list is the org's
 * active accounts, read exactly). Null when none is named or it is active. The picker draws it as its own disabled option
 * ("Old fund (archived)"), never as "No account".
 */
export function archivedAccount(account: FleetRepairListRow['account'], active: readonly { id: number }[]): { id: number; name: string | null } | null {
    if (!account) return null;
    return active.some((a) => a.id === account.id) ? null : account;
}

/** The archived account's option: "Old fund (archived)"; a name not read, "An archived account". */
export const archivedWords = (a: { name: string | null }): string => (a.name ? `${a.name} (archived)` : 'An archived account');

/**
 * The close dialog's sentence. `financesOn`: the read carried the accounts (it does only while Finances is on, to fleet
 * staff). `archived`: the account picked is the named one, archived since (the close is refused on it,
 * ACCOUNT_ARCHIVED), so another is asked for.
 */
/** `financesOn` null: not known to this viewer (the switch unread, or a closer who is not shown the money's set-up). */
export function closeSentence(p: { cost: number | null; accountName: string | null; financesOn: boolean | null; archived?: boolean; askStaff?: boolean }): string {
    if (p.cost === null || p.cost <= 0) return 'No cost is recorded, so closing it charges nothing.';
    if (p.financesOn === false) return 'Finances is switched off, so closing it sends no charge.';
    if (p.financesOn === null) {
        return p.accountName
            ? `Closing proposes ${auecWords(p.cost)} from ${p.accountName} if Finances is on. Finance approves it.`
            : 'Closing sends a charge only if an account is named and Finances is on.';
    }
    if (p.archived) {
        return `${p.accountName ?? 'The account named'} is archived, so it can’t be charged. ${p.askStaff ? 'Fleet staff can name another one.' : 'Name another account, or No account.'}`;
    }
    if (!p.accountName) return 'No account is named, so closing it sends no charge.';
    return `Closing proposes ${auecWords(p.cost)} from ${p.accountName}. Finance approves it.`;
}

/** The close's answer, said once it lands: what happened to the charge. */
export function closedWords(charge: { state: string | null; reason?: string | null } | null | undefined, hull: string): string {
    const state = charge?.state ?? null;
    if (state === 'waiting') return `${hull} is repaired. The charge is waiting for Finance.`;
    if (state === 'not_sent') return `${hull} is repaired. Charge not sent.`;
    if (state === 'approved' || state === 'rejected' || state === 'reversed') return `${hull} is repaired. ${REPAIR_CHARGE_WORDS[state]}.`;
    return `${hull} is repaired.`;
}

/** A whole aUEC amount from a field ("240,000", "240000"); '' is null (cleared); anything else undefined (refused). */
export function moneyFieldOf(raw: string): number | null | undefined {
    const s = raw.replace(/[,\s]/g, '');
    if (s === '') return null;
    if (!/^\d{1,13}$/.test(s)) return undefined;
    const n = Number(s);
    return Number.isSafeInteger(n) && n <= 1_000_000_000_000 ? n : undefined;
}
