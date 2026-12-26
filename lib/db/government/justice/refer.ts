// The referral: gov:preview_case and gov:refer_case, both on user:manage:self in the map, so the decision is made HERE
// every time. referCase decides the basis and the kinds it allows: hr a People Ops officer (hr:recruiter) with full,
// writable caseAccess on an open conduct case, not recused and
//            Not by an override; subject the member's Dispute of their own upheld finding within 14 days of decided_at,
//            not already disputed; the case is the finding as written on the record, put by its decider while they hold
//            the casework permission; the entry is named by its id, or by the People Ops case, as the member's own entry
//            of it; party the filer is one of the two parties to a member dispute; seat a live seat with a power (a
//            title-only seat never); an order or election challenge, and removal from office while the court hears
//            removal. Every person a case names is asserted in-org (an ally's id is a SecurityDenial), never on the
//            system Client ROLE ID, never departed, deleted or banned for good. The mode is read strictly; Off and a
//            paused Justice (Government off) refuse before anything is drawn. The bench (./bench.ts) is drawn from the
//            org's live judging seats less recusal; NO_BENCH writes nothing, so a People Ops case never leaves People
//            Ops. gov_open_case writes the case, the draw and the bench in one call under the org's lock (one hearing per
//            subject).

import { randomInt } from 'crypto';
import { supabase, getSystemRoles, isGovernmentEnabled } from '../../common.js';
import { RenderableDenial } from '../../../errors.js';
import { actorHolds, actorIdOf, readLiveSeatsOf } from '../seatAuthority.js';
import { liveSeatHoldersOf, log, permanentlyBannedAmong, type GovActor } from '../internal.js';
import { isCaseId, readCaseAccess } from '../../caseAccess.js';
import { sendToCourt } from '../../hrCases.js';
import { userHoldsPermission } from '../../permissionHolders.js';
import { PEOPLE_OPS_CASEWORK_PERMISSION, UPHELD_OUTCOMES, type RecusalContext } from '../../../peopleOpsContract.js';
import { COURT_FROM_STAGES, COURT_LADDER_STAGE } from '../../../peopleOps.js';
import {
    ALLEGATION_MAX, BASIS_KINDS, BENCH_SIZES, DISPUTE_DAYS, benchForecastWords, caseRef, caseShapeProblem, noBenchWords,
    subjectKey, textFits, JUSTICE_WORDS,
    type DrawRng, type HearingMode, type JusticeCaseKind, type JusticeRefusal,
} from '../../../justice.js';
import { readJusticeSetting, type JusticeSetting } from './mode.js';
import { benchSeatsFor, drawFrom, eligibleJudges } from './bench.js';
import { denialOfRaise, justiceDenial, justiceUnread } from './denial.js';
import { CASE_COLS, FINDING_RECUSAL_COLS, findingRecusalOf, liveBenchOf, mayReadCase, type CaseRead, type CaseRow, type FindingRecusalRow } from './caseRow.js';
import { noticeCaseOpened, noticeTurn } from '../notices.js';
import { relayCase } from './relay.js';
import { stampIfSwitchedOff } from './pause.js';

/** The four bases a member may refer on. */
export const REFERRAL_BASES = ['hr', 'subject', 'party', 'seat'] as const;
export type ReferralBasis = typeof REFERRAL_BASES[number];

export interface ReferralInput {
    basis?: unknown;
    kind?: unknown;
    hrCaseId?: unknown;
    conductRecordId?: unknown;
    targetUserId?: unknown;
    orderId?: unknown;
    electionId?: unknown;
    holderId?: unknown;
    allegation?: unknown;
    inGame?: unknown;
}

/** What a referral resolves to: the columns 029's shape CHECKs read, the subject key and the court's recusal context. */
export interface ReferralSpec {
    basis: ReferralBasis;
    kind: JusticeCaseKind;
    referredById: number;
    putterId: number | null;
    accusedId: number | null;
    otherPartyId: number | null;
    orderId: string | null;
    electionId: number | null;
    holderId: number | null;
    hrCaseId: string | null;
    conductRecordId: number | null;
    subjectKey: string;
    hearingClosed: boolean;
    recusal: RecusalContext;
    /** The subject basis: the finding as written on the record is the case. */
    recordAllegation: string | null;
    /** The subject basis: when its Dispute window shuts, `decided_at` + 14 days, so the record can say it. */
    disputeClosesAt?: string;
}

