// What the Government clock will find on its first tick: a REPORT, never a write.
//
// There is no deploy stamp. The clock's first tick in an org IS that org's v16 line: whatever fell
// due before it is flagged for a person, never moved on (lib/db/government/electionClock.ts and
// govClock.ts). So the uplift owes nobody anything here (`owedSources: []`, no notices, no
// `apply()`): it tells the OPERATOR, before the deploy, how much the first tick will raise and what
// v16 deliberately leaves as it found it:
//
//   - elections past their next stored window (a Draft past `candidacy_start`, a Candidacy past
//     `candidacy_end`, a Voting past `voting_end`) — flagged for an electoral officer, not advanced;
//   - elections in Voting with a turnout rule and no voter count on record (voting opened
//     before the count was kept, or v15's lookup failed to 0) — the count cannot check the
//     quorum, so it flags them `electorate_unknown` for an officer, who can only cancel them.
//   - motions in Voting with no close time (a vote started before v16) — never touched by the
//     clock, they stay open until someone concludes them.
//   - Open seats held by a member under an active PERMANENT ban; the terms job closes only bans
//     placed from the org's v16 line on.
//   - open seats held by a Client — a seat nobody can use, left as it is.
//
// Counts only, never a name or an id of a person. Members who have left are not counted (the
// vacate_departed step ends their seats). Every read is exact (./reads.ts).

import { chunksOf, countExactly, readExactly } from '../reads.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep } from '../types.js';
import { UpliftStepError } from '../types.js';
import { GOVERNMENT_MODULE } from './government.js';
import { placedClientIdOf } from '../../../clientRolePlacement.js';

export const PAST_WINDOWS_RULE = 'D-670';
/** The migration that adds `government_motions.closes_at`. */
export const CLOCK_MIGRATION = 'v16-upgrade.sql';

/** Above these the step fails (../reads.ts); below them the rows are paged past the server's limit. */
const ELECTION_READ_CAP = 5000;
const OPEN_SEAT_CAP = 5000;
const BAN_READ_CAP = 5000;
const ORG_ROLE_CAP = 500;

const DB_CODE_MISSING_COLUMN = new Set(['42703', 'PGRST204']);

type ElectionRow = {
    id: number;
    status: string | null;
    candidacy_start: string | null;
    candidacy_end: string | null;
    voting_end: string | null;
};
/** The two columns the quorum reads (numeric arrives as a number or a string). */
type QuorumCols = { min_voter_turnout_pct: number | string | null; eligible_voter_count: number | null };
type SeatRow = { id: number; user_id: number };
type MemberRow = { id: number; role_id: number | null };
type BanRow = { id: number; user_id: number | null };
type RoleRow = { id: number; name: string | null; is_system: boolean | null };

export interface PastWindows {
    /** Elections whose next stored window has passed (the first tick flags them). */
    elections: number;
    /** Elections in Voting with a turnout rule and no voter count on record (the count flags them). */
    noVoterCount: number;
    /** Motions in Voting with no close time (left for a person). */
    openMotions: number;
    /** Open seats of live members under an active permanent ban (left seated). */
    bannedSeats: number;
    /** Open seats of live members on the Client role (left seated). */
    clientSeats: number;
}

/** The stored instant the clock would move this election on at, or null when it is manual-only. */
export function nextWindowOf(e: ElectionRow): string | null {
    if (e.status === 'Draft') return e.candidacy_start;
    if (e.status === 'Candidacy') return e.candidacy_end;
    if (e.status === 'Voting') return e.voting_end;
    return null;
}

/**
 * A Voting election the count will flag `electorate_unknown`: a turnout rule is set (a positive
 * percentage, as lib/db/government/electionClock.ts turnoutRule reads it) and no voter count was
 * recorded when voting opened (NULL, or the 0 v15 wrote when its lookup failed).
 */
export function lacksVoterCount(e: Pick<ElectionRow, 'status'> & QuorumCols): boolean {
    if (e.status !== 'Voting') return false;
    const rule = Number(e.min_voter_turnout_pct);
    if (e.min_voter_turnout_pct == null || !Number.isFinite(rule) || rule <= 0) return false;
    return e.eligible_voter_count == null || e.eligible_voter_count <= 0;
}

/** A missing 009 column is said in those words; anything else is returned as it was. */
function explainMissingClockMigration(what: string, error: unknown): UpliftStepError {
    const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
    if (typeof code === 'string' && DB_CODE_MISSING_COLUMN.has(code)) {
        return new UpliftStepError(`the Government clock columns are missing — run ${CLOCK_MIGRATION} first`, { cause: error });
    }
    return new UpliftStepError(`could not read ${what}`, { cause: error });
}

/** The org's system Client role id, placed as lib/db/common.ts getSystemRoles places it (lib/clientRolePlacement.ts). Null when it cannot be. */
export function clientRoleIdOf(roles: readonly RoleRow[]): number | null {
    return placedClientIdOf(roles);
}

