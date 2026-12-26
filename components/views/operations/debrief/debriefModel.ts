/**
 * The debrief and the crew's money, as words and numbers. Pure: no React, no window, no clock of
 * its own (every "now" is passed in), so the tests read exactly what the screen draws.
 *
 * One split, `computePayouts`; "paid" is the desk's approval, mirrored onto the roster row).
 * Nothing here invents a figure the server could not read; an unreadable seat log is "unavailable",
 * never zeros.
 */
import {
    OperationStatus,
    type AAREntry,
    type HydratedOperation,
    type OperationCostCategory,
    type OperationDebrief,
    type OperationPayoutMode,
} from '../../../../types';
import { debriefLock, DEBRIEF_LOCK_DAYS, OPERATION_TEXT_LIMITS } from '../../../../lib/operations/phase';
import { durationWords } from '../../../../lib/operations/debriefFacts';
import { computePayouts } from '../../../../lib/operations/payouts';
import { sharesMakeAll } from '../../../../lib/operations/customShares';
import { OPERATION_PAYOUT_MODES, PAYOUT_MODE_LABELS, PAYOUT_MODE_NOTES, PAYOUT_MODE_SETTLED_NOTES, SETTABLE_PAYOUT_MODES, isOperationPayoutMode } from '../../../../lib/operations/payoutModes';
import { closedSpansOf, openMs } from '../../../../lib/operations/seatTime';
import { basisOfRead, weightWords } from '../../../../lib/operations/splitBasis';
import { SETTLEMENT_BLOCKER_WORDS, operationHasMoney } from '../../../../lib/settlementPlan';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** Every sentence the debrief and the payout side say, in one place (tests import these). */
export const DEBRIEF_COPY = Object.freeze({
    notOpen: 'The debrief opens when the operation closes.',
    seatsNotLogged: "Seats weren't logged before v16.",
    factsUnavailable: "Couldn't read the seat log, so the facts aren't shown.",
    nobodySeated: 'Nobody took a seat.',
    /** The debrief's wait: the label of Who flew's skeleton, and the words beside the facts' bars. */
    reading: 'Reading the debrief',
    nothingWritten: 'Nothing written yet.',
    locked: (date: string | null): string => (date ? `Debrief locked ${date}. It can't be edited.` : "Debrief locked. It can't be edited."),
    readyToSettle: 'Ready to settle. The treasury settles it.',
    /** A closed operation with no money on it, and none can come (operationHasMoney): nothing waits on the treasury. */
    nothingToPay: 'Nothing to pay.',
    /** The debrief's mark for the same (beside a quiet Ledger & payout). */
    nothingToPayMark: 'Nothing to pay',
    /** Tracked, nothing recorded, the debrief still open: a take or cost can still land. */
    nothingYetMark: 'Nothing to pay yet',
    /** An operation that never tracked aUEC (its debrief has no ledger step). */
    noUecTracked: 'No aUEC tracked · nothing to pay',
    settled: (date: string, name: string): string => `Settled ${date} by ${name}. The payouts wait on the treasury desk.`,
    closedBeforeV16: SETTLEMENT_BLOCKER_WORDS.closed_before_v16,
    neverSeatedChip: (n: number): string => `Never took a seat: ${n}`,
    noSeat: 'No seat',
    noShow: 'No show',
    lateChip: (n: number): string => `Joined late: ${n}`,
    amountWords: 'Enter a whole number of aUEC above zero.',
    lossSplitsNothing: 'A loss splits nothing.',
});

// ── Time words ────────────────────────────────────────────────────────────────────────────────

/** "1:58" — hours and minutes, the drawing's plain-digit clock for a duration. */
export function clockWords(minutes: number | null | undefined): string {
    if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0) return '·';
    const m = Math.floor(minutes);
    return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

/** "just now", "12m ago", "3h ago", "4d ago"; null past 30 days (the caller prints the date). */
export function agoWords(iso: string | null | undefined, now: number): string | null {
    const at = iso ? Date.parse(iso) : NaN;
    if (!Number.isFinite(at)) return null;
    const minutes = Math.floor(Math.max(0, now - at) / MINUTE_MS);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return days < 30 ? `${days}d ago` : null;
}

/** "(14 days)" / "(1 day)" / "(today)" until a lock; null once it has passed. */
export function daysLeftWords(locksAt: string | null, now: number): string | null {
    const at = locksAt ? Date.parse(locksAt) : NaN;
    if (!Number.isFinite(at) || at <= now) return null;
    const left = at - now;
    if (left < DAY_MS) return 'today';
    const days = Math.ceil(left / DAY_MS);
    return days === 1 ? '1 day' : `${days} days`;
}

// ── The lock ──────────────────────────────────────────────────────────────────────────────────

export interface DebriefLockState {
    locksAt: string | null;
    locked: boolean;
}

/**
 * The debrief's lock as the screen reads it: the shared rule (lib/operations/phase.ts debriefLock,
 * the server's own) on the viewer's clock, OR the server's verdict — whichever says locked. A page
 * left open past the lock locks with it; a skewed clock never reopens what the server closed.
 */
export function lockStateOf(op: Pick<HydratedOperation, 'status' | 'debriefLocksAt' | 'activeEndTime' | 'debrief'>, now: number): DebriefLockState {
    const mine = debriefLock({ status: op.status, debriefLocksAt: op.debriefLocksAt ?? null, activeEndTime: op.activeEndTime ?? null }, now);
    const server = op.debrief;
    return {
        locksAt: mine.locksAt ?? server?.locksAt ?? null,
        locked: mine.locked || server?.locked === true,
    };
}

