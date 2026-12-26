import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Standing orders and laws in a search. Through the REAL kinds, gates and readers against the generic PostgREST
// evaluator.
//   - An order is searched in force by default; another member's draft never, the viewer's own draft only with the
//     ended ones (All orders).
//   - an order is found by its number as well as its title, and opens on the page that lists it;
//   - a bill or an act is found by its title or its summary; another member's draft bill never, the author's own always;
//   - the re-check opens an ended order and the viewer's own draft, never another member's draft or another org's.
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
import type { SearchKind } from '../lib/search/kinds';
import { baseWorld, fakeOf, VIEWERS, ORG, NOW, TERM, uuid, orderRow, lawRow, type ViewerName, type World } from './fixtures/searchWorld';

beforeEach(() => { cache.clear(); });

async function group(kind: SearchKind, term: string, opts: { ended?: boolean; viewer?: ViewerName; world?: World } = {}) {
    h.fake = fakeOf(opts.world ?? baseWorld());
    const p = parseSearchQuery(term);
    if (!p.ok) throw new Error(p.problem);
    const a = await runSearch({ organizationId: ORG, viewer: VIEWERS[opts.viewer ?? 'member'], query: p.query, kinds: [kind, 'member'], ended: opts.ended === true, maps: await liveGateMaps(), nowMs: NOW });
    const g = a.groups.find((x) => x.kind === kind);
    if (!g) throw new Error(`no ${kind} group`);
    return g;
}

const ids = (g: { hits: Array<{ id: string }> }) => g.hits.map((x) => x.id).sort();

describe('standing orders', () => {
    it('in force by default; "Show ended orders too" brings the revoked and the expired; another member\'s draft never', async () => {
        expect(ids(await group('order', TERM))).toEqual([uuid(601)]);
        expect(ids(await group('order', TERM, { ended: true }))).toEqual([uuid(601), uuid(602), uuid(603)].sort());
    });

    it("the viewer's own draft is theirs with the ended orders (All orders), never in force", async () => {
        const w = baseWorld();
        w.orders.push(orderRow(uuid(606), 43, { status: 'draft', issuer_user_id: VIEWERS.member.id }));
        expect(ids(await group('order', TERM, { world: w }))).toEqual([uuid(601)]);
        expect(ids(await group('order', TERM, { world: w, ended: true }))).toEqual([uuid(601), uuid(602), uuid(603), uuid(606)].sort());
        // Another viewer never sees it, ended or not.
        expect(ids(await group('order', TERM, { world: w, ended: true, viewer: 'officer' }))).toEqual([uuid(601), uuid(602), uuid(603)].sort());
    });

    it('found by its number as well as its title; the row carries both and opens on the page that lists it', async () => {
        const inForce = await group('order', 'SO-14');
        expect(inForce.hits).toHaveLength(1);
        expect(inForce.hits[0]).toMatchObject({ id: uuid(601), mono: 'SO-14', status: 'In force', rung: 1, link: `?view=government&page=orders&order=${uuid(601)}` });
        const revoked = await group('order', 'SO-9', { ended: true });
        expect(revoked.hits.map((x) => [x.id, x.status, x.link])).toEqual([[uuid(602), 'Revoked', `?view=government&page=all-orders&order=${uuid(602)}`]]);
        // Not in force, so not without the ended ones.
        expect((await group('order', 'SO-9')).hits).toEqual([]);
    });

    it('never matches what its row does not show (the preamble, the body)', async () => {
        const w = baseWorld();
        w.orders.push(orderRow(uuid(607), 44, { title: 'Patrol hours', number: 'SO-44', preamble: `${TERM} doctrine`, body: `${TERM} body` }));
        expect(ids(await group('order', TERM, { world: w }))).toEqual([uuid(601)]);
    });

    it('the re-check opens an ended order and the viewer\'s own draft, never another member\'s draft or another org\'s', async () => {
        const w = baseWorld();
        w.orders.push(orderRow(uuid(606), 43, { status: 'draft', issuer_user_id: VIEWERS.member.id }));
        h.fake = fakeOf(w);
        const items = [uuid(601), uuid(602), uuid(604), uuid(605), uuid(606)].map((id) => ({ kind: 'order' as const, id }));
        const a = await runRecheck({ organizationId: ORG, viewer: VIEWERS.member, items, maps: await liveGateMaps(), nowMs: NOW });
        expect(a.failed).toEqual([]);
        expect(a.records.map((r) => r.id)).toEqual([uuid(601), uuid(602), uuid(606)]);
    });
});

describe('laws', () => {
    it('a bill or an act by its title or its summary; another member\'s draft bill and another org\'s act never', async () => {
        const g = await group('law', TERM);
        expect(ids(g)).toEqual(['701', '702', '703']);
        const byId = new Map(g.hits.map((x) => [x.id, x]));
        expect(byId.get('701')).toMatchObject({ sub: 'Act', status: 'Passed', link: '?view=government&page=statute&bill=701' });
        expect(byId.get('702')).toMatchObject({ sub: 'Bill', status: 'Debate', link: '?view=government&page=bills&bill=702' });
        // Matched in its summary: the summary is its snippet, on a body rung.
        expect(byId.get('703')?.snippet).toContain(TERM);
        expect(byId.get('703')?.rung).toBeGreaterThan(2);
    });

    it("the author finds their own draft bill; nobody else does", async () => {
        const w = baseWorld();
        w.laws.push(lawRow(706, 60, { title: 'Kestrel mine', status: 'Draft', author_id: VIEWERS.member.id }));
        expect(ids(await group('law', 'mine', { world: w }))).toEqual(['706']);
        expect(ids(await group('law', 'mine', { world: w, viewer: 'officer' }))).toEqual([]);
    });

    it('the re-check: an act and a bill open; another member\'s draft and another org\'s act do not', async () => {
        h.fake = fakeOf(baseWorld());
        const items = ['701', '702', '704', '705'].map((id) => ({ kind: 'law' as const, id }));
        const a = await runRecheck({ organizationId: ORG, viewer: VIEWERS.member, items, maps: await liveGateMaps(), nowMs: NOW });
        expect(a.records.map((r) => r.id)).toEqual(['701', '702']);
    });
});
