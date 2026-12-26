import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Cases in a search. Through the REAL kind, its two parts, the gates and the readers against the generic PostgREST
// evaluator.
//   - a caseworker (people_ops_search) finds the cases they read in FULL by the subject's name or handle or the opening's
//     title, each opening its file; never one read as its row (Restricted), withheld (Sealed, recused) or about them, another
//     org's, or one holding the word only in its notes;
//   - anyone else finds only their own requests (people_my_requests, the self rule) by what they asked, opening their
//     record's Requests tab; never another member's request or a staff case about them;
//   - the "else": a caseworker's own request is not theirs to find (the board never reads a case about its viewer);
//   - People Ops switched off is OFF for both; a scope wider than one read is RECENT RECORDS ONLY;
//   - each part holds ONE statement at a time, as it declares; the re-check answers each part's rule by id.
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
import { SEARCH_ADAPTERS, partsOf } from '../lib/db/search/registry';
import { baseWorld, fakeOf, VIEWERS, ORG, NOW, TERM, uuid, caseRow, ownApplication, type ViewerName, type World } from './fixtures/searchWorld';
import { watchStatements } from './helpers/statementWatch';

beforeEach(() => { cache.clear(); });

async function group(term: string, viewer: ViewerName, opts: { world?: World; features?: Record<string, unknown>; alone?: boolean } = {}) {
    const fake = fakeOf(opts.world ?? baseWorld(), opts.features ?? {});
    const watch = watchStatements(fake.client);
    h.fake = fake;
    const p = parseSearchQuery(term);
    if (!p.ok) throw new Error(p.problem);
    const a = await runSearch({ organizationId: ORG, viewer: VIEWERS[viewer], query: p.query, kinds: opts.alone ? ['case'] : ['case', 'member'], ended: false, maps: await liveGateMaps(), nowMs: NOW });
    return { g: a.groups.find((x) => x.kind === 'case'), most: watch.most() };
}

const rowsOf = (g: { hits: Array<{ id: string; title: string; sub: string; link: string; mono?: string }> } | undefined) =>
    (g?.hits ?? []).map((x) => [x.id, x.title, x.mono ?? null, x.sub, x.link]).sort();

describe('cases: a caseworker', () => {
    it('finds the cases read in full by the name, the handle or the opening; each opens its file', async () => {
        const { g } = await group(TERM, 'officer');
        expect(g?.state).toBe('server');
        expect(rowsOf(g)).toEqual([
            [uuid(2101), 'Kestrel Recruit', 'KRecruit', 'Application · Open', `?view=people-ops&case=${uuid(2101)}`],
            [uuid(2107), 'Mina Tran', 'MinaTran', 'Application · Open · Kestrel pilot', `?view=people-ops&case=${uuid(2107)}`],
            [uuid(2108), 'Ruth Narrow', 'RuthNarrow', 'Application · Open · Kestrel pilot', `?view=people-ops&case=${uuid(2108)}`],
            [uuid(2110), 'Mina Tran', 'KestrelMina', 'Conduct · Open', `?view=people-ops&case=${uuid(2110)}`],
        ].sort());
    });

    it('never Restricted (its row only), Sealed, recused, about them, another org\'s, or by a note', async () => {
        const ids = (await group(TERM, 'officer')).g?.hits.map((x) => x.id) ?? [];
        for (const n of [2102, 2103, 2104, 2105, 2106, 2109]) expect(ids, String(n)).not.toContain(uuid(n));
        expect((await group('oskar', 'officer')).g?.hits).toEqual([]);
    });

    it('the "else": their own request is never in their search', async () => {
        const w = baseWorld();
        w.cases.push(ownApplication(uuid(2120), 90, 11, 'Oskar Vale', uuid(2201)));
        const ids = (await group(TERM, 'officer', { world: w })).g?.hits.map((x) => x.id) ?? [];
        expect(ids).not.toContain(uuid(2120));
    });

    it('a scope wider than one read: RECENT RECORDS ONLY over the newest it decided', async () => {
        const w = baseWorld();
        for (let i = 0; i < 1000; i++) w.cases.push(caseRow(uuid(30000 + i), 100 + i, { applicant_name: `Kestrel Many ${i}` }));
        const { g } = await group(TERM, 'officer', { world: w });
        expect(g?.state).toBe('recent');
    });
});

describe('cases: anyone else, by the self rule', () => {
    it('their own request by what they asked, opening their Requests; never another member\'s or a staff case about them', async () => {
        const { g } = await group(TERM, 'member');
        expect(g?.state).toBe('server');
        expect(rowsOf(g)).toEqual([[uuid(2107), 'Kestrel pilot · Flight', null, 'Application · Open', '?view=me&tab=requests']]);
        expect((await group('mina', 'member')).g?.hits).toEqual([]);
        expect(rowsOf((await group(TERM, 'narrow')).g).map((r) => r[0])).toEqual([uuid(2108)]);
    });
});

describe('cases: the gates, the pace and the re-check', () => {
    it('People Ops switched off is OFF for both parts; a Client reads no group', async () => {
        for (const v of ['officer', 'member', 'narrow'] as const) {
            expect((await group(TERM, v, { features: { hr: { enabled: false } } })).g, v).toEqual({ kind: 'case', state: 'off', hits: [], truncated: false, cap: 20 });
        }
        expect((await group(TERM, 'client')).g).toBeUndefined();
    });

    it('each part holds one statement at a time, as it declares', async () => {
        const adapter = SEARCH_ADAPTERS.case;
        if (!adapter) throw new Error('case is not registered');
        expect(partsOf(adapter).map((p) => [p.key, p.statements, p.recheck.statements])).toEqual([['board', 1, 1], ['self', 1, 1]]);
        for (const v of ['officer', 'member'] as const) {
            const { g, most } = await group(TERM, v, { alone: true });
            expect(g?.hits.length, v).toBeGreaterThan(0);
            expect(most, v).toBe(1);
        }
    });

    it('the re-check: a caseworker\'s full cases by id, a member\'s own requests by id; nothing else', async () => {
        const ids = [uuid(2101), uuid(2102), uuid(2103), uuid(2104), uuid(2105), uuid(2107), uuid(2108), uuid(2110)];
        const check = async (v: ViewerName) => {
            h.fake = fakeOf(baseWorld());
            const a = await runRecheck({ organizationId: ORG, viewer: VIEWERS[v], items: ids.map((id) => ({ kind: 'case' as const, id })), maps: await liveGateMaps(), nowMs: NOW });
            return a.records.map((r) => r.id);
        };
        expect(await check('officer')).toEqual([uuid(2101), uuid(2107), uuid(2108), uuid(2110)]);
        expect(await check('member')).toEqual([uuid(2107)]);
        expect(await check('narrow')).toEqual([uuid(2108)]);
    });
});
