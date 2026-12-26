/**
 * A commander or a deputy nominates on the wall (one line of why; nobody is told); a holder of admin:award:commendation
 * issues in the debrief, in the same minute they pay the crew. Every op-scoped entry point runs behind the one write guard
 * (api/actions/operations.ts `phased`), so `hostOrgId` and the operation are the guard's, never a payload's.
 *
 * WHO IS AWARDED. The host org's live members on this roster, never one on the system Client role (by its role id, failing
 * closed: `awardableMembersOf`; a Client has no record to read it on and notify leaves them out). An ally's guest is refused in
 * words, whichever way they are named, and the one sentence never says which id (no answer is a membership oracle). A member who
 * has left, or left this roster, stays out by the read: `liveNominations` and `bulkAwardCommendation` hold it, so no seventh
 * member-gone wire is needed; a member taken off the roster has their nominations closed (`closeNominationsOnLeave`, leaveOperation).
 *
 * A DOUBLE PRESS AWARDS ONCE. The catalogue path through 043's partial index (bulkAwardCommendation). A made award looks for
 * its own earlier row first (same name, value and ribbon: in the catalogue, or already awarded from this operation) so a
 * second press lands on the same commendation and so on the same index. Two officers making the same award in the same
 * instant can each mint a row: two acts, each awarded once.
 *
 * THE NOMINATED ARE TOLD NOTHING. A holder is left out of their own line in both reads here, its words, its nominator and its count.
 *
 * THE VALUE. The catalogue read here goes to award holders alone. Nothing here reaches a member's bundle, the roster or
 * another member's record, and the commendation's operation_uuid leaves only `readOperationAwards` (award holders) and
 * `readMyOperationCommends`.
 */
import { supabase, handleSupabaseError, placedClientRoleId } from './common.js';
import { SecurityDenial, RenderableDenial } from '../errors.js';
import { bulkAwardCommendation, insertAwardCommendation, selfAwardDenial } from './system.js';
import { broadcastOpChange } from './ops.js';
import { isOnRoster, phaseDenial, type OpWriteContext, type OpGuardViewer } from './opPhase.js';
import { operationsReaderOpens } from './opSorties.js';
import { isPersonId } from '../operations/guestProjection.js';
import { debriefLock, OPERATION_PHASE_WORDS } from '../operations/phase.js';
import type { OperationReader } from '../operations/projection.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { citationOf } from '../commendations.js';
import {
    AWARD_ISSUE_CAP, AWARD_WORDS, awardNameOf, citationPrefillOf, nominationWhyOf, nominationWhyProblem, reputationValueOf, ribbonOf,
    type AwardRibbon, type AwardsPendingRow, type OpAwardCatalogueRow, type OpAwardNomination, type OperationAwards, type OpIssuedAward,
} from '../awards.js';
import { OperationStatus } from '../../types.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.opAwards' });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NOMINATION_COLS = 'id, member_id, nominated_by, why, created_at';
const CATALOGUE_COLS = 'id, name, description, icon, image_url, ribbon, reputation_value';
const OP_AWARD_COLS = 'id, user_id, commendation_id, reason, awarded_at, awarded_by, reputation_value';

/** Open nominations one debrief reads (each is one officer's line about one member). */
const NOMINATIONS_MAX = 200;
/** The awards issued from one operation one debrief reads. */
const OP_AWARDS_MAX = 500;
/** The catalogue a debrief offers: PostgREST's ceiling. */
const CATALOGUE_MAX = 1000;
/** Catalogue lines of one name a made award compares itself with. */
const CATALOGUE_NAME_MAX = 50;
/** One page of an operation's awards, when a made award looks for its own row: PostgREST's ceiling. */
const OP_AWARD_PAGE = 1000;
/** Operations the centre rail's block names. */
const PENDING_OPS_MAX = 20;
/** Open nominations the rail's read walks: one page at PostgREST's ceiling; a full page says there may be more. */
const PENDING_ROWS_MAX = 1000;

