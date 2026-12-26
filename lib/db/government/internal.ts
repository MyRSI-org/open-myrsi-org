
import { supabase, handleSupabaseError, broadcastToOrg, getSystemRoles } from '../common.js';
import { signalCutOff, signalOrgCheck } from '../commsCutSignal.js';
import { SecurityDenial, RenderableDenial, clientRoleUnplacedDenial } from '../../errors.js';
import { isNeverOfficeGrantable } from '../../officeGrants.js';
import { isRetiredPermission } from '../../retiredPermissions.js';
import { namesActorRoleLacks, readReleasedNamesStrict } from '../officeDelegation.js';
import { toUser, toMiniUser } from '../mappers.js';
import type { Tables, NullToUndefined } from '../rows.js';

// Embed shape accepted by toUser (a hydrated user row); reused across mappers.
type UserEmbed = Parameters<typeof toUser>[0];
import {
    GovernmentConfig, GovernmentBranch, GovernmentPosition,
    GovernmentPositionHolder, GovernmentElection, GovernmentElectionCandidate,
    GovernmentLegislation, GovernmentLegislationComment, GovernmentLegislationVote,
    GovernmentMotion,
    GovernmentType, GovernmentBranchType, PositionFillMethod,
    ElectionType, ElectionStatus, LegislationStatus, MotionStatus, ElectionCountOutcome, ElectionFlagReason
} from '../../../types.js';
import { createHmac, scryptSync } from 'crypto';
import { log as baseLog } from '../../log.js';
import { isSeatLive } from '../../governmentReadTime.js';
import { isJusticeMode } from '../../justice.js';
import type { GovernmentUpdateKind } from '../../governmentRealtime.js';

export const log = baseLog.child({ module: 'db.government' });

// ---------------------------------------------------------------------------
// Mappers (snake_case DB rows → camelCase interfaces)
// ---------------------------------------------------------------------------

// Justice's own reader (lib/db/government/justice/mode.ts) reads justice_mode / justice_hears_removal strictly for every
// decision; never "off" for a word it could not read).
export const toGovernmentConfig = (row: NullToUndefined<Tables<'government_configs'>>): GovernmentConfig => ({
    id: row.id,
    organizationId: row.organization_id,
    governmentType: row.government_type as unknown as GovernmentType,
    name: row.name,
    description: row.description || undefined,
    constitutionContent: row.constitution_content || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    tabs: Array.isArray(row.tabs) ? row.tabs.filter((t): t is string => typeof t === 'string') : null,
    justiceMode: isJusticeMode(row.justice_mode) ? row.justice_mode : null,
    justiceHearsRemoval: typeof row.justice_hears_removal === 'boolean' ? row.justice_hears_removal : null,
});

export const toGovernmentBranch = (row: NullToUndefined<Omit<Tables<'government_branches'>, 'archived_at'>>): GovernmentBranch => ({
    id: row.id,
    organizationId: row.organization_id,
    name: row.name,
    branchType: row.branch_type as unknown as GovernmentBranchType,
    description: row.description || undefined,
    sortOrder: row.sort_order,
    icon: row.icon || undefined,
    createdAt: row.created_at,
    positions: undefined, // hydrated separately
});

export const toGovernmentPosition = (row: NullToUndefined<Omit<Tables<'government_positions'>, 'archived_at' | 'archived_by_id' | 'can_judge'>> & { can_judge?: boolean | null }): GovernmentPosition => ({
    id: row.id,
    organizationId: row.organization_id,
    branchId: row.branch_id || undefined,
    name: row.name,
    description: row.description || undefined,
    fillMethod: row.fill_method as unknown as PositionFillMethod,
    termLengthDays: row.term_length_days || undefined,
    maxHolders: row.max_holders,
    icon: row.icon || undefined,
    sortOrder: row.sort_order,
    permissionsGranted: row.permissions_granted || [],
    canProposeLegislation: row.can_propose_legislation,
    canVoteLegislation: row.can_vote_legislation,
    canVetoLegislation: row.can_veto_legislation,
    canCallElections: row.can_call_elections,
    canIssueOrders: row.can_issue_orders || false,
    canJudge: row.can_judge === true,
    createdAt: row.created_at,
    currentHolders: undefined, // hydrated separately
} as GovernmentPosition);

// term_warned_at is the terms job's claim stamp — server-only, never selected for a reader.
export const toGovernmentPositionHolder = (row: NullToUndefined<Omit<Tables<'government_position_holders'>, 'term_warned_at'>> & {
    user?: UserEmbed;
    appointed_by?: UserEmbed;
}): GovernmentPositionHolder => ({
    id: row.id,
    organizationId: row.organization_id,
    positionId: row.position_id,
    userId: row.user_id,
    user: row.user ? toMiniUser(row.user) : undefined,
    appointedById: row.appointed_by_id || undefined,
    appointedBy: row.appointed_by ? toMiniUser(row.appointed_by) : undefined,
    electionId: row.election_id || undefined,
    startedAt: row.started_at,
    termEndsAt: row.term_ends_at || undefined,
    endedAt: row.ended_at || undefined,
    endReason: row.end_reason || undefined,
    createdAt: row.created_at,
});

// ---------------------------------------------------------------------------
// Broadcast helper
// ---------------------------------------------------------------------------

/**
 * Every Government mutation says WHAT changed, id-only: `{ kind, id }` on the staff channel, kind one of structure,
 * election, bill, motion, order, the id the record's (an office's for a seat or an office change; none for a branch, the
 * config or the constitution). An election ballot emits nothing; a bill or motion vote emits its record's id.
 */
export function broadcastGovernmentUpdate(organizationId: string | undefined, kind: GovernmentUpdateKind, id?: number | string | null) {
    broadcastToOrg(organizationId, 'government_update', id === undefined || id === null ? { kind } : { kind, id });
}

// ---------------------------------------------------------------------------
// Office grants: the user_update fan-out
// ---------------------------------------------------------------------------
//
// Offices grant permissions (lib/db/officeGrants.ts), and a member's client holds their permissions until it re-reads its
// own record, which it does on a `user_update` naming them (the existing event, base channel, id-only). So every change
// that can change a member's office grants tells exactly those members: a seat that starts or ends, an office's named
// permissions edited, an office or branch abolished. A change of the org's office policy or of Government's switch is ONE
// admin act that moves every granting office's holders at once: it tells nobody by id (naming them on the base channel,
// which every member and Client joins, would say who sits in a granting office); every client re-reads itself, once, and
// only when a live seat's grants moved. The SERVER never waits on any of this: every request resolves the acting member
// fresh, so a missed signal leaves a stale screen, never a stale gate.

/** The most member ids one chunked `user_update` names (a client reads at most this many off one event). */
export const USER_UPDATE_CHUNK = 100;
/** The most live seats one fan-out read walks (an org's offices hold far fewer). Past it: every client re-reads. */
const FANOUT_SEAT_CAP = 10_000;
const FANOUT_PAGE = 1000;
const FANOUT_IN_CHUNK = 100;

const isPositiveId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/**
 * Refresh these members' clients: `user_update { userIds }` in chunks of USER_UPDATE_CHUNK, however few, which only the named
 * members' clients act on (each re-reads itself; an open record of one re-reads it). Never one `{ userId }` event per member:
 * that form also has every staff tab re-read the member's roster row by id (DataCoreContext), and an office grant moves no
 * roster row, only the member's own permissions. Never a bulk event that sends every client of the org back for the roster.
 */
export function fanOutUserUpdates(organizationId: string | undefined, userIds: readonly number[]): void {
    const ids = [...new Set(userIds.filter(isPositiveId))].sort((a, b) => a - b);
    if (!organizationId || ids.length === 0) return;
    // Every seat, abolition, election, term and restructure funnels here: an office grant gone can take a net, at once.
    // The cut judges each member, so one who only gained keeps everything.
    signalCutOff(organizationId, ids, 'office_grant');
    for (let i = 0; i < ids.length; i += USER_UPDATE_CHUNK) {
        broadcastToOrg(organizationId, 'user_update', { userIds: ids.slice(i, i + USER_UPDATE_CHUNK) });
    }
}

/**
 * Every member's client re-reads ITSELF (`user_update { self: true }`: no id, no roster refetch). Said when the members a
 * change touched could not be read (a stale screen is worse), and for a policy or Government switch change.
 */
export function fanOutEveryone(organizationId: string): void {
    if (!organizationId) return;
    // The office policy moved, Government went off, or nobody could tell who a change touched.
    signalOrgCheck(organizationId, 'office_grant');
    broadcastToOrg(organizationId, 'user_update', { self: true });
}

