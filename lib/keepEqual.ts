/**
 * `keepEqual(held, next)` answers `next` with every part equal to `held`'s part replaced by `held`'s own object: the whole of
 * `held` when nothing moved, so a `setX(prev => keepEqual(prev, next))` is a no-op for React and commits nobody; and, when
 * one row moved, every other row (matched by `id` where the rows carry one, else by place) and every equal nested blob is
 * still the object a memo already holds. Plain JSON only (what a bundle read answers): an array, a plain object or a
 * primitive; anything else (a Date, a Map, a class) is equal only to itself.
 *
 * Imports nothing: a browser module (tests/clientProgramBoundary.test.ts).
 */

const isPlain = (v: unknown): v is Record<string, unknown> => {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
    // Some realm's Object.prototype (or none): a parsed body is plain whichever realm parsed it; a class instance is not.
    const proto = Object.getPrototypeOf(v);
    return proto === null || Object.getPrototypeOf(proto) === null;
};

type RowId = string | number;
const rowIdOf = (v: unknown): RowId | undefined => {
    if (!isPlain(v)) return undefined;
    const id = v.id;
    return typeof id === 'number' || typeof id === 'string' ? id : undefined;
};

function keepArray(held: readonly unknown[], next: readonly unknown[]): readonly unknown[] {
    // Rows that carry an id are matched by it (a row added at the top keeps every row below it); others by place.
    let byId: Map<RowId, unknown> | null = null;
    for (const row of held) {
        const id = rowIdOf(row);
        if (id === undefined) continue;
        if (!byId) byId = new Map();
        if (!byId.has(id)) byId.set(id, row);
    }
    let same = held.length === next.length;
    const out = next.map((row, i) => {
        const id = rowIdOf(row);
        const was = id !== undefined && byId ? (byId.has(id) ? byId.get(id) : undefined) : held[i];
        const kept = was === undefined ? row : keepEqual(was, row);
        if (kept !== held[i]) same = false;
        return kept;
    });
    return same ? held : out;
}

function keepObject(held: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
    const keys = Object.keys(next);
    let same = keys.length === Object.keys(held).length;
    const out: Record<string, unknown> = {};
    for (const k of keys) {
        const has = Object.prototype.hasOwnProperty.call(held, k);
        const kept = has ? keepEqual(held[k], next[k]) : next[k];
        if (!has || kept !== held[k]) same = false;
        out[k] = kept;
    }
    return same ? held : out;
}

export function keepEqual<T>(held: unknown, next: T): T {
    if (Object.is(held, next)) return next;
    if (Array.isArray(next)) return (Array.isArray(held) ? keepArray(held, next) : next) as T;
    if (isPlain(next)) return (isPlain(held) ? keepObject(held, next) : next) as T;
    return next;
}
