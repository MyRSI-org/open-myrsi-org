import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A count is a result for ships. "reclaimer" gives the org's Magpie by its name and ONE row for the members' Reclaimers,
// "Reclaimer, 3 member-owned": their owners named only to fleet:manage, never to a member. A private hull (the viewer's own
// included), a deleted member's, a Client's, another org's and an archived one neither match nor count, and a member's hull
// name is never matched. Through the real kind, gate and register projection against the PostgREST fake.
// =============================================================================

const h = vi.hoisted(() => ({ fake: null as null | { client: { from: (t: string) => unknown; rpc: (f: string, a: Record<string, unknown>) => unknown } } }));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/supabaseServer')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.from(t); },
            rpc: (f: string, a: Record<string, unknown>) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.rpc(f, a); },
        },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

import { cache } from '../lib/cache';
import { runSearch } from '../lib/db/search/run';
import { runRecheck } from '../lib/db/search/recheck';
import { liveGateMaps } from '../api/actions/search';
import { parseSearchQuery } from '../lib/search/parseQuery';
import { baseWorld, fakeOf, hullRow, VIEWERS, ORG, NOW } from './fixtures/searchWorld';
import type { User } from '../types';

const fleetOfficer = { ...VIEWERS.officer, id: 14, permissions: [...(VIEWERS.officer.permissions ?? []), 'fleet:manage'] } as User;

async function hullGroup(viewer: User, term: string, world = baseWorld()) {
    cache.clear();
    h.fake = fakeOf(world);
    const p = parseSearchQuery(term);
    if (!p.ok) throw new Error(p.problem);
    const a = await runSearch({ organizationId: ORG, viewer, query: p.query, kinds: ['hull', 'member'], ended: false, maps: await liveGateMaps(), nowMs: NOW });
    return a.groups.find((g) => g.kind === 'hull');
}

beforeEach(() => { cache.clear(); });

describe('"reclaimer": the org\'s hull by name, the members\' as one count', () => {
    it('a member: Magpie, and "Reclaimer, 3 member-owned" with no name of a member anywhere on it', async () => {
        const g = await hullGroup(VIEWERS.member, 'reclaimer');
        expect(g?.state).toBe('server');
        // In the ladder's order (both on the model's name; age inside the rung): compared as a set.
        expect(g?.hits.map((x) => [x.id, x.title, x.sub, x.link]).sort()).toEqual([
            ['1001', 'Reclaimer “Magpie”', 'Org hull · Ready', '?view=fleet&hull=1001'],
            ['model-1', 'Reclaimer, 3 member-owned', 'Aegis', '?view=fleet&page=hulls&q=Reclaimer'],
        ]);
        const wire = JSON.stringify(g);
        for (const name of ['Kestrel Ace', 'Oskar Vale', 'Ruth Narrow', 'Mina Tran']) expect(wire).not.toContain(name);
    });

    it('fleet:manage: the same rows, the owners named on the count', async () => {
        const g = await hullGroup(fleetOfficer, 'reclaimer');
        const row = g?.hits.find((x) => x.id === 'model-1');
        expect(row?.title).toBe('Reclaimer, 3 member-owned');
        expect(row?.sub.split(', ').sort()).toEqual(['Kestrel Ace', 'Oskar Vale', 'Ruth Narrow']);
    });

    it('a private hull neither matches nor counts nor moves the number, nor does a hull its viewer may not see', async () => {
        const base = await hullGroup(VIEWERS.member, 'reclaimer');
        const w = baseWorld();
        w.hulls.push(hullRow(1020, 1, { user_id: 20, claim_level: 'private' }), hullRow(1021, 1, { user_id: 11, claim_level: null }));
        expect(JSON.stringify(await hullGroup(VIEWERS.member, 'reclaimer', w))).toBe(JSON.stringify(base));
    });

    it('only a hull lent to the org (the loanable rung) counts: one shown or pledged neither counts nor names an owner (27k)', async () => {
        const base = await hullGroup(fleetOfficer, 'reclaimer');
        const w = baseWorld();
        w.hulls.push(hullRow(1030, 1, { user_id: 10, claim_level: 'visible' }), hullRow(1031, 1, { user_id: 10, claim_level: 'pledged' }));
        const g = await hullGroup(fleetOfficer, 'reclaimer', w);
        expect(JSON.stringify(g)).toBe(JSON.stringify(base));
        expect(JSON.stringify(g)).not.toContain('Mina Tran');
        w.hulls.push(hullRow(1032, 1, { user_id: 10, claim_level: 'loanable' }));
        expect((await hullGroup(fleetOfficer, 'reclaimer', w))?.hits.find((x) => x.id === 'model-1')?.title).toBe('Reclaimer, 4 member-owned');
    });

    it("a member's hull name is never matched; an org hull's is", async () => {
        const g = await hullGroup(VIEWERS.member, 'kestrel');
        expect(g?.hits.map((x) => x.id)).toEqual(['1010']);
    });

    it('no fleet:view, or a Client by role id: no group at all', async () => {
        expect(await hullGroup(VIEWERS.narrow, 'reclaimer')).toBeUndefined();
        expect(await hullGroup(VIEWERS.client, 'reclaimer')).toBeUndefined();
    });

    it('the re-check names an org hull and a model as the search did; a member\'s hull id, another org\'s and an archived one are absent', async () => {
        h.fake = fakeOf(baseWorld());
        const items = ['1001', 'model-1', '1002', '1008', '1009', '1005'].map((id) => ({ kind: 'hull' as const, id }));
        const a = await runRecheck({ organizationId: ORG, viewer: VIEWERS.member, items, maps: await liveGateMaps(), nowMs: NOW });
        expect(a.failed).toEqual([]);
        expect(a.records.map((r) => [r.id, r.title])).toEqual([['1001', 'Reclaimer “Magpie”'], ['model-1', 'Reclaimer, 3 member-owned']]);
    });
});