/** The members on LIVE seats of these offices in this org (liveSeatFilter's rule), keyset-paged. Throws on a failed read. */
export async function liveSeatHoldersOf(organizationId: string, positionIds: readonly number[], nowIso: string = new Date().toISOString()): Promise<number[]> {
    if (!organizationId) throw new Error('liveSeatHoldersOf: organizationId is required');
    const offices = [...new Set(positionIds.filter(isPositiveId))].sort((a, b) => a - b);
    const out = new Set<number>();
    let walked = 0;
    for (let i = 0; i < offices.length; i += FANOUT_IN_CHUNK) {
        const chunk = offices.slice(i, i + FANOUT_IN_CHUNK);
        let cursor = 0;
        for (;;) {
            const { data, error } = await liveSeatFilter(supabase.from('government_position_holders')
                .select('id, user_id')
                .eq('organization_id', organizationId)
                .in('position_id', chunk)
                .gt('id', cursor)
                .order('id', { ascending: true })
                .limit(FANOUT_PAGE), nowIso);
            if (error) throw new Error('Could not read the offices\' holders.');
            const page = (data ?? []) as Array<{ id: number; user_id: number }>;
            if (page.length === 0) break;
            for (const s of page) {
                if (!isPositiveId(s.id) || s.id <= cursor) throw new Error('Could not read the offices\' holders.');
                cursor = s.id;
                if (isPositiveId(s.user_id)) out.add(s.user_id);
            }
            walked += page.length;
            if (walked > FANOUT_SEAT_CAP) throw new Error('Too many seats to read.');
        }
    }
    return [...out].sort((a, b) => a - b);
}

/**
 * Tell everyone on a live seat of these offices: the offices' named permissions changed, or the offices were abolished.
 * Never throws (the change has happened); a holder read that fails tells every member's client to re-read.
 */
export async function fanOutOfficeHolders(organizationId: string, positionIds: readonly number[]): Promise<void> {
    const offices = positionIds.filter(isPositiveId);
    if (!organizationId || offices.length === 0) return;
    try {
        fanOutUserUpdates(organizationId, await liveSeatHoldersOf(organizationId, offices));
    } catch (err) {
        log.warn('office grants: the offices\' holders could not be read; every member re-reads', { organizationId, offices: offices.length, err });
        fanOutEveryone(organizationId);
    }
}

/** A seat that started or ended: who, in which office (null when the site does not know). */
export interface SeatChange { userId: number; positionId: number | null }

/**
 * Tell the members whose office grants a seat change could have changed: those seated in or unseated from an office that
 * NAMES a permission an office could confer (officeConfersGrants, judged on the names and never on the org's switch, so a
 * policy write racing the seat change can never hide it; the policy write tells its own holders). The offices are read
 * HERE, after the seat write: an edit of the office's names that commits in between is either seen by this read or sees
 * the new seat when it tells its own holders. A change with no office id, or an office read that fails, tells the member
 * anyway. Never throws.
 */
export async function fanOutSeatChanges(organizationId: string, changes: readonly SeatChange[]): Promise<void> {
    const valid = changes.filter((c) => isPositiveId(c.userId));
    if (!organizationId || valid.length === 0) return;
    const officeIds = [...new Set(valid.map((c) => c.positionId).filter(isPositiveId))].sort((a, b) => a - b);
    const confers = new Map<number, boolean>();
    let read = true;
    try {
        for (let i = 0; i < officeIds.length; i += FANOUT_IN_CHUNK) {
            const chunk = officeIds.slice(i, i + FANOUT_IN_CHUNK);
            const { data, error } = await supabase.from('government_positions')
                .select('id, permissions_granted')
                .eq('organization_id', organizationId)
                .in('id', chunk)
                .order('id', { ascending: true })
                .limit(FANOUT_IN_CHUNK);
            if (error) { read = false; break; }
            for (const p of (data ?? []) as Array<{ id: number; permissions_granted: string[] | null }>) {
                confers.set(p.id, officeConfersGrants({ permissions_granted: p.permissions_granted }));
            }
        }
    } catch {
        read = false;
    }
    if (!read) log.warn('office grants: the seat change\'s offices could not be read; the members are told anyway', { organizationId, members: valid.length });
    fanOutUserUpdates(organizationId, valid
        .filter((c) => !read || !isPositiveId(c.positionId) || confers.get(c.positionId) !== false)
        .map((c) => c.userId));
}

/** What an office gives under one policy: its named permissions → the ones it grants (∩ released − never − retired, or none). */
export type OfficeGrantsUnder = (named: readonly string[]) => readonly string[];

const sameNames = (a: readonly string[], b: readonly string[]): boolean => {
    const x = new Set(a);
    const y = new Set(b);
    return x.size === y.size && [...x].every((n) => y.has(n));
};

/**
 * The org's office policy, or Government's switch, moved from `before` to `after`. When any LIVE seat sits in a live
 * office whose grants differ between the two, every member's client re-reads itself, once, with no id (fanOutEveryone:
 * the change is one admin act, and naming the holders of granting offices would tell the base channel who they are).
 * Nothing is said when no seat's grants moved. A read that fails tells everyone. Never throws.
 */
export async function fanOutGrantChange(organizationId: string, before: OfficeGrantsUnder, after: OfficeGrantsUnder): Promise<void> {
    if (!organizationId) return;
    try {
        const changed: number[] = [];
        let cursor = 0;
        for (;;) {
            const { data, error } = await supabase.from('government_positions')
                .select('id, permissions_granted')
                .eq('organization_id', organizationId)
                .is('archived_at', null)
                .gt('id', cursor)
                .order('id', { ascending: true })
                .limit(FANOUT_PAGE);
            if (error) throw new Error('Could not read the offices.');
            const page = (data ?? []) as Array<{ id: number; permissions_granted: string[] | null }>;
            if (page.length === 0) break;
            for (const p of page) {
                if (!isPositiveId(p.id) || p.id <= cursor) throw new Error('Could not read the offices.');
                cursor = p.id;
                const named = Array.isArray(p.permissions_granted) ? p.permissions_granted.filter((n): n is string => typeof n === 'string') : [];
                if (named.length > 0 && !sameNames(before(named), after(named))) changed.push(p.id);
            }
            if (changed.length > FANOUT_SEAT_CAP) throw new Error('Too many offices to read.');
        }
        if (changed.length === 0) return;
        const nowIso = new Date().toISOString();
        for (let i = 0; i < changed.length; i += FANOUT_IN_CHUNK) {
            const { data, error } = await liveSeatFilter(supabase.from('government_position_holders')
                .select('id')
                .eq('organization_id', organizationId)
                .in('position_id', changed.slice(i, i + FANOUT_IN_CHUNK))
                .order('id', { ascending: true })
                .limit(1), nowIso);
            if (error) throw new Error('Could not read the offices\' holders.');
            if ((data ?? []).length > 0) {
                fanOutEveryone(organizationId);
                return;
            }
        }
    } catch (err) {
        log.warn('office grants: the policy change\'s offices could not be read; every member re-reads', { organizationId, err });
        fanOutEveryone(organizationId);
    }
}

// ---------------------------------------------------------------------------
// Position holders — column list + appointment. Live HERE (the shared base)
// rather than structure.ts to break the structure.ts ↔ elections.ts import
// cycle: elections' certification reads seats while structure aggregates
// elections into getGovernmentState. Both depend only on internal.
// ---------------------------------------------------------------------------

export const GOV_HOLDER_COLS = 'id, organization_id, position_id, user_id, appointed_by_id, election_id, started_at, term_ends_at, ended_at, end_reason, created_at';

/** The two filter methods the live-seat predicate needs (every PostgREST filter builder has both). */
interface LiveSeatQuery<Q> {
    is(column: string, value: null): Q;
    or(filters: string): Q;
}

/**
 * A seat is LIVE while it has not ended and its recorded term has not passed. `term_ends_at` NULL
 * is open-ended. This is the read-time security boundary: a seat past its term casts no vote,
 * vetoes nothing, issues no order and fills no capacity, whether or not the terms job has written
 * its end down yet. Every holder read that decides something applies it
 * (lib/governmentReadTime.ts `isSeatLive` is the same test in memory).
 */
export function liveSeatFilter<Q extends LiveSeatQuery<Q>>(query: Q, nowIso: string): Q {
    return query.is('ended_at', null).or(`term_ends_at.is.null,term_ends_at.gt."${nowIso}"`);
}

/** When a term that starts at `startMs` ends, for an office's recorded length (null = open-ended). */
export function termEndsAtFor(startMs: number, termLengthDays: number | null | undefined): string | null {
    if (typeof termLengthDays !== 'number' || !Number.isInteger(termLengthDays) || termLengthDays <= 0) return null;
    return new Date(startMs + termLengthDays * 86_400_000).toISOString();
}

