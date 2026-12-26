/**
 * The honesty of a windowed list, built once and read once.
 *
 * The server builds a meta with `listMetaOf` on the SAME org- and viewer-scoped query as the rows
 * it describes; the client lands it with `pickListMeta` and turns it into the kit's provenance
 * line with `listProvenance`. Three rules hold everywhere:
 *
 *   1. Exactly four keys, rebuilt literally — never a spread of a reader's row or a payload, so
 *      a column or a stray key can never ride out on a meta.
 *   2. Only where the viewer's filter is ENTIRELY in SQL (requests, warrants, the roster). A
 *      list whose rows are dropped after the cap gets no meta: `cap − returned` there would be
 *      a count of rows the viewer may not see. There is no withheld / hidden / total count
 *      here.
 *   3. A missing or malformed meta means "not known to be complete", never "complete".
 *
 * Plain module, type-only imports, so it compiles under both tsconfigs (like `lib/provenance.ts`).
 */
import type { ListMeta } from '../types.js';
import type { ProvenanceInput } from './provenance.js';

/**
 * The meta for a newest-first window read with `.limit(cap)`. `saturated` is `returned >= cap`:
 * a window that came back full may have more behind it (conservative — exactly `cap` rows reads as
 * saturated, which is what the kit's `counted >= limit` rule expects). `oldestIncludedAt` is the
 * stamp of the LAST row, a row that is on the wire; pass no `stampOf` for a list with no recency
 * order (it is then null).
 */
export function listMetaOf<T>(rows: readonly T[], cap: number, stampOf?: (row: T) => unknown): ListMeta {
    const returned = rows.length;
    const stamp = returned > 0 && stampOf ? stampOf(rows[returned - 1]) : null;
    return {
        cap,
        returned,
        saturated: returned >= cap,
        oldestIncludedAt: typeof stamp === 'string' && stamp !== '' ? stamp : null,
    };
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/**
 * The client's landing guard AND an allowlist rebuild: the four keys, type-checked, copied into a
 * fresh object (an extra key a server bug adds is dropped here too). Anything malformed is null,
 * and null is "not known to be complete" — see `isKnownComplete`.
 */
export function pickListMeta(v: unknown): ListMeta | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const m = v as Record<string, unknown>;
    const { cap, returned, saturated, oldestIncludedAt } = m;
    if (!isCount(cap) || cap === 0 || !isCount(returned) || returned > cap) return null;
    if (typeof saturated !== 'boolean') return null;
    if (oldestIncludedAt !== null && typeof oldestIncludedAt !== 'string') return null;
    return { cap, returned, saturated, oldestIncludedAt };
}

/** True only for a well-formed meta that says the window holds everything. Null is never complete. */
export function isKnownComplete(meta: ListMeta | null | undefined): boolean {
    return !!meta && meta.saturated === false;
}

/**
 * The kit `Provenance` / `ProvenanceEmpty` input for a saturated window, else null (nothing to
 * disclose). `counted` is the fetch-time `returned` (realtime by-id patches never touch the meta).
 *
 * `limit` rides ONLY when the window actually reached its cap: the kit reads `counted >= limit` as
 * the bound (`lib/provenance.ts` isBoundedRead), so a `limit` above `counted` would silence a
 * saturated window (a roster whose paging stopped short), and a `limit` on an unsaturated one would
 * print a ceiling that was never hit. Without it the kit takes the partial scope at its word.
 * `remedy: ''` when the screen has no control that reaches the rest — the headline still discloses
 * the bound.
 */
export function listProvenance(
    meta: ListMeta | null | undefined,
    opts: { what: string; remedy: string; whose?: ProvenanceInput['whose'] },
): ProvenanceInput | null {
    if (!meta || !meta.saturated) return null;
    return {
        scope: 'partial',
        counted: meta.returned,
        of: null,
        ...(meta.returned >= meta.cap ? { limit: meta.cap } : {}),
        what: opts.what,
        ...(meta.oldestIncludedAt ? { oldest: meta.oldestIncludedAt } : {}),
        ...(opts.whose ? { whose: opts.whose } : {}),
        remedy: opts.remedy,
    };
}
