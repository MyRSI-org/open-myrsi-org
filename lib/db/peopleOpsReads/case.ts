// `people_case?id=`: one case, as caseAccess opens it (lib/db/caseAccess.ts readCaseAccess, the writers' own read). ONE
// answer, null (the handler's single 404 in words), for a case that is missing, another org's, or one the viewer may not see.
// A reader in full gets the file, its log (newest first, paged) and who is on it; a Restricted reader the register row; a
// withheld reader its place and age (CASE_WITHHELD_SELECT, nothing else read) and a handle sealed for them in place of the id
// (lib/caseHandle.ts; the handler opens one in `id=` before this runs). The subject reads their own view once their response
// is asked: the allegation and the entries shown to them, never an internal entry and never the access list; while the
// complainant's name is withheld nothing names them. vetting_data never leaves here (it stays on hr:get_application_data). An
// undecided application read in full by a reader holding hr:recruiter (the accept's own permission) also carries the Decide
// box's facts (`decide`, readDecideFacts): whether the accept opens a track, the org's probation length and checklist labels,
// the named sponsor with whether the accept carries them (lib/db/acceptCarry.ts, the accept's own rule), and how high the
// reader may place their clearance (the grant clamp's own rule, lib/db/clearanceGrant.ts; only for a holder of
// admin:user:manage_clearance); every other reader and every other case gets `decide: null`. An accepted application read in
// full by the same reader carries its own open onboarding track's id (`trackId`, the open tracks' reader's gate), so the
// outcome reads that one track and scans none. Both are read with the log's first page only (an older page answers null), and
// a failure to read either answers 'unreadable' (the box or the outcome says it could not read them) rather than failing the
// whole file. readPeopleCaseDecide is the Decide facts alone (Recruitment's Accept dialog): the same access and the same gate,
// no log, no access list, no rail; anyone who does not read the case in full gets the ONE null. The lead view: an OPEN
// transfer named by its id, read by the LIVE lead of the unit the member leaves or the unit they join (./transferAnswer.ts
// readTransferLeadView, transfers.ts's one live-lead rule), answers `lead` to anyone caseAccess reads short of full (row,
// withheld for recusal in either scope, or none): only what the lead acts on. Recusal never caps it, and it is no caseAccess
// level: it grants no read elsewhere and no write but hr:answer_transfer_stage's own. A reader in full keeps the full file,
// which carries `leadStage` (the same rule) when they are the live lead of the open stage, so the file offers them their own
// answer; a decided transfer, a withheld row's handle and everyone else answer as before. The sponsor view: an application
// named by its id, read by the member its required sponsorship names while their ask is open (./sponsorAsk.ts,
// answerSponsorship's own rule), answers `sponsor` to anyone caseAccess reads short of full: the applicant, the opening, and
// nothing else. A reader in full whom the ask names keeps the file, which carries `sponsorAsk` so it offers their own answer.

import { supabase, isGovernmentEnabled } from '../common.js';
import { log as serverLog } from '../../log.js';
import { listMetaOf } from '../../listMeta.js';
import type { ListMeta } from '../../../types.js';
import {
    CASE_AUTH_SELECT, CASE_WITHHELD_SELECT, readCaseAccess, subjectCaseColumns, subjectCaseEntry, withheldRecusalOf, type CaseActor, type CaseAuthRow,
    type CaseEntryRow,
} from '../caseAccess.js';
import { readCaseAccessMany } from './access.js';
import type { CaseNamedBy } from '../../caseHandle.js';
import { memberName, readResponseState, type ResponseState } from '../hrCases.js';
import { caseRecusalOf, readCaseRecusalContext, type CaseRecusalSource } from '../recusal.js';
import { usersHoldingPermission } from '../permissionHolders.js';
import { caseRef } from '../../justice.js';
import { COURT_LADDER_STAGE, PEOPLE_OPS_CASEWORK_PERMISSION } from '../../peopleOps.js';
import { permissionSatisfied } from '../../permissionImplications.js';
import { probationDaysOf, sponsorCarryOf } from '../acceptCarry.js';
import { readChecklist } from './onboarding.js';
import {
    ACCEPT_PLACEMENT_PERMISSIONS, DECIDE_UNREADABLE, type CaseDecideFacts, type CaseTrackRead, type DecideFactsRead,
} from '../../hireFollowUps.js';
import { clearanceGrantCeiling } from '../clearanceGrant.js';
import type { RecusalCode } from '../../recusal.js';
import {
    createdCursorOf, isPeopleUuid, type CaseListRow, type CreatedCursor, type SponsorAskView, type TransferLeadStage, type TransferLeadView, type WithheldCaseRow,
} from '../../peopleOpsReads.js';
import { readTransferLeadStage, readTransferLeadView } from './transferAnswer.js';
import { readSponsorView, sponsorAskOpen } from './sponsorAsk.js';
import {
    CASE_LIST_SELECT, isId, oneOf, plainUuid, quotedInstant, readCaseNames, requireOrg, rowsOf, toCaseListRow, toWithheldRow, viewerOf,
    type CaseListSource,
} from './common.js';

