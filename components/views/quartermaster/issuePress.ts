import { isTransportFailure } from '../../shared/ui/surface/refusalWords';

/**
 * One press, one issue (Issue kit, qm:issue_bulk's pressKey). A member's press key is held while the answer to its press was lost,
 * with the kit that press sent, for the life of the tab: closing the dialog and opening it again sends the same key, so the same kit
 * gets the first answer and a changed one 409 PRESS_REUSED (never a second issue). Held as long as the server holds a press
 * (lib/db/qmPressOnce.ts, 15 minutes from the first send); an answer or a refusal ends it.
 */
export interface HeldPress {
    key: string;
    lines: Array<{ inventoryId: number; quantity: number }>;
    operationId: string;
    /** When the press was first sent (ms). */
    at: number;
}

const PRESS_HELD_MS = 15 * 60_000;

const held = new Map<number, HeldPress>();

/** The press held for this member, if its answer was lost less than 15 minutes ago. */
export function heldPress(memberId: number, now: number = Date.now()): HeldPress | undefined {
    const press = held.get(memberId);
    if (press && now - press.at >= PRESS_HELD_MS) {
        held.delete(memberId);
        return undefined;
    }
    return press;
}

export function holdPress(memberId: number, press: HeldPress): void {
    held.set(memberId, press);
}

export function endPress(memberId: number): void {
    held.delete(memberId);
}

/** Tests only: forget every held press. */
export function forgetHeldPressesForTests(): void {
    held.clear();
}

/**
 * Whether a failed press's answer was lost, so the kit may have gone. The server answered only when the API client read a reply of
 * ours: it sets a numeric `status` on every one (services/apiService.ts sendRpc), and its own words for a reply that was not our JSON
 * (a proxy's 502/504) are the wire's. Anything else is lost: the fetch rejected, or the body was cut while it was read (Chrome's
 * "network error", Firefox's "Error in body stream", a SyntaxError on half a body).
 */
export function answerLost(err: unknown): boolean {
    if (!(err instanceof Error)) return true;
    const status = (err as { status?: unknown }).status;
    return typeof status !== 'number' || isTransportFailure(err.message);
}
