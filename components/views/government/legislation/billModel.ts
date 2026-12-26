/**
 * The bill record's pure half: how `gov_bill` lands (only in its own shape), the passage rail, the division as the kit
 * grid draws it, the viewer's own vote, and which verbs this viewer has on this bill. Every verb is the server's own rule
 * read from the government bundle's offices and LIVE seats, never `user.role`: the server decides again on every write. No
 * React.
 */
import type { GovActLink, GovBillRecord, GovDivision } from '../../../../lib/governmentReads';
import type { StepRailStep } from '../../../shared/ui/surface/StepRail';
import type { DivisionSeat } from '../../../shared/ui/surface/DivisionGrid';
import type { GovernmentPosition } from '../../../../types';

/** The record, landed only when it has the shape the page reads (anything else is a failed read, never a record). */
export function landBillRecord(raw: unknown, id: string): GovBillRecord | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Partial<GovBillRecord>;
    const b = r.bill;
    if (!b || typeof b !== 'object' || String(b.id) !== id || typeof b.title !== 'string' || typeof b.status !== 'string') return null;
    if (!b.tally || typeof b.tally.for !== 'number') return null;
    if (!r.comments || (r.comments.state !== 'ok' && r.comments.state !== 'unavailable')) return null;
    if (r.comments.state === 'ok' && !Array.isArray(r.comments.data?.rows)) return null;
    if (r.division !== null && r.division !== undefined && r.division.state !== 'ok' && r.division.state !== 'unavailable') return null;
    if (r.division?.state === 'ok' && !Array.isArray(r.division.data?.seats)) return null;
    return { ...r, division: r.division ?? null, parent: r.parent ?? null } as GovBillRecord;
}

/** Statuses after the vote: the bill is decided (the last step of its passage). */
export const DECIDED_STATUSES: ReadonlySet<string> = new Set(['Passed', 'Failed', 'Vetoed', 'Repealed', 'Amended']);
/** A Proposed bill its author took off the floor. It ends there, never decided, and stays on the record. */
export const WITHDRAWN = 'Withdrawn';
/** An act in force: what a veto (Passed only) and a repeal (Passed or Amended) act on. */
export const IN_FORCE: ReadonlySet<string> = new Set(['Passed', 'Amended']);

/** A decision that is not a success draws in its own hue on the rail: a bill that fell in risk, an act repealed since muted. */
const DECISION_TONE: Readonly<Record<string, 'risk' | 'mute'>> = Object.freeze({ Failed: 'risk', Vetoed: 'risk', Repealed: 'mute', Withdrawn: 'mute' });

/** The passage rail: Draft, Proposed, Debate, Voting (filled to "N of M" seats voted), then the decision's own word. */
export function billPassage(status: string, division: GovDivision | null): { steps: StepRailStep[]; current: string; done?: string[] } {
    const decided = DECIDED_STATUSES.has(status);
    const seats = division?.seats ?? [];
    const voted = seats.filter((s) => s.vote !== null).length;
    const tone = decided ? DECISION_TONE[status] : undefined;
    const steps: StepRailStep[] = [
        { key: 'Draft', label: 'Draft' },
        { key: 'Proposed', label: 'Proposed' },
        { key: 'Debate', label: 'Debate' },
        { key: 'Voting', label: 'Voting', ...(status === 'Voting' && seats.length > 0 ? { count: { done: voted, of: seats.length } } : {}) },
        { key: 'Decided', label: decided ? status : 'Decided', ...(tone ? { tone } : {}) },
    ];
    if (decided) return { steps, current: '', done: steps.map((s) => s.key) };
    // Withdrawn by its author while Proposed: it ends after Proposed, never debated or voted, in its own word.
    if (status === WITHDRAWN) {
        steps[4] = { key: 'Decided', label: WITHDRAWN, tone: 'mute' };
        return { steps, current: '', done: ['Draft', 'Proposed', 'Decided'] };
    }
    // A bill that went to the vote straight from Proposed skipped Debate; the rail never says it was debated.
    return { steps, current: status };
}

/** The division as the kit's grid draws it: one cell per seat, empty seats included, the holder's name. */
export function divisionCells(division: GovDivision): DivisionSeat[] {
    return division.seats.map((s, i) => ({
        key: `${s.office.id}:${s.holder?.id ?? `empty-${i}`}`,
        office: s.office.name || 'Office',
        holder: s.holder ? s.holder.name : null,
        vote: s.vote,
    }));
}