export type { AwardsPendingRow, OpAwardCatalogueRow, OpAwardNomination, OperationAwards, OpIssuedAward };

const refuse = (words: string, clientCode: string, fields: Record<string, unknown>, httpStatus = 409): RenderableDenial =>
    new RenderableDenial(words, { auditEvent: 'operations.award.refused', outcome: 'refused', clientCode, httpStatus, fields });

/**
 * Of these ids, the ones an award can reach: the host org's live members, none on the system Client role. Throws on a failed read,
 * and when the Client role cannot be placed: nobody can then be told apart from a Client.
 */
async function awardableMembersOf(hostOrgId: string, ids: readonly number[]): Promise<Set<number>> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return new Set();
    const clientRoleId = await placedClientRoleId(hostOrgId);
    if (clientRoleId === null) throw new Error('The members could not be read.');
    const { data, error } = await supabase.from('users')
        .select('id, role_id')
        .eq('organization_id', hostOrgId)
        .is('deleted_at', null)
        .in('id', wanted)
        .limit(wanted.length);
    handleSupabaseError({ error, message: 'The members could not be read.' });
    return new Set(((data ?? []) as Array<{ id: number; role_id: number | null }>).filter((m) => m.role_id !== clientRoleId).map((m) => m.id));
}

// ── Nominate, drop ─────────────────────────────────────────────────────────────────────────────────

/**
 * One line of why for a member of this roster (the handler has held the caller to staff or a deputy). A second press by
 * the same officer is the nomination that stands (043's one-open index). The member is told nothing.
 */
export async function nominateAward(g: Pick<OpWriteContext, 'hostOrgId' | 'operationId'>, rawMember: unknown, rawWhy: unknown, nominatorId: number): Promise<{ nominated: true; already: boolean; nominationId: string | null }> {
    const { hostOrgId, operationId } = g;
    if (!hostOrgId) throw new Error('nominateAward: hostOrgId is required');
    const fields = { organizationId: hostOrgId, operationId };
    // A blank or over-long why is a bad request in words, never a 500 and an error log.
    const whyProblem = nominationWhyProblem(rawWhy);
    if (whyProblem !== null) throw refuse(whyProblem, 'AWARD_WHY', fields, 400);
    const why = nominationWhyOf(rawWhy);
    const notOurs = () => refuse(AWARD_WORDS.nominateNotOurs, 'AWARD_NOT_OUR_MEMBER', fields);
    if (!isPersonId(rawMember)) throw notOurs();
    // The same rule as the press (a reading he can veto): nobody puts their own name forward.
    if (rawMember === nominatorId) throw refuse(AWARD_WORDS.selfNominate, 'AWARD_SELF', fields, 403);
    if (!(await awardableMembersOf(hostOrgId, [rawMember])).has(rawMember)) throw notOurs();
    if (!(await isOnRoster(operationId, rawMember))) throw notOurs();
    const { data, error } = await supabase.from('operation_award_nominations')
        .insert({ organization_id: hostOrgId, operation_id: operationId, member_id: rawMember, nominated_by: nominatorId, why })
        .select('id')
        .maybeSingle();
    if (error?.code === '23505') return { nominated: true, already: true, nominationId: null };
    handleSupabaseError({ error, message: 'The nomination was not saved.' });
    await broadcastOpChange(operationId, hostOrgId);
    return { nominated: true, already: false, nominationId: (data as { id?: string } | null)?.id ?? null };
}

