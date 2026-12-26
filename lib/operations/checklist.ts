/**
 * The publish checklist: the one blocking checklist in v16. It names the gaps; it never greys a
 * control (a gap is shown, a permission is hidden). Pure: the server refuses a publish or a go-live
 * on the same list the client draws (`OP_NOT_RUNNABLE`, data `{ missing }`).
 */

export type OperationChecklistKey = 'start' | 'mission' | 'seat' | 'comms' | 'payout';

export interface OperationChecklistItem {
    key: OperationChecklistKey;
    label: string;
    done: boolean;
    /** False for the optional line (a payout model): shown, never refused on. */
    blocking: boolean;
}

/** What the list reads: the op's own columns and two counts the server reads explicitly (never safeFetch). */
export interface OperationChecklistInput {
    scheduledStart?: string | null;
    /** The mission line: the operation's description. */
    description?: string | null;
    /** Seats a member can claim: elements and seats that are not ships with seats. */
    seatCount: number;
    /** Entries in the comms plan. */
    commsPlanCount: number;
    payoutMode?: string | null;
}

export type OperationChecklistPurpose = 'publish' | 'goLive';

const LABELS: Readonly<Record<OperationChecklistKey, string>> = Object.freeze({
    start: 'A start time',
    mission: 'A mission line',
    seat: 'At least one seat',
    comms: 'A comms net',
    payout: 'A payout model',
});

/** The gap, as the refusal says it ("Not ready to publish: no comms net."). */
export const CHECKLIST_GAP_WORDS: Readonly<Record<OperationChecklistKey, string>> = Object.freeze({
    start: 'no start time',
    mission: 'no mission line',
    seat: 'no seat',
    comms: 'no comms net',
    payout: 'no payout model',
});

const filled = (v: string | null | undefined): boolean => typeof v === 'string' && v.trim().length > 0;

/**
 * The list, in its order. Going live now needs no start time (it starts now) and — since joining needs no
 * seat — no seat and no comms net either: those two block a scheduled publish only, and seats can be added
 * after go-live. The mission line blocks both. The payout model is optional: an operation that pays nothing
 * is still an operation.
 */
export function operationChecklist(input: OperationChecklistInput, purpose: OperationChecklistPurpose = 'publish'): OperationChecklistItem[] {
    const startValid = filled(input.scheduledStart) && Number.isFinite(Date.parse(String(input.scheduledStart)));
    const publishing = purpose === 'publish';
    return [
        { key: 'start', label: LABELS.start, done: startValid, blocking: publishing },
        { key: 'mission', label: LABELS.mission, done: filled(input.description), blocking: true },
        { key: 'seat', label: LABELS.seat, done: input.seatCount > 0, blocking: publishing },
        { key: 'comms', label: LABELS.comms, done: input.commsPlanCount > 0, blocking: publishing },
        { key: 'payout', label: LABELS.payout, done: filled(input.payoutMode), blocking: false },
    ];
}

/** The blocking lines not yet done, in order. */
export function checklistGaps(items: readonly OperationChecklistItem[]): OperationChecklistKey[] {
    return items.filter((i) => i.blocking && !i.done).map((i) => i.key);
}

/** "Not ready to publish: no start time, no comms net." */
export function notReadyWords(purpose: OperationChecklistPurpose, gaps: readonly OperationChecklistKey[]): string {
    const what = purpose === 'publish' ? 'publish' : 'go live';
    return `Not ready to ${what}: ${gaps.map((g) => CHECKLIST_GAP_WORDS[g]).join(', ')}.`;
}
