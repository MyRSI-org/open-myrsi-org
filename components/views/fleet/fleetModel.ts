import { INSURANCE_LINE_LABELS, LOAN_LINE_LABELS, REPAIR_LINE_LABELS, RETURN_LINE_LABELS } from '../../../lib/fleet/history';
import type { FleetBookingView, FleetHull, FleetHullEventView, FleetHullModel, FleetLoanView } from '../../../types';
import type { ClaimLevel } from '../../../lib/fleet/claim';
import { CONDITION_WORDS, coverStateOn, daysUntil, type HullCondition } from '../../../lib/fleet/condition';
import { overdueWords } from '../../shared/ui/surface/loanCardMeasure';

/**
 * The words and the order Fleet's member pages share. Pure, so the rules are tested without a screen: a hull's name,
 * its model line, what the org may do with it, what needs its owner next, and the history's sentences.
 */

/** "Mira Sovik" → "M. Sovik"; one word stays whole. */
export function shortName(name: string | null | undefined): string {
    const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
    if (parts.length < 2) return parts[0] ?? '';
    return `${parts[0][0].toUpperCase()}. ${parts.slice(1).join(' ')}`;
}

/** The name a hull goes by: its own, else its model; someone else's unnamed hull carries its owner ("Carrack (M. Sovik)"). */
export function hullTitle(h: Pick<FleetHull, 'name' | 'ship' | 'mine' | 'owner' | 'orgOwned'>): string {
    if (h.name) return h.name;
    const model = h.ship?.name ?? 'Unnamed hull';
    if (h.mine || h.orgOwned || !h.owner) return model;
    return `${model} (${shortName(h.owner.name)})`;
}

export function crewWords(min: number | null | undefined, max: number | null | undefined): string | null {
    const lo = typeof min === 'number' && min > 0 ? min : null;
    const hi = typeof max === 'number' && max > 0 ? max : null;
    if (lo === null && hi === null) return null;
    if (lo !== null && hi !== null && lo !== hi) return `crew ${lo}–${hi}`;
    return `crew ${lo ?? hi}`;
}

const lower = (s: string | null | undefined): string | null => (s ? s.trim().toLowerCase() : null);

/** "RSI Carrack · exploration · crew 4–6": who made it, what it is, how many fly it. */
export function modelLine(ship: FleetHullModel | null | undefined, opts: { size?: boolean; cargo?: boolean; role?: boolean } = {}): string {
    if (!ship) return 'Model not in the catalogue';
    const parts = [`${ship.manufacturer} ${ship.name}`.trim()];
    if (opts.size && ship.size) parts.push(lower(ship.size) as string);
    const role = lower(ship.role) ?? lower(ship.career);
    if (role && opts.role !== false) parts.push(role);
    const crew = crewWords(ship.crewMin, ship.crewMax);
    if (crew) parts.push(crew);
    if (opts.cargo && typeof ship.cargoCapacity === 'number' && ship.cargoCapacity > 0) parts.push(`${ship.cargoCapacity.toLocaleString('en-GB')} SCU`);
    return parts.join(' · ');
}

/** The rungs as the member reads them. `orgMay` is the hangar's ORG MAY column. */
export const RUNG: Readonly<Record<ClaimLevel, { label: string; orgMay: string; line: string; icon: string }>> = Object.freeze({
    private: { label: 'Private', orgMay: 'Nothing', line: 'It is nobody’s business.', icon: 'fa-lock' },
    visible: { label: 'Visible', orgMay: 'See it', line: 'Count it, but ask me.', icon: 'fa-eye' },
    pledged: { label: 'Pledge', orgMay: 'Pledge', line: 'Book it when I am flying.', icon: 'fa-handshake' },
    loanable: { label: 'Loan out', orgMay: 'Loan out', line: 'Take it without me.', icon: 'fa-key' },
});

/** What choosing a rung means for this hull, one or two short sentences (the register's and the record's callout). */
export function rungSentence(level: ClaimLevel, name: string): string {
    switch (level) {
        case 'private': return `Only you see ${name}. The org counts it without a name.`;
        case 'visible': return `The org sees ${name}. An officer can ask you to pledge it.`;
        case 'pledged': return `The org may plan with ${name}. Every booking asks you first, and you fly it.`;
        default: return `The org may book ${name} with your yes, and others may fly it. Your loadout notes show.`;
    }
}

