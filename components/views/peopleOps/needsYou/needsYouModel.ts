import { PEOPLE_OPS_OWED_SOURCES, isOwedNobodyRow, isOwedOverrideRow, isPeopleUuid, type CaseRegisterEntry, type ClearanceGrantFacts, type NeedsYouOwedRow, type PeopleInterviewRow, type SponsorAskView, type WithheldInterviewRow, type TransferStageFacts } from '../../../../lib/peopleOpsReads';
import type { NeedsYouRead } from '../peopleOpsClient';
import { SEAT_RECUSED_WORDS } from '../../../../lib/recusalWords';
import { ageWords, caseBlocksWords, caseKindWord, caseStageWords, daysSince, overdueWords, tierWord } from '../peopleOpsWords';

/**
 * Needs you, pure: the viewer's own work as rows, oldest first, each with its kind, subject, stage, what it blocks, its
 * age and ONE verb; the unclaimed cases with Claim, red past the SLA (the case's stage due date is its open time plus the
 * org's SLA, lib/db/hrCases.ts); the header's facts and the section's count. Every row comes from `people_needs_you` as
 * the server read it for this viewer, nothing added: a lead, a sponsor or a panellist gets their owed rows and interviews
 * only, and the case bands exist only when the server sent them.
 */

export type NeedsYouKind = 'vetting' | 'conduct' | 'transfer' | 'ban_appeal' | 'recruitment' | 'other';
export const NEEDS_YOU_KINDS: readonly NeedsYouKind[] = Object.freeze(['vetting', 'conduct', 'transfer', 'ban_appeal', 'recruitment', 'other']);
export const NEEDS_YOU_KIND_WORDS: Readonly<Record<NeedsYouKind, string>> = Object.freeze({
    vetting: 'Vetting', conduct: 'Conduct', transfer: 'Transfer', ban_appeal: 'Ban appeal', recruitment: 'Recruitment', other: 'Other',
});

export type NeedsYouVerb =
    | { readonly kind: 'link'; readonly label: string; readonly link: string | null }
    | { readonly kind: 'case'; readonly label: string; readonly caseId: string }
    | { readonly kind: 'interviews'; readonly label: string }
    | { readonly kind: 'claim'; readonly label: string; readonly caseId: string }
    | { readonly kind: 'give'; readonly label: string; readonly caseId: string }
    /** Override your recusal on the case an owed row waits on (hr:override_recusal by the handle the server sealed for the viewer). */
    | { readonly kind: 'override'; readonly label: string; readonly handle: string };

export interface NeedsYouItem {
    readonly key: string;
    readonly kind: NeedsYouKind;
    /** The row's own word ("Interview", "Sponsor", "Vetting"). */
    readonly word: string;
    readonly subject: string;
    readonly stage: string | null;
    readonly blocks: string | null;
    /** For the order (oldest first). */
    readonly at: number;
    readonly age: string;
    /** Past its due (an owned case past the SLA, an interview whose slot has gone): the age is red. */
    readonly overdue: boolean;
    /** Null: no verb this viewer may use (hidden, never greyed). */
    readonly verb: NeedsYouVerb | null;
    /** A withheld case kept in place: its tier word and age, nothing else. */
    readonly withheld?: { readonly reason: string; readonly ageDays: number };
    /** A transfer stage the viewer answers here (the server sent its facts: they are its live lead now). */
    readonly transfer?: TransferAnswerItem;
    /** A sponsor's ask the viewer answers here (the server sent its facts: it is still theirs to answer). */
    readonly sponsor?: SponsorAnswerItem;
    /** An owed clearance grant the viewer sets here (the server sent its facts: they set clearances now). */
    readonly clearance?: ClearanceGrantItem;
    /** Their own interview seat that recusal now refuses: drawn so they know, never counted as work waiting on them. */
    readonly seatRecused?: true;
    /** An owed row whose case recusal now withholds from them, with no Override to offer: drawn so they know, never counted. */
    readonly recusedCannot?: true;
}

/** What a sponsor's row draws and sends: the application (the row's source id), the applicant, what they applied to. */
export interface SponsorAnswerItem {
    readonly caseId: string;
    readonly view: SponsorAskView;
    /** "Pilot · Logistics", or "Joining the organisation" on the general path. */
    readonly appliedTo: string;
    /** The case to open beside the answer (the server marked the row: the sponsor view, or their full read, answers it). */
    readonly open: string | null;
}

