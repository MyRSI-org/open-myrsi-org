// Recusal's shared vocabulary, import-free so the browser and the server read the same words.
//
// The org's chain-of-command scope for People Ops casework (Admin console › People › Onboarding and cases): chain
// every unit lead up the subject's chain, and the subject over the candidate's chain; direct only the subject's direct
// lead, and the subject only over a candidate whose direct lead they are. A member's
//           direct lead is the nearest ACTIVE lead above them: the walk starts at their own unit, or above the highest
//           unit in their chain they lead, and passes over a unit with no lead or with a lead who has left, is banned for
//           good or is otherwise not a current member, never the case's own subject (lib/recusal.ts directSeatStrict).
//           The parties and the case's own relations (the subject, the complainant, statement givers, named members, the
//           appealed decider, a caller's extra) recuse under both. A missing or unknown value is `chain`, the stricter
//           rule. Justice's bench always runs `chain` (lib/db/recusal.ts recusalOf); its `hr` referral door is People
//           Ops' caseAccess, so it follows the org's scope.
//
// And the words a withheld row says to the one viewer whose recusal the override would lift (lib/caseAccess.ts
// overrideWouldLift): why they are recused, in member words, never naming the subject, a member or a unit. The chain of
// command is ONE reason with no direction.

export const RECUSAL_SCOPES = ['chain', 'direct'] as const;
export type RecusalScope = typeof RECUSAL_SCOPES[number];
export const DEFAULT_RECUSAL_SCOPE: RecusalScope = 'chain';

/** A stored value as a scope: only 'direct' is direct; anything else (missing, unknown, the wrong type) is the whole chain. */
export const recusalScopeOf = (v: unknown): RecusalScope => (v === 'direct' ? 'direct' : 'chain');

/** The console's two choices, as the page names them. */
export const RECUSAL_SCOPE_WORDS: Readonly<Record<RecusalScope, { label: string; detail: string }>> = Object.freeze({
    chain: {
        label: 'Whole chain',
        detail: 'Every lead above a member, and everyone under them, stays out of their cases.',
    },
    direct: {
        label: 'Direct lead only',
        detail: "Only a member's direct lead, and anyone they directly lead, stay out of their cases.",
    },
});

/**
 * Why a viewer is recused, as a withheld row tells them (never a party's reason: the override never lifts those). The
 * chain of command is `chain` whichever way it runs and however far: neither the words nor the key say up or down, the
 * viewer's unit or one above it.
 */
export const RECUSED_WHY = ['chain', 'named', 'gave_statement', 'appealed_decision', 'other'] as const;
export type RecusedWhy = typeof RECUSED_WHY[number];

export const RECUSED_WHY_WORDS: Readonly<Record<RecusedWhy, string>> = Object.freeze({
    chain: "You're recused: you're in their chain of command",
    named: "You're recused: you're named in it",
    gave_statement: "You're recused: you gave a statement on it",
    appealed_decision: "You're recused: you made the decision it appeals",
    other: "You're recused from it",
});

/** A reason's words; an unknown key reads as the plain one. */
export const recusedWhyWords = (why: string): string =>
    ((RECUSED_WHY as readonly string[]).includes(why) ? RECUSED_WHY_WORDS[why as RecusedWhy] : RECUSED_WHY_WORDS.other);

/** The person cell's placeholder where a MemberChip would be. */
export const HIDDEN_WHILE_RECUSED = "Hidden while you're recused";

/** A member's own seat on an open interview that recusal now refuses (Mine, Needs you): never why. */
export const SEAT_RECUSED_WORDS = 'You can no longer sit on this interview.';