export const conditionWord = (c: HullCondition): string => CONDITION_WORDS[c];

/** Today as YYYY-MM-DD (UTC), the day cover is judged on. */
export const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const dayMonth = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayMonthYear = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** A cover date as a person reads it: "12 Oct", with the year when it is not this one. */
export function coverDate(iso: string, todayIso: string): string {
    const d = new Date(`${iso}T00:00:00Z`);
    return iso.slice(0, 4) === todayIso.slice(0, 4) ? dayMonth.format(d) : dayMonthYear.format(d);
}

export type NeedTone = 'risk' | 'warn' | 'accent' | 'mute' | 'ink';
/** What needs the hull's owner next, worst first. Lower `rank` sorts first. */
export interface HullNext {
    rank: number;
    tone: NeedTone;
    text: string;
}

export interface NextContext {
    todayIso: string;
    nowMs: number;
    /** The hull's bookings and requests that have not ended, soonest first. */
    ahead: readonly FleetBookingView[];
    /** False when the bookings read failed: NEXT says "Not loaded" and the order skips the booking keys. */
    aheadOk?: boolean;
    /** "Sat 20 Sep, 20:00" in the reader's own format. */
    when: (iso: string) => string;
    /** The owner's hulls out on loan (My hangar's Out on loan): NEXT says when each is due back, overdue flagged (1b). */
    loans?: ReadonlyMap<number, Pick<FleetLoanView, 'dueAt' | 'state' | 'daysOverdue'>>;
    /** "Thu 5 Nov" in the reader's own format, for a due date; `when` stands in without it. */
    day?: (iso: string) => string;
}

export const opName = (b: Pick<FleetBookingView, 'operation' | 'holderKind'>): string => {
    if (b.holderKind === 'owner_reserved') return 'Reserved by the owner';
    // A loan's hold is the loan, never an operation (the reads leave it out; a row that carries one says so).
    if (b.holderKind === 'loan') return 'On loan';
    if (b.operation && b.operation.visible) return b.operation.name;
    return 'Another operation';
};

/** "Op RUSTED CROWN" for an operation the viewer may see; otherwise opName's own words ("Another operation"). */
export const opLabel = (b: Pick<FleetBookingView, 'operation' | 'holderKind'>): string => (b.holderKind !== 'owner_reserved' && b.operation && b.operation.visible ? `Op ${b.operation.name}` : opName(b));

/** An open request: still asked and not past its answer-by (the clock sweeps a lapse within minutes; the screen does not wait). */
export const isOpenRequest = (b: Pick<FleetBookingView, 'state' | 'requestedUntil'>, nowMs: number): boolean => b.state === 'requested' && (!b.requestedUntil || Date.parse(b.requestedUntil) > nowMs);

/**
 * The hangar's NEXT column (1b) and the order of its rows ("sorted by what needs you"). The order: a request to
 * answer, cover lapsed, not flyable, lent out, cover lapsing within 30 days, booked ahead, in storage, then free. The
 * words name only what comes next in time (an ask, a cover date, a booking), never a fact another column already
 * shows (the condition chip, the berth's Lent out). With the bookings unread the booking words are "Not loaded".
 */
