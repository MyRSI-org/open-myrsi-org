import { describe, it, expect } from 'vitest';
import { buildUnitTree, ancestorsOf, leadsOf, type UnitNode } from '../lib/unitTree';
import type { OrganizationalUnit } from '../types';

// WHY THIS FILE EXISTS
// --------------------
// Nothing in the schema stops a unit being made its own ancestor (the parent writer's cycle guard is
// newer than the data). The old tree builder attached every unit whose parent existed, so a cycle's
// units — and everything under them — were nobody's root and silently vanished from the org chart and
// the roster's unit mode. And a naive ancestor walk over the same data never ends. These tests pin
// the cycle-safe behaviour on real shapes, and that acyclic input builds exactly as before.

const unit = (id: number, parentUnitId?: number, extra: Partial<OrganizationalUnit> = {}): OrganizationalUnit => ({
    id, name: `U${id}`, ...(parentUnitId !== undefined ? { parentUnitId } : {}), ...extra,
});

/** Every id in the forest, once per appearance. */
const idsOf = (nodes: UnitNode[]): number[] => nodes.flatMap(n => [n.id, ...idsOf(n.children)]);
/** The forest as nested [id, children] pairs, for exact shape comparison. */
const shapeOf = (nodes: UnitNode[]): unknown[] => nodes.map(n => (n.children.length ? [n.id, shapeOf(n.children)] : n.id));

describe('buildUnitTree on acyclic input (unchanged)', () => {
    it('nests by parent, sorts by sortOrder then name, and roots the orphans', () => {
        const units = [
            unit(1),
            unit(2, 1, { sortOrder: 2 }),
            unit(3, 1, { sortOrder: 1 }),
            unit(4, 3, { name: 'b' }),
            unit(5, 3, { name: 'a' }),
            unit(6, 99), // parent not in the list: a root
            unit(7, 0),  // 0 is no parent
        ];
        expect(shapeOf(buildUnitTree(units))).toEqual([[1, [[3, [5, 4]], 2]], 6, 7]);
    });

    it('keeps every field of the unit on its node', () => {
        const [root] = buildUnitTree([unit(1, undefined, { leaderId: 9, motto: 'Onward', isRestricted: true })]);
        expect(root).toMatchObject({ id: 1, name: 'U1', leaderId: 9, motto: 'Onward', isRestricted: true, children: [] });
    });

    it('an empty list is an empty forest', () => {
        expect(buildUnitTree([])).toEqual([]);
    });

    it('builds exactly what the pre- builder built, on 200 random acyclic forests', () => {
        // (it cannot see a cycle).
        const legacyBuild = (units: OrganizationalUnit[]): UnitNode[] => {
            const nodes: UnitNode[] = units.map(u => ({ ...u, children: [] }));
            const nodeMap = new Map(nodes.map(n => [n.id, n]));
            const roots: UnitNode[] = [];
            for (const node of nodes) {
                const parent = node.parentUnitId ? nodeMap.get(node.parentUnitId) : undefined;
                if (parent) parent.children.push(node);
                else roots.push(node);
            }
            const sortNodes = (list: UnitNode[]) => {
                list.sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || a.name.localeCompare(b.name));
                list.forEach(n => sortNodes(n.children));
            };
            sortNodes(roots);
            return roots;
        };
        let seed = 7;
        const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
        for (let round = 0; round < 200; round++) {
            const count = 1 + rand(25);
            // A parent always has a smaller id than its child (so no cycle), or is missing / 0 / absent.
            const units = Array.from({ length: count }, (_, i) => {
                const id = i + 1;
                const pick = rand(5);
                const parentUnitId = pick === 0 || id === 1 ? undefined : pick === 1 ? 0 : pick === 2 ? 900 + id : 1 + rand(id - 1);
                return unit(id, parentUnitId, { sortOrder: rand(3), name: `N${rand(4)}` });
            }).sort(() => rand(3) - 1);
            expect(buildUnitTree(units)).toEqual(legacyBuild(units));
        }
    });
});