/** What the clock's first tick will find in this org. Org-scoped: throws without an org. Reads only. */
export async function countPastWindows(db: UpliftDb, organizationId: string, now: number): Promise<PastWindows> {
    if (!organizationId) throw new Error('countPastWindows: organizationId is required');
    const out: PastWindows = { elections: 0, noVoterCount: 0, openMotions: 0, bannedSeats: 0, clientSeats: 0 };

    const elections = await readExactly<ElectionRow & QuorumCols>("the org's elections in progress", ELECTION_READ_CAP,
        () => db.from('government_elections').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).in('status', ['Draft', 'Candidacy', 'Voting']),
        (from, to) => db.from('government_elections').select('id, status, candidacy_start, candidacy_end, voting_end, min_voter_turnout_pct, eligible_voter_count')
            .eq('organization_id', organizationId).in('status', ['Draft', 'Candidacy', 'Voting'])
            .order('id', { ascending: true }).range(from, to));
    for (const e of elections) {
        const due = nextWindowOf(e);
        const dueMs = due ? Date.parse(due) : NaN;
        if (Number.isFinite(dueMs) && dueMs <= now) out.elections++;
        if (lacksVoterCount(e)) out.noVoterCount++;
    }

    const probe = await db.from('government_motions')
        .select('id, closes_at')
        .eq('organization_id', organizationId)
        .order('id', { ascending: true })
        .limit(1);
    if (probe.error) throw explainMissingClockMigration("the org's motions", probe.error);
    out.openMotions = await countExactly("the org's motions in voting with no close time", () => db.from('government_motions')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('status', 'Voting').is('closes_at', null));

    const seats = await readExactly<SeatRow>("the org's open office seats", OPEN_SEAT_CAP,
        () => db.from('government_position_holders').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).is('ended_at', null),
        (from, to) => db.from('government_position_holders').select('id, user_id')
            .eq('organization_id', organizationId).is('ended_at', null)
            .order('id', { ascending: true }).range(from, to));
    if (seats.length === 0) return out;

    const roles = await readExactly<RoleRow>("the org's roles", ORG_ROLE_CAP,
        () => db.from('roles').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => db.from('roles').select('id, name, is_system').eq('organization_id', organizationId)
            .order('id', { ascending: true }).range(from, to));
    const clientRoleId = clientRoleIdOf(roles);
    if (clientRoleId === null) throw new UpliftStepError("the org's Client role could not be placed; its seats were not counted");

    // Live members only: a member who left is the vacate_departed step's, not this report's.
    const holderIds = [...new Set(seats.map((s) => s.user_id))].sort((a, b) => a - b);
    const liveRole = new Map<number, number | null>();
    const banned = new Set<number>();
    for (const ids of chunksOf(holderIds)) {
        const members = await readExactly<MemberRow>('the office holders', ids.length,
            () => db.from('users').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('id', ids).is('deleted_at', null),
            (from, to) => db.from('users').select('id, role_id')
                .eq('organization_id', organizationId).in('id', ids).is('deleted_at', null)
                .order('id', { ascending: true }).range(from, to));
        for (const m of members) liveRole.set(m.id, m.role_id);

        const bans = await readExactly<BanRow>("the office holders' permanent bans", BAN_READ_CAP,
            () => db.from('organization_bans').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('user_id', ids).is('lifted_at', null).is('expires_at', null),
            (from, to) => db.from('organization_bans').select('id, user_id')
                .eq('organization_id', organizationId).in('user_id', ids).is('lifted_at', null).is('expires_at', null)
                .order('id', { ascending: true }).range(from, to));
        for (const b of bans) if (b.user_id !== null) banned.add(b.user_id);
    }
    for (const s of seats) {
        if (!liveRole.has(s.user_id)) continue;
        if (banned.has(s.user_id)) out.bannedSeats++;
        else if (liveRole.get(s.user_id) === clientRoleId) out.clientSeats++;
    }
    return out;
}

/** `n` with the singular or plural words ("1 seat is", "2 seats are"). */
const counted = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The rule a count with a turnout rule and no voter count follows (below quorum is void; unknown is flagged). */
export const NO_VOTER_COUNT_RULE = 'D-636';

/** The operator's report for this org: counts only. Nothing is carried and nothing is owed. */
export function pastWindowsOutcome(p: PastWindows): StepOutcome {
    const defaulted: StepOutcome['defaulted'] = [];
    if (p.elections > 0) {
        defaulted.push({ what: `${counted(p.elections, 'election is', 'elections are')} past a window and will be flagged for an electoral officer`, rule: PAST_WINDOWS_RULE });
    }
    if (p.noVoterCount > 0) {
        defaulted.push({ what: `${counted(p.noVoterCount, 'election in voting has no voter count for its', 'elections in voting have no voter count for their')} turnout rule and will be flagged at the count`, rule: NO_VOTER_COUNT_RULE });
    }
    if (p.openMotions > 0) {
        defaulted.push({ what: `${counted(p.openMotions, 'motion is in voting with no close time and stays', 'motions are in voting with no close time and stay')} open until someone concludes them`, rule: 'D-25' });
    }
    if (p.bannedSeats > 0) {
        defaulted.push({ what: `${counted(p.bannedSeats, 'seat is held by a permanently banned member and stays', 'seats are held by permanently banned members and stay')} held`, rule: 'D-20' });
    }
    if (p.clientSeats > 0) {
        defaulted.push({ what: `${counted(p.clientSeats, 'seat is held by a client and stays', 'seats are held by clients and stay')} held`, rule: 'D-20' });
    }
    return { notices: [], carried: 0, defaulted, unmatched: { count: 0, ids: [] } };
}

async function planPastWindows(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('government.past_windows plan: organizationId is required');
    return pastWindowsOutcome(await countPastWindows(ctx.db, ctx.org.id, Date.now()));
}

export const pastWindowsStep: UpliftStep = Object.freeze({
    id: 'government.past_windows',
    // The v16.0 report, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: GOVERNMENT_MODULE,
    rule: PAST_WINDOWS_RULE,
    owedSources: Object.freeze([]),
    plan: planPastWindows,
});