/** The file's columns: the case and its content. Never vetting_data, never the applicant's Discord id. */
export const CASE_FILE_SELECT = 'id, kind, sensitivity, internal, applicant_name, rsi_handle, subject_user_id, linked_user_id, '
    + 'complainant_user_id, complainant_withheld, assigned_recruiter_id, ladder_stage, stage_id, court_from_stage, outcome, '
    + 'outcome_reason, outcome_shown, decided_by, decided_at, source, origin, origin_id, claimed_at, stage_entered_at, '
    + 'stage_due_at, vacancy_id, sponsor_user_id, sponsorship, reapply_after, match_met, match_total, ban_id, notes, '
    + 'created_at, updated_at';
/** The subject's own view of the case's columns (then subjectCaseColumns): no owner, no tier, no decider, no reasons. */
export const SUBJECT_CASE_SELECT = 'id, kind, ladder_stage, stage_id, outcome, outcome_shown, complainant_user_id, '
    + 'complainant_withheld, notes, created_at, stage_due_at, decided_at';
/** A log entry in full. */
export const CASE_ENTRY_SELECT = 'id, entry_kind, internal, message, user_id, statement_by_user_id, named_user_ids, '
    + 'link_source, link_id, action_type, created_at, edited_at';
/** A log entry as the subject's projection reads it (lib/db/caseAccess.ts CaseEntryRow, and nothing else). */
export const SUBJECT_ENTRY_SELECT = 'id, entry_kind, internal, message, user_id, statement_by_user_id, named_user_ids, created_at';
/**
 * The Decide facts' columns alone (readPeopleCaseDecide): what readsDecide and readDecideFacts read, each one of
 * CASE_FILE_SELECT's (tests/acceptStartsProbation.test.ts holds the two together), so either read decides alike.
 */
export const CASE_DECIDE_SELECT = 'id, kind, outcome, internal, linked_user_id, sponsor_user_id, sponsorship';
/** Who is on the case (open rows). */
export const CASE_ACCESS_LIST_SELECT = 'user_id, can_write, added_by, added_at, added_reason';

/** A page of the log, newest first. */
export const CASE_LOG_PAGE = 100;
/** The access list's ceiling (one case's list is a handful; past it the read refuses rather than cut). */
export const CASE_ACCESS_LIST_MAX = 200;
/** How many of the case's possible readers the computed-out list weighs (past it the list says it is not whole). */
export const CASE_RECUSED_CANDIDATES_MAX = 200;

export interface CaseFile {
    id: string;
    kind: string;
    sensitivity: string;
    internal: boolean;
    subjectName: string;
    subjectHandle: string | null;
    subjectUserId: number | null;
    applicantUserId: number | null;
    complainantUserId: number | null;
    complainantWithheld: boolean;
    ownerId: number | null;
    ladderStage: string | null;
    stageId: string | null;
    courtFromStage: string | null;
    outcome: string | null;
    outcomeReason: string | null;
    outcomeShown: string | null;
    decidedBy: number | null;
    decidedAt: string | null;
    source: string | null;
    origin: string | null;
    originId: string | null;
    claimedAt: string | null;
    stageEnteredAt: string | null;
    stageDueAt: string | null;
    vacancyId: string | null;
    sponsorUserId: number | null;
    sponsorship: string | null;
    reapplyAfter: string | null;
    matchMet: number | null;
    matchTotal: number | null;
    banId: number | null;
    allegation: string | null;
    createdAt: string;
    updatedAt: string | null;
}

export interface CaseEntry {
    id: string;
    kind: string | null;
    internal: boolean;
    message: string;
    authorId: number | null;
    statementBy: number | null;
    named: number[] | null;
    /** `id` null: a link to a case this reader may not open (the entry stays, in words; projectCaseLinks). */
    link: { source: string; id: string | null } | null;
    action: string | null;
    createdAt: string;
    editedAt: string | null;
}

export interface CaseAccessListRow {
    userId: number;
    canWrite: boolean;
    addedBy: number | null;
    addedAt: string;
    addedReason: string | null;
    /** They opened the case by break glass, which stays on it (hr:remove_from_access refuses them). */
    brokeGlass: boolean;
}

export interface SubjectCaseFile {
    id: string;
    kind: string;
    ladderStage: string | null;
    stageId: string | null;
    outcome: string | null;
    outcomeShown: string | null;
    complainantUserId: number | null;
    complainantWithheld: boolean;
    allegation: string | null;
    createdAt: string;
    stageDueAt: string | null;
    decidedAt: string | null;
}

