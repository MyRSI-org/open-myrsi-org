// What a unit lead answers a transfer stage on. people_needs_you's owed band carries it on the lead's OWN open
// `hr_transfer_stage` rows only (the band reads user_id = them, in their org, in SQL); this reader then re-checks, now, that
// the viewer is the LIVE lead of the unit whose stage the transfer stands at (units.leader_id read now, transfers.ts
// isLiveLead: not the member, not left, not a Client). A lead replaced since the row was raised, the other unit's lead while
// it is not their stage, a decided case, a stage waiting on People Ops, another org's case: no facts (the row stays, with
// nothing to act on). People Ops' own leadless-stage rows open the case file, where hr:answer_transfer_for_lead answers them,
// and carry nothing here. The member's reason is the shown statement they opened their own request with (transfers.ts
// openTransfer; action `opened`, kind `statement`, not internal, theirs), the words the Request sheet says both leads see.
// The origin is read for that alone and never sent: a lead learns nothing of where a transfer came from (a court's transfer
// from a hearing its accused closed is named to nobody outside it), and a lead's decline of a sanction's transfer refuses its
// row in generic words (transfers.ts TRANSFER_DECLINED_BY_UNIT), so the row's one hint, People Ops sees your reason, holds
// for every origin. The losing unit's lead's comments go to the gaining stage's live lead alone: read only for those cases,
// after the live-lead check, and sent only where that lead endorsed it themself (`losing_answer` approved, `losing_by_hr`
// false): never People Ops' reason over a lead, a proposer's own stage (origin `lead`, answered at opening with no comments),
// a decline's reason, or the losing stage's facts. The lead view is the same reader over one case for the live lead of EITHER
// unit while it is open: the same member, unit names, reason and comments rules (readMemberReasons, readLosingComments,
// shared below, never a second copy), with each stage's state and the stage the viewer answers now. A lead who reads the case
// in full keeps the full file, and readTransferLeadStage (the same live-lead rule, readAsLead) tells that file which stage is
// theirs to answer. Strict (a failed read throws, as every band does); explicit columns; ids only from the viewer's own rows.

import { supabase } from '../common.js';
import { isCaseId, readMemberStanding } from '../caseAccess.js';
import { declinedStageOf, isLiveLead, stageOf } from '../transfers.js';
import type { TransferLeadStage, TransferLeadView, TransferStageFacts } from '../../peopleOpsReads.js';
import { isId, requireOrg, rowsOf } from './common.js';

const CASE_SELECT = 'id, kind, outcome, origin, stage_due_at, applicant_name, rsi_handle';
const REQUEST_SELECT = 'case_id, user_id, current_unit_id, target_unit_id, losing_answer, gaining_answer';
const UNIT_SELECT = 'id, name, leader_id';
const STATEMENT_SELECT = 'application_id, message, statement_by_user_id';
/** The losing stage's answer, its words and its voice: read for the gaining stage's live lead only. */
const LOSING_SELECT = 'case_id, losing_answer, losing_reason, losing_by_hr';

interface CaseRow { id: string; kind: string; outcome: string | null; origin: string | null; stage_due_at: string | null; applicant_name: string | null; rsi_handle: string | null }
interface RequestRow {
    case_id: string; user_id: number | null; current_unit_id: number | null; target_unit_id: number | null;
    losing_answer: string | null; gaining_answer: string | null;
}
interface UnitRow { id: number; name: string | null; leader_id: number | null }
interface StatementRow { application_id: string; message: string | null; statement_by_user_id: number | null }
interface LosingRow { case_id: string; losing_answer: string | null; losing_reason: string | null; losing_by_hr: boolean | null }
/** One open transfer and its request. */
interface Open { c: CaseRow; req: RequestRow }
/** The viewer's standing (lib/db/caseAccess.ts readMemberStanding). */
type Standing = { departed: boolean; isClient: boolean };

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/** The OPEN transfers among `ids` (kind transfer, no outcome), in the org. Strict. */
async function readOpenTransfers(organizationId: string, ids: readonly string[], what: string): Promise<CaseRow[]> {
    return rowsOf<CaseRow>(await supabase.from('hr_applications')
        .select(CASE_SELECT)
        .eq('organization_id', organizationId)
        .eq('kind', 'transfer')
        .is('outcome', null)
        .in('id', ids)
        .order('id', { ascending: true })
        .limit(ids.length), what);
}

