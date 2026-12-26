// =============================================================================
// Transfers through the unit leads (the Justice contract's item 11, openTransferCase).
// =============================================================================
// A transfer is ONE case (hr_applications kind `transfer`) and its request (hr_transfer_requests, case_id). Its stages:
// requested, the losing unit's lead answers, the gaining unit's lead answers, then People Ops posts it or declines it.
//   - A stage is its unit's LIVE lead's task (units.leader_id, read at every act; a lead who left, is a Client, or is
//     the member being moved counts as no lead). A unit with no lead is People Ops' (hr:manager), who may also answer
//     over a lead with a written reason. A member with no unit has no losing stage; a lead who proposes the move
//     answered it. The losing unit's lead endorses with comments, which the gaining unit's lead reads.
//   - Every open stage is ONE owed notice, `hr_transfer_stage` (source id: the case), to the stage's lead (signal
//     none) or to hr:manager; resolved by the lead's answer, HR's answer, the post, a decline, a withdrawal, the case
//     closed, and re-raised when the unit's lead changes (reraiseTransferStagesForUnit).
//   - The post moves the member's unit (a compare-and-set on the unit the request was filed from), closes the holdings
//     of the losing unit's own positions (`transferred`), and writes the record lines through recordChanges.
//   - A transfer a sanction opened (origin hr_case or judgment) ends only posted or declined, and that answers its
//     sanction_actions row through answerSanctionAction: done, or refused with People Ops' reason, or with
//     TRANSFER_DECLINED_BY_UNIT when a unit lead declined it (a lead's screens, notices and refusals never name a transfer's
//     origin; their reason stays on the case). The known exception is the Justice relay: a judgment's row answered sends
//     the staff topic's `government_update { kind: 'judgment' }` (no id for a closed hearing), at a lead's decline and at
//     the post alike.
// The v15 request columns are kept in step (status Pending / Approved / Denied / Cancelled) for the mounted v15 screens.
// Refusals are in words (RenderableDenial); every client id is asserted in the org (SecurityDenial); ids only in audits.

import { supabase, broadcastToOrg } from './common.js';
import { signalCutOff } from './commsCutSignal.js';
import { chunksOf } from './exactReads.js';
import { RenderableDenial, SecurityDenial } from '../errors.js';
import { notify, resolveNotifications } from './notifications.js';
import { assertIdsInOrg } from './assertIds.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { authorizeCase, caseChanged, memberName, writeLine, type CaseActor, type CaseResolvedBy } from './hrCases.js';
import { isCaseId, readCaseAccess, readCaseAuthRow, readMemberStanding } from './caseAccess.js';
import { readCaseRecusalContext } from './recusal.js';
import { OWED_NOBODY_METADATA, OWED_OVERRIDE_METADATA, OWED_ROUTE_WORDS, holdersLess, routeOwedWork } from './owedRouting.js';
import { answerSanctionAction } from './sanctions.js';
import { OWN_RECORD_LINK, recordChanges, recordLinkFor } from './personnelChanges.js';
import type { PersonnelChange } from '../../types.js';
import { CASE_SLA_DAYS, DEFAULT_CASE_TIERS, TRANSFER_ANSWERS, TRANSFER_REASON_MAX, isCaseTier, type CaseTier } from '../peopleOps.js';
import type { OpenTransferCase, TransferCaseOrigin } from '../peopleOpsContract.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.transfers' });

/** People Ops' rung on a transfer: answering for a lead, posting, declining, proposing as staff. */
export const TRANSFER_HR_PERMISSION = 'hr:manager' as const;
/** The one owed notice source of a transfer's open stage (its source id is the case). */
export const TRANSFER_STAGE_SOURCE = 'hr_transfer_stage' as const;
/** How many open requests a lead change re-raises at most (a bound, never a page: one unit's open transfers). */
export const TRANSFER_RERAISE_CAP = 200;
/** The end reason on a losing-unit position's holding closed by the post. */
export const TRANSFER_HOLDING_END = 'transferred';
/** The post's case line, written after its move: people_ops_daily reads it as "the post got past the move". */
const TRANSFER_POSTED_ACTION = 'transfer_posted';

const ORIGINS = ['self', 'staff', 'lead', 'hr_case', 'judgment'] as const;
const SANCTION_ORIGINS: readonly string[] = ['hr_case', 'judgment'];

export const TRANSFER_WORDS = Object.freeze({
    notFound: "That transfer wasn't found.",
    badInput: "That request isn't valid.",
    reasonRequired: 'Give a reason (up to 500 characters).',
    commentsRequired: 'Add your comments for the lead of the unit they are joining (up to 500 characters).',
    overLead: 'Give the reason you are answering for their lead (up to 500 characters).',
    sameUnit: 'Already in that unit.',
    alreadyOpen: 'A transfer is already open for this member.',
    notMember: 'Only a member of the org can be transferred.',
    left: 'They have left the org.',
    notProposer: "Only their unit's lead or People Ops can propose a transfer.",
    ownProposal: 'Request your own transfer instead.',
    proposeOnRecord: 'To move another member, propose a transfer on their record.',
    otherLead: 'This transfer is waiting on the other unit.',
    waitingOnHR: 'Both units have answered: People Ops posts it or declines it.',
    waitingOnLeads: 'This transfer still waits on a unit.',
    decided: 'This transfer is decided.',
    changed: 'The transfer changed while you were on it. Reload to see it.',
    unitChanged: 'Their unit changed since the transfer was requested. Decline it and request again.',
    sanction: 'This transfer carries out a sanction: it ends posted or declined.',
    notADecision: "That isn't a transfer decision.",
} as const);

/** The stage notices' words: generic, no name, no unit, no reason. */
export const TRANSFER_STAGE_WORDS = Object.freeze({ title: 'A transfer needs your answer', body: 'Open it to endorse or decline.' });
export const TRANSFER_POST_WORDS = Object.freeze({ title: 'A transfer is ready to post', body: 'Both units have answered. Open it to post or decline it.' });
/**
 * A decline's notices (fyi, bell only, nobody signalled): generic, never the reason or a name. The member's link is where
 * they can see the transfer (Me › Requests for one they asked for, else their own record); a lead's is the member's record.
 */
export const TRANSFER_DECLINED_WORDS = Object.freeze({
    member: Object.freeze({ title: 'Your transfer was declined', body: 'You stay where you are.' }),
    lead: Object.freeze({ title: 'A transfer was declined', body: "A member's move to or from your unit won't go ahead. Open their record to see who." }),
});
/**
 * A sanction's transfer (origin `hr_case` or `judgment`) declined by a unit LEAD: its tracker row is refused with these words,
 * never the lead's reason, which stays on the case (its log and outcome, People Ops' to read). A lead's screens, notices and
 * refusals never say where a transfer came from (a closed hearing is named to nobody outside it), so their row's one hint,
 * "People Ops sees your reason", holds on every row. People Ops declining (at a stage or the post) writes its own reason
 * there. The one exception is not this file's: answering a judgment's row relays the judgment to the staff topic
 * (lib/db/government/justice/relay.ts, id-less for a closed hearing), which a lead's stream joins on `hr:view`. It is left: a
 * topic signal cannot leave out one stream, and holding it back or later would change the live re-read Government's readers
 * get; the post sends the same to every staff stream.
 */
export const TRANSFER_DECLINED_BY_UNIT = 'Declined by the unit.';
/** The decline notices' source word (People Ops' kind on the bell) and icon key. Never a source id: no case id leaves. */
export const TRANSFER_DECLINED_SOURCE = 'hr_transfer';
export const TRANSFER_DECLINED_TYPE = 'hr_transfer_declined';
/** Me › Requests: where a member sees a transfer they asked for. */
export const OWN_REQUESTS_LINK = '?view=me&tab=requests';
const NEEDS_YOU_LINK = '?view=people-ops&page=needs-you';
const caseLink = (caseId: string) => `?view=people-ops&case=${caseId}`;

type Fields = Record<string, unknown>;
const refuse = (words: string, clientCode: string, httpStatus: 400 | 403 | 404 | 409, fields: Fields) =>
    new RenderableDenial(words, {
        auditEvent: httpStatus === 403 ? 'authz.hr_transfer.denied' : httpStatus === 404 ? 'hr.case.not_found' : 'hr.transfer.refused',
        outcome: httpStatus === 403 || httpStatus === 404 ? 'denied' : 'refused', clientCode, httpStatus, fields,
    });

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const trimmed = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const stampNow = () => new Date().toISOString();
const DAY_MS = 86_400_000;

type Stage = 'losing' | 'gaining' | 'post';
type Answer = typeof TRANSFER_ANSWERS[number];

const CASE_COLS = 'id, kind, outcome, ladder_stage, origin, origin_id, subject_user_id, sensitivity';
interface TransferCaseRow {
    id: string;
    kind: string;
    outcome: string | null;
    ladder_stage: string | null;
    origin: string | null;
    origin_id: string | null;
    subject_user_id: number | null;
    sensitivity: string;
}

const REQUEST_COLS = 'id, case_id, user_id, current_unit_id, target_unit_id, losing_answer, gaining_answer, status';
interface RequestRow {
    id: string;
    case_id: string | null;
    user_id: number | null;
    current_unit_id: number | null;
    target_unit_id: number | null;
    losing_answer: string | null;
    gaining_answer: string | null;
    status: string | null;
}

/** The stage a request stands at: its losing unit's (when it has one), its gaining unit's, then People Ops' post. */
export function stageOf(req: Pick<RequestRow, 'current_unit_id' | 'losing_answer' | 'gaining_answer'>): Stage {
    if (req.current_unit_id !== null && req.losing_answer === null) return 'losing';
    if (req.gaining_answer === null) return 'gaining';
    return 'post';
}
const stageUnit = (req: RequestRow, stage: Stage): number | null =>
    stage === 'losing' ? req.current_unit_id : stage === 'gaining' ? req.target_unit_id : null;