export interface SubjectCaseEntry {
    id: string;
    kind: string | null;
    message: string;
    authorId: number | null;
    statementBy: number | null;
    named: number[] | null;
    createdAt: string;
}

/** One member the recusal rules computed out of the case (1h), with each reason's code; whether they overrode it. */
export interface CaseRecusedRow {
    userId: number;
    reasons: RecusalCode[];
    overridden: boolean;
}

/** What the file's rail reads beside the case: who was computed out, the court's reference, an appeal's id. */
export interface CaseFileExtras {
    recused: CaseRecusedRow[];
    /** False when there were more possible readers than the list weighs (it says so, never a confident whole). */
    recusedComplete: boolean;
    /** The court's case reference ("2026-04") while the court has the case, else null. */
    courtRef: string | null;
    /** A ban appeal's own id (ban:decide_appeal names it), else null. */
    appealId: number | null;
    /**
     * The accept's Decide box: on an undecided application (no outcome, or on hold) for a reader holding hr:recruiter only,
     * with the log's first page; else null. 'unreadable' when they could not be read (the rest of the file stands). Never a
     * ticked item, a track, a member's probation dates or another applicant.
     */
    decide: DecideFactsRead;
    /**
     * An accepted application's own open onboarding track's id, for a reader holding hr:recruiter (the open tracks' reader,
     * `people_onboarding`), with the log's first page; else null. 'unreadable' when it could not be read (the file stands).
     */
    trackId: CaseTrackRead;
    /**
     * An open transfer's stage this reader answers now as the live lead of its unit (readTransferLeadStage, the lead view's
     * one rule), with the log's first page; absent otherwise. The file offers that lead their own Endorse transfer and Decline
     * (hr:answer_transfer_stage) in place of People Ops' answer over a lead.
     */
    leadStage?: TransferLeadStage;
    /**
     * The reader is the member this application's required sponsorship names, and their ask is open (./sponsorAsk.ts
     * sponsorAskOpen, hr:answer_sponsorship's own rule), with the log's first page; absent otherwise. The file offers their own
     * Accept and Decline.
     */
    sponsorAsk?: true;
}

export type PeopleCaseAnswer =
    | ({ view: 'full'; canWrite: boolean; caseFile: CaseFile; entries: CaseEntry[]; entriesMeta: ListMeta; entriesNext: string | null; accessList: CaseAccessListRow[] } & CaseFileExtras)
    | { view: 'row'; caseRow: CaseListRow }
    | { view: 'withheld'; caseRow: WithheldCaseRow }
    /** An open transfer for the live lead of either unit, read short of full (TransferLeadView: what they act on, nothing else). */
    | { view: 'lead'; lead: TransferLeadView }
    /** An application for the member its sponsorship asks, while the ask is open, read short of full (SponsorAskView, nothing else). */
    | { view: 'sponsor'; sponsor: SponsorAskView }
    | {
        view: 'subject'; caseFile: SubjectCaseFile;
        /** Where their response stands (never 'none': the view opens with the ask), so the file offers the form only while asked. */
        responseState: Exclude<ResponseState, 'none'>;
        entries: SubjectCaseEntry[]; entriesMeta: ListMeta; entriesNext: string | null;
    };

type Raw = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (isId(v) ? v : null);
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null);

function toCaseFile(r: Raw): CaseFile {
    return {
        id: String(r.id),
        kind: String(r.kind),
        sensitivity: String(r.sensitivity),
        internal: r.internal === true,
        subjectName: str(r.applicant_name) ?? '',
        subjectHandle: str(r.rsi_handle) || null,
        subjectUserId: num(r.subject_user_id),
        applicantUserId: num(r.linked_user_id),
        complainantUserId: num(r.complainant_user_id),
        complainantWithheld: r.complainant_withheld === true,
        ownerId: num(r.assigned_recruiter_id),
        ladderStage: str(r.ladder_stage),
        stageId: str(r.stage_id),
        courtFromStage: str(r.court_from_stage),
        outcome: str(r.outcome),
        outcomeReason: str(r.outcome_reason),
        outcomeShown: str(r.outcome_shown),
        decidedBy: num(r.decided_by),
        decidedAt: str(r.decided_at),
        source: str(r.source),
        origin: str(r.origin),
        originId: str(r.origin_id),
        claimedAt: str(r.claimed_at),
        stageEnteredAt: str(r.stage_entered_at),
        stageDueAt: str(r.stage_due_at),
        vacancyId: str(r.vacancy_id),
        sponsorUserId: num(r.sponsor_user_id),
        sponsorship: str(r.sponsorship),
        reapplyAfter: str(r.reapply_after),
        matchMet: int(r.match_met),
        matchTotal: int(r.match_total),
        banId: num(r.ban_id),
        allegation: str(r.notes),
        createdAt: String(r.created_at),
        updatedAt: str(r.updated_at),
    };
}