/** What a clearance writer's owed-grant row draws and sends: the member, the level owed (null: not found), held already. */
export interface ClearanceGrantItem {
    readonly memberId: number;
    readonly facts: ClearanceGrantFacts;
}

/** What a sponsor is asked, on their row and their view of the application. */
export const SPONSOR_ASK_LINE = 'They named you as their sponsor. Will you sponsor them?';
export type SponsorAnswerWord = 'accept' | 'decline';
/** What a sponsor's answer says once it is sent, in place of the two acts. */
export const SPONSOR_ANSWERED_WORDS: Readonly<Record<SponsorAnswerWord, string>> = Object.freeze({
    accept: 'You agreed to sponsor them.',
    decline: 'You declined.',
});
/** Who reads a sponsor's answer (hr:answer_sponsorship writes an internal line and tells nobody). */
export const SPONSOR_ANSWER_HINT = "People Ops sees your answer. The applicant isn't told.";
/** What an application was made to: the opening (and its department), else the general path. */
export function sponsorAppliedTo(v: SponsorAskView): string {
    if (!v.opening) return 'Joining the organisation';
    return v.opening.department ? `${v.opening.title} · ${v.opening.department}` : v.opening.title;
}
/** An owed grant whose level the server could not find: the row opens the record instead. */
export const CLEARANCE_LEVEL_UNKNOWN = "The granted level couldn't be found. Set it on their record.";
/** An owed grant whose level is above the viewer's own clearance: the clamp would refuse their Set, so none is offered. */
export const CLEARANCE_ABOVE_YOURS = 'It is above your own clearance, so you cannot set it.';

/** What a lead's transfer row draws and sends: the case (the row's source id), the stage it showed, the facts. */
export interface TransferAnswerItem {
    readonly caseId: string;
    readonly facts: TransferStageFacts;
    /** "Leaving your unit" or "Joining your unit". */
    readonly stageWords: string;
    /** "2nd Flight → 3rd Flight" ("No unit" for a member with none). */
    readonly move: string;
    /** "Due 14 Dec", or null with no due date. */
    readonly due: string | null;
    /** The case to open beside the answer (the server marked the row: the lead view, or their full read, answers it); null, no Open. */
    readonly open: string | null;
}

export const TRANSFER_STAGE_WORDS: Readonly<Record<TransferStageFacts['stage'], string>> = Object.freeze({
    losing: 'Leaving your unit', gaining: 'Joining your unit',
});

/**
 * Who reads a lead's decline reason, and who is told, on EVERY lead row: the reason goes on the case (its log and outcome,
 * People Ops' to read); the member and the other unit's lead get the generic notice (lib/db/transfers.ts tellDeclined), never
 * the reason. A sanction's transfer is no exception: a lead's decline refuses its row in generic words
 * (TRANSFER_DECLINED_BY_UNIT), so the row never needs to say where the transfer came from.
 */
export const TRANSFER_DECLINE_HINT = "People Ops sees your reason. The member and the other unit's lead are told it was declined, not why.";

/**
 * Who reads the losing unit's lead's comments when they endorse: the lead of the unit the member is joining (on their own Needs
 * you row) and People Ops (on the case). Never the member (lib/db/peopleOpsReads/transferAnswer.ts).
 */
export const TRANSFER_COMMENTS_HINT = "The lead of the unit they're joining and People Ops read your comments. The member doesn't.";

/** A link that opens this page itself (People Ops › Needs you): a verb that would only open it again is no verb. */
export function opensNeedsYou(link: string | null): boolean {
    if (!link || !link.startsWith('?')) return false;
    const q = new URLSearchParams(link.slice(1));
    return q.get('view') === 'people-ops' && q.get('page') === 'needs-you';
}

/** The owed rows whose case answers the person they wait on (the sponsor view, the lead view, or their full read). */
const OPENS_ITS_CASE: ReadonlySet<string> = new Set(['hr_sponsor', 'hr_transfer_stage']);

/** People Ops' Needs you: where a row owed to a holder who must lift their recusal first offers the Override. */
export const NEEDS_YOU_LINK = '?view=people-ops&page=needs-you';
const OWED_SOURCES: ReadonlySet<string> = new Set(PEOPLE_OPS_OWED_SOURCES);

