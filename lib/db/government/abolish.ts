// Abolishing an office or a branch, and resigning a seat.
//
// DELETE WHEN NEVER USED, OTHERWISE ARCHIVE. An office that nobody ever held, no election ever ran for, no bill named, no
// seat voted from and no order was issued or revoked from is deleted outright. Anything else is ARCHIVED: its history, its
// seats' record and the orders it issued keep pointing at it, and it reads "Abolished". A branch that never held an office
// is deleted; otherwise archived.
//
// ARCHIVE FIRST. The archive is the first write and the one that can be refused: 022 refuses a seat in an abolished office
// and an office in an abolished branch, so once it lands nothing new can point at the row, and only then is "never used"
// read and the row deleted (the delete names the archive's own instant). A refused archive leaves everything as it was.
//
// REFUSED IN WORDS WHILE LIVE (409): an office with a live seat is OFFICE_IN_USE ("End their seats first"), a branch with a
// live office BRANCH_IN_USE ("Move or abolish its offices first"), and an office with an election at the vote or the count
// is OFFICE_BUSY (checked again once archived: a contest that reached the vote in between puts the office back and
// refuses). The database holds the first two as well (022's triggers: office_in_use, branch_in_use), so a seating that
// races the archive lands on the same 409. An administrator who stands in a contest the abolition would cancel is refused.
//
// CLOSING ELECTION WORK. An office's elections still before the vote (Draft, Candidacy) are cancelled once it is
// abolished, and every open action about them (an officer's flag, a voter's owed vote) is closed (`system:cancelled`): an
// action about a contest that will never run is a badge nobody can clear. Asked again for an office already abolished,
// the cancels that did not happen are finished.
//
// RESIGN (gov:resign_office, on gov:view): a member ends their OWN live seat in an office, as `resigned`. Self only: the
// dispatcher forces the caller's id, and the seat is looked up by it.

import { supabase, handleSupabaseError } from '../common.js';
import { RenderableDenial } from '../../errors.js';
import { readExactly, chunksOf } from '../exactReads.js';
import { broadcastGovernmentUpdate, liveSeatFilter, log, seatRuleDenial, throwIfSeatRule, fanOutOfficeHolders, fanOutSeatChanges, type GovActor } from './internal.js';
import { actorIdOf } from './seatAuthority.js';
import { closeElectionWork } from './elections.js';
import { releaseBillVotesOf } from './notices.js';
import { releaseBenchSeatsOf } from './justice/bench.js';

/** What an abolition did: deleted outright (never used) or archived, and the elections it cancelled. */
export interface AbolishResult { outcome: 'deleted' | 'archived'; cancelledElections: number[] }

export const ABOLISH_WORDS = Object.freeze({
    officeGone: 'That office no longer exists.',
    branchGone: 'That branch no longer exists.',
    officeBusy: 'An election for this office is at the vote or the count. Conclude, cancel or certify it first.',
    candidate: 'You stand in an election for this office. Withdraw from it first, or ask another administrator.',
    notHolding: 'You do not hold that office.',
});

const ELECTION_CAP = 2000;
const BEFORE_THE_VOTE = ['Draft', 'Candidacy'] as const;
const AT_THE_VOTE = ['Voting', 'Counting', 'Counted'] as const;
/** A contest read before the vote may have moved on to it since; the office is abolished, so it is cancelled all the same. */
const CANCELLABLE = ['Draft', 'Candidacy', 'Voting'] as const;

function gone(words: string, clientCode: string, fields: Record<string, unknown>): RenderableDenial {
    return new RenderableDenial(words, { auditEvent: 'government.structure.not_available', outcome: 'refused', clientCode, httpStatus: 404, fields });
}

function refused(words: string, clientCode: string, fields: Record<string, unknown>): RenderableDenial {
    return new RenderableDenial(words, { auditEvent: 'government.structure.refused', outcome: 'refused', clientCode, httpStatus: 409, fields });
}

/** An office is "used" once anything points at it: a seat (ever), an election, a bill, a seat's vote, an order, a motion. */
async function officeWasUsed(organizationId: string, positionId: number): Promise<boolean> {
    // Head counts only (no rows come back): one per thing that can point at an office.
    const reads = [
        supabase.from('government_position_holders').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('position_id', positionId),
        supabase.from('government_elections').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('position_id', positionId),
        supabase.from('government_legislation').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('sponsor_position_id', positionId),
        supabase.from('government_legislation_votes').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('position_id', positionId),
        supabase.from('government_orders').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('issuer_position_id', positionId),
        supabase.from('government_orders').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('revoked_by_position_id', positionId),
        supabase.from('government_motions').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).contains('restricted_to_position_ids', [positionId]),
        // A court bench seated by the office (its seat, the draw's record) is a use.
        supabase.from('government_case_bench').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('position_id', positionId),
    ];
    for (const read of reads) {
        const { count, error } = await read;
        handleSupabaseError({ error, message: 'Could not check where the office is used.' });
        if ((count ?? 0) > 0) return true;
    }
    return false;
}

