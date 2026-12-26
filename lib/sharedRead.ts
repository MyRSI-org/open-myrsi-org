// One read shared by the callers that need it at about the same time.
//
// `sharedRead(key, maxAgeMs, read)` runs `read` once for everyone who asks while it is in flight (single flight), and hands its
// answer to a caller that asks within `maxAgeMs` of the moment that read was SENT (bounded by the answer's age, never by a
// minute boundary or a tick). Past that, the next caller reads afresh.
//
// A failed read is never shared: the callers already waiting on it get its failure (each then fails closed, as it would had it read
// for itself and failed), nothing is kept, and the next caller reads afresh. Process state only, no import: nothing here reaches a
// database, so the tests' setup can forget it between tests (`_resetSharedReads`).

interface Slot { sentAtMs: number; answer: Promise<unknown>; settled: boolean; failed: boolean }

const slots = new Map<string, Slot>();

/** The answer `read` gives, shared as above. `maxAgeMs` 0 shares only a read still in flight. */
export function sharedRead<T>(key: string, maxAgeMs: number, read: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const held = slots.get(key);
    if (held && !held.failed) {
        if (!held.settled) return held.answer as Promise<T>;
        const age = now - held.sentAtMs;
        // A clock that went back reads as stale: the answer is never older than it claims.
        if (age >= 0 && age <= maxAgeMs) return held.answer as Promise<T>;
    }
    const slot: Slot = { sentAtMs: now, answer: Promise.resolve(), settled: false, failed: false };
    const answer = (async () => read())();
    slot.answer = answer;
    slots.set(key, slot);
    answer.then(
        () => { slot.settled = true; },
        () => {
            slot.settled = true;
            slot.failed = true;
            if (slots.get(key) === slot) slots.delete(key);
        },
    );
    return answer;
}

/** Forget a key's answer (the next caller reads afresh). A read in flight still answers the callers already waiting on it. */
export function forgetSharedRead(key: string): void {
    slots.delete(key);
}

/** Tests: forget every shared answer (a fresh process). */
export function _resetSharedReads(): void {
    slots.clear();
}
