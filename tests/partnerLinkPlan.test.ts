// A partner's tactical board and command structure, rebuilt from another server's word.
import { describe, expect, it } from 'vitest';
import { planOf, storableSnapshot } from '../lib/link/projection';

const plan = (more: Record<string, unknown>) => planOf(storableSnapshot({ name: 'Run', status: 'Scheduled', ...more }))!;

describe('the tactical board', () => {
    it('keeps what 15.8 draws a mark from, in the order it draws them', () => {
        const { board } = plan({ boardElements: [
            { id: 2, elementType: 'line', label: 'Route', posX: 5, posY: 6, rotation: 10, color: '#112233', data: { points: [0, 0, 10, 20], freehand: true }, layer: 1, sortOrder: 0 },
            { id: 1, elementType: 'zone', label: 'Landing', posX: -40, posY: 3.5, width: 200, height: 100, rotation: 0, color: '#445566', data: {}, layer: 0, sortOrder: 2 },
        ] });
        expect(board).toEqual([
            { kind: 'zone', label: 'Landing', x: -40, y: 3.5, width: 200, height: 100, rotation: 0, colour: '#445566', points: null, freehand: false },
            { kind: 'line', label: 'Route', x: 5, y: 6, width: null, height: null, rotation: 10, colour: '#112233', points: [0, 0, 10, 20], freehand: true },
        ]);
    });
    it('hands a canvas no number that is none, no colour that is none, and no more than it can draw', () => {
        const { board } = plan({ boardElements: [{ elementType: 'script', label: '<b>x</b>', posX: 'a', posY: 1e300, width: -5, height: Infinity, color: 'red', data: { points: [1, 2, '3', 4], freehand: 'yes', userId: 9 } }, null, 5] });
        expect(board).toEqual([{ kind: 'icon', label: 'x', x: 0, y: 100_000, width: null, height: null, rotation: 0, colour: null, points: null, freehand: false }]);
        expect(plan({ boardElements: Array.from({ length: 5000 }, () => ({ elementType: 'unit' })) }).board).toHaveLength(1000);
        expect(plan({ boardElements: 'none' }).board).toEqual([]);
    });
});

describe('the command structure', () => {
    it('reads from the top down, whatever order it came in', () => {
        expect(plan({ commandNodes: [
            { id: 3, parentId: 1, label: 'Wing two', sortOrder: 2 }, { id: 2, parentId: 1, label: 'Wing one', sortOrder: 1 }, { id: 1, label: 'Command', sortOrder: 5 }, { id: 4, parentId: 2, label: 'Element', sortOrder: 0 }, { id: 5, parentId: 99, label: 'On its own', sortOrder: 9 },
        ] }).command).toEqual([{ label: 'Command', depth: 0 }, { label: 'Wing one', depth: 1 }, { label: 'Element', depth: 2 }, { label: 'Wing two', depth: 1 }, { label: 'On its own', depth: 0 }]);
    });
    it('a loop ends', () => {
        expect(plan({ commandNodes: [{ id: 1, parentId: 2, label: 'A' }, { id: 2, parentId: 1, label: 'B' }, { id: 3, parentId: 3, label: 'C' }] }).command.map((n) => n.label).sort()).toEqual(['A', 'B', 'C']);
    });
});