// ── The seat log ──────────────────────────────────────────────────────────────────────────────

/**
 * What the seat log could say about this operation; reading the detail has not landed yet (a Concluded op
 * read from the list has no `debrief`) unavailable the server could not read it; nothing is counted
 * not_logged the seat log cannot vouch for the seats
 *                across the upgrade ("Seats weren't logged before v16.")
 *   empty        closed under v16 and nobody ever held a seat
 *   logged       facts, who flew and who never sat are the seat log's
 * `logged: false` alone cannot tell the last two apart: "nobody took a seat" is the SERVER's word — its
 * `vouched` (the log saw every seat claimed, under 015) with nothing logged — and never inferred here. An
 * operation live across the upgrade whose pre-015 sitters were all unseated before the close stamps its lock
 * and holds no seat, but its log of releases does not vouch: it is `not_logged`, never "0 took a seat".
 */
export type SeatLogState = 'reading' | 'unavailable' | 'not_logged' | 'empty' | 'logged';

/** What the seat log is read from: the debrief, the stamped lock, and the seats the detail shows held. */
export type SeatLogSource = Pick<HydratedOperation, 'debrief' | 'debriefLocksAt' | 'shipSlots'>;

/**
 * A seat someone holds now. Under 015 every hold writes a claim to the seat log (taking a seat, an
 * officer seating someone, and the snapshot at go-live for seats taken before it), so a hold beside an
 * EMPTY log means the seats were taken before the log existed: an operation that went live before v16
 * and closed after it. Its lock is stamped, but "nobody took a seat" would be false.
 */
const seatsHeld = (op: Pick<HydratedOperation, 'shipSlots'>): boolean =>
    (op.shipSlots ?? []).some((s) => (s.assignments ?? []).some((a) => a.status === 'assigned'));

export function seatLogStateOf(op: SeatLogSource): SeatLogState {
    const d = op.debrief;
    if (!d) return 'reading';
    if (d.facts === null) return 'unavailable';
    if (d.logged) return 'logged';
    // Empty only on the server's word that its log vouches (with a stamped lock and no seat held: the same verdict,
    // read off this detail's own seats). Anything else says the seats weren't logged.
    return d.vouched === true && op.debriefLocksAt && !seatsHeld(op) ? 'empty' : 'not_logged';
}

const seatFactsKnown = (state: SeatLogState): boolean => state === 'logged' || state === 'empty';

// ── The headline and the facts ────────────────────────────────────────────────────────────────

export interface HeadlineInput {
    closedAt: string | null | undefined;
    debrief: OperationDebrief | undefined;
    seatLog: SeatLogState;
    lock: DebriefLockState;
    now: number;
    /** The viewer's date, in their own format and zone. */
    formatDate: (iso: string) => string;
}

/** "Closed 12m ago · ran 1h 58m · 14 took a seat · locks 17 Oct (14 days)" — the parts, never a guess. */
export function debriefHeadline(input: HeadlineInput): string[] {
    const parts: string[] = [];
    if (input.closedAt) {
        const ago = agoWords(input.closedAt, input.now);
        parts.push(ago ? `Closed ${ago}` : `Closed ${input.formatDate(input.closedAt)}`);
    }
    const facts = input.debrief?.facts ?? null;
    if (facts && facts.ranMinutes !== null) parts.push(`ran ${durationWords(facts.ranMinutes)}`);
    if (facts && seatFactsKnown(input.seatLog)) parts.push(`${facts.tookASeat} took a seat`);
    if (input.lock.locksAt) {
        const date = input.formatDate(input.lock.locksAt);
        const left = input.lock.locked ? null : daysLeftWords(input.lock.locksAt, input.now);
        parts.push(input.lock.locked ? `locked ${date}` : left ? `locks ${date} (${left})` : `locks ${date}`);
    } else if (input.lock.locked) {
        parts.push('locked');
    }
    return parts;
}

export interface DebriefTile {
    key: 'run' | 'seated' | 'never' | 'phases';
    label: string;
    value: string;
}

/**
 * The plain-digit facts (Run time · Took a seat · Never seated · Phases), or null when the seat log
 * could not be read (the caller says so instead of drawing zeros). A seat count the log cannot vouch
 * for (closed before v16) is the value glyph, never a zero.
 */
export function debriefTiles(op: SeatLogSource): DebriefTile[] | null {
    const state = seatLogStateOf(op);
    const facts = op.debrief?.facts ?? null;
    if (!facts) return null;
    const seats = seatFactsKnown(state);
    return [
        { key: 'run', label: 'Run time', value: clockWords(facts.ranMinutes) },
        { key: 'seated', label: 'Took a seat', value: seats ? String(facts.tookASeat) : '·' },
        { key: 'never', label: 'No seat', value: seats ? String(facts.neverSeated) : '·' },
        { key: 'phases', label: 'Phases', value: facts.phasesTotal > 0 ? `${facts.phasesDone}/${facts.phasesTotal}` : '·' },
    ];
}

/**
 * The facts' paragraph without the seat sentences — what the machine can say about an operation whose
 * seat log cannot vouch for its seats: how long it ran and the phases. The two sentences are the shared
 * pre-write's own (lib/operations/debriefFacts.ts whatHappened; tests hold them equal).
 */
