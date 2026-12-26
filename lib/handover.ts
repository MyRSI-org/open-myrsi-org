/**
 * One answer read for a record BEFORE the record is on screen (an address: a push tap, a shared link, a reload, Back or Forward),
 * kept until the record takes it as its own first answer. One at a time: a later one replaces it. A record that does not open in
 * HANDOVER_MS (the member went elsewhere, its code never came) reads for itself when it does, so a later visit never draws a
 * stale one.
 */
export const HANDOVER_MS = 10_000;

export interface Handover<T> {
    /** `onEnd` runs once, when the answer is taken, dropped, replaced or out of time. */
    give(id: string, value: T, onEnd?: () => void): void;
    /** Left where it is: a render may read it more than once. */
    peek(id: string): T | null;
    take(id: string): T | null;
    drop(id: string): void;
}

export function createHandover<T>(): Handover<T> {
    let held: { id: string; value: T; end: () => void } | null = null;
    const clear = () => {
        const was = held;
        held = null;
        was?.end();
    };
    const peek = (id: string): T | null => (held !== null && held.id === id ? held.value : null);
    return {
        give(id, value, onEnd) {
            clear();
            const limit = setTimeout(() => { if (held?.end === end) clear(); }, HANDOVER_MS);
            const end = () => {
                clearTimeout(limit);
                onEnd?.();
            };
            held = { id, value, end };
        },
        peek,
        take(id) {
            const value = peek(id);
            if (held?.id === id) clear();
            return value;
        },
        drop(id) {
            if (held?.id === id) clear();
        },
    };
}