/** A link that opens a People Ops case (`?view=people-ops&case=<id>`, or the retired file's `view=case-file-detail&case=`). */
function opensPeopleOpsCase(link: string | null): boolean {
    if (!link || !link.startsWith('?')) return false;
    const q = new URLSearchParams(link.slice(1));
    const view = q.get('view');
    return !!q.get('case') && (view === 'people-ops' || view === 'case-file-detail');
}

/**
 * What the opener knows of the viewer (useActionRequired openRow): whether People Ops' Needs you is theirs to open (People Ops
 * on, hr:view, never a Client), and whether Home's judged read (people_needs_you, judgeOwedCases) found this row's case
 * withheld from them for recusal now.
 */
export interface OwedRowReach { readonly needsYou: boolean; readonly recusedNow?: boolean }

/**
 * Where a bell row opens: a sponsor's ask and a lead's transfer stage stored with People Ops' Needs you as their link open their
 * case instead (`?view=people-ops&case=<id>`), which any member who is not a Client opens (the case-only frame) and whose read
 * answers the person it waits on; People Ops' Needs you would refuse a member without hr:view. A People Ops row owed to a
 * holder recused from its case (the routing's override tier, marked in its metadata) opens Needs you, whose row offers the
 * Override: its own link reads withheld to them until they lift the recusal. A People Ops row nobody can act on yet (the
 * routing's nobody tier, marked in its metadata) or one Home's judged read found withheld from them for recusal now
 * (`reach.recusedNow`) opens Needs you where that page is theirs to open (`reach.needsYou`), whose row says they are recused
 * (and offers the Override where it lifts it); otherwise its own link, but never a case page that would answer "That case
 * wasn't found." (no link: the row's own words say why). An owed clearance grant (`clearance_grant`, stored as the member's
 * record) opens the record's Manage tab, whose Clearance block shows the level owed and sets it. Every other row keeps its link.
 */
export function owedRowLink(
    row: { source?: string | null; sourceId?: string | null; link: string | null; metadata?: unknown },
    reach?: OwedRowReach,
): string | null {
    const owed = !!row.source && OWED_SOURCES.has(row.source);
    if (owed && isOwedOverrideRow(row.metadata)) return NEEDS_YOU_LINK;
    if (owed && (isOwedNobodyRow(row.metadata) || reach?.recusedNow === true)) {
        if (reach?.needsYou === true) return NEEDS_YOU_LINK;
        return opensPeopleOpsCase(row.link) ? null : row.link;
    }
    if (row.source && OPENS_ITS_CASE.has(row.source) && isPeopleUuid(row.sourceId) && opensNeedsYou(row.link)) return `?view=people-ops&case=${row.sourceId}`;
    if (row.source === 'clearance_grant' && row.sourceId && /^[1-9]\d{0,15}$/.test(row.sourceId) && row.link === `?view=member-record&member=${row.sourceId}`) return `${row.link}&tab=manage`;
    return row.link;
}

const dayMonth = (iso: string): string | null => {
    const t = Date.parse(iso);
    return Number.isFinite(t) ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : null;
};

interface OwedWords { kind: NeedsYouKind; word: string; blocks: string; verb: string }
/** The spine's People Ops sources (lib/peopleOpsReads.ts PEOPLE_OPS_OWED_SOURCES) as a row says them. */
const OWED: Readonly<Record<string, OwedWords>> = Object.freeze({
    hr_sponsor: { kind: 'recruitment', word: 'Sponsor', blocks: 'Their application', verb: 'Answer' },
    hr_sponsor_needed: { kind: 'other', word: 'Onboarding', blocks: "A new member's onboarding", verb: 'Assign' },
    hr_probation_review: { kind: 'other', word: 'Onboarding', blocks: "A member's probation", verb: 'Decide' },
    hr_case_referral: { kind: 'other', word: 'Referral', blocks: 'A decision on the case', verb: 'Decide' },
    hr_case_response: { kind: 'conduct', word: 'Response', blocks: "The case's next step", verb: 'Respond' },
    hr_transfer_stage: { kind: 'transfer', word: 'Transfer', blocks: "The member's move", verb: 'Answer' },
    sanction_action: { kind: 'other', word: 'Sanction', blocks: "A finding's sanction", verb: 'Carry out' },
    ban: { kind: 'ban_appeal', word: 'Ban', blocks: 'A ban decision', verb: 'Review' },
    member_departure: { kind: 'other', word: 'Departure', blocks: "A member's departure", verb: 'Record' },
    clearance_review: { kind: 'vetting', word: 'Vetting', blocks: 'Their clearance', verb: 'Review' },
    clearance_grant: { kind: 'vetting', word: 'Vetting', blocks: 'Their clearance', verb: 'Review' },
});
/** A row owed on a case the viewer is recused from now (the server's `recused`): the Override, or why they cannot act. */
export const OWED_RECUSED_WORDS = Object.freeze({
    override: 'You are recused from it. Override your recusal to act on it.',
    cannot: 'You are recused from it, so you cannot act on it.',
});
const OWED_OTHER: OwedWords = { kind: 'other', word: 'Task', blocks: 'Work waiting on you', verb: 'Open' };