const toEntry = (r: Raw): CaseEntry => ({
    id: String(r.id),
    kind: str(r.entry_kind),
    internal: r.internal !== false,
    message: str(r.message) ?? '',
    authorId: num(r.user_id),
    statementBy: num(r.statement_by_user_id),
    named: Array.isArray(r.named_user_ids) ? (r.named_user_ids as unknown[]).filter(isId) : null,
    link: typeof r.link_source === 'string' && typeof r.link_id === 'string' ? { source: r.link_source, id: r.link_id } : null,
    action: str(r.action_type),
    createdAt: String(r.created_at),
    editedAt: str(r.edited_at),
});

/**
 * A log entry's link to another case, as this reader may know it: the linked case's id only where they read that case at
 * row level or more (caseAccess, one bulk read over the page's linked cases: lib/db/peopleOpsReads/access.ts, the
 * register's own). Anywhere less (withheld, none, missing, another org's, not a case id) the entry stays, in words, and its
 * link keeps its source with no id: a handle is not sealed in its place, so a log line never opens a withheld file. Strict:
 * a failed read throws, so no id leaves on a read that could not tell.
 */
async function projectCaseLinks(organizationId: string, actor: CaseActor, entries: CaseEntry[]): Promise<CaseEntry[]> {
    const linkedId = (e: CaseEntry): string | null => (e.link?.source === 'hr_case' && isPeopleUuid(e.link.id) ? e.link.id.toLowerCase() : null);
    if (!entries.some((e) => e.link?.source === 'hr_case')) return entries;
    const ids = [...new Set(entries.map(linkedId).filter((id): id is string => id !== null))];
    const linked = ids.length === 0 ? [] : rowsOf<CaseAuthRow>(await supabase.from('hr_applications').select(CASE_AUTH_SELECT)
        .eq('organization_id', organizationId).in('id', ids).order('id', { ascending: true }).limit(ids.length), 'the linked cases');
    const access = await readCaseAccessMany(organizationId, actor, linked);
    return entries.map((e): CaseEntry => {
        if (e.link?.source !== 'hr_case') return e;
        const id = linkedId(e);
        const level = id ? access.get(id)?.level ?? 'none' : 'none';
        return { ...e, link: { source: 'hr_case', id: id && (level === 'full' || level === 'row') ? id : null } };
    });
}

/** One page of the case's log, newest first, strictly older than `before`. `subjectOnly`: the entries shown to the subject. */
async function readLogPage(organizationId: string, caseId: string, before: CreatedCursor | null, subjectOnly: boolean): Promise<{ rows: Raw[]; next: string | null }> {
    let q = supabase.from('hr_application_logs')
        .select(subjectOnly ? SUBJECT_ENTRY_SELECT : CASE_ENTRY_SELECT)
        .eq('organization_id', organizationId)
        .eq('application_id', caseId);
    // The subject never reads an internal entry: left out in SQL (an entry with no word on it is internal, 028's default).
    if (subjectOnly) q = q.eq('internal', false);
    if (before) {
        const t = quotedInstant(before.at);
        const id = plainUuid(before.id);
        q = q.or(`created_at.lt.${t},and(created_at.eq.${t},id.lt.${id})`);
    }
    const rows = rowsOf<Raw>(await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(CASE_LOG_PAGE + 1), 'the case log');
    const page = rows.slice(0, CASE_LOG_PAGE);
    const last = page[page.length - 1];
    return { rows: page, next: rows.length > CASE_LOG_PAGE && last ? createdCursorOf({ createdAt: String(last.created_at), id: String(last.id) }) : null };
}

/**
 * What the case says it is about. `notes` where a writer stored it there (an application's words, a member's own clearance
 * ask, a ban appeal); else the words of the line it opened with (`action_type` opened, written with the case: a conduct
 * case's allegation, a staff vetting or transfer's reason), which no writer copies to `notes`. Read only for one who reads
 * that line on their log: the reader in full every line, the subject only a shown one (`shownOnly`, never an internal line).
 * The reader in full's page holds the opening line when the log fits on it; only a longer log reads it on its own. Strict.
 */