export function paragraphWithoutSeats(facts: Pick<NonNullable<OperationDebrief['facts']>, 'ranMinutes' | 'phasesDone' | 'phasesTotal'>): string {
    const lines = [facts.ranMinutes === null ? 'The operation ran; how long was not recorded.' : `The operation ran for ${durationWords(facts.ranMinutes)}.`];
    if (facts.phasesTotal > 0) lines.push(`${facts.phasesDone} of ${facts.phasesTotal} phases were completed.`);
    return lines.join(' ');
}

/**
 * "What happened" as the screen shows it: the stored text (the staff's words, or the pre-write the close
 * put there), else the facts' own paragraph. A paragraph written from a seat log that cannot vouch for
 * the seats — closed before v16, or live across the upgrade — never says "Nobody took a seat": the
 * machine's text then keeps to the run time and the phases. Stored words that are not the machine's own
 * paragraph are the staff's and are shown as written.
 */
export function whatHappenedText(op: SeatLogSource & Pick<HydratedOperation, 'aarSummary'>): string {
    const written = (op.aarSummary ?? '').trim();
    const facts = op.debrief?.facts ?? null;
    if (!facts) return written;
    const vouched = seatFactsKnown(seatLogStateOf(op));
    if (vouched) return written || facts.paragraph;
    const machine = written === '' || written === facts.paragraph.trim();
    return machine ? paragraphWithoutSeats(facts) : written;
}

// ── The three questions: what happened, what to keep doing, what to fix ──────────────────────────

export type PickCategory = 'sustain' | 'improve';

export interface DebriefChip {
    /** The words a pick saves (a contribution, at most OPERATION_TEXT_LIMITS.contribution). */
    text: string;
    /** The entry that picked it, or null while it is only a suggestion. */
    entryId: number | null;
}

export interface DebriefPicks {
    chips: DebriefChip[];
    /** Entries of the category in the commander's own words (no suggestion matches them). */
    ownWords: AAREntry[];
}

/** The most suggestions a question offers (the newest log lines win). */
export const MAX_SUGGESTIONS = 6;

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();
const clip = (s: string): string => s.slice(0, OPERATION_TEXT_LIMITS.contribution);
// The server's own note when a phase completes; older rows carry the earlier spelling.
const SYSTEM_NOTE = /^Phase completed(?: — a|\. A)uto-marked /;

/**
 * What the op noticed on its own, offered as chips ("picking from what the op already noticed").
 * Deterministic, from the ops log and the seat log only: keep doing the members' own log posts
 * during the run (NOTE lines; not the system's phase notes) what to fix the alerts and the emergency
 * messages the op raised, then "Never took a seat: {n}" and
 *               The commander picks which ones mattered, or writes their own words; the screen puts
 *               the picked ones first (`pickedFirst`).
 */
export function suggestionsFor(category: PickCategory, op: SeatLogSource & Pick<HydratedOperation, 'log'>): string[] {
    const lines = [...(op.log ?? [])].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id - b.id);
    const out: string[] = [];
    const add = (raw: string | null | undefined) => {
        const t = clip(squash(raw ?? ''));
        if (t !== '' && !out.includes(t)) out.push(t);
    };
    if (category === 'sustain') {
        for (const l of lines) if (l.entryType === 'NOTE' && !SYSTEM_NOTE.test(l.logEntry ?? '')) add(l.logEntry);
        return out.slice(-MAX_SUGGESTIONS);
    }
    const facts = op.debrief?.facts ?? null;
    const facted: string[] = [];
    if (facts && seatLogStateOf(op) === 'logged') {
        if (facts.neverSeated > 0) facted.push(DEBRIEF_COPY.neverSeatedChip(facts.neverSeated));
        if (facts.late > 0) facted.push(DEBRIEF_COPY.lateChip(facts.late));
    }
    for (const l of lines) {
        if (l.entryType === 'ALERT') add((l.logEntry ?? '').replace(/^Operations Alert:\s*/, ''));
        else if (l.entryType === 'EAM') add(l.logEntry);
    }
    return [...out.slice(-(MAX_SUGGESTIONS - facted.length)), ...facted];
}

/** The chips of one question (suggestions, each picked or not) and the entries in the commander's own words. */
export function picksFor(category: PickCategory, op: SeatLogSource & Pick<HydratedOperation, 'log' | 'aarEntries'>): DebriefPicks {
    const entries = (op.aarEntries ?? []).filter((e) => e.category === category);
    const used = new Set<number>();
    const chips = suggestionsFor(category, op).map((text) => {
        const hit = entries.find((e) => !used.has(e.id) && squash(e.content) === text);
        if (hit) used.add(hit.id);
        return { text, entryId: hit ? hit.id : null };
    });
    return { chips, ownWords: entries.filter((e) => !used.has(e.id)) };
}

/**
 * The picked ones first, each group in the suggestions' own order. `picked` is the chip's state as
 * the screen shows it — the server's, or the one a pick in flight is about to make, so a tapped chip
 * moves at once (inside a view transition).
 */
export function pickedFirst<T>(chips: readonly T[], picked: (chip: T) => boolean): T[] {
    return [...chips.filter((c) => picked(c)), ...chips.filter((c) => !picked(c))];
}

const COUNT_WORDS = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];

/**
 * Canon 9g's count of the observations: "Two have." / "One has.". Null for none — the entries are a
 * read that cannot tell "none" from "not read", so "nobody has" is never said.
 */
export function contributedWords(n: number): string | null {
    if (!Number.isInteger(n) || n <= 0) return null;
    if (n === 1) return 'One has.';
    return `${n < COUNT_WORDS.length ? COUNT_WORDS[n] : String(n)} have.`;
}

