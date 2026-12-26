// How a module reader runs the statements it may run together. Every screen reads at once (the default, unchanged); a search
// reads one statement at a time, because its pool counts statements, not kinds. The answer is the same either way: only the
// order the statements are sent in differs.

/** A reader's pace: at once (absent, the screens), or one statement at a time (`sequenced`, a search's slot). */
export interface ReadPace { readonly sequenced?: boolean }

/** One statement at a time: what a search passes. */
export const SEQUENCED: ReadPace = Object.freeze({ sequenced: true });

/** Run these reads at the pace asked: all at once (Promise.all), or each after the last has answered, in order. */
export async function atPace<T>(pace: ReadPace | undefined, reads: ReadonlyArray<() => Promise<T>>): Promise<T[]> {
    if (pace?.sequenced !== true) return Promise.all(reads.map((r) => r()));
    const out: T[] = [];
    for (const r of reads) out.push(await r());
    return out;
}

/**
 * A door for the reads of ONE answer that may run together: at most `most` of them in flight at once, the rest started
 * in the order they came as each answers. The answer is the same as reading in a row; it only bounds how much of
 * PostgREST's pool (10) one request holds.
 */
export type ReadDoor = <T>(read: () => Promise<T>) => Promise<T>;

export function readDoor(most: number): ReadDoor {
    let inFlight = 0;
    const waiting: Array<() => void> = [];
    return async <T>(read: () => Promise<T>): Promise<T> => {
        if (inFlight >= most) await new Promise<void>((go) => waiting.push(go));
        else inFlight += 1;
        try {
            return await read();
        } finally {
            // The place is handed to the next read waiting, else given back.
            const next = waiting.shift();
            if (next) next();
            else inFlight -= 1;
        }
    };
}

/** These reads together through a list's door, each in its own place; in a row without one. The answers come back in order. */
export async function throughDoor<T>(door: ReadDoor | undefined, reads: ReadonlyArray<() => Promise<T>>): Promise<T[]> {
    return door ? Promise.all(reads.map((r) => door(r))) : atPace(SEQUENCED, reads);
}
