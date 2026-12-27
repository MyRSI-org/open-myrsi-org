// No ballot leaves the org while it can still change.
//
// The owner's org export can be read again at will: only its begin is cooled down. Two reads either side of one cast
// differ by exactly that member's registry row and that ballot (or, for a secret motion, its running tally and the
// motion's updated_at), so diffing them names a secret vote. A ballot can change only while its poll is in Voting
// (022's gov_cast_ballot refuses an election in any other status, and castMotionVote a motion), so.
//   - while an election in the org is in Voting, the election ballots and the election registry are not exported. Nor while
//     it is in Counting: its votes are in and no office is filled, and a server that took it over could not finish it;
//   - while a secret motion in the org is in Voting, the motions (their running tally), the motion ballots and the
//     motion registry are not exported.
// The export is REFUSED in words, never cut: a silently partial file is the failure the exporter exists to avoid
// (see its countTable note), and an open poll's ballots left out would arrive as a poll its voters could vote in again.
// A closed poll exports as before (content-ordered, no cast time), and a page is checked before AND after it is read,
// so a poll that opened or closed during the read is refused too.
import { supabase } from '../../common.js';

/** What the owner reads (the portal forwards a plain Error's words). */
export const OPEN_BALLOTS_WORDS = 'An election or a secret vote is open. You can export this organization once the voting has closed and the votes are counted.';

/** The refusal (a plain Error subclass: the portal forwards its words). */
export class OpenBallotsRefusal extends Error {
    constructor() {
        super(OPEN_BALLOTS_WORDS);
        this.name = 'OpenBallotsRefusal';
    }
}

/** The tables an election's ballots and voters ride. */
const ELECTION_BALLOT_TABLES: ReadonlySet<string> = new Set(['government_election_votes', 'government_election_voter_registry']);
/** The tables a secret motion's ballots, voters and running tally ride. */
const SECRET_MOTION_TABLES: ReadonlySet<string> = new Set(['government_motions', 'government_motion_votes', 'government_motion_voter_registry']);

/** Does a page of this table carry a ballot, a voter or a running tally? */
export function isBallotTable(table: string): boolean {
    return ELECTION_BALLOT_TABLES.has(table) || SECRET_MOTION_TABLES.has(table);
}

export interface OpenBallots {
    /** An election in Voting or in Counting. */
    elections: boolean;
    /** A secret motion in Voting. */
    secretMotions: boolean;
}

interface HeadCount { count: number | null; error: unknown }

async function countOf(query: PromiseLike<HeadCount>, label: string): Promise<number> {
    const { count, error } = await query;
    // Fail closed: a poll whose state could not be read is treated as nothing to export yet.
    if (error || typeof count !== 'number') throw new Error(`open ballots: could not read ${label}`);
    return count;
}

/** The org's polls that can still change or are being counted, as two head counts (strict: a failed read throws). */
export async function readOpenBallots(organizationId: string): Promise<OpenBallots> {
    if (!organizationId) throw new Error('readOpenBallots: organizationId is required');
    const [elections, secretMotions] = await Promise.all([
        countOf(supabase.from('government_elections')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .in('status', ['Voting', 'Counting']), 'the open elections'),
        countOf(supabase.from('government_motions')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .eq('status', 'Voting')
            .eq('is_secret_ballot', true), 'the open secret motions'),
    ]);
    return { elections: elections > 0, secretMotions: secretMotions > 0 };
}

/**
 * Refuses (throws OpenBallotsRefusal) while a poll that `table` carries can still change; with no table, while any can
 * (the export's begin). A table that carries no ballot passes without a read.
 */
export async function assertNoOpenBallots(organizationId: string, table?: string): Promise<void> {
    if (!organizationId) throw new Error('assertNoOpenBallots: organizationId is required');
    if (table !== undefined && !isBallotTable(table)) return;
    const open = await readOpenBallots(organizationId);
    const refused = table === undefined
        ? open.elections || open.secretMotions
        : ELECTION_BALLOT_TABLES.has(table) ? open.elections : open.secretMotions;
    if (refused) throw new OpenBallotsRefusal();
}