/** The debrief's actions, oldest first: the only part that outlives the report. */
export function actionsOf(op: Pick<HydratedOperation, 'aarEntries'>): AAREntry[] {
    return (op.aarEntries ?? [])
        .filter((e) => e.category === 'action_item')
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id - b.id);
}

/** The observations anyone on the operation added, oldest first. */
export function observationsOf(op: Pick<HydratedOperation, 'aarEntries'>): AAREntry[] {
    return (op.aarEntries ?? [])
        .filter((e) => e.category === 'observation')
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id - b.id);
}

// ── Who flew, and the marks ─────────────────────────────────────────────────────────────────────

export interface WhoFlewRow {
    userId: number;
    kind: 'flew' | 'never';
    late: boolean;
    neverSeated: boolean;
    /** "Escort Lead": the element and the seat held longest, as one place; '' for a member who never sat. */
    where: string;
    /** Seat time for a row that flew; roster time while it ran for one that never sat. */
    minutes: number;
}

/**
 * Who flew, in the order the debrief lists it: the members who said "I'm in" and never took a seat FIRST,
 * since they are the one decision left (they count as having taken part, and are payees, until command
 * marks them otherwise); then the seat log's rows in its order, the late joiners after the rest. Only when
 * the seat log vouches (logged or empty): an unreadable log or one that cannot vouch lists nobody, so
 * nobody is called seatless on a guess.
 */
export function whoFlewRows(op: SeatLogSource): WhoFlewRow[] {
    const d = op.debrief;
    if (!d || !seatFactsKnown(seatLogStateOf(op))) return [];
    const never: WhoFlewRow[] = d.neverSeated.map((n) => ({
        userId: n.userId, kind: 'never', late: false, neverSeated: true, where: '', minutes: n.rosterMinutes,
    }));
    const flown: WhoFlewRow[] = [...d.whoFlew.filter((w) => !w.late), ...d.whoFlew.filter((w) => w.late)].map((w) => ({
        userId: w.userId,
        kind: 'flew',
        late: w.late,
        neverSeated: false,
        where: [w.element, w.seat].filter((s): s is string => typeof s === 'string' && s !== '').join(' '),
        minutes: w.minutes,
    }));
    return [...never, ...flown];
}

/** The marks a commander gives by hand (the server's list less the two it writes itself), in the menu's order. */
export const HAND_MARKS = ['Attended', 'Late', 'Excused', 'No Show'] as const;
export type HandMark = (typeof HAND_MARKS)[number];

/** How each mark reads on screen (the stored value stays the server's). */
export const MARK_WORDS: Readonly<Record<HandMark, string>> = Object.freeze({
    Attended: 'Attended',
    Late: 'Late',
    Excused: 'Excused',
    'No Show': 'No show',
});

/** The one-tap marks on a member who never took a seat (Excused stays one step away, in the full menu). */
export const ONE_TAP_MARKS = [
    { value: 'Attended', label: MARK_WORDS.Attended },
    { value: 'Late', label: MARK_WORDS.Late },
    { value: 'No Show', label: MARK_WORDS['No Show'] },
] as const;

/** A roster row's hand mark, or null while it is unmarked (Pending / Registered / nothing). */
export function handMarkOf(status: string | null | undefined): HandMark | null {
    return typeof status === 'string' && (HAND_MARKS as readonly string[]).includes(status) ? status as HandMark : null;
}

// ── Who may do what (the server decides; this only decides what to DRAW — hide, never grey) ──────

export interface DebriefViewer {
    id: number | null;
    organizationId?: string | null;
    /** permissionSatisfied(currentUser.permissions, 'finance:manage'). */
    financeManage: boolean;
    /** The org's Finances switch (moduleOn(features, 'finances')). */
    financesOn: boolean;
}

export interface DebriefAbilities {
    concluded: boolean;
    staff: boolean;
    locked: boolean;
    settled: boolean;
    /** What happened, the picks, adding / withdrawing actions, attendance marks (staff, before the lock). */
    editDebrief: boolean;
    /** Add an observation (anyone who can see it, before the lock). */
    contribute: boolean;
    /** Record take / cost, the split (the host's staff, until the lock, never once settled). */
    editMoney: boolean;
    settle: boolean;
    /** A Concluded op with money the treasury cannot settle because it closed before v16 (settle_ready_at never stamped). */
    closedBeforeV16: boolean;
    /** The op has money to settle (lib/settlementPlan.ts operationHasMoney, the server's ready rule). */
    hasMoney: boolean;
    /**
     * Closed, not settled, no money on it, and none can come: it tracks no aUEC, or its debrief is locked. Nothing is
     * owed and nothing waits on the treasury (said to everyone).
     */
    nothingToPay: boolean;
    /** Closed with no money on it YET: it tracks aUEC and the debrief is open, so a take or cost can still be recorded. */
    nothingYet: boolean;
    /**
     * Finances is off: the paid mark is the host's own, by hand. Concluded, tracked, not settled, the host org's reader:
     * the Paid column and the paid count are drawn, and nothing says the treasury settles it.
     */
    handPaid: boolean;
    /** Tick a line paid or not paid (operation:set_payout_paid): the host's staff while handPaid, never on a preview. */
    markPaid: boolean;
}

/**
 * The verdicts the screen draws from. `viewer.staff` is the SERVER's (lib/operations/projection.ts:
 * host-org operations:manage or the owner; an ally's manager is never staff), never re-derived here.
 * `readOnly` (the shell's dimmed preview) removes every write.
 */