/**
 * The stage answered `declined` on the request, or null. A stage's answer is written before its case is declined
 * (applyAnswer), so while that decline is in flight, or after its case write failed, the request carries a decline on an
 * open case: stageOf reads it as answered, and nothing may move the transfer on over it.
 */
export function declinedStageOf(req: Pick<RequestRow, 'losing_answer' | 'gaining_answer'>): 'losing' | 'gaining' | null {
    if (req.losing_answer === 'declined') return 'losing';
    if (req.gaining_answer === 'declined') return 'gaining';
    return null;
}
/** The one state a post moves from: the gaining stage approved, and the losing one too when the member had a unit. */
const approvedToPost = (req: Pick<RequestRow, 'current_unit_id' | 'losing_answer' | 'gaining_answer'>): boolean =>
    req.gaining_answer === 'approved' && (req.current_unit_id === null || req.losing_answer === 'approved');

/** The unit is this org's (SecurityDenial otherwise). */
async function assertUnitInOrg(organizationId: string, unitId: number, fn: string): Promise<void> {
    const { data, error } = await supabase.from('units').select('id').eq('organization_id', organizationId).eq('id', unitId).maybeSingle();
    if (error) throw new Error(`${fn}: ${error.code ?? 'unit read failed'}`);
    if (!data) {
        throw new SecurityDenial('That unit is not in this organisation.', { auditEvent: 'authz.cross_org.denied', fields: { fn, organizationId, unitId } });
    }
}

/**
 * Whether a unit's `leader_id` is its LIVE lead: set, not the member being moved, and (their standing read) neither left nor
 * a Client. leadOf's rule, kept in one place: the lead's Needs you read (peopleOpsReads/transferAnswer.ts) applies it too.
 */
export const isLiveLead = (leaderId: unknown, memberId: number | null, standing: { departed: boolean; isClient: boolean }): leaderId is number =>
    isId(leaderId) && leaderId !== memberId && !standing.departed && !standing.isClient;

/** A unit's live lead, or null: no lead, a lead who left or is a Client, or the member being moved. Strict. */
async function leadOf(organizationId: string, unitId: number | null, memberId: number | null): Promise<number | null> {
    if (!isId(unitId)) return null;
    const { data, error } = await supabase.from('units').select('leader_id').eq('organization_id', organizationId).eq('id', unitId).maybeSingle();
    if (error) throw new Error(`transfers: ${error.code ?? 'unit read failed'}`);
    const lead = (data as { leader_id: number | null } | null)?.leader_id;
    if (!isId(lead) || lead === memberId) return null;
    return isLiveLead(lead, memberId, await readMemberStanding(organizationId, lead)) ? lead : null;
}

/** Who owes the stage now: its unit's live lead, or null (People Ops). */
const ownerOf = (organizationId: string, req: RequestRow, stage: Stage): Promise<number | null> =>
    stage === 'post' ? Promise.resolve(null) : leadOf(organizationId, stageUnit(req, stage), req.user_id);

/**
 * Tell the stage's owner it is theirs (owed work). Best-effort: a failed notice is logged, the stage stays on the case.
 * Answers whether it was raised to People Ops (true) or to a lead (false); null when it was not raised.
 */
async function raiseStage(organizationId: string, caseId: string, req: RequestRow, stage: Stage): Promise<boolean | null> {
    try {
        const lead = await ownerOf(organizationId, req, stage);
        const words = stage === 'post' ? TRANSFER_POST_WORDS : TRANSFER_STAGE_WORDS;
        const base = {
            organizationId, kind: 'action' as const, category: 'work' as const, type: TRANSFER_STAGE_SOURCE,
            source: TRANSFER_STAGE_SOURCE, sourceId: caseId, title: words.title, body: words.body, push: false as const,
        };
        if (lead !== null) {
            await notify({ ...base, to: { users: [lead] }, link: NEEDS_YOU_LINK, signal: 'none' });
            return false;
        }
        // People Ops' stage is answered at full (hr:post_transfer, hr:answer_transfer_for_lead): owed to the managers free of
        // the case, else to those the Override would lift (told so), else to them all, told nobody can yet (lib/db/owedRouting.ts).
        const caseRow = await readCaseAuthRow(organizationId, caseId);
        const route = caseRow
            ? await routeOwedWork(organizationId, {
                ctx: await readCaseRecusalContext(organizationId, caseRow), caseId,
                candidates: await holdersLess(organizationId, TRANSFER_HR_PERMISSION, [req.user_id]),
            })
            : { to: 'nobody' as const };
        const signalled = { link: caseLink(caseId), signal: 'audience' as const, signalAudience: { permission: 'hr:manager' } as const };
        if (route.to === 'nobody') {
            // Marked: the case reads withheld to every one of them, so the bell opens it on Needs you, whose row says why.
            await notify({
                ...base, ...signalled, to: { permission: 'hr:manager' }, body: OWED_ROUTE_WORDS.nobody, metadata: { ...OWED_NOBODY_METADATA },
                ...(isId(req.user_id) ? { excludeUserIds: [req.user_id] } : {}),
            });
        } else {
            // The override tier's row keeps the case as its link (Open, once they override) and carries the mark that opens it
            // from the bell on Needs you, where the Override is offered (the case reads withheld to them until then).
            await notify({
                ...base, ...signalled, to: { users: route.ids },
                ...(route.to === 'override' ? { body: OWED_ROUTE_WORDS.override, metadata: { ...OWED_OVERRIDE_METADATA } } : {}),
            });
        }
        return true;
    } catch (err) {
        log.warn('a transfer stage was not raised', { organizationId, caseId, stage, err });
        return null;
    }
}

/** Close the open stage's notice; its signal names what its opening named (a lead: nobody; People Ops: its audience). */
async function resolveStage(organizationId: string, caseId: string, by: CaseResolvedBy, wasPeopleOps: boolean): Promise<void> {
    try {
        await resolveNotifications({
            organizationId, source: TRANSFER_STAGE_SOURCE, sourceId: caseId, resolvedBy: by, scope: 'group',
            ...(wasPeopleOps ? { signal: 'audience' as const, signalAudience: { permission: 'hr:manager' } } : { signal: 'none' as const }),
        });
    } catch (err) {
        log.warn('a transfer stage notice was not closed', { organizationId, caseId, err });
    }
}

/** A sanction's transfer: its open tracker row answered (posted: done; declined: refused, in the words declineCase gives). */
async function answerSanctionOf(organizationId: string, caseId: string, by: number, how: 'done' | 'refused', why: string): Promise<void> {
    try {
        const { data, error } = await supabase.from('sanction_actions')
            .select('id')
            .eq('organization_id', organizationId)
            .eq('transfer_case_id', caseId)
            .in('state', ['due', 'owed'])
            .limit(5);
        if (error) throw new Error(error.code ?? 'sanction read failed');
        for (const row of (data ?? []) as Array<{ id: string }>) {
            await answerSanctionAction(organizationId, row.id, by, how, how === 'refused' ? why : undefined);
        }
    } catch (err) {
        log.warn("a transfer's sanction row was not answered", { organizationId, caseId, err });
    }
}

/** The v15 request status, kept in step for the mounted v15 screens. Best-effort. */
async function setRequestStatus(organizationId: string, requestId: string, status: 'Approved' | 'Denied' | 'Cancelled'): Promise<void> {
    const { error } = await supabase.from('hr_transfer_requests')
        .update({ status, updated_at: stampNow() })
        .eq('organization_id', organizationId)
        .eq('id', requestId);
    if (error) log.warn('a transfer request status was not kept in step', { organizationId, requestId, code: error.code });
}

/** The transfer case and its request, in the org; ONE 404 for missing, another org's or not a transfer. Strict. */
async function loadTransfer(organizationId: string, caseId: unknown, fields: Fields): Promise<{ c: TransferCaseRow; req: RequestRow }> {
    if (!isCaseId(caseId)) throw refuse(TRANSFER_WORDS.notFound, 'TRANSFER_NOT_FOUND', 404, fields);
    const [caseRes, reqRes] = await Promise.all([
        supabase.from('hr_applications').select(CASE_COLS).eq('organization_id', organizationId).eq('id', caseId).maybeSingle(),
        supabase.from('hr_transfer_requests').select(REQUEST_COLS).eq('organization_id', organizationId).eq('case_id', caseId).maybeSingle(),
    ]);
    if (caseRes.error || reqRes.error) throw new Error(`transfers: ${caseRes.error?.code ?? reqRes.error?.code ?? 'read failed'}`);
    const c = caseRes.data as TransferCaseRow | null;
    const req = reqRes.data as RequestRow | null;
    if (!c || c.kind !== 'transfer' || !req) throw refuse(TRANSFER_WORDS.notFound, 'TRANSFER_NOT_FOUND', 404, { ...fields, caseId });
    return { c, req };
}

function assertActor(fn: string, organizationId: string, actor: CaseActor): void {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    if (!actor || !isId(actor.userId) || !Array.isArray(actor.permissions)) throw new Error(`${fn}: the actor is required`);
}

// ── Open (contract item 11) ──────────────────────────────────────────────────────

export interface OpenTransferInput {
    memberId: number;
    toUnitId: number;
    origin: TransferCaseOrigin;
    /** The member's or the proposer's words (the request's reason); a sanction's case carries its own line. */
    reason?: string;
}

async function readTransferSettings(organizationId: string): Promise<{ tier: CaseTier; slaDays: number }> {
    const { data, error } = await supabase.from('hr_settings')
        .select('default_tier_transfer, case_sla_days')
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw new Error(`openTransferCase: ${error.code ?? 'settings read failed'}`);
    const r = data as { default_tier_transfer: string; case_sla_days: number } | null;
    const tier = r && isCaseTier(r.default_tier_transfer) ? r.default_tier_transfer : DEFAULT_CASE_TIERS.transfer;
    const sla = r && Number.isInteger(r.case_sla_days) && r.case_sla_days >= CASE_SLA_DAYS.min && r.case_sla_days <= CASE_SLA_DAYS.max
        ? r.case_sla_days : CASE_SLA_DAYS.fallback;
    return { tier, slaDays: sla };
}