/** Each case's request, by case id. Strict. */
async function readRequestsOf(organizationId: string, caseIds: readonly string[]): Promise<Map<string, RequestRow>> {
    const requests = rowsOf<RequestRow>(await supabase.from('hr_transfer_requests')
        .select(REQUEST_SELECT)
        .eq('organization_id', organizationId)
        .in('case_id', caseIds)
        .order('case_id', { ascending: true })
        .limit(caseIds.length), 'the transfer requests');
    return new Map(requests.map((r) => [String(r.case_id), r]));
}

/** The units (name and lead on record), by id, in the org. Strict. */
async function readUnitsOf(organizationId: string, unitIds: readonly number[]): Promise<Map<number, UnitRow>> {
    const units = rowsOf<UnitRow>(await supabase.from('units')
        .select(UNIT_SELECT)
        .eq('organization_id', organizationId)
        .in('id', unitIds)
        .order('id', { ascending: true })
        .limit(unitIds.length), 'the units');
    return new Map(units.map((u) => [u.id, u]));
}

/** The member as a lead reads them: their id, and the case's name and handle for them. */
const memberOf = ({ c, req }: Open): TransferStageFacts['member'] =>
    ({ userId: req.user_id as number, name: text(c.applicant_name) ?? 'A member', handle: text(c.rsi_handle) });
const unitNameOf = (unitOf: ReadonlyMap<number, UnitRow>, unitId: number | null): string | null =>
    (isId(unitId) ? text(unitOf.get(unitId)?.name) : null);

/**
 * The member's own words, written to be seen by both leads: the shown statement that opened a transfer they asked for
 * (origin `self`), theirs, by case id. Any other origin has none. Strict.
 */
async function readMemberReasons(organizationId: string, open: readonly Open[]): Promise<Map<string, string>> {
    const whyOf = new Map<string, string>();
    const selfIds = open.filter((o) => o.c.origin === 'self').map((o) => o.c.id);
    if (selfIds.length === 0) return whyOf;
    const statements = rowsOf<StatementRow>(await supabase.from('hr_application_logs')
        .select(STATEMENT_SELECT)
        .eq('organization_id', organizationId)
        .in('application_id', selfIds)
        .eq('action_type', 'opened')
        .eq('entry_kind', 'statement')
        .eq('internal', false)
        .order('id', { ascending: true })
        .limit(selfIds.length * 2), "the members' reasons");
    for (const o of open) {
        if (o.c.origin !== 'self') continue;
        const line = statements.find((s) => String(s.application_id) === String(o.c.id) && s.statement_by_user_id === o.req.user_id);
        const why = text(line?.message);
        if (why) whyOf.set(String(o.c.id), why);
    }
    return whyOf;
}

/**
 * The losing unit's lead's comments, by case id: only where that lead endorsed it themself (`losing_answer` approved,
 * `losing_by_hr` false; never a proposer's own stage, origin `lead`). The callers name only the cases whose gaining unit the
 * viewer leads live, after that check. Strict.
 */
async function readLosingComments(organizationId: string, open: readonly Open[]): Promise<Map<string, string>> {
    const commentsOf = new Map<string, string>();
    const ids = open.filter((o) => o.req.losing_answer === 'approved' && o.c.origin !== 'lead').map((o) => o.c.id);
    if (ids.length === 0) return commentsOf;
    const losingRows = rowsOf<LosingRow>(await supabase.from('hr_transfer_requests')
        .select(LOSING_SELECT)
        .eq('organization_id', organizationId)
        .in('case_id', ids)
        .order('case_id', { ascending: true })
        .limit(ids.length), "the losing units' comments");
    for (const r of losingRows) {
        if (r.losing_answer !== 'approved' || r.losing_by_hr !== false) continue;
        const words = text(r.losing_reason);
        if (words) commentsOf.set(String(r.case_id), words);
    }
    return commentsOf;
}

/**
 * The facts of each case in `caseIds` (the source ids of the viewer's own open `hr_transfer_stage` rows) whose open stage is
 * the viewer's to answer now, by case id. Anything else is left out of the map. `standing`: the viewer's, as the caller
 * already read it or is reading it (else read here); awaited only once a stage's unit names the viewer its lead. The requests
 * are read beside the cases, keyed off the same ids (the viewer's own rows, in the org), and settled only once a transfer is
 * open; the reasons and the comments together.
 */
