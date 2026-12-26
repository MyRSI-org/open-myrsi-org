import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The unit parent writer refuses a cycle, and fails CLOSED
// =============================================================================
// assertUnitRefsInOrg refused only a self-parent: A→B→C then "C is A's parent" was accepted, and
// lib/unitTree.ts buildUnitTree then lost all three units from the roster hierarchy and the org
// chart. The walk reads this org's units once and refuses the move if the unit is among the new
// parent's ancestors; a read error, a read at its cap or a walk past its depth cap refuses rather
// than guess. Executed through the REAL updateUnit over the constraint-true row store (PostgREST's
// 1,000-row cap modelled).

import type { Row, Store } from './fixtures/personnelStore';

const h = vi.hoisted(() => ({ store: null as unknown as Store }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeStore } = await import('./fixtures/personnelStore');
    h.store = makeStore();
    return {
        supabase: h.store.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

import { updateUnit, addUnit, UNIT_CYCLE_REFUSAL, UNIT_TREE_UNREADABLE, UNIT_TREE_READ_CAP, UNIT_TREE_DEPTH_MAX } from '../lib/db/system';
import { buildUnitTree } from '../lib/unitTree';
import type { OrganizationalUnit } from '../types';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const u = (id: number, parent: number | null, org = ORG): Row => ({ id, organization_id: org, name: `U${id}`, parent_unit_id: parent, sort_order: 0, leader_id: null, is_restricted: false, has_radio_channel: true, linked_channel_id: null });

// A (1) ← B (2) ← C (3); D (4) alone; E (5) in another org whose parent is… 3 (legacy junk).
const base = () => ({ units: [u(1, null), u(2, 1), u(3, 2), u(4, null), u(5, 3, OTHER)], users: [] as Row[] });

beforeEach(() => { h.store.reset(base()); });

const parentOf = (id: number) => h.store.rows.units.find((x) => x.id === id)?.parent_unit_id;
const unitUpdates = () => h.store.calls.filter((c) => c.table === 'units' && c.verb === 'update');

describe('a move that would make a unit its own ancestor is refused', () => {
    it('A→B→C, then C as A\'s parent: refused in words, nothing written', async () => {
        await expect(updateUnit({ id: 1, parentUnitId: 3 }, ORG)).rejects.toThrow(UNIT_CYCLE_REFUSAL);
        expect(parentOf(1)).toBeNull();
        expect(unitUpdates()).toHaveLength(0);
    });

    it('the direct child as the parent (A under B) is refused too', async () => {
        await expect(updateUnit({ id: 1, parentUnitId: 2 }, ORG)).rejects.toThrow(UNIT_CYCLE_REFUSAL);
    });

    it('self-parent keeps its own refusal', async () => {
        await expect(updateUnit({ id: 1, parentUnitId: 1 }, ORG)).rejects.toThrow('A unit cannot be its own parent.');
    });

    it('a move that is not a cycle goes through: C under D, then D under A', async () => {
        await updateUnit({ id: 3, parentUnitId: 4 }, ORG);
        expect(parentOf(3)).toBe(4);
        await updateUnit({ id: 4, parentUnitId: 1 }, ORG);
        expect(parentOf(4)).toBe(1);
    });

    it('the walk reads THIS org\'s units only (org-scoped, ordered, capped) — another org\'s parent links are not followed', async () => {
        await updateUnit({ id: 4, parentUnitId: 3 }, ORG);
        const read = h.store.calls.find((c) => c.table === 'units' && c.verb === 'select' && c.columns === 'id, parent_unit_id');
        expect(read?.preds).toEqual([{ op: 'eq', col: 'organization_id', val: ORG }]);
        expect(read?.limit).toBe(UNIT_TREE_READ_CAP);
    });

    it('a loop that already exists ABOVE the new parent (not through this unit) is not this edit\'s to refuse', async () => {
        h.store.reset({ units: [u(1, 2), u(2, 1), u(3, null)], users: [] });
        await updateUnit({ id: 3, parentUnitId: 1 }, ORG);
        expect(parentOf(3)).toBe(1);
    });

    it('a new unit (no id yet) cannot close a loop, and is not walked', async () => {
        await addUnit({ name: 'New', parentUnitId: 3 }, ORG);
        expect(h.store.calls.some((c) => c.columns === 'id, parent_unit_id')).toBe(false);
    });

    it('the tree builder keeps every unit even on data a guard never saw (the substrate\'s cycle-safe builder)', () => {
        const units = [{ id: 1, parentUnitId: 3 }, { id: 2, parentUnitId: 1 }, { id: 3, parentUnitId: 2 }]
            .map((x) => ({ ...x, name: `U${x.id}`, organizationId: ORG })) as unknown as OrganizationalUnit[];
        const walk = (nodes: ReturnType<typeof buildUnitTree>): number[] => nodes.flatMap((n) => [n.id, ...walk(n.children)]);
        expect(walk(buildUnitTree(units)).sort()).toEqual([1, 2, 3]);
    });
});

describe('the walk fails CLOSED', () => {
    it('a read error refuses the move', async () => {
        h.store.fail((c) => (c.table === 'units' && c.columns === 'id, parent_unit_id' ? { code: '57P01', message: 'down' } : null));
        await expect(updateUnit({ id: 4, parentUnitId: 3 }, ORG)).rejects.toThrow(UNIT_TREE_UNREADABLE);
        expect(unitUpdates()).toHaveLength(0);
    });

    // Final mutation replay: the "parent is in the list" check is not only a twin of the error check.
    // A walk read that SUCCEEDS without the proposed parent (the parent went between the in-org check
    // and the walk) has nothing to start from, so it proves nothing: refused, nothing written.
    it('a walk read that comes back without the proposed parent refuses — the walk cannot start from it', async () => {
        h.store.fail((c) => {
            if (c.table === 'units' && c.verb === 'select' && c.columns === 'id, parent_unit_id') {
                const i = h.store.rows.units.findIndex((x) => x.id === 3);
                if (i >= 0) h.store.rows.units.splice(i, 1);
            }
            return null;
        });
        await expect(updateUnit({ id: 4, parentUnitId: 3 }, ORG)).rejects.toThrow(UNIT_TREE_UNREADABLE);
        expect(unitUpdates()).toHaveLength(0);
        expect(parentOf(4)).toBeNull();
    });

    it('a read at its cap (more units than one read holds) refuses — the missing rows could hold the loop', async () => {
        const many = Array.from({ length: UNIT_TREE_READ_CAP + 5 }, (_, i) => u(100 + i, null));
        h.store.reset({ units: [...base().units, ...many], users: [] });
        await expect(updateUnit({ id: 4, parentUnitId: 3 }, ORG)).rejects.toThrow(UNIT_TREE_UNREADABLE);
        expect(unitUpdates()).toHaveLength(0);
    });

    it('a chain deeper than the walk\'s cap refuses a move under its bottom', async () => {
        const depth = UNIT_TREE_DEPTH_MAX + 6;
        const chain = Array.from({ length: depth }, (_, i) => u(1000 + i, i === 0 ? null : 1000 + i - 1));
        h.store.reset({ units: [...chain, u(4, null)], users: [] });
        await expect(updateUnit({ id: 4, parentUnitId: 1000 + depth - 1 }, ORG)).rejects.toThrow(UNIT_TREE_UNREADABLE);
        // One level shallower than the cap is walked to its root and allowed.
        await updateUnit({ id: 4, parentUnitId: 1000 + UNIT_TREE_DEPTH_MAX - 1 }, ORG);
        expect(parentOf(4)).toBe(1000 + UNIT_TREE_DEPTH_MAX - 1);
    });

    it('a parent in another org is still the cross-org denial it was (before any walk)', async () => {
        await expect(updateUnit({ id: 4, parentUnitId: 5 }, ORG)).rejects.toThrow('Parent unit not found in this organization.');
    });
});

// =============================================================================
// The walk runs only when the parent CHANGES
// =============================================================================
// UnitModal sends parentUnitId on every save and the sibling sort sends it for every unit, so every
// save read the whole unit tree (N reads per reorder), and a unit already inside a legacy loop could
// not even be renamed: "That would put the unit inside itself." although nothing moved.
describe('A save that keeps the parent is not a move', () => {
    const walks = () => h.store.calls.filter((c) => c.table === 'units' && c.verb === 'select' && c.columns === 'id, parent_unit_id');

    it('a rename inside an existing loop (A↔B) goes through, with no walk', async () => {
        h.store.reset({ units: [u(1, 2), u(2, 1), u(3, null)], users: [] });
        await updateUnit({ id: 1, parentUnitId: 2, name: 'Renamed' }, ORG);
        expect(h.store.rows.units.find((x) => x.id === 1)?.name).toBe('Renamed');
        expect(walks()).toHaveLength(0);
    });

    it('a sibling reorder (same parent, new sort order) reads no tree', async () => {
        await updateUnit({ id: 3, parentUnitId: 2, sortOrder: 5 }, ORG);
        await updateUnit({ id: 2, parentUnitId: 1, sortOrder: 1 }, ORG);
        expect(walks()).toHaveLength(0);
        expect(unitUpdates()).toHaveLength(2);
    });

    it('a real move is still walked, and a loop it would close is still refused', async () => {
        await expect(updateUnit({ id: 1, parentUnitId: 3 }, ORG)).rejects.toThrow(UNIT_CYCLE_REFUSAL);
        expect(walks()).toHaveLength(1);
    });

    it('the stored parent is read in THIS org, and a read error fails closed', async () => {
        h.store.fail((c) => (c.table === 'units' && c.verb === 'select' && c.columns === 'parent_unit_id' ? { code: '57P01', message: 'down' } : null));
        await expect(updateUnit({ id: 3, parentUnitId: 2, name: 'x' }, ORG)).rejects.toThrow(UNIT_TREE_UNREADABLE);
        expect(unitUpdates()).toHaveLength(0);
        h.store.fail(null);
        await updateUnit({ id: 3, parentUnitId: 2, name: 'x' }, ORG);
        const stored = h.store.calls.find((c) => c.table === 'units' && c.columns === 'parent_unit_id');
        expect(stored?.preds).toEqual(expect.arrayContaining([{ op: 'eq', col: 'organization_id', val: ORG }, { op: 'eq', col: 'id', val: 3 }]));
    });

    it('a parent id from another org is still the cross-org denial, moved or not', async () => {
        await expect(updateUnit({ id: 4, parentUnitId: 5 }, ORG)).rejects.toThrow('Parent unit not found in this organization.');
    });
});