const caseKindOf = (kind: string): NeedsYouKind =>
    kind === 'application' ? 'recruitment' : (NEEDS_YOU_KINDS as readonly string[]).includes(kind) ? kind as NeedsYouKind : 'other';
const instant = (iso: string | null | undefined): number => {
    const t = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(t) ? t : 0;
};

export function owedItem(r: NeedsYouOwedRow, now: number): NeedsYouItem {
    const w = OWED[r.source] ?? OWED_OTHER;
    if (r.source === 'hr_transfer_stage' && r.transfer && r.sourceId) return transferItem(r, r.transfer, r.sourceId, w, now);
    if (r.source === 'hr_sponsor' && r.sponsor && r.sourceId) {
        const appliedTo = sponsorAppliedTo(r.sponsor);
        return {
            key: `owed:${r.id}`, kind: w.kind, word: w.word, subject: r.sponsor.applicant.name || r.sponsor.applicant.handle || 'An applicant',
            stage: appliedTo, blocks: w.blocks, at: instant(r.createdAt), age: ageWords(daysSince(r.createdAt, now)), overdue: false, verb: null,
            sponsor: { caseId: r.sourceId, view: r.sponsor, appliedTo, open: r.opensCase === true ? r.sourceId : null },
        };
    }
    if (r.source === 'clearance_grant' && r.clearanceGrant) {
        const g = r.clearanceGrant;
        return {
            key: `owed:${r.id}`, kind: w.kind, word: w.word, subject: g.member.name || 'A member',
            stage: g.level ? g.level.name : null, blocks: w.blocks, at: instant(r.createdAt), age: ageWords(daysSince(r.createdAt, now)), overdue: false,
            // The record stays a way in (Review); the Set is drawn on the row where the level is known.
            verb: opensNeedsYou(r.link) ? null : { kind: 'link', label: w.verb, link: r.link },
            clearance: { memberId: g.member.userId, facts: g },
        };
    }
    if (r.recused) {
        // Its case reads withheld to them for recusal, judged now: what holds them is never said. Override only where it lifts it.
        const handle = r.recused.override;
        return {
            key: `owed:${r.id}`, kind: w.kind, word: w.word, subject: r.title || w.blocks, stage: null,
            blocks: handle ? OWED_RECUSED_WORDS.override : OWED_RECUSED_WORDS.cannot,
            at: instant(r.createdAt), age: ageWords(daysSince(r.createdAt, now)), overdue: false,
            verb: handle ? { kind: 'override', label: 'Override', handle } : null,
            ...(handle ? {} : { recusedCannot: true as const }),
        };
    }
    return {
        key: `owed:${r.id}`, kind: w.kind, word: w.word, subject: r.title || w.blocks, stage: null, blocks: w.blocks,
        at: instant(r.createdAt), age: ageWords(daysSince(r.createdAt, now)), overdue: false,
        // A row whose link is this page itself (a sponsor's ask, a lead's transfer row the server sent no facts for) has no
        // verb: pressing it would only open Needs you again (hidden, never a control that goes nowhere).
        verb: opensNeedsYou(r.link) ? null : { kind: 'link', label: w.verb, link: r.link },
    };
}