async function allegationInFull(organizationId: string, caseId: string, notes: unknown, page: { rows: Raw[]; next: string | null }): Promise<string | null> {
    const stored = storedNotes(notes);
    if (stored !== null) return stored;
    const onPage = page.rows.filter((r) => r.action_type === CASE_OPENED_ACTION);
    if (onPage.length > 0) return str(onPage[onPage.length - 1].message) || null;
    return page.next === null ? null : readOpeningLine(organizationId, caseId, false);
}
const storedNotes = (notes: unknown): string | null => {
    const s = str(notes);
    return s !== null && s.trim() !== '' ? s : null;
};
/** The opening line's words, oldest first; `shownOnly`: only a line shown to the subject (never an internal one). Strict. */
async function readOpeningLine(organizationId: string, caseId: string, shownOnly: boolean): Promise<string | null> {
    let q = supabase.from('hr_application_logs').select('message')
        .eq('organization_id', organizationId)
        .eq('application_id', caseId)
        .eq('action_type', CASE_OPENED_ACTION);
    if (shownOnly) q = q.eq('internal', false);
    const rows = rowsOf<Raw>(await q.order('created_at', { ascending: true }).order('id', { ascending: true }).limit(1), 'the opening line');
    return str(rows[0]?.message) || null;
}
/** The opening line's action (hrCases.ts CASE_LINE.opened; vetting.ts and transfers.ts write the same). */
const CASE_OPENED_ACTION = 'opened';

/** The open access list. Strict; a list past its ceiling refuses rather than cut. */
async function readAccessList(organizationId: string, caseId: string): Promise<CaseAccessListRow[]> {
    const rows = rowsOf<Raw>(await supabase.from('hr_case_access')
        .select(CASE_ACCESS_LIST_SELECT)
        .eq('organization_id', organizationId)
        .eq('case_id', caseId)
        .is('removed_at', null)
        .order('added_at', { ascending: true })
        .limit(CASE_ACCESS_LIST_MAX + 1), 'the case\'s access list');
    if (rows.length > CASE_ACCESS_LIST_MAX) throw new Error('readPeopleCase: the access list is past its ceiling');
    const listed = rows.filter((r) => isId(r.user_id));
    // Who on the list broke glass (their row stays: the case file offers no Remove on it).
    const glass = listed.length === 0 ? [] : rowsOf<Raw>(await supabase.from('hr_case_glass')
        .select('actor_id')
        .eq('organization_id', organizationId)
        .eq('case_id', caseId)
        .in('actor_id', listed.map((r) => r.user_id as number))
        .limit(CASE_ACCESS_LIST_MAX + 1), "the case's break-glass openers");
    const broke = new Set(glass.map((g) => g.actor_id));
    return listed.map((r) => ({
        userId: r.user_id as number,
        canWrite: r.can_write === true,
        addedBy: num(r.added_by),
        addedAt: String(r.added_at),
        addedReason: str(r.added_reason),
        brokeGlass: broke.has(r.user_id),
    }));
}

/**
 * Who the recusal rules compute out of the case (1h): its parties and every member who could otherwise read it (the
 * caseworkers; on an appeal the ban readers too) with a reason, each with whether their override stands. Strict; a
 * holder list past its ceiling (or one that could not be read whole) marks the list not whole.
 */
async function readComputedOut(organizationId: string, file: Raw): Promise<{ recused: CaseRecusedRow[]; complete: boolean }> {
    const source: CaseRecusalSource = {
        id: String(file.id), kind: String(file.kind), subject_user_id: num(file.subject_user_id), linked_user_id: num(file.linked_user_id),
        complainant_user_id: num(file.complainant_user_id), ban_id: num(file.ban_id),
    };
    // The caseworkers (hr:recruiter, PEOPLE_OPS_CASEWORK_PERMISSION) and, on an appeal, the ban readers (admin:user:ban,
    // BAN_APPEAL_PERMISSION): each named as its literal, the permission sinks' rule (tests/notifyPermissionLiterals.test.ts).
    const none = Promise.resolve({ ids: [] as number[], saturated: false });
    const [ctx, ...holders] = await Promise.all([
        readCaseRecusalContext(organizationId, source),
        usersHoldingPermission(organizationId, 'hr:recruiter', { cap: CASE_RECUSED_CANDIDATES_MAX }),
        source.kind === 'ban_appeal' ? usersHoldingPermission(organizationId, 'admin:user:ban', { cap: CASE_RECUSED_CANDIDATES_MAX }) : none,
    ]);
    const parties = [source.subject_user_id ?? source.linked_user_id, source.complainant_user_id].filter(isId);
    const candidates = [...new Set([...parties, ...holders.flatMap((h) => h.ids)])];
    const reasons = await caseRecusalOf(organizationId, ctx, candidates);
    const out = candidates.filter((id) => (reasons.get(id) ?? []).length > 0);
    const overrides = out.length === 0 ? [] : rowsOf<{ user_id: number }>(await supabase.from('hr_case_overrides')
        .select('user_id').eq('organization_id', organizationId).eq('case_id', source.id).in('user_id', out)
        .limit(CASE_RECUSED_CANDIDATES_MAX), 'the case overrides');
    const overrode = new Set(overrides.map((r) => r.user_id));
    return {
        recused: out.map((userId) => ({ userId, reasons: (reasons.get(userId) ?? []).map((r) => r.code), overridden: overrode.has(userId) })),
        complete: holders.every((h) => !h.saturated),
    };
}

