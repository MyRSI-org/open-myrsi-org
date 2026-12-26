// The PIN's attempt bound: the ONE count both compares of a special operation's code share, the PIN entry's guard
// (api/actions/operations.ts assertPinCode) and joinOperation's own (lib/db/ops.ts, `codeRequired`). Misses count per member
// per operation (lib/guessBound.ts, the counted constant-time compare): five wrong codes inside fifteen minutes lock THAT
// member out of THAT operation's code for fifteen minutes, the right code included; another member, or the same member on
// another operation, is untouched.
import { createGuessBound } from './guessBound.js';

export const PIN_MAX_MISSES = 5;
const PIN_WINDOW_MS = 15 * 60 * 1000;
export const pinGuesses = createGuessBound({ maxMisses: PIN_MAX_MISSES, windowMs: PIN_WINDOW_MS, lockMs: PIN_WINDOW_MS });

/** One member on one operation: the operation's id in lower case (as the guard holds it) and the member's id. */
export const pinGuessKey = (operationId: string, userId: number): string => `${operationId.toLowerCase()}:${userId}`;

export const pinLockedWords = (minutes: number): string =>
    `Too many wrong codes. Try again in ${minutes === 1 ? '1 minute' : `${minutes} minutes`}.`;
