import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The Blueprints Registry, gated as its read (blueprint:list_registry), its select and mapping, the item name matched in SQL.
// The row: the item name, its category and "Offered for crafting", opening the Registry on that blueprint. The Blueprints
// switch off is `off` to a blueprint:view holder and absent to anyone else; a word the LIKE pattern would read as a wildcard
// matches only itself, so nothing is read past the cut that the row does not hold (no "more match" over rows the belt drops);
// the re-check reads by id through the same rule.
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
import type { SearchAnswer } from '../lib/search/kinds';
import { baseWorld, blueprintRow, fakeOf, VIEWERS, ORG, NOW, type ViewerName, type World } from './fixtures/searchWorld';

beforeEach(() => { cache.clear(); });

async function search(term: string, world: World = baseWorld(), viewer: ViewerName = 'member', features: Record<string, unknown> = {}): Promise<SearchAnswer> {
    h.fake = fakeOf(world, features);
    const p = parseSearchQuery(term);
    if (!p.ok) throw new Error(p.problem);
    return runSearch({ organizationId: ORG, viewer: VIEWERS[viewer], query: p.query, kinds: ['blueprint', 'member'], ended: false, maps: await liveGateMaps(), nowMs: NOW });
}
const group = (a: SearchAnswer) => a.groups.find((g) => g.kind === 'blueprint');

describe('the blueprint kind', () => {
    it('a row: the item name, its category and offer, opening the Registry on it; never matched by its notes', async () => {
        const g = group(await search('kestrel'));
        expect(g?.state).toBe('server');
        expect(g?.hits.map((x) => x.id).sort()).toEqual(['1301', '1302']);
        expect(g?.hits.find((x) => x.id === '1301')).toMatchObject({
            title: 'Kestrel Rifle', sub: 'Weapons · Offered for crafting', link: '?view=blueprints-registry&blueprint=1301', status: 'offered',
        });
        expect(g?.hits.find((x) => x.id === '1302')).toMatchObject({ title: 'Kestrel Armour', sub: 'Weapons' });
        expect(g?.hits.find((x) => x.id === '1302')?.status).toBeUndefined();
    });

    it('Blueprints off: off to a blueprint:view holder, absent to a viewer without it', async () => {
        expect(group(await search('kestrel', baseWorld(), 'member', { blueprints: { enabled: false } }))).toEqual({ kind: 'blueprint', state: 'off', hits: [], truncated: false, cap: 20 });
        cache.clear();
        expect(group(await search('kestrel', baseWorld(), 'narrow'))).toBeUndefined();
    });

    it('a word the LIKE pattern reads as a wildcard matches only itself: no row, and no further match claimed', async () => {
        const w: World = { ...baseWorld(), blueprints: Array.from({ length: 25 }, (_, i) => blueprintRow(1600 + i, `Plain item ${i}`)) };
        expect(group(await search('%%', w))).toEqual({ kind: 'blueprint', state: 'server', hits: [], truncated: false, cap: 20 });
    });

    it('the re-check reads by id through the same rule: another org\'s blueprint names nothing', async () => {
        h.fake = fakeOf(baseWorld());
        const a = await runRecheck({ organizationId: ORG, viewer: VIEWERS.member, items: ['1301', '1303', '9999'].map((id) => ({ kind: 'blueprint' as const, id })), maps: await liveGateMaps(), nowMs: NOW });
        expect(a).toEqual({ records: [{ kind: 'blueprint', id: '1301', title: 'Kestrel Rifle', sub: 'Weapons · Offered for crafting', link: '?view=blueprints-registry&blueprint=1301', status: 'offered' }], failed: [] });
    });
});
