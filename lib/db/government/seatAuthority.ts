// Seats carry their powers.
//
// From v16.0 a government seat IS authority, in every government: a member in a live seat whose office can propose
// proposes and raises motions, one that can vote votes on bills, one that can veto vetoes, one that can issue orders
// issues them, one that can call elections calls one.
//
// A seat counts only while it is LIVE (liveSeatFilter's rule: open, and not past a recorded term end), only in the
// caller's org (the holder row and its office both), and never in an abolished office. A read that fails throws: an
// authority decision is never made on a partial answer.
import { supabase, handleSupabaseError } from '../common.js';
import { SecurityDenial, RenderableDenial } from '../../errors.js';
import { permissionSatisfied } from '../../permissionImplications.js';
import { liveSeatFilter, type GovActor } from './internal.js';

// `judge` is the sixth power, a seat in an office that `can_judge` sits on a Justice bench. Never a permission and
// never a role: the bench is drawn from live judging seats (lib/db/government/justice/bench.ts).
export type SeatPower = 'propose' | 'vote' | 'veto' | 'call' | 'issue' | 'judge';

/** Which office column carries each power. */
export const SEAT_POWER_COLUMN: Readonly<Record<SeatPower, 'can_propose_legislation' | 'can_vote_legislation' | 'can_veto_legislation' | 'can_call_elections' | 'can_issue_orders' | 'can_judge'>> = Object.freeze({
    propose: 'can_propose_legislation',
    vote: 'can_vote_legislation',
    veto: 'can_veto_legislation',
    call: 'can_call_elections',
    issue: 'can_issue_orders',
    judge: 'can_judge',
});

/** One live seat of the caller's, with the office's name and what it can do. */
export interface LiveSeat {
    positionId: number;
    positionName: string;
    powers: ReadonlySet<SeatPower>;
}

/** A member holds a handful of seats; a full page is refused rather than trusted. */
const HELD_SEATS_LIMIT = 100;

interface SeatRow {
    position_id: number;
    position: {
        id: number;
        name: string | null;
        organization_id: string;
        archived_at: string | null;
        can_propose_legislation: boolean | null;
        can_vote_legislation: boolean | null;
        can_veto_legislation: boolean | null;
        can_call_elections: boolean | null;
        can_issue_orders: boolean | null;
        can_judge: boolean | null;
    } | null;
}

/** The member's live seats in THIS org, each with its office's powers. Throws when it cannot read them. */
export async function readLiveSeatsOf(organizationId: string, userId: number, nowIso: string = new Date().toISOString()): Promise<LiveSeat[]> {
    if (!organizationId) throw new Error('readLiveSeatsOf: organizationId is required');
    if (!Number.isSafeInteger(userId) || userId <= 0) return [];
    const query = supabase.from('government_position_holders')
        .select('position_id, position:government_positions!inner(id, name, organization_id, archived_at, can_propose_legislation, can_vote_legislation, can_veto_legislation, can_call_elections, can_issue_orders, can_judge)')
        .eq('user_id', userId)
        .eq('organization_id', organizationId)
        .order('id', { ascending: true })
        .limit(HELD_SEATS_LIMIT);
    const { data, error } = await liveSeatFilter(query, nowIso);
    handleSupabaseError({ error, message: 'Could not read your offices.' });
    const rows = (data ?? []) as unknown as SeatRow[];
    if (rows.length >= HELD_SEATS_LIMIT) throw new Error('Could not read your offices.');
    const out: LiveSeat[] = [];
    for (const r of rows) {
        const p = Array.isArray(r.position) ? r.position[0] : r.position;
        if (!p || p.organization_id !== organizationId || p.archived_at != null) continue;
        const powers = new Set<SeatPower>();
        for (const power of Object.keys(SEAT_POWER_COLUMN) as SeatPower[]) {
            if (p[SEAT_POWER_COLUMN[power]] === true) powers.add(power);
        }
        out.push({ positionId: p.id, positionName: p.name ?? '', powers });
    }
    return out;
}