/** A sanction's transfer: its tracker row is this org's, about this member, of this kind (SecurityDenial otherwise). */
async function assertSanctionOrigin(organizationId: string, origin: TransferCaseOrigin, memberId: number): Promise<void> {
    const { data, error } = await supabase.from('sanction_actions')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('source', origin.kind)
        .eq(origin.kind === 'hr_case' ? 'hr_case_id' : 'judgment_id', origin.id as string)
        .eq('kind', 'unit_transfer')
        .eq('target_user_id', memberId)
        .limit(1);
    if (error) throw new Error(`openTransferCase: ${error.code ?? 'sanction read failed'}`);
    if (((data ?? []) as unknown[]).length === 0) {
        throw new SecurityDenial('That sanction is not in this organisation.', {
            auditEvent: 'authz.cross_org.denied', fields: { fn: 'openTransferCase', organizationId, memberId },
        });
    }
}

/** How many of a member's open transfers, of any origin, the one-open check reads (one withheld from the opener opens beside it). */
const TRANSFER_OPEN_READ = 20;

/**
 * Whether the opener may see any of a member's open transfers: any about them when they are the member (every request about
 * them is on their record, getOwnTransferRequests), one they opened, one whose stage they answer (they lead its losing or
 * gaining unit), or one they read at caseAccess full or row. With no actor (an internal caller) every one counts.
 */
async function openTransferSeen(
    organizationId: string, open: ReadonlyArray<{ id: string; origin_id: string | null }>, memberId: number, actor: CaseActor | null,
): Promise<boolean> {
    if (open.length === 0) return false;
    if (actor === null) return true;
    if (actor.userId === memberId) return true;
    if (open.some((r) => r.origin_id === String(actor.userId))) return true;
    const { data, error } = await supabase.from('hr_transfer_requests')
        .select('current_unit_id, target_unit_id')
        .eq('organization_id', organizationId)
        .in('case_id', open.map((r) => r.id))
        .limit(open.length);
    if (error) throw new Error(`openTransferCase: ${error.code ?? 'request read failed'}`);
    const units = new Set<number>();
    for (const r of (data ?? []) as Array<{ current_unit_id: number | null; target_unit_id: number | null }>) {
        if (isId(r.current_unit_id)) units.add(r.current_unit_id);
        if (isId(r.target_unit_id)) units.add(r.target_unit_id);
    }
    for (const unit of units) if ((await leadOf(organizationId, unit, memberId)) === actor.userId) return true;
    const seen = await Promise.all(open.map((r) => readCaseAccess(organizationId, r.id, actor)));
    return seen.some((s) => s !== null && (s.access.level === 'full' || s.access.level === 'row'));
}

async function openTransfer(organizationId: string, input: OpenTransferInput, actor: CaseActor | null = null): Promise<{ caseId: string }> {
    if (!organizationId) throw new Error('openTransferCase: organizationId is required');
    const fields: Fields = { fn: 'openTransferCase', organizationId };
    const origin = input?.origin;
    if (!origin || !(ORIGINS as readonly unknown[]).includes(origin.kind)) throw new Error('openTransferCase: an origin is required');
    if (!isId(input.memberId) || !isId(input.toUnitId)) throw refuse(TRANSFER_WORDS.badInput, 'TRANSFER_INVALID', 400, fields);
    const memberId = input.memberId;
    const sanction = SANCTION_ORIGINS.includes(origin.kind);

    // Who opened it: the member (self), the proposer (staff, lead: their member id), or nobody (a sanction: its source).
    let originId: string;
    let openerId: number | null;
    if (origin.kind === 'self') {
        originId = String(memberId);
        openerId = memberId;
    } else if (!sanction) {
        if (typeof origin.id !== 'string' || !/^[1-9][0-9]{0,14}$/.test(origin.id)) throw new Error('openTransferCase: the proposer is required');
        originId = origin.id;
        openerId = Number(origin.id);
    } else {
        if (!isCaseId(origin.id)) throw new Error('openTransferCase: the sanction source is required');
        originId = origin.id;
        openerId = null;
    }
    const why = trimmed(input.reason);
    if (!sanction && (why.length < 1 || why.length > TRANSFER_REASON_MAX)) throw refuse(TRANSFER_WORDS.reasonRequired, 'TRANSFER_REASON', 400, fields);

    // Every id in the org first: the member, the proposer, the unit, a sanction's row.
    await assertIdsInOrg('users', openerId !== null && openerId !== memberId ? [memberId, openerId] : [memberId], organizationId, {
        fn: 'openTransferCase', message: 'That member is not in this organisation.', field: 'memberId',
    });
    await assertUnitInOrg(organizationId, input.toUnitId, 'openTransferCase');
    if (sanction) await assertSanctionOrigin(organizationId, origin, memberId);

    const standing = await readMemberStanding(organizationId, memberId);
    if (standing.departed) throw refuse(TRANSFER_WORDS.left, 'TRANSFER_MEMBER_LEFT', 409, fields);
    if (standing.isClient) throw refuse(TRANSFER_WORDS.notMember, 'TRANSFER_NOT_MEMBER', 409, fields);
    const { data: memberRow, error: memberErr } = await supabase.from('users')
        .select('unit_id, name, display_name, rsi_handle')
        .eq('organization_id', organizationId)
        .eq('id', memberId)
        .maybeSingle();
    if (memberErr || !memberRow) throw new Error(`openTransferCase: ${memberErr?.code ?? 'member read failed'}`);
    const m = memberRow as { unit_id: number | null; name: string | null; display_name: string | null; rsi_handle: string | null };
    const fromUnit = isId(m.unit_id) ? m.unit_id : null;
    if (fromUnit === input.toUnitId) throw refuse(TRANSFER_WORDS.sameUnit, 'TRANSFER_SAME_UNIT', 409, fields);

    // A sanction's case is opened once (a replay finds it) and opens beside whatever else is open. A request or a proposal
    // is refused beside an open transfer of ANY origin, a sanction's included. It is named only to an opener who may see it
    // (openTransferSeen: who they are, never the origin; the member sees every one about them); one withheld from them (a
    // Sealed case they are not on) blocks nothing, whatever its origin: the transfer opens beside it, the answer the one for
    // a member with none.
    const existing = sanction
        ? supabase.from('hr_applications').select('id, origin_id').eq('organization_id', organizationId).eq('kind', 'transfer')
            .eq('origin', origin.kind).eq('origin_id', originId).eq('subject_user_id', memberId).limit(1)
        : supabase.from('hr_applications').select('id, origin_id').eq('organization_id', organizationId).eq('kind', 'transfer')
            .eq('subject_user_id', memberId).is('outcome', null)
            .order('created_at', { ascending: true }).limit(TRANSFER_OPEN_READ);
    const { data: found, error: foundErr } = await existing;
    if (foundErr) throw new Error(`openTransferCase: ${foundErr.code ?? 'case read failed'}`);
    const open = (found ?? []) as Array<{ id: string; origin_id: string | null }>;
    if (open[0] && sanction) return { caseId: String(open[0].id) };
    if (!sanction && await openTransferSeen(organizationId, open, memberId, actor)) throw refuse(TRANSFER_WORDS.alreadyOpen, 'TRANSFER_OPEN', 409, fields);

    // A lead proposing a move of their own member has answered their own stage.
    const losingLead = fromUnit === null ? null : await leadOf(organizationId, fromUnit, memberId);
    if (origin.kind === 'lead' && (losingLead === null || losingLead !== openerId)) {
        throw refuse(TRANSFER_WORDS.notProposer, 'TRANSFER_NOT_PROPOSER', 403, fields);
    }
    const losingAnswered = origin.kind === 'lead';
    const settings = await readTransferSettings(organizationId);
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const { data: made, error } = await supabase.from('hr_applications')
        .insert({
            organization_id: organizationId,
            applicant_name: trimmed(m.display_name) || trimmed(m.name) || 'Unknown',
            applicant_discord_id: '',
            rsi_handle: trimmed(m.rsi_handle),
            status: null,
            referral_source: 'INTERNAL_TRANSFER',
            linked_user_id: memberId,
            kind: 'transfer',
            ladder_stage: fromUnit === null || losingAnswered ? 'gaining_unit' : 'losing_unit',
            outcome: null,
            origin: origin.kind,
            origin_id: originId,
            subject_user_id: memberId,
            sensitivity: settings.tier,
            assigned_recruiter_id: null,
            stage_entered_at: nowIso,
            stage_due_at: new Date(now + settings.slaDays * DAY_MS).toISOString(),
        })
        .select('id')
        .single();
    if (error || !made) throw new Error(`openTransferCase: ${error?.code ?? 'write failed'}`);
    const caseId = String((made as { id: string }).id);

    let req: RequestRow;
    try {
        const { data: reqRow, error: reqErr } = await supabase.from('hr_transfer_requests')
            .insert({
                organization_id: organizationId,
                user_id: memberId,
                current_unit_id: fromUnit,
                target_unit_id: input.toUnitId,
                reason: sanction ? 'Carries out a sanction.' : why,
                status: 'Pending',
                case_id: caseId,
                losing_answer: losingAnswered ? 'approved' : null,
                losing_by: losingAnswered ? openerId : null,
                losing_at: losingAnswered ? nowIso : null,
                losing_by_hr: false,
                gaining_answer: null,
                gaining_by: null,
                gaining_at: null,
                gaining_by_hr: false,
            })
            .select(REQUEST_COLS)
            .single();
        if (reqErr || !reqRow) throw new Error(`openTransferCase: ${reqErr?.code ?? 'request write failed'}`);
        req = reqRow as RequestRow;
        await writeLine(organizationId, caseId, sanction
            ? { by: null, action: 'opened', kind: 'system', internal: true, message: 'Opened to carry out a sanction.' }
            : origin.kind === 'self'
                ? { by: memberId, action: 'opened', kind: 'statement', internal: false, message: why, statementBy: memberId }
                : { by: openerId, action: 'opened', kind: 'note', internal: true, message: why });
        if (losingAnswered) {
            await writeLine(organizationId, caseId, {
                by: openerId, action: 'transfer_losing', kind: 'stage', internal: true,
                message: `Losing unit endorsed by ${await memberName(organizationId, openerId as number)}, who proposed it.`,
            });
        }
    } catch (e) {
        // The case, its request and its first line land together: a part-written transfer is removed again.
        await supabase.from('hr_transfer_requests').delete().eq('organization_id', organizationId).eq('case_id', caseId);
        await supabase.from('hr_applications').delete().eq('organization_id', organizationId).eq('id', caseId);
        throw e;
    }
    await raiseStage(organizationId, caseId, req, stageOf(req));
    caseChanged(organizationId, caseId, settings.tier);
    return { caseId };
}

