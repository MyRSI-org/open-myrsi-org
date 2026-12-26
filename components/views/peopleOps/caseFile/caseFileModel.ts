import { CASE_KINDS, CASE_LADDERS, COURT_LADDER_STAGE, ENTRY_LOCK_MINUTES, stageMovesOf, type CaseKind, type CaseTier } from '../../../../lib/peopleOps';
import { caseStageWords } from '../peopleOpsWords';
import { caseRefOf } from '../../../../lib/sanctions';
import { parseAddress } from '../../../../lib/addressable';
import {
    TRANSFER_GAINING_STATES, TRANSFER_LEAD_STAGES, TRANSFER_LOSING_STATES, TRANSFER_POST_STATES, isCaseHandle,
    type SponsorAskView, type TransferLeadStage, type TransferLeadView, type WithheldRecusal,
} from '../../../../lib/peopleOpsReads';
import { landWithheldRecusal } from '../withheldRecusal';
import { landSponsorAskView } from '../needsYouRead';

export { landSponsorAskView };
import { answerDataOf } from '../../../../services/rpcAnswer';
import {
    DECIDE_UNREADABLE, SPONSOR_NOT_CARRIED, type CaseTrackRead, type ClearanceCeiling, type DecideFactsRead, type SponsorNotCarried,
} from '../../../../lib/hireFollowUps';

/**
 * The case file, pure: the `people_case` answer landed through an allowlist (a field the server did not mean to send is
 * never drawn), the header line, the log's filter, each entry's title and mark, the response state the Due block reads, and
 * each kind's Decisions with the consequence said before the click. The screen draws what this hands it; the server decides
 * every act again.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const id = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);
const ids = (v: unknown): number[] | null => (Array.isArray(v) ? v.map(id).filter((x): x is number => x !== null) : null);
const kindOf = (v: unknown): CaseKind | null => ((CASE_KINDS as readonly unknown[]).includes(v) ? v as CaseKind : null);
const tierOf = (v: unknown): CaseTier => (v === 'sealed' ? 'sealed' : v === 'restricted' ? 'restricted' : 'routine');

export interface CaseEntryView {
    id: string;
    kind: string | null;
    internal: boolean;
    message: string;
    authorId: number | null;
    statementBy: number | null;
    named: number[] | null;
    /** `id` null: a link to a case this reader may not open; the entry is drawn in words, with nothing to open. */
    link: { source: string; id: string | null } | null;
    action: string | null;
    createdAt: string;
    editedAt: string | null;
}

export interface CaseFileView {
    id: string;
    kind: CaseKind;
    tier: CaseTier;
    subjectName: string;
    subjectHandle: string | null;
    subjectUserId: number | null;
    applicantUserId: number | null;
    complainantUserId: number | null;
    complainantWithheld: boolean;
    ownerId: number | null;
    ladderStage: string | null;
    courtFromStage: string | null;
    outcome: string | null;
    outcomeReason: string | null;
    outcomeShown: string | null;
    decidedAt: string | null;
    allegation: string | null;
    createdAt: string;
    stageDueAt: string | null;
    /** A transfer a court's judgment ordered (origin `judgment`): People Ops' decline's reason goes on the judgment's record. */
    byJudgment?: boolean;
    /** Who decided it (the full view only; absent elsewhere). */
    decidedBy?: number | null;
    /** When an application entered the stage it is on (the full view only; absent elsewhere). */
    stageEnteredAt?: string | null;
}

export interface AccessListView { userId: number; canWrite: boolean; addedBy: number | null; addedAt: string; addedReason: string | null; brokeGlass: boolean }
export interface RecusedView { userId: number; reasons: string[]; overridden: boolean }

export interface FullCaseRead {
    view: 'full';
    canWrite: boolean;
    file: CaseFileView;
    entries: CaseEntryView[];
    entriesNext: string | null;
    accessList: AccessListView[];
    recused: RecusedView[];
    recusedComplete: boolean;
    courtRef: string | null;
    appealId: number | null;
    /**
     * What the Decide box says about a joining applicant's onboarding (the org's probation length and checklist, the sponsor
     * they named and whether the accept carries them): only on an undecided application read by an hr:recruiter; else null.
     * 'unreadable' when the server could not read them (the box says so; the rest of the file stands).
     */
    decide: DecideFactsRead;
    /**
     * An accepted application's own open onboarding track's id (an hr:recruiter reader), for the outcome's probation day; null
     * where there is none or it is not theirs; 'unreadable' when the server could not read it.
     */
    trackId: CaseTrackRead;
    /**
     * An open transfer's stage this reader answers now as the live lead of its unit (the server's, the lead view's rule);
     * absent otherwise. The file offers them their own Endorse transfer and Decline there (transferLeadDecisions).
     */
    leadStage?: TransferLeadStage;
    /** The reader is the member this application's required sponsorship asks, and the ask is open: the file offers their answer. */
    sponsorAsk?: true;
}
export interface RowCaseRead {
    view: 'row';
    id: string;
    kind: CaseKind;
    tier: CaseTier;
    subjectName: string;
    ladderStage: string | null;
    ownerId: number | null;
    outcome: string | null;
    createdAt: string;
}
/**
 * A case read withheld: its tier and age, and the handle that names it for this viewer (never its id). `recusal` (who
 * hidden, why shown) only for the viewer the override would lift: the kind, the stage and why, never who; it is the offer.
 */