/** The nominations of this operation these ids name, in the host org. A foreign or another op's id is one denial. */
async function assertNominationsOnOperation(hostOrgId: string, operationId: string, raw: readonly unknown[]): Promise<Array<{ id: string; member_id: number | null; state: string }>> {
    const deny = (): SecurityDenial => new SecurityDenial(AWARD_WORDS.nominationGone, {
        auditEvent: 'authz.cross_org.denied',
        fields: { organizationId: hostOrgId, operationId, action: 'operation:award_nomination' },
    });
    if (raw.some((id) => typeof id !== 'string' || !UUID_RE.test(id))) throw deny();
    const ids = [...new Set(raw as string[])];
    if (ids.length === 0) return [];
    const { data, error } = await supabase.from('operation_award_nominations')
        .select('id, operation_id, member_id, state')
        .eq('organization_id', hostOrgId)
        .in('id', ids)
        .limit(ids.length);
    handleSupabaseError({ error, message: 'The nominations could not be read.' });
    const rows = (data ?? []) as Array<{ id: string; operation_id: string; member_id: number | null; state: string }>;
    if (rows.length !== ids.length || rows.some((r) => r.operation_id !== operationId)) throw deny();
    return rows;
}

/** Drop one nomination: a claim on `open`, so a second press and an issue racing it find nothing. */
export async function dropNomination(g: Pick<OpWriteContext, 'hostOrgId' | 'operationId'>, rawId: unknown, actorId: number): Promise<{ dropped: boolean }> {
    const { hostOrgId, operationId } = g;
    if (!hostOrgId) throw new Error('dropNomination: hostOrgId is required');
    const [row] = await assertNominationsOnOperation(hostOrgId, operationId, [rawId]);
    if (row.state !== 'open') return { dropped: false };
    const { data, error } = await supabase.from('operation_award_nominations')
        .update({ state: 'dropped', decided_by: actorId, decided_at: new Date().toISOString() })
        .eq('id', row.id)
        .eq('organization_id', hostOrgId)
        .eq('operation_id', operationId)
        .eq('state', 'open')
        .select('id');
    handleSupabaseError({ error, message: 'The nomination was not dropped.' });
    const dropped = Array.isArray(data) && data.length > 0;
    if (dropped) await broadcastOpChange(operationId, hostOrgId);
    return { dropped };
}

/**
 * The member left this roster: their open nominations on it close (nobody's decision: decided_by stays NULL). Best-effort,
 * as the seat requests beside it in leaveOperation are: a miss stays out of every read through the roster on the issue.
 */
export async function closeNominationsOnLeave(hostOrgId: string, operationId: string, memberId: number): Promise<void> {
    if (!hostOrgId) throw new Error('closeNominationsOnLeave: hostOrgId is required');
    const { error } = await supabase.from('operation_award_nominations')
        .update({ state: 'dropped', decided_at: new Date().toISOString() })
        .eq('organization_id', hostOrgId)
        .eq('operation_id', operationId)
        .eq('member_id', memberId)
        .eq('state', 'open');
    if (error) log.warn('a departing member\'s nominations could not be closed', { organizationId: hostOrgId, operationId, code: error.code });
}

// ── The debrief's read ─────────────────────────────────────────────────────────────────────────────

/** Open nominations of the members an award can reach. Throws on a failed read. */
async function liveNominations(hostOrgId: string, operationId: string): Promise<Array<{ id: string; member_id: number; nominated_by: number | null; why: string; created_at: string }>> {
    const { data, error } = await supabase.from('operation_award_nominations')
        .select(NOMINATION_COLS)
        .eq('organization_id', hostOrgId)
        .eq('operation_id', operationId)
        .eq('state', 'open')
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(NOMINATIONS_MAX);
    handleSupabaseError({ error, message: 'The nominations could not be read.' });
    const rows = (data ?? []) as Array<{ id: string; member_id: number | null; nominated_by: number | null; why: string; created_at: string }>;
    const named = rows.filter((r): r is typeof r & { member_id: number } => isPersonId(r.member_id));
    const live = await awardableMembersOf(hostOrgId, named.map((r) => r.member_id));
    return named.filter((r) => live.has(r.member_id));
}

