import { describe, it, expect } from 'vitest';
import { listMetaOf, pickListMeta, listProvenance, isKnownComplete } from '../lib/listMeta';
import { isBoundedRead, provenanceDisclosure } from '../lib/provenance';

// =============================================================================
// lib/listMeta.ts: the one builder, the one landing guard, the one adapter
// =============================================================================
// A list's meta is exactly four keys, rebuilt literally; a missing or malformed meta is "not
// known complete"; a saturated window prints ONE kit line and an unsaturated one prints
// nothing; and no key on a meta ever counts something withheld.

const KEYS = ['cap', 'oldestIncludedAt', 'returned', 'saturated'];
/** A meta never names a count of rows the viewer does not hold. */
const FORBIDDEN_KEY = /withheld|hidden|total|count/i;

const row = (id: number, created_at: string | null, extra: Record<string, unknown> = {}) => ({ id, created_at, secret: 'x', ...extra });

describe('listMetaOf — a literal, four keys, from the rows on the wire', () => {
    it('exactly four keys, whatever the rows carry', () => {
        const meta = listMetaOf([row(1, '2026-09-20T10:00:00Z', { total: 9, withheld: 3 })], 200, (r) => r.created_at);
        expect(Object.keys(meta).sort()).toEqual(KEYS);
        for (const k of Object.keys(meta)) expect(k).not.toMatch(FORBIDDEN_KEY);
    });

    it('saturated is returned >= cap — full at exactly the cap, not below it', () => {
        const mk = (n: number) => Array.from({ length: n }, (_, i) => row(i, null));
        expect(listMetaOf(mk(199), 200)).toEqual({ cap: 200, returned: 199, saturated: false, oldestIncludedAt: null });
        expect(listMetaOf(mk(200), 200).saturated).toBe(true);
        expect(listMetaOf([], 200)).toEqual({ cap: 200, returned: 0, saturated: false, oldestIncludedAt: null });
    });

    it('oldestIncludedAt is the LAST row\'s stamp (newest-first), verbatim, and null without a stamp reader', () => {
        const rows = [row(3, '2026-09-20T12:00:00.123456Z'), row(2, '2026-09-19T08:00:00Z'), row(1, '2026-09-18T01:02:03.000001Z')];
        expect(listMetaOf(rows, 200, (r) => r.created_at).oldestIncludedAt).toBe('2026-09-18T01:02:03.000001Z');
        expect(listMetaOf(rows, 200).oldestIncludedAt).toBeNull();
        // A last row with no usable stamp claims none — never an earlier row's, never "".
        expect(listMetaOf([row(2, '2026-09-19T08:00:00Z'), row(1, null)], 200, (r) => r.created_at).oldestIncludedAt).toBeNull();
        expect(listMetaOf([row(1, '')], 200, (r) => r.created_at).oldestIncludedAt).toBeNull();
    });
});

describe('pickListMeta — the landing guard is an allowlist rebuild', () => {
    const good = { cap: 200, returned: 200, saturated: true, oldestIncludedAt: '2026-09-18T00:00:00Z' };

    it('rebuilds the four keys and drops anything else', () => {
        const picked = pickListMeta({ ...good, total: 999, withheldCount: 4, hiddenIds: ['x'], oldestIncludedId: 'SR-1' });
        expect(picked).toEqual(good);
        expect(Object.keys(picked ?? {}).sort()).toEqual(KEYS);
        // A fresh object, not the payload's.
        const src = { ...good };
        expect(pickListMeta(src)).not.toBe(src);
    });

    it('refuses the malformed — null, never a best guess', () => {
        const bad: unknown[] = [
            null, undefined, 0, 'meta', [], [good],
            { ...good, cap: '200' },
            { ...good, cap: 0 },
            { ...good, cap: 1.5 },
            { ...good, returned: -1 },
            { ...good, returned: 201 },          // more rows than the cap is not a window
            { ...good, returned: Number.NaN },
            { ...good, saturated: 'yes' },
            { ...good, saturated: undefined },
            { ...good, oldestIncludedAt: 17 },
            { cap: 200, returned: 1, saturated: false },   // oldestIncludedAt missing (undefined ≠ null)
        ];
        for (const v of bad) expect(pickListMeta(v), JSON.stringify(v)).toBeNull();
    });

    it('accepts a null stamp and an unsaturated full roster (count exactly at the cap)', () => {
        expect(pickListMeta({ cap: 10_000, returned: 10_000, saturated: false, oldestIncludedAt: null }))
            .toEqual({ cap: 10_000, returned: 10_000, saturated: false, oldestIncludedAt: null });
    });
});

describe('null is never "complete"', () => {
    it('isKnownComplete is true only for a well-formed meta that says so', () => {
        expect(isKnownComplete(null)).toBe(false);
        expect(isKnownComplete(undefined)).toBe(false);
        expect(isKnownComplete(pickListMeta({ cap: 200, returned: 3, saturated: false, oldestIncludedAt: null }))).toBe(true);
        expect(isKnownComplete(pickListMeta({ cap: 200, returned: 200, saturated: true, oldestIncludedAt: null }))).toBe(false);
        // A malformed meta lands null — and null is not complete.
        expect(isKnownComplete(pickListMeta({ cap: 200, returned: 3, saturated: 'false', oldestIncludedAt: null }))).toBe(false);
    });
});

describe('listProvenance — one kit line for a saturated window, nothing otherwise', () => {
    it('saturated: false ⇒ no provenance (and so no `limit` to trip the kit)', () => {
        expect(listProvenance({ cap: 200, returned: 12, saturated: false, oldestIncludedAt: '2026-09-01T00:00:00Z' }, { what: 'cautions', remedy: '' })).toBeNull();
        expect(listProvenance(null, { what: 'cautions', remedy: '' })).toBeNull();
    });

    it('a full window is a bounded partial read naming the cap and the oldest row', () => {
        const p = listProvenance({ cap: 200, returned: 200, saturated: true, oldestIncludedAt: '2026-09-01T10:00:00Z' }, { what: 'cautions', remedy: '' });
        expect(p).toEqual({ scope: 'partial', counted: 200, of: null, limit: 200, what: 'cautions', oldest: '2026-09-01T10:00:00Z', remedy: '' });
        expect(p && isBoundedRead(p)).toBe(true);
        expect(p && provenanceDisclosure(p)).toEqual({
            headline: 'Showing the first 200 cautions (ceiling 200)',
            detail: 'Cautions older than 2026-09-01 are not included.',
        });
    });

    it('saturated below the cap (a roster whose paging stopped short) still discloses — no `limit` that would silence it', () => {
        const p = listProvenance({ cap: 10_000, returned: 4_000, saturated: true, oldestIncludedAt: null }, { what: 'members', remedy: '' });
        expect(p).not.toBeNull();
        expect(p).not.toHaveProperty('limit');
        expect(p).not.toHaveProperty('oldest');
        expect(p && isBoundedRead(p)).toBe(true);
        expect(p && provenanceDisclosure(p)?.headline).toBe('Showing the first 4,000 members');
    });

    it('carries no withheld / hidden / total key (`counted` is the kit\'s rows-shown, the meta\'s own `returned`)', () => {
        const p = listProvenance({ cap: 200, returned: 200, saturated: true, oldestIncludedAt: null }, { what: 'cautions', remedy: '', whose: "the org's" });
        expect(p?.counted).toBe(200);
        for (const k of Object.keys(p ?? {})) expect(k).not.toMatch(/withheld|hidden|total/i);
        // `of` is the kit's known-total slot: always null here — the window never claims a total.
        expect(p?.of).toBeNull();
    });
});