export async function readTransferStageFacts(
    organizationId: string, viewerId: number, caseIds: readonly string[], standing?: Standing | PromiseLike<Standing>,
): Promise<Map<string, TransferStageFacts>> {
    requireOrg('readTransferStageFacts', organizationId);
    const out = new Map<string, TransferStageFacts>();
    const ids = [...new Set(caseIds.filter(isCaseId))];
    if (!isId(viewerId) || ids.length === 0) return out;

    // The requests are read beside the cases but count only once a transfer is open: with none, a failed request read
    // refuses nothing (as when it was read after them); with one, it throws here.
    const requestsRead = readRequestsOf(organizationId, ids);
    requestsRead.catch(() => undefined);
    const cases = await readOpenTransfers(organizationId, ids, 'the transfers waiting on you');
    if (cases.length === 0) return out;
    const requestOf = await requestsRead;

    // The stage each transfer stands at, and its unit (the post is People Ops': never a lead's).
    const open: Array<Open & { stage: 'losing' | 'gaining'; unitId: number }> = [];
    for (const c of cases) {
        const req = requestOf.get(String(c.id));
        if (!req) continue;
        const stage = stageOf(req);
        if (stage === 'post') continue;
        const unitId = { losing: req.current_unit_id, gaining: req.target_unit_id }[stage];
        if (isId(unitId)) open.push({ c, req, stage, unitId });
    }
    if (open.length === 0) return out;
    const unitOf = await readUnitsOf(organizationId, [...new Set(open.flatMap((o) => [o.req.current_unit_id, o.req.target_unit_id]).filter(isId))]);

    // The viewer leads the stage's unit on record, and is not the member: then their standing, read once.
    const mine = open.filter((o) => unitOf.get(o.unitId)?.leader_id === viewerId && o.req.user_id !== viewerId);
    if (mine.length === 0) return out;
    const me = standing !== undefined ? await standing : await readMemberStanding(organizationId, viewerId);
    const live = mine.filter((o) => isLiveLead(unitOf.get(o.unitId)?.leader_id, o.req.user_id, me) && isId(o.req.user_id));
    if (live.length === 0) return out;

    const [whyOf, commentsOf] = await Promise.all([
        readMemberReasons(organizationId, live),
        // The losing unit's lead's comments, for the gaining stage's live lead.
        readLosingComments(organizationId, live.filter((o) => o.stage === 'gaining')),
    ]);

    for (const o of live) {
        const id = String(o.c.id);
        out.set(id, {
            stage: o.stage,
            member: memberOf(o),
            fromUnit: unitNameOf(unitOf, o.req.current_unit_id),
            toUnit: unitNameOf(unitOf, o.req.target_unit_id),
            why: whyOf.get(id) ?? null,
            losingComments: o.stage === 'gaining' ? commentsOf.get(id) ?? null : null,
            dueAt: typeof o.c.stage_due_at === 'string' ? o.c.stage_due_at : null,
        });
    }
    return out;
}

/** A lead stage's state off its stored answer (the stored `approved` is an endorsement). */
const answerState = (answer: string | null): 'waiting' | 'endorsed' | 'declined' =>
    (answer === 'approved' ? 'endorsed' : answer === 'declined' ? 'declined' : 'waiting');

/** One open transfer as a live lead of either unit reads it: which unit they lead, the stage open now, and theirs to answer. */
interface AsLead extends Open {
    unitOf: Map<number, UnitRow>;
    onLosing: boolean;
    onGaining: boolean;
    /** The stage open now; null while a stage's decline is being finished (it waits on nothing). */
    stage: ReturnType<typeof stageOf> | null;
    /** The stage this viewer answers now (their unit's, open), else null. */
    answers: TransferLeadStage | null;
}

/**
 * The one rule for "this viewer is a live lead of this open transfer": the viewer must be the LIVE lead (units.leader_id read
 * now, isLiveLead: not the member, not left, not a Client by role id) of the unit the member leaves or the unit they join;
 * anyone else, a decided or gone case, another org's, is null. Recusal never enters: this is the lead's own stage, not a case
 * reader's. Both the lead view and the full read's `leadStage` stand on it. Strict.
 */
