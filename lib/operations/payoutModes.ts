// =============================================================================
// The split words, and which of them an officer may pick
// =============================================================================
// Pure and import-free but for one type, so the browser and the server read the same lists (clientProgramBoundary).
// OPERATION_PAYOUT_MODES is every word operations.payout_mode may hold: 041's operations_payout_mode_v16 CHECK carries
// exactly these four, in the pass's order (Even, By time, By role weight, Custom). SETTABLE_PAYOUT_MODES is what
// operation:set_payout_mode and operation:create accept. The settle still refuses a role-weight split without its basis,
// in SQL.
import type { OperationPayoutMode } from '../../types.js';

/** Every word the database accepts, in the order the pickers show them. */
export const OPERATION_PAYOUT_MODES: readonly OperationPayoutMode[] = Object.freeze(['equal', 'weighted', 'role', 'custom']);

/** The words an officer may pick, in the pickers' order. */
export const SETTABLE_PAYOUT_MODES: readonly OperationPayoutMode[] = Object.freeze(['equal', 'weighted', 'role', 'custom']);

/** Each split's note under the pickers, in plain words (the debrief and the create wizard say the same). */
export const PAYOUT_MODE_NOTES: Readonly<Record<OperationPayoutMode, string>> = Object.freeze({
    equal: 'Everyone on the roster gets the same share.',
    weighted: 'Each share follows how long they were on the roster while it ran.',
    role: 'Shares follow the weight your org sets for each seat role.',
    custom: 'You set every share. They must add up to 100%.',
});

/** The same notes once the treasury has settled the operation: what the split was, never what an officer may still do. */
export const PAYOUT_MODE_SETTLED_NOTES: Readonly<Record<OperationPayoutMode, string>> = Object.freeze({
    equal: 'Everyone on the roster got the same share.',
    weighted: 'Each share followed how long they were on the roster while it ran.',
    role: 'Each share followed the weight of the seat role held at the close.',
    custom: 'Every share was set by hand.',
});

/** Each split's name as the pickers write it (the pass's words). */
export const PAYOUT_MODE_LABELS: Readonly<Record<OperationPayoutMode, string>> = Object.freeze({
    equal: 'Even',
    weighted: 'By time',
    role: 'By role weight',
    custom: 'Custom',
});

export function isOperationPayoutMode(value: unknown): value is OperationPayoutMode {
    return typeof value === 'string' && (OPERATION_PAYOUT_MODES as readonly string[]).includes(value);
}

export function isSettablePayoutMode(value: unknown): value is OperationPayoutMode {
    return typeof value === 'string' && (SETTABLE_PAYOUT_MODES as readonly string[]).includes(value);
}

/** The refusal, in words, of a split nobody can pick: an unknown word, or one whose split is not built yet. */
export function payoutModeRefusedWords(): string {
    const names = SETTABLE_PAYOUT_MODES.map((m) => PAYOUT_MODE_LABELS[m]);
    const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}` : names.join('');
    return `Pick ${list} for how the take is split.`;
}
