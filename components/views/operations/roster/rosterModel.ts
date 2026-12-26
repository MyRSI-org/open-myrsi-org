/**
 * The roster's model, pure (the roster is "I'm in"; a seat is optional).
 *
 * The roster is `participants` (no time left): everyone who said I'm in, seated or not, and everyone command
 * added. Maybe and Can't are answers kept in their own list (021's operation_intents) and are NEVER counted on
 * the roster: the "in" figure, Room for N, the seat fill and the ready count read the roster alone. The answers
 * the server could not read are said, never shown as zero.
 */
import { OperationStatus, type HydratedOperation } from '../../../../types';
import { seatBoardModel, type SeatBoardModel } from '../seats/seatModel';

export interface RosterRow {
    userId: number;
    name: string;
    avatarUrl?: string;
    organizationId: string | null;
    /** "Nightjar · Seat 2 · Scanner", or null without a seat. */
    seatWords: string | null;
    ready: boolean;
    /** The v15 role request ("Role I'd like"), when they gave one. */
    role: string | null;
    /** The operation's owner. */
    lead: boolean;
    /** A live RUN deputy. */
    deputy: boolean;
    /** An accepted ally's member: their org's name (null for the host's own). */
    ally: string | null;
    /** The attendance mark, when one other than Registered is set. */
    mark: string | null;
    /** Paid from the treasury (the payout's approve, mirrored onto the roster row). */
    paid: boolean;
    self: boolean;
}

export interface RosterSummary {
    /** On the roster (I'm in, seated or not). */
    in: number;
    /** The stored answers; null when they could not be read. */
    maybe: number | null;
    cant: number | null;
    /** "Room for N" (the roster's own cap), or null for no limit. */
    roomFor: number | null;
    seats: { claimed: number; total: number };
    ready: number;
    noSeat: number;
    notReady: number;
}

export type RosterFilter = 'all' | 'noseat' | 'notready';

/** Ready shows from Scheduled (ready before go-live returns) through the run. */
export const readyShown = (status: OperationStatus | string | null | undefined): boolean =>
    status === OperationStatus.Scheduled || status === OperationStatus.Active;

export function rosterOf(op: HydratedOperation, meId: number | null, seats: SeatBoardModel = seatBoardModel(op, meId)): RosterRow[] {
    const seatOfUser = new Map<number, string>();
    for (const e of seats.elements) {
        for (const s of e.seats) for (const h of s.holders) seatOfUser.set(h.userId, s.where);
    }
    const deputies = new Set((op.runDeputies ?? []).map((d) => d.userId));
    const host = op.organizationId ?? null;
    const allyName = (orgId: string | null): string | null => {
        if (!orgId || !host || orgId === host) return null;
        const link = (op.alliedOrgs ?? []).find((a) => a.organizationId === orgId);
        return link?.profile?.displayName?.trim() || 'Allied org';
    };
    const rows = (op.participants ?? [])
        .filter((p) => !p.timeLeft)
        .map<RosterRow>((p) => {
            const orgId = p.user?.organizationId ?? null;
            const mark = p.attendanceStatus && p.attendanceStatus !== 'Registered' ? p.attendanceStatus : null;
            return {
                userId: p.userId,
                name: p.user?.name ?? 'A member',
                avatarUrl: p.user?.avatarUrl,
                organizationId: orgId,
                seatWords: seatOfUser.get(p.userId) ?? null,
                ready: p.isReady === true,
                role: p.roleRequested?.trim() || null,
                lead: p.userId === op.ownerId,
                deputy: deputies.has(p.userId),
                ally: allyName(orgId),
                mark,
                paid: !!p.payoutPaidAt,
                self: meId != null && p.userId === meId,
            };
        });
    // The lead first, then their deputies, then everyone by name.
    return rows.sort((a, b) => Number(b.lead) - Number(a.lead) || Number(b.deputy) - Number(a.deputy) || a.name.localeCompare(b.name));
}