/** The member's live seats that carry `power` (in one office when `positionId` is given). */
export async function seatsWithPower(organizationId: string, userId: number, power: SeatPower, positionId?: number | null): Promise<LiveSeat[]> {
    const seats = await readLiveSeatsOf(organizationId, userId);
    return seats.filter((s) => s.powers.has(power) && (positionId == null || s.positionId === positionId));
}

/** Does the member hold a live seat that carries `power`? */
export async function holdsSeatPower(organizationId: string, userId: number, power: SeatPower, positionId?: number | null): Promise<boolean> {
    return (await seatsWithPower(organizationId, userId, power, positionId)).length > 0;
}

/** The words a refusal says, by power. Each names what would let the member do it. */
export const SEAT_POWER_WORDS: Readonly<Record<SeatPower, string>> = Object.freeze({
    propose: 'You need a seat that can propose bills to do that.',
    vote: 'You need a seat that can vote on bills to do that.',
    veto: 'You need a seat with a veto to do that.',
    call: 'You need a seat that can call elections, or to be an electoral officer, to do that.',
    issue: 'You need a seat that can issue orders to do that.',
    judge: 'You need a seat that can judge cases to do that.',
});

/**
 * A Government authority refusal: a RenderableDenial, so the dispatcher answers 403 with the words and a code (one audit
 * record, ids only) instead of the 500 a plain SecurityDenial collapses to. Every seat, author and revoke refusal in
 * Government goes through it.
 */
export function seatDenial(
    words: string,
    clientCode: 'SEAT_REQUIRED' | 'NOT_AUTHOR' | 'REVOKE_REFUSED',
    fields: Record<string, unknown>,
    auditEvent = 'authz.permission_denied',
): RenderableDenial {
    return new RenderableDenial(words, { auditEvent, clientCode, httpStatus: 403, fields });
}

/**
 * Refuse unless the member holds a live seat carrying `power` (in `positionId` when given). The refusal is a 403 in
 * words (seatDenial), so an Admin with no seat is told why, never sent a 500.
 */
export async function assertSeatPower(organizationId: string, userId: number, power: SeatPower, positionId?: number | null): Promise<LiveSeat> {
    const [seat] = await seatsWithPower(organizationId, userId, power, positionId);
    if (seat) return seat;
    throw seatDenial(SEAT_POWER_WORDS[power], 'SEAT_REQUIRED', { organizationId, userId, power, positionId: positionId ?? null });
}

/** True when the actor's RESOLVED permissions satisfy `permission` (the gate's own answer). */
export const actorHolds = (actor: GovActor | undefined, permission: string): boolean =>
    Array.isArray(actor?.permissions) && permissionSatisfied(actor.permissions, permission);

/** The actor's id, or a refusal: every authority decision is about a known member. */
export function actorIdOf(actor: GovActor | undefined, organizationId: string): number {
    const id = actor?.id;
    if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return id;
    throw new SecurityDenial('Unauthorized.', { auditEvent: 'authz.denied', fields: { organizationId } });
}

/**
 * Calling an election (gov:create_election, gov:call_by_election): the electoral officer, or a live seat that can
 * call one. Scheduling, advancing, cancelling, voiding and certifying stay the officer's.
 */
export async function assertMayCallElection(organizationId: string, actor: GovActor | undefined): Promise<number> {
    const userId = actorIdOf(actor, organizationId);
    if (actorHolds(actor, 'gov:electoral_officer')) return userId;
    await assertSeatPower(organizationId, userId, 'call');
    return userId;
}

/** What a member who may not raise a motion hears. */
export const RAISE_MOTION_WORDS = 'You need a seat that can propose, or to manage the government, to raise a motion.';

/** Raising a motion: gov:manage, or a live seat that can propose. */
export async function assertMayRaiseMotion(organizationId: string, actor: GovActor | undefined): Promise<number> {
    const userId = actorIdOf(actor, organizationId);
    if (actorHolds(actor, 'gov:manage')) return userId;
    if (await holdsSeatPower(organizationId, userId, 'propose')) return userId;
    throw seatDenial(RAISE_MOTION_WORDS, 'SEAT_REQUIRED', { organizationId, userId, power: 'propose' });
}
