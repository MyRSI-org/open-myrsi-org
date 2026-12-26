import type { GovOffice, GovOfficeHolder } from '../../../../lib/governmentReads';
import { emptyChairDays, emptyChairTone, emptyDays } from '../../../shared/ui/surface/governmentMeasure';
import { canHandSeat, type OverviewCan } from '../overview/overviewModel';
import { isGovBlock } from '../shell/useGovRead';

/**
 * The office record's rules. Pure: no React.
 *
 * Who may do what here, each on its own permission or the viewer's own live seat (never `user.role`), hidden never greyed:
 *   - Appoint (an empty seat) and Remove (a holder who is not you): gov:manage, and gov:admin too for a seat that carries
 *     power (the server's `apex`, the apex ceiling); Appoint never where the delegation rule refuses this viewer (the
 *     server's `mayHandSeat`: the office gives a released permission their role lacks), Remove whatever it gives;
 *   - Resign: the holder, of their own seat only (gov:resign_office ends the caller's own live seat);
 *   - Call a by-election (an elected office with an empty seat) or Schedule the next election (an elected office that is
 *     full): an electoral officer, or a live seat in an office that can call elections;
 *   - Edit the office: gov:admin (it opens the console's Government page).
 * An abolished office is a record and nothing more: no verb at all.
 */

export type FillMethod = 'Elected' | 'Appointed' | 'Hereditary' | 'Merit';

/** How each fill method is said in the record's facts line (all four; an unknown method reads Appointed). */
export const FILL_METHODS: Readonly<Record<FillMethod, { word: string }>> = Object.freeze({
    Elected: { word: 'Elected' },
    Appointed: { word: 'Appointed' },
    Hereditary: { word: 'Hereditary' },
    Merit: { word: 'Merit' },
});

export const fillMethodOf = (raw: string): FillMethod => (raw in FILL_METHODS ? raw as FillMethod : 'Appointed');

/** The powers a seat carries, in the order the record lists them, each with its glyph and words. */
export const POWER_WORDS: ReadonlyArray<{ key: keyof GovOffice['carries']['powers']; icon: string; words: string }> = Object.freeze([
    { key: 'propose', icon: 'fa-pen-nib', words: 'Proposes bills' },
    { key: 'vote', icon: 'fa-check-to-slot', words: 'Votes on bills' },
    { key: 'veto', icon: 'fa-ban', words: 'Vetoes bills' },
    { key: 'call', icon: 'fa-bullhorn', words: 'Calls elections' },
    { key: 'issue', icon: 'fa-gavel', words: 'Issues orders' },
    // The sixth power, a seat's, never a permission.
    { key: 'judge', icon: 'fa-scale-balanced', words: 'Judges cases' },
]);

/** "12-month term", "6-week term", "30-day term". */
export function termLengthWords(days: number): string {
    if (days >= 60) return `${Math.round(days / 30)}-month term`;
    if (days >= 21) return `${Math.round(days / 7)}-week term`;
    return `${days}-day term`;
}

/** The facts line's parts: "Executive", "Elected", "12-month term", "One seat" (the term only where the office sets one). */
export function officeFactParts(o: GovOffice['office']): string[] {
    const parts: string[] = [];
    if (o.branch) parts.push(o.branch.name);
    parts.push(FILL_METHODS[fillMethodOf(o.fillMethod)].word);
    if (typeof o.termLengthDays === 'number' && o.termLengthDays > 0) parts.push(termLengthWords(o.termLengthDays));
    parts.push(o.maxHolders === 1 ? 'One seat' : `${o.maxHolders} seats`);
    return parts;
}

/** "Executive · Elected · 12-month term · One seat". */
export const officeFacts = (o: GovOffice['office']): string => officeFactParts(o).join(' · ');

/** The office's own rule (022): how many may hold it, and one seat per chamber in a legislative branch. */
export function seatRuleWords(o: GovOffice['office']): string {
    const many = o.maxHolders === 1 ? 'One holder at a time.' : `Up to ${o.maxHolders} holders at a time.`;
    return o.branch && o.branch.branchType === 'Legislative' && !o.branch.abolished
        ? `${many} A member holds one seat in ${o.branch.name} at most.`
        : many;
}

export interface OfficeVerbs {
    appoint: boolean;
    /** Holder ids this viewer may remove (never their own seat: that is Resign). */
    remove: ReadonlySet<number>;
    /** The viewer's own live seat here (Resign), or null. */
    resign: GovOfficeHolder | null;
    call: { kind: 'election' | 'by-election'; label: string } | null;
    edit: boolean;
}

export const NO_VERBS: OfficeVerbs = Object.freeze({ appoint: false, remove: new Set<number>(), resign: null, call: null, edit: false });

export function officeVerbs(r: GovOffice, can: OverviewCan, meId: number | null | undefined): OfficeVerbs {
    if (r.office.state === 'abolished') return NO_VERBS;
    const holders = r.holders.state === 'ok' ? r.holders.data : null;
    const seats = r.office.maxHolders;
    // Seats are known only when the holders were read: an unread office offers no Appoint (it might be full).
    const empty = holders === null ? 0 : Math.max(0, seats - holders.length);
    // Seating asks the delegation rule too; unseating never does (the writer leaves removal open).
    const seat = canHandSeat(can, { apex: r.carries.apex, mayHandSeat: r.mayHandSeat });
    const unseat = canHandSeat(can, { apex: r.carries.apex });
    const mine = holders?.find((h) => h.person !== null && h.person.id === meId) ?? null;
    const remove = new Set<number>(unseat && holders ? holders.filter((h) => h.holderId !== mine?.holderId).map((h) => h.holderId) : []);
    const elected = fillMethodOf(r.office.fillMethod) === 'Elected';
    const call = elected && can.call && holders !== null
        ? empty > 0 ? { kind: 'by-election' as const, label: 'Call a by-election' } : { kind: 'election' as const, label: 'Schedule the next election' }
        : null;
    return { appoint: seat && empty > 0, remove, resign: mine, call, edit: can.admin };
}

