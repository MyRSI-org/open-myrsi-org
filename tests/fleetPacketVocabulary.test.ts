import { describe, it, expect } from 'vitest';
import { HULL_SIZES } from '../lib/fleet/sizes';
import { CAPABILITY_GROUPS } from '../lib/fleet/capability';
import {
    LOAN_DUE_DAYS_MAX, LOAN_LABEL_MAX, LOAN_NOTE_MAX, borrowerLabelOf, dueAtProblem, handoverNoteOf, loanStateOf,
} from '../lib/fleet/loans';
import { REPAIR_FAULT_MAX, REPAIR_MONEY_MAX, isLiveRepairState, repairFaultOf, repairMoneyOf, repairReportOf } from '../lib/fleet/repairs';
import {
    DIAGRAM_NAME_MAX, ELEMENTS_PER_DIAGRAM_MAX, GRID_CELLS, TEMPLATE_KEY_MAX, TILES_PER_DIAGRAM_MAX, areasOverlap, diagramLayoutProblems,
    diagramNameOf, elementPurposeOf, footprintOf, isDiagramKind, tileFitsGrid, type DiagramLayout,
} from '../lib/fleet/diagrams';
import { DIAGRAM_TEMPLATES, diagramTemplateOf, templateLayout } from '../lib/fleet/diagramTemplates';

// =============================================================================
// The packet's pure rules beyond the CHECKs (lib/fleet/loans.ts, repairs.ts, diagrams.ts, diagramTemplates.ts)
// =============================================================================
// What the database cannot hold and every writer checks in code: a due date within 30 days, text bounds by code point with
// no control character, a tile's footprint by its size inside the grid and its element and never over another tile, the
// caps, and the five shipped templates each a valid layout of empty slots by role and size.

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 9, 28, 12, 0, 0);

describe('loans', () => {
    it('a due date: after now and at most 30 days ahead, else said why', () => {
        expect(dueAtProblem(new Date(NOW + DAY).toISOString(), NOW)).toBeNull();
        expect(dueAtProblem(new Date(NOW + LOAN_DUE_DAYS_MAX * DAY).toISOString(), NOW)).toBeNull();
        expect(dueAtProblem(new Date(NOW + LOAN_DUE_DAYS_MAX * DAY + 1000).toISOString(), NOW)).toBe('too_far');
        expect(dueAtProblem(new Date(NOW).toISOString(), NOW)).toBe('past');
        expect(dueAtProblem('not a date', NOW)).toBe('invalid');
        expect(dueAtProblem(NOW + DAY, NOW)).toBe('invalid');
    });

    it('a note 1 to 500 and a label 1 to 80, by code point, trimmed, no control character; a label one line', () => {
        expect(handoverNoteOf('  Fuel is low.\nTake it easy.  ')).toBe('Fuel is low.\nTake it easy.');
        expect(handoverNoteOf('🚀'.repeat(LOAN_NOTE_MAX))).toBe('🚀'.repeat(LOAN_NOTE_MAX));
        expect(handoverNoteOf('a'.repeat(LOAN_NOTE_MAX + 1))).toBeNull();
        expect(handoverNoteOf('   ')).toBeNull();
        expect(handoverNoteOf('bell\u0007')).toBeNull();
        expect(borrowerLabelOf('Kestrel Salvage')).toBe('Kestrel Salvage');
        expect(borrowerLabelOf('a'.repeat(LOAN_LABEL_MAX + 1))).toBeNull();
        expect(borrowerLabelOf('two\nlines')).toBeNull();
    });

    it('a loan is returned, overdue past its due date, else out; a carried loan with no date is never overdue', () => {
        expect(loanStateOf({ returned_at: '2026-10-27T00:00:00Z', due_at: '2026-10-01T00:00:00Z' }, NOW)).toBe('returned');
        expect(loanStateOf({ returned_at: null, due_at: '2026-10-27T00:00:00Z' }, NOW)).toBe('overdue');
        expect(loanStateOf({ returned_at: null, due_at: '2026-10-29T00:00:00Z' }, NOW)).toBe('out');
        expect(loanStateOf({ returned_at: null, due_at: null }, NOW)).toBe('out');
    });
});