const DAY_MS = 86_400_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const isBasis = (v: unknown): v is ReferralBasis => typeof v === 'string' && (REFERRAL_BASES as readonly string[]).includes(v);
const CROSS_ORG = { auditEvent: 'authz.cross_org.denied' } as const;

/** The kinds this basis may bring today (a removal only while the court hears removal). */
export function kindsFor(basis: ReferralBasis, setting: Pick<JusticeSetting, 'hearsRemoval'>): JusticeCaseKind[] {
    return BASIS_KINDS[basis].filter((k) => k !== 'office_removal' || setting.hearsRemoval);
}

// ── People a case names ───────────────────────────────────────────────────────────

/**
 * Every person the case names is a live member of THIS org: never on the system Client ROLE ID (by id; a role that
 * cannot be placed is a 503), never deleted, departed or banned for good. One set of words for every refusal, so the
 * answer never says which it was; an id of another org (an ally's) audits as a cross-org denial.
 */
export async function assertNameable(organizationId: string, ids: readonly number[], fields: Record<string, unknown>): Promise<void> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return;
    if (!wanted.every(isId)) throw justiceDenial('CANT_BE_NAMED', fields);
    const [{ data, error }, roles] = await Promise.all([
        supabase.from('users')
            .select('id, role_id, deleted_at, departed_at')
            .eq('organization_id', organizationId)
            .in('id', wanted)
            .limit(wanted.length),
        getSystemRoles(organizationId),
    ]);
    if (error) throw justiceUnread('named', fields);
    const clientRoleId = roles?.client?.id;
    if (typeof clientRoleId !== 'number') throw justiceUnread('named', fields);
    const rows = new Map(((data ?? []) as Array<{ id: number; role_id: number | null; deleted_at: string | null; departed_at: string | null }>)
        .map((u) => [u.id, u] as const));
    for (const id of wanted) {
        const u = rows.get(id);
        if (!u) throw justiceDenial('CANT_BE_NAMED', { ...fields, targetUserId: id }, CROSS_ORG);
        if (u.role_id === clientRoleId || u.deleted_at != null || u.departed_at != null) {
            throw justiceDenial('CANT_BE_NAMED', { ...fields, targetUserId: id });
        }
    }
    let banned: Set<number>;
    try {
        banned = await permanentlyBannedAmong(organizationId, wanted);
    } catch {
        throw justiceUnread('named', fields);
    }
    for (const id of wanted) if (banned.has(id)) throw justiceDenial('CANT_BE_NAMED', { ...fields, targetUserId: id });
}

const referrerOf = (actorId: number) => ({ memberId: actorId, reason: 'referrer' });
const putterOf = (putterId: number | null) => (putterId === null ? [] : [{ memberId: putterId, reason: 'putter' }]);

// ── The four bases ─────────────────────────────────────────────────────────────────

async function resolveHr(organizationId: string, actorId: number, actor: GovActor | undefined, input: ReferralInput, fields: Record<string, unknown>): Promise<ReferralSpec> {
    if (!actorHolds(actor, PEOPLE_OPS_CASEWORK_PERMISSION)) throw justiceDenial('NOT_A_REFERRER', fields);
    if (!isCaseId(input.hrCaseId)) throw justiceDenial('TARGET_GONE', fields);
    const read = await readCaseAccess(organizationId, input.hrCaseId, { userId: actorId, permissions: actor?.permissions ?? [] });
    if (!read) throw justiceDenial('TARGET_GONE', fields, CROSS_ORG);
    const { access, caseRow: row } = read;
    // A case the officer reads withheld is named here by its raw id (the withheld view answers only a handle): the same
    // TARGET_GONE as a missing one, so an id held from elsewhere never learns it is a case (lib/caseHandle.ts).
    if (access.level === 'none' || access.level === 'withheld') throw justiceDenial('TARGET_GONE', fields);
    // Full, writable, and neither recused nor reading by an override: a conflicted officer never sends a case to court.
    if (access.level !== 'full' || !access.canWrite || access.why === 'override' || read.viewer.recusal.length > 0) {
        throw justiceDenial('NOT_A_REFERRER', fields);
    }
    if (row.kind !== 'conduct') throw justiceDenial('NOT_A_REFERRER', fields);
    if (row.ladder_stage === COURT_LADDER_STAGE) throw justiceDenial('CASE_OPEN', fields);
    if (row.outcome !== null || !(COURT_FROM_STAGES as readonly (string | null)[]).includes(row.ladder_stage)) {
        throw justiceDenial('NOT_A_REFERRER', fields);
    }
    const accusedId = row.subject_user_id;
    if (!isId(accusedId)) throw justiceDenial('NOT_A_REFERRER', fields);
    await assertNameable(organizationId, [accusedId], fields);
    return {
        basis: 'hr', kind: 'contested_conduct', referredById: actorId, putterId: actorId, accusedId, otherPartyId: null,
        orderId: null, electionId: null, holderId: null, hrCaseId: row.id, conductRecordId: null,
        subjectKey: subjectKey('member', accusedId),
        // Reading 5: a case from a Restricted or Sealed People Ops case opens closed.
        hearingClosed: row.sensitivity !== 'routine',
        recusal: { ...read.recusalCtx, subjectId: accusedId, extra: [referrerOf(actorId), ...putterOf(actorId)] },
        recordAllegation: null,
    };
}

