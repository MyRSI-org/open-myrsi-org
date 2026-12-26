// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';

// =============================================================================
// =============================================================================
// The constraint-true fleet fake refuses anything 039 would on the way in.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    hook: { staleNode: null as string | null, staleAt: null as { col: number; row: number } | null },
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    const { diagramExt } = await import('./fixtures/fleetDiagramWorld');
    h.db = makeFleetDb(diagramExt(h.hook));
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const W = await import('./fixtures/fleetDiagramWorld');
const { ORG, A } = W;
const { cache } = await import('../lib/cache');
const D = await import('../lib/db/fleetDiagrams');
const { DIAGRAM_TEMPLATES } = await import('../lib/fleet/diagramTemplates');

const ROLES_039 = ['medical', 'search_recovery', 'transport_salvage', 'escort', 'industrial', 'other'];
const SIZES_039 = ['vehicle', 'snub', 'small', 'medium', 'large', 'capital'];
const FOOTPRINT: Record<string, [number, number]> = { vehicle: [1, 1], snub: [1, 1], small: [1, 1], medium: [2, 1], large: [3, 2], capital: [4, 2] };
const cellsOf = (n: Row): string[] => {
    const [w, hgt] = FOOTPRINT[String(n.want_size)];
    const out: string[] = [];
    for (let c = 0; c < w; c += 1) for (let r = 0; r < hgt; r += 1) out.push(`${(n.col as number) + c},${(n.row as number) + r}`);
    return out;
};
const within = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

beforeEach(() => {
    W.seedDiagramWorld(h.db);
    cache.clear();
});

describe('The five templates', () => {
    it('ship as Convoy order, Home defence rotation, Salvage screen, Search and rescue task force and Mining wing', () => {
        expect(DIAGRAM_TEMPLATES.map((t) => t.name)).toEqual(['Convoy order', 'Home defence rotation', 'Salvage screen', 'Search and rescue task force', 'Mining wing']);
    });

    it.each(DIAGRAM_TEMPLATES.map((t) => [t.name, t.key] as const))('%s becomes a diagram valid against 039’s vocabulary: named groups of empty slots by role and size', async (_name, key) => {
        const t = DIAGRAM_TEMPLATES.find((x) => x.key === key)!;
        const { diagramId } = await D.createDiagram({ organizationId: ORG, actor: A.officer, name: t.name, from: `template:${key}` });
        const d = h.db.tables.fleet_diagrams.find((x) => x.id === diagramId)!;
        expect(d).toMatchObject({ name: t.name, kind: t.kind, from_template: key, is_template: false });
        expect(['formation', 'task']).toContain(d.kind);
        expect(String(key).length).toBeGreaterThanOrEqual(1);
        expect(String(key).length).toBeLessThanOrEqual(40);

        const els = h.db.tables.fleet_diagram_elements.filter((e) => e.diagram_id === diagramId);
        const slots = h.db.tables.fleet_diagram_nodes.filter((n) => n.diagram_id === diagramId);
        expect(els.map((e) => e.name)).toEqual(t.elements.map((e) => e.name));
        expect(slots).toHaveLength(t.elements.reduce((n, e) => n + e.slots.length, 0));
        expect(els.length).toBeLessThanOrEqual(24);
        expect(slots.length).toBeLessThanOrEqual(120);

        for (const e of els) {
            expect(Array.from(String(e.name)).length).toBeGreaterThanOrEqual(1);
            expect(Array.from(String(e.name)).length).toBeLessThanOrEqual(40);
            expect(Array.from(String(e.purpose)).length).toBeLessThanOrEqual(40);
            expect(within(e.col, 0, 47) && within(e.row, 0, 47) && within(e.cols, 1, 24) && within(e.rows, 1, 24)).toBe(true);
            expect((e.col as number) + (e.cols as number) <= 48 && (e.row as number) + (e.rows as number) <= 48).toBe(true);
            // Every group holds slots: a named group, not an empty frame.
            expect(slots.some((n) => n.element_id === e.id)).toBe(true);
        }
        const taken = new Set<string>();
        for (const n of slots) {
            expect(n.user_ship_id).toBeNull();
            expect(SIZES_039).toContain(n.want_size);
            expect(n.want_capability === null || ROLES_039.includes(String(n.want_capability))).toBe(true);
            expect(within(n.col, 0, 47) && within(n.row, 0, 47)).toBe(true);
            const own = els.find((e) => e.id === n.element_id)!;
            expect(own).toBeDefined();
            for (const c of cellsOf(n)) {
                const [x, y] = c.split(',').map(Number);
                expect(x >= (own.col as number) && x < (own.col as number) + (own.cols as number) && y >= (own.row as number) && y < (own.row as number) + (own.rows as number)).toBe(true);
                expect(taken.has(c)).toBe(false);
                taken.add(c);
            }
        }
    });
});
