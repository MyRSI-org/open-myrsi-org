// A special operation's code: the creator still chooses it, at a minimum length, so it is not a four-digit PIN that a few
// members' tries could walk. Pure, so the create form, the Administer dialog and the server's create and update share one
// rule (api/actions/operations.ts assertJoinCodeStrength). Guessing is bounded separately: misses count per member per
// operation (api/actions/operations.ts assertPinCode).

export const JOIN_CODE_MIN = 6;
export const JOIN_CODE_MAX = 64;
export const JOIN_CODE_SHORT_WORDS = `The code needs at least ${JOIN_CODE_MIN} characters.`;
export const JOIN_CODE_LONG_WORDS = `The code can be at most ${JOIN_CODE_MAX} characters.`;

/** Null when the code may be saved; else the words that say why not. Only a code being set is judged. */
export function joinCodeProblem(code: unknown): string | null {
    if (typeof code !== 'string') return JOIN_CODE_SHORT_WORDS;
    const trimmed = code.trim();
    if (trimmed.length < JOIN_CODE_MIN) return JOIN_CODE_SHORT_WORDS;
    if (trimmed.length > JOIN_CODE_MAX) return JOIN_CODE_LONG_WORDS;
    return null;
}