/** The debrief's Awards panel. The guard has admitted the caller: the host org, the award permission, the operation in full. */
export async function readOperationAwards(g: Pick<OpWriteContext, 'hostOrgId' | 'operationId' | 'op' | 'lock'>, viewer: OpGuardViewer | null | undefined): Promise<OperationAwards> {
    const { hostOrgId, operationId, op, lock } = g;
    if (!hostOrgId) throw new Error('readOperationAwards: hostOrgId is required');
    if (op.status !== OperationStatus.Concluded) {
        throw phaseDenial(OPERATION_PHASE_WORDS.debriefNotOpen, 'OP_DEBRIEF_NOT_OPEN', { operationId, status: op.status, cls: 'read' });
    }
    const [nominations, catalogueRead, awardsRead] = await Promise.all([
        liveNominations(hostOrgId, operationId),
        supabase.from('commendations').select(CATALOGUE_COLS)
            .eq('organization_id', hostOrgId)
            .eq('catalogued', true)
            .order('name').order('id')
            .limit(CATALOGUE_MAX),
        supabase.from('user_commendations').select(OP_AWARD_COLS)
            .eq('operation_uuid', operationId)
            .order('id', { ascending: true })
            .limit(OP_AWARDS_MAX),
    ]);
    handleSupabaseError({ error: catalogueRead.error, message: 'The catalogue could not be read.' });
    handleSupabaseError({ error: awardsRead.error, message: 'The awards could not be read.' });
    const awardRows = (awardsRead.data ?? []) as Array<{ id: number; user_id: number | null; commendation_id: number | null; reason: string; awarded_at: string; awarded_by: number | null; reputation_value: number }>;
    // A THIS OP ONLY award is not in the catalogue: its name and ribbon are read by id, in this org.
    const awardedIds = [...new Set(awardRows.map((a) => a.commendation_id).filter((id): id is number => typeof id === 'number'))];
    const named = new Map<number, { name: string; ribbon: AwardRibbon }>();
    if (awardedIds.length > 0) {
        const { data, error } = await supabase.from('commendations').select('id, name, ribbon')
            .eq('organization_id', hostOrgId)
            .in('id', awardedIds)
            .limit(awardedIds.length);
        handleSupabaseError({ error, message: 'The awards could not be read.' });
        for (const c of (data ?? []) as Array<{ id: number; name: string; ribbon: AwardRibbon }>) named.set(c.id, { name: c.name, ribbon: c.ribbon });
    }
    const prefillSource = { name: op.name, clearanceLevel: op.clearanceLevel, limitingMarkers: op.limitingMarkers, isSpecial: op.isSpecial };
    return {
        open: !lock.locked,
        locksAt: lock.locksAt,
        mayCatalogue: permissionSatisfied(viewer?.permissions, 'admin:config:commendations'),
        citationPrefill: citationPrefillOf(prefillSource),
        nominations: nominations.filter((n) => n.member_id !== viewer?.id).map((n) => ({
            id: n.id, memberId: n.member_id, nominatedBy: n.nominated_by, why: n.why, createdAt: n.created_at,
            citationPrefill: citationPrefillOf(prefillSource, n.why),
        })),
        catalogue: ((catalogueRead.data ?? []) as Array<{ id: number; name: string; description: string | null; icon: string | null; image_url: string | null; ribbon: AwardRibbon; reputation_value: number }>).map((c) => ({
            id: c.id, name: c.name, ribbon: c.ribbon, reputationValue: c.reputation_value,
            ...(c.description ? { description: c.description } : {}),
            ...(c.icon ? { icon: c.icon } : {}),
            ...(c.image_url ? { imageUrl: c.image_url } : {}),
        })),
        awards: awardRows.map((a) => {
            const c = typeof a.commendation_id === 'number' ? named.get(a.commendation_id) : undefined;
            return {
                id: a.id, memberId: a.user_id, commendationId: a.commendation_id, name: c?.name ?? null, ribbon: c?.ribbon ?? null,
                citation: a.reason, awardedAt: a.awarded_at, awardedBy: a.awarded_by, reputationValue: a.reputation_value,
            };
        }),
    };
}

// ── Issue ──────────────────────────────────────────────────────────────────────────────────────────

export interface IssueAwardsInput {
    commendationId?: unknown;
    make?: unknown;
    memberIds?: unknown;
    citation?: unknown;
    nominationIds?: unknown;
}