type ConductEntry = { id: number; user_id: number; case_id: string | null; judgment_id: string | null; withdrawn_at: string | null; reason: string | null };
const CONDUCT_ENTRY_COLS = 'id, user_id, case_id, judgment_id, withdrawn_at, reason';

/**
 * The conduct entry a Dispute names: by its id (the member record), or, from the case file, by the People Ops finding it
 * came from, read as this member's own standing entry of that case only (another member's is nothing to them).
 */
async function disputedEntryOf(organizationId: string, actorId: number, input: ReferralInput, fields: Record<string, unknown>): Promise<ConductEntry> {
    if (input.conductRecordId === undefined && isCaseId(input.hrCaseId)) {
        const { data, error } = await supabase.from('conduct_records').select(CONDUCT_ENTRY_COLS)
            .eq('organization_id', organizationId).eq('case_id', input.hrCaseId).eq('user_id', actorId)
            .is('withdrawn_at', null).is('judgment_id', null)
            .order('id', { ascending: false }).limit(1);
        if (error) throw justiceUnread('named', fields);
        const own = ((data ?? []) as ConductEntry[])[0];
        if (!own) throw justiceDenial('NOT_A_REFERRER', fields);
        return own;
    }
    const conductId = input.conductRecordId;
    if (!isId(conductId)) throw justiceDenial('TARGET_GONE', fields);
    const { data: conduct, error } = await supabase.from('conduct_records')
        .select(CONDUCT_ENTRY_COLS)
        .eq('organization_id', organizationId)
        .eq('id', conductId)
        .maybeSingle();
    if (error) throw justiceUnread('named', fields);
    const entry = conduct as ConductEntry | null;
    if (!entry) throw justiceDenial('TARGET_GONE', fields, CROSS_ORG);
    return entry;
}