// Confirm a client-supplied appointee belongs to the caller's org before granting
// them a government position. data.userId is mapped from the client's targetUserId
// (gov:appoint_holder) and is NOT dispatcher-forced; without this an arbitrary
// cross-org account could be appointed — gaining this org's position
// permissions_granted and leaking its PII via the holder embed. Mirrors
// assertMembersInOrg (requests.ts) / assertHRUsersInOrg (hr.ts).
//
// "In the org" means a LIVE member who is not a Client. A soft-deleted member
// keeps their users row, so the org filter alone let a departed member be seated.
// The Client test is the system Client ROLE ID via getSystemRoles, never a role
// name; the resolver never lets an office grant to a Client, and a Client in
// office is a seat nobody can use. Certification applies the same rule to an
// election's winners through unseatableWinners below.
//
// A member under an active PERMANENT ban is refused too. The ban gate stops them using
// the seat, and the terms job's backstop (govClock.ts closeDepartedSeats) would close it
// within the hour. A temporary or lifted ban does not refuse. The refusal reads like the
// departed case on purpose: the appointer may not be someone who can see bans.
async function assertGovUserInOrg(organizationId: string, userId: number | null | undefined): Promise<void> {
    if (typeof userId !== 'number' || !Number.isFinite(userId)) {
        throw new SecurityDenial('A valid appointee is required.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, userId: userId ?? null },
        });
    }
    const { data } = await supabase.from('users')
        .select('id, role_id, deleted_at')
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (!data) {
        throw new SecurityDenial('Appointee does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, userId },
        });
    }
    if (data.deleted_at != null) {
        throw new SecurityDenial('Appointee does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, targetUserId: userId, reason: 'deleted' },
        });
    }
    // A Client role that cannot be placed refuses the appointment (503, in words): nobody is seated on a guess.
    const clientRoleId = (await getSystemRoles(organizationId))?.client?.id;
    if (typeof clientRoleId !== 'number') throw clientRoleUnplacedDenial({ organizationId, targetUserId: userId });
    if (data.role_id === clientRoleId) {
        throw new SecurityDenial('A client cannot hold a position.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, targetUserId: userId, reason: 'client_role' },
        });
    }
    if ((await permanentlyBannedAmong(organizationId, [userId])).size > 0) {
        throw new SecurityDenial('Appointee does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, targetUserId: userId, reason: 'banned' },
        });
    }
}

/** An `.in()` list this long at most; a member has at most one un-lifted ban, so a chunk's rows fit its limit. */
const BAN_CHUNK = 100;

/**
 * Which of these members are under an active PERMANENT ban in this org (not lifted, no expiry). A
 * temporary ban is not one: it is a lockout, and lifting it restores access. A read error throws,
 * so every guard built on it fails closed. Matched on user_id, as the terms job's backstop matches
 * it.
 */
export async function permanentlyBannedAmong(organizationId: string, userIds: readonly number[]): Promise<Set<number>> {
    if (!organizationId) throw new Error('permanentlyBannedAmong: organizationId is required');
    const ids = [...new Set(userIds.filter((id) => Number.isSafeInteger(id) && id > 0))];
    const out = new Set<number>();
    for (let i = 0; i < ids.length; i += BAN_CHUNK) {
        const { data, error } = await supabase.from('organization_bans')
            .select('user_id')
            .eq('organization_id', organizationId)
            .in('user_id', ids.slice(i, i + BAN_CHUNK))
            .is('lifted_at', null)
            .is('expires_at', null)
            .limit(BAN_CHUNK);
        handleSupabaseError({ error, message: 'Failed to check for bans' });
        for (const b of (data ?? []) as Array<{ user_id: number | null }>) {
            if (b.user_id != null) out.add(b.user_id);
        }
    }
    return out;
}

/**
 * Which of an election's winners can NOT be seated — gone from the org, soft-deleted, on the
 * system Client role, or under an active permanent ban (assertGovUserInOrg's rule, for a list).
 * Certification refuses while any is returned: a winner who left after the count is a result a
 * person voids with a reason, never a seat quietly skipped. A banned winner would be seated only
 * for the terms job to close the seat within the hour, after the incumbent had already been ended
 * to make room. Org-scoped, bounded reads (a winner list is at most max_winners).
 */
export async function unseatableWinners(organizationId: string, userIds: readonly number[]): Promise<number[]> {
    if (!organizationId) throw new Error('unseatableWinners: organizationId is required');
    const invalid = userIds.filter((id) => !(Number.isSafeInteger(id) && id > 0));
    if (invalid.length > 0) return invalid;
    const wanted = [...new Set(userIds)];
    if (wanted.length === 0) return [];
    if (wanted.length > 100) throw new Error('unseatableWinners: at most 100 winners');
    const { data, error } = await supabase.from('users')
        .select('id, role_id, deleted_at')
        .eq('organization_id', organizationId)
        .in('id', wanted)
        .limit(100);
    handleSupabaseError({ error, message: 'Failed to check the winners' });
    // A Client role that cannot be placed throws: certification refuses, and no winner is called seatable on a guess.
    const clientRoleId = (await getSystemRoles(organizationId))?.client?.id;
    if (typeof clientRoleId !== 'number') throw new Error('unseatableWinners: the Client role cannot be placed');
    const banned = await permanentlyBannedAmong(organizationId, wanted);
    const seatable = new Set(((data ?? []) as Array<{ id: number; role_id: number | null; deleted_at: string | null }>)
        .filter((u) => u.deleted_at == null && u.role_id !== clientRoleId && !banned.has(u.id))
        .map((u) => u.id));
    return wanted.filter((id) => !seatable.has(id));
}

/**
 * A position whose holder is chosen by the ELECTORATE, or who holds apex powers.
 *
 * Seating or unseating one of these is not an operational act, so it must not sit
 * behind the operational permission. `gov:manage` ("Manage Governance") is carried
 * by the seeded DISPATCHER role — not an admin — and the seeded templates create
 * Elected apex seats: President (fill_method Elected, canVetoLegislation,
 * canCallElections), Prime Minister, Captain.
 *
 * appointPositionHolder read neither `fill_method` nor the apex flags, and
 * removePositionHolder read nothing but the org. So a Dispatcher could unseat a
 * duly elected head of state — nullifying a completed election with no
 * gov:admin, no electoral step and no record of an apex change — and appoint
 * anyone, including themselves, in their place. `targetUserId` is deliberately not
 * dispatcher-forced, so "anyone" includes the caller.
 *
 * SEATS CARRY THEIR POWERS in every government. A live seat that can vote votes on
 * bills, one that can propose proposes, and so on (./seatAuthority.ts), so hand-seating
 * somebody into ANY seat that carries a power is a grant of authority. The ceiling
 * therefore covers every power a seat can carry: vote, propose, veto, call, issue, and a
 * seat that NAMES a permission an office could ever grant (not denylisted, not retired).
 * It is judged on what the office names, never on what the org has released today: a
 * release, or the switch, flipped later would otherwise turn a seat a Dispatcher filled
 * into a grant gov:admin never made. A Dispatcher (gov:manage) can then seat anyone,
 * themselves included, only into a seat that confers a title and nothing else; there is
 * no separate self-appointment refusal because there is nothing left for one to protect.
 */
// can_issue_orders is an authority of the same class as can_veto_legislation: assertCanIssueOrders (./orders.ts) lets any
// holder of such a seat issue binding org-wide directives. It was missing from the predicate, so seating or unseating an
// order-issuing office stayed at the operational gov:manage tier. can_judge too. A judge seat sits on the bench that decides
// cases, so only gov:admin seats or unseats it; People Ops' vacateSeatBySanction reads this same rule (one apex definition,
// never a Justice copy).
export const APEX_POSITION_COLS = 'max_holders, fill_method, can_vote_legislation, can_propose_legislation, can_veto_legislation, can_call_elections, can_issue_orders, can_judge, permissions_granted';

/** The office fields the apex predicate reads (APEX_POSITION_COLS). */
export interface ApexPositionFields {
    fill_method?: string | null;
    can_vote_legislation?: boolean | null;
    can_propose_legislation?: boolean | null;
    can_veto_legislation?: boolean | null;
    can_call_elections?: boolean | null;
    can_issue_orders?: boolean | null;
    can_judge?: boolean | null;
    permissions_granted?: readonly string[] | null;
}

export interface GovActor {
    id?: number;
    /** The actor's ROLE id: the delegation rule reads the role's grants by it (never `permissions`, which carries offices'). */
    roleId?: number | null;
    permissions?: readonly string[];
}

const hasGovPerm = (actor: GovActor | undefined, perm: string): boolean =>
    Array.isArray(actor?.permissions) && actor.permissions.includes(perm);

/**
 * Does the office NAME a permission an office could ever confer? Shape-valid, not on the never-grantable list, not
 * retired. Judged on the names alone, never on the org's released list or its switch: what is released can change after
 * a seat is filled, and a seat a Dispatcher filled must never become a grant by a later release.
 */