export interface WithheldCaseRead { view: 'withheld'; handle: string; tier: CaseTier; createdAt: string; recusal?: WithheldRecusal }
export interface SubjectCaseRead {
    view: 'subject';
    id: string;
    kind: CaseKind;
    ladderStage: string | null;
    outcome: string | null;
    outcomeShown: string | null;
    complainantWithheld: boolean;
    allegation: string | null;
    createdAt: string;
    stageDueAt: string | null;
    /** When the finding was recorded (the Dispute window runs 14 days from it); null while undecided. */
    decidedAt: string | null;
    /** Where their response stands (the server's, from the log): the form is offered only while it is asked. */
    response: ResponseView;
    entries: CaseEntryView[];
    entriesNext: string | null;
}
/**
 * An open transfer read by the live lead of either unit, short of full access: what they act on and nothing else
 * (TransferLeadView). No log, owner, tier, access list or reason anyone else gave.
 */
export interface LeadCaseRead { view: 'lead'; lead: TransferLeadView }
/**
 * An application read by the member its required sponsorship names while their ask is open, short of full access: the
 * applicant, the opening and their own answer, nothing else (SponsorAskView).
 */
export interface SponsorCaseRead { view: 'sponsor'; sponsor: SponsorAskView }
export type CaseRead = FullCaseRead | RowCaseRead | WithheldCaseRead | SubjectCaseRead | LeadCaseRead | SponsorCaseRead;

const oneOfWords = <T extends string>(words: readonly T[], v: unknown): T | null => ((words as readonly unknown[]).includes(v) ? v as T : null);

/** The lead view, landed through an allowlist (only its own keys, each checked); null for anything that is not one. */
export function landTransferLeadView(raw: unknown): TransferLeadView | null {
    if (!isObj(raw) || typeof raw.caseId !== 'string' || !isObj(raw.member) || !isObj(raw.stages)) return null;
    const userId = id(raw.member.userId);
    const losing = oneOfWords(TRANSFER_LOSING_STATES, raw.stages.losing);
    const gaining = oneOfWords(TRANSFER_GAINING_STATES, raw.stages.gaining);
    const peopleOps = oneOfWords(TRANSFER_POST_STATES, raw.stages.peopleOps);
    if (userId === null || !losing || !gaining || !peopleOps) return null;
    const answers: TransferLeadStage | null = oneOfWords(TRANSFER_LEAD_STAGES, raw.answers);
    return {
        caseId: raw.caseId,
        member: { userId, name: str(raw.member.name) ?? '', handle: str(raw.member.handle) },
        fromUnit: str(raw.fromUnit),
        toUnit: str(raw.toUnit),
        why: str(raw.why),
        stages: { losing, gaining, peopleOps },
        dueAt: str(raw.dueAt),
        losingComments: str(raw.losingComments),
        answers,
    };
}

function landEntry(raw: unknown): CaseEntryView | null {
    if (!isObj(raw) || typeof raw.id !== 'string' || typeof raw.createdAt !== 'string') return null;
    const link = isObj(raw.link) && typeof raw.link.source === 'string'
        ? { source: raw.link.source, id: typeof raw.link.id === 'string' ? raw.link.id : null } : null;
    return {
        id: raw.id, kind: str(raw.kind), internal: raw.internal !== false, message: str(raw.message) ?? '',
        authorId: id(raw.authorId), statementBy: id(raw.statementBy), named: ids(raw.named), link,
        action: str(raw.action), createdAt: raw.createdAt, editedAt: str(raw.editedAt),
    };
}
export const landEntries = (v: unknown): CaseEntryView[] => (Array.isArray(v) ? v.map(landEntry).filter((e): e is CaseEntryView => e !== null) : []);

const sponsorNotCarriedOf = (v: unknown): SponsorNotCarried | null => ((SPONSOR_NOT_CARRIED as readonly unknown[]).includes(v) ? v as SponsorNotCarried : null);