async function resolveSubject(organizationId: string, actorId: number, input: ReferralInput, fields: Record<string, unknown>, now: Date): Promise<ReferralSpec> {
    const entry = await disputedEntryOf(organizationId, actorId, input, fields);
    // Only the member the finding is about disputes it, and only a People Ops finding that still stands.
    if (entry.user_id !== actorId || entry.withdrawn_at !== null || entry.judgment_id !== null || !isCaseId(entry.case_id)) {
        throw justiceDenial('NOT_A_REFERRER', fields);
    }
    const { data: hr, error: hrError } = await supabase.from('hr_applications')
        .select(`${FINDING_RECUSAL_COLS}, outcome, decided_at, sensitivity`)
        .eq('organization_id', organizationId)
        .eq('id', entry.case_id)
        .maybeSingle();
    if (hrError) throw justiceUnread('named', fields);
    const finding = hr as unknown as (FindingRecusalRow & { outcome: string | null; decided_at: string | null; sensitivity: string }) | null;
    if (!finding || finding.subject_user_id !== actorId || !(UPHELD_OUTCOMES as readonly (string | null)[]).includes(finding.outcome)
        || !finding.decided_at) {
        throw justiceDenial('NOT_A_REFERRER', fields);
    }
    const decidedMs = Date.parse(finding.decided_at);
    if (!Number.isFinite(decidedMs) || now.getTime() - decidedMs > DISPUTE_DAYS * DAY_MS) throw justiceDenial('DISPUTE_CLOSED', fields);
    // Not already disputed: a hearing on it is the open case; any other but a withdrawn one has been heard.
    const { data: prior, error: priorError } = await supabase.from('government_cases')
        .select('id, state')
        .eq('organization_id', organizationId)
        .eq('basis', 'subject')
        .eq('conduct_record_id', entry.id)
        .neq('state', 'withdrawn')
        .limit(1);
    if (priorError) throw justiceUnread('named', fields);
    const before = ((prior ?? []) as Array<{ state: string }>)[0];
    if (before) throw justiceDenial(before.state === 'hearing' ? 'CASE_OPEN' : 'ALREADY_DISPUTED', fields);
    // Reading 4: put by its decider while they hold People Ops casework; otherwise the record speaks for itself.
    let putterId: number | null = null;
    if (isId(finding.decided_by) && finding.decided_by !== actorId) {
        try {
            if (await userHoldsPermission(organizationId, finding.decided_by, PEOPLE_OPS_CASEWORK_PERMISSION)) putterId = finding.decided_by;
        } catch {
            throw justiceUnread('named', fields);
        }
    }
    const reason = typeof entry.reason === 'string' ? [...entry.reason.trim()].slice(0, ALLEGATION_MAX).join('') : '';
    if (!textFits(reason, ALLEGATION_MAX)) throw justiceDenial('NOT_A_REFERRER', fields);
    // The People Ops case's complainant, statement authors and named members never sit, as on the hr basis; the decision
    // being disputed is the finding, so its decider never sits either. A redraw reads it the same way.
    let fromFinding: Omit<RecusalContext, 'subjectId'>;
    try {
        fromFinding = await findingRecusalOf(organizationId, finding);
    } catch {
        throw justiceUnread('named', fields);
    }
    return {
        basis: 'subject', kind: 'contested_conduct', referredById: actorId, putterId, accusedId: actorId, otherPartyId: null,
        orderId: null, electionId: null, holderId: null, hrCaseId: finding.id, conductRecordId: entry.id,
        subjectKey: subjectKey('member', actorId),
        hearingClosed: finding.sensitivity !== 'routine',
        recusal: { ...fromFinding, subjectId: actorId, extra: [referrerOf(actorId), ...putterOf(putterId)] },
        recordAllegation: reason,
        disputeClosesAt: new Date(decidedMs + DISPUTE_DAYS * DAY_MS).toISOString(),
    };
}

async function resolveParty(organizationId: string, actorId: number, input: ReferralInput, fields: Record<string, unknown>): Promise<ReferralSpec> {
    const target = input.targetUserId;
    if (!isId(target) || target === actorId) throw justiceDenial('CANT_BE_NAMED', fields);
    await assertNameable(organizationId, [target], fields);
    return {
        basis: 'party', kind: 'member_dispute', referredById: actorId, putterId: actorId, accusedId: target, otherPartyId: actorId,
        orderId: null, electionId: null, holderId: null, hrCaseId: null, conductRecordId: null,
        subjectKey: subjectKey('member', target),
        hearingClosed: false,
        recusal: { subjectId: target, complainantId: actorId, statementAuthorIds: [], namedIds: [], extra: [referrerOf(actorId)] },
        recordAllegation: null,
    };
}