/**
 * The court's reference for a case it has (its newest court case on this People Ops case), or null. Government off, or its switch
 * unreadable, names no court record (the rule a judgment named outside Government follows, judgmentRefs.ts). Strict.
 */
async function readCourtRef(organizationId: string, caseId: string): Promise<string | null> {
    if ((await isGovernmentEnabled(organizationId)) !== true) return null;
    const row = oneOf<{ ref_year: number; ref_seq: number }>(await supabase.from('government_cases').select('ref_year, ref_seq')
        .eq('organization_id', organizationId).eq('hr_case_id', caseId)
        .order('ref_year', { ascending: false }).order('ref_seq', { ascending: false }).limit(1).maybeSingle(), 'the court case');
    return row ? caseRef(row.ref_year, row.ref_seq) : null;
}

/** A ban appeal's own id, read by its case. Strict. */
async function readAppealIdOf(organizationId: string, caseId: string): Promise<number | null> {
    const row = oneOf<{ id: number }>(await supabase.from('organization_ban_appeals').select('id')
        .eq('organization_id', organizationId).eq('case_id', caseId).limit(1).maybeSingle(), 'the appeal');
    return row && isId(row.id) ? row.id : null;
}

/**
 * The Decide box's facts for an undecided application (readPeopleCase gates who and which). An internal move opens no track
 * and carries no sponsor: nothing more is read. A joining applicant: the org's probation length and live checklist (the
 * accept's and the Onboarding page's own readers) when the accept opens a track (they have an account), and the sponsor named
 * on the application, their name and whether the accept carries them. Strict.
 */
async function readDecideFacts(organizationId: string, actor: CaseActor, file: Raw): Promise<CaseDecideFacts> {
    if (file.internal === true) return { opensTrack: false, probationDays: null, checklist: [], sponsor: null, clearanceCeiling: null };
    const memberId = num(file.linked_user_id);
    const opensTrack = memberId !== null;
    // The clearance is placed only on a joining member with an account, by a holder of its permission (judgePlacement).
    const placesClearance = opensTrack && permissionSatisfied(actor.permissions, ACCEPT_PLACEMENT_PERMISSIONS.clearance);
    const [probationDays, checklist, carry, clearanceCeiling] = await Promise.all([
        opensTrack ? probationDaysOf(organizationId) : Promise.resolve(null),
        opensTrack ? readChecklist(organizationId) : Promise.resolve([]),
        sponsorCarryOf(organizationId, { sponsorUserId: file.sponsor_user_id, sponsorship: file.sponsorship }, memberId),
        placesClearance ? clearanceGrantCeiling(organizationId, actor.userId) : Promise.resolve(null),
    ]);
    const sponsor = carry
        ? { userId: carry.sponsorUserId, name: await memberName(organizationId, carry.sponsorUserId), carried: carry.carried, notCarried: carry.notCarried }
        : null;
    return { opensTrack, probationDays, checklist: checklist.map((item) => item.label), sponsor, clearanceCeiling };
}

/** The facts, or 'unreadable' when they could not be read: the box's failure, never the file's (logged, the code only). */
const decideFactsOrUnreadable = (organizationId: string, actor: CaseActor, file: Raw): Promise<DecideFactsRead> =>
    readDecideFacts(organizationId, actor, file).catch((err: unknown) => {
        serverLog.warn('readPeopleCase: the Decide facts could not be read', { organizationId, caseId: String(file.id), code: (err as { code?: unknown } | null)?.code ?? null });
        return DECIDE_UNREADABLE;
    });

/** The Decide box is the accept's: an undecided application, read by a holder of the accept's permission. */
const readsDecide = (actor: CaseActor, file: Raw): boolean =>
    file.kind === 'application' && (file.outcome === null || file.outcome === 'on_hold')
    && permissionSatisfied(actor.permissions, PEOPLE_OPS_CASEWORK_PERMISSION);

/**
 * The accepted application's own track: a joining member's (an account), for a reader of the open tracks (`people_onboarding`'s
 * gate, hr:recruiter; the outcome's "Open their onboarding" is theirs).
 */
const readsTrackId = (actor: CaseActor, file: Raw): boolean =>
    file.kind === 'application' && file.outcome === 'accepted' && num(file.linked_user_id) !== null
    && permissionSatisfied(actor.permissions, PEOPLE_OPS_CASEWORK_PERMISSION);

/**
 * The case's own OPEN onboarding track (no verdict yet: the tracks `people_onboarding` reads), its id or null; 'unreadable'
 * when the read failed (logged, the code only). 028 holds one track per case.
 */