/**
 * The record's one lead verb, drawn as the primary (the Overview row that sent the viewer here fills the same one): an
 * empty seat is filled (Call a by-election, else Appoint), and a term ending in 14 days or fewer is Schedule the next
 * election. Anything else leads with nothing.
 */
export function leadVerb(r: GovOffice, verbs: OfficeVerbs, nowMs: number): 'call' | 'appoint' | null {
    if (r.office.state === 'abolished' || r.holders.state !== 'ok') return null;
    const held = r.holders.data;
    if (r.office.maxHolders - held.length > 0) return verbs.call ? 'call' : verbs.appoint ? 'appoint' : null;
    const ending = held.some((h) => {
        const at = h.termEndsAt ? Date.parse(h.termEndsAt) : Number.NaN;
        return Number.isFinite(at) && Math.ceil((at - nowMs) / 86_400_000) <= 14;
    });
    return verbs.call && ending ? 'call' : null;
}

/**
 * What every holder of a multi-seat office shares, said once over the seats rather than on each: the term's end (when
 * every seat records the same one) and the election that seated them all. Null for a single seat, or nothing shared.
 */
export function sharedSeatFacts(r: GovOffice): { termEndsAt: string | null; election: { id: number; title: string } | null } | null {
    if (r.office.maxHolders <= 1 || r.holders.state !== 'ok' || r.holders.data.length < 2) return null;
    const held = r.holders.data;
    const term = held[0].termEndsAt;
    const termEndsAt = term && held.every((h) => h.termEndsAt === term) ? term : null;
    const m = held[0].mandate;
    const election = m && held.every((h) => h.mandate?.electionId === m.electionId) ? { id: m.electionId, title: m.title } : null;
    return termEndsAt || election ? { termEndsAt, election } : null;
}

/** The record's focal tile: the days left on a single seat's term, the empty chair's days, or how full a multi-seat office is. */
export type OfficeTile =
    | { kind: 'term'; days: number; warn: boolean }
    | { kind: 'vacant'; words: string; tone: 'warn' | 'risk' }
    | { kind: 'seats'; filled: number; of: number }
    | null;

export function officeTile(r: GovOffice, nowMs: number): OfficeTile {
    if (r.office.state === 'abolished' || r.holders.state !== 'ok') return null;
    const held = r.holders.data;
    if (r.office.maxHolders > 1) return { kind: 'seats', filled: Math.min(held.length, r.office.maxHolders), of: r.office.maxHolders };
    if (held.length === 0) {
        const since = r.emptySince && isGovBlock(r.emptySince) && r.emptySince.state === 'ok' ? r.emptySince.data[0] ?? null : null;
        const days = emptyDays(since, nowMs);
        const counted = emptyChairDays(days);
        return { kind: 'vacant', words: counted === null ? 'Vacant' : counted === 'Today' ? 'Vacant since today' : `Vacant ${counted}`, tone: emptyChairTone(days) };
    }
    const ends = held[0].termEndsAt ? Date.parse(held[0].termEndsAt) : NaN;
    if (!Number.isFinite(ends)) return null;
    const days = Math.max(0, Math.ceil((ends - nowMs) / 86_400_000));
    return { kind: 'term', days, warn: days <= 14 };
}

/**
 * One empty chair per seat no one holds (numbered after the held ones), each with when it was left empty (oldest first;
 * null when not known: Vacant only, never a guessed 0).
 */
export function emptyChairs(r: GovOffice): Array<{ seat: number; since: string | null }> {
    if (r.office.state === 'abolished' || r.holders.state !== 'ok') return [];
    const held = r.holders.data.length;
    const empty = Math.max(0, r.office.maxHolders - held);
    const dated = r.emptySince && r.emptySince.state === 'ok' ? r.emptySince.data : [];
    return Array.from({ length: empty }, (_, i) => ({ seat: held + i + 1, since: dated[i] ?? null }));
}

/** The read's shape, landed only when the record has what the page reads. */
export function landOffice(raw: unknown, id: number): GovOffice | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Partial<GovOffice>;
    const o = r.office;
    if (!o || typeof o !== 'object' || o.id !== id || typeof o.name !== 'string' || (o.state !== 'live' && o.state !== 'abolished')) return null;
    if (!isGovBlock(r.holders) || !isGovBlock(r.history) || !isGovBlock(r.ordersInForce)) return null;
    if (!r.carries || typeof r.carries !== 'object' || !r.carries.powers || !Array.isArray(r.carries.namedGrants)) return null;
    // Read as not known, never as a fact.
    return {
        ...(r as GovOffice),
        office: { ...o, icon: typeof o.icon === 'string' ? o.icon : null },
        emptySince: r.emptySince === null ? null : isGovBlock(r.emptySince) ? r.emptySince as GovOffice['emptySince'] : { state: 'unavailable' },
        carries: {
            ...r.carries,
            apex: typeof r.carries.apex === 'boolean' ? r.carries.apex : true,
            grants: isGovBlock(r.carries.grants) ? r.carries.grants as GovOffice['carries']['grants'] : { state: 'unavailable' },
            grantLabels: isGovBlock(r.carries.grantLabels) ? r.carries.grantLabels as GovOffice['carries']['grantLabels'] : { state: 'unavailable' },
        },
        mayHandSeat: typeof r.mayHandSeat === 'boolean' ? r.mayHandSeat : null,
    };
}
