/**
 * Five hues (plus neutral and the accent), one word list.
 *
 * Modules BORROW words from this list; they do not add hues, and they do not relabel a status
 * for display (the thing that produced `getDisplayStatus` in the HR ATS is exactly what this
 * list exists to prevent). A module that needs a new state adds a word here, under an existing
 * hue, in the same change that first renders it — `StatusChip` resolves its tone from this
 * table and renders an unregistered word as "Unknown", never as a known one.
 *
 * Kept as a plain module (no React) so the server-side CSV writers can share the words with
 * the components.
 */

export type StatusTone = 'ok' | 'warn' | 'risk' | 'alert' | 'info' | 'neutral' | 'accent';

export const STATUS_WORDS: Readonly<Record<StatusTone, readonly string[]>> = {
    ok: ['Active', 'Confirmed', 'Agreed', 'Complete', 'Healthy', 'Trusted', 'You qualify',
        // A member's supply offer taken into the store.
        'Received',
        // One of the two words that may pulse (PULSING_WORDS; the other is an open vote, Voting, under warn).
        'Live',
        // An owed-work row somebody cleared. It fades and names who acted; it is not deleted.
        'Resolved',
        // A live shift and nobody has tasked them. "On duty" in any copy means exactly this.
        'Available',
        // On duty in a crew, and on duty while their own watch runs. Both are up and free to send, so they sit with
        // Available; tasked stays the warn word.
        'Crewed', 'Rostered',
        // The two closes (Completed, and Failed under risk).
        'Completed', 'En route',
        // A marketplace contract the seller has handed over (the buyer's confirmation closes it
        // as Completed); a job posting taking applications.
        'Delivered', 'Open',
        // An election certified and seated. The only close that moves a seat.
        'Concluded',
        // A member tapped the emergency message themselves. The only state dispatch ever reads.
        'Acknowledged',
        // A member who pressed "I'm ready"; a payout the treasury desk approved.
        'Ready', 'Paid',
        // A set-up decision the org looked at and kept; a position a recruiter has an open listing for
        // right now.
        'Answered', 'Listed',
        // A receivable whose payment claim the desk matched: the money arrived.
        'Collected',
        // A switch that is on, and one that is on while its place holds records ("ON · IN USE").
        'On', 'On · in use',
        // A hull a person declared flyable; a hull that passes readiness tests 1–3 for a window (shared, sound, free; test
        // 4 is not assessed).
        'Flyable', 'Clear',
        // Kit out to a member and not due yet; the settled, healthy state of an issuance.
        'On issue',
        // Kit signed back in on time; the good close of an issuance.
        'Returned',
        // A bill enacted, a motion carried; the good close of a vote.
        'Passed',
        // A standing order that binds right now.
        'In force',
        'Published'],
    warn: ['Ageing', 'Owed', 'Past due', 'Expiring', 'Unclaimed', 'Action required', 'Under review',
        // A course waiting on a Learning Manager's decision, its editing frozen.
        'In review',
        // Neutral is the hue of settled facts.
        'Lapsed',
        // A live source that stopped answering; the last known value stays with its time.
        'Frozen',
        // A read that only looked at what the browser already held.
        'Recent records only',
        // Under warn beside Lapsed because both are the dispatcher's nudge; Lapsed keeps the kit's
        // meaning (the clock ended it) and the heartbeat bucket is the word 'quiet' on a mono label,
        // never a chip and never a hue.
        'Tasked',
        // A filed request nobody has triaged, and one that arrived with nobody on duty (the row
        // carries the reason). Both are the dispatcher's nudge.
        'Needs triage', 'Queued',
        // A marketplace contract offered and not yet agreed; an application nobody has picked up (no
        // recruiter assigned; not that the applicant went quiet). Both are somebody's nudge, so they
        // sit with Unclaimed and Needs triage.
        'Proposed', 'Stalled',
        // Marketplace 1g: a contract still an offer, waiting on the side that did not make it.
        'Offer pending',
        // The count is in and nobody has certified it: an electoral officer's nudge, beside
        // Owed. The clock stops here; only a person moves it on.
        'Counted',
        // An emergency message the app or the push service took, with no sign the member saw it. Not
        // the ok-toned 'Delivered' (a marketplace hand-over): here it is the sender's nudge to
        // follow up.
        'Delivered only',
        // The wall's worst-first nudge (a seated member not ready yet), and a payout still waiting on
        // the desk. Both are somebody's nudge, beside Owed.
        'Not ready', 'Not paid',
        // A position nobody holds and nobody has held on record: a fault, so it carries the tint
        // ("faults tinted, facts quiet").
        'Never filled',
        // A claim or request waiting on the desk ("Pending is not money"), and a withdrawal requested and not yet paid:
        // both are an officer's nudge, beside Owed (a settled payout).
        'Pending', 'Requested',
        // A hull somebody said needs work, and cover whose date has passed: the owner's or the officer's nudge, beside Owed.
        'Needs work', 'Cover lapsed',
        // A hull on an operation with a seat open or a seated member short of a certificate.
        'Crew short',
        // A line held under the level the org set; a withdrawal waiting on a manager; one approved and not yet collected. Each is
        // somebody's nudge, beside Owed.
        'Below level', 'Needs a decision', 'Awaiting collection',
        // Kit that came back after its date, or came back damaged; an outcome on the record.
        'Late', 'Damaged',
        // A vote open right now (an election's polls, a bill's division, a motion's vote): every holder's nudge to vote,
        // drawn amber as the record's one chip and the passage rail's current segment are.
        'Voting',
        // Two of the six threat words, registered so all six are known words (Hostile is risk, Unknown neutral, Clear and
        // Trusted ok, as registered); and a report filed and not yet accepted by an officer. A threat assessment itself is
        // drawn only by the kit's StandingMark, whose hue is its own map keyed by the standing (six words, six hues, Caution
        // an orange this list does not carry and Clear blue), never looked up here: "Caution" is also a caution note's level
        // and "Clear" Fleet's readiness.
        'Caution', 'Watch', 'Unverified'],
    risk: ['Declined', 'Failed', 'Blocked', 'Cancelled', 'Hostile', 'Deleting',
        // The count found no result, or an officer voided it with a reason. Seats nobody;
        // beside Cancelled, the other close with a reason.
        'Void',
        // A grant wider than the org meant (31 people can ring every phone), and a Discord channel a
        // route names that the bot can no longer see.
        'Too wide', 'Channel missing',
        // A claim the desk declined, with the reason the member reads.
        'Rejected',
        // A hull declared destroyed: gone until replaced, out of the flyable count, history kept.
        'Destroyed',
        // Kit past its return date; kit the quartermaster closed as lost or destroyed.
        'Overdue', 'Written off',
        // A passed bill an office holder struck down; a close with a reason, beside Failed.
        'Vetoed'],
    alert: ['Sealed', 'Restricted', 'Recused', 'Cancelling', 'Ending', 'Withheld',
        // An order that stays in force until somebody lifts it, beside Sealed and Restricted (a
        // standing constraint, not a failure).
        'Standing',
        // A voice carrier the app could not read just now. Nothing stands in for the reading: no
        // count, no last value. Beside Standing: a condition in force until the carrier answers,
        // not a close. Static.
        'Unavailable',
        // No transport reported the emergency message reaching the member. "Not reached", never
        // "Unreachable": they still see it when they open the app or Discord.
        'Not reached',
        // Beside Unavailable: a reading that could not be taken, so nothing stands in for it — never
        // "Healthy", never a 0.
        "Couldn't check"],
    info: ['Scheduled', 'Trial', 'Planning', 'Advisory', 'Draft',
        // A value with the time it was true.
        'As of',
        // A notice that asks nothing of the reader.
        'FYI',
        // The two middle stops of the ladder; somebody decided, nobody is moving yet.
        'Triaged', 'Accepted',
        // The in-flight middles of three modules, all "somebody is on it"; a contract or a course under way;
        // a course seat taken and not yet started; the stages of an election (Candidacy, Runoff) and of a
        // bill (Debate). An open vote (Voting) is warn since.
        'In progress', 'Enrolled', 'Candidacy', 'Runoff', 'Debate',
        // The polls have closed and the count is running.
        'Counting',
        // Money a module expects that has not been paid; an entry the settlement will write when it runs. Both are
        // "somebody is on it", nothing is late.
        'Awaiting payment', 'Will write',
        // A hull held for a window (a booking); a member's hull every booking of which asks its owner first; somebody is
        // on it, nothing is late.
        'Booked', 'In repair', 'Owner-gated',
        // A kit request with the quartermasters; somebody is on it, nothing is late.
        'With QM',
        // A craft request a crafter has taken; somebody is on it, nothing is late.
        'Claimed',
        // A motion raised and not yet put to the vote (the server's 'Open'); somebody is on it.
        'Raised',
        // A published course with someone on a run still to finish; somebody is on it.
        'Running'],
    neutral: ['Incomplete', 'Unknown', 'Archived', 'Closed', 'Not started',
        // A member whose departure is recorded; on the Members page, marked, never a client.
        'Departed',
        // The fourth truth about now; a source the app cannot see at all (an in-game net). Distinct
        // from 'Unknown', which is what an UNRECOGNISED status renders as — a board must not show an
        // unknowable net and a typo'd status as the same word.
        'Unknowable',
        // A case at the open tier, the casework register's access column beside Restricted and Sealed (alert); the
        // ordinary state, so the hue of settled facts.
        'Routine',
        // Somebody decided, with a reason the client reads. A settled fact, not a failure — the hue
        // of the settled.
        'Stood down',
        // The takeover was drawn in a visible, focused tab and the member has not acknowledged. A fact
        // about one message, readable only on its delivery list.
        'Seen',
        // The treasury settled the operation: its money is on the desk. A settled fact, the hue of the
        // settled.
        'Settled',
        // A connection the org has not set up: its choice, a settled fact, not a fault; a position
        // with no open listing in HR.
        'Not set up', 'Not listed',
        // A booked entry undone by a correction (struck, its pair beside it; an allied guest's payout, paid outside the
        // ledger by hand.
        'Reversed', 'By hand',
        // A switch that is off; the org's choice, a settled fact; and one whose record says it was never
        // switched on. Slice 3 reads a module the org has not switched on the same way; its choice, never
        // a fault.
        'Off', 'Off · never turned on',
        // The owner's two markers (lent out, borrower not recorded; in long-term storage), a fact nobody typed, and readiness
        // test 4 (crew — certifications arrive with Academy).
        'Lent', 'In storage', 'Not recorded', 'Not assessed',
        // Settled facts about kit; a consumable that is not coming back; a line nobody has counted (or not since the era
        // began); kit closed by an era start, no mark on the record; kit out with no return date.
        'Consumed', 'Not counted', 'Wiped', 'Open-ended',
        // A unit's ask that was issued, or taken back; settled facts on the asker's own record.
        'Issued', 'Withdrawn',
        // An act taken off the book, and one a later act changed.
        'Repealed', 'Amended',
        // A standing order taken out of force with a reason (struck, kept on the record), and one past its expiry: settled facts.
        'Revoked', 'Expired',
        // A threat assessment or a confidence the server could not compute. Never Unknown, which is a verdict, and never alert
        // or warn: in Intelligence rose and amber are threat words (rose for risk alone), so a reading not taken is quiet; the
        // mark's hollow dot and its word set it apart from Unknown.
        'Not checked',
        // An advisory an officer took back, with a reason; a settled fact, kept on the record.
        'Rescinded',
        // A member who said they are away, with a last day: a declared fact, never a nudge.
        'Away'],
    // Not a status hue: the accent marks work owed BY YOU — the one word that may use it.
    accent: ['Action'],
};