export function rosterSummaryOf(op: HydratedOperation, rows: readonly RosterRow[], seats: SeatBoardModel): RosterSummary {
    const counts = op.intentsUnavailable ? null : op.intents?.counts ?? null;
    const room = typeof op.maxParticipants === 'number' && op.maxParticipants > 0 ? op.maxParticipants : null;
    return {
        in: rows.length,
        maybe: counts ? counts.maybe : null,
        cant: counts ? counts.cant : null,
        roomFor: room,
        seats: { claimed: seats.claimed, total: seats.total },
        ready: rows.filter((r) => r.ready).length,
        noSeat: rows.filter((r) => !r.seatWords).length,
        notReady: rows.filter((r) => !r.ready).length,
    };
}

/** "12 in · 4 maybe · 2 can't"; the answers unread say so instead of a number. */
export function intentLine(s: RosterSummary): string {
    const inWords = s.roomFor ? `${s.in} of ${s.roomFor} in` : `${s.in} in`;
    if (s.maybe === null || s.cant === null) return inWords;
    return `${inWords} · ${s.maybe} maybe · ${s.cant} can't`;
}

/** The roster's Org facet value for the host's own members (an ally's is its org id). */
export const HOST_ORG = 'host';

/** The org a row is of, as the Org facet names it: the host's own, or the ally's org id. */
export const rosterOrgOf = (r: Pick<RosterRow, 'ally' | 'organizationId'>): string => (r.ally === null ? HOST_ORG : r.organizationId ?? HOST_ORG);

/**
 * The roster narrowed by the quick row (no seat, not ready), the search (the name and the role they would like, the
 * words on the row) and the Org facet. Only roster rows: the Maybe and Can't answers are never searched here.
 */
export function filterRoster(rows: readonly RosterRow[], filter: RosterFilter, term: string, org: string | null = null): RosterRow[] {
    const t = term.trim().toLowerCase();
    return rows.filter((r) => {
        if (filter === 'noseat' && r.seatWords) return false;
        if (filter === 'notready' && r.ready) return false;
        if (org !== null && rosterOrgOf(r) !== org) return false;
        if (t && !r.name.toLowerCase().includes(t) && !(r.role ?? '').toLowerCase().includes(t)) return false;
        return true;
    });
}

/**
 * The Org facet's choices: the host's own members, then each accepted ally on the roster by name, each counted on the
 * rows given (the roster under the other filters). None while nobody from an ally is on it: one org has nothing to pick.
 * Two allies that read the same (two without a profile name read "Allied org") are told apart by a short code from
 * their org id, so the menu never offers two identical choices.
 */
export function rosterOrgOptions(rows: readonly RosterRow[], counted: readonly RosterRow[]): Array<{ value: string; label: string; count: number }> {
    const allies = new Map<string, string>();
    for (const r of rows) if (r.ally !== null) allies.set(rosterOrgOf(r), r.ally);
    if (allies.size === 0) return [];
    const count = (v: string) => counted.filter((r) => rosterOrgOf(r) === v).length;
    const seen = new Map<string, number>();
    for (const label of allies.values()) seen.set(label, (seen.get(label) ?? 0) + 1);
    const named = (value: string, label: string) => ((seen.get(label) ?? 0) > 1 ? `${label} · ${value.replace(/[^a-z0-9]/gi, '').slice(0, 4).toUpperCase()}` : label);
    return [
        { value: HOST_ORG, label: 'Host org', count: count(HOST_ORG) },
        ...[...allies].map(([value, label]) => ({ value, label: named(value, label) }))
            .sort((a, b) => a.label.localeCompare(b.label))
            .map(({ value, label }) => ({ value, label, count: count(value) })),
    ];
}

/** The Maybe and Can't answers by name: the staff's only (the server names them to the staff alone). */
export function answersOf(op: HydratedOperation): { maybe: Array<{ userId: number; name: string; avatarUrl?: string }>; cant: Array<{ userId: number; name: string; avatarUrl?: string }> } | null {
    const people = op.intents?.people;
    if (!people || op.intentsUnavailable) return null;
    const named = (intent: 'maybe' | 'cant') => people
        .filter((p) => p.intent === intent)
        .map((p) => ({ userId: p.userId, name: p.name ?? 'A member', avatarUrl: p.avatarUrl ?? undefined }))
        .sort((a, b) => a.name.localeCompare(b.name));
    return { maybe: named('maybe'), cant: named('cant') };
}