/** The viewer's own vote on this bill, from the public division (their seat, or a seat they have since left). */
export function myVoteOf(division: GovDivision | null, meId: number | null | undefined): 'for' | 'against' | 'abstain' | null {
    if (!division || meId == null) return null;
    const seat = division.seats.find((s) => s.holder?.id === meId && s.vote !== null);
    if (seat?.vote) return seat.vote;
    const former = division.formerSeats.find((s) => s.person?.id === meId);
    return former ? former.vote : null;
}

export const VOTE_WORDS: Readonly<Record<'for' | 'against' | 'abstain', string>> = Object.freeze({ for: 'For', against: 'Against', abstain: 'Abstained' });

/** The viewer's own cast, said back: "You voted for.", "You voted against.", "You abstained." (a bill's or an open motion's). */
export const MY_VOTE_WORDS: Readonly<Record<'for' | 'against' | 'abstain', string>> = Object.freeze({
    for: 'You voted for.', against: 'You voted against.', abstain: 'You abstained.',
});

/**
 * What a repeal's reason reads as: the reason in quotes; "No reason was recorded." for a direct repeal that kept none;
 * nothing when the reason was not read, and nothing for an act a passed bill repealed (023 writes no reason there on
 * purpose: the bill IS the reason, and it is named beside it).
 */
export function repealReasonWords(reason: string | null | undefined, byBill = false): { recorded: boolean; text: string } | null {
    if (reason === undefined) return null;
    if (reason === null || reason.trim() === '') return byBill ? null : { recorded: false, text: 'No reason was recorded.' };
    return { recorded: true, text: `“${reason}”` };
}

/** What this bill does to the act it names, said from the bill's side: done once it passed, sought when it fell, else would. */
export function parentWords(status: string, action: 'amends' | 'repeals' | null | undefined): string {
    const repeals = action === 'repeals';
    if (IN_FORCE.has(status) || status === 'Repealed') return repeals ? 'Repeals' : 'Amends';
    if (status === 'Failed' || status === 'Vetoed' || status === WITHDRAWN) return repeals ? 'Sought to repeal' : 'Sought to amend';
    return repeals ? 'Would repeal' : 'Would amend';
}

const DAY_MS = 86_400_000;
/** Whole days a bill has been at the vote (its vote's start known), for "Voting · stalled 16 days"; null when unknown. */
export function daysVoting(votingStart: string | null | undefined, nowMs: number): number | null {
    const at = votingStart ? Date.parse(votingStart) : Number.NaN;
    if (!Number.isFinite(at) || at > nowMs) return null;
    return Math.floor((nowMs - at) / DAY_MS);
}
export const dayWords = (n: number): string => (n === 1 ? '1 day' : `${n} days`);

/** A chain link's words: what it does to this act, said from this act's side. */
export function chainWords(link: Pick<GovActLink, 'action' | 'status'>): string {
    const inForce = IN_FORCE.has(link.status) || link.status === 'Repealed';
    if (link.action === 'repeals') return inForce ? 'Repealed by' : 'A bill to repeal it';
    return inForce ? 'Amended by' : 'A bill to amend it';
}

type Office = Pick<GovernmentPosition, 'id' | 'name' | 'canProposeLegislation' | 'canVoteLegislation' | 'canVetoLegislation'>;

export interface BillVerbs {
    /** The author's own Draft: edit it, and (from a proposing seat) put it on the floor. */
    edit: boolean;
    propose: boolean;
    /** The author's own Draft: discard it. */
    discard: boolean;
    /** The author's own Proposed bill: withdraw it. */
    withdraw: boolean;
    /** gov:manage moves it along: debate, the vote, the conclusion. */
    debate: boolean;
    openVote: boolean;
    conclude: boolean;
    /** A live seat that can veto, on a passed bill. */
    veto: boolean;
    /** gov:manage, on an act in force. */
    repeal: boolean;
    /** The office a vote is cast from (the first live voting seat), while Voting; null: this viewer casts none. */
    voteFrom: Office | null;
    /** gov:manage removes a comment. */
    deleteComment: boolean;
}

/** Which verbs this viewer has on this bill: hidden, never greyed, when absent. */
export function billVerbs(
    bill: Pick<GovBillRecord['bill'], 'status' | 'author'>,
    viewer: { id: number | null | undefined; canManage: boolean; offices: readonly Office[] },
): BillVerbs {
    const s = bill.status;
    const author = viewer.id != null && bill.author?.id === viewer.id;
    const proposes = viewer.offices.some((o) => o.canProposeLegislation === true);
    const voteFrom = s === 'Voting' ? viewer.offices.find((o) => o.canVoteLegislation === true) ?? null : null;
    return {
        edit: author && s === 'Draft',
        discard: author && s === 'Draft',
        propose: author && s === 'Draft' && proposes,
        withdraw: author && s === 'Proposed',
        debate: viewer.canManage && s === 'Proposed',
        openVote: viewer.canManage && (s === 'Proposed' || s === 'Debate'),
        conclude: viewer.canManage && s === 'Voting',
        veto: s === 'Passed' && viewer.offices.some((o) => o.canVetoLegislation === true),
        repeal: viewer.canManage && IN_FORCE.has(s),
        voteFrom,
        deleteComment: viewer.canManage,
    };
}