/** Contract item 11 (frozen): open a transfer case from any origin. */
export const openTransferCase: OpenTransferCase = (org, input) => openTransfer(org, input);

/** hr:request_transfer: the member's own request (origin self), ONE server write. */
export async function requestTransfer(organizationId: string, actor: CaseActor, input: { toUnitId: unknown; reason: unknown }): Promise<{ caseId: string }> {
    assertActor('requestTransfer', organizationId, actor);
    if (!isId(input?.toUnitId)) throw refuse(TRANSFER_WORDS.badInput, 'TRANSFER_INVALID', 400, { organizationId, userId: actor.userId });
    return openTransfer(organizationId, { memberId: actor.userId, toUnitId: input.toUnitId, origin: { kind: 'self' }, reason: trimmed(input.reason) }, actor);
}

/** hr:propose_transfer: the member's unit lead (origin lead), or People Ops (origin staff), proposing a move. */
export async function proposeTransfer(organizationId: string, actor: CaseActor, input: { memberId: unknown; toUnitId: unknown; reason: unknown }): Promise<{ caseId: string }> {
    assertActor('proposeTransfer', organizationId, actor);
    const fields = { organizationId, userId: actor.userId };
    if (!isId(input?.memberId) || !isId(input.toUnitId)) throw refuse(TRANSFER_WORDS.badInput, 'TRANSFER_INVALID', 400, fields);
    const [memberId] = await assertIdsInOrg('users', [input.memberId], organizationId, {
        fn: 'proposeTransfer', message: 'That member is not in this organisation.', field: 'memberId',
    });
    if (memberId === actor.userId) throw refuse(TRANSFER_WORDS.ownProposal, 'TRANSFER_OWN', 409, fields);
    const { data, error } = await supabase.from('users').select('unit_id').eq('organization_id', organizationId).eq('id', memberId).maybeSingle();
    if (error) throw new Error(`proposeTransfer: ${error.code ?? 'member read failed'}`);
    const fromUnit = (data as { unit_id: number | null } | null)?.unit_id ?? null;
    const leads = isId(fromUnit) && (await leadOf(organizationId, fromUnit, memberId)) === actor.userId;
    if (!leads && !permissionSatisfied(actor.permissions, TRANSFER_HR_PERMISSION)) {
        throw refuse(TRANSFER_WORDS.notProposer, 'TRANSFER_NOT_PROPOSER', 403, fields);
    }
    return openTransfer(organizationId, {
        memberId, toUnitId: input.toUnitId, origin: { kind: leads ? 'lead' : 'staff', id: String(actor.userId) }, reason: trimmed(input.reason),
    }, actor);
}

// ── The stages ───────────────────────────────────────────────────────────────────

interface StageAnswer { answer: Answer; why: string; by: number; byPeopleOps: boolean; owner: number | null }

const STAGE_WORD: Record<'losing' | 'gaining', string> = { losing: 'Losing unit', gaining: 'Gaining unit' };

/**
 * A stage answer's line on the case (internal: People Ops' and the case's full readers' to read). An approval is an
 * endorsement. A lead's endorsement carries their comments ("Losing unit endorsed by X. Comments: ..."), the words the
 * gaining unit's lead reads on Needs you (peopleOpsReads/transferAnswer.ts); a decline, and People Ops answering for or
 * over a lead, carry a reason.
 */
export function stageAnswerLine(stage: 'losing' | 'gaining', a: Pick<StageAnswer, 'answer' | 'why' | 'byPeopleOps' | 'owner'>, name: string): string {
    const verb = a.answer === 'declined' ? 'declined' : 'endorsed';
    const forLead = a.byPeopleOps && a.owner !== null ? ' for its lead' : '';
    const words = !a.why ? '' : a.answer === 'approved' && !a.byPeopleOps ? ` Comments: ${a.why}` : ` Reason: ${a.why}`;
    return `${STAGE_WORD[stage]} ${verb} by ${name}${forLead}.${words}`;
}

/** Record one stage's answer (a compare-and-set on it still being open), then decline the case or raise the next stage. */
async function applyAnswer(organizationId: string, c: TransferCaseRow, req: RequestRow, stage: 'losing' | 'gaining', a: StageAnswer, fields: Fields): Promise<{ caseId: string; stage: Stage | 'declined' }> {
    const now = stampNow();
    const p = stage;
    const { data, error } = await supabase.from('hr_transfer_requests')
        .update({
            [`${p}_answer`]: a.answer, [`${p}_by`]: a.by, [`${p}_at`]: now, [`${p}_reason`]: a.why || null,
            [`${p}_by_hr`]: a.byPeopleOps, updated_at: now,
        })
        .eq('organization_id', organizationId)
        .eq('id', req.id)
        .is(`${p}_answer`, null)
        .select('id');
    if (error) throw new Error(`transfers: ${error.code ?? 'answer write failed'}`);
    if (((data ?? []) as unknown[]).length === 0) throw refuse(TRANSFER_WORDS.changed, 'TRANSFER_CHANGED', 409, fields);
    const name = await memberName(organizationId, a.by);
    await writeLine(organizationId, c.id, {
        by: a.by, action: `transfer_${p}`, kind: a.answer === 'declined' ? 'decision' : 'stage', internal: true,
        message: stageAnswerLine(stage, a, name),
    });
    await resolveStage(organizationId, c.id, { by: 'user', userId: a.by }, a.owner === null);
    if (a.answer === 'declined') {
        // The stage's answer above stands (its own compare-and-set); a decline that lost the case to a withdrawal, a close
        // or a post says so in words, never "declined".
        if (!(await declineCase(organizationId, c, req, a.by, a.why, a.byPeopleOps ? 'people_ops' : 'lead'))) {
            caseChanged(organizationId, c.id, c.sensitivity);
            throw refuse(TRANSFER_WORDS.changed, 'TRANSFER_CHANGED', 409, { ...fields, caseId: c.id });
        }
        return { caseId: c.id, stage: 'declined' };
    }
    const next: RequestRow = { ...req, [`${p}_answer`]: 'approved' };
    const nextStage = stageOf(next);
    // The case is still open, on a guarded touch (with its move to the gaining stage when that is due): an approval that lost
    // the case to a withdrawal, a close or a court's cancel raises nothing and says so in words, its answer above standing as
    // a lost decline's does. The gaining stage runs its own clock from now (as moveCaseStage restamps a case's), so its lead
    // never arrives overdue on the losing lead's days. A settings read that fails leaves the old due date: the answer above
    // already stands.
    const moving = c.ladder_stage !== 'gaining_unit';
    const dueAt = moving
        ? await readTransferSettings(organizationId).then((s) => new Date(Date.parse(now) + s.slaDays * DAY_MS).toISOString(), () => null)
        : null;
    const { data: open, error: openErr } = await supabase.from('hr_applications')
        .update({ ...(moving ? { ladder_stage: 'gaining_unit', stage_entered_at: now, ...(dueAt ? { stage_due_at: dueAt } : {}) } : {}), updated_at: now })
        .eq('organization_id', organizationId)
        .eq('id', c.id)
        .is('outcome', null)
        .select('id');
    // A touch that failed cannot tell: the stage is raised, and the check after the raise decides.
    if (openErr) log.warn('a transfer case was not touched at its stage answer', { organizationId, caseId: c.id, code: openErr.code });
    else if (((open ?? []) as unknown[]).length === 0) {
        caseChanged(organizationId, c.id, c.sensitivity);
        throw refuse(TRANSFER_WORDS.changed, 'TRANSFER_CHANGED', 409, { ...fields, caseId: c.id });
    }
    const toPeopleOps = await raiseStage(organizationId, c.id, next, nextStage);
    // A withdrawal, a close or a cancel between the touch and the raise closed the stage's notices before this one was
    // raised: it is closed again, and the answer is refused as above.
    if (toPeopleOps !== null && !(await caseStillOpen(organizationId, c.id))) {
        await resolveStage(organizationId, c.id, { by: 'system', reason: 'case_decided' }, toPeopleOps);
        caseChanged(organizationId, c.id, c.sensitivity);
        throw refuse(TRANSFER_WORDS.changed, 'TRANSFER_CHANGED', 409, { ...fields, caseId: c.id });
    }
    caseChanged(organizationId, c.id, c.sensitivity);
    return { caseId: c.id, stage: nextStage };
}

