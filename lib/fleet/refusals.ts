/**
 * Fleet's refusals in words. Pure: both programs may read them, and lib/db/fleetRegister.ts's FLEET_WORDS spreads
 * them. Each is a code (the RenderableDenial's clientCode), its HTTP status and its words; a writer refuses in these
 * before the database refuses in a constraint name. Loans', repairs' and the charge's; diagrams add theirs in.
 * Anything not found, another org's or not the viewer's to see stays the ONE "Ship not found." (a SecurityDenial),
 * never one of these.
 */
export interface FleetRefusal { readonly status: number; readonly words: string }

export const FLEET_REFUSALS = Object.freeze({
    NOT_LOANABLE: { status: 409, words: 'Only Loanable ships can be lent.' },
    ON_LOAN: { status: 409, words: 'This ship is already on loan.' },
    /** The words carry the end date: borrowerSuspendedWords. */
    BORROWER_SUSPENDED: { status: 403, words: "This member can't borrow ships right now." },
    DUE_RANGE: { status: 400, words: 'Select a due date within 30 days.' },
    /** A lend or an extension meeting another hold (the operation named only to a viewer who may see it). */
    LOAN_CLASH: { status: 409, words: 'The ship is booked for that time.' },
    RUNG_ON_LOAN: { status: 409, words: 'Record the return first.' },
    LOAN_OVERDUE: { status: 409, words: "This ship's loan is overdue." },
    HULL_DESTROYED: { status: 409, words: 'This ship is destroyed.' },
    /** An allied org borrows only what it may see, a live flyable hull not out on loan. */
    PARTNER_FLYABLE: { status: 409, words: 'Only a flyable ship can be lent to an allied org.' },
    /** A booking meeting a loan's hold (never the borrower). */
    LOAN_HELD: { status: 409, words: 'The ship is on loan for that time.' },
    IN_REPAIR: { status: 409, words: 'This ship is in repair.' },
    BORROWER_CLIENT: { status: 403, words: "Clients can't borrow ships." },
    BORROWER_GONE: { status: 409, words: 'That person is no longer a member.' },
    BORROWER_NO_HANGAR: { status: 403, words: "This member can't have a hangar, so they can't borrow a ship." },
    BORROWER_IS_OWNER: { status: 409, words: 'This member already owns the ship.' },
    /** Fleet staff reach a gone owner's hull (a departed member's, a Client's) only to retire it: it is never lent. */
    OWNER_GONE: { status: 409, words: "The ship's owner has left the org." },
    LOAN_ENDED: { status: 409, words: 'This loan has already ended.' },
    RETURN_OUTCOME: { status: 400, words: 'Select a return condition.' },
    NOTE_TOO_LONG: { status: 400, words: 'A note can be 500 characters at most.' },
    NAME_FIRST: { status: 409, words: 'Record the borrower and due date first.' },
    BORROWER_RECORDED: { status: 409, words: 'The borrower is already recorded.' },
    EXTENDED_MAX: { status: 409, words: 'This loan has been extended 20 times, the maximum.' },
    NUDGED_TODAY: { status: 429, words: 'A reminder was already sent in the last 24 hours.' },
    /** A settle with no claim open (already settled or cleared). */
    NO_CLAIM: { status: 409, words: 'This ship has no open claim.' },
    CLAIM_DAYS: { status: 400, words: 'Enter a claim timer from 1 to 90 days, or none.' },
    /** A borrower brings a lent hull only inside the loan, on its own hold. */
    OUTSIDE_LOAN: { status: 409, words: 'That operation is outside your loan period.' },
    /** A lent hull rides one operation at a time; another element points at its hold over that window. */
    LOAN_ON_OPERATION: { status: 409, words: 'The ship is on another operation at that time.' },
    /** A due date brought in before the end of an operation the lent hull rides (on the loan's hold). */
    LOAN_RIDDEN: { status: 409, words: 'The ship is on an operation past that date. Select a later date.' },
    /** Lent out is no longer a switch; a hull is lent, and comes back, on its record (Lend it, Record the return). */
    LEND_FROM_RECORD: { status: 409, words: "Use the hull's record to lend or return a ship." },
    // ── Repairs (lib/db/fleetRepairs.ts) ──
    /** One live repair a hull (a second raise), Flyable by hand over a live one, and Private over one. */
    REPAIR_OPEN: { status: 409, words: 'This ship has an open repair. Close it or withdraw it first.' },
    /** A compare-and-set that lost: a repair's version (an edit, a close, or a take or assign racing another), or a diagram slot no longer where the mover last saw it. */
    STALE: { status: 409, words: 'This was changed by someone else. Now showing the latest.' },
    REPAIR_ENDED: { status: 409, words: 'That repair is no longer open.' },
    REPAIR_TAKEN: { status: 409, words: 'This job is already taken.' },
    REPAIR_NOT_IN_HAND: { status: 409, words: 'Take the job first.' },
    REPAIR_REPORT: { status: 400, words: 'Enter a report of 1 to 500 characters.' },
    REPAIR_FAULT: { status: 400, words: 'The fault can be one line of 140 characters at most.' },
    REPAIR_MONEY: { status: 400, words: 'Enter a whole amount from 0 to 1 trillion aUEC.' },
    REPAIR_READY_BY: { status: 400, words: 'Select a ready date.' },
    REPAIR_NOTHING: { status: 400, words: 'Change the fault, estimate, cost or ready date.' },
    REPAIR_CLOSE_CONDITION: { status: 400, words: 'Closing a repair marks the ship flyable.' },
    ASSIGNEE_CLIENT: { status: 403, words: "Clients can't take repair jobs." },
    ASSIGNEE_GONE: { status: 409, words: 'That person is no longer a member.' },
    ASSIGNEE_NO_HANGAR: { status: 403, words: "This member can't have a hangar, so they can't take a repair job." },
    /** The one given a job must be able to open the ship it is worked on (mayOpenHull). */
    ASSIGNEE_CANT_OPEN: { status: 403, words: "This member can't view the ship. Select someone else." },
    /** Parts through Logistics' own withdrawal request: refused on the server while Warehouse is off. */
    WAREHOUSE_OFF: { status: 409, words: 'Warehouse is turned off.' },
    PARTS_ASKED: { status: 409, words: 'Parts are already requested for this repair.' },
    PARTS_QUANTITY: { status: 400, words: 'Enter a whole quantity, 1 or more.' },
    // ── The charge (lib/db/fleetMoney.ts, Fleet's one call site of the ledger spine) ──
    /** Send it again with no account named. */
    NO_ACCOUNT: { status: 409, words: 'Select an account.' },
    /** A charge already on the ledger in any state, a rejected one included: never proposed again. */
    CHARGE_SENT: { status: 409, words: 'This charge was already sent.' },
    /** Send it again on a repair that is not closed, or closed with no cost above 0. */
    NO_CHARGE: { status: 409, words: 'No charge to send.' },
    /** Naming an account, or sending the charge, while Finances is off. */
    FINANCES_OFF: { status: 409, words: 'Finances is turned off.' },
    /** An archived treasury account, named or met at the close (the ledger refuses one too). */
    ACCOUNT_ARCHIVED: { status: 409, words: 'That account is archived. Select another.' },
    // ── Diagrams (lib/db/fleetDiagrams.ts). A missing or foreign diagram, group or slot is the ONE "Diagram not found."; a
    // hull the actor may not see is the ONE "Ship not found."; an operation they may not read in full, its own.
    CELL_TAKEN: { status: 409, words: 'That space is occupied.' },
    /** A slot whose ship is kept private is one cell to everyone (its size never told), so it is never moved, by itself or with its group. */
    KEPT_PRIVATE_MOVE: { status: 409, words: "Private ships can't be moved. Remove the slot first." },
    KEPT_PRIVATE_GROUP: { status: 409, words: "This group contains a private ship. Remove its slot first." },
    ON_DIAGRAM: { status: 409, words: 'That ship is already on this diagram.' },
    DIAGRAM_FULL: { status: 409, words: 'A diagram holds 120 ships and slots.' },
    DIAGRAMS_FULL: { status: 409, words: 'An org can have 200 diagrams at most. Archive one first.' },
    ELEMENTS_FULL: { status: 409, words: 'A diagram holds 24 groups.' },
    DIAGRAM_NAME: { status: 400, words: 'Enter a name of 1 to 60 characters.' },
    DIAGRAM_KIND: { status: 400, words: 'Select a kind: Formation or Task.' },
    DIAGRAM_FROM: { status: 400, words: 'Select a starting point: blank, a template, a diagram or an operation.' },
    TEMPLATE_UNKNOWN: { status: 400, words: 'Select a template.' },
    ELEMENT_NAME: { status: 400, words: 'Enter a group name of 1 to 40 characters.' },
    ELEMENT_PURPOSE: { status: 400, words: 'A purpose can be 40 characters at most.' },
    ELEMENT_AREA: { status: 400, words: 'A group must be 1 to 24 cells each way and fit the grid.' },
    /** An element moved or resized so that a slot of its own would leave it or the grid. */
    ELEMENT_TOO_SMALL: { status: 409, words: 'Its ships and slots would fall outside the group. Move them first.' },
    OFF_GRID: { status: 409, words: "It doesn't fit on the grid." },
    NOT_INSIDE: { status: 409, words: "It doesn't fit in that group." },
    MOVE_FROM: { status: 400, words: 'The previous position is missing. Try again.' },
    /** A template carries wants, never a hull. */
    TEMPLATE_HULL: { status: 409, words: 'Templates can only hold empty slots.' },
    /** A placed hull's want is its own (taken at placement); a slot's want is set only while it is empty. */
    WANT_OF_HULL: { status: 409, words: "The slot has a ship. Remove it first." },
    WANT_SIZE: { status: 400, words: 'Select a slot size.' },
    WANT_ROLE: { status: 400, words: 'Select a slot role, or none.' },
    SIZE_UNKNOWN: { status: 409, words: "This ship's size is unknown." },
    HULL_RETIRED: { status: 409, words: 'That ship is retired.' },
    /** A member's Private hull is withheld on a diagram for every reader, its owner too: never placed. */
    DIAGRAM_PRIVATE: { status: 409, words: "This ship is Private." },
    /** The operation has concluded: nothing is attached to it or taken off it (the drawing stays). */
    OP_CLOSED: { status: 409, words: 'That operation has closed.' },
    /** One live diagram an operation (fleet_diagrams_one_per_operation). */
    OP_HAS_DIAGRAM: { status: 409, words: 'That operation already has a diagram.' },
    TEMPLATE_ATTACH: { status: 409, words: "Templates can't be attached to an operation. Create a diagram from it first." },
    NOT_ATTACHED: { status: 409, words: 'Attach it to an operation first.' },
} as const satisfies Record<string, FleetRefusal>);

/** ACCOUNT_ARCHIVED's words to a closer who is not fleet staff: only fleet staff name the account, so they are named. */
export const ACCOUNT_ARCHIVED_ASK_STAFF = 'That account is archived. Fleet staff can select another.';

export type FleetRefusalCode = keyof typeof FLEET_REFUSALS;

/** BORROWER_SUSPENDED's words: the end date only, in the suspension gate's own date form. */
export const borrowerSuspendedWords = (endsAt: string): string =>
    `This member can't borrow ships until ${new Date(endsAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}.`;

/** LOAN_CLASH's words, naming the operation only when the caller found it visible to this viewer. */
export const loanClashWords = (operationName: string | null): string =>
    (operationName ? `The ship is booked for that time, for ${operationName}.` : FLEET_REFUSALS.LOAN_CLASH.words);