/** One line of the outlook beside the chamber: a title and, where it helps, the reason under it. */
export interface OutlookLine { key: 'now' | 'settled' | 'needs'; tone: 'ok' | 'risk' | 'warn' | 'mute'; title: string; detail?: string }

export interface BillOutlook {
    /** Every seat that votes on bills, vacant ones included; how many of them have voted. */
    seats: number;
    voted: number;
    /** The count the conclusion takes (the seats and the seats since left): more for than against passes, a tie fails. */
    for: number;
    against: number;
    abstain: number;
    notVoted: number;
    vacant: number;
    passesNow: boolean;
    /** Only while Voting: what the count says if concluded now, whether it is settled, and what settles it. */
    lines: OutlookLine[];
}

const yetToVote = (n: number): string => (n === 1 ? 'The one seat yet to vote' : `The ${n} seats yet to vote`);

/**
 * The tally counts the votes of seats whose holders have since left (`formerSeats`), the chamber and its key do not, so the
 * tally says how many it counts from them, and how they went. Null when there are none.
 */
export function formerSeatsLine(division: GovDivision): string | null {
    const n = division.formerSeats.length;
    if (n === 0) return null;
    let f = 0;
    let a = 0;
    for (const s of division.formerSeats) {
        if (s.vote === 'for') f += 1;
        else if (s.vote === 'against') a += 1;
    }
    return `Also counts ${n} ${n === 1 ? 'vote' : 'votes'} from seats since left: ${f} for, ${a} against, ${n - f - a} abstained.`;
}

/**
 * The tally and its sentences, from the division a bill already has (concludeLegislationVote's rule: more for than against
 * passes, a tie fails; abstentions count for neither; votes from seats since left still count). Settled means the seats
 * yet to vote cannot change it however they go. Said only while the bill is at the vote.
 */
export function billOutlook(division: GovDivision, status: string): BillOutlook {
    let f = 0; let a = 0; let ab = 0; let notVoted = 0; let vacant = 0;
    for (const s of division.seats) {
        if (s.vote === 'for') f += 1;
        else if (s.vote === 'against') a += 1;
        else if (s.vote === 'abstain') ab += 1;
        else if (s.holder) notVoted += 1;
        else vacant += 1;
    }
    const voted = f + a + ab;
    for (const s of division.formerSeats) {
        if (s.vote === 'for') f += 1;
        else if (s.vote === 'against') a += 1;
        else ab += 1;
    }
    const passesNow = f > a;
    const lines: OutlookLine[] = [];
    if (status === 'Voting') {
        lines.push(passesNow
            ? { key: 'now', tone: 'ok', title: 'Passes if concluded now', detail: 'More for than against passes it.' }
            : { key: 'now', tone: 'risk', title: 'Fails if concluded now', detail: f === a ? 'A tie fails.' : 'More for than against passes it.' });
        const left = notVoted;
        if (left === 0) {
            lines.push({ key: 'settled', tone: 'mute', title: 'Every held seat has voted.' });
        } else if (f > a + left || f + left <= a) {
            lines.push({ key: 'settled', tone: passesNow ? 'ok' : 'risk', title: 'Settled', detail: `${yetToVote(left)} cannot change it.` });
        } else {
            const detail = passesNow
                ? (left === f - a ? `${yetToVote(left)} could tie it, and a tie fails.` : `${yetToVote(left)} could turn it.`)
                : `${yetToVote(left)} could pass it.`;
            lines.push({ key: 'settled', tone: 'warn', title: 'Not settled', detail });
            // The fewest votes on the leading side that settle it: passing, enough for that the rest against cannot catch up;
            // failing, enough against that the rest for cannot pass it.
            const k = passesNow ? Math.floor((a + left - f) / 2) + 1 : Math.max(1, Math.ceil((f + left - a) / 2));
            const side = passesNow ? 'for' : 'against';
            lines.push({ key: 'needs', tone: 'mute', title: k === 1 ? `One more vote ${side} settles it.` : `${k} more votes ${side} settle it.` });
        }
    }
    return { seats: division.seats.length, voted, for: f, against: a, abstain: ab, notVoted, vacant, passesNow, lines };
}