/**
 * The words that may carry the live pulse. Gated on the WORD, not the hue — Resolved and
 * Complete are ok-toned and static.
 */
export const PULSING_WORDS: readonly string[] = [
    'Live',
    // The module's ONE loop is the pulse on an open vote's dot. Voting is a vote open right now (an election's polls, a
    // bill's division, a motion's vote); every other stage is still.
    'Voting',
];

const TONE_BY_WORD: ReadonlyMap<string, StatusTone> = new Map(
    (Object.keys(STATUS_WORDS) as StatusTone[]).flatMap((tone) => STATUS_WORDS[tone].map((word) => [word, tone] as const)),
);

export interface ResolvedStatus {
    /** The word as registered (case restored), or "Unknown" for anything unregistered. */
    word: string;
    tone: StatusTone;
    /** False when the input was not in the list and the neutral fallback was substituted. */
    registered: boolean;
}

/**
 * Resolve a word to its registered hue. Matching is case-insensitive so a value that arrives
 * upper-cased from a chip or a database row still finds its row; the registered casing wins.
 * An unregistered word resolves to "Unknown" / neutral — the Baseline's rule for a status the
 * UI does not recognise, and the only safe rendering for a word that has no agreed hue.
 */
export function resolveStatus(word: string | null | undefined): ResolvedStatus {
    // A null status column reaching a chip is a data fact, not a reason to unmount the tree: it
    // takes the Unknown path like any other word the list does not know.
    const trimmed = typeof word === 'string' ? word.trim() : '';
    const direct = TONE_BY_WORD.get(trimmed);
    if (direct) return { word: trimmed, tone: direct, registered: true };
    const lower = trimmed.toLowerCase();
    for (const [registered, tone] of TONE_BY_WORD) {
        if (registered.toLowerCase() === lower) return { word: registered, tone, registered: true };
    }
    return { word: 'Unknown', tone: 'neutral', registered: false };
}

export function isRegisteredStatus(word: string | null | undefined): boolean {
    return resolveStatus(word).registered;
}