async function readOpenTrackIdOf(organizationId: string, caseId: string): Promise<CaseTrackRead> {
    const { data, error } = await supabase.from('hr_onboarding_tracks').select('id')
        .eq('organization_id', organizationId).eq('case_id', caseId).is('verdict', null)
        .order('accepted_at', { ascending: false }).order('id', { ascending: false }).limit(1);
    if (error) {
        serverLog.warn('readPeopleCase: the onboarding track could not be read', { organizationId, caseId, code: error.code ?? null });
        return DECIDE_UNREADABLE;
    }
    const row = (data as Array<{ id?: unknown }> | null)?.[0];
    return typeof row?.id === 'string' ? row.id : null;
}

/**
 * The Decide facts alone (Recruitment's Accept dialog, `people_case?view=decide`): the case as caseAccess opens it, and only a
 * reader in full is answered (`decide` as the full read carries it: the same gate, readsDecide); anyone else is the ONE null.
 * No log, no access list, no rail: the file's own columns that decide it (CASE_DECIDE_SELECT) and the facts. Strict but for
 * the facts ('unreadable', as in the full read).
 */
export async function readPeopleCaseDecide(organizationId: string, actor: CaseActor, caseId: string): Promise<{ decide: DecideFactsRead } | null> {
    requireOrg('readPeopleCaseDecide', organizationId);
    const read = await readCaseAccess(organizationId, caseId, actor);
    if (!read || read.access.level !== 'full') return null;
    const file = oneOf<Raw>(await supabase.from('hr_applications').select(CASE_DECIDE_SELECT)
        .eq('organization_id', organizationId).eq('id', read.caseRow.id).maybeSingle(), 'the case');
    if (!file) return null;
    return { decide: readsDecide(actor, file) ? await decideFactsOrUnreadable(organizationId, actor, file) : null };
}

/**
 * The case as this viewer may read it, or null (ONE 404: missing, another org's, or none). `before` pages the log.
 * `by`: how the viewer named it. The withheld view answers only a handle they were given (lib/caseHandle.ts); a case they
 * read withheld, named by its raw id, is the same null, so an id held from elsewhere (a fine's ledger line) learns neither
 * that it is a case nor its tier and age, which would pick out its withheld row in the register.
 * Strict: any read that fails throws, but for the Decide facts and the track's id ('unreadable', the box's or the outcome's alone).
 */