/** A lead's transfer stage, answered on the row itself (Endorse transfer, Decline): the member, the move, the stage, the due date. */
function transferItem(r: NeedsYouOwedRow, f: TransferStageFacts, caseId: string, w: OwedWords, now: number): NeedsYouItem {
    const due = f.dueAt ? Date.parse(f.dueAt) : NaN;
    const overdue = Number.isFinite(due) && due < now;
    const dueDay = f.dueAt ? dayMonth(f.dueAt) : null;
    return {
        key: `owed:${r.id}`, kind: w.kind, word: w.word, subject: f.member.name || f.member.handle || 'A member',
        stage: TRANSFER_STAGE_WORDS[f.stage], blocks: w.blocks,
        at: instant(r.createdAt), age: overdue ? overdueWords(f.dueAt, now) : ageWords(daysSince(r.createdAt, now)), overdue,
        verb: null,
        transfer: {
            caseId, facts: f, stageWords: TRANSFER_STAGE_WORDS[f.stage],
            move: `${f.fromUnit ?? 'No unit'} → ${f.toUnit ?? 'A unit'}`,
            due: dueDay ? `Due ${dueDay}` : null,
            open: r.opensCase === true ? caseId : null,
        },
    };
}

/** "20:30" for a slot today, "21 Oct" for another day, in the viewer's zone. */
function slotWords(iso: string, now: number): string {
    const at = new Date(iso);
    const today = new Date(now);
    if (at.toDateString() === today.toDateString()) {
        return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
    }
    return at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

/**
 * An interview the viewer sits on. Its Conduct opens Recruitment › Interviews, so it is drawn only for a viewer who may open
 * that page (`canOpenInterviews`, from the sections the shell draws); a panellist who may not keeps the row, with no verb.
 */
export function interviewItem(r: PeopleInterviewRow | WithheldInterviewRow, now: number, canOpenInterviews = true): NeedsYouItem {
    const slot = r.scheduledAt ? instant(r.scheduledAt) : 0;
    if (r.withheld) {
        // Their own seat that recusal now refuses (the server sends no other withheld interview here): no candidate, no act.
        return {
            key: `interview:${r.handle}`, kind: 'recruitment', word: 'Interview', subject: 'An interview', stage: null,
            blocks: SEAT_RECUSED_WORDS, at: slot || Number.MAX_SAFE_INTEGER, age: r.scheduledAt ? slotWords(r.scheduledAt, now) : 'No slot',
            overdue: false, verb: null, seatRecused: true,
        };
    }
    return {
        key: `interview:${r.id}`, kind: 'recruitment', word: 'Interview', subject: r.candidateName || 'An applicant',
        stage: r.scheduledAt ? null : 'No slot yet', blocks: 'Their application',
        at: slot || Number.MAX_SAFE_INTEGER, age: r.scheduledAt ? slotWords(r.scheduledAt, now) : 'No slot',
        overdue: slot > 0 && slot < now,
        verb: canOpenInterviews ? { kind: 'interviews', label: 'Conduct' } : null,
    };
}

/** Whether a row holds work the viewer can do from Needs you: a verb, or a transfer stage, an ask or a grant answered on the row. */
export const actionable = (i: NeedsYouItem): boolean => i.verb !== null || i.transfer !== undefined || i.sponsor !== undefined || i.clearance !== undefined;

/**
 * An owned or unclaimed case. `claim`: the unclaimed band's verb, for a viewer who may claim and reads the case in full; a
 * Restricted case read as its row offers Give to a viewer who may give it (hr:manager, `canGive`: nobody short of full access
 * can take it), else Open, never Claim. A withheld case is keyed by its place in its band (`index`), never its id: the key is
 * drawn (`data-needs-you-row`), and a withheld case's id is the one a fine's ledger line names, so drawing it would tie the
 * case to its subject.
 */
export function caseItem(e: CaseRegisterEntry, now: number, band: 'owned' | 'unclaimed', canClaim: boolean, index = 0, canGive = false): NeedsYouItem {
    if (e.withheld) {
        const ageDays = daysSince(e.createdAt, now);
        return {
            key: `withheld:${band}:${index}`, kind: 'other', word: 'Case', subject: '', stage: null, blocks: null,
            at: instant(e.createdAt), age: ageWords(ageDays), overdue: false, verb: null,
            withheld: { reason: tierWord(e.sensitivity), ageDays },
        };
    }
    const verb: NeedsYouVerb | null = band === 'owned'
        ? { kind: 'case', label: 'Open', caseId: e.id }
        : e.level === 'full' ? (canClaim ? { kind: 'claim', label: 'Claim', caseId: e.id } : null)
        : canGive ? { kind: 'give', label: 'Give', caseId: e.id }
        : canClaim ? { kind: 'case', label: 'Open', caseId: e.id } : null;
    return {
        key: `case:${e.id}`, kind: caseKindOf(e.kind), word: caseKindWord(e.kind),
        subject: e.subject.name || e.subject.handle || 'Unnamed', stage: caseStageWords(e), blocks: caseBlocksWords(e.kind),
        at: instant(e.createdAt),
        age: e.overdue ? overdueWords(e.stageDueAt, now) : ageWords(daysSince(e.createdAt, now)),
        overdue: e.overdue, verb,
    };
}

const oldestFirst = (a: NeedsYouItem, b: NeedsYouItem): number => a.at - b.at || a.key.localeCompare(b.key);

export interface NeedsYouModel {
    yours: NeedsYouItem[];
    /** Null: not this viewer's band (the server sent none). */
    unclaimed: NeedsYouItem[] | null;
    /** A band stopped at its ceiling: its count is a floor. */
    yoursFloor: boolean;
    unclaimedFloor: boolean;
    /** A band's scan could not tell whether more follow ("Could not tell if there are more"). */
    yoursUnsure: boolean;
    unclaimedUnsure: boolean;
    overdue: number;
    /**
     * The rows of `yours` that wait on the viewer: every one but a seat recusal now refuses (`seatRecused`) and an owed row whose
     * case recusal now withholds with no Override to offer (`recusedCannot`): drawn so they know, but nothing of theirs moves
     * them. What the section's count and Home's "waiting" read; the band still lists every row.
     */
    waiting: number;
}

export function needsYouModel(read: NeedsYouRead, now: number, canClaim: boolean, canGive = false, canOpenInterviews = true): NeedsYouModel {
    const yours = [
        ...read.owed.rows.map((r) => owedItem(r, now)),
        ...read.interviews.rows.map((r) => interviewItem(r, now, canOpenInterviews)),
        ...(read.owned?.rows ?? []).map((r, i) => caseItem(r, now, 'owned', canClaim, i)),
    ].sort(oldestFirst);
    const unclaimed = read.unclaimed ? read.unclaimed.rows.map((r, i) => caseItem(r, now, 'unclaimed', canClaim, i, canGive)).sort(oldestFirst) : null;
    const saturated = (b: { meta: { saturated: boolean } | null; more: boolean; unsure?: boolean } | null) => !!b && (b.more || b.unsure === true || !!b.meta?.saturated);
    const unsure = (b: { unsure?: boolean } | null) => !!b && b.unsure === true;
    return {
        yours,
        unclaimed,
        yoursFloor: saturated(read.owed) || saturated(read.interviews) || saturated(read.owned),
        unclaimedFloor: saturated(read.unclaimed),
        yoursUnsure: unsure(read.owed) || unsure(read.interviews) || unsure(read.owned),
        unclaimedUnsure: unsure(read.unclaimed),
        overdue: yours.filter((i) => i.overdue).length,
        waiting: yours.filter((i) => !i.seatRecused && !i.recusedCannot).length,
    };
}

const grouped = (n: number): string => n.toLocaleString('en-GB');
export type NeedsYouFact = string | { readonly text: string; readonly tone: 'risk' };

/** The header's facts: yours, unclaimed, and what is overdue in red. */
export function needsYouFacts(m: NeedsYouModel): NeedsYouFact[] {
    const facts: NeedsYouFact[] = [`${grouped(m.yours.length)}${m.yoursFloor ? '+' : ''} yours`];
    if (m.unclaimed && m.unclaimed.length > 0) facts.push(`${grouped(m.unclaimed.length)}${m.unclaimedFloor ? '+' : ''} unclaimed`);
    if (m.overdue > 0) facts.push({ text: `${grouped(m.overdue)} overdue`, tone: 'risk' });
    return facts;
}

/** The kinds present across both bands, with their counts, in the quick row's order. */
export function kindCounts(m: NeedsYouModel): Array<{ kind: NeedsYouKind; count: number }> {
    const all = [...m.yours, ...(m.unclaimed ?? [])].filter((i) => !i.withheld);
    return NEEDS_YOU_KINDS.map((kind) => ({ kind, count: all.filter((i) => i.kind === kind).length })).filter((k) => k.count > 0);
}
