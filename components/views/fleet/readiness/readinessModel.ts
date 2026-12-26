import type { FleetBookingView, FleetReadinessRow } from '../../../../types';
import type { CrewVerdict, ReadinessFailure } from '../../../../lib/fleet/readiness';
import { CREW_REASON_WORDS, READINESS_MAX_AHEAD_DAYS, READINESS_MAX_HOURS } from '../../../../lib/fleet/readiness';
import type { GuestLabel } from '../../../../lib/guestLabel';
import { coverDate, crewWords, isOpenRequest, shortName } from '../fleetModel';

/**
 * Pure, so the rules are tested without a screen: the headline in words (never a bare percentage), each hull's
 * shortfall named, the state word, and the window as a person reads it. Crew is test 4: for an operation's window the
 * hull's open seats are named by seat, a seated member short of a certificate by name, an ally's member by label
 * ("Not assessed: allied crew"); otherwise the list says once why crew was not assessed. Never a figure, never a pass
 * by default.
 */

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen',
    'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

/** A count as a person says it in a sentence: words up to ninety-nine, digits from a hundred. */
export function countWords(n: number): string {
    if (!Number.isInteger(n) || n < 0) return String(n);
    if (n < 20) return ONES[n];
    if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '');
    return n.toLocaleString('en-GB');
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The window the board is read for. */
export type ReadinessWindowChoice =
    | { kind: 'next' }
    | { kind: 'op'; id: string; name: string; startsAt: string; endsAt: string }
    | { kind: 'time'; startsAt: string; hours: number };

/** The read's query params: none for the next three hours (the server's default, judged at its own now). */
export function windowParams(w: ReadinessWindowChoice): { from?: string; hours?: number; op?: string } {
    if (w.kind === 'next') return {};
    if (w.kind === 'time') return { from: new Date(w.startsAt).toISOString(), hours: w.hours };
    const ms = Date.parse(w.endsAt) - Date.parse(w.startsAt);
    // The operation ties the window (test 4 reads its seats).
    return { from: new Date(w.startsAt).toISOString(), hours: Math.min(24, Math.max(1, Math.ceil(ms / 3_600_000))), op: w.id };
}

/** An operation longer than the read's longest window is judged on its first 24 hours, and the words say so. */
export const opCut = (w: Extract<ReadinessWindowChoice, { kind: 'op' }>): boolean => Date.parse(w.endsAt) - Date.parse(w.startsAt) > READINESS_MAX_HOURS * 3_600_000;

/** "the next three hours" · "Op RUSTED CROWN" · "the first 24 hours of Op LONG HAUL" · "Sat 19 Sep from 20:00". */
export function windowWords(w: ReadinessWindowChoice, when: (iso: string) => string): string {
    if (w.kind === 'next') return 'the next three hours';
    if (w.kind === 'op') return opCut(w) ? `the first ${READINESS_MAX_HOURS} hours of Op ${w.name}` : `Op ${w.name}`;
    return when(w.startsAt);
}

/**
 * What the crew line says the hulls are on: an operation by its name, cut or not, since the seats are the operation's
 * ("the two hulls on Op LONG HAUL", never "on the first 24 hours of Op LONG HAUL"); the headline says the cut.
 */
export function crewWindowWords(w: ReadinessWindowChoice, when: (iso: string) => string): string {
    return w.kind === 'op' ? `Op ${w.name}` : windowWords(w, when);
}

/** Whether the readiness read accepts a window from this instant (a day back to 60 days ahead); outside it is never offered. */
export const windowReadable = (startMs: number, nowMs: number): boolean => startMs >= nowMs - 86_400_000 && startMs <= nowMs + READINESS_MAX_AHEAD_DAYS * 86_400_000;