/** Whether the case is still open. A read that fails answers true (logged): a raised notice is left rather than closed blind. */
async function caseStillOpen(organizationId: string, caseId: string): Promise<boolean> {
    const { data, error } = await supabase.from('hr_applications').select('outcome')
        .eq('organization_id', organizationId).eq('id', caseId).maybeSingle();
    if (error) {
        log.warn("a transfer case's outcome could not be read after its stage was raised", { organizationId, caseId, code: error.code });
        return true;
    }
    return !!data && (data as { outcome: string | null }).outcome === null;
}

/** The stage answers' authors, reasons and voices, read only to finish a decline the request already carries. */
const STAGE_ANSWER_COLS = 'losing_by, losing_reason, losing_by_hr, gaining_by, gaining_reason, gaining_by_hr';
interface StageAnswerRow {
    losing_by: number | null; losing_reason: string | null; losing_by_hr: boolean | null;
    gaining_by: number | null; gaining_reason: string | null; gaining_by_hr: boolean | null;
}

/**
 * A stage answered `declined` on a case that is still open (its decline in flight, or its case write failed): whoever's act
 * finds it finishes THAT decline through declineCase, in its own author's name, reason and voice (a lead's, or People Ops'
 * answering for one), never answered "both units have answered" or "waiting on the other unit". declineCase's
 * compare-and-set makes it safe to repeat. The author asking to decline again is answered declined; anyone else, or an
 * approval, the transfer decided (TRANSFER_DECIDED: their own answer and reason were not taken); a call that lost the case
 * meanwhile TRANSFER_CHANGED.
 */
async function finishDecline(
    organizationId: string, c: TransferCaseRow, req: RequestRow, stage: 'losing' | 'gaining', actorId: number, asked: Answer, fields: Fields,
): Promise<{ caseId: string; stage: 'declined' }> {
    const { data, error } = await supabase.from('hr_transfer_requests').select(STAGE_ANSWER_COLS)
        .eq('organization_id', organizationId).eq('id', req.id).maybeSingle();
    if (error) throw new Error(`transfers: ${error.code ?? 'answer read failed'}`);
    const row = data as StageAnswerRow | null;
    const author = stage === 'losing' ? row?.losing_by : row?.gaining_by;
    const by = isId(author) ? author : actorId;
    const why = trimmed(stage === 'losing' ? row?.losing_reason : row?.gaining_reason);
    // A voice not on the row is a lead's: a sanction's row then carries the generic words, never a lead's reason.
    const byPeopleOps = (stage === 'losing' ? row?.losing_by_hr : row?.gaining_by_hr) === true;
    const declined = await declineCase(organizationId, c, req, by, why, byPeopleOps ? 'people_ops' : 'lead', async () => {
        // The declined stage's notice, when its answer did not get as far as closing it.
        const owner = await ownerOf(organizationId, req, stage).catch(() => null);
        await resolveStage(organizationId, c.id, { by: 'user', userId: by }, owner === null);
    });
    if (!declined) {
        caseChanged(organizationId, c.id, c.sensitivity);
        throw refuse(TRANSFER_WORDS.changed, 'TRANSFER_CHANGED', 409, { ...fields, caseId: c.id });
    }
    if (asked === 'declined' && by === actorId) return { caseId: c.id, stage: 'declined' };
    throw refuse(TRANSFER_WORDS.decided, 'TRANSFER_DECIDED', 409, { ...fields, caseId: c.id });
}

/**
 * Decline the case (a compare-and-set on it being open); answers whether this call declined it. Only that call writes the
 * rest: `first` (the post's decision line and its owed notice closed), the request Denied, a sanction's row refused (with
 * People Ops' reason, or TRANSFER_DECLINED_BY_UNIT when a unit lead declined: the lead's reason stays on the case), and the
 * member and the leads told (tellDeclined). A call that lost to a post, a withdrawal, a close or another decline writes
 * nothing, and its caller refuses in words. Every decline comes through here: a lead's answer, and People Ops' answer at a
 * stage or at the post.
 */
async function declineCase(
    organizationId: string, c: TransferCaseRow, req: RequestRow, by: number, why: string, decider: 'lead' | 'people_ops',
    first?: () => Promise<void>,
): Promise<boolean> {
    const now = stampNow();
    const { data, error } = await supabase.from('hr_applications')
        .update({ outcome: 'declined', outcome_reason: why || null, decided_by: by, decided_at: now, updated_at: now })
        .eq('organization_id', organizationId)
        .eq('id', c.id)
        .is('outcome', null)
        .select('id');
    if (error) throw new Error(`transfers: ${error.code ?? 'decline failed'}`);
    if (((data ?? []) as unknown[]).length === 0) {
        log.warn('a transfer was decided meanwhile; the decline left it', { organizationId, caseId: c.id });
        return false;
    }
    if (first) await first();
    await setRequestStatus(organizationId, req.id, 'Denied');
    if (SANCTION_ORIGINS.includes(c.origin ?? '')) {
        await answerSanctionOf(organizationId, c.id, by, 'refused', decider === 'lead' ? TRANSFER_DECLINED_BY_UNIT : (why || 'Declined.'));
    }
    await tellDeclined(organizationId, req.user_id, by, c.origin === 'self' ? OWN_REQUESTS_LINK : OWN_RECORD_LINK, [req.current_unit_id, req.target_unit_id]);
    caseChanged(organizationId, c.id, c.sensitivity);
    return true;
}

/**
 * Tell a declined transfer (fyi, bell only, nobody signalled; generic words, never the reason): the member, at `memberLink`,
 * and each unit's live lead in `units` (leadOf: never the member) who is not the decider, at the member's record. Only about
 * a member who still has a record (not left, not a Client), as the post's lead notices: else nobody is told. Best-effort: a
 * failure is logged and the decline stands.
 */
export async function tellDeclined(
    organizationId: string, memberId: number | null, by: number, memberLink: string, units: ReadonlyArray<number | null>,
): Promise<void> {
    if (!isId(memberId)) return;
    try {
        const standing = await readMemberStanding(organizationId, memberId);
        if (standing.departed || standing.isClient) return;
        const base = {
            organizationId, kind: 'fyi' as const, type: TRANSFER_DECLINED_TYPE, source: TRANSFER_DECLINED_SOURCE,
            push: false as const, signal: 'none' as const,
        };
        if (memberId !== by) {
            await notify({ ...base, to: { users: [memberId] }, category: 'about_me', ...TRANSFER_DECLINED_WORDS.member, link: memberLink });
        }
        const leads = new Set<number>();
        for (const unit of new Set(units)) {
            const lead = await leadOf(organizationId, unit, memberId);
            if (lead !== null && lead !== by) leads.add(lead);
        }
        if (leads.size > 0) {
            await notify({ ...base, to: { users: [...leads] }, category: 'org_business', ...TRANSFER_DECLINED_WORDS.lead, link: recordLinkFor(memberId) });
        }
    } catch (err) {
        log.warn('a declined transfer was not told', { organizationId, err });
    }
}

function answerOf(input: { answer: unknown; reason?: unknown }, fields: Fields): { answer: Answer; why: string } {
    if (!(TRANSFER_ANSWERS as readonly unknown[]).includes(input?.answer)) throw refuse(TRANSFER_WORDS.notADecision, 'TRANSFER_INVALID', 400, fields);
    const why = trimmed(input.reason);
    if (why.length > TRANSFER_REASON_MAX || (input.answer === 'declined' && why.length === 0)) {
        throw refuse(TRANSFER_WORDS.reasonRequired, 'TRANSFER_REASON', 400, fields);
    }
    return { answer: input.answer as Answer, why };
}

/**
 * hr:answer_transfer_stage: the stage's unit's live lead answers it. Anyone who leads neither unit gets ONE 404 (the case is
 * not theirs to learn of); the other unit's lead, a decided case or one waiting on People Ops a 409 in words. `stage` (the
 * lead's Needs you row sends the stage it showed, `losing` or `gaining`) is a compare-and-set: a stage that moved since is a
 * 409 in words with nothing written; absent, the open stage is answered. A stage already declined on a case still open has
 * that decline finished instead (finishDecline), whichever lead answers. The losing unit's lead endorses with comments
 * (`reason`, required there: TRANSFER_COMMENTS 400, nothing written), read by the gaining unit's lead and People Ops.
 */
export async function answerTransferStage(
    organizationId: string, actor: CaseActor, input: { caseId: unknown; answer: unknown; reason?: unknown; stage?: unknown },
): Promise<{ caseId: string; stage: Stage | 'declined' }> {
    assertActor('answerTransferStage', organizationId, actor);
    const fields: Fields = { organizationId, userId: actor.userId };
    const { c, req } = await loadTransfer(organizationId, input?.caseId, fields);
    const [losingLead, gainingLead] = await Promise.all([
        leadOf(organizationId, req.current_unit_id, req.user_id), leadOf(organizationId, req.target_unit_id, req.user_id),
    ]);
    if (actor.userId !== losingLead && actor.userId !== gainingLead) throw refuse(TRANSFER_WORDS.notFound, 'TRANSFER_NOT_FOUND', 404, { ...fields, caseId: c.id });
    const a = answerOf(input, fields);
    const seen = input.stage;
    if (seen !== undefined && seen !== null && seen !== 'losing' && seen !== 'gaining') throw refuse(TRANSFER_WORDS.badInput, 'TRANSFER_INVALID', 400, fields);
    if (c.outcome !== null) throw refuse(TRANSFER_WORDS.decided, 'TRANSFER_DECIDED', 409, fields);
    const declinedAt = declinedStageOf(req);
    if (declinedAt !== null) return finishDecline(organizationId, c, req, declinedAt, actor.userId, a.answer, fields);
    const stage = stageOf(req);
    if (stage === 'post') throw refuse(TRANSFER_WORDS.waitingOnHR, 'TRANSFER_WAITING_HR', 409, fields);
    const owner = stage === 'losing' ? losingLead : gainingLead;
    if (owner !== actor.userId) throw refuse(TRANSFER_WORDS.otherLead, 'TRANSFER_OTHER_LEAD', 409, fields);
    if (typeof seen === 'string' && seen !== stage) throw refuse(TRANSFER_WORDS.changed, 'TRANSFER_CHANGED', 409, fields);
    // The losing unit's lead endorses with their comments, which the gaining unit's lead reads on Needs you: none is a
    // 400, nothing written. The gaining stage's comments stay optional; People Ops' answer and a proposer's own stage
    // (answered at opening) keep their own rules.
    if (stage === 'losing' && a.answer === 'approved' && a.why.length === 0) {
        throw refuse(TRANSFER_WORDS.commentsRequired, 'TRANSFER_COMMENTS', 400, { ...fields, caseId: c.id });
    }
    return applyAnswer(organizationId, c, req, stage, { ...a, by: actor.userId, byPeopleOps: false, owner }, fields);
}

