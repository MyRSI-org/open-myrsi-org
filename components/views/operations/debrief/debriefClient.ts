/**
 * The window event the operation's shell listens on to re-read its DETAIL (the debrief block, the
 * entries, the log). The realtime relay raises the same event for `operation_update`; a write from
 * this phase raises it at once, so the writer never waits on the socket (and still sees its write
 * when the socket is down). Id only.
 */
export const OPERATION_DETAIL_REFRESH_EVENT = 'app:realtime:operation-detail-refresh';

/**
 * Whether that event is this operation's: it names it, or it names none. The relay's trailing call names none (it stands for
 * every signal the burst suppressed, this operation's perhaps among them), as a series' signal does.
 */
export function heardByOperation(detail: unknown, operationId: string): boolean {
    const named = (detail as { operationId?: unknown } | null | undefined)?.operationId;
    return named === undefined || named === operationId;
}

export function announceDetailChanged(operationId: string): void {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent(OPERATION_DETAIL_REFRESH_EVENT, { detail: { operationId } }));
}

/** The words of a refusal, without the support reference the RPC client appends ("… (ref: 1a2b)"). */
export function refusalWords(e: unknown, fallback = 'Try again.'): string {
    const raw = e instanceof Error ? e.message : '';
    const words = raw.replace(/\s*\(ref: [^)]*\)\s*$/, '').trim();
    return words || fallback;
}

// REVIEW NOMINATIONS on the centre's rail opens the debrief at its awards: one press's landing, so a reload or a later visit to
// the same operation opens the debrief itself. The address names the tab; it has no word for a place inside one.
let awardsLanding: string | null = null;

export function landOnAwards(operationId: string): void {
    awardsLanding = operationId;
}

export function takeAwardsLanding(operationId: string): boolean {
    if (awardsLanding !== operationId) return false;
    awardsLanding = null;
    return true;
}