export function officeConfersGrants(position: ApexPositionFields): boolean {
    return (Array.isArray(position.permissions_granted) ? position.permissions_granted : []).some((n) =>
        typeof n === 'string' && !isNeverOfficeGrantable(n) && !isRetiredPermission(n));
}

// Exported ONLY so lib/db/government/elections.ts can gate election creation on the
// identical predicate — two copies of an apex definition is how the two halves of a
// ceiling drift apart. elections.ts already imports from here; nothing here imports
// from it, so there is no cycle.
export function isApexPosition(position: ApexPositionFields): boolean {
    return position.fill_method === 'Elected'
        || position.can_vote_legislation === true
        || position.can_propose_legislation === true
        || position.can_veto_legislation === true
        || position.can_call_elections === true
        || position.can_issue_orders === true
        || position.can_judge === true
        || officeConfersGrants(position);
}

/**
 * Hand-seating or unseating an office that carries power requires `gov:admin` ("Configure
 * Government Structure"), not the operational `gov:manage`.
 *
 * Deliberately a HIGHER PERMISSION rather than an outright refusal: interim
 * appointments into an elected seat are a real workflow (a resignation before a
 * by-election), and the codebase's own by-election support implies it. Removing
 * the capability would break governance; moving it above the operational tier
 * removes it from the Dispatcher default while leaving it available to an admin.
 *
 * Fails CLOSED: an unresolvable actor is denied.
 */
/** What a Dispatcher hears when they try to seat or unseat an office that carries power. */
export const APEX_SEAT_WORDS = 'Only a government administrator may seat or unseat an office that carries power.';

/** What an election for such an office hears: called (a 403) or certified (a 409, the officer's way out named). */
export const NOT_ELECTABLE_WORDS = 'An election can only fill an office whose fill method is Elected, and this one carries power.';
export const NOT_ELECTABLE_CERTIFY_WORDS = 'This office carries power and is not filled by election, so this result cannot seat anyone. Void it with a reason.';

export async function assertCanChangeApexHolder(
    actor: GovActor | undefined,
    position: ApexPositionFields,
    organizationId: string,
    positionId: number | null | undefined,
    fnName: string,
): Promise<void> {
    if (!isApexPosition(position)) return;
    if (hasGovPerm(actor, 'gov:admin')) return;
    // In words, as a 403 (never a 500): the officer is told who can.
    throw new RenderableDenial(APEX_SEAT_WORDS, {
        auditEvent: 'authz.apex_office.denied',
        clientCode: 'APEX_OFFICE',
        httpStatus: 403,
        fields: {
            organizationId,
            actorUserId: actor?.id ?? null,
            positionId: positionId ?? null,
            fillMethod: position.fill_method ?? null,
        },
    });
}

/** What an appointer hears when the seat would give a permission their role lacks. */
export const SEAT_GIVES_UNHELD_WORDS = "This office gives a permission your role doesn't have, so you can't seat anyone in it. An Admin can.";
/** What a gov:admin hears when switching such an office to Elected would hand its seats to the electorate. */
export const ELECT_GIVES_UNHELD_WORDS = "This office gives a permission your role doesn't have, so you can't open it to election. An Admin can.";
/** What an electoral officer hears when certifying a result would seat someone in such an office. */
export const CERTIFY_GIVES_UNHELD_WORDS = "This office gives a permission your role doesn't have, so you can't certify its result. An Admin can.";

/**
 * The three doors through which a seat in an office can be handed out: by hand, by making the office one the electorate
 * fills, and by certifying a result. The delegation rule is the same at each; only the words and the audit reason differ.
 */
export type SeatingAct = 'seat' | 'elect' | 'certify';
const SEATING_ACT_WORDS: Record<SeatingAct, { words: string; reason: string }> = {
    seat: { words: SEAT_GIVES_UNHELD_WORDS, reason: 'seat_not_held' },
    elect: { words: ELECT_GIVES_UNHELD_WORDS, reason: 'elect_not_held' },
    certify: { words: CERTIFY_GIVES_UNHELD_WORDS, reason: 'certify_not_held' },
};

/**
 * The delegation rule at every seating (lib/db/officeDelegation.ts). A seat gives what its office names ∩ the org's
 * released list, read as stored whatever the switch says (turned on later, the seat keeps what it holds), so an actor
 * whose ROLE lacks a permission the seat would give may not seat anyone in it, themselves included, unless they hold
 * the org's system Admin role (by id). It is asked at the hand seating (`seat`), when an office is switched to Elected
 * (`elect`: the electorate then fills it) and when a result is certified (`certify`: the certify is the seating), so no
 * door hands out through an office what the hand seating would refuse. An office that names nothing grantable asks
 * nothing, and unseating stays open. Refused in words (403) before any write; a read that fails refuses (throws).
 */
export async function assertMaySeatWithGrants(
    actor: GovActor | undefined,
    position: ApexPositionFields,
    organizationId: string,
    positionId: number | null | undefined,
    act: SeatingAct = 'seat',
): Promise<void> {
    const named = (Array.isArray(position.permissions_granted) ? position.permissions_granted : [])
        .filter((n): n is string => typeof n === 'string' && !isNeverOfficeGrantable(n) && !isRetiredPermission(n));
    if (named.length === 0) return;
    const lacking = await namesActorRoleLacks(organizationId, actor, named);
    if (lacking.length === 0) return;
    const released = new Set(await readReleasedNamesStrict(organizationId));
    if (!lacking.some((n) => released.has(n))) return;
    const said = SEATING_ACT_WORDS[act];
    throw new RenderableDenial(said.words, {
        auditEvent: 'authz.office_grant.denied',
        clientCode: 'SEAT_GIVES_UNHELD',
        httpStatus: 403,
        fields: { organizationId, actorUserId: actor?.id ?? null, positionId: positionId ?? null, reason: said.reason },
    });
}

/**
 * Which seats the ELECTORATE may fill: an office whose fill_method is exactly 'Elected', or one
 * that carries no apex power at all (an informal ballot for an ordinary post). An apex office
 * that is NOT Elected is refused whoever certifies (a 409 in words naming the way out: void it),
 * so it fails CLOSED.
 *
 * The clock only counts, and certification (elections.ts certifyElection, one atomic SQL
 * function) is the only way a result becomes a seat. The rule moved with it, unchanged.
 *
 *   - gov:create_election is gated on gov:electoral_officer, a seeded DISPATCHER default, so
 *     an officer could call a one-candidate election for a vacant APPOINTED apex office (CEO,
 *     Commander-in-Chief), vote for themselves and be seated with no gov:admin in the chain.
 *     Keying on "arrived by election" is not enough; the question is WHICH SEAT.
 *   - The match is `=== 'Elected'` exactly: fill_method is free-form text written straight from
 *     the client, so 'elected', '' or an unknown value must deny, and NULL never matches.
 */
export async function assertElectorateMayFill(
    position: ApexPositionFields,
    organizationId: string,
    positionId: number | null | undefined,
    fnName: string,
): Promise<void> {
    if (position.fill_method === 'Elected' || !isApexPosition(position)) return;
    // No actor, so fail closed whoever certifies (gov:admin included: a hand seating is the way to fill such a seat).
    // A 409 in words that names the way out, never the hand-seating ceiling's 403 or a 500.
    throw new RenderableDenial(NOT_ELECTABLE_CERTIFY_WORDS, {
        auditEvent: 'authz.apex_office.denied',
        clientCode: 'NOT_ELECTABLE',
        httpStatus: 409,
        fields: { organizationId, positionId: positionId ?? null, fillMethod: position.fill_method ?? null, fn: fnName },
    });
}

/** An open seat as the capacity, already-holds and certification reads see it. */
export interface OpenSeat {
    id: number;
    user_id: number;
    started_at: string;
    term_ends_at: string | null;
}

/** More open rows than this for one office means the read cannot be trusted to be whole. */
const OPEN_SEAT_READ_CAP = 500;

/**
 * The LIVE seats of one office, oldest first. Read as the open rows (`ended_at IS NULL`) and
 * filtered by isSeatLive in memory — the same predicate liveSeatFilter applies in SQL — because
 * the caller needs the rows, not only a count. A full page is refused rather than trusted: a
 * capacity decision on a trimmed list would over-fill the office.
 */