/** How many of the office's elections are at the vote or the count. */
async function busyCount(organizationId: string, positionId: number): Promise<number> {
    const { count, error } = await supabase.from('government_elections').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('position_id', positionId).in('status', [...AT_THE_VOTE]);
    handleSupabaseError({ error, message: 'Could not read the office\'s elections.' });
    return count ?? 0;
}

/** The office's elections still before the vote (Draft, Candidacy), oldest first. Exact. */
function contestsBeforeTheVote(organizationId: string, positionId: number): Promise<Array<{ id: number }>> {
    return readExactly<{ id: number }>("the office's elections", ELECTION_CAP,
        () => supabase.from('government_elections').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('position_id', positionId).in('status', [...BEFORE_THE_VOTE]),
        (from, to) => supabase.from('government_elections').select('id')
            .eq('organization_id', organizationId).eq('position_id', positionId).in('status', [...BEFORE_THE_VOTE])
            .order('id', { ascending: true }).range(from, to));
}

/** The restructure's rule: the actor may not cancel a contest they stand in. Refused before anything is written. */
async function refuseIfStanding(organizationId: string, actorId: number, electionIds: readonly number[], positionId: number): Promise<void> {
    for (const ids of chunksOf([...electionIds])) {
        const { count, error } = await supabase.from('government_election_candidates').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('user_id', actorId).is('withdrawn_at', null).in('election_id', ids);
        handleSupabaseError({ error, message: 'Could not read the office\'s candidates.' });
        if ((count ?? 0) > 0) throw refused(ABOLISH_WORDS.candidate, 'OFFICE_CANDIDATE', { organizationId, positionId, userId: actorId });
    }
}

/** Undo this call's own archive (its instant rides the write). Logged when it cannot. */
async function restoreOffice(organizationId: string, positionId: number, archivedAt: string): Promise<void> {
    const { error } = await supabase.from('government_positions')
        .update({ archived_at: null, archived_by_id: null })
        .eq('id', positionId).eq('organization_id', organizationId).eq('archived_at', archivedAt);
    if (error) log.warn('abolish: an office archived for a refused abolition was not put back', { organizationId, positionId, code: error.code });
}

/**
 * gov:delete_position (gov:admin): delete an office never used, otherwise abolish it (archive). Refused in words while a
 * seat in it is live, an election for it is at the vote or the count, or the actor stands in a contest it would cancel.
 * Its elections before the vote are cancelled and their owed work closed.
 */