/**
 * hr:answer_transfer_for_lead (hr:manager): People Ops answers the open stage for a unit with no lead, or over its lead with a
 * written reason; at the post it may only decline (posting is hr:post_transfer).
 */
export async function answerTransferForLead(organizationId: string, actor: CaseActor, input: { caseId: unknown; answer: unknown; reason?: unknown }): Promise<{ caseId: string; stage: Stage | 'declined' }> {
    assertActor('answerTransferForLead', organizationId, actor);
    const fields: Fields = { organizationId, userId: actor.userId };
    if (!isCaseId(input?.caseId)) throw refuse(TRANSFER_WORDS.notFound, 'TRANSFER_NOT_FOUND', 404, fields);
    await authorizeCase('answerTransferForLead', organizationId, input.caseId, actor, { anyOf: [TRANSFER_HR_PERMISSION], level: 'full', write: true });
    const { c, req } = await loadTransfer(organizationId, input.caseId, fields);
    const a = answerOf(input, fields);
    if (c.outcome !== null) throw refuse(TRANSFER_WORDS.decided, 'TRANSFER_DECIDED', 409, fields);
    const declinedAt = declinedStageOf(req);
    if (declinedAt !== null) return finishDecline(organizationId, c, req, declinedAt, actor.userId, a.answer, fields);
    const stage = stageOf(req);
    if (stage === 'post') {
        if (a.answer !== 'declined') throw refuse(TRANSFER_WORDS.waitingOnHR, 'TRANSFER_POST_IT', 409, fields);
        // The decision line and the post stage's owed notice closed only once the decline holds the case: a decline that lost
        // to a post (its move made, or missed and the claim given back) writes and closes nothing, and says so in words.
        const name = await memberName(organizationId, actor.userId);
        const declined = await declineCase(organizationId, c, req, actor.userId, a.why, 'people_ops', async () => {
            try {
                await writeLine(organizationId, c.id, {
                    by: actor.userId, action: 'transfer_declined', kind: 'decision', internal: true, message: `Declined by ${name}. Reason: ${a.why}`,
                });
            } catch (err) {
                log.warn('a declined transfer has no declined line', { organizationId, caseId: c.id, err });
            }
            await resolveStage(organizationId, c.id, { by: 'user', userId: actor.userId }, true);
        });
        if (!declined) throw refuse(TRANSFER_WORDS.changed, 'TRANSFER_CHANGED', 409, { ...fields, caseId: c.id });
        return { caseId: c.id, stage: 'declined' };
    }
    const owner = await ownerOf(organizationId, req, stage);
    if (owner !== null && a.why.length === 0) throw refuse(TRANSFER_WORDS.overLead, 'TRANSFER_OVER_LEAD', 400, fields);
    return applyAnswer(organizationId, c, req, stage, { ...a, by: actor.userId, byPeopleOps: true, owner }, fields);
}

// ── The post ─────────────────────────────────────────────────────────────────────

/** The member's holdings of the losing unit's own positions, closed `transferred`: what the post moves them out of. */
async function closeLosingUnitHoldings(organizationId: string, memberId: number, fromUnit: number | null): Promise<Array<{ positionId: number; label: string | null }>> {
    if (!isId(fromUnit)) return [];
    const { data: positions, error: posErr } = await supabase.from('personnel_positions')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('unit_id', fromUnit)
        .order('id', { ascending: true })
        .limit(500);
    if (posErr) throw new Error(`postTransfer: ${posErr.code ?? 'positions read failed'}`);
    const ids = ((positions ?? []) as Array<{ id: number }>).map((p) => p.id);
    if (ids.length === 0) return [];
    const { data: closed, error } = await supabase.from('user_hr_position_history')
        .update({ ended_at: stampNow(), end_reason: TRANSFER_HOLDING_END })
        .eq('organization_id', organizationId)
        .eq('user_id', memberId)
        .is('ended_at', null)
        .in('position_id', ids)
        .select('position_id, position_label');
    if (error) throw new Error(`postTransfer: ${error.code ?? 'holdings write failed'}`);
    return ((closed ?? []) as Array<{ position_id: number; position_label: string | null }>)
        .map((r) => ({ positionId: r.position_id, label: r.position_label }));
}

/**
 * hr:post_transfer (hr:manager): both stages approved, the member still in the unit the request was filed from. The case is
 * claimed first (posted, on it being open); the unit then moves on a compare-and-set, and a move that misses gives the
 * claim back. After it, each logged and never undoing the move: the request Approved, the losing unit's positions left,
 * the record lines (the member and both leads told), the stage notice closed, a sanction's row done.
 */
export async function postTransfer(organizationId: string, actor: CaseActor, caseId: unknown): Promise<{ caseId: string }> {
    assertActor('postTransfer', organizationId, actor);
    const fields: Fields = { organizationId, userId: actor.userId };
    if (!isCaseId(caseId)) throw refuse(TRANSFER_WORDS.notFound, 'TRANSFER_NOT_FOUND', 404, fields);
    await authorizeCase('postTransfer', organizationId, caseId, actor, { anyOf: [TRANSFER_HR_PERMISSION], level: 'full', write: true });
    const { c, req } = await loadTransfer(organizationId, caseId, fields);
    if (c.outcome !== null) throw refuse(TRANSFER_WORDS.decided, 'TRANSFER_DECIDED', 409, fields);
    // A stage declined on an open case (its decline in flight, or its case write failed) is never posted over: the post moves
    // a member only over two approvals. The stage answers are each a compare-and-set on being unanswered, so two read here as
    // approved cannot become a decline before the claim.
    if (declinedStageOf(req) !== null) throw refuse(TRANSFER_WORDS.changed, 'TRANSFER_CHANGED', 409, { ...fields, caseId: c.id });
    if (stageOf(req) !== 'post') throw refuse(TRANSFER_WORDS.waitingOnLeads, 'TRANSFER_WAITING_LEADS', 409, fields);
    if (!approvedToPost(req)) throw refuse(TRANSFER_WORDS.changed, 'TRANSFER_CHANGED', 409, { ...fields, caseId: c.id });
    const memberId = req.user_id;
    const toUnit = req.target_unit_id;
    if (!isId(memberId) || !isId(toUnit)) throw refuse(TRANSFER_WORDS.notFound, 'TRANSFER_NOT_FOUND', 404, fields);
    await assertUnitInOrg(organizationId, toUnit, 'postTransfer');
    const standing = await readMemberStanding(organizationId, memberId);
    if (standing.departed) throw refuse(TRANSFER_WORDS.left, 'TRANSFER_MEMBER_LEFT', 409, fields);
    if (standing.isClient) throw refuse(TRANSFER_WORDS.notMember, 'TRANSFER_NOT_MEMBER', 409, fields);
    const fromUnit = req.current_unit_id;

    const claimedAt = stampNow();
    const { data: claimed, error: claimErr } = await supabase.from('hr_applications')
        .update({ outcome: 'posted', decided_by: actor.userId, decided_at: claimedAt, updated_at: claimedAt })
        .eq('organization_id', organizationId)
        .eq('id', c.id)
        .is('outcome', null)
        .select('id');
    if (claimErr) throw new Error(`postTransfer: ${claimErr.code ?? 'claim failed'}`);
    if (((claimed ?? []) as unknown[]).length === 0) throw refuse(TRANSFER_WORDS.changed, 'TRANSFER_CHANGED', 409, fields);

    // The move: only from the unit the request was filed from (a member moved meanwhile is not moved again).
    let moveQ = supabase.from('users').update({ unit_id: toUnit }).eq('organization_id', organizationId).eq('id', memberId);
    moveQ = fromUnit === null ? moveQ.is('unit_id', null) : moveQ.eq('unit_id', fromUnit);
    const { data: moved, error: moveErr } = await moveQ.select('id');
    const movedNow = !moveErr && ((moved ?? []) as unknown[]).length > 0;
    // A member an officer already moved straight into the target unit: what the transfer asks is done, so it posts with no
    // move (the claim kept). A unit read that fails, or any other unit, gives the claim back as before.
    const alreadyThere = !moveErr && !movedNow && await memberUnitIs(organizationId, memberId, toUnit);
    if (!movedNow && !alreadyThere) {
        const { error: releaseErr } = await supabase.from('hr_applications')
            .update({ outcome: null, decided_by: null, decided_at: null, updated_at: stampNow() })
            .eq('organization_id', organizationId)
            .eq('id', c.id)
            .eq('outcome', 'posted')
            .eq('decided_at', claimedAt);
        if (releaseErr) log.error('a transfer claim was not given back after a failed move', { organizationId, caseId: c.id, code: releaseErr.code });
        if (moveErr) throw new Error(`postTransfer: ${moveErr.code ?? 'move failed'}`);
        throw refuse(TRANSFER_WORDS.unitChanged, 'TRANSFER_UNIT_CHANGED', 409, fields);
    }
    // The unit they left takes its net with it, at once (a move made elsewhere signalled its own).
    if (movedNow) signalCutOff(organizationId, memberId, 'unit_move');

    await setRequestStatus(organizationId, req.id, 'Approved');
    let left: Array<{ positionId: number; label: string | null }> = [];
    try {
        left = await closeLosingUnitHoldings(organizationId, memberId, fromUnit);
    } catch (err) {
        log.warn("a transfer did not close the losing unit's positions", { organizationId, caseId: c.id, err });
    }
    const { data: units } = await supabase.from('units').select('id, name').eq('organization_id', organizationId)
        .in('id', [fromUnit, toUnit].filter(isId)).limit(2);
    const nameOf = new Map(((units ?? []) as Array<{ id: number; name: string | null }>).map((u) => [u.id, u.name ?? null]));
    const base = { organizationId, userId: memberId, actorUserId: actor.userId, source: 'hr_transfer' as const };
    const changes: PersonnelChange[] = [
        // The unit line only for the move this post made (a move made elsewhere wrote its own).
        ...(movedNow ? [{
            ...base, kind: 'unit' as const, fromLabel: fromUnit === null ? null : nameOf.get(fromUnit) ?? null, toLabel: nameOf.get(toUnit) ?? null,
            unitMove: { fromUnitId: fromUnit, toUnitId: toUnit },
        }] : []),
        ...left.map((h) => ({ ...base, kind: 'position' as const, fromLabel: h.label, toLabel: null, fromId: h.positionId, toId: null })),
    ];
    await recordChanges(changes);
    try {
        await writeLine(organizationId, c.id, {
            by: actor.userId, action: TRANSFER_POSTED_ACTION, kind: 'decision', internal: true,
            message: `Posted by ${await memberName(organizationId, actor.userId)}.`,
        });
    } catch (err) {
        log.warn('a posted transfer has no posted line', { organizationId, caseId: c.id, err });
    }
    await resolveStage(organizationId, c.id, { by: 'user', userId: actor.userId }, true);
    if (SANCTION_ORIGINS.includes(c.origin ?? '')) await answerSanctionOf(organizationId, c.id, actor.userId, 'done', '');
    void broadcastToOrg(organizationId, 'user_update', { userId: memberId });
    caseChanged(organizationId, c.id, c.sensitivity);
    return { caseId: c.id };
}