async function resolveSeat(
    organizationId: string, actorId: number, input: ReferralInput, setting: JusticeSetting, fields: Record<string, unknown>, now: Date,
): Promise<ReferralSpec> {
    let seats;
    try {
        seats = await readLiveSeatsOf(organizationId, actorId, now.toISOString());
    } catch {
        throw justiceUnread('named', fields);
    }
    // A live seat with a power; a title-only seat never refers.
    if (!seats.some((s) => s.powers.size > 0)) throw justiceDenial('NOT_A_REFERRER', fields);
    const given = [input.orderId, input.electionId, input.holderId].filter((v) => v !== undefined && v !== null).length;
    if (given !== 1) throw justiceDenial('NOT_A_REFERRER', fields);
    const base = {
        basis: 'seat' as const, referredById: actorId, putterId: actorId, otherPartyId: null, hrCaseId: null, conductRecordId: null,
        hearingClosed: false, recordAllegation: null,
    };

    if (input.orderId !== undefined && input.orderId !== null) {
        if (typeof input.orderId !== 'string' || !UUID_RE.test(input.orderId)) throw justiceDenial('TARGET_GONE', fields);
        const { data, error } = await supabase.from('government_orders')
            .select('id, status, issuer_user_id, issuer_position_id')
            .eq('organization_id', organizationId)
            .eq('id', input.orderId)
            .maybeSingle();
        if (error) throw justiceUnread('named', fields);
        const order = data as { id: string; status: string; issuer_user_id: number; issuer_position_id: number } | null;
        if (!order) throw justiceDenial('TARGET_GONE', fields, CROSS_ORG);
        // A draft is its author's alone (the order writers' ONE 404), so it is not there to challenge.
        if (order.status === 'draft') throw justiceDenial('TARGET_GONE', fields);
        let officeHolders: number[];
        try {
            officeHolders = isId(order.issuer_position_id) ? await liveSeatHoldersOf(organizationId, [order.issuer_position_id], now.toISOString()) : [];
        } catch {
            throw justiceUnread('named', fields);
        }
        return {
            ...base, kind: 'order_or_election', accusedId: null, orderId: order.id, electionId: null, holderId: null,
            subjectKey: subjectKey('order', order.id),
            recusal: {
                // Whoever made the decision being challenged: the order's author; its office's live holders too.
                subjectId: order.issuer_user_id, statementAuthorIds: [], namedIds: [], appealedDeciderId: order.issuer_user_id,
                extra: [referrerOf(actorId), ...officeHolders.map((id) => ({ memberId: id, reason: 'order_office' }))],
            },
        };
    }

    if (input.electionId !== undefined && input.electionId !== null) {
        if (!isId(input.electionId)) throw justiceDenial('TARGET_GONE', fields);
        const { data, error } = await supabase.from('government_elections')
            .select('id, status, created_by_id, certified_by_id')
            .eq('organization_id', organizationId)
            .eq('id', input.electionId)
            .maybeSingle();
        if (error) throw justiceUnread('named', fields);
        const election = data as { id: number; status: string; created_by_id: number; certified_by_id: number | null } | null;
        if (!election) throw justiceDenial('TARGET_GONE', fields, CROSS_ORG);
        if (election.status === 'Draft') throw justiceDenial('NOT_A_REFERRER', fields);
        const { data: cands, error: candError } = await supabase.from('government_election_candidates')
            .select('user_id')
            .eq('organization_id', organizationId)
            .eq('election_id', election.id)
            .order('id', { ascending: true })
            .limit(500);
        if (candError || (cands ?? []).length >= 500) throw justiceUnread('named', fields);
        const candidates = ((cands ?? []) as Array<{ user_id: number }>).map((c) => c.user_id).filter(isId);
        return {
            ...base, kind: 'order_or_election', accusedId: null, orderId: null, electionId: election.id, holderId: null,
            subjectKey: subjectKey('election', election.id),
            recusal: {
                // The officers who moved it are "whoever made the decision"; its candidates never sit.
                subjectId: election.created_by_id, statementAuthorIds: [], namedIds: [], appealedDeciderId: election.created_by_id,
                extra: [
                    referrerOf(actorId),
                    ...(isId(election.certified_by_id) ? [{ memberId: election.certified_by_id, reason: 'election_officer' }] : []),
                    ...candidates.map((id) => ({ memberId: id, reason: 'candidate' })),
                ],
            },
        };
    }

    // Removal from office: only while the court hears removal.
    if (!setting.hearsRemoval) throw justiceDenial('NOT_A_REFERRER', fields);
    if (!isId(input.holderId)) throw justiceDenial('TARGET_GONE', fields);
    const { data, error } = await supabase.from('government_position_holders')
        .select('id, user_id, position_id, ended_at, term_ends_at')
        .eq('organization_id', organizationId)
        .eq('id', input.holderId)
        .maybeSingle();
    if (error) throw justiceUnread('named', fields);
    const holder = data as { id: number; user_id: number; position_id: number; ended_at: string | null; term_ends_at: string | null } | null;
    if (!holder) throw justiceDenial('TARGET_GONE', fields, CROSS_ORG);
    const live = holder.ended_at === null && (holder.term_ends_at === null || Date.parse(holder.term_ends_at) > now.getTime());
    if (!live) throw justiceDenial('TARGET_GONE', fields);
    const { data: office, error: officeError } = await supabase.from('government_positions')
        .select('id, archived_at')
        .eq('organization_id', organizationId)
        .eq('id', holder.position_id)
        .maybeSingle();
    if (officeError) throw justiceUnread('named', fields);
    // A holding in an abolished office is refused in words.
    if (!office || (office as { archived_at: string | null }).archived_at !== null) throw justiceDenial('TARGET_GONE', fields);
    if (holder.user_id === actorId) throw justiceDenial('CANT_BE_NAMED', fields);
    await assertNameable(organizationId, [holder.user_id], fields);
    return {
        ...base, kind: 'office_removal', accusedId: holder.user_id, orderId: null, electionId: null, holderId: holder.id,
        subjectKey: subjectKey('seat', holder.id),
        recusal: { subjectId: holder.user_id, statementAuthorIds: [], namedIds: [], extra: [referrerOf(actorId)] },
    };
}