describe('repairs', () => {
    it('money is whole aUEC from 0 to a trillion; a fault one line of 140; a report up to 500', () => {
        expect(repairMoneyOf(0)).toBe(0);
        expect(repairMoneyOf(REPAIR_MONEY_MAX)).toBe(REPAIR_MONEY_MAX);
        for (const bad of [-1, 1.5, REPAIR_MONEY_MAX + 1, '5', Number.NaN]) expect(repairMoneyOf(bad)).toBeNull();
        expect(repairFaultOf('Quantum drive misfires')).toBe('Quantum drive misfires');
        expect(repairFaultOf('a'.repeat(REPAIR_FAULT_MAX + 1))).toBeNull();
        expect(repairFaultOf('two\nlines')).toBeNull();
        expect(repairReportOf('Came back with a cracked canopy.\nLanding gear sticks.')).not.toBeNull();
    });

    it('open and in hand are live; closed and withdrawn are not', () => {
        expect(['open', 'in_hand', 'closed', 'withdrawn'].map(isLiveRepairState)).toEqual([true, true, false, false]);
    });
});

describe('diagrams: footprints, the grid and a layout', () => {
    it('every size has a footprint at least a cell, wider than or as wide as tall, never shrinking up the ladder', () => {
        let last = 0;
        for (const s of HULL_SIZES) {
            const f = footprintOf(s);
            expect(f.cols).toBeGreaterThanOrEqual(1);
            expect(f.rows).toBeGreaterThanOrEqual(1);
            expect(f.cols).toBeGreaterThanOrEqual(f.rows);
            expect(f.cols * f.rows).toBeGreaterThanOrEqual(last);
            last = f.cols * f.rows;
        }
    });

    it('a tile fits when its anchor is a cell and its whole footprint stays on the grid', () => {
        expect(tileFitsGrid({ col: GRID_CELLS - 1, row: GRID_CELLS - 1, size: 'small' })).toBe(true);
        expect(tileFitsGrid({ col: GRID_CELLS - footprintOf('capital').cols, row: 0, size: 'capital' })).toBe(true);
        expect(tileFitsGrid({ col: GRID_CELLS - footprintOf('capital').cols + 1, row: 0, size: 'capital' })).toBe(false);
        expect(tileFitsGrid({ col: GRID_CELLS, row: 0, size: 'small' })).toBe(false);
        expect(tileFitsGrid({ col: 0.5, row: 0, size: 'small' })).toBe(false);
    });

    it('areas overlap only when they share a cell', () => {
        expect(areasOverlap({ col: 0, row: 0, cols: 2, rows: 1 }, { col: 1, row: 0, cols: 1, rows: 1 })).toBe(true);
        expect(areasOverlap({ col: 0, row: 0, cols: 2, rows: 1 }, { col: 2, row: 0, cols: 1, rows: 1 })).toBe(false);
        expect(areasOverlap({ col: 0, row: 0, cols: 1, rows: 1 }, { col: 0, row: 1, cols: 1, rows: 1 })).toBe(false);
    });

    const element = { key: 'a', name: 'Alpha', purpose: 'Escort', col: 0, row: 0, cols: 6, rows: 2 };
    const ok: DiagramLayout = { elements: [element], tiles: [{ col: 0, row: 0, size: 'medium', capability: 'escort', element: 'a' }, { col: 2, row: 0, size: 'small', capability: null, element: 'a' }] };

    it('a valid layout has no problems; each broken rule is named', () => {
        expect(diagramLayoutProblems(ok)).toEqual([]);
        expect(diagramLayoutProblems({ ...ok, tiles: [...ok.tiles, { col: 1, row: 0, size: 'small', capability: null, element: 'a' }] })).toContain('tiles 0 and 2 overlap');
        expect(diagramLayoutProblems({ ...ok, tiles: [{ col: 5, row: 1, size: 'large', capability: null, element: 'a' }] })).toContain('tile 0: outside a');
        expect(diagramLayoutProblems({ ...ok, tiles: [{ col: 47, row: 0, size: 'large', capability: null, element: null }] })).toContain('tile 0: off the grid');
        expect(diagramLayoutProblems({ ...ok, tiles: [{ col: 0, row: 0, size: 'small', capability: null, element: 'zz' }] })).toContain('tile 0: no element zz');
        expect(diagramLayoutProblems({ elements: [{ ...element, name: '' }], tiles: [] })).toContain('element a: its name');
        expect(diagramLayoutProblems({ elements: [{ ...element, cols: 25 }], tiles: [] })).toContain('element a: area');
    });

    it(`the caps: ${ELEMENTS_PER_DIAGRAM_MAX} elements and ${TILES_PER_DIAGRAM_MAX} tiles a diagram`, () => {
        const tiles = Array.from({ length: TILES_PER_DIAGRAM_MAX }, (_, i) => ({ col: i % GRID_CELLS, row: Math.floor(i / GRID_CELLS), size: 'small' as const, capability: null, element: null }));
        expect(diagramLayoutProblems({ elements: [], tiles })).toEqual([]);
        expect(diagramLayoutProblems({ elements: [], tiles: [...tiles, { col: 0, row: 10, size: 'small', capability: null, element: null }] })).toContain(`more than ${TILES_PER_DIAGRAM_MAX} tiles`);
        const elements = Array.from({ length: ELEMENTS_PER_DIAGRAM_MAX + 1 }, (_, i) => ({ ...element, key: `e${i}` }));
        expect(diagramLayoutProblems({ elements, tiles: [] })).toContain(`more than ${ELEMENTS_PER_DIAGRAM_MAX} elements`);
    });

    it('a name 1 to 60, one line; a purpose may be empty', () => {
        expect(diagramNameOf('Convoy order')).toBe('Convoy order');
        expect(diagramNameOf('a'.repeat(DIAGRAM_NAME_MAX + 1))).toBeNull();
        expect(diagramNameOf('')).toBeNull();
        expect(elementPurposeOf(undefined)).toBe('');
        expect(elementPurposeOf('')).toBe('');
    });
});