/** Whether the member's unit in the org is `unitId` now. False when it is not, or the read failed (logged by its code). */
async function memberUnitIs(organizationId: string, memberId: number, unitId: number): Promise<boolean> {
    const { data, error } = await supabase.from('users').select('unit_id').eq('organization_id', organizationId).eq('id', memberId).maybeSingle();
    if (error) {
        log.warn("a transfer's missed move could not read the member's unit", { organizationId, code: error.code });
        return false;
    }
    return (data as { unit_id: number | null } | null)?.unit_id === unitId;
}

// ── A post that died after its claim (people_ops_daily) ───────────────────────────

/**
 * A post's claim younger than this may still be in flight: people_ops_daily leaves it. What bounds a live post: the move is
 * the one call after the claim, and the service client sets no timeout of its own (lib/supabaseServer.ts), so undici's
 * defaults end a stalled one: 300 s waiting for the headers, then 300 s idle in the body. A body still trickling is not cut
 * by those; the member-unit read before the give-back is what catches a move that landed late.
 */
export const TRANSFER_POST_STALE_MS = 15 * 60_000;
/** How far back people_ops_daily looks for a post that died after its claim. */
export const TRANSFER_POST_LOOKBACK_MS = 7 * DAY_MS;
const STRANDED_PAGE = 500;
const STRANDED_MAX_PAGES = 20;

type StrandedClaim = { id: string; organization_id: string; decided_at: string };
type StrandedRequest = { case_id: string; organization_id: string; user_id: number | null; target_unit_id: number | null };

/**
 * people_ops_daily: the post claims the case, moves the member, marks the request Approved, writes its `transfer_posted`
 * line and closes the post stage's notice. A run that died between the claim and the move leaves the case posted, its
 * request Pending, the member outside the target unit, no posted line and the notice open. A claim 15 minutes to 7 days
 * old is given back only when all of that holds, on a compare-and-set on the claim as read (posted, its decided_at), so
 * the case waits on its post again and the notice still open asks People Ops. A post that got past the move is never given
 * back, even when the member has moved on since and the best-effort Approved was never written: it wrote its line or
 * closed the notice (a read of either that fails gives nothing back). A member already in the target unit is left posted
 * (the move landed). One id-less `hr_update` per org it changed. Returns the claims given back per org; never throws.
 */
export async function releaseStrandedTransferPosts(orgIds: readonly string[], nowMs: number): Promise<{ byOrg: Map<string, number>; failed: boolean }> {
    const byOrg = new Map<string, number>();
    let failed = false;
    const staleIso = new Date(nowMs - TRANSFER_POST_STALE_MS).toISOString();
    const sinceIso = new Date(nowMs - TRANSFER_POST_LOOKBACK_MS).toISOString();
    try {
        for (const chunk of chunksOf([...orgIds])) {
            const claims: StrandedClaim[] = [];
            let after: string | null = null;
            for (let page = 0; ; page++) {
                if (page >= STRANDED_MAX_PAGES) { log.warn('more posted transfers than one tick reads; the rest wait', { pages: STRANDED_MAX_PAGES }); break; }
                let q = supabase.from('hr_applications')
                    .select('id, organization_id, decided_at')
                    .in('organization_id', [...chunk])
                    .eq('kind', 'transfer')
                    .eq('outcome', 'posted')
                    .lt('decided_at', staleIso)
                    .gte('decided_at', sinceIso);
                if (after !== null) q = q.gt('id', after);
                const { data, error } = await q.order('id', { ascending: true }).limit(STRANDED_PAGE);
                if (error) throw new Error(error.code ?? 'posted transfers read failed');
                const rows = (data ?? []) as StrandedClaim[];
                if (rows.length === 0) break;
                claims.push(...rows);
                after = rows[rows.length - 1].id;
            }
            const claimOf = new Map(claims.map((c) => [c.id, c]));
            for (const ids of chunksOf(claims.map((c) => c.id))) {
                const { data: reqData, error: reqErr } = await supabase.from('hr_transfer_requests')
                    .select('case_id, organization_id, user_id, target_unit_id')
                    .in('organization_id', [...chunk])
                    .in('case_id', [...ids])
                    .eq('status', 'Pending')
                    .limit(STRANDED_PAGE);
                if (reqErr) throw new Error(reqErr.code ?? 'transfer requests read failed');
                const pending = (reqData ?? []) as StrandedRequest[];
                if (pending.length === 0) continue;
                const { data: userData, error: userErr } = await supabase.from('users')
                    .select('id, organization_id, unit_id')
                    .in('organization_id', [...chunk])
                    .in('id', [...new Set(pending.map((r) => r.user_id).filter(isId))])
                    .limit(STRANDED_PAGE);
                if (userErr) throw new Error(userErr.code ?? 'members read failed');
                const unitOf = new Map(((userData ?? []) as Array<{ id: number; organization_id: string; unit_id: number | null }>)
                    .map((u) => [`${u.organization_id}:${u.id}`, u.unit_id]));
                for (const r of pending) {
                    const claim = claimOf.get(r.case_id);
                    if (!claim || claim.organization_id !== r.organization_id || !isId(r.user_id)) continue;
                    const key = `${r.organization_id}:${r.user_id}`;
                    // The member's row unread (gone), or the move landed: left as it is.
                    if (!unitOf.has(key) || unitOf.get(key) === r.target_unit_id) continue;
                    // The post never got past the move: no posted line, and its stage notice still open. Fails closed.
                    const never = await neverPastTheMove(claim.organization_id, claim.id);
                    if (never === null) failed = true;
                    if (never !== true) continue;
                    const { data: back, error: backErr } = await supabase.from('hr_applications')
                        .update({ outcome: null, decided_by: null, decided_at: null, updated_at: new Date(nowMs).toISOString() })
                        .eq('organization_id', claim.organization_id)
                        .eq('id', claim.id)
                        .eq('outcome', 'posted')
                        .eq('decided_at', claim.decided_at)
                        .select('id');
                    if (backErr) { log.warn('a stranded transfer claim was not given back', { organizationId: claim.organization_id, code: backErr.code }); failed = true; continue; }
                    if (((back ?? []) as unknown[]).length > 0) byOrg.set(claim.organization_id, (byOrg.get(claim.organization_id) ?? 0) + 1);
                }
            }
        }
    } catch (err) {
        log.warn('stranded transfer posts could not be read', { err });
        failed = true;
    }
    for (const organizationId of byOrg.keys()) void broadcastToOrg(organizationId, 'hr_update', { kind: 'case' });
    return { byOrg, failed };
}

/** Whether a posted transfer never got past its move: no posted line and its stage notice still open. Null when a read failed. */
async function neverPastTheMove(organizationId: string, caseId: string): Promise<boolean | null> {
    const [line, notice] = await Promise.all([
        supabase.from('hr_application_logs').select('id')
            .eq('organization_id', organizationId)
            .eq('application_id', caseId)
            .eq('action_type', TRANSFER_POSTED_ACTION)
            .limit(1),
        supabase.from('notifications').select('id')
            .eq('organization_id', organizationId)
            .eq('source', TRANSFER_STAGE_SOURCE)
            .eq('source_id', caseId)
            .eq('kind', 'action')
            .is('resolved_at', null)
            .limit(1),
    ]);
    if (line.error || notice.error) {
        log.warn("a stranded transfer's post could not be judged; left posted", { organizationId, code: line.error?.code ?? notice.error?.code });
        return null;
    }
    return ((line.data ?? []) as unknown[]).length === 0 && ((notice.data ?? []) as unknown[]).length > 0;
}

// ── Withdraw, close, the lead changing ───────────────────────────────────────────