/** Resolve the basis: who may bring it, what it names and the court's recusal context. Every refusal in words. */
export async function resolveReferral(
    organizationId: string, actor: GovActor | undefined, input: ReferralInput, setting: JusticeSetting, now: Date,
): Promise<ReferralSpec> {
    const actorId = actorIdOf(actor, organizationId);
    const fields = { organizationId, userId: actorId, basis: isBasis(input.basis) ? input.basis : null };
    if (!isBasis(input.basis)) throw justiceDenial('NOT_A_REFERRER', fields);
    let spec: ReferralSpec;
    switch (input.basis) {
        case 'hr': spec = await resolveHr(organizationId, actorId, actor, input, fields); break;
        case 'subject': spec = await resolveSubject(organizationId, actorId, input, fields, now); break;
        case 'party': spec = await resolveParty(organizationId, actorId, input, fields); break;
        case 'seat': spec = await resolveSeat(organizationId, actorId, input, setting, fields, now); break;
    }
    // A kind the caller named must be the one the target makes, and one this basis may bring today.
    if (input.kind !== undefined && input.kind !== spec.kind) throw justiceDenial('NOT_A_REFERRER', fields);
    if (!kindsFor(spec.basis, setting).includes(spec.kind)) throw justiceDenial('NOT_A_REFERRER', fields);
    const problem = caseShapeProblem(spec);
    if (problem) throw new Error(`resolveReferral: the case does not fit 029 (${problem})`);
    return spec;
}

/** The members gov_open_case refuses on the bench: the referrer, the one putting the case and the parties. */
const partiesOf = (spec: ReferralSpec): number[] =>
    [spec.referredById, spec.putterId, spec.accusedId, spec.otherPartyId].filter(isId);

/** The mode, strictly, and the switch: Off and a paused Justice (Government off) refuse before anything is read. */
async function openSetting(organizationId: string, fields: Record<string, unknown>): Promise<JusticeSetting & { mode: HearingMode }> {
    const setting = await readJusticeSetting(organizationId);
    if (setting.mode === 'off') throw justiceDenial('JUSTICE_OFF', fields);
    if (!(await isGovernmentEnabled(organizationId))) throw justiceDenial('JUSTICE_PAUSED', fields);
    return setting as JusticeSetting & { mode: HearingMode };
}

/**
 * The case being heard on this subject, with its live bench, or null. Strict, and every failure is the referral's own
 * "Couldn't check who can be named" 503: a hearing's "Couldn't read the case" would say there is one.
 */
async function openCaseOn(organizationId: string, key: string, fields: Record<string, unknown>): Promise<CaseRead | null> {
    const { data, error } = await supabase.from('government_cases')
        .select(CASE_COLS)
        .eq('organization_id', organizationId)
        .eq('subject_key', key)
        .eq('state', 'hearing')
        .limit(1);
    if (error) throw justiceUnread('named', fields);
    const row = ((data ?? []) as unknown as CaseRow[])[0];
    if (!row) return null;
    try {
        return { row, bench: await liveBenchOf(organizationId, row.id) };
    } catch {
        throw justiceUnread('named', fields);
    }
}

/**
 * The one-open-case refusal, by who asks. CASE_OPEN only to a caller who may read that case (in it, or gov:view on an
 * open hearing); anyone else gets the refusal a subject that cannot be brought gets (a member: CANT_BE_NAMED, the words
 * a banned member gets; otherwise TARGET_GONE), so the answer never says a case is there.
 */