export async function deleteGovernmentPosition(positionId: number, organizationId: string, actor?: GovActor): Promise<AbolishResult> {
    if (!organizationId) throw new Error('deleteGovernmentPosition: organizationId is required');
    const actorId = actorIdOf(actor, organizationId);
    if (!Number.isSafeInteger(positionId) || positionId <= 0) throw gone(ABOLISH_WORDS.officeGone, 'OFFICE_NOT_FOUND', { organizationId });
    const { data: office, error } = await supabase.from('government_positions').select('id, archived_at')
        .eq('id', positionId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Could not read the office.' });
    if (!office) throw gone(ABOLISH_WORDS.officeGone, 'OFFICE_NOT_FOUND', { organizationId, positionId });
    const wasArchived = (office as { archived_at: string | null }).archived_at != null;
    const fields = { organizationId, positionId };

    const nowIso = new Date().toISOString();
    if (!wasArchived) {
        const { count: live, error: liveError } = await liveSeatFilter(supabase.from('government_position_holders')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('position_id', positionId), nowIso);
        handleSupabaseError({ error: liveError, message: 'Could not read the office\'s seats.' });
        if ((live ?? 0) > 0) throw seatRuleDenial('office_in_use', organizationId, { positionId });
        if (await busyCount(organizationId, positionId) > 0) throw refused(ABOLISH_WORDS.officeBusy, 'OFFICE_BUSY', fields);
    }

    // Its elections before the vote are cancelled with the office (a contest for a seat that no longer exists). An office
    // already abolished with none left is done: no second write.
    const before = await contestsBeforeTheVote(organizationId, positionId);
    if (wasArchived && before.length === 0) return { outcome: 'archived', cancelledElections: [] };
    await refuseIfStanding(organizationId, actorId, before.map((e) => e.id), positionId);
    let contests: Array<{ id: number }> = before;

    if (!wasArchived) {
        const { data: won, error: archiveError } = await supabase.from('government_positions')
            .update({ archived_at: nowIso, archived_by_id: actorId })
            .eq('id', positionId).eq('organization_id', organizationId).is('archived_at', null)
            .select('id');
        // 022's office_in_use: a seat that raced the check lands on the same words, with nothing else written.
        throwIfSeatRule(archiveError, organizationId, { positionId });
        handleSupabaseError({ error: archiveError, message: 'Could not abolish the office.' });
        if (won && won.length > 0) {
            // A contest that reached the vote since the check: the office is put back and the abolition refused.
            let busy: number;
            try {
                busy = await busyCount(organizationId, positionId);
            } catch (err) {
                await restoreOffice(organizationId, positionId, nowIso);
                throw err;
            }
            if (busy > 0) {
                await restoreOffice(organizationId, positionId, nowIso);
                throw refused(ABOLISH_WORDS.officeBusy, 'OFFICE_BUSY', fields);
            }
            // The contests again, now that the office is abolished: one called after the first read (its create read the
            // office live) is cancelled with the rest. A create that lands after this read finds the office abolished and
            // takes its own contest back (./elections.ts takeBackIfOfficeAbolished), so one of the two always sees the
            // other. The standing rule holds for a new one too; a read that fails puts the office back.
            try {
                const known = new Set(before.map((e) => e.id));
                const again = await contestsBeforeTheVote(organizationId, positionId);
                await refuseIfStanding(organizationId, actorId, again.filter((e) => !known.has(e.id)).map((e) => e.id), positionId);
                contests = [...before, ...again.filter((e) => !known.has(e.id))].sort((a, b) => a.id - b.id);
            } catch (err) {
                await restoreOffice(organizationId, positionId, nowIso);
                throw err;
            }
            // Never used: deleted outright. Abolished first, so nothing new stays on it after this read (022 refuses a seat;
            // an election called meanwhile takes itself back); a read that fails keeps it abolished (never a guess that deletes).
            let used = true;
            if (contests.length === 0) {
                try {
                    used = await officeWasUsed(organizationId, positionId);
                } catch (err) {
                    log.warn('abolish: could not tell whether the office was ever used; it is kept, abolished', { organizationId, positionId, err });
                }
            }
            if (!used) {
                const { data: deleted, error: deleteError } = await supabase.from('government_positions').delete()
                    .eq('id', positionId).eq('organization_id', organizationId).eq('archived_at', nowIso).select('id');
                handleSupabaseError({ error: deleteError, message: 'Could not delete the office.' });
                if (deleted && deleted.length > 0) {
                    broadcastGovernmentUpdate(organizationId, 'structure', positionId);
                    return { outcome: 'deleted', cancelledElections: [] };
                }
            }
        }
    }

    const cancelled: number[] = [];
    try {
        for (const e of contests) {
            const { data: done, error: cancelError } = await supabase.from('government_elections')
                .update({ status: 'Cancelled', conclusion_reason: 'Office abolished', concluded_at: nowIso, ended_by: `user:${actorId}`, updated_at: nowIso })
                .eq('id', e.id).eq('organization_id', organizationId).in('status', [...CANCELLABLE])
                .select('id');
            handleSupabaseError({ error: cancelError, message: 'Could not cancel the office\'s elections.' });
            if (done && done.length > 0) cancelled.push(e.id);
        }
    } finally {
        // Whatever was cancelled has its work closed, even when a later cancel failed (asked again, the rest finish).
        await closeElectionWork(organizationId, cancelled, 'cancelled');
        // An abolished office confers nothing. It had no live seat, so this tells nobody; it is here so a seat the checks
        // ever missed still reaches its holder's client.
        await fanOutOfficeHolders(organizationId, [positionId]);
        broadcastGovernmentUpdate(organizationId, 'structure', positionId);
    }
    // Abolished by this call or by someone else in between (the write matched nothing): abolished all the same.
    return { outcome: 'archived', cancelledElections: cancelled };
}

/**
 * gov:delete_branch (gov:admin): delete a branch that never held an office, otherwise abolish it (archive). Refused in
 * words while a live office sits in it: move or abolish its offices first.
 */
export async function deleteGovernmentBranch(branchId: number, organizationId: string): Promise<AbolishResult> {
    if (!organizationId) throw new Error('deleteGovernmentBranch: organizationId is required');
    if (!Number.isSafeInteger(branchId) || branchId <= 0) throw gone(ABOLISH_WORDS.branchGone, 'BRANCH_NOT_FOUND', { organizationId });
    const { data: branch, error } = await supabase.from('government_branches').select('id, archived_at')
        .eq('id', branchId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Could not read the branch.' });
    if (!branch) throw gone(ABOLISH_WORDS.branchGone, 'BRANCH_NOT_FOUND', { organizationId, branchId });
    if ((branch as { archived_at: string | null }).archived_at != null) return { outcome: 'archived', cancelledElections: [] };

    const { count: liveOffices, error: liveError } = await supabase.from('government_positions').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('branch_id', branchId).is('archived_at', null);
    handleSupabaseError({ error: liveError, message: 'Could not read the branch\'s offices.' });
    if ((liveOffices ?? 0) > 0) throw seatRuleDenial('branch_in_use', organizationId, { branchId });

    // Archived first (022 then refuses an office in it), and only then read "never held an office" and deleted.
    const nowIso = new Date().toISOString();
    const { data: won, error: archiveError } = await supabase.from('government_branches').update({ archived_at: nowIso })
        .eq('id', branchId).eq('organization_id', organizationId).is('archived_at', null)
        .select('id');
    // 022's branch_in_use: an office that raced the check lands on the same words.
    throwIfSeatRule(archiveError, organizationId, { branchId });
    handleSupabaseError({ error: archiveError, message: 'Could not abolish the branch.' });

    if (won && won.length > 0) {
        let everOffices: number | null = null;
        try {
            const { count, error: everError } = await supabase.from('government_positions').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).eq('branch_id', branchId);
            handleSupabaseError({ error: everError, message: 'Could not read the branch\'s offices.' });
            everOffices = count ?? 0;
        } catch (err) {
            log.warn('abolish: could not tell whether the branch ever held an office; it is kept, abolished', { organizationId, branchId, err });
        }
        if (everOffices === 0) {
            const { data: deleted, error: deleteError } = await supabase.from('government_branches').delete()
                .eq('id', branchId).eq('organization_id', organizationId).eq('archived_at', nowIso).select('id');
            handleSupabaseError({ error: deleteError, message: 'Could not delete the branch.' });
            if (deleted && deleted.length > 0) {
                broadcastGovernmentUpdate(organizationId, 'structure');
                return { outcome: 'deleted', cancelledElections: [] };
            }
        }
    }
    broadcastGovernmentUpdate(organizationId, 'structure');
    return { outcome: 'archived', cancelledElections: [] };
}

/**
 * gov:resign_office (gov:view): the caller ends their own live seat in `positionId`, as `resigned`. A member who holds no
 * live seat there is told so (404, one answer for a foreign or missing office too). One who no longer holds a seat that
 * votes on bills is released from the bill votes they owed (./notices.ts releaseBillVotesOf).
 */
export async function resignOffice(organizationId: string, actor: GovActor | undefined, positionId: unknown): Promise<{ positionId: number }> {
    if (!organizationId) throw new Error('resignOffice: organizationId is required');
    const userId = actorIdOf(actor, organizationId);
    if (typeof positionId !== 'number' || !Number.isSafeInteger(positionId) || positionId <= 0) {
        throw gone(ABOLISH_WORDS.notHolding, 'SEAT_GONE', { organizationId, userId });
    }
    const nowIso = new Date().toISOString();
    const { data, error } = await liveSeatFilter(supabase.from('government_position_holders')
        .update({ ended_at: nowIso, end_reason: 'resigned' })
        .eq('organization_id', organizationId)
        .eq('position_id', positionId)
        .eq('user_id', userId), nowIso)
        .select('id');
    handleSupabaseError({ error, message: 'Could not end your seat.' });
    if (!data || data.length === 0) throw gone(ABOLISH_WORDS.notHolding, 'SEAT_GONE', { organizationId, userId, positionId });
    await releaseBillVotesOf(organizationId, [userId]);
    // A judge who resigns the seat leaves the benches it sat them on; each case is redrawn (never fails).
    await releaseBenchSeatsOf(organizationId, [userId]);
    // A judgment's owed unseat of a seat that has now ended is settled (never fails; loaded on use).
    await (await import('./justice/settle.js')).settleSeatActionsOf(organizationId, [userId]);
    // The seat's office grants end with it; the member's client re-reads itself (never fails the resignation).
    await fanOutSeatChanges(organizationId, [{ userId, positionId }]);
    broadcastGovernmentUpdate(organizationId, 'structure', positionId);
    return { positionId };
}