export async function readPeopleCase(
    organizationId: string,
    actor: CaseActor,
    caseId: string,
    before: CreatedCursor | null = null,
    nowMs: number = Date.now(),
    by: CaseNamedBy = 'id',
): Promise<PeopleCaseAnswer | null> {
    requireOrg('readPeopleCase', organizationId);
    const read = await readCaseAccess(organizationId, caseId, actor);
    if (!read) return null;
    const { access, caseRow } = read;

    if (access.level === 'full') {
        const [fileRaw, log, accessList] = await Promise.all([
            supabase.from('hr_applications').select(CASE_FILE_SELECT).eq('organization_id', organizationId).eq('id', caseRow.id).maybeSingle(),
            readLogPage(organizationId, caseRow.id, before, false),
            readAccessList(organizationId, caseRow.id),
        ]);
        const file = oneOf<Raw>(fileRaw, 'the case');
        if (!file) return null;
        const entries = await projectCaseLinks(organizationId, actor, log.rows.map(toEntry));
        const [allegation, out, courtRef, appealId, decide, trackId, leadStage] = await Promise.all([
            // With the first page (an older page's caseFile is the same file's): the reader in full reads every line.
            before === null ? allegationInFull(organizationId, caseRow.id, file.notes, log) : Promise.resolve(str(file.notes)),
            readComputedOut(organizationId, file),
            file.ladder_stage === COURT_LADDER_STAGE ? readCourtRef(organizationId, caseRow.id) : Promise.resolve(null),
            file.kind === 'ban_appeal' ? readAppealIdOf(organizationId, caseRow.id) : Promise.resolve(null),
            // With the first page only (an older page is the same file's log); a failure is the box's, never the file's.
            readsDecide(actor, file) && before === null ? decideFactsOrUnreadable(organizationId, actor, file) : Promise.resolve(null),
            readsTrackId(actor, file) && before === null ? readOpenTrackIdOf(organizationId, caseRow.id) : Promise.resolve(null),
            // A live lead of an open transfer's unit who reads it in full answers their own stage here (strict, as the file).
            file.kind === 'transfer' && file.outcome === null && before === null
                ? readTransferLeadStage(organizationId, actor.userId, caseRow.id, read.viewer) : Promise.resolve(null),
        ]);
        // The sponsor this application's ask names reads it in full: the file offers their answer (the case's own columns).
        const sponsorAsk = before === null && sponsorAskOpen(file, actor.userId, read.viewer);
        return {
            view: 'full', canWrite: access.canWrite, caseFile: { ...toCaseFile(file), allegation },
            entries, entriesMeta: listMetaOf(entries, CASE_LOG_PAGE, (e) => e.createdAt), entriesNext: log.next, accessList,
            recused: out.recused, recusedComplete: out.complete, courtRef, appealId, decide, trackId, ...(leadStage ? { leadStage } : {}),
            ...(sponsorAsk ? { sponsorAsk: true as const } : {}),
        };
    }
    // The lead view: an open transfer, by its id, for the live lead of either unit, over any access short of full (recusal
    // never caps it). Read only for an open transfer; null leaves the answer below as it was.
    if (by === 'id' && caseRow.kind === 'transfer' && caseRow.outcome === null) {
        const lead = await readTransferLeadView(organizationId, actor.userId, caseRow.id, read.viewer);
        if (lead) return { view: 'lead', lead };
    }
    // The sponsor view: an undecided or held application, by its id, for the member its sponsorship asks while the ask is open
    // (recusal never caps it). Read only for such an application; null leaves the answer below as it was.
    if (by === 'id' && caseRow.kind === 'application' && (caseRow.outcome === null || caseRow.outcome === 'on_hold')) {
        const sponsor = await readSponsorView(organizationId, actor.userId, caseRow.id, read.viewer);
        if (sponsor) return { view: 'sponsor', sponsor };
    }
    if (access.level === 'row') {
        const row = oneOf<CaseListSource>(await supabase.from('hr_applications').select(CASE_LIST_SELECT)
            .eq('organization_id', organizationId).eq('id', caseRow.id).maybeSingle(), 'the case');
        if (!row) return null;
        const names = await readCaseNames(organizationId, [row.id]);
        return { view: 'row', caseRow: toCaseListRow(row, access, names.get(row.id), nowMs) };
    }
    if (access.level === 'withheld') {
        if (by !== 'handle') return null;
        const row = oneOf<{ id: string; sensitivity: string; created_at: string }>(await supabase.from('hr_applications')
            .select(CASE_WITHHELD_SELECT).eq('organization_id', organizationId).eq('id', caseRow.id).maybeSingle(), 'the case');
        // Its place and age, and a handle sealed for this viewer: never the id, even when the viewer asked by it. For the
        // one viewer the override would lift (readCaseAccess's recusedWhy), the kind, the stage and why, above Override.
        const recusal = read.recusedWhy ? withheldRecusalOf(caseRow, read.recusedWhy) : undefined;
        return row ? { view: 'withheld', caseRow: toWithheldRow(row, viewerOf(organizationId, actor), recusal) } : null;
    }

    // None. The subject reads their own view once their response is asked; an applicant reads theirs elsewhere
    // (hr:my_application); everyone else is the one 404.
    if (access.why !== 'subject' || caseRow.subject_user_id !== actor.userId) return null;
    const responseState = await readResponseState(organizationId, caseRow.id);
    if (responseState === 'none') return null;
    const [ownRaw, log, opening] = await Promise.all([
        supabase.from('hr_applications').select(SUBJECT_CASE_SELECT).eq('organization_id', organizationId).eq('id', caseRow.id).maybeSingle(),
        readLogPage(organizationId, caseRow.id, before, true),
        // The opening line where it is shown to them (the words already on their log, never an internal line): their page
        // carries no action (SUBJECT_ENTRY_SELECT), so it is read on its own, beside the first page only (an older page's
        // caseFile is the same file's, as the reader in full's).
        before === null ? readOpeningLine(organizationId, caseRow.id, true) : Promise.resolve(null),
    ]);
    const own = oneOf<Raw & { complainant_user_id: number | null; complainant_withheld: boolean }>(ownRaw, 'the case');
    if (!own) return null;
    const cols = subjectCaseColumns(own);
    const allegation = storedNotes(cols.notes) ?? opening;
    const entries: SubjectCaseEntry[] = [];
    for (const r of log.rows) {
        const e = subjectCaseEntry(r as unknown as CaseEntryRow, own);
        if (!e) continue;
        entries.push({
            id: String(e.id), kind: e.entry_kind ?? null, message: e.message ?? '', authorId: num(e.user_id),
            statementBy: num(e.statement_by_user_id), named: e.named_user_ids ? e.named_user_ids.filter(isId) : null,
            createdAt: String(e.created_at),
        });
    }
    return {
        view: 'subject',
        caseFile: {
            id: String(cols.id),
            kind: String(cols.kind),
            ladderStage: str(cols.ladder_stage),
            stageId: str(cols.stage_id),
            outcome: str(cols.outcome),
            outcomeShown: str(cols.outcome_shown),
            complainantUserId: num(cols.complainant_user_id),
            complainantWithheld: cols.complainant_withheld === true,
            allegation,
            createdAt: String(cols.created_at),
            stageDueAt: str(cols.stage_due_at),
            decidedAt: str(cols.decided_at),
        },
        responseState,
        entries,
        entriesMeta: listMetaOf(entries, CASE_LOG_PAGE, (e) => e.createdAt),
        entriesNext: log.next,
    };
}