export function abilitiesOf(op: HydratedOperation, viewer: DebriefViewer, lock: DebriefLockState, readOnly: boolean): DebriefAbilities {
    const concluded = op.status === OperationStatus.Concluded;
    const staff = op.viewer?.staff === true;
    const settled = !!op.settledAt;
    const writable = !readOnly && !lock.locked;
    const host = !!viewer.organizationId && !!op.organizationId && viewer.organizationId === op.organizationId;
    // An operation with no money needs no settling: nothing is offered, nothing waits.
    const hasMoney = operationHasMoney(op);
    const treasury = viewer.financeManage && viewer.financesOn && host && concluded && !settled && hasMoney;
    const moneyless = concluded && !settled && !hasMoney;
    // Final only once no figure can land: untracked, or the lock closed the ledger (editMoney ends with it).
    const final = !op.tracksUec || lock.locked;
    // After the lock too: the mark records money already worked out, as settling does.
    const handPaid = !viewer.financesOn && host && concluded && !settled && op.tracksUec === true;
    return {
        concluded,
        staff,
        locked: lock.locked,
        settled,
        editDebrief: staff && concluded && writable,
        contribute: concluded && writable,
        editMoney: staff && op.tracksUec && writable && !settled,
        settle: !readOnly && treasury && !!op.settleReadyAt,
        closedBeforeV16: !readOnly && treasury && !op.settleReadyAt,
        hasMoney,
        nothingToPay: moneyless && final,
        nothingYet: moneyless && !final,
        handPaid,
        markPaid: handPaid && staff && !readOnly,
    };
}

/** An action its assignee or the staff may mark done, any time (an owed action outlives the lock). */
export function canCompleteAction(entry: AAREntry, viewerId: number | null, abilities: DebriefAbilities, readOnly: boolean): boolean {
    if (readOnly || entry.doneAt) return false;
    return abilities.staff || (viewerId !== null && entry.assigneeId === viewerId);
}

/** An entry its author or the staff may remove, before the lock. */
export function canRemoveEntry(entry: AAREntry, viewerId: number | null, abilities: DebriefAbilities, readOnly: boolean): boolean {
    if (readOnly || !abilities.concluded || abilities.locked) return false;
    return abilities.staff || (viewerId !== null && entry.authorId === viewerId);
}

// ── The ledger ────────────────────────────────────────────────────────────────────────────────

/** The operation's six cost words (types.ts OperationCostCategory), and how each is drawn. */
export const COST_WORDS: Readonly<Record<OperationCostCategory, { word: string; icon: string }>> = Object.freeze({
    fuel: { word: 'Fuel', icon: 'fa-gas-pump' },
    repairs: { word: 'Repairs', icon: 'fa-wrench' },
    supplies: { word: 'Supplies', icon: 'fa-boxes-stacked' },
    consumables: { word: 'Consumables', icon: 'fa-bottle-water' },
    crew: { word: 'Crew', icon: 'fa-users' },
    other: { word: 'Other', icon: 'fa-ellipsis' },
});
const COST_ORDER: readonly OperationCostCategory[] = ['fuel', 'repairs', 'supplies', 'consumables', 'crew', 'other'];

export interface LedgerLine {
    key: string;
    kind: 'take' | 'cost';
    label: string;
    /** Always positive; the kind carries the sign. */
    amount: number;
    icon: string;
}

export interface LedgerSummary {
    lines: LedgerLine[];
    take: number;
    costs: number;
    /** take − costs (below zero is a loss: the split pays nobody). */
    net: number;
}

const wholePositive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/**
 * The take line by line and the costs by the six words, from the op's log — sorted by it, never
 * summed from it. The totals are the operation's own columns (what settlement reads).
 */
export function ledgerOf(op: Pick<HydratedOperation, 'log' | 'totalUec' | 'totalCosts'>): LedgerSummary {
    const take = op.totalUec || 0;
    const costs = op.totalCosts || 0;
    const lines: LedgerLine[] = [];
    const log = [...(op.log ?? [])].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id - b.id);

    let logged = 0;
    for (const l of log) {
        if (l.entryType !== 'UEC_DEPOSIT' || !wholePositive(l.uecAmount)) continue;
        const reason = squash((l.logEntry ?? '').split('Reason: ')[1] ?? '');
        lines.push({ key: `take-${l.id}`, kind: 'take', label: reason || 'Take', amount: l.uecAmount, icon: 'fa-coins' });
        logged += l.uecAmount;
    }
    if (take > logged) lines.push({ key: 'take-rest', kind: 'take', label: 'Take, not itemised', amount: take - logged, icon: 'fa-coins' });

    const byCategory = new Map<OperationCostCategory | null, { amount: number; descriptions: string[]; count: number }>();
    let costLogged = 0;
    for (const l of log) {
        if (l.entryType !== 'UEC_COST' || !wholePositive(l.uecAmount)) continue;
        const cat = l.costCategory && Object.prototype.hasOwnProperty.call(COST_WORDS, l.costCategory) ? l.costCategory : null;
        const slot = byCategory.get(cat) ?? { amount: 0, descriptions: [], count: 0 };
        slot.amount += l.uecAmount;
        slot.count += 1;
        const desc = squash(l.costDescription ?? '');
        if (desc) slot.descriptions.push(desc);
        byCategory.set(cat, slot);
        costLogged += l.uecAmount;
    }
    for (const cat of COST_ORDER) {
        const slot = byCategory.get(cat);
        if (!slot) continue;
        const detail = slot.count === 1 && slot.descriptions.length === 1 ? ` · ${slot.descriptions[0]}` : '';
        lines.push({ key: `cost-${cat}`, kind: 'cost', label: `${COST_WORDS[cat].word}${detail}`, amount: slot.amount, icon: COST_WORDS[cat].icon });
    }
    const unsorted = (byCategory.get(null)?.amount ?? 0) + Math.max(0, costs - costLogged);
    if (unsorted > 0) lines.push({ key: 'cost-unsorted', kind: 'cost', label: 'Unsorted', amount: unsorted, icon: 'fa-circle-question' });
    return { lines, take, costs, net: take - costs };
}