export function hullNext(h: FleetHull, ctx: NextContext): HullNext {
    if (h.archived) return { rank: 99, tone: 'mute', text: h.archived.reason === 'destroyed' ? 'Destroyed' : 'Sold' };
    const aheadOk = ctx.aheadOk !== false;
    const ahead = aheadOk ? ctx.ahead.filter((b) => b.userShipId === h.id) : [];
    const ask = ahead.find((b) => b.state === 'requested' && b.mineToAnswer);
    if (ask) return { rank: 0, tone: 'warn', text: `Asked for ${opName(ask)} · ${ctx.when(ask.startsAt)}` };
    const cover = coverStateOn({ coverUntil: h.coverUntil, coverLti: h.coverLti }, ctx.todayIso);
    if (cover === 'lapsed' && h.coverUntil) return { rank: 1, tone: 'risk', text: `Cover lapsed ${coverDate(h.coverUntil, ctx.todayIso)}` };
    const days = cover === 'covered' && h.coverUntil ? daysUntil(h.coverUntil, ctx.todayIso) : null;
    const lapsing = days !== null && days <= 30 && h.coverUntil ? `Cover lapses ${coverDate(h.coverUntil, ctx.todayIso)} (in ${days}d)` : null;
    // What is booked next, in time order; the words every rank below the cover keys falls back to.
    const held = ahead.find((b) => b.state === 'held');
    const asked = ahead.find((b) => b.state === 'requested');
    // A hull out on loan comes next when it is due back ("Due back Thu 5 Nov · 2 days overdue"), never "Free" (1b).
    const loan = ctx.loans?.get(h.id);
    const back: Omit<HullNext, 'rank'> | null = !loan ? null
        : !loan.dueAt ? { tone: 'ink', text: 'On loan, no due date recorded' }
            : loan.state === 'overdue' ? { tone: 'warn', text: `Due back ${(ctx.day ?? ctx.when)(loan.dueAt)} · ${overdueWords(loan.daysOverdue)}` }
                : { tone: 'ink', text: `Due back ${(ctx.day ?? ctx.when)(loan.dueAt)}` };
    const booking: Omit<HullNext, 'rank'> = back ?? (!aheadOk ? { tone: 'mute', text: 'Not loaded' }
        : held ? { tone: 'ink', text: `${ctx.when(held.startsAt)} · ${opName(held)}` }
            : asked ? { tone: 'ink', text: `Requested · ${ctx.when(asked.startsAt)}` }
                : lapsing ? { tone: 'warn', text: lapsing }
                    : { tone: 'mute', text: 'Free' });
    if (h.condition !== 'flyable') return { rank: 2, ...booking };
    if (h.lentOut || back) return { rank: 3, ...booking };
    if (lapsing) return { rank: 4, tone: 'warn', text: lapsing };
    if (held || asked) return { rank: 5, ...booking };
    if (h.inStorage) return { rank: 6, ...booking };
    return { rank: 7, ...booking };
}

/** The hangar's rows: live hulls by what needs the owner, then name; retired hulls apart. */
export function sortByNeed(hulls: readonly FleetHull[], ctx: NextContext): { live: Array<{ hull: FleetHull; next: HullNext }>; retired: FleetHull[] } {
    const live = hulls.filter((h) => !h.archived).map((hull) => ({ hull, next: hullNext(hull, ctx) }));
    live.sort((a, b) => a.next.rank - b.next.rank || hullTitle(a.hull).localeCompare(hullTitle(b.hull)));
    return { live, retired: hulls.filter((h) => !!h.archived) };
}

/** The state colour a hull wears in a list (a stripe, a dot): the worst of its facts. */
export function hullTone(h: FleetHull, todayIso: string): 'ok' | 'warn' | 'risk' | 'mute' {
    if (h.archived) return 'mute';
    const cover = coverStateOn({ coverUntil: h.coverUntil, coverLti: h.coverLti }, todayIso);
    if (h.condition === 'destroyed' || cover === 'lapsed') return 'risk';
    if (h.condition !== 'flyable' || h.lentOut) return 'warn';
    if (h.claimLevel === 'private') return 'mute';
    return 'ok';
}

/**
 * The loan, repair and claim lines, keyed on the fixed labels 039's functions and the writers record
 * (lib/fleet/history.ts), so a label and its sentence never drift. Name-free, as the line is: the signer sits beside it.
 */
const LOAN_SENTENCE: Readonly<Record<string, string>> = {
    [LOAN_LINE_LABELS.lent]: 'Lent out',
    [LOAN_LINE_LABELS.lentOut]: 'Marked lent out',
    [LOAN_LINE_LABELS.borrowerRecorded]: 'Borrower recorded',
    [LOAN_LINE_LABELS.extended]: 'Loan extended',
    [RETURN_LINE_LABELS.as_left]: 'Back from a loan',
    [RETURN_LINE_LABELS.needs_work]: 'Back from a loan, needing work',
    [RETURN_LINE_LABELS.did_not]: 'Did not come back from a loan',
    [RETURN_LINE_LABELS.retired]: 'Loan ended by the retirement',
};
const REPAIR_SENTENCE: Readonly<Record<string, string>> = {
    [REPAIR_LINE_LABELS.raised]: 'Repair raised',
    [REPAIR_LINE_LABELS.inHand]: 'Repair taken in hand',
    [REPAIR_LINE_LABELS.closed]: 'Repaired',
    [REPAIR_LINE_LABELS.withdrawn]: 'Repair withdrawn',
};
const CLAIM_SENTENCE: Readonly<Record<string, string>> = {
    [INSURANCE_LINE_LABELS.opened]: 'Insurance claim opened',
    [INSURANCE_LINE_LABELS.settled]: 'Insurance claim settled',
    [INSURANCE_LINE_LABELS.cleared]: 'Insurance claim cleared',
};