function openCaseRefusal(c: CaseRead, spec: ReferralSpec, actor: GovActor | undefined, actorId: number, fields: Record<string, unknown>) {
    if (mayReadCase(c, actor, actorId)) return justiceDenial('CASE_OPEN', fields);
    const audit = { ...fields, caseId: c.row.id };
    return spec.accusedId !== null ? justiceDenial('CANT_BE_NAMED', { ...audit, targetUserId: spec.accusedId }) : justiceDenial('TARGET_GONE', audit);
}

export interface CasePreview {
    mode: HearingMode;
    basis: ReferralBasis;
    kind: JusticeCaseKind;
    /** The kinds this basis may bring today. */
    kinds: JusticeCaseKind[];
    benchSize: number;
    eligibleCount: number;
    /** "N judges can sit; a bench of B will be drawn at random.", or null with the refusal. */
    forecast: string | null;
    refusal: { code: Extract<JusticeRefusal, 'CASE_OPEN' | 'NO_BENCH'>; words: string } | null;
    /** A Dispute (the subject basis): when its window shuts; null for every other basis. */
    disputeClosesAt: string | null;
}

/** gov:preview_case: the kinds, the bench forecast or the refusal, and one open case per subject. Writes nothing. */
export async function previewCase(organizationId: string, actor: GovActor | undefined, input: ReferralInput, now: Date = new Date()): Promise<CasePreview> {
    if (!organizationId) throw new Error('previewCase: organizationId is required');
    const fields = { organizationId, userId: actor?.id ?? null };
    const setting = await openSetting(organizationId, fields);
    const spec = await resolveReferral(organizationId, actor, input, setting, now);
    // Before the bench: a case the caller may not read refuses where a member who cannot be named does.
    const openCase = await openCaseOn(organizationId, spec.subjectKey, fields);
    if (openCase && !mayReadCase(openCase, actor, spec.referredById)) throw openCaseRefusal(openCase, spec, actor, spec.referredById, fields);
    const open = openCase !== null;
    const choice = await eligibleJudges(organizationId, setting.mode, spec.recusal, partiesOf(spec), now);
    const enough = choice.eligible.length >= choice.size;
    const refusal: CasePreview['refusal'] = open
        ? { code: 'CASE_OPEN', words: JUSTICE_WORDS.CASE_OPEN.words }
        : !enough ? { code: 'NO_BENCH', words: noBenchWords(spec.basis) } : null;
    return {
        mode: setting.mode,
        basis: spec.basis,
        kind: spec.kind,
        kinds: kindsFor(spec.basis, setting),
        benchSize: choice.size,
        eligibleCount: choice.eligible.length,
        forecast: refusal === null ? benchForecastWords(choice.eligible.length, choice.size) : null,
        refusal,
        disputeClosesAt: spec.disputeClosesAt ?? null,
    };
}

export interface ReferResult {
    caseId: string;
    ref: string;
    mode: HearingMode;
    benchSize: number;
}

/** A case just opened whose People Ops half could not follow: its fresh rows go, so nothing is left half-referred. */
async function undoOpen(organizationId: string, caseId: string): Promise<void> {
    for (const [table, column] of [['government_case_bench', 'case_id'], ['government_case_draws', 'case_id'], ['government_cases', 'id']] as const) {
        const { error } = await supabase.from(table).delete().eq('organization_id', organizationId).eq(column, caseId);
        if (error) {
            log.error('justice: a case opened without its People Ops half could not be undone', { organizationId, caseId, table, pgCode: error.code });
            return;
        }
    }
}

const ALLEGATION_WORDS = `Say what the case is about, in up to ${ALLEGATION_MAX} characters.`;

/**
 * gov:refer_case. `opts.rng` is a test's only: the draw is crypto.randomInt. The mode and the switch are read before
 * gov_open_case, which reads neither under its lock; a pause landing between the read and the open is caught after it
 * (./pause.ts stampIfSwitchedOff: Government read again under the case lock, and the pause run again while it reads off).
 */