/** The headline: how many are clear, then how many are not (1g, in words). */
export function readinessHeadline(clear: number, assessed: number, windowText: string): string {
    if (assessed === 0) return 'No shared hull to assess.';
    if (clear === assessed) return assessed === 1 ? `The one shared hull is clear for ${windowText}.` : `All ${countWords(assessed)} shared hulls are clear for ${windowText}.`;
    const rest = assessed - clear;
    const restWords = rest === 1 ? 'The other one fails a test.' : `The other ${countWords(rest)} each fail a test.`;
    if (clear === 0) return assessed === 1 ? `The one shared hull is not clear for ${windowText}.` : `No hull is clear for ${windowText}. All ${countWords(assessed)} fail a test.`;
    return `${cap(countWords(clear))} ${clear === 1 ? 'hull is' : 'hulls are'} clear for ${windowText}. ${restWords}`;
}

/** The state word a failure wears (registered in lib/statusVocabulary.ts). */
export const FAILURE_STATE: Readonly<Record<ReadinessFailure, string>> = Object.freeze({
    needs_work: 'Needs work',
    in_repair: 'In repair',
    destroyed: 'Destroyed',
    cover_lapsed: 'Cover lapsed',
    booked: 'Booked',
    lent: 'Lent',
    in_storage: 'In storage',
    crew_short: 'Crew short',
});

/** The filter chips, in the order a shortfall is read (sound, then free, then crew). */
export const FAILURE_ORDER: readonly ReadinessFailure[] = ['needs_work', 'in_repair', 'destroyed', 'cover_lapsed', 'booked', 'lent', 'in_storage', 'crew_short'];

const isFailure = (f: string): f is ReadinessFailure => (FAILURE_ORDER as readonly string[]).includes(f);

/** A row's failures, known words only (a word the client does not know is left out, never shown raw). */
export const failuresOf = (row: Pick<FleetReadinessRow, 'failures'>): ReadinessFailure[] => row.failures.filter(isFailure);

/** The STATE column: Clear, or the first failed test's word. */
export const rowState = (row: Pick<FleetReadinessRow, 'clear' | 'failures'>): string => (row.clear ? 'Clear' : FAILURE_STATE[failuresOf(row)[0]] ?? 'Not assessed');

/**
 * A piece of the shortfall sentence: words, a member named by id (drawn as their chip), or a member of another org by their
 * guest label.
 */
export type MissingPart = ({ text: string } | { member: number } | { guest: GuestLabel }) & { k?: string };

export interface MissingContext {
    todayIso: string;
    /** "Sat 19 Sep, 20:00" (a short absolute time). */
    short: (iso: string) => string;
    /** "20:00" */
    time: (iso: string) => string;
    /** "19 Sep" (a day, absolute). */
    day: (iso: string) => string;
    /** Some rows of the list were assessed for crew: a row whose crew could not be read says so on its own line. */
    crewRows?: boolean;
}

