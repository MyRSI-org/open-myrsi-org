// End the office seats of members who had already left before v16.
//
// A member who left kept their seat, so the government view showed "Deleted User" in office, the
// seat counted as full against its max_holders (a replacement could not be appointed), and a
// member who came back resumed the office silently. This step ends those seats once, on release
// day, so v16 starts from the state the new code keeps.
//
// It changes no capability: a deleted member has no session (deleteUser stamps tokens_valid_from),
// and in v16.0 an office grants no permission anyway (office_grant_policy ships off).
//
//   plan()   (both modes) counts the open seats whose member is soft-deleted → `carried`.
//   apply()  (--apply only) ends them: ended_at = now, end_reason = 'org_left' — the same
//            GENERIC reason deleteUser writes (any hr:view holder can read a member's position
//            history, so a reason never says more than "left"). Guarded on `ended_at IS NULL`, so
//            a re-run ends nothing and a seat ended by other means keeps its own reason.
// No notices: the members this is about have left, and the org's admins lose nothing they had.
// No broadcast: the uplift runs BEFORE the deploy, with no v16 client connected.
//
// A seat whose member is live is never touched, whatever else is true of them (a ban is a lockout,
// not a removal — lifting it restores access, so a banned member keeps their seat). Reads are
// exact (./reads.ts), paged past the server's row limit.

import { chunksOf, countExactly, readExactly } from '../reads.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep, UpliftWriteCtx } from '../types.js';
import { UpliftStepError } from '../types.js';

/** The tag (a registered module tag — the step writes no notice, but a step speaks for a module). */
export const GOVERNMENT_MODULE = 'government';
/** deleteUser's reason (lib/db/government/internal.ts VacateReason) — generic by design. */
export const DEPARTED_END_REASON = 'org_left';

/** Above this the step fails (../reads.ts); below it the seats are paged, so past 1,000 still reads whole. */
const OPEN_SEAT_CAP = 2000;

type SeatRow = { id: number; user_id: number };
type MemberRow = { id: number; deleted_at: string | null };

/**
 * The ids (ascending) of this org's OPEN office seats whose member is soft-deleted. Org-scoped:
 * throws without an org. An org with no office reads nothing more (a seat cannot outlive its
 * office — government_position_holders.position_id is ON DELETE CASCADE).
 */
export async function departedSeatIds(db: UpliftDb, organizationId: string): Promise<number[]> {
    if (!organizationId) throw new Error('departedSeatIds: organizationId is required');
    const offices = await countExactly("the org's offices", () =>
        db.from('government_positions').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId));
    if (offices === 0) return [];

    const seats = await readExactly<SeatRow>("the org's open office seats", OPEN_SEAT_CAP,
        () => db.from('government_position_holders').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).is('ended_at', null),
        (from, to) => db.from('government_position_holders').select('id, user_id')
            .eq('organization_id', organizationId).is('ended_at', null)
            .order('id', { ascending: true }).range(from, to));
    if (seats.length === 0) return [];

    // Which holders have left: read deleted_at for exactly these members, in this org. A member
    // row that is not in this org is not "left" — its seat is not this step's to end.
    const holderIds = [...new Set(seats.map((s) => s.user_id))].sort((a, b) => a - b);
    const departed = new Set<number>();
    for (const ids of chunksOf(holderIds)) {
        const members = await readExactly<MemberRow>('the office holders', ids.length,
            () => db.from('users').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('id', ids),
            (from, to) => db.from('users').select('id, deleted_at')
                .eq('organization_id', organizationId).in('id', ids)
                .order('id', { ascending: true }).range(from, to));
        for (const m of members) if (m.deleted_at !== null && m.deleted_at !== undefined) departed.add(m.id);
    }
    return seats.filter((s) => departed.has(s.user_id)).map((s) => s.id).sort((a, b) => a - b);
}

/**
 * End these open seats as 'org_left' and return how many ended NOW. Only rows of this org that
 * are still open are touched (a re-run, or a seat ended meanwhile, ends nothing). Throws on a
 * failed write — the step fails and a re-run finishes the rest.
 */
export async function endDepartedSeats(write: UpliftDb, organizationId: string, seatIds: readonly number[], endedAt: string): Promise<number> {
    if (!organizationId) throw new Error('endDepartedSeats: organizationId is required');
    let ended = 0;
    for (const ids of chunksOf(seatIds)) {
        const { data, error } = await write.from('government_position_holders')
            .update({ ended_at: endedAt, end_reason: DEPARTED_END_REASON })
            .eq('organization_id', organizationId)
            .in('id', ids)
            .is('ended_at', null)
            .select('id');
        if (error) throw new UpliftStepError('could not end the open office seats of members who left', { cause: error });
        ended += Array.isArray(data) ? data.length : 0;
    }
    return ended;
}

const outcomeOf = (n: number): StepOutcome => ({
    notices: [],
    carried: n,
    defaulted: n > 0 ? [{ what: `the open office seats of members who left end as ${DEPARTED_END_REASON}`, rule: 'D-20' }] : [],
    unmatched: { count: 0, ids: [] },
});

async function planGovernment(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('government.vacate_departed plan: organizationId is required');
    return outcomeOf((await departedSeatIds(ctx.db, ctx.org.id)).length);
}

async function applyGovernment(ctx: UpliftWriteCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('government.vacate_departed apply: organizationId is required');
    const ids = await departedSeatIds(ctx.db, ctx.org.id);
    return outcomeOf(await endDepartedSeats(ctx.write, ctx.org.id, ids, new Date().toISOString()));
}

export const governmentStep: UpliftStep = Object.freeze({
    id: 'government.vacate_departed',
    // The v16.0 clean-up, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: GOVERNMENT_MODULE,
    rule: 'D-20',
    owedSources: Object.freeze([]),
    plan: planGovernment,
    apply: applyGovernment,
});