describe('the five shipped templates', () => {
    it('Convoy order, Home defence rotation, Salvage screen, Search and rescue task force and Mining wing', () => {
        expect(DIAGRAM_TEMPLATES.map((t) => t.name)).toEqual(['Convoy order', 'Home defence rotation', 'Salvage screen', 'Search and rescue task force', 'Mining wing']);
        expect(new Set(DIAGRAM_TEMPLATES.map((t) => t.key)).size).toBe(5);
    });

    it.each(DIAGRAM_TEMPLATES.map((t) => [t.name, t] as const))('%s: named groups of empty slots by role and size, a valid layout', (_n, t) => {
        expect(t.key.length).toBeGreaterThan(0);
        expect(t.key.length).toBeLessThanOrEqual(TEMPLATE_KEY_MAX);
        expect(diagramNameOf(t.name)).toBe(t.name);
        expect(isDiagramKind(t.kind)).toBe(true);
        expect(t.elements.length).toBeGreaterThanOrEqual(2);
        for (const e of t.elements) {
            expect(e.slots.length, e.name).toBeGreaterThan(0);
            for (const s of e.slots) {
                expect(HULL_SIZES).toContain(s.size);
                expect(s.capability === null || (CAPABILITY_GROUPS as readonly string[]).includes(s.capability)).toBe(true);
                // A slot, never a hull: a template names no ship.
                expect(Object.keys(s).sort()).toEqual(['capability', 'col', 'row', 'size']);
            }
        }
        expect(diagramLayoutProblems(templateLayout(t))).toEqual([]);
        expect(diagramTemplateOf(t.key)).toBe(t);
    });

    it('an unknown key is no template', () => {
        expect(diagramTemplateOf('nope')).toBeNull();
        expect(diagramTemplateOf(5)).toBeNull();
    });
});