// ── The split and the paid state ──────────────────────────────────────────────────────────────

/** The four split models, the words lib/operations/payoutModes.ts keeps for both pickers. */
export const SPLIT_WORDS: Readonly<Record<OperationPayoutMode, { label: string; note: string }>> = Object.freeze(
    Object.fromEntries(OPERATION_PAYOUT_MODES.map((m) => [m, { label: PAYOUT_MODE_LABELS[m], note: PAYOUT_MODE_NOTES[m] }])) as Record<OperationPayoutMode, { label: string; note: string }>,
);

/** The note under the split: what it does, or once settled, what it was (a settled By role weight op says nothing of the org's weights now). */
export function splitNoteOf(mode: OperationPayoutMode, settled: boolean): string {
    return settled ? PAYOUT_MODE_SETTLED_NOTES[mode] : SPLIT_WORDS[mode].note;
}

/** The pickers' options (the debrief's and the create wizard's): the splits an officer may pick, in the pass's order. */
export const SPLIT_PICKS: ReadonlyArray<{ value: OperationPayoutMode; label: string; note: string }> = Object.freeze(
    SETTABLE_PAYOUT_MODES.map((m) => ({ value: m, ...SPLIT_WORDS[m] })),
);

/**
 * The line under the picker while the split takes a hull allowance, at the basis's own percent, so a settled op says
 * what it was paid on. Null when it takes none (off, Custom, none on record, or no basis on this read).
 */
export function allowanceLine(op: Pick<HydratedOperation, 'payoutMode' | 'splitBasis'>): string | null {
    const basis = basisOfRead(op.splitBasis);
    if (op.payoutMode === 'custom' || !basis || !(basis.percent > 0)) return null;
    return `Ship owners take ${basis.percent}% for each hull off the top before the split.`;
}

/**
 * Whether the rows can be worked out from what this read carries (never a confident figure for could-not-tell): ok
 * Custom (it needs no basis), a read that carries one or settled with none on record, or Even and By time
 *             before the close (no allowance is counted until the close records the hulls);
 *   unread    the basis could not be read (the settings included), a closed By role weight op came without one, or the
 *             basis was worked out for another split (a stored null mode is Even, as the mapper reads it): every row says
 *             Unavailable, never 0;
 *   at_close  By role weight before the close: each weight is the seat role held when it closes, so no row is guessed.
 */
export type SplitBasisNeed = 'ok' | 'unread' | 'at_close';
export function splitBasisNeedOf(op: Pick<HydratedOperation, 'payoutMode' | 'splitBasis' | 'status'>): SplitBasisNeed {
    if (op.payoutMode === 'custom') return 'ok';
    if (op.splitBasis?.state === 'unread') return 'unread';
    const basis = basisOfRead(op.splitBasis);
    if (basis && (basis.mode || 'equal') !== (op.payoutMode || 'equal')) return 'unread';
    if (op.payoutMode !== 'role' || basis || op.splitBasis?.state === 'none_before_041') return 'ok';
    return op.status === OperationStatus.Concluded ? 'unread' : 'at_close';
}

/** "Pilot · ×1.5", "No seat · ×1": a By role weight row's role and weight (a seat with no role "No role"). Null in any other split. */
export function roleWeightWords(row: Pick<PayoutLine, 'role' | 'tenths' | 'neverSeated'>): string | null {
    if (row.tenths === null) return null;
    return `${row.role ?? (row.neverSeated ? 'No seat' : 'No role')} · ${weightWords(row.tenths)}`;
}

export type PaidWord = 'Paid' | 'Paid by hand' | 'Not paid' | 'Nothing owed' | 'Allied guest' | 'Unavailable' | 'Withheld';

export interface PayoutLine {
    userId: number;
    name: string;
    participant: HydratedOperation['participants'][number];
    /** From another org: paid by hand on the desk, never mirrored here. */
    guest: boolean;
    /** Minutes on the roster while it ran, less the spans it stood closed (025): what By time splits on; null before it went live. */
    minutes: number | null;
    /**
     * Another member's line to a reader the books preset narrows: the share, amount, allowance and hulls are null
     * and the screen draws Withheld, never a figure or 0.
     */
    withheld: boolean;
    sharePercent: number | null;
    amount: number | null;
    /** By role weight: the seat role the weight came from (null: none) and the weight in tenths; both null in any other split. */
    role: string | null;
    tenths: number | null;
    /** The hulls the allowance counted for this row, and the allowance inside `amount` (0: none). */
    hulls: number | null;
    allowance: number | null;
    late: boolean;
    /**
     * On the roster, never in a seat (the seat log vouches). A payee all the same; an unseated "I'm in" counts as
     * having taken part.
     */
    neverSeated: boolean;
    /** Marked No show by command. */
    noShow: boolean;
    paid: { word: PaidWord; at?: string; by?: number };
}