/** The clearance ceiling as sent: 'any', a whole level of 0 or more, or none (anything else offers no Clearance). */
const ceilingOf = (v: unknown): ClearanceCeiling => (v === 'any' ? 'any' : typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

/** The read's `decide` block (an undecided application, an hr:recruiter reader), landed through an allowlist; else null. */
export function landDecide(raw: unknown): DecideFactsRead {
    if (raw === DECIDE_UNREADABLE) return DECIDE_UNREADABLE;
    if (!isObj(raw) || typeof raw.opensTrack !== 'boolean') return null;
    const days = typeof raw.probationDays === 'number' && Number.isInteger(raw.probationDays) && raw.probationDays > 0 ? raw.probationDays : null;
    const checklist = Array.isArray(raw.checklist) ? raw.checklist.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
    const s = isObj(raw.sponsor) && id(raw.sponsor.userId) !== null ? raw.sponsor : null;
    return {
        opensTrack: raw.opensTrack,
        probationDays: raw.opensTrack ? days : null,
        checklist: raw.opensTrack ? checklist : [],
        sponsor: s ? {
            userId: id(s.userId) as number, name: str(s.name) ?? 'a member', carried: s.carried === true,
            notCarried: s.carried === true ? null : sponsorNotCarriedOf(s.notCarried),
        } : null,
        clearanceCeiling: raw.opensTrack ? ceilingOf(raw.clearanceCeiling) : null,
    };
}

/** `people_case?view=decide` (the Decide facts alone), landed. Throws when the answer is not one (the dialog says so, with Try again). */
export function landDecideOnly(data: unknown): DecideFactsRead {
    if (!isObj(data) || !('peopleCaseDecide' in data)) throw new Error('people_case decide unreadable');
    return landDecide(data.peopleCaseDecide);
}

/** The read's `trackId`: a track's id, 'unreadable', or none. */
const landTrackId = (v: unknown): CaseTrackRead => (v === DECIDE_UNREADABLE ? DECIDE_UNREADABLE : typeof v === 'string' && v !== '' ? v : null);

/** `people_case`, landed. Throws when the answer is not one (the page says it could not read, never a confident empty). */
export function landPeopleCase(data: unknown): CaseRead {
    const a = isObj(data) ? data.peopleCase : null;
    if (!isObj(a)) throw new Error('people_case unreadable');
    if (a.view === 'full' && isObj(a.caseFile)) {
        const f = a.caseFile;
        const kind = kindOf(f.kind);
        if (typeof f.id !== 'string' || !kind || typeof f.createdAt !== 'string') throw new Error('people_case unreadable');
        const leadStage = kind === 'transfer' ? oneOfWords(TRANSFER_LEAD_STAGES, a.leadStage) : null;
        return {
            view: 'full',
            canWrite: a.canWrite === true,
            file: {
                id: f.id, kind, tier: tierOf(f.sensitivity), subjectName: str(f.subjectName) ?? '', subjectHandle: str(f.subjectHandle),
                subjectUserId: id(f.subjectUserId), applicantUserId: id(f.applicantUserId), complainantUserId: id(f.complainantUserId),
                complainantWithheld: f.complainantWithheld === true, ownerId: id(f.ownerId), ladderStage: str(f.ladderStage),
                courtFromStage: str(f.courtFromStage), outcome: str(f.outcome), outcomeReason: str(f.outcomeReason),
                outcomeShown: str(f.outcomeShown), decidedAt: str(f.decidedAt), allegation: str(f.allegation), createdAt: f.createdAt,
                stageDueAt: str(f.stageDueAt), decidedBy: id(f.decidedBy), stageEnteredAt: str(f.stageEnteredAt), ...(kind === 'transfer' && f.origin === 'judgment' ? { byJudgment: true } : {}),
            },
            entries: landEntries(a.entries),
            entriesNext: str(a.entriesNext),
            accessList: Array.isArray(a.accessList) ? a.accessList.flatMap((r) => (isObj(r) && id(r.userId) !== null
                ? [{ userId: id(r.userId) as number, canWrite: r.canWrite === true, addedBy: id(r.addedBy), addedAt: str(r.addedAt) ?? '', addedReason: str(r.addedReason), brokeGlass: r.brokeGlass === true }]
                : [])) : [],
            recused: Array.isArray(a.recused) ? a.recused.flatMap((r) => (isObj(r) && id(r.userId) !== null
                ? [{ userId: id(r.userId) as number, reasons: Array.isArray(r.reasons) ? r.reasons.filter((x): x is string => typeof x === 'string') : [], overridden: r.overridden === true }]
                : [])) : [],
            recusedComplete: a.recusedComplete === true,
            courtRef: str(a.courtRef),
            appealId: id(a.appealId),
            decide: kind === 'application' ? landDecide(a.decide) : null,
            trackId: kind === 'application' ? landTrackId(a.trackId) : null,
            ...(leadStage ? { leadStage } : {}),
            ...(kind === 'application' && a.sponsorAsk === true ? { sponsorAsk: true as const } : {}),
        };
    }
    if (a.view === 'row' && isObj(a.caseRow)) {
        const r = a.caseRow;
        const kind = kindOf(r.kind);
        if (typeof r.id !== 'string' || !kind || typeof r.createdAt !== 'string') throw new Error('people_case unreadable');
        const subject = isObj(r.subject) ? r.subject : {};
        return {
            view: 'row', id: r.id, kind, tier: tierOf(r.tier), subjectName: str(subject.name) ?? '', ladderStage: str(r.ladderStage),
            ownerId: id(r.ownerId), outcome: str(r.outcome), createdAt: r.createdAt,
        };
    }
    if (a.view === 'withheld' && isObj(a.caseRow)) {
        const r = a.caseRow;
        if (!isCaseHandle(r.handle) || typeof r.createdAt !== 'string') throw new Error('people_case unreadable');
        const recusal = landWithheldRecusal(r.recusal);
        return { view: 'withheld', handle: r.handle, tier: tierOf(r.sensitivity), createdAt: r.createdAt, ...(recusal ? { recusal } : {}) };
    }
    if (a.view === 'subject' && isObj(a.caseFile)) {
        const f = a.caseFile;
        const kind = kindOf(f.kind);
        if (typeof f.id !== 'string' || !kind || typeof f.createdAt !== 'string') throw new Error('people_case unreadable');
        return {
            view: 'subject', id: f.id, kind, ladderStage: str(f.ladderStage), outcome: str(f.outcome), outcomeShown: str(f.outcomeShown),
            complainantWithheld: f.complainantWithheld === true, allegation: str(f.allegation), createdAt: f.createdAt,
            stageDueAt: str(f.stageDueAt), decidedAt: str(f.decidedAt),
            response: a.responseState === 'asked' || a.responseState === 'answered' || a.responseState === 'proceeded' ? a.responseState : 'none',
            entries: landEntries(a.entries), entriesNext: str(a.entriesNext),
        };
    }
    if (a.view === 'lead') {
        const lead = landTransferLeadView(a.lead);
        if (!lead) throw new Error('people_case unreadable');
        return { view: 'lead', lead };
    }
    if (a.view === 'sponsor') {
        const sponsor = landSponsorAskView(a.sponsor);
        if (!sponsor) throw new Error('people_case unreadable');
        return { view: 'sponsor', sponsor };
    }
    throw new Error('people_case unreadable');
}

/** One entry's words: the writer's bound (lib/db/hrCases.ts ENTRY_MESSAGE_MAX, held equal by tests/caseFileUi). */
export const ENTRY_MESSAGE_MAX = 4000;

/** The case's short reference ("C-1A2B3C4D"), the one the fine's ledger line carries. */
export const caseRef = (caseId: string): string => caseRefOf(caseId);

/** The case's own id as the read names it, or null for a withheld read (which carries a handle, never the id). */
export const readCaseId = (read: CaseRead): string | null =>
    read.view === 'full' ? read.file.id : read.view === 'withheld' ? null : read.view === 'lead' ? read.lead.caseId
        : read.view === 'sponsor' ? read.sponsor.caseId : read.id;

/** Undecided: no outcome, or referred to command. */
/**
 * Whether the withheld file offers this viewer an act: break glass, or the override (GlassControls draws exactly these two
 * on a withheld file). The register opens a withheld row's file, by its handle, only then (hide, never grey).
 */
export const withheldFileOffersAct = (can: (permission: string) => boolean): boolean =>
    can('hr:case:break_glass') || can('hr:case:override_recusal');

/** The override's name, on the withheld file's button and the register row's (its dialog's title too). */
export const OVERRIDE_RECUSAL_LABEL = 'Override your recusal';

/** The case id an act answered (its handler's answer, inside the dispatcher's reply), when it named one. */
export const answeredCaseId = (answer: unknown): string | null => {
    const id = (answerDataOf(answer) as { caseId?: unknown } | undefined)?.caseId;
    return typeof id === 'string' && id !== '' ? id : null;
};

export const isOpenCase = (outcome: string | null): boolean => outcome === null || outcome === 'referred_command';
/**
 * A held application is undecided too (outcome on_hold exists only on an application): its file stays open to its caseworker,
 * who may resume it. isOpenCase stays the narrower word (the subject's own view, the court's reads).
 */
export const isUndecided = (outcome: string | null): boolean => isOpenCase(outcome) || outcome === 'on_hold';
export const isWithCourt = (f: { ladderStage: string | null; outcome: string | null }): boolean => f.outcome === null && f.ladderStage === COURT_LADDER_STAGE;

const DAY_MS = 86_400_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
/** "03 Sep" (1i's form; the locale's "Sept" is not it). */
export const shortDate = (iso: string): string => {
    const d = new Date(iso);
    return Number.isFinite(d.getTime()) ? `${String(d.getUTCDate()).padStart(2, '0')} ${MONTHS[d.getUTCMonth()]}` : '';
};
/** The case's day ("Day 11": the day it opened is Day 1), the header's and the row view's one count. */
export const dayOf = (iso: string, now: number): number => {
    const at = Date.parse(iso);
    return Number.isFinite(at) ? Math.max(1, Math.floor((now - at) / DAY_MS) + 1) : 1;
};

/** The header line's facts: "C-1A2B3C4D · Opened 03 Sep · Day 11", and the court's line while it has the case. */
export function headerFacts(f: { id: string; createdAt: string; ladderStage: string | null; outcome: string | null }, now: number, courtRef: string | null): string[] {
    const facts = [caseRef(f.id), `Opened ${shortDate(f.createdAt)}`, `Day ${dayOf(f.createdAt, now)}`];
    if (isWithCourt(f)) facts.push(courtRef ? `With the court · case ${courtRef}` : 'With the court');
    return facts;
}

/** What the tier says beside the header: "Sealed · 3 people" (Routine says no count: any caseworker opens it). */
export function tierLine(tier: CaseTier, people: number): string {
    if (tier === 'routine') return 'Routine';
    return `${tier === 'sealed' ? 'Sealed' : 'Restricted'} · ${people === 1 ? '1 person' : `${people} people`}`;
}

/** The ladder for the StepRail (an application has none: the recruitment funnel is its board's). The court's rung shows only while it has the case. */
export function ladderOf(kind: CaseKind, ladderStage: string | null): string[] {
    if (kind === 'application') return [];
    const rungs = [...CASE_LADDERS[kind]];
    return kind === 'conduct' && ladderStage !== COURT_LADDER_STAGE ? rungs.filter((r) => r !== COURT_LADDER_STAGE) : rungs;
}

export const LOG_FILTERS = [
    { value: 'all', label: 'Everything' },
    { value: 'shown', label: 'Shown to the subject' },
    { value: 'internal', label: 'Internal only' },
] as const;
export type LogFilter = typeof LOG_FILTERS[number]['value'];
export const filterEntries = (entries: readonly CaseEntryView[], f: LogFilter): CaseEntryView[] =>
    entries.filter((e) => (f === 'all' ? true : f === 'internal' ? e.internal : !e.internal));

/** An entry is the record once its 15 minutes are up (the server's lock, 028's trigger); only its author edits before. */
export function entryEditable(e: CaseEntryView, selfId: number | null, now: number): boolean {
    if (selfId === null || e.authorId !== selfId) return false;
    if (e.kind !== 'note' && e.kind !== 'statement' && e.kind !== 'link') return false;
    const at = Date.parse(e.createdAt);
    return Number.isFinite(at) && now - at < ENTRY_LOCK_MINUTES * 60_000;
}

export const LINK_SOURCE_WORDS: Readonly<Record<string, string>> = Object.freeze({
    operation: 'Operation', intel_report: 'Intelligence record', intel_subject: 'Intelligence subject', hr_case: 'Case',
    government_case: 'Court case', judgment: 'Judgment',
});

/** A link pasted into the composer: an app address naming an operation, a subject or a case; null for anything else. */
export function linkFromPaste(raw: string): { source: 'operation' | 'intel_subject' | 'hr_case'; id: string } | null {
    const t = raw.trim();
    const q = t.indexOf('?');
    if (q < 0) return null;
    const entity = parseAddress(t.slice(q)).entity;
    if (!entity) return null;
    if (entity.kind === 'operation') return { source: 'operation', id: entity.id };
    if (entity.kind === 'subject') return { source: 'intel_subject', id: entity.id };
    if (entity.kind === 'case') return { source: 'hr_case', id: entity.id };
    return null;
}

/** Where the response the case asked for stands, read off the log (newest first): none, asked, answered or proceeded. */
export type ResponseView = 'none' | 'asked' | 'answered' | 'proceeded';
export function responseOf(entries: readonly CaseEntryView[]): ResponseView {
    for (const e of entries) {
        if (e.action === 'response') return 'answered';
        if (e.action === 'proceed_without') return 'proceeded';
        if (e.action === 'response_asked') return 'asked';
    }
    return 'none';
}

/** The Due block's headline: "Subject's response · 4 days overdue", or the day it is due. */
export function dueWords(dueIso: string | null, now: number): { text: string; overdue: boolean } {
    const due = dueIso ? Date.parse(dueIso) : NaN;
    if (!Number.isFinite(due)) return { text: "Subject's response · asked", overdue: false };
    if (now > due) {
        const days = Math.max(1, Math.floor((now - due) / DAY_MS));
        return { text: `Subject's response · ${days === 1 ? '1 day' : `${days} days`} overdue`, overdue: true };
    }
    return { text: `Subject's response · due ${shortDate(dueIso as string)}`, overdue: false };
}

/** The subject's own due line over their form: "Respond by 03 Sep", or "Your response is 4 days overdue"; null with no date. */
export function respondByWords(dueIso: string | null, now: number): { text: string; overdue: boolean } | null {
    const due = dueIso ? Date.parse(dueIso) : NaN;
    if (!Number.isFinite(due)) return null;
    if (now > due) {
        const days = Math.max(1, Math.floor((now - due) / DAY_MS));
        return { text: `Your response is ${days === 1 ? '1 day' : `${days} days`} overdue`, overdue: true };
    }
    return { text: `Respond by ${shortDate(dueIso as string)}`, overdue: false };
}

/** Each recusal reason as 1h says it. */
export const RECUSAL_WORDS: Readonly<Record<string, string>> = Object.freeze({
    subject: 'Is the subject.',
    complainant: 'Is the complainant.',
    statement_author: 'Gave a statement on the case.',
    named: 'Is named in a statement.',
    commands_subject: "In the subject's chain of command: they lead the subject's unit or one above it.",
    commanded_by_subject: "The subject is in their chain of command.",
    appealed_decider: 'Placed the ban this appeal is against.',
    extra: 'Recused for a reason the court gave.',
});

/**
 * People Ops' Decline the move, as it is sent (lib/db/transfers.ts tellDeclined): the member and each unit's live lead but the
 * decider get a generic notice, never the reason; the reason stays on the case.
 */
export const TRANSFER_DECLINE_CONSEQUENCE = 'They stay where they are. The member and the leads are told it was declined, not why.';
/**
 * A court's transfer (origin `judgment`), declined by People Ops (hr:answer_transfer_for_lead, at a stage or the post): People
 * Ops' reason also refuses the judgment's sanction row, and the judgment's record shows it and who refused to whoever reads the
 * judgment. People Ops reads the case's origin; a unit lead never does, and a lead's decline refuses the row in generic words
 * (lib/db/transfers.ts TRANSFER_DECLINED_BY_UNIT).
 */
export const TRANSFER_DECLINE_CONSEQUENCE_JUDGMENT =
    "They stay where they are. The judgment's record shows your reason and your name to everyone who can read it. The member and the leads are told it was declined.";
/** The words Decline the move says over this transfer. */
export const transferDeclineConsequence = (file: Pick<CaseFileView, 'byJudgment'>): string =>
    (file.byJudgment ? TRANSFER_DECLINE_CONSEQUENCE_JUDGMENT : TRANSFER_DECLINE_CONSEQUENCE);

/** An outcome as the decided header says it. */
export const OUTCOME_WORDS: Readonly<Record<string, string>> = Object.freeze({
    accepted: 'Accepted', declined: 'Declined', withdrawn: 'Withdrawn', on_hold: 'On hold', closed: 'Closed',
    referred_command: 'Referred to command', upheld: 'Upheld', not_upheld: 'Not upheld', upheld_no_sanction: 'Upheld, no sanction',
    granted: 'Granted', refused: 'Refused', deferred: 'Deferred', posted: 'Posted', appeal_upheld: 'Appeal upheld',
    appeal_declined: 'Appeal declined', referred_court: 'Decided by judgment',
});

// ── Decisions ───────────────────

export type DecisionKey =
    | 'finding' | 'refer_command' | 'close'
    | 'stage_next' | 'stage_back'
    | 'vetting_grant' | 'vetting_refuse'
    | 'appeal_uphold' | 'appeal_decline' | 'appeal_refer'
    | 'transfer_approve' | 'transfer_decline' | 'transfer_post'
    | 'transfer_lead_endorse' | 'transfer_lead_decline'
    | 'application_resume' | 'application_decline' | 'application_accept' | 'application_next' | 'application_schedule';

export interface Decision { key: DecisionKey; label: string; consequence: string; tone: 'primary' | 'default' | 'risk' }

export interface DecisionInput {
    kind: CaseKind;
    outcome: string | null;
    ladderStage: string | null;
    canWrite: boolean;
    /** The viewer holds this permission (through the ladder). */
    can: (permission: string) => boolean;
    /**
     * An application: where the org's pipeline puts it (the stage after, and whether it is the last), as its page read it;
     * null while that read is not in (then only the acts that need no stage are offered: Resume, Decline).
     */
    application?: { next: { id: string; name: string; stageType?: string } | null; final: boolean; nextFinal?: boolean } | null;
    /** The v15 schedule-interview dialog can open for this application (the page holds the application it needs). */
    canSchedule?: boolean;
    /**
     * A transfer: which acts the server's stage allows. The read carries no stage of the request, only the case's rung, so
     * the log decides where it can be certain: Post the move is offered once the gaining answer is on the log, or when the log is
     * not all loaded and the case is past the losing stage (the answer may have paged out); the stage answer is offered while
     * that is not known to be over. Neither is offered once a lead's line on the log is a decline (the post moves a member only
     * over two approvals): Decline the move then finishes that decline. Unset: the answer only.
     */
    transfer?: { post: boolean; answer: boolean };
    /**
     * A transfer whose open stage this viewer answers as the live lead of its unit (the read's `leadStage`): they are offered
     * their own Endorse transfer and Decline there, whatever they may write on the case, in place of People Ops' answer.
     */
    leadStage?: TransferLeadStage | null;
}

/** The lead's own answer to their stage, as both case files send it (hr:answer_transfer_stage, the stage shown: its compare-and-set). */
export const TRANSFER_LEAD_ACTION = 'hr:answer_transfer_stage';
export const transferLeadAnswer = (caseId: string, stage: TransferLeadStage, answer: 'approved' | 'declined', words: string): Record<string, unknown> => {
    const said = words.trim();
    return { caseId, stage, answer, ...(said ? { reason: said } : {}) };
};

/**
 * A live lead's two acts on their own open stage (the lead view's, and the full file's for a lead who reads the case in full),
 * each saying what it does before the click. At the losing stage Endorse transfer asks for the Comments the joining unit's
 * lead reads (required, as the server requires them); at the joining stage it is one press. Decline asks for a reason.
 */
export function transferLeadDecisions(stage: TransferLeadStage): Decision[] {
    return [
        {
            key: 'transfer_lead_endorse', label: 'Endorse transfer', tone: 'primary',
            consequence: stage === 'losing' ? "Add your comments for the lead of the unit they're joining, then endorse." : 'Endorses the move for your unit. People Ops posts it next.',
        },
        { key: 'transfer_lead_decline', label: 'Decline', tone: 'risk', consequence: 'Ends the transfer. You give a reason.' },
    ];
}

/**
 * What the rail offers, per kind, on the writers that exist and the permission each needs (hidden, never greyed): a
 * decided case and one the court has offer none; a case the viewer reads but may not act on offers none. A conduct case
 * referred to command offers its command holder the Close its owed "Decide" asks for: the writer takes it from them on
 * that case alone (lib/db/hrCases.ts closeCase); the finding stays the caseworkers'.
 */
/**
 * A caseworker moves a vetting case one stage on or back, and a conduct case between Reported and Statement taken
 * (hr:move_case_stage); a case referred to command stays where it is. Each names the stage it goes to.
 */
export function stageMoveDecisions(d: Pick<DecisionInput, 'kind' | 'outcome' | 'ladderStage'>): Decision[] {
    if (d.outcome !== null) return [];
    const { next, previous } = stageMovesOf(d.kind, d.ladderStage);
    const words = (stage: string) => caseStageWords({ kind: d.kind, ladderStage: stage, outcome: null });
    const out: Decision[] = [];
    if (next) out.push({ key: 'stage_next', label: `Move to ${words(next)}`, tone: 'default', consequence: 'Moves the case on a stage, on the log with your name.' });
    if (previous) out.push({ key: 'stage_back', label: `Back to ${words(previous)}`, tone: 'default', consequence: 'Takes the case back a stage, on the log with your name.' });
    return out;
}

/**
 * The forward act's words when the next stage is a conversation. The file keys on them: Schedule is not offered beside it, the
 * move it makes opens the booking form, and its card's icon is the calendar's.
 */
export const INVITE_WORDS = 'Invite to interview';
/** The forward act is the invitation to interview (its words are `INVITE_WORDS`). */
export const invitesToInterview = (d: Pick<Decision, 'key' | 'label'>): boolean => d.key === 'application_next' && d.label === INVITE_WORDS;
/**
 * An application's forward act, named by what the next stage is: a conversation is an invitation to interview (the booking
 * form follows where it can open), the last stage is where it is decided, and any other stage is a move to it by name.
 */
function forwardAct(next: { name: string; stageType?: string }, nextFinal: boolean, canSchedule: boolean): Decision {
    if (nextFinal) return { key: 'application_next', label: 'Ready to decide', tone: 'primary', consequence: `Moves it to ${next.name}, where you accept or decline.` };
    if (next.stageType === 'conversation') {
        return {
            key: 'application_next', label: INVITE_WORDS, tone: 'primary',
            consequence: canSchedule ? `Moves them to ${next.name} and opens the booking form.` : `Moves them to ${next.name}, where the interview is booked and held.`,
        };
    }
    return { key: 'application_next', label: `Move to ${next.name}`, tone: 'primary', consequence: 'Moves the application on a stage, on the log with your name.' };
}

export function decisionsFor(d: DecisionInput): Decision[] {
    // A transfer's live lead answers their own open stage: hr:answer_transfer_stage checks the lead itself, so it needs no
    // write on the case. People Ops' answer over a lead is never offered to the lead; Close stays a writer's.
    if (d.kind === 'transfer' && d.outcome === null && d.leadStage) {
        const close: Decision[] = d.canWrite && d.can('hr:recruiter')
            ? [{ key: 'close', label: 'Close', tone: 'default', consequence: 'Needs a reason. The request is cancelled.' }] : [];
        return [...transferLeadDecisions(d.leadStage), ...close];
    }
    if (!isUndecided(d.outcome) || !d.canWrite) return [];
    const caseworker = d.can('hr:recruiter');
    switch (d.kind) {
        case 'conduct': {
            const command = d.outcome === 'referred_command' && d.can('hr:case:break_glass');
            if (d.ladderStage === COURT_LADDER_STAGE || (!caseworker && !command)) return [];
            const out: Decision[] = [];
            if (caseworker) {
                out.push({
                    key: 'finding', label: 'Record a finding', tone: 'primary',
                    consequence: d.can('hr:manager')
                        ? 'Upheld or not, with reasons. An upheld finding writes to their conduct record; sanctions are chosen with it.'
                        : 'Upheld or not, with reasons. An upheld finding writes to their conduct record.',
                });
                out.push(...stageMoveDecisions(d));
            }
            if (caseworker && d.outcome !== 'referred_command') {
                out.push({ key: 'refer_command', label: 'Refer to command', tone: 'default', consequence: "Beyond People Ops' authority: hands the file to those who hold the command permission." });
            }
            out.push({
                key: 'close', label: 'Close, no further action', tone: caseworker ? 'default' : 'primary',
                consequence: caseworker ? 'Needs a reason. Nothing is written to their record.' : "Command's decision on the referral. Needs a reason. Nothing is written to their record.",
            });
            return out;
        }
        case 'vetting':
            if (!caseworker) return [];
            return [
                {
                    key: 'vetting_grant', label: 'Grant the clearance', tone: 'primary',
                    consequence: d.can('admin:user:manage_clearance')
                        ? 'Their clearance is written now, at the level you choose.'
                        : "You don't write clearances: the grant is recorded and the clearance is owed to those who do.",
                },
                { key: 'vetting_refuse', label: 'Refuse', tone: 'risk', consequence: 'Needs a reason. Their clearance stays as it is.' },
                ...stageMoveDecisions(d),
                // Closed with no decision either way (hr:close_case; a member's own request is told it was decided).
                { key: 'close', label: 'Close, no further action', tone: 'default', consequence: 'Needs a reason. Their clearance stays as it is, and they may ask again.' },
            ];
        case 'ban_appeal':
            if (d.can('admin:user:ban')) {
                return [
                    { key: 'appeal_uphold', label: 'Uphold the appeal', tone: 'primary', consequence: 'The ban is lifted now, and they may come back.' },
                    { key: 'appeal_decline', label: 'Decline', tone: 'risk', consequence: 'Needs the reason their ban notice will show. The ban stands.' },
                ];
            }
            if (caseworker && d.ladderStage === 'submitted' && d.outcome === null) {
                return [{ key: 'appeal_refer', label: 'Review and refer', tone: 'primary', consequence: 'Your review goes on the file as an internal note, and the appeal goes to those who decide bans.' }];
            }
            return [];
        case 'transfer': {
            const out: Decision[] = [];
            if (d.can('hr:manager') && d.outcome === null) {
                // Both leads answered: only the post, or a decline, is left (the server answers a stage there with "waiting on People Ops").
                const may = d.transfer ?? { post: false, answer: true };
                if (may.answer) out.push({ key: 'transfer_approve', label: 'Endorse transfer', tone: 'primary', consequence: "Approves it for the unit it's waiting on. Say why if their lead hasn't answered." });
                if (may.post) out.push({ key: 'transfer_post', label: 'Post the move', tone: 'primary', consequence: 'Moves them to the new unit now, once the stages are answered.' });
                out.push({ key: 'transfer_decline', label: 'Decline the move', tone: 'risk', consequence: 'Needs a reason. They stay where they are.' });
            }
            if (caseworker) out.push({ key: 'close', label: 'Close', tone: 'default', consequence: 'Needs a reason. The request is cancelled.' });
            return out;
        }
        case 'application': {
            if (!caseworker) return [];
            const out: Decision[] = [];
            // The Recruitment row's own acts, on the application's own file: Resume (hr:resume) while held, else Accept at the
            // last stage or Move to the next one, and Decline always (hr:decline_application; its dialog says what follows).
            // With command, the Recruitment writers refuse each as decided, so none is offered.
            const card = d.outcome === 'referred_command' ? null : d.application;
            let invites = false;
            if (d.outcome === 'on_hold') out.push({ key: 'application_resume', label: 'Resume', tone: 'primary', consequence: 'Takes the application off hold, back on its stage.' });
            else if (card?.final) out.push({ key: 'application_accept', label: 'Accept', tone: 'primary', consequence: 'They join as a member and the application closes as accepted.' });
            else if (card?.next) {
                const forward = forwardAct(card.next, card.nextFinal === true, d.canSchedule === true);
                invites = invitesToInterview(forward);
                out.push(forward);
            }
            // Decline, Accept and a move send the stage the decider saw: not offered while the card's stage is unread.
            if (card) out.push({ key: 'application_decline', label: 'Decline', tone: 'risk', consequence: 'The application closes. The reason stays with staff; they read only the line you choose.' });
            // One act books the interview: before a conversation, the invitation moves it and opens the booking form, so
            // Schedule is not offered beside it (scheduling lives with the interviews' list).
            if (d.canSchedule && !invites) out.push({ key: 'application_schedule', label: 'Schedule an interview', tone: 'default', consequence: 'Opens the interview form for this applicant.' });
            return out;
        }
        default:
            return [];
    }
}
