/**
 * How far the board's operations list reaches, shared by the server that reads it and the calendar's "Your month" that
 * counts from it. Import-free: the browser program compiles it alone.
 *
 * The list is two legs per org read (lib/db/ops.ts readOperationLegs): every operation not Concluded by scheduled start,
 * soonest first, and the Concluded ones by their end, newest first, each capped; the joint operations are the same legs
 * over the org's newest joint links, also capped. A leg that came back short holds everything it could; a leg that came
 * back full holds everything up to its last row and nothing after it. So the list can vouch for an open operation that
 * starts before the earliest last start of a full open leg, and for a closed one that ended at or after the latest last
 * end of a full closed leg. Anything past that, or a cut list of links, it cannot vouch for, and a count over it is
 * "could not tell", never a confident number.
 */

/** One leg pair as read: whether each leg came back full, and its last row's sort key (null when that row had none). */
export interface OperationLegReach {
    openFull: boolean;
    /** The last open row's scheduled start. Null sorts last: every row with a start came back. */
    openLast: string | null;
    closedFull: boolean;
    /** The last closed row's end. Null sorts last: the rows with no end may have been cut. */
    closedLast: string | null;
}

export interface OperationsWindow {
    /**
     * Every open operation (not Concluded) whose scheduled start is before this instant is on the list. 'all' when no open
     * leg was cut; null when the list cannot vouch for any.
     */
    openBefore: string | 'all' | null;
    /**
     * Every Concluded operation that ended at or after this instant is on the list. 'all' when no closed leg was cut; null
     * when the list cannot vouch for any.
     */
    closedFrom: string | 'all' | null;
}

const ms = (iso: string): number => Date.parse(iso);

/**
 * The window of a read's legs. `linksCut`: the joint links came back full, so joint operations past them were never read,
 * and the list can vouch for nothing.
 */
export function windowOfLegs(legs: readonly OperationLegReach[], linksCut: boolean): OperationsWindow {
    if (linksCut) return { openBefore: null, closedFrom: null };
    let openBefore: string | 'all' | null = 'all';
    let closedFrom: string | 'all' | null = 'all';
    for (const leg of legs) {
        if (leg.openFull && leg.openLast !== null) {
            if (!Number.isFinite(ms(leg.openLast))) openBefore = null;
            else if (openBefore === 'all' || (openBefore !== null && ms(leg.openLast) < ms(openBefore))) openBefore = leg.openLast;
        }
        if (leg.closedFull) {
            if (leg.closedLast === null || !Number.isFinite(ms(leg.closedLast))) closedFrom = null;
            else if (closedFrom === 'all' || (closedFrom !== null && ms(leg.closedLast) > ms(closedFrom))) closedFrom = leg.closedLast;
        }
    }
    return { openBefore, closedFrom };
}

const isEdge = (v: unknown): v is string | 'all' | null => v === null || v === 'all' || (typeof v === 'string' && Number.isFinite(Date.parse(v)));

/** The window as it lands in the browser: exactly the two keys, each a date, 'all' or null; anything else is null (cannot tell). */
export function pickOperationsWindow(raw: unknown): OperationsWindow | null {
    if (!raw || typeof raw !== 'object') return null;
    const { openBefore, closedFrom } = raw as Record<string, unknown>;
    if (!isEdge(openBefore) || !isEdge(closedFrom)) return null;
    return { openBefore, closedFrom };
}

/** A zone is at most 14 hours from UTC: a month's edges in any zone fall inside these. */
const ZONE_MARGIN_MS = 14 * 3_600_000;

/**
 * Whether the list holds every open and every closed operation of a calendar month (`month` 1 to 12), in whatever zone it
 * is drawn. A closed operation that started in the month ended no earlier than the month began.
 */
export function monthCovered(window: OperationsWindow | null | undefined, year: number, month: number): { open: boolean; closed: boolean } {
    if (!window) return { open: false, closed: false };
    const first = Date.UTC(year, month - 1, 1) - ZONE_MARGIN_MS;
    const after = Date.UTC(year, month, 1) + ZONE_MARGIN_MS;
    const { openBefore, closedFrom } = window;
    return {
        open: openBefore === 'all' || (openBefore !== null && ms(openBefore) >= after),
        closed: closedFrom === 'all' || (closedFrom !== null && ms(closedFrom) <= first),
    };
}
