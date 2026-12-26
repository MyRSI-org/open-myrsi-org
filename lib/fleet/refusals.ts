/**
 * Fleet's refusals in words. Pure: both programs may read them, and lib/db/fleetRegister.ts's FLEET_WORDS spreads
 * them. Each is a code (the RenderableDenial's clientCode), its HTTP status and its words; a writer refuses in these
 * before the database refuses in a constraint name. Loans', repairs' and the charge's; diagrams add theirs in.
 * Anything not found, another org's or not the viewer's to see stays the ONE "Ship not found." (a SecurityDenial),
 * never one of these.
 */
export interface FleetRefusal { readonly status: number; readonly words: string }

export const FLEET_REFUSALS = Object.freeze({
    NOT_LOANABLE: { status: 409, words: 'Only ships at Loan out can be lent. Its owner can change that.' },
    ON_LOAN: { status: 409, words: 'It is already out on loan.' },
    /** The words carry the end date: borrowerSuspendedWords. */
    BORROWER_SUSPENDED: { status: 403, words: "They can't borrow ships for now." },
    DUE_RANGE: { status: 400, words: 'Pick a due date within 30 days.' },
    /** A lend or an extension meeting another hold (the operation named only to a viewer who may see it). */
    LOAN_CLASH: { status: 409, words: 'It is booked then.' },
    RUNG_ON_LOAN: { status: 409, words: 'Record the return first.' },
    LOAN_OVERDUE: { status: 409, words: 'It is out on loan and overdue.' },
    HULL_DESTROYED: { status: 409, words: 'It was destroyed.' },
    /** An allied org borrows only what it may see, a live flyable hull not out on loan. */
    PARTNER_FLYABLE: { status: 409, words: 'Only a flyable ship can be lent to an allied org.' },
    /** A booking meeting a loan's hold (never the borrower). */
    LOAN_HELD: { status: 409, words: 'It is out on loan then.' },
    IN_REPAIR: { status: 409, words: 'It is in repair. It can be lent once it is flyable or needs work.' },
    BORROWER_CLIENT: { status: 403, words: "Clients can't borrow ships." },
    BORROWER_GONE: { status: 409, words: 'They are no longer a member.' },
    BORROWER_NO_HANGAR: { status: 403, words: "They can't keep a hangar, so they can't borrow a ship." },
    BORROWER_IS_OWNER: { status: 409, words: 'It is already theirs.' },
    /** Fleet staff reach a gone owner's hull (a departed member's, a Client's) only to retire it: it is never lent. */
    OWNER_GONE: { status: 409, words: "Its owner has left, so it can't be lent." },
    LOAN_ENDED: { status: 409, words: 'That loan has already ended.' },
    RETURN_OUTCOME: { status: 400, words: 'Say how it came back: as it left, needing work, or not at all.' },
    NOTE_TOO_LONG: { status: 400, words: 'A note can be 500 characters at most.' },
    NAME_FIRST: { status: 409, words: 'Say who has it and when it is due first.' },
    BORROWER_RECORDED: { status: 409, words: 'Its borrower is already recorded.' },
    EXTENDED_MAX: { status: 409, words: 'It has been extended 20 times. Record the return first.' },
    NUDGED_TODAY: { status: 429, words: 'They were nudged in the last day.' },
    /** A settle with no claim open (already settled or cleared). */
    NO_CLAIM: { status: 409, words: 'No claim is open on this ship.' },
    CLAIM_DAYS: { status: 400, words: 'Pick a claim timer of 1 to 90 days, or none.' },
    /** A borrower brings a lent hull only inside the loan, on its own hold. */
    OUTSIDE_LOAN: { status: 409, words: 'That operation runs outside your loan.' },
    /** A lent hull rides one operation at a time; another element points at its hold over that window. */
    LOAN_ON_OPERATION: { status: 409, words: 'It is on another operation then.' },
    /** A due date brought in before the end of an operation the lent hull rides (on the loan's hold). */
    LOAN_RIDDEN: { status: 409, words: 'It is on an operation until later. Pick a date after it ends.' },
    /** Lent out is no longer a switch; a hull is lent, and comes back, on its record (Lend it, Record the return). */
    LEND_FROM_RECORD: { status: 409, words: "Lend it from the hull's record, and record its return there." },
    // ── Repairs (lib/db/fleetRepairs.ts) ──
    /** One live repair a hull (a second raise), Flyable by hand over a live one, and Private over one. */
    REPAIR_OPEN: { status: 409, words: 'This ship has an open repair. Close it or withdraw it first.' },
    /** A compare-and-set that lost: a repair's version (an edit, a close, or a take or assign racing another), or a diagram slot no longer where the mover last saw it. */
    STALE: { status: 409, words: 'Someone changed this a moment ago. Here is the latest.' },
    REPAIR_ENDED: { status: 409, words: 'That repair is no longer open.' },
    REPAIR_TAKEN: { status: 409, words: 'Someone already has this job.' },
    REPAIR_NOT_IN_HAND: { status: 409, words: 'Take the job first.' },
    REPAIR_REPORT: { status: 400, words: 'Say what is wrong, in 500 characters at most.' },
    REPAIR_FAULT: { status: 400, words: 'Say the fault in one line of 140 characters at most.' },
    REPAIR_MONEY: { status: 400, words: 'An amount is a whole number of aUEC, from 0 to a trillion.' },
    REPAIR_READY_BY: { status: 400, words: 'Pick the date it will be ready.' },
    REPAIR_NOTHING: { status: 400, words: 'Say what changed: the fault, the estimate, the cost or when it will be ready.' },
    REPAIR_CLOSE_CONDITION: { status: 400, words: 'A closed repair leaves the ship flyable.' },
    ASSIGNEE_CLIENT: { status: 403, words: "Clients can't take repair jobs." },
    ASSIGNEE_GONE: { status: 409, words: 'They are no longer a member.' },
    ASSIGNEE_NO_HANGAR: { status: 403, words: "They can't keep a hangar, so they can't take a repair job." },
    /** The one given a job must be able to open the ship it is worked on (mayOpenHull). */
    ASSIGNEE_CANT_OPEN: { status: 403, words: "They can't open this ship's page, so they can't work its repair. Pick someone who can." },
    /** Parts through Logistics' own withdrawal request: refused on the server while Warehouse is off. */
    WAREHOUSE_OFF: { status: 409, words: 'Warehouse is switched off, so its stock cannot be asked for.' },
    PARTS_ASKED: { status: 409, words: 'Parts are already asked for on this repair.' },
    PARTS_QUANTITY: { status: 400, words: 'Ask for a whole quantity of at least 1.' },
    // ── The charge (lib/db/fleetMoney.ts, Fleet's one call site of the ledger spine) ──
    /** Send it again with no account named. */
    NO_ACCOUNT: { status: 409, words: 'Name the account it is paid from.' },
    /** A charge already on the ledger in any state, a rejected one included: never proposed again. */
    CHARGE_SENT: { status: 409, words: 'This charge was already sent.' },
    /** Send it again on a repair that is not closed, or closed with no cost above 0. */
    NO_CHARGE: { status: 409, words: 'There is no charge to send.' },
    /** Naming an account, or sending the charge, while Finances is off. */
    FINANCES_OFF: { status: 409, words: 'Finances is switched off, so no charge can be sent.' },
    /** An archived treasury account, named or met at the close (the ledger refuses one too). */
    ACCOUNT_ARCHIVED: { status: 409, words: 'That account is archived. Name another one.' },
    // ── Diagrams (lib/db/fleetDiagrams.ts). A missing or foreign diagram, group or slot is the ONE "Diagram not found."; a
    // hull the actor may not see is the ONE "Ship not found."; an operation they may not read in full, its own.
    CELL_TAKEN: { status: 409, words: 'Something already sits there.' },
    /** A slot whose ship is kept private is one cell to everyone (its size never told), so it is never moved, by itself or with its group. */
    KEPT_PRIVATE_MOVE: { status: 409, words: "A ship kept private can't be moved. Remove its slot first." },
    KEPT_PRIVATE_GROUP: { status: 409, words: "A ship kept private sits in this group, so it can't be moved or resized. Remove that slot first." },
    ON_DIAGRAM: { status: 409, words: 'That ship is already on this diagram.' },
    DIAGRAM_FULL: { status: 409, words: 'A diagram holds 120 ships and slots.' },
    DIAGRAMS_FULL: { status: 409, words: 'An org keeps 200 diagrams at most. Archive one first.' },
    ELEMENTS_FULL: { status: 409, words: 'A diagram holds 24 groups.' },
    DIAGRAM_NAME: { status: 400, words: 'Name it in 1 to 60 characters.' },
    DIAGRAM_KIND: { status: 400, words: 'Pick a kind: Formation or Task.' },
    DIAGRAM_FROM: { status: 400, words: 'Start from blank, a template, a diagram or an operation.' },
    TEMPLATE_UNKNOWN: { status: 400, words: 'Pick one of the templates.' },
    ELEMENT_NAME: { status: 400, words: 'Name the group in 1 to 40 characters.' },
    ELEMENT_PURPOSE: { status: 400, words: 'A purpose can be 40 characters at most.' },
    ELEMENT_AREA: { status: 400, words: 'A group is 1 to 24 cells each way, inside the grid.' },
    /** An element moved or resized so that a slot of its own would leave it or the grid. */
    ELEMENT_TOO_SMALL: { status: 409, words: 'Its ships and slots would fall outside it. Move them first.' },
    OFF_GRID: { status: 409, words: "It doesn't fit on the grid there." },
    NOT_INSIDE: { status: 409, words: "It doesn't fit inside that group there." },
    MOVE_FROM: { status: 400, words: 'Say where it was moved from.' },
    /** A template carries wants, never a hull. */
    TEMPLATE_HULL: { status: 409, words: 'A template holds empty slots, never a ship.' },
    /** A placed hull's want is its own (taken at placement); a slot's want is set only while it is empty. */
    WANT_OF_HULL: { status: 409, words: "Its role and size are its ship's. Clear the ship first." },
    WANT_SIZE: { status: 400, words: 'Pick a size for the slot.' },
    WANT_ROLE: { status: 400, words: 'Pick a role for the slot, or none.' },
    SIZE_UNKNOWN: { status: 409, words: "This ship's size is not known, so it can't be drawn." },
    HULL_RETIRED: { status: 409, words: 'That ship is retired.' },
    /** A member's Private hull is withheld on a diagram for every reader, its owner too: never placed. */
    DIAGRAM_PRIVATE: { status: 409, words: "This ship is Private, so it can't be drawn." },
    /** The operation has concluded: nothing is attached to it or taken off it (the drawing stays). */
    OP_CLOSED: { status: 409, words: 'That operation has closed.' },
    /** One live diagram an operation (fleet_diagrams_one_per_operation). */
    OP_HAS_DIAGRAM: { status: 409, words: 'That operation already has a diagram.' },
    TEMPLATE_ATTACH: { status: 409, words: 'A template is not attached to an operation. Make a diagram from it first.' },
    NOT_ATTACHED: { status: 409, words: 'Attach it to an operation first.' },
} as const satisfies Record<string, FleetRefusal>);

/** ACCOUNT_ARCHIVED's words to a closer who is not fleet staff: only fleet staff name the account, so they are named. */
export const ACCOUNT_ARCHIVED_ASK_STAFF = 'That account is archived. Fleet staff can name another one.';

export type FleetRefusalCode = keyof typeof FLEET_REFUSALS;

/** BORROWER_SUSPENDED's words: the end date only, in the suspension gate's own date form. */
export const borrowerSuspendedWords = (endsAt: string): string =>
    `They can't borrow ships until ${new Date(endsAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}.`;

/** LOAN_CLASH's words, naming the operation only when the caller found it visible to this viewer. */
export const loanClashWords = (operationName: string | null): string =>
    (operationName ? `It is booked then, for ${operationName}.` : FLEET_REFUSALS.LOAN_CLASH.words);
