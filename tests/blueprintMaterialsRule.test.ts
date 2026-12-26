import { describe, it, expect } from 'vitest';
import {
    normaliseBill, billReadiness, materialKey, BILL_WORDS, BILL_LINES_MAX, type MaterialLine, type ShelfFigure,
} from '../lib/blueprintMaterials';
import { MATERIAL_QUANTITY_MAX } from '../lib/marketplace';

// =============================================================================
// The bill of materials rule (lib/blueprintMaterials.ts); a bill is catalogue lines checked as 036 checks them, and
// Blocked is derived from the shelves at each read, never stored.
// =============================================================================

describe('a bill is catalogue lines, each once', () => {
    it('an item and a commodity line keep their order', () => {
        expect(normaliseBill([{ qmCatalogId: 7, quantity: 1 }, { platformCommodityId: 3, quantity: 40 }])).toEqual({ ok: true, lines: [
            { qmCatalogId: 7, platformCommodityId: null, quantity: 1, sortOrder: 0 },
            { qmCatalogId: null, platformCommodityId: 3, quantity: 40, sortOrder: 1 },
        ] });
    });

    it.each([
        ['both an item and a commodity', [{ qmCatalogId: 7, platformCommodityId: 3, quantity: 1 }], BILL_WORDS.ONE_MATERIAL],
        ['neither', [{ quantity: 1 }], BILL_WORDS.ONE_MATERIAL],
        ['an id that is not one', [{ qmCatalogId: -2, quantity: 1 }], BILL_WORDS.ONE_MATERIAL],
        ['none of it', [{ qmCatalogId: 7, quantity: 0 }], BILL_WORDS.QUANTITY],
        ['part of one', [{ qmCatalogId: 7, quantity: 1.5 }], BILL_WORDS.QUANTITY],
        ['past the most', [{ qmCatalogId: 7, quantity: MATERIAL_QUANTITY_MAX + 1 }], BILL_WORDS.QUANTITY],
        ['a material twice', [{ platformCommodityId: 3, quantity: 1 }, { platformCommodityId: 3, quantity: 2 }], BILL_WORDS.TWICE],
    ])('refused: %s', (_why, lines, words) => {
        expect(normaliseBill(lines)).toEqual({ ok: false, words });
    });

    it(`at most ${BILL_LINES_MAX} lines`, () => {
        const lines = (n: number) => Array.from({ length: n }, (_, i) => ({ qmCatalogId: i + 1, quantity: 1 }));
        expect(normaliseBill(lines(BILL_LINES_MAX)).ok).toBe(true);
        expect(normaliseBill(lines(BILL_LINES_MAX + 1))).toEqual({ ok: false, words: BILL_WORDS.TOO_MANY });
    });

    it('an item and a commodity with the same id are different materials', () => {
        expect(materialKey({ qmCatalogId: 3 })).not.toBe(materialKey({ platformCommodityId: 3 }));
        expect(normaliseBill([{ qmCatalogId: 3, quantity: 1 }, { platformCommodityId: 3, quantity: 1 }]).ok).toBe(true);
    });
});

describe('Blocked is read from the shelves, never stored', () => {
    const drive: MaterialLine = { qmCatalogId: 7, platformCommodityId: null, quantity: 1, sortOrder: 0 };
    const titanium: MaterialLine = { qmCatalogId: null, platformCommodityId: 3, quantity: 40, sortOrder: 1 };
    const shelves = (driveFree: number | null, tiFree: number | null) => new Map<string, ShelfFigure>([
        [materialKey(drive), { name: 'Quantum drive', unit: null, free: driveFree }],
        [materialKey(titanium), { name: 'Titanium', unit: 'SCU', free: tiFree }],
    ]);

    it('ready when every line was read and is enough', () => {
        expect(billReadiness([drive, titanium], shelves(1, 40))).toMatchObject({ state: 'ready', blockedLine: null });
    });

    it('blocked names what is short, in the drawing\'s words', () => {
        const r = billReadiness([drive, titanium], shelves(1, 0));
        expect(r.state).toBe('blocked');
        expect(r.blockedLine).toBe('Blocked: needs 40 SCU Titanium the org hasn\'t got');
        expect(r.lines.map((l) => l.state)).toEqual(['enough', 'short']);
        expect(billReadiness([drive, titanium], shelves(0, 15)).blockedLine).toBe('Blocked: needs 1 Quantum drive and 25 SCU Titanium the org hasn\'t got');
    });

    it('the same bill reads again when the shelves change: nothing about it was kept', () => {
        const lines = [drive, titanium];
        expect(billReadiness(lines, shelves(1, 0)).state).toBe('blocked');
        expect(billReadiness(lines, shelves(1, 40)).state).toBe('ready');
        expect(Object.keys(lines[1])).not.toContain('blocked');
    });

    it('a store it could not read is never drawn as enough', () => {
        expect(billReadiness([drive, titanium], shelves(1, null))).toMatchObject({ state: 'unknown', blockedLine: null });
        expect(billReadiness([drive, titanium], new Map())).toMatchObject({ state: 'unknown' });
        expect(billReadiness([drive, titanium], shelves(0, null)).state).toBe('blocked');
    });

    it('a build count multiplies the bill; a shelf figure below nothing is nothing', () => {
        expect(billReadiness([titanium], shelves(0, 100), 3)).toMatchObject({ state: 'blocked', blockedLine: 'Blocked: needs 20 SCU Titanium the org hasn\'t got' });
        expect(billReadiness([titanium], shelves(0, -5)).lines[0]).toMatchObject({ need: 40, short: 40 });
        expect(() => billReadiness([titanium], shelves(0, 0), 0)).toThrow();
    });

    it('large figures read with separators', () => {
        const big: MaterialLine = { ...titanium, quantity: 12_000 };
        expect(billReadiness([big], shelves(0, 0)).blockedLine).toBe('Blocked: needs 12,000 SCU Titanium the org hasn\'t got');
    });
});