/** Who opened a transfer: the member (self), the proposer (staff, lead), or nobody (a sanction's). */
function openerOf(c: TransferCaseRow): number | null {
    if (c.origin === 'self') return isId(c.subject_user_id) ? c.subject_user_id : null;
    if (c.origin === 'staff' || c.origin === 'lead') {
        const n = Number(c.origin_id);
        return isId(n) ? n : null;
    }
    return null;
}

/**
 * hr:withdraw_transfer: whoever opened it withdraws it, at any stage. A sanction's transfer is not withdrawn (it ends posted
 * or declined; its subject is told so in words); anyone else gets ONE 404.
 */
export async function withdrawTransfer(organizationId: string, actor: CaseActor, caseId: unknown): Promise<{ caseId: string }> {
    assertActor('withdrawTransfer', organizationId, actor);
    const fields: Fields = { organizationId, userId: actor.userId };
    const { c, req } = await loadTransfer(organizationId, caseId, fields);
    if (SANCTION_ORIGINS.includes(c.origin ?? '')) {
        if (actor.userId === c.subject_user_id) throw refuse(TRANSFER_WORDS.sanction, 'TRANSFER_SANCTION', 409, fields);
        throw refuse(TRANSFER_WORDS.notFound, 'TRANSFER_NOT_FOUND', 404, { ...fields, caseId: c.id });
    }
    if (openerOf(c) !== actor.userId) throw refuse(TRANSFER_WORDS.notFound, 'TRANSFER_NOT_FOUND', 404, { ...fields, caseId: c.id });
    if (c.outcome !== null) throw refuse(TRANSFER_WORDS.decided, 'TRANSFER_DECIDED', 409, fields);
    const owner = await ownerOf(organizationId, req, stageOf(req));
    const now = stampNow();
    const { data, error } = await supabase.from('hr_applications')
        .update({ outcome: 'withdrawn', decided_by: actor.userId, decided_at: now, updated_at: now })
        .eq('organization_id', organizationId)
        .eq('id', c.id)
        .is('outcome', null)
        .select('id');
    if (error) throw new Error(`withdrawTransfer: ${error.code ?? 'write failed'}`);
    if (((data ?? []) as unknown[]).length === 0) throw refuse(TRANSFER_WORDS.changed, 'TRANSFER_CHANGED', 409, fields);
    await setRequestStatus(organizationId, req.id, 'Cancelled');
    await writeLine(organizationId, c.id, {
        by: actor.userId, action: 'transfer_withdrawn', kind: 'decision', internal: true,
        message: `Withdrawn by ${await memberName(organizationId, actor.userId)}.`,
    });
    await resolveStage(organizationId, c.id, { by: 'user', userId: actor.userId }, owner === null);
    caseChanged(organizationId, c.id, c.sensitivity);
    return { caseId: c.id };
}

/**
 * A sanction's open transfer cancelled because the sanction was overturned (a replacing appeal, or a Dispute that undoes
 * it). Server-internal, never dispatchable: the outcome withdrawn on a compare-and-set (a transfer posted or declined
 * meanwhile matches nothing and stays), the request Cancelled, the case's line, the open stage's notice closed. The caller
 * answers the tracker row. Answers whether this call cancelled it; a transfer that is not a sanction's is refused (never a
 * way round hr:withdraw_transfer).
 */
export async function cancelSanctionTransfer(organizationId: string, caseId: unknown, by: number, reason: string): Promise<boolean> {
    if (!organizationId) throw new Error('cancelSanctionTransfer: organizationId is required');
    if (!isId(by)) throw new Error('cancelSanctionTransfer: the acting member is required');
    const why = trimmed(reason);
    if (why.length < 1 || why.length > TRANSFER_REASON_MAX) throw new Error('cancelSanctionTransfer: a reason is required');
    const fields: Fields = { organizationId, userId: by };
    const { c, req } = await loadTransfer(organizationId, caseId, fields);
    if (!SANCTION_ORIGINS.includes(c.origin ?? '')) throw new Error("cancelSanctionTransfer: not a sanction's transfer");
    if (c.outcome !== null) return false;
    const owner = await ownerOf(organizationId, req, stageOf(req));
    const now = stampNow();
    const { data, error } = await supabase.from('hr_applications')
        .update({ outcome: 'withdrawn', decided_by: by, decided_at: now, updated_at: now })
        .eq('organization_id', organizationId)
        .eq('id', c.id)
        .is('outcome', null)
        .select('id');
    if (error) throw new Error(`cancelSanctionTransfer: ${error.code ?? 'write failed'}`);
    if (((data ?? []) as unknown[]).length === 0) return false;
    await setRequestStatus(organizationId, req.id, 'Cancelled');
    await writeLine(organizationId, c.id, { by, action: 'transfer_withdrawn', kind: 'decision', internal: true, message: why });
    await resolveStage(organizationId, c.id, { by: 'user', userId: by }, owner === null);
    caseChanged(organizationId, c.id, c.sensitivity);
    return true;
}

/** hr:close_case on a transfer (lib/db/hrCases.ts closeCase): refused for a sanction's transfer, before anything is written. */
export async function assertTransferClosable(organizationId: string, caseId: string, fields: Fields): Promise<void> {
    const { c } = await loadTransfer(organizationId, caseId, fields);
    if (SANCTION_ORIGINS.includes(c.origin ?? '')) throw refuse(TRANSFER_WORDS.sanction, 'TRANSFER_SANCTION', 409, fields);
}

/** After hr:close_case closed a transfer: the request Cancelled and the open stage's notice closed. Best-effort. */
export async function afterTransferClosed(organizationId: string, caseId: string, by: CaseResolvedBy): Promise<void> {
    try {
        const { req } = await loadTransfer(organizationId, caseId, { organizationId, caseId });
        const owner = await ownerOf(organizationId, req, stageOf(req));
        await setRequestStatus(organizationId, req.id, 'Cancelled');
        await resolveStage(organizationId, caseId, by, owner === null);
    } catch (err) {
        log.warn('a closed transfer kept its request or notice open', { organizationId, caseId, err });
    }
}

/**
 * A unit's lead changed (lib/db/system.ts updateUnit): every open transfer whose CURRENT stage is that unit's has its notice
 * closed and raised again to the new lead (or People Ops, when the unit has none now). `previousLead` says who the closed
 * notice was for. Best-effort and logged; bounded at TRANSFER_RERAISE_CAP.
 */
export async function reraiseTransferStagesForUnit(organizationId: string, unitId: number, previousLead: number | null): Promise<number> {
    if (!organizationId) throw new Error('reraiseTransferStagesForUnit: organizationId is required');
    if (!isId(unitId)) return 0;
    const { data, error } = await supabase.from('hr_transfer_requests')
        .select(REQUEST_COLS)
        .eq('organization_id', organizationId)
        .eq('status', 'Pending')
        .not('case_id', 'is', null)
        .or(`current_unit_id.eq.${unitId},target_unit_id.eq.${unitId}`)
        .order('created_at', { ascending: true })
        .limit(TRANSFER_RERAISE_CAP);
    if (error) {
        log.warn('a lead change did not re-raise its transfers', { organizationId, unitId, code: error.code });
        return 0;
    }
    let raised = 0;
    for (const req of (data ?? []) as RequestRow[]) {
        const stage = stageOf(req);
        // A stage declined on a case still open is no stage to raise: the next act on it finishes that decline.
        if (stage === 'post' || declinedStageOf(req) !== null || stageUnit(req, stage) !== unitId || !isCaseId(req.case_id)) continue;
        const { data: c } = await supabase.from('hr_applications').select('outcome')
            .eq('organization_id', organizationId).eq('id', req.case_id).maybeSingle();
        if (!c || (c as { outcome: string | null }).outcome !== null) continue;
        const wasPeopleOps = !isId(previousLead) || previousLead === req.user_id;
        await resolveStage(organizationId, req.case_id, { by: 'system', reason: 'lead_changed' }, wasPeopleOps);
        await raiseStage(organizationId, req.case_id, req, stage);
        raised += 1;
    }
    return raised;
}

/**
 * A member who leads units left (lib/db/departure.ts): each unit they still lead on record has its open transfer stages
 * closed and raised again, so a stage owed to them goes to People Ops (a lead who left counts as no lead). Best-effort: a
 * failed read is logged by its code and raises nothing; bounded at TRANSFER_RERAISE_CAP units.
 */
export async function reraiseTransferStagesForLead(organizationId: string, leadId: number): Promise<number> {
    if (!organizationId) throw new Error('reraiseTransferStagesForLead: organizationId is required');
    if (!isId(leadId)) return 0;
    const { data, error } = await supabase.from('units').select('id')
        .eq('organization_id', organizationId)
        .eq('leader_id', leadId)
        .order('id', { ascending: true })
        .limit(TRANSFER_RERAISE_CAP);
    if (error) {
        log.warn('a departing lead did not re-raise their transfers', { organizationId, code: error.code });
        return 0;
    }
    let raised = 0;
    for (const unit of (data ?? []) as Array<{ id: number }>) raised += await reraiseTransferStagesForUnit(organizationId, unit.id, leadId);
    return raised;
}

/** v15's second call (hr:create_application INTERNAL_TRANSFER) finds the member's open transfer instead of filing another. */
export async function openSelfTransferOf(organizationId: string, memberId: number): Promise<string | null> {
    if (!organizationId) throw new Error('openSelfTransferOf: organizationId is required');
    const { data, error } = await supabase.from('hr_applications').select('id')
        .eq('organization_id', organizationId).eq('kind', 'transfer').eq('origin', 'self').eq('subject_user_id', memberId)
        .is('outcome', null).order('created_at', { ascending: false }).limit(1);
    if (error) throw new Error(`openSelfTransferOf: ${error.code ?? 'read failed'}`);
    const row = ((data ?? []) as Array<{ id: string }>)[0];
    return row ? String(row.id) : null;
}