export interface PayoutSummary {
    rows: PayoutLine[];
    /** What the split divides: the net, or nothing on a loss. */
    pool: number;
    /**
     * Rows a payout is owed on (settled: in-org and above zero), and how many of those are paid. Both null when the read
     * does not vouch for the split (splitBasisNeedOf): the amounts are worked out from a basis it lacks, so who is owed
     * cannot be told, and it is never a confident count. Both null on a narrowed read too (`countWithheld`).
     */
    owed: number | null;
    paidCount: number | null;
    /**
     * A narrowed read carries no count over other members, and the screen draws none, not Unavailable: settled, a count
     * beside the Paid stamps names every unstamped member as owed nothing once the desk has paid the rest.
     */
    countWithheld: boolean;
}

/**
 * Each member's share, from the ONE split (`computePayouts`, lib/operations/payouts.ts — the same call settlement makes),
 * over the net or nothing on a loss. A time-weighted split with no recorded end runs to the ready time, then to `now`, as
 * settlement does. Paid is the ledger's mirror; after settlement a guest's payout is paid by hand on the desk and is named,
 * never claimed paid here. A line marked paid by hand before it settled keeps who marked it and no time (settlement.ts
 * `clearHandMarks`): Paid by hand, still the desk's to confirm, never Paid.
 */
export function payoutsOf(op: HydratedOperation, now: number): PayoutSummary {
    const net = (op.totalUec || 0) - (op.totalCosts || 0);
    const pool = Math.max(net, 0);
    const readyMs = op.settleReadyAt ? Date.parse(op.settleReadyAt) : NaN;
    const endMs = Number.isFinite(readyMs) ? readyMs : now;
    // A reader the books preset narrows reads the server's lines: nothing is worked out here, and a row the read does not
    // carry is withheld like another member's.
    const narrowed = op.crewPay ?? null;
    const split = narrowed ? narrowed.rows : computePayouts(op, pool, endMs).map((r) => ({ ...r, withheld: false }));
    const byUser = new Map<number, (typeof split)[number]>(split.map((r) => [r.userId, r]));
    const settled = !!op.settledAt;
    // The amounts below are only as good as the basis: under an unreadable one a row's zero is not "nothing owed".
    const vouched = splitBasisNeedOf({ payoutMode: isOperationPayoutMode(op.payoutMode) ? op.payoutMode : 'equal', splitBasis: op.splitBasis, status: op.status }) === 'ok';
    const host = op.organizationId ?? null;
    const allied = new Set((op.alliedOrgs ?? []).map((a) => a.organizationId));
    // A guest is the server's own mark: their key (negative) and their `guest` label. Their user object names no org
    // (guestUserOf carries none; a withheld one is only "Another org"), so the org is read only off an older payload.
    const isGuest = (p: HydratedOperation['participants'][number]): boolean => {
        if (p.guest || p.userId < 0) return true;
        const orgId = p.user?.organizationId;
        if (!orgId) return false;
        // An older payload falls back to the allied list.
        return host ? orgId !== host : allied.has(orgId);
    };
    const startMs = op.activeStartTime ? Date.parse(op.activeStartTime) : NaN;
    const runEndMs = op.activeEndTime ? Date.parse(op.activeEndTime) : endMs;
    // The time it stood closed between a close and a reopen is never run time, as By time counts it.
    const closed = closedSpansOf(op.closedSpans);
    const lateIds = new Set((op.debrief?.whoFlew ?? []).filter((w) => w.late).map((w) => w.userId));
    const neverIds = new Set((op.debrief?.neverSeated ?? []).map((n) => n.userId));
    const seatLogged = seatLogStateOf(op) === 'logged' || seatLogStateOf(op) === 'empty';

    const rows: PayoutLine[] = op.participants.map((p) => {
        const r = byUser.get(p.userId);
        const withheld = narrowed !== null && (!r || r.withheld);
        const amount = withheld ? null : (r?.amount ?? 0);
        const guest = isGuest(p);
        let minutes: number | null = null;
        if (Number.isFinite(startMs)) {
            const joined = Date.parse(p.timeJoined);
            const from = Number.isFinite(joined) ? Math.max(joined, startMs) : startMs;
            minutes = runEndMs > from ? Math.floor(openMs(from, runEndMs, closed) / MINUTE_MS) : 0;
        }
        let paid: PayoutLine['paid'];
        // The paid stamp is the ledger's mirror, a fact whatever the basis; everything else here reads the amount.
        if (settled && !vouched && !p.payoutPaidAt) paid = { word: 'Unavailable' };
        else if (settled && amount !== null && amount <= 0) paid = { word: 'Nothing owed' };
        else if (settled && guest) paid = { word: 'Allied guest' };
        else if (p.payoutPaidAt) paid = { word: 'Paid', at: p.payoutPaidAt, by: p.payoutPaidBy };
        else if (settled && p.payoutPaidBy) paid = { word: 'Paid by hand', by: p.payoutPaidBy };
        // Settled and not stamped, another member's line cannot say owed or not without its amount.
        else if (settled && withheld) paid = { word: 'Withheld' };
        else paid = { word: 'Not paid' };
        return {
            userId: p.userId,
            name: p.user?.name || 'Unknown',
            participant: p,
            guest,
            minutes,
            withheld,
            sharePercent: withheld ? null : (r?.sharePercent ?? 0),
            amount,
            role: r?.role ?? null,
            tenths: r?.tenths ?? null,
            hulls: withheld ? null : (r?.hulls ?? 0),
            allowance: withheld ? null : (r?.allowance ?? 0),
            late: seatLogged && lateIds.has(p.userId),
            neverSeated: seatLogged && neverIds.has(p.userId),
            noShow: p.attendanceStatus === 'No Show',
            paid,
        };
    });
    // Pass 1l's order: the roster as it joined, then who joined late, then who never took a seat — the
    // rows the split treats differently stay in view when the table folds or pages (foldMarkedRows).
    const rank = (r: PayoutLine): number => (r.neverSeated ? 2 : r.late ? 1 : 0);
    const joinedAt = (r: PayoutLine): number => {
        const t = Date.parse(r.participant.timeJoined);
        return Number.isFinite(t) ? t : Number.MAX_SAFE_INTEGER;
    };
    rows.sort((a, b) => rank(a) - rank(b) || joinedAt(a) - joinedAt(b) || a.userId - b.userId);
    if (narrowed) return { rows, pool, owed: null, paidCount: null, countWithheld: true };
    if (settled && !vouched) return { rows, pool, owed: null, paidCount: null, countWithheld: false };
    const owedRows = settled ? rows.filter((r) => !r.guest && (r.amount ?? 0) > 0) : rows;
    return { rows, pool, owed: owedRows.length, paidCount: owedRows.filter((r) => r.paid.word === 'Paid').length, countWithheld: false };
}