const CLAIM_VERB: Readonly<Record<string, string>> = { Private: 'Made private', Visible: 'Made visible', Pledge: 'Pledged', Pledged: 'Pledged', 'Loan out': 'Put on Loan out' };

/** A history line's sentence, a verb first; the signer and the age sit beside it. */
export function eventSentence(e: FleetHullEventView): string {
    const from = e.fromLabel ?? '';
    const to = e.toLabel ?? '';
    const op = e.operation ? (e.operation.visible ? `Op ${e.operation.name}` : 'another operation') : null;
    switch (e.kind) {
        case 'registered': return to ? `Registered as ${to}` : 'Registered';
        case 'claim': return `${CLAIM_VERB[to] ?? (to ? `Set to ${to}` : 'Claim level changed')}${from ? ` (was ${from})` : ''}`;
        case 'condition': return to ? `Marked ${to.toLowerCase()}` : 'Condition changed';
        case 'berth': return `Moved to ${to || 'somewhere else'}`;
        case 'cover': return to === 'Not recorded' ? 'Cover cleared' : `Cover set to ${to}`;
        case 'lent': return to === 'Lent out' ? 'Marked lent out' : 'Back from a loan';
        case 'storage': return to === 'In storage' ? 'Put in storage' : 'Taken out of storage';
        case 'name': return to ? `Renamed ${to}` : 'Name cleared';
        case 'booked': return op ? `Booked for ${op}` : 'Booked';
        case 'released': return op ? `Released from ${op}` : 'Released';
        case 'flown': return op ? `Flew ${op}` : 'Flew an operation';
        case 'retired': return `Retired: ${to || 'from the register'}`;
        case 'loan': return LOAN_SENTENCE[to] ?? 'Loan changed';
        case 'repair': return REPAIR_SENTENCE[to] ?? 'Repair changed';
        case 'insurance': return CLAIM_SENTENCE[to] ?? 'Insurance claim changed';
        default: return 'Changed';
    }
}

/** How long ago, as the history's date column reads it (1d): "Today", "Yesterday", "6 days ago", "3 weeks ago". */
export function ageWords(iso: string, nowMs: number): string {
    const ms = nowMs - Date.parse(iso);
    if (!Number.isFinite(ms)) return '';
    const days = Math.floor(ms / 86_400_000);
    if (days <= 0) return 'Today';
    if (days === 1) return 'Yesterday';
    if (days < 14) return `${days} days ago`;
    if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
    if (days < 365) return `${Math.floor(days / 30)} months ago`;
    const years = Math.floor(days / 365);
    return years === 1 ? '1 year ago' : `${years} years ago`;
}

/**
 * The words the retire dialog asks for, mirroring the server's check (lib/db/fleetNotices.ts hullLabelOf): the trimmed
 * own name, else the catalogue model, else "your ship". Anything else the server refuses.
 */
export function retireConfirmName(h: Pick<FleetHull, 'name' | 'ship'>): string {
    return (h.name && h.name.trim()) || h.ship?.name || 'your ship';
}

/** The hull of a booking row, when the read named it. */
export const bookingStart = (b: FleetBookingView): number => Date.parse(b.startsAt);

/** Bookings and requests in the next seven days, soonest first; requests to answer always. */
export function committedThisWeek(ahead: readonly FleetBookingView[], nowMs: number): FleetBookingView[] {
    const horizon = nowMs + 7 * 86_400_000;
    return ahead
        .filter((b) => (b.state === 'requested' && b.mineToAnswer) || (bookingStart(b) <= horizon && Date.parse(b.endsAt) > nowMs))
        .sort((a, b) => Number(b.mineToAnswer) - Number(a.mineToAnswer) || bookingStart(a) - bookingStart(b));
}