type AwardMake = { name: string; ribbon: AwardRibbon; value: number; catalogue: boolean };

/**
 * This operation's own THIS OP ONLY row of this make, or null. Read from the operation's awards, never by name across the org:
 * every earlier operation's row of the name is another row, and they must not crowd this one out of a capped read.
 */
async function madeOnOperation(hostOrgId: string, operationId: string, make: AwardMake): Promise<number | null> {
    const awarded = new Set<number>();
    for (let from = 0; ; from += OP_AWARD_PAGE) {
        const { data, error } = await supabase.from('user_commendations')
            .select('commendation_id')
            .eq('operation_uuid', operationId)
            .not('commendation_id', 'is', null)
            .order('id', { ascending: true })
            .range(from, from + OP_AWARD_PAGE - 1);
        handleSupabaseError({ error, message: 'The commendations were not awarded.' });
        const page = (data ?? []) as Array<{ commendation_id: number }>;
        for (const r of page) awarded.add(r.commendation_id);
        if (page.length < OP_AWARD_PAGE) break;
    }
    if (awarded.size === 0) return null;
    const { data, error } = await supabase.from('commendations')
        .select('id')
        .eq('organization_id', hostOrgId)
        .eq('catalogued', false)
        .eq('name', make.name)
        .eq('reputation_value', make.value)
        .eq('ribbon', make.ribbon)
        .in('id', [...awarded])
        .order('id', { ascending: true })
        .limit(1);
    handleSupabaseError({ error, message: 'The commendations were not awarded.' });
    return ((data ?? []) as Array<{ id: number }>)[0]?.id ?? null;
}

/**
 * With no key a make never gets here. The same value and ribbon is this award, reused and awarded through 043's index like any
 * other: an earlier operation's row, or a catalogue line. A catalogue make asks a line, and a hidden row is not one. The
 * name-taken sentence only when they differ.
 */
async function commendationHoldingName(hostOrgId: string, operationId: string, make: AwardMake): Promise<number> {
    const { data, error } = await supabase.from('commendations')
        .select('id, reputation_value, ribbon, catalogued')
        .eq('organization_id', hostOrgId)
        .eq('name', make.name)
        .order('id', { ascending: true })
        .limit(1);
    handleSupabaseError({ error, message: 'The commendations were not awarded.' });
    const row = ((data ?? []) as Array<{ id: number; reputation_value: number; ribbon: string; catalogued: boolean }>)[0];
    // Deleted in the same instant: nothing to compare, so no claim about a value or a ribbon.
    if (!row) throw new Error('The commendations were not awarded.');
    if (row.reputation_value === make.value && row.ribbon === make.ribbon && (row.catalogued || !make.catalogue)) return row.id;
    throw refuse(AWARD_WORDS.nameTaken, 'AWARD_NAME_TAKEN', { organizationId: hostOrgId, operationId });
}

/** A made award's commendation: its own earlier row on a second press, else a new one, else the row a key on the name holds. */
async function commendationForMake(hostOrgId: string, operationId: string, make: AwardMake): Promise<number> {
    if (make.catalogue) {
        // Catalogue lines alone: the org's THIS OP ONLY rows of the name are not lines, and never crowd one out.
        const { data, error } = await supabase.from('commendations')
            .select('id, reputation_value, ribbon')
            .eq('organization_id', hostOrgId)
            .eq('catalogued', true)
            .eq('name', make.name)
            .order('id', { ascending: true })
            .limit(CATALOGUE_NAME_MAX);
        handleSupabaseError({ error, message: 'The commendations were not awarded.' });
        const lines = (data ?? []) as Array<{ id: number; reputation_value: number; ribbon: string }>;
        const line = lines.find((r) => r.reputation_value === make.value && r.ribbon === make.ribbon);
        if (line) return line.id;
        if (lines.length > 0) throw refuse(AWARD_WORDS.nameTaken, 'AWARD_NAME_TAKEN', { organizationId: hostOrgId, operationId });
    } else {
        const own = await madeOnOperation(hostOrgId, operationId, make);
        if (own !== null) return own;
    }
    const minted = await insertAwardCommendation(hostOrgId, { name: make.name, ribbon: make.ribbon, reputationValue: make.value, catalogued: make.catalogue });
    return minted ?? commendationHoldingName(hostOrgId, operationId, make);
}