/** "Turret", "Turret and Medic", "Pilot, Turret and Medic". */
function listWords(items: readonly string[]): string {
    if (items.length <= 1) return items[0] ?? '';
    return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

const assessedCrew = (row: Pick<FleetReadinessRow, 'crew'>) => (row.crew?.state === 'assessed' ? row.crew : null);

/** A row says something about its crew even when clear: allied crew are named, or (in a mixed list) an unread crew. */
export const crewNotes = (row: Pick<FleetReadinessRow, 'crew'>, crewRows: boolean): boolean =>
    (assessedCrew(row)?.allied.length ?? 0) > 0 || (crewRows && row.crew?.state === 'unavailable');

/**
 * Test 4's sentences for one hull: "Two seats open: Seat 3 · Medic and Seat 4 · Turret." "<member> in Seat 2 · Medic
 * needs Medical II." (a stale certificate: "holds Medical II, which needs review"). An ally's member: "Raven · LYRAR in
 * Seat 1 · Pilot. Not assessed: allied crew."
 */
function crewSentences(crew: Extract<CrewVerdict, { state: 'assessed' }>, sentence: (...parts: MissingPart[]) => void, short: boolean): void {
    if (short && crew.seatless) sentence({ text: 'No seat is planned on it.' });
    if (short && crew.open.length > 0) {
        const n = crew.open.reduce((k, s) => k + s.open, 0);
        const names = crew.open.map((s) => (s.open > 1 ? `${s.label} (${countWords(s.open)} places)` : s.label));
        sentence({ text: `${cap(countWords(n))} ${n === 1 ? 'seat' : 'seats'} open: ${listWords(names)}.` });
    }
    if (short) {
        for (const l of crew.lacking) {
            const need = l.certificates.filter((c) => !c.stale).map((c) => c.name);
            const review = l.certificates.filter((c) => c.stale).map((c) => c.name);
            const parts = [need.length > 0 ? `needs ${listWords(need)}` : '', review.length > 0 ? `holds ${listWords(review)}, which needs review` : ''].filter(Boolean);
            sentence({ member: l.userId }, { text: ` in ${l.label} ${parts.join(', and ')}.` });
        }
    }
    for (const a of crew.allied) sentence({ guest: { handle: a.handle, orgCode: a.orgCode } }, { text: ` in ${a.label}. Not assessed: allied crew.` });
}

/**
 * WHAT IS MISSING, one sentence a failure: "Marked needs work by M. Sovik on 23 Sep." "Booked for Op RUSTED CROWN, Sat
 * 19 Sep, 20:00 to 23:00." "Two seats open: Seat 3 · Medic and Seat 4 · Turret." A clear hull: "Nothing missing.",
 * with "Cover not recorded." when Sound passed on no cover. Allied crew are named after it.
 */
export function missingParts(row: FleetReadinessRow, ctx: MissingContext): MissingPart[] {
    const out: MissingPart[] = [];
    const sentence = (...parts: MissingPart[]) => { if (out.length) out.push({ text: ' ' }); out.push(...parts); };
    const marked = row.marked ?? null;
    const crew = assessedCrew(row);
    for (const f of failuresOf(row)) {
        switch (f) {
            case 'needs_work':
            case 'in_repair':
            case 'destroyed': {
                const word = FAILURE_STATE[f].toLowerCase();
                if (marked) {
                    const by: MissingPart[] = marked.actorId !== null ? [{ text: ' by ' }, { member: marked.actorId }] : [];
                    sentence({ text: `Marked ${word}` }, ...by, { text: ` on ${ctx.day(marked.at)}.` });
                } else {
                    sentence({ text: `${FAILURE_STATE[f]}.` });
                }
                break;
            }
            case 'cover_lapsed':
                sentence({ text: row.hull.coverUntil ? `Cover lapsed on ${coverDate(row.hull.coverUntil, ctx.todayIso)}.` : 'Cover lapsed.' });
                break;
            case 'booked': {
                const c = row.clash;
                const what = !c ? 'Booked' : c.operation === null ? 'Reserved by its owner' : c.operation.visible ? `Booked for Op ${c.operation.name}` : 'Booked for another operation';
                sentence({ text: c ? `${what}, ${ctx.short(c.startsAt)} to ${ctx.time(c.endsAt)}.` : `${what}.` });
                break;
            }
            case 'lent':
                sentence({ text: 'Lent out.' });
                break;
            case 'in_storage':
                sentence({ text: 'In long-term storage.' });
                break;
            case 'crew_short':
                if (crew) crewSentences(crew, sentence, true);
                break;
            default:
                break;
        }
    }
    if (out.length === 0) {
        sentence({ text: 'Nothing missing.' });
        if (row.coverNote === 'not_recorded') sentence({ text: 'Cover not recorded.' });
    }
    if (crew && !failuresOf(row).includes('crew_short')) crewSentences(crew, sentence, false);
    if (ctx.crewRows && row.crew?.state === 'unavailable') sentence({ text: "Couldn't read its crew." });
    // A stable key per piece, for the list a screen draws.
    return out.map((p, i) => ({ ...p, k: `p${i}` }));
}

/**
 * Test 4 for the list, said once: why crew was not assessed, that it could not be read, or how many hulls on the
 * operation it was assessed for. Null when there is nothing to say (no rows).
 */
export function crewLine(rows: ReadonlyArray<Pick<FleetReadinessRow, 'crew'>>, windowText: string): string | null {
    if (rows.length === 0) return null;
    const assessed = rows.filter((r) => r.crew?.state === 'assessed').length;
    const unread = rows.filter((r) => r.crew?.state === 'unavailable').length;
    if (assessed > 0) {
        const on = assessed === 1 ? `the one hull on ${windowText}` : `the ${countWords(assessed)} hulls on ${windowText}`;
        const unchecked = rows.some((r) => r.crew?.state === 'assessed' && r.crew.certificatesUnchecked === true);
        return `Crew assessed for ${on}.${unread > 0 ? ` Couldn't read the crew of ${unread === 1 ? 'one other' : `${countWords(unread)} others`}.` : ''}`
            + (unchecked ? ` Certificates not checked: ${CREW_REASON_WORDS.academy_off}.` : '');
    }
    if (unread > 0) return "Couldn't read the crew.";
    const reasons = new Set(rows.map((r) => (r.crew?.state === 'not_assessed' ? r.crew.reason : 'no_operation')));
    if (reasons.size === 1 && reasons.has('not_on_operation')) return `Crew not assessed: no hull is on ${windowText}.`;
    const reason = [...reasons].find((r) => r !== 'not_on_operation') ?? 'no_operation';
    return `Crew not assessed: ${CREW_REASON_WORDS[reason]}.`;
}

/** The hull's quiet line: "RSI Carrack · M. Sovik · pledged · crew 4–6" or "Anvil Valkyrie · org-owned · crew 2". */
export function readinessHullLine(row: FleetReadinessRow): string {
    const h = row.hull;
    const model = h.ship ? `${h.ship.manufacturer} ${h.ship.name}`.trim() : 'Model not in the catalogue';
    const crew = crewWords(h.ship?.crewMin, h.ship?.crewMax);
    if (h.orgOwned) return [model, 'org-owned', crew].filter(Boolean).join(' · ');
    const rung = h.claimLevel === 'loanable' ? 'loan out' : h.claimLevel;
    return [model, h.owner ? shortName(h.owner.name) : null, rung, crew].filter(Boolean).join(' · ');
}

/**
 * What an officer may do with a row for the chosen operation: request it, book it outright, ask to pledge, or nothing.
 * Nothing when the server would refuse it for certain: a hull already booked across the window (the hold's EXCLUDE) or
 * destroyed; and none for a hull in repair (it cannot fly the operation as it stands: Bookings and its record still book
 * it). A hull that needs work, is lent or whose cover lapsed stays bookable; the row names the shortfall.
 */
export type RowAsk = 'request' | 'book' | 'ask' | null;
export function rowAsk(row: FleetReadinessRow, opChosen: boolean): RowAsk {
    const h = row.hull;
    if (h.archived) return null;
    if (opChosen && (row.failures.includes('booked') || row.failures.includes('destroyed') || row.failures.includes('in_repair'))) return null;
    if (!opChosen) return h.claimLevel === 'visible' && !h.orgOwned && !h.mine ? 'ask' : null;
    if (h.orgOwned || h.mine) return 'book';
    if (h.claimLevel === 'pledged' || h.claimLevel === 'loanable') return 'request';
    if (h.claimLevel === 'visible') return 'ask';
    return null;
}

/**
 * The open requests (and holds) for a chosen operation, by hull, from the calendar read: a hull already asked for
 * this operation shows REQUESTED and no second ask.
 */
export function askedForOp(bookings: readonly FleetBookingView[], operationId: string, nowMs: number): Map<number, 'requested' | 'held'> {
    const out = new Map<number, 'requested' | 'held'>();
    for (const b of bookings) {
        if (b.userShipId === null || !b.operation || !b.operation.visible || b.operation.id !== operationId) continue;
        if (b.state === 'held') out.set(b.userShipId, 'held');
        else if (isOpenRequest(b, nowMs) && !out.has(b.userShipId)) out.set(b.userShipId, 'requested');
    }
    return out;
}

/** Open requests that overlap the window, by hull (any operation): the row says Requested. A lapsed one does not count. */
export function requestedInWindow(bookings: readonly FleetBookingView[], startMs: number, endMs: number, nowMs: number): Set<number> {
    const out = new Set<number>();
    for (const b of bookings) {
        if (!isOpenRequest(b, nowMs) || b.userShipId === null) continue;
        if (Date.parse(b.startsAt) < endMs && Date.parse(b.endsAt) > startMs) out.add(b.userShipId);
    }
    return out;
}
