import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Advisories in a search. Through the REAL kind, gate and leg against the generic PostgREST evaluator.
//   - an open advisory the reader clears, found by the handle its row leads with; never by its reason or instruction;
//   - an advisory on no subject (no record to open) and a closed one are never listed;
//   - a partner's advisory is marked EXT; it opens its subject's record;
//   - the read holds ONE statement at a time (the list's four legs and variants at once were past the pool), so the kind
//     declares one and the pool's count is true.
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
import { liveGateMaps } from '../api/actions/search';
import { parseSearchQuery } from '../lib/search/parseQuery';
import { SEARCH_ADAPTERS } from '../lib/db/search/registry';
import { baseWorld, fakeOf, VIEWERS, ORG, NOW, TERM, uuid, advisoryRow, type ViewerName, type World } from './fixtures/searchWorld';

beforeEach(() => { cache.clear(); });

async function group(term: string, opts: { viewer?: ViewerName; world?: World } = {}) {
    h.fake = fakeOf(opts.world ?? baseWorld());
    const p = parseSearchQuery(term);
    if (!p.ok) throw new Error(p.problem);
    const a = await runSearch({ organizationId: ORG, viewer: VIEWERS[opts.viewer ?? 'member'], query: p.query, kinds: ['advisory', 'member'], ended: false, maps: await liveGateMaps(), nowMs: NOW });
    const g = a.groups.find((x) => x.kind === 'advisory');
    if (!g) throw new Error('no advisory group');
    return g;
}

describe('advisories', () => {
    it('open, cleared, on a subject, found by its handle: one row, opening its subject', async () => {
        const g = await group(TERM);
        expect(g.state).toBe('server');
        expect(g.hits.map((x) => [x.id, x.title, x.link, x.sub])).toEqual([[uuid(1201), `${TERM}-one`, `?view=intel&subject=${uuid(301)}`, 'Person · High']]);
    });

    it('never by its reason or its instruction; never one on no subject; never a closed one', async () => {
        expect((await group('distress')).hits).toEqual([]);
        expect((await group('range')).hits).toEqual([]);
        const ids = (await group(TERM, { viewer: 'officer' })).hits.map((x) => x.id);
        expect(ids).not.toContain(uuid(1204));
        expect(ids).not.toContain(uuid(1205));
        expect(ids).not.toContain(uuid(1207));
    });

    it("a partner's advisory is marked EXT", async () => {
        const w = baseWorld();
        w.advisories.push(advisoryRow(uuid(1208), 87, { target_rsi_handle: `${TERM}-ext`, source_feed_id: uuid(1300), source_label: 'Partner feed' }));
        const g = await group(`${TERM}-ext`, { world: w });
        expect(g.hits.map((x) => [x.id, x.ext])).toEqual([[uuid(1208), true]]);
    });

    it('holds one statement at a time, as it declares', async () => {
        const fake = fakeOf(baseWorld());
        let inFlight = 0;
        let most = 0;
        const from = fake.client.from.bind(fake.client);
        // Every builder a chain returns is watched: a statement is in flight from its `then` to its answer.
        const watch = (b: Record<string, unknown>): Record<string, unknown> => new Proxy(b, {
                get(target, prop) {
                    if (prop !== 'then') {
                        const v = target[prop as string];
                        return typeof v === 'function' ? (...args: unknown[]) => { const r = (v as (...x: unknown[]) => unknown)(...args); return r && typeof r === 'object' ? watch(r as Record<string, unknown>) : r; } : v;
                    }
                    return (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => {
                        inFlight++;
                        most = Math.max(most, inFlight);
                        return (target.then as (f: (v: unknown) => unknown, r?: (e: unknown) => unknown) => Promise<unknown>)(
                            (v) => { inFlight--; return onF(v); },
                            (e) => { inFlight--; if (onR) return onR(e); throw e; },
                        );
                    };
                },
            });
        (fake.client as { from: unknown }).from = (t: string) => watch(from(t) as Record<string, unknown>);
        h.fake = fake;
        const p = parseSearchQuery(TERM);
        if (!p.ok) throw new Error(p.problem);
        const a = await runSearch({ organizationId: ORG, viewer: VIEWERS.officer, query: p.query, kinds: ['advisory'], ended: false, maps: await liveGateMaps(), nowMs: NOW });
        expect(a.groups[0].hits.length).toBe(3);
        expect(SEARCH_ADAPTERS.advisory?.statements).toBe(1);
        expect(most).toBe(1);
    });
});