export async function readLiveSeats(organizationId: string, positionId: number, nowMs: number): Promise<OpenSeat[]> {
    if (!organizationId) throw new Error('readLiveSeats: organizationId is required');
    const { data, error } = await supabase.from('government_position_holders')
        .select('id, user_id, started_at, term_ends_at')
        .eq('position_id', positionId)
        .eq('organization_id', organizationId)
        .is('ended_at', null)
        .order('started_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(OPEN_SEAT_READ_CAP);
    handleSupabaseError({ error, message: 'Failed to read the office\'s seats' });
    const rows = (data ?? []) as OpenSeat[];
    if (rows.length >= OPEN_SEAT_READ_CAP) throw new Error('This office has too many open seats to check. Close the old ones first.');
    return rows.filter((r) => isSeatLive(r, nowMs));
}

export async function appointPositionHolder(
    data: Partial<GovernmentPositionHolder>,
    organizationId: string,
    actor?: GovActor,
): Promise<GovernmentPositionHolder | null> {
    // BOLA: validate the appointee is a member of THIS org before any write (see
    // assertGovUserInOrg). Runs first so a forged targetUserId never reaches the insert.
    await assertGovUserInOrg(organizationId, data.userId);

    // Check current holder count doesn't exceed max_holders
    const { data: position } = await supabase.from('government_positions')
        .select(`${APEX_POSITION_COLS}, term_length_days, archived_at`).eq('id', data.positionId).eq('organization_id', organizationId).single();
    if (!position) throw new Error('Position not found');

    // Apex ceiling, before any write and before the capacity checks — a denial here must not
    // depend on whether the seat happens to be full. A hand appointment has NO election
    // exemption: the electorate's seats are filled by certification (assertElectorateMayFill).
    await assertCanChangeApexHolder(actor, position, organizationId, data.positionId, 'appointPositionHolder');
    // Nor may the appointer hand out, through the seat, a permission their own role lacks.
    await assertMaySeatWithGrants(actor, position, organizationId, Number(data.positionId) || null);

    // The seat rules are the DATABASE's. These reads only answer the common cases in words before the write; the
    // trigger's refusal is mapped to the same words below, so a race lands on the same 409.
    const fields = { positionId: Number(data.positionId) || null, targetUserId: data.userId ?? null };
    if (position.archived_at != null) throw seatRuleDenial('office_archived', organizationId, fields);
    // Capacity and "already holds" count LIVE seats. A seat past its recorded term is not
    // held, whether or not the terms job has written its end yet.
    const nowMs = Date.now();
    const seats = await readLiveSeats(organizationId, Number(data.positionId), nowMs);
    if (seats.some((s) => s.user_id === data.userId)) throw seatRuleDenial('already_holds', organizationId, fields);
    if (seats.length >= position.max_holders) throw seatRuleDenial('office_full', organizationId, fields);

    const payload = {
        organization_id: organizationId,
        position_id: data.positionId,
        user_id: data.userId,
        appointed_by_id: data.appointedById || null,
        election_id: data.electionId || null,
        // The term is recorded at seating, from the office's recorded length. Legacy holders
        // are never back-filled.
        term_ends_at: termEndsAtFor(nowMs, position.term_length_days),
    };
    const { data: result, error } = await supabase.from('government_position_holders')
        .insert(payload).select(GOV_HOLDER_COLS).single();
    throwIfSeatRule(error, organizationId, fields);
    handleSupabaseError({ error, message: 'Failed to appoint position holder' });
    // A seat in an office that names a grantable permission may give the appointee new permissions; their client
    // re-reads itself. The office's names are read again AFTER the seat (fanOutSeatChanges): an edit of them that landed
    // between the read above and the seat would otherwise tell its holders without this one.
    await fanOutSeatChanges(organizationId, [{ userId: Number(data.userId), positionId: fields.positionId }]);
    broadcastGovernmentUpdate(organizationId, 'structure', fields.positionId);
    return result ? toGovernmentPositionHolder(result as unknown as Parameters<typeof toGovernmentPositionHolder>[0]) : null;
}

// ---------------------------------------------------------------------------
// The seat rules' refusals, in words, as 409s
// ---------------------------------------------------------------------------

export type SeatRule = 'office_full' | 'one_seat_per_chamber' | 'office_archived' | 'already_holds'
    | 'office_over_size' | 'office_in_use' | 'branch_in_use' | 'office_not_found' | 'branch_archived' | 'branch_not_found';

/** What each refusal says, and its code. `certify` words speak to the officer certifying a result. */
const SEAT_RULES: Readonly<Record<SeatRule, { code: string; words: string; certify?: string }>> = Object.freeze({
    office_full: {
        code: 'OFFICE_FULL',
        words: 'This office is full. End a term or remove a holder first.',
        // Certify ends the seats it replaces before it seats the winners, so a full office there is a race.
        certify: 'The office changed while you certified it. Reload and try again.',
    },
    one_seat_per_chamber: {
        code: 'ONE_SEAT_PER_CHAMBER',
        words: 'They already hold a seat in this chamber. A member holds one seat in each chamber.',
        certify: 'A winner already holds another seat in this chamber. Void it with a reason, or end that seat first.',
    },
    office_archived: {
        code: 'OFFICE_ARCHIVED',
        words: 'This office was abolished. Nobody can be seated in it.',
        certify: 'This office was abolished. Void it with a reason.',
    },
    already_holds: {
        code: 'ALREADY_HOLDS',
        words: 'They already hold this office.',
        // A re-elected incumbent is ended and seated again in the one call, so this too is a race.
        certify: 'The office changed while you certified it. Reload and try again.',
    },
    office_over_size: { code: 'OFFICE_OVER_SIZE', words: 'That is fewer seats than this office has holders. End some of their seats first.' },
    office_in_use: { code: 'OFFICE_IN_USE', words: 'This office still has holders. End their seats first.' },
    branch_in_use: { code: 'BRANCH_IN_USE', words: 'This branch still has offices. Move or abolish its offices first.' },
    office_not_found: { code: 'OFFICE_NOT_FOUND', words: 'That office no longer exists.' },
    branch_archived: { code: 'BRANCH_ARCHIVED', words: 'That branch was abolished. Choose a live branch.' },
    branch_not_found: { code: 'BRANCH_NOT_FOUND', words: 'That branch no longer exists.' },
});

/** The seat rule a database error is, or null (P0001 with one of the rule names as its message). */
export function seatRuleOf(error: { code?: string; message?: string } | null | undefined): SeatRule | null {
    if (!error || error.code !== 'P0001') return null;
    const name = (error.message ?? '').trim();
    return Object.prototype.hasOwnProperty.call(SEAT_RULES, name) ? name as SeatRule : null;
}

/** A seat rule as a 409 in words (one audit record, ids only). */
export function seatRuleDenial(rule: SeatRule, organizationId: string, fields: Record<string, unknown> = {}, context?: 'certify'): RenderableDenial {
    const r = SEAT_RULES[rule];
    return new RenderableDenial((context === 'certify' && r.certify) || r.words, {
        auditEvent: 'government.seat_rule.refused',
        outcome: 'refused',
        clientCode: r.code,
        httpStatus: 409,
        fields: { organizationId, rule, ...fields },
    });
}

/** Throws the seat rule's 409 when `error` is one; otherwise returns and the caller's own handling runs. */
export function throwIfSeatRule(error: { code?: string; message?: string } | null | undefined, organizationId: string, fields: Record<string, unknown> = {}, context?: 'certify'): void {
    const rule = seatRuleOf(error);
    if (rule) throw seatRuleDenial(rule, organizationId, fields, context);
}

/**
 * Why a departing member's seats ended. GENERIC on purpose: any `hr:view` holder (a
 * Member default) can read a member's position history, `end_reason` included, so a
 * reason of 'banned' would tell the whole org about a ban. 'org_left' = the member
 * deleted their account; 'removed' = a permanent ban OR an ordinary unseat
 * (gov:remove_holder writes the same token), so the two rows cannot be told apart.
 */
export type VacateReason = 'org_left' | 'removed';
const VACATE_REASONS: readonly VacateReason[] = ['org_left', 'removed'];

/** How many of one member's lapsed-but-unrecorded seats one vacate closes (a member holds few). */
const VACATE_LAPSED_CAP = 100;

/**
 * End every open seat a member holds in this org and return how many ended.
 *
 * Only a LIVE seat (liveSeatFilter) ends now with the caller's reason. A seat whose recorded term
 * has already run out, but which the terms job has not written down yet, ended at its
 * `term_ends_at` as 'term_ended' — so it is closed at that instant with that reason, in the same
 * call, exactly as the lapse recorder would. Writing 'removed' at now over it would both date the
 * end wrong and, since a person can no longer unseat a lapsed seat by hand, mark it as a ban to
 * every hr:view reader.
 *
 * Lives HERE, not structure.ts, so lib/db/users.ts (deleteUser) can import it without
 * pulling the government read graph; structure.ts re-exports it for the lib/db barrel.
 * Throws on a missing org, a bad member id, an unknown reason or a failed write: the
 * CALLERS (deleteUser, ban:place) are the ones that make it best-effort. Broadcasts
 * `government_update` only when something ended.
 */
export async function vacateAllPositions(userId: number, organizationId: string, reason: VacateReason): Promise<number> {
    if (!organizationId) throw new Error('vacateAllPositions: organizationId is required');
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error('vacateAllPositions: a member id is required');
    if (!VACATE_REASONS.includes(reason)) throw new Error('vacateAllPositions: unknown reason');
    const nowIso = new Date().toISOString();
    const { data, error } = await liveSeatFilter(supabase.from('government_position_holders')
        .update({ ended_at: nowIso, end_reason: reason })
        .eq('user_id', userId)
        .eq('organization_id', organizationId), nowIso)
        .select('id, position_id');
    handleSupabaseError({ error, message: 'Failed to vacate government positions' });
    let ended = (data ?? []).length;
    // The offices the member's seats ended in, for the user_update fan-out below.
    const changes: SeatChange[] = ((data ?? []) as Array<{ position_id: number | null }>).map((s) => ({ userId, positionId: s.position_id ?? null }));

    // The lapsed seats: the same partition of the open rows at the same instant (live is
    // `term_ends_at > now`, lapsed is `term_ends_at <= now`), each closed at its own recorded end.
    // A failure here still tells the org about the live seats that did end.
    try {
        const { data: lapsed, error: lapsedErr } = await supabase.from('government_position_holders')
            .select('id, position_id, term_ends_at')
            .eq('user_id', userId)
            .eq('organization_id', organizationId)
            .is('ended_at', null)
            .not('term_ends_at', 'is', null)
            .lte('term_ends_at', nowIso)
            .order('id', { ascending: true })
            .limit(VACATE_LAPSED_CAP);
        handleSupabaseError({ error: lapsedErr, message: 'Failed to vacate government positions' });
        for (const s of (lapsed ?? []) as Array<{ id: number; position_id: number | null; term_ends_at: string | null }>) {
            if (!s.term_ends_at) continue;
            const { data: closed, error: closeErr } = await supabase.from('government_position_holders')
                .update({ ended_at: s.term_ends_at, end_reason: 'term_ended' })
                .eq('id', s.id)
                .eq('organization_id', organizationId)
                .is('ended_at', null)
                .select('id');
            handleSupabaseError({ error: closeErr, message: 'Failed to vacate government positions' });
            ended += (closed ?? []).length;
            if ((closed ?? []).length > 0) changes.push({ userId, positionId: s.position_id ?? null });
        }
    } finally {
        if (ended > 0) broadcastGovernmentUpdate(organizationId, 'structure');
        // The member's office grants ended with the seats (a ban's vacate, leaving the org); never throws.
        if (changes.length > 0) await fanOutSeatChanges(organizationId, changes);
    }
    return ended;
}

// ---------------------------------------------------------------------------
// Shared select fragment
// ---------------------------------------------------------------------------

export const USER_HYDRATE = 'id, name, avatar_url, role_id, rank_id, rsi_handle';

// ---------------------------------------------------------------------------
// Government Templates (data): lib/governmentTemplates.ts since
// ---------------------------------------------------------------------------

// The founding list and the restructure plan are pure (lib/governmentTemplates.ts), so the client's wizard and the server
// read one list. No template office names a permission: the seat flags are the authority.
export { GOVERNMENT_TEMPLATES } from '../../governmentTemplates.js';

// ---------------------------------------------------------------------------
// Election Mappers
// ---------------------------------------------------------------------------

// counting_started_at (the count's claim), flag_told_at and certify_told_at (the notice claims) are
// the clock's bookkeeping — server-only, never selected for a reader.
export type ElectionServerOnlyColumn = 'counting_started_at' | 'flag_told_at' | 'certify_told_at';
export const toGovernmentElection = (row: NullToUndefined<Omit<Tables<'government_elections'>, ElectionServerOnlyColumn>> & {
    position?: Parameters<typeof toGovernmentPosition>[0] | null;
    created_by?: UserEmbed;
    candidates?: Parameters<typeof toGovernmentElectionCandidate>[0][] | null;
    has_voted?: boolean;
}): GovernmentElection => ({
    id: row.id,
    organizationId: row.organization_id,
    positionId: row.position_id,
    position: row.position ? toGovernmentPosition(row.position) : undefined,
    title: row.title,
    description: row.description || undefined,
    electionType: row.election_type as unknown as ElectionType,
    status: row.status as unknown as ElectionStatus,
    candidacyStart: row.candidacy_start || undefined,
    candidacyEnd: row.candidacy_end || undefined,
    votingStart: row.voting_start || undefined,
    votingEnd: row.voting_end || undefined,
    minCandidates: row.min_candidates,
    maxWinners: row.max_winners,
    minVoterTurnoutPct: row.min_voter_turnout_pct ? parseFloat(row.min_voter_turnout_pct as unknown as string) : undefined,
    minVoteThresholdPct: row.min_vote_threshold_pct ? parseFloat(row.min_vote_threshold_pct as unknown as string) : undefined,
    allowRunoff: row.allow_runoff,
    runoffTopN: row.runoff_top_n,
    parentElectionId: row.parent_election_id || undefined,
    isByElection: row.is_by_election,
    remainingTermDays: row.remaining_term_days || undefined,
    createdById: row.created_by_id,
    createdBy: row.created_by ? toMiniUser(row.created_by) : undefined,
    concludedAt: row.concluded_at || undefined,
    conclusionReason: row.conclusion_reason || undefined,
    certifiedById: row.certified_by_id || undefined,
    certifiedAt: row.certified_at || undefined,
    eligibleVoterCount: row.eligible_voter_count || undefined,
    totalVotesCast: row.total_votes_cast || undefined,
    candidacyOpenedAt: row.candidacy_opened_at || undefined,
    candidacyOpenedBy: row.candidacy_opened_by || undefined,
    nominationsClosedAt: row.nominations_closed_at || undefined,
    nominationsClosedBy: row.nominations_closed_by || undefined,
    votingOpenedAt: row.voting_opened_at || undefined,
    votingOpenedBy: row.voting_opened_by || undefined,
    pollsClosedAt: row.polls_closed_at || undefined,
    pollsClosedBy: row.polls_closed_by || undefined,
    countedAt: row.counted_at || undefined,
    countOutcome: (row.count_outcome || undefined) as ElectionCountOutcome | undefined,
    endedBy: row.ended_by || undefined,
    flagReason: (row.flag_reason || undefined) as ElectionFlagReason | undefined,
    flaggedAt: row.flagged_at || undefined,
    candidates: row.candidates?.map(toGovernmentElectionCandidate),
    hasVoted: row.has_voted,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
});

export const toGovernmentElectionCandidate = (row: NullToUndefined<Tables<'government_election_candidates'>> & {
    user?: UserEmbed;
}): GovernmentElectionCandidate => ({
    id: row.id,
    organizationId: row.organization_id,
    electionId: row.election_id,
    userId: row.user_id,
    user: row.user ? toMiniUser(row.user) : undefined,
    platformStatement: row.platform_statement || undefined,
    declaredAt: row.declared_at,
    withdrawnAt: row.withdrawn_at || undefined,
    isWinner: row.is_winner,
    voteCount: row.vote_count ?? undefined,
    votePercentage: row.vote_percentage ? parseFloat(row.vote_percentage as unknown as string) : undefined,
});

// ---------------------------------------------------------------------------
// Voter hash: one-way hash to prevent double-voting without revealing identity
// ---------------------------------------------------------------------------

/**
 * Scrypt-derived key for the ballot pseudonym. Cached per raw env value, like
 * lib/crypto.ts's, so rotation in a long-lived process is picked up.
 *
 * A DIFFERENT scrypt salt from lib/crypto.ts's KEY_SALT on purpose: this key and the
 * secrets-encryption key share a source secret, and domain-separating them means a
 * compromise of one derived key is not a compromise of the other.
 */
const BALLOT_KEY_SALT = 'myrsi-ballot-voter-hash';
let _ballotKey: Buffer | null = null;
let _ballotKeySource: string | undefined;
function ballotHashKey(): Buffer {
    const raw = process.env.SECRETS_ENCRYPTION_KEY;
    if (!raw) {
        // Fail CLOSED, mirroring encryptSecret. An unkeyed fallback would silently
        // reinstate the enumerable hash this function exists to replace, and it would
        // do so at the moment the deployment is least well configured.
        // TWO AUDIENCES, TWO MESSAGES. The operator needs the variable name; the member
        // who just tried to vote must not be told the server's configuration state.
        // lib/errors.ts deliberately treats a plain Error as the codebase's
        // user-facing-copy idiom and forwards its message verbatim, so this string —
        // operator copy — was being handed to any member who voted. `status` makes it
        // opaque to isOpaqueServerError; the detail goes to the log instead.
        log.error('SECRETS_ENCRYPTION_KEY is not configured — refusing to record a ballot with an unkeyed voter hash');
        const err = new Error('Voting is temporarily unavailable. Please contact an administrator.') as Error & { status: number };
        err.status = 503;
        throw err;
    }
    if (_ballotKey === null || _ballotKeySource !== raw) {
        _ballotKey = scryptSync(raw, BALLOT_KEY_SALT, 32);
        _ballotKeySource = raw;
    }
    return _ballotKey;
}

/**
 * The ballot pseudonym: proves "this member already voted" without recording WHO.
 *
 * KEYED HMAC, not a bare hash. The election id is in the URL, the org id is served on
 * the unauthenticated boot payload, and userId is a small integer. So anyone with row
 * access and the roster could hash every member id in milliseconds and read straight
 * off who voted for whom. The unlinkability the secret-ballot design implies was not
 * there at all. Nothing exposes the column today (RLS holds and no read path returns
 * it), which is why this is a LOW and not an incident — but "the table is not readable"
 * is not the property a secret ballot is supposed to rest on.
 *
 * THE DOMAIN TAG IS LOAD-BEARING, and is a second defect this closes. The same
 * function serves secret MOTION ballots (castMotionVote) with the motion id in the
 * same position as the election id — so election 7 and motion 7 in the same org
 * produced the SAME hash for the same member. Since both write to differently-named
 * tables nothing collided in practice, but a shared pseudonym across two ballots is
 * exactly the linkage a secret ballot must not have: it lets anyone holding both
 * tables prove the same person cast both votes.
 *
 * ROTATION: changing SECRETS_ENCRYPTION_KEY changes every future hash. Elections are
 * unaffected — government_election_voter_registry's UNIQUE (election_id, user_id) is
 * the real double-vote guard, and every tally either counts rows or groups by
 * voter_hash WITHIN one election — so a rotation mid-election could at worst let one
 * member's second ballot through the hash check, where the registry still refuses it.
 */
export function computeVoterHash(
    domain: 'election' | 'motion',
    subjectId: number,
    userId: number,
    orgId: string,
): string {
    return createHmac('sha256', ballotHashKey())
        .update(`${domain}:${subjectId}:${userId}:${orgId}`)
        .digest('hex');
}

// ---------------------------------------------------------------------------
// Tallying Algorithms
// ---------------------------------------------------------------------------

export interface TallyResult {
    winners: { candidateId: number; voteCount: number; percentage: number }[];
    allResults: { candidateId: number; voteCount: number; percentage: number }[];
    totalVotes: number;
    isConclusive: boolean;
    reason?: string;
    /**
     * Candidate ids whose claim on the last filled seat this tally could not
     * separate, set ONLY by tallies that resolve exclusions internally and would
     * otherwise hide the coin flip: tallyPreferentialBallots' eliminations and
     * tallyProportional's quotient comparisons. The count-based tallies leave it
     * undefined — the count derives their tie from the cut line in allResults,
     * which is visible to it.
     */
    seatTie?: number[];
}

/**
 * One ballot row as the tallies read it. `voter_hash` groups a preferential ballot; the
 * count-based tallies ignore it.
 *
 * The tallies take ROWS. The count (electionClock.ts countElection) now reads every row through
 * readExactly (lib/db/exactReads.ts): org-scoped, paged, checked against an exact head count.
 */
export interface ElectionVoteRow {
    candidate_id: number;
    rank_order: number | null;
    voter_hash?: string;
}

export function tallySimpleMajority(votes: ElectionVoteRow[], maxWinners: number): TallyResult {
    const counts = new Map<number, number>();
    for (const v of votes) {
        counts.set(v.candidate_id, (counts.get(v.candidate_id) || 0) + 1);
    }
    const totalVotes = votes.length;
    const results = Array.from(counts.entries())
        .map(([candidateId, voteCount]) => ({
            candidateId,
            voteCount,
            percentage: totalVotes > 0 ? (voteCount / totalVotes) * 100 : 0,
        }))
        .sort((a, b) => b.voteCount - a.voteCount);

    return {
        winners: results.slice(0, maxWinners),
        allResults: results,
        totalVotes,
        isConclusive: results.length > 0,
    };
}

/**
 * The candidates tied ACROSS THE CUT LINE, or null if the seats are cleanly filled.
 *
 * A tie only matters when it decides who is seated. [10, 5, 5] for one seat is not
 * a tie — 10 wins outright; the 5s are tied for a seat that does not exist. But
 * [10, 5, 5, 5] for THREE seats is: two of those 5s are seated and one is not, and
 * nothing in the ballots says which. So the test is whether the vote count at the
 * last filled seat equals the count at the first unfilled one.
 *
 * This is why the obvious predicate — comparing the size of the tied group against
 * maxWinners — is wrong: it asks how many candidates are tied rather than whether
 * the tie straddles the cut, and it misses exactly the [10, 5, 5, 5] case.
 *
 * Returns the WHOLE equal-vote group at the cut, including the members already
 * inside the winner set: a runoff has to contain all of them, or it re-runs a
 * contest that some of the tied candidates were arbitrarily excluded from.
 *
 * Precondition: allResults is sorted by voteCount descending — true of every tally
 * in this file.
 */
export function findSeatTie(allResults: TallyResult['allResults'], maxWinners: number): number[] | null {
    const seats = Math.min(Math.max(maxWinners, 0), allResults.length);
    if (seats === 0 || seats >= allResults.length) return null;
    const cutoff = allResults[seats - 1].voteCount;
    if (allResults[seats].voteCount !== cutoff) return null;
    return allResults.filter(r => r.voteCount === cutoff).map(r => r.candidateId);
}

export function tallyPlurality(votes: ElectionVoteRow[], maxWinners: number): TallyResult {
    // Same as simple majority but for multi-seat
    return tallySimpleMajority(votes, maxWinners);
}

export function tallyApproval(votes: ElectionVoteRow[], maxWinners: number): TallyResult {
    // Each voter can vote for multiple candidates — most approvals win
    return tallySimpleMajority(votes, maxWinners);
}

/**
 * Instant-runoff over the ballot ROWS (the count reads them exactly and hands them in). Rows
 * are grouped by `voter_hash` and each ballot is ordered by `rank_order` here — the input
 * order is not trusted (an unranked row sorts last).
 *
 * @param withdrawn candidate ids that have stood down. They are seeded straight
 * into the IRV elimination set, so a ballot whose first preference withdrew flows
 * to its next surviving preference instead of being discarded - the redistribution
 * IRV already does, applied one round earlier. Defaults to empty for callers that
 * have no withdrawals to exclude.
 */
export function tallyPreferentialBallots(rows: readonly ElectionVoteRow[], maxWinners: number, withdrawn: ReadonlySet<number> = new Set()): TallyResult {
    if (rows.length === 0) {
        return { winners: [], allResults: [], totalVotes: 0, isConclusive: false, reason: 'No votes cast' };
    }

    // Build ballots grouped by voter, each in rank order.
    const ballotMap = new Map<string, ElectionVoteRow[]>();
    for (const v of rows) {
        const key = v.voter_hash ?? '';
        const ballot = ballotMap.get(key);
        if (ballot) ballot.push(v);
        else ballotMap.set(key, [v]);
    }
    const rankOf = (r: ElectionVoteRow) => (r.rank_order == null ? Number.MAX_SAFE_INTEGER : r.rank_order);
    const ballots = Array.from(ballotMap.values())
        .map((b) => [...b].sort((x, y) => rankOf(x) - rankOf(y)).map((r) => r.candidate_id));
    const totalVoters = ballots.length;

    // Get all candidate IDs
    const allCandidateIds = new Set<number>();
    for (const b of ballots) for (const c of b) allCandidateIds.add(c);

    // Withdrawn candidates start eliminated. Also removed from allCandidateIds so
    // a withdrawal cannot be the "lowest" candidate a later round eliminates
    // instead of a live one.
    const eliminated = new Set<number>(withdrawn);
    for (const cid of withdrawn) allCandidateIds.delete(cid);
    if (allCandidateIds.size === 0) {
        return { winners: [], allResults: [], totalVotes: totalVoters, isConclusive: false, reason: 'All candidates withdrew' };
    }
    const roundResults: Map<number, number>[] = [];
    // An equal-lowest elimination is a coin flip resolved by row order. It only
    // MATTERS when the field is about to collapse onto the seats, because then
    // whoever survived the flip is simply seated. Recorded rather than resolved:
    // the count turns it into a runoff.
    let eliminationTie: number[] | null = null;

    // Run IRV rounds
    while (true) {
        const counts = new Map<number, number>();
        for (const cid of allCandidateIds) {
            if (!eliminated.has(cid)) counts.set(cid, 0);
        }

        // Count first valid preference for each ballot
        for (const ballot of ballots) {
            for (const candidateId of ballot) {
                if (!eliminated.has(candidateId)) {
                    counts.set(candidateId, (counts.get(candidateId) || 0) + 1);
                    break;
                }
            }
        }

        roundResults.push(new Map(counts));

        // Check if anyone has majority
        const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
        if (sorted.length === 0) break;

        const leader = sorted[0];
        if (leader[1] > totalVoters / 2 || sorted.length <= maxWinners) {
            // Winner found
            const results = sorted.map(([candidateId, voteCount]) => ({
                candidateId,
                voteCount,
                percentage: totalVoters > 0 ? (voteCount / totalVoters) * 100 : 0,
            }));
            return {
                winners: results.slice(0, maxWinners),
                allResults: results,
                totalVotes: totalVoters,
                isConclusive: true,
                seatTie: eliminationTie ?? undefined,
            };
        }

        // Eliminate lowest. IRV resolves the tie by row order DURING elimination,
        // so the tied loser is gone from allResults before any cut-line test could
        // see it — which is why this tally has to report the tie itself.
        const lowest = sorted[sorted.length - 1];
        const lowestCount = lowest[1];
        const tiedLowest = sorted.filter(([, c]) => c === lowestCount).map(([cid]) => cid);
        if (tiedLowest.length > 1 && sorted.length - 1 <= maxWinners) eliminationTie = tiedLowest;
        eliminated.add(lowest[0]);
    }

    return { winners: [], allResults: [], totalVotes: totalVoters, isConclusive: false, reason: 'IRV inconclusive' };
}

export function tallyProportional(votes: ElectionVoteRow[], maxWinners: number): TallyResult {
    // D'Hondt method for proportional seat allocation
    const counts = new Map<number, number>();
    for (const v of votes) {
        counts.set(v.candidate_id, (counts.get(v.candidate_id) || 0) + 1);
    }
    const totalVotes = votes.length;

    // D'Hondt: allocate seats one at a time
    // Each candidate's "quotient" = votes / (seats_won + 1)
    const seatsWon = new Map<number, number>();
    for (const cid of counts.keys()) seatsWon.set(cid, 0);

    const winners: number[] = [];
    // Quotient ties recorded per seat. D'Hondt's `>` comparison silently awarded a
    // tied seat to whichever candidate Map iteration reached first — insertion
    // order, i.e. ballot arrival order — and the float division could also make two
    // genuinely equal quotients compare unequal. Both are fixed here: the exact
    // integer cross-multiplication (a/b vs c/d as a*d vs c*b) removes the float,
    // and an equal comparison is collected instead of being resolved by luck.
    const tieGroups: number[][] = [];
    for (let seat = 0; seat < maxWinners; seat++) {
        let best = -1, bestVotes = 0, bestSeats = 0;
        let contenders: number[] = [];

        for (const [cid, voteCount] of counts) {
            const s = seatsWon.get(cid) || 0;
            const cmp = best < 0 ? 1 : voteCount * (bestSeats + 1) - bestVotes * (s + 1);
            if (cmp > 0) { best = cid; bestVotes = voteCount; bestSeats = s; contenders = [cid]; }
            else if (cmp === 0) contenders.push(cid);
        }

        if (best < 0) break;
        winners.push(best);
        seatsWon.set(best, bestSeats + 1);
        if (contenders.length > 1) tieGroups.push(contenders);
    }

    const uniqueWinners = [...new Set(winners)];
    const results = Array.from(counts.entries())
        .map(([candidateId, voteCount]) => ({
            candidateId,
            voteCount,
            percentage: totalVotes > 0 ? (voteCount / totalVotes) * 100 : 0,
        }))
        .sort((a, b) => b.voteCount - a.voteCount);

    // Only a tie that actually EXCLUDED someone matters. If every contender in a
    // tied group ended up seated anyway (a multi-seat round where they all fit),
    // nothing was decided by luck and there is nothing to run off.
    const arbitrary = tieGroups.find(g => g.some(c => !uniqueWinners.includes(c)));

    return {
        winners: results.filter(r => uniqueWinners.includes(r.candidateId)),
        allResults: results,
        totalVotes,
        isConclusive: uniqueWinners.length > 0,
        seatTie: arbitrary ?? undefined,
    };
}

// ---------------------------------------------------------------------------
// Legislation Mappers
// ---------------------------------------------------------------------------

export const toGovernmentLegislation = (row: NullToUndefined<Omit<Tables<'government_legislation'>, 'parent_action' | 'repeal_reason'>> & {
    author?: UserEmbed;
    sponsor_position?: Parameters<typeof toGovernmentPosition>[0] | null;
    vetoed_by?: UserEmbed;
    comments?: Parameters<typeof toGovernmentLegislationComment>[0][] | null;
    legislation_votes?: Parameters<typeof toGovernmentLegislationVote>[0][] | null;
}): GovernmentLegislation => ({
    id: row.id,
    organizationId: row.organization_id,
    title: row.title,
    body: row.body,
    summary: row.summary || undefined,
    status: row.status as unknown as LegislationStatus,
    authorId: row.author_id,
    author: row.author ? toMiniUser(row.author) : undefined,
    sponsorPositionId: row.sponsor_position_id || undefined,
    sponsorPosition: row.sponsor_position ? toGovernmentPosition(row.sponsor_position) : undefined,
    parentLegislationId: row.parent_legislation_id || undefined,
    isConstitutionalAmendment: row.is_constitutional_amendment,
    votingStart: row.voting_start || undefined,
    votingEnd: row.voting_end || undefined,
    votesFor: row.votes_for,
    votesAgainst: row.votes_against,
    votesAbstain: row.votes_abstain,
    passedAt: row.passed_at || undefined,
    vetoedAt: row.vetoed_at || undefined,
    vetoedById: row.vetoed_by_id || undefined,
    vetoedBy: row.vetoed_by ? toMiniUser(row.vetoed_by) : undefined,
    vetoReason: row.veto_reason || undefined,
    repealedAt: row.repealed_at || undefined,
    repealedByLegislationId: row.repealed_by_legislation_id || undefined,
    stalledFlaggedAt: row.stalled_flagged_at || undefined,
    comments: row.comments?.map(toGovernmentLegislationComment),
    votes: row.legislation_votes?.map(toGovernmentLegislationVote),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
});

export const toGovernmentLegislationComment = (row: NullToUndefined<Tables<'government_legislation_comments'>> & {
    user?: UserEmbed;
}): GovernmentLegislationComment => ({
    id: row.id,
    legislationId: row.legislation_id,
    userId: row.user_id,
    user: row.user ? toMiniUser(row.user) : undefined,
    content: row.content,
    createdAt: row.created_at,
});

export const toGovernmentLegislationVote = (row: NullToUndefined<Tables<'government_legislation_votes'>> & {
    user?: UserEmbed;
    position?: Parameters<typeof toGovernmentPosition>[0] | null;
}): GovernmentLegislationVote => ({
    id: row.id,
    legislationId: row.legislation_id,
    userId: row.user_id,
    user: row.user ? toMiniUser(row.user) : undefined,
    positionId: row.position_id,
    position: row.position ? toGovernmentPosition(row.position) : undefined,
    vote: row.vote as 'for' | 'against' | 'abstain',
    castAt: row.cast_at,
});

const parseMotionDescription = (raw: unknown): unknown => {
    // Legacy rows: text column was wrapped via to_jsonb() during migration, so
    // a stored Tiptap JSON object now reads back as a JSON-encoded string.
    if (typeof raw === 'string' && raw.length > 0) {
        const trimmed = raw.trim();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (parsed && typeof parsed === 'object') return parsed;
            } catch { /* fall through to plain text */ }
        }
    }
    return raw;
};

// flag_told_at is the notice claim — server-only, never selected for a reader.
export const toGovernmentMotion = (row: NullToUndefined<Omit<Tables<'government_motions'>, 'flag_told_at'>> & {
    created_by?: UserEmbed;
}): GovernmentMotion => ({
    id: row.id,
    organizationId: row.organization_id,
    title: row.title,
    description: parseMotionDescription(row.description) || undefined,
    status: row.status as unknown as MotionStatus,
    createdById: row.created_by_id,
    createdBy: row.created_by ? toMiniUser(row.created_by) : undefined,
    restrictedToPositionIds: row.restricted_to_position_ids || undefined,
    votingStart: row.voting_start || undefined,
    votingEnd: row.voting_end || undefined,
    votesFor: row.votes_for,
    votesAgainst: row.votes_against,
    votesAbstain: row.votes_abstain,
    isSecretBallot: row.is_secret_ballot,
    concludedAt: row.concluded_at || undefined,
    closesAt: row.closes_at || undefined,
    concludedBy: row.concluded_by || undefined,
    flaggedAt: row.flagged_at || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
});
