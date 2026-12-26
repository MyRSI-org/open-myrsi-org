// How a name an org typed is matched to a platform catalogue row (a place is linked to a
// platform location "only on exactly one exact name match").
//
// THE FOLD is NFC, then trim, then lower case — and nothing else. No whitespace is collapsed and
// no punctuation is stripped: "Area 18" is not "Area18", and "Grim-HEX" is not "Grim HEX". A
// looser fold would pin a place to a row the org never named; a name the fold misses stays exactly
// as typed and is reported, which is the cheap failure.
//
// A catalogue row answers to its `name` and to its `nickname` (the only alias the location
// catalogue has — lib/db/locations.ts; commodities have none). One row hit through both counts
// once. A blank name matches nothing.

/** A catalogue row as the matcher needs it. */
export interface CatalogueNameRow {
    id: number;
    name: string | null;
    nickname?: string | null;
}

/** Folded name → the distinct catalogue ids answering to it, ascending. */
export type CatalogueNameIndex = ReadonlyMap<string, readonly number[]>;

export type CatalogueMatch =
    | { kind: 'one'; id: number }
    | { kind: 'none' }
    | { kind: 'many'; ids: readonly number[] };

const NONE: CatalogueMatch = Object.freeze({ kind: 'none' });

/** NFC → trim → lower case. Anything that is not a string folds to '' (which matches nothing). */
export function foldCatalogueName(value: unknown): string {
    if (typeof value !== 'string') return '';
    return value.normalize('NFC').trim().toLowerCase();
}

/**
 * Index `rows` by folded name and nickname. A row whose id is not a positive integer cannot be
 * linked to, so it is left out; a blank name or nickname adds no key.
 */
export function buildNameIndex(rows: Iterable<CatalogueNameRow>): CatalogueNameIndex {
    const byKey = new Map<string, Set<number>>();
    const add = (label: unknown, id: number) => {
        const key = foldCatalogueName(label);
        if (key === '') return;
        const ids = byKey.get(key);
        if (ids) ids.add(id);
        else byKey.set(key, new Set([id]));
    };
    for (const row of rows) {
        if (!Number.isSafeInteger(row.id) || row.id <= 0) continue;
        add(row.name, row.id);
        add(row.nickname, row.id);
    }
    const index = new Map<string, readonly number[]>();
    for (const [key, ids] of byKey) index.set(key, Object.freeze([...ids].sort((a, b) => a - b)));
    return index;
}

/** Exactly one catalogue row answers to `name` → `one`; none → `none`; two or more → `many`. */
export function matchOne(index: CatalogueNameIndex, name: unknown): CatalogueMatch {
    const key = foldCatalogueName(name);
    if (key === '') return NONE;
    const ids = index.get(key);
    if (ids === undefined || ids.length === 0) return NONE;
    if (ids.length === 1) return { kind: 'one', id: ids[0] };
    return { kind: 'many', ids };
}