describe('buildUnitTree on cycles', () => {
    it('a two-unit cycle surfaces both units as roots; nothing vanishes', () => {
        const tree = buildUnitTree([unit(1, 2), unit(2, 1)]);
        expect(idsOf(tree).sort()).toEqual([1, 2]);
        expect(shapeOf(tree)).toEqual([1, 2]);
    });

    it('a unit that is its own parent is a root', () => {
        expect(shapeOf(buildUnitTree([unit(5, 5)]))).toEqual([5]);
    });

    it('the subtree hanging below a cycle stays under its cycle unit', () => {
        // 1 → 2 → 3 → 1 is the cycle; 4 sits under 2, 5 under 4; 6 is an ordinary root with 7 under it.
        const units = [unit(1, 3), unit(2, 1), unit(3, 2), unit(4, 2), unit(5, 4), unit(6), unit(7, 6)];
        const tree = buildUnitTree(units);
        expect(idsOf(tree).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7]);
        expect(shapeOf(tree)).toEqual([1, [2, [[4, [5]]]], 3, [6, [7]]]);
    });

    it('each unit appears exactly once, and a walk of the result terminates', () => {
        const units = [unit(1, 2), unit(2, 3), unit(3, 1), unit(4, 4), unit(5, 1), unit(6, 5), unit(7), unit(8, 7), unit(9, 8), unit(10, 9)];
        const tree = buildUnitTree(units);
        const ids = idsOf(tree);
        expect(ids.length).toBe(units.length);
        expect(new Set(ids).size).toBe(units.length);
    });
});

describe('ancestorsOf', () => {
    const units = [unit(1), unit(2, 1), unit(3, 2), unit(4, 3)];

    it('walks up, nearest parent first', () => {
        expect(ancestorsOf(units, 4).map(u => u.id)).toEqual([3, 2, 1]);
        expect(ancestorsOf(units, 1)).toEqual([]);
    });

    it('an unknown unit, or a parent that is not in the list, ends the walk', () => {
        expect(ancestorsOf(units, 99)).toEqual([]);
        expect(ancestorsOf([unit(1, 50)], 1)).toEqual([]);
        expect(ancestorsOf([unit(1, 50), unit(2, 1)], 2).map(u => u.id)).toEqual([1]);
    });

    it('stops at the first repeat on a cycle', () => {
        const cyc = [unit(1, 2), unit(2, 3), unit(3, 1)];
        expect(ancestorsOf(cyc, 1).map(u => u.id)).toEqual([2, 3]);
        expect(ancestorsOf([unit(5, 5)], 5)).toEqual([]);
        // A unit hanging off a cycle: the cycle's units once each, then stop.
        expect(ancestorsOf([...cyc, unit(4, 1)], 4).map(u => u.id)).toEqual([1, 2, 3]);
    });

    it('stops after max ancestors', () => {
        const chain = Array.from({ length: 100 }, (_, i) => unit(i + 1, i === 0 ? undefined : i));
        expect(ancestorsOf(chain, 100)).toHaveLength(64);
        expect(ancestorsOf(chain, 100, 3).map(u => u.id)).toEqual([99, 98, 97]);
    });
});

describe('leadsOf', () => {
    it('the lead of the unit and of each unit above it, nearest first, each once, none dropped for a missing lead', () => {
        const units = [
            unit(1, undefined, { leaderId: 10 }),
            unit(2, 1),                        // no lead
            unit(3, 2, { leaderId: 10 }),      // the same person leads 1 and 3
            unit(4, 3, { leaderId: 40 }),
        ];
        expect(leadsOf(units, 4)).toEqual([40, 10]);
        expect(leadsOf(units, 2)).toEqual([10]);
        expect(leadsOf(units, 99)).toEqual([]);
    });

    it('is cycle-safe', () => {
        const units = [unit(1, 2, { leaderId: 11 }), unit(2, 1, { leaderId: 22 })];
        expect(leadsOf(units, 1)).toEqual([11, 22]);
    });
});
