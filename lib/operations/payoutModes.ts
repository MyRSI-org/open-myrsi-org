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
    equal: 'Equal shares.',
    weighted: 'Shares follow time on the roster.',
    role: "Shares follow each seat role's weight.",
    custom: 'Shares are set by hand and total 100%.',
});

/** The same notes once the treasury has settled the operation: what the split was, never what an officer may still do. */
export const PAYOUT_MODE_SETTLED_NOTES: Readonly<Record<OperationPayoutMode, string>> = Object.freeze({
    equal: 'Equal shares.',
    weighted: 'Shares followed time on the roster.',
    role: 'Shares followed the seat role held at close.',
    custom: 'Shares were set by hand.',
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
    return `Select a payout split: ${list}.`;
}