async function readAsLead(
    organizationId: string, viewerId: number, caseId: string, standing?: { departed: boolean; isClient: boolean },
): Promise<AsLead | null> {
    if (!isId(viewerId) || !isCaseId(caseId)) return null;
    const [c] = await readOpenTransfers(organizationId, [caseId], 'the transfer');
    if (!c) return null;
    const req = (await readRequestsOf(organizationId, [c.id])).get(String(c.id));
    if (!req || !isId(req.user_id)) return null;
    const unitOf = await readUnitsOf(organizationId, [...new Set([req.current_unit_id, req.target_unit_id].filter(isId))]);
    // The viewer leads either unit on record and is not the member; then live (their standing now).
    const leads = (unitId: number | null): boolean => isId(unitId) && unitOf.get(unitId)?.leader_id === viewerId && req.user_id !== viewerId;
    const onLosing = leads(req.current_unit_id);
    const onGaining = leads(req.target_unit_id);
    if (!onLosing && !onGaining) return null;
    if (!isLiveLead(viewerId, req.user_id, standing ?? await readMemberStanding(organizationId, viewerId))) return null;
    // A stage already declined on a case still open waits on nothing (its decline is being finished): no stage is open.
    const stage = declinedStageOf(req) === null ? stageOf(req) : null;
    const answers: TransferLeadStage | null = stage === 'losing' && onLosing ? 'losing' : stage === 'gaining' && onGaining ? 'gaining' : null;
    return { c, req, unitOf, onLosing, onGaining, stage, answers };
}

/**
 * One transfer's case as its unit leads read it (`people_case`, view `lead`; readPeopleCase asks it only for an open
 * transfer read short of full, by its id): readAsLead's live lead of either unit; anyone else is null (the caller answers as
 * it would have). What it carries is TransferLeadView's and nothing else; the origin is read for the reason's and the
 * comments' rules alone and never sent. `standing`: the viewer's, as the caller already read it (else read here). Strict.
 */
export async function readTransferLeadView(
    organizationId: string, viewerId: number, caseId: string, standing?: { departed: boolean; isClient: boolean },
): Promise<TransferLeadView | null> {
    requireOrg('readTransferLeadView', organizationId);
    const at = await readAsLead(organizationId, viewerId, caseId, standing);
    if (!at) return null;
    const { c, req, unitOf, onGaining, stage } = at;

    const open: Open[] = [{ c, req }];
    const [whyOf, commentsOf] = await Promise.all([
        readMemberReasons(organizationId, open),
        // The comments only to the joining unit's lead.
        onGaining ? readLosingComments(organizationId, open) : Promise.resolve(new Map<string, string>()),
    ]);
    const id = String(c.id);
    return {
        caseId: id,
        member: memberOf({ c, req }),
        fromUnit: unitNameOf(unitOf, req.current_unit_id),
        toUnit: unitNameOf(unitOf, req.target_unit_id),
        why: whyOf.get(id) ?? null,
        stages: {
            losing: req.current_unit_id === null ? 'none' : answerState(req.losing_answer),
            gaining: answerState(req.gaining_answer),
            peopleOps: stage === 'post' ? 'waiting' : 'not_yet',
        },
        dueAt: (stage === 'losing' || stage === 'gaining') && typeof c.stage_due_at === 'string' ? c.stage_due_at : null,
        losingComments: onGaining ? commentsOf.get(id) ?? null : null,
        answers: at.answers,
    };
}

/**
 * The stage a reader in full answers now as the live lead of an open transfer's unit (readAsLead's rule, the lead view's
 * `answers`), else null: the full file then offers that lead their own Endorse transfer and Decline (hr:answer_transfer_stage,
 * Comments at the losing stage) in place of People Ops' answer over a lead. Reads nothing a full reader does not already read.
 * Strict.
 */
export async function readTransferLeadStage(
    organizationId: string, viewerId: number, caseId: string, standing?: { departed: boolean; isClient: boolean },
): Promise<TransferLeadStage | null> {
    requireOrg('readTransferLeadStage', organizationId);
    return (await readAsLead(organizationId, viewerId, caseId, standing))?.answers ?? null;
}