export async function referCase(
    organizationId: string,
    actor: GovActor | undefined,
    input: ReferralInput,
    opts: { rng?: DrawRng; now?: Date } = {},
): Promise<ReferResult> {
    if (!organizationId) throw new Error('referCase: organizationId is required');
    const now = opts.now ?? new Date();
    const actorId = actorIdOf(actor, organizationId);
    const fields = { organizationId, userId: actorId };
    const setting = await openSetting(organizationId, fields);
    // The attestation: the court hears conduct in the game only.
    if (input.inGame !== true) throw justiceDenial('NOT_IN_GAME', fields);
    const spec = await resolveReferral(organizationId, actor, input, setting, now);
    const allegation = spec.recordAllegation ?? (typeof input.allegation === 'string' ? input.allegation.trim() : '');
    if (!textFits(allegation, ALLEGATION_MAX)) {
        throw new RenderableDenial(ALLEGATION_WORDS, {
            auditEvent: 'government.justice.refused', outcome: 'refused', clientCode: 'BAD_ALLEGATION', httpStatus: 400, fields,
        });
    }

    const choice = await eligibleJudges(organizationId, setting.mode, spec.recusal, partiesOf(spec), now);
    const draw = drawFrom(choice, opts.rng ?? ((n) => randomInt(n)));
    // Never a smaller bench, and nothing written: a People Ops case stays with People Ops.
    if (!draw.ok) throw justiceDenial('NO_BENCH', { ...fields, eligible: draw.eligibleCount, needed: draw.needed }, { words: noBenchWords(spec.basis) });
    const bench = (await benchSeatsFor(organizationId, draw.drawn, choice.offices, now)).map(({ memberId, holderId }) => ({ memberId, holderId }));

    const pCase: Record<string, unknown> = {
        kind: spec.kind, mode: setting.mode, basis: spec.basis, referredById: spec.referredById,
        subjectKey: spec.subjectKey, allegation, inGame: true, hearingClosed: spec.hearingClosed,
    };
    for (const [k, v] of Object.entries({
        putterId: spec.putterId, accusedId: spec.accusedId, otherPartyId: spec.otherPartyId, orderId: spec.orderId,
        electionId: spec.electionId, holderId: spec.holderId, hrCaseId: spec.hrCaseId, conductRecordId: spec.conductRecordId,
    })) if (v !== null) pCase[k] = v;
    const { data, error } = await supabase.rpc('gov_open_case', {
        p_org: organizationId,
        p_case: pCase,
        p_draw: { eligible: draw.eligible, recusedCount: choice.recusedCount, bench },
        p_now: now.toISOString(),
    });
    if (error) {
        const denial = denialOfRaise(error, fields);
        if (denial?.clientCode === 'CASE_OPEN') {
            // One hearing per subject: who asks decides whether the refusal may say so. A case gone again by the re-read
            // cannot be placed, so the answer is "couldn't check", never a guess either way.
            const open = await openCaseOn(organizationId, spec.subjectKey, fields);
            if (!open) throw justiceUnread('named', fields);
            throw openCaseRefusal(open, spec, actor, actorId, fields);
        }
        if (denial) throw denial;
        log.error('justice: gov_open_case failed', { organizationId, pgCode: error.code });
        throw new Error('referCase: the case could not be opened');
    }
    const opened = data as { caseId?: unknown; refYear?: unknown; refSeq?: unknown } | null;
    if (!opened || typeof opened.caseId !== 'string' || typeof opened.refYear !== 'number' || typeof opened.refSeq !== 'number') {
        throw new Error('referCase: gov_open_case answered without the case');
    }

    // The People Ops case waits at with_court with its log line. If it moved in between, the case just opened goes
    // again and People Ops' refusal is the answer.
    if (spec.basis === 'hr' && spec.hrCaseId !== null) {
        try {
            await sendToCourt(organizationId, spec.hrCaseId, opened.caseId, actorId);
        } catch (err) {
            await undoOpen(organizationId, opened.caseId);
            throw err;
        }
    }
    // Government switched off between the read and the open: this hearing is stamped like the rest (never fails).
    await stampIfSwitchedOff(organizationId);
    await noticeCaseOpened(organizationId, opened.caseId, [spec.accusedId, spec.otherPartyId].filter(isId), actorId);
    if (isId(spec.putterId)) await noticeTurn(organizationId, opened.caseId, spec.putterId);
    relayCase(organizationId, { id: opened.caseId, hearing_closed: spec.hearingClosed });
    return { caseId: opened.caseId, ref: caseRef(opened.refYear, opened.refSeq), mode: setting.mode, benchSize: BENCH_SIZES[setting.mode] };
}