/**
 * A line under the paid mark by hand (Finances off): an allied guest is never marked here, a line the split pays nothing
 * is owed nothing (only when the figures are known), every other line takes the tick.
 */
export function handPaidLineOf(row: PayoutLine, known: boolean): 'guest' | 'nothing' | 'mark' {
    if (row.guest) return 'guest';
    if (known && !row.withheld && row.amount !== null && row.amount <= 0 && row.paid.word !== 'Paid') return 'nothing';
    return 'mark';
}

/** "x of y paid" under the mark by hand: the lines that take the tick, and how many carry it. None on a narrowed read. */
export function handPaidCountOf(payouts: PayoutSummary, known: boolean): { paid: number; of: number } | null {
    if (payouts.countWithheld) return null;
    const lines = payouts.rows.filter((r) => handPaidLineOf(r, known) === 'mark');
    return { paid: lines.filter((r) => r.paid.word === 'Paid').length, of: lines.length };
}

/**
 * A list folded to `shown` rows the way passes 1k and 1l draw theirs (who flew: six and "All 14"): the marked rows
 * (joined late, never took a seat) stay in view, the first of the rest fill the remaining places, and the list
 * keeps its order. `more` is how many the fold hides (a list that was cut says so).
 */
export function foldMarkedRows<T extends { late: boolean; neverSeated: boolean }>(rows: readonly T[], shown: number): { visible: T[]; more: number } {
    if (rows.length <= shown) return { visible: [...rows], more: 0 };
    const marked = rows.filter((r) => r.late || r.neverSeated).slice(0, shown);
    const keep = new Set<T>([...rows.filter((r) => !r.late && !r.neverSeated).slice(0, shown - marked.length), ...marked]);
    const visible = rows.filter((r) => keep.has(r));
    return { visible, more: rows.length - visible.length };
}

/**
 * The same rule for a list the kit Pager pages `size` at a time: page 1 is the fold (the marked rows, then the
 * first of the rest, in the list's order), the later pages the rest in order. So the late joiners and the seatless
 * are on page 1 however long the list, never left to its last page.
 */
export function markedOnPageOne<T extends { late: boolean; neverSeated: boolean }>(rows: readonly T[], size: number): T[] {
    const first = foldMarkedRows(rows, size).visible;
    const onFirst = new Set<T>(first);
    return [...first, ...rows.filter((r) => !onFirst.has(r))];
}

/** "184,000" — grouped digits, the minus a real minus sign. */
export function auecWords(n: number): string {
    const s = Math.abs(Math.trunc(n)).toLocaleString('en-US');
    return n < 0 ? `−${s}` : s;
}

/** A custom share typed by hand: a number from 0 to 100, at most two decimals; null when it is not. */
export function shareOf(raw: string): number | null {
    const t = raw.trim();
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return null;
    const n = Number(t);
    return n >= 0 && n <= 100 ? n : null;
}

/** Custom shares are saved only when they make 100% exactly (the server's own rule, lib/operations/customShares.ts). */
export const sharesAddUp = sharesMakeAll;

/** A take or a cost typed by hand: a whole number of aUEC above zero (the writers' own rule). */
export function auecOf(raw: string): number | null {
    const t = raw.replace(/[,\s]/g, '');
    if (!/^\d{1,15}$/.test(t)) return null;
    const n = Number(t);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// ── The org's debrief window (Admin › Modules) ────────────────────────────────────────────────

/** The server's own refusal (lib/db/ops.ts updateOperationsConfig), said before the round trip. */
export const DEBRIEF_WINDOW_WORDS = 'The debrief window is a whole number of days from 7 to 60.';

/** A typed window: a whole number of days from 7 to 60, else null. */
export function debriefWindowOf(raw: string): number | null {
    const t = raw.trim();
    if (!/^\d{1,2}$/.test(t)) return null;
    const n = Number(t);
    return n >= DEBRIEF_LOCK_DAYS.min && n <= DEBRIEF_LOCK_DAYS.max ? n : null;
}