/**
 * The debrief's press. Everything is asserted before anything is written; the award goes through bulkAwardCommendation (the
 * one writer, one notice call, one value stamp), and the nominations it answers close after it: a failed close leaves them
 * droppable, never the award undone. A person presses this: no threshold awards anything.
 */
export async function issueOperationAwards(
    g: Pick<OpWriteContext, 'hostOrgId' | 'operationId'>,
    input: IssueAwardsInput,
    actor: { id: number; permissions?: string[] | null },
): Promise<{ awarded: number; already: number; skipped: number; commendationId: number; nominationsClosed: number; nominationsLeftOpen: boolean }> {
    const { hostOrgId, operationId } = g;
    if (!hostOrgId) throw new Error('issueOperationAwards: hostOrgId is required');
    const fields = { organizationId: hostOrgId, operationId };

    const citation = citationOf(input.citation);
    const rawMembers = input.memberIds;
    if (!Array.isArray(rawMembers) || rawMembers.length === 0) throw refuse(AWARD_WORDS.pickMembers, 'AWARD_NO_MEMBERS', fields, 400);
    if (rawMembers.length > AWARD_ISSUE_CAP) throw refuse(AWARD_WORDS.tooMany, 'AWARD_TOO_MANY', fields, 400);
    // A guest key (negative), anything that is not a member id, and below any id of another org: the one sentence.
    const notOurs = () => refuse(AWARD_WORDS.notOurs, 'AWARD_NOT_OUR_MEMBER', fields, 403);
    if (rawMembers.some((id) => !isPersonId(id))) throw notOurs();
    const memberIds = [...new Set(rawMembers as number[])];
    // Before a made award could leave a row: nobody raises the total only they see.
    if (memberIds.includes(actor.id)) throw selfAwardDenial(fields);

    const rawNominations = input.nominationIds === undefined ? [] : input.nominationIds;
    if (!Array.isArray(rawNominations) || rawNominations.length > AWARD_ISSUE_CAP * 2) throw refuse(AWARD_WORDS.nominationGone, 'AWARD_NOMINATION_GONE', fields, 400);
    const nominations = await assertNominationsOnOperation(hostOrgId, operationId, rawNominations);

    const makes = input.make !== undefined && input.make !== null;
    const picks = input.commendationId !== undefined && input.commendationId !== null;
    if (makes === picks) throw refuse(AWARD_WORDS.pickAward, 'AWARD_PICK_ONE', fields, 400);
    let make: AwardMake | null = null;
    if (makes) {
        const m = (typeof input.make === 'object' ? input.make : {}) as Record<string, unknown>;
        make = { name: awardNameOf(m.name), ribbon: ribbonOf(m.ribbon), value: reputationValueOf(m.value), catalogue: m.catalogue === true };
        // THIS OP ONLY is the award permission alone; a catalogue line needs its own.
        if (make.catalogue && !permissionSatisfied(actor.permissions, 'admin:config:commendations')) {
            throw new SecurityDenial(AWARD_WORDS.catalogue, { auditEvent: 'authz.permission_denied', fields: { ...fields, action: 'operation:issue_awards' } });
        }
    } else if (!isPersonId(input.commendationId)) {
        throw new SecurityDenial('Commendation does not belong to this organization.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId: hostOrgId, operationId } });
    }

    // Who: an id of another org is the sentence (an ally's guest included), before anything is written.
    const { data: orgRows, error: orgError } = await supabase.from('users').select('id, organization_id').in('id', memberIds).limit(memberIds.length);
    handleSupabaseError({ error: orgError, message: 'The commendations were not awarded.' });
    const orgs = (orgRows ?? []) as Array<{ id: number; organization_id: string }>;
    if (orgs.some((u) => u.organization_id !== hostOrgId)) throw notOurs();
    const { data: roster, error: rosterError } = await supabase.from('operation_participants')
        .select('user_id').eq('operation_id', operationId).in('user_id', memberIds).limit(memberIds.length);
    handleSupabaseError({ error: rosterError, message: 'The commendations were not awarded.' });
    // Who is left: on the roster, live, not a Client; the rest are counted out. Nobody left: refused before a made award could leave a row nobody holds.
    const onRoster = new Set(((roster ?? []) as Array<{ user_id: number }>).map((r) => r.user_id));
    const awardable = await awardableMembersOf(hostOrgId, memberIds.filter((id) => onRoster.has(id)));
    const targets = memberIds.filter((id) => awardable.has(id));
    if (targets.length === 0) throw refuse(AWARD_WORDS.pickMembers, 'AWARD_NO_MEMBERS', fields, 400);

    const commendationId = make ? await commendationForMake(hostOrgId, operationId, make) : input.commendationId as number;
    const result = await bulkAwardCommendation(targets, commendationId, citation, actor.id, hostOrgId, { operationUuid: operationId });

    // Close only what this press answered: an open nomination of a member who now holds the award.
    const holds = new Set<number>([...(result.awardedIds ?? []), ...(result.alreadyIds ?? [])]);
    const closing = nominations.filter((n) => n.state === 'open' && n.member_id !== null && holds.has(n.member_id)).map((n) => n.id);
    let nominationsClosed = 0;
    let nominationsLeftOpen = false;
    if (closing.length > 0) {
        const { data: closed, error: closeError } = await supabase.from('operation_award_nominations')
            .update({ state: 'issued', decided_by: actor.id, decided_at: new Date().toISOString() })
            .eq('organization_id', hostOrgId)
            .eq('operation_id', operationId)
            .eq('state', 'open')
            .in('id', closing)
            .select('id');
        if (closeError) {
            log.warn('nominations stayed open after their award', { organizationId: hostOrgId, operationId, code: closeError.code });
            nominationsLeftOpen = true;
        } else {
            nominationsClosed = Array.isArray(closed) ? closed.length : 0;
        }
    }
    await broadcastOpChange(operationId, hostOrgId);
    return {
        awarded: result.updated,
        already: result.alreadyIds?.length ?? 0,
        skipped: memberIds.length - holds.size,
        commendationId,
        nominationsClosed,
        nominationsLeftOpen,
    };
}

// ── The centre rail's block ────────────────────────────────────────────────────────────────────────

/** One page of a member's own operation awards. */
const MY_COMMENDS_PAGE = 500;
/** Pages read before the count is given up as unreadable (20,000 awards), never cut short. */
const MY_COMMENDS_PAGES_MAX = 40;

/**
 * The month's Flew cell (`ops_my_commends`, 1j "FLEW · 3 COMMENDS"): how many awards the VIEWER took from each operation, on the
 * operations they open in full. The session member's own read, keyed on their id alone: no parameter names anyone, so it can
 * never count a colleague's. Keyset-paged, so the row ceiling never shortens a count; a failed read or one past its ceiling
 * throws, and the cell says Unavailable, never 0.
 */
export async function readMyOperationCommends(organizationId: string, viewer: OperationReader): Promise<{ rows: Array<{ operationId: string; commends: number }> }> {
    if (!organizationId) throw new Error('readMyOperationCommends: organizationId is required');
    if (!isPersonId(viewer.id)) throw new Error('readMyOperationCommends: the viewer has no id');
    const counts = new Map<string, number>();
    let cursor = 0;
    for (let page = 0; ; page++) {
        if (page >= MY_COMMENDS_PAGES_MAX) throw new Error('readMyOperationCommends: past its read ceiling');
        const { data, error } = await supabase.from('user_commendations')
            .select('id, operation_uuid')
            .eq('user_id', viewer.id)
            .not('operation_uuid', 'is', null)
            .gt('id', cursor)
            .order('id', { ascending: true })
            .limit(MY_COMMENDS_PAGE);
        if (error) throw new Error('readMyOperationCommends: the awards could not be read');
        const rows = (data ?? []) as Array<{ id: number; operation_uuid: string | null }>;
        if (rows.length === 0) break;
        for (const r of rows) if (r.operation_uuid) counts.set(r.operation_uuid, (counts.get(r.operation_uuid) ?? 0) + 1);
        cursor = rows[rows.length - 1].id;
    }
    if (counts.size === 0) return { rows: [] };
    const opens = await operationsReaderOpens(organizationId, viewer, [...counts.keys()].sort());
    return { rows: [...counts].filter(([id]) => opens.has(id)).map(([operationId, commends]) => ({ operationId, commends })) };
}

/**
 * AWARDS PENDING (`ops_awards_pending`, 9a): the operations whose debrief is still open with nominations waiting, the ones
 * this reader may open in full (the Operations module's own verdict, as the sortie read holds it), soonest lock first, at
 * most 20. The filter is not all SQL, so it carries no ListMeta: `more` says the list may not be all of it. Throws on any
 * failed read: the block says Unavailable, never 0.
 */
export async function readAwardsPending(organizationId: string, viewer: OperationReader): Promise<{ rows: AwardsPendingRow[]; more: boolean }> {
    if (!organizationId) throw new Error('readAwardsPending: organizationId is required');
    const { data, error } = await supabase.from('operation_award_nominations')
        .select('operation_id, member_id')
        .eq('organization_id', organizationId)
        .eq('state', 'open')
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(PENDING_ROWS_MAX);
    handleSupabaseError({ error, message: 'The nominations could not be read.' });
    const rows = (data ?? []) as Array<{ operation_id: string; member_id: number | null }>;
    if (rows.length === 0) return { rows: [], more: false };
    const live = await awardableMembersOf(organizationId, rows.map((r) => r.member_id).filter(isPersonId));
    const counts = new Map<string, number>();
    for (const r of rows) {
        if (isPersonId(r.member_id) && live.has(r.member_id) && r.member_id !== viewer.id) counts.set(r.operation_id, (counts.get(r.operation_id) ?? 0) + 1);
    }
    const opIds = [...counts.keys()];
    const kept: AwardsPendingRow[] = [];
    const now = Date.now();
    for (let i = 0; i < opIds.length; i += 100) {
        const chunk = opIds.slice(i, i + 100);
        const { data: ops, error: opsError } = await supabase.from('operations')
            .select('id, name, status, debrief_locks_at, active_end_time')
            .eq('organization_id', organizationId)
            .eq('status', OperationStatus.Concluded)
            .in('id', chunk)
            .limit(chunk.length);
        handleSupabaseError({ error: opsError, message: 'The operations could not be read.' });
        const open = ((ops ?? []) as Array<{ id: string; name: string; status: string; debrief_locks_at: string | null; active_end_time: string | null }>)
            .map((o) => ({ o, lock: debriefLock({ status: o.status, debriefLocksAt: o.debrief_locks_at, activeEndTime: o.active_end_time }, now) }))
            .filter((x) => !x.lock.locked);
        if (open.length === 0) continue;
        const opens = await operationsReaderOpens(organizationId, viewer, open.map((x) => x.o.id));
        for (const { o, lock } of open) {
            if (opens.has(o.id)) kept.push({ operationId: o.id, name: o.name, nominations: counts.get(o.id) ?? 0, locksAt: lock.locksAt, closedAt: o.active_end_time });
        }
    }
    kept.sort((a, b) => String(a.locksAt).localeCompare(String(b.locksAt)) || a.operationId.localeCompare(b.operationId));
    return { rows: kept.slice(0, PENDING_OPS_MAX), more: kept.length > PENDING_OPS_MAX || rows.length >= PENDING_ROWS_MAX };
}
