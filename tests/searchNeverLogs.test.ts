import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A search is not a record. Every table and database function the kinds read fails with a message that QUOTES the term
// (as a PostgREST message can quote its filter): the term is in no log line, no audit record and no part of the answer,
// which says only which groups did not answer. A failure logs its kind, its reason and a code.
// =============================================================================

const h = vi.hoisted(() => ({
    fake: null as null | { client: { from: (t: string) => unknown; rpc: (f: string, a: Record<string, unknown>) => unknown } },
    logs: [] as unknown[],
    audits: [] as unknown[],
}));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/supabaseServer')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.from(t); },
            rpc: (f: string, a: Record<string, unknown>) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.rpc(f, a); },
        },
        // The real one logs the error object (its message): a search read must never reach it with the term inside.
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) { h.logs.push({ message, error }); throw new Error(message); } },
    };
});
vi.mock('../lib/log', () => {
    const mk = (): Record<string, unknown> => ({
        debug: (...a: unknown[]) => { h.logs.push(a); },
        info: (...a: unknown[]) => { h.logs.push(a); },
        warn: (...a: unknown[]) => { h.logs.push(a); },
        error: (...a: unknown[]) => { h.logs.push(a); },
        child: () => mk(),
    });
    return { log: mk(), refreshLogLevel: () => undefined };
});
vi.mock('../lib/audit', () => ({ securityAudit: (r: unknown) => { h.audits.push(r); }, auditLog: (r: unknown) => { h.audits.push(r); } }));

import { cache } from '../lib/cache';
import { runSearch } from '../lib/db/search/run';
import { liveGateMaps, searchActions } from '../api/actions/search';
import { searchLimiter, SEARCHES_PER_MINUTE } from '../lib/authRateLimit';
import { parseSearchQuery } from '../lib/search/parseQuery';
import { baseWorld, fakeOf, VIEWERS, ORG, NOW, uuid, partnerOf, pairRow } from './fixtures/searchWorld';

const SECRET = 'zebrafinch';

const serialised = (v: unknown): string => JSON.stringify(v, (_k, x) => (x instanceof Error ? { message: x.message, cause: (x as { cause?: unknown }).cause, code: (x as { code?: unknown }).code } : x));

beforeEach(() => {
    cache.clear();
    h.logs = [];
    h.audits = [];
    searchLimiter._reset();
});

function failingFake() {
    // A partner is matched in JS (its SQL never carries the term), so one named for it reaches the sight, whose blocked
    // sources (intel_source_tiers, below) fail.
    const world = baseWorld();
    world.partners.push(partnerOf(uuid(1609), `${SECRET} Co`, 'zfinch', pairRow(uuid(1659), uuid(1609))));
    const fake = fakeOf(world);
    const quoting = { code: '42883', message: `operator does not exist: text ~* "${SECRET}" near imatch.${SECRET}` };
    // The roles and the switches still read (so every kind reaches its reader); every reader's own read fails quoting the term.
    for (const t of ['users', 'service_requests', 'request_responders', 'operations', 'operation_participants', 'operation_grants', 'intel_reports', 'intel_source_tiers', 'platform_ships', 'user_ships', 'academy_courses', 'marketplace_contracts', 'marketplace_listings',
        'government_orders', 'government_legislation', 'treasury_ledger_entries', 'warrants', 'v_warehouse_stock_with_qty', 'quartermaster_inventory', 'blueprints', 'hr_applications', 'hr_job_postings', 'org_events']) {
        fake.state.fail[t] = quoting;
    }
    for (const t of ['marketplace_shelf_page']) {
        fake.state.fail[t] = quoting;
    }
    fake.state.fail.intel_index_page = quoting;
    fake.state.fail.wiki_search = quoting;
    // Partners are matched here and not in the query, so their read has no term to quote.
    fake.state.fail.alliance_peers = { code: '42883', message: 'the read failed' };
    return fake;
}

describe('the term is in no log, no audit and no answer', () => {
    it('every kind failing with a message that quotes the term: each group failed, and the term nowhere but queryUsed', async () => {
        h.fake = failingFake();
        const p = parseSearchQuery(SECRET);
        if (!p.ok) throw new Error(p.problem);
        const answer = await runSearch({ organizationId: ORG, viewer: VIEWERS.officer, query: p.query, kinds: null, ended: false, maps: await liveGateMaps(), nowMs: NOW });
        expect(answer.groups.map((g) => [g.kind, g.state])).toEqual([
            ['member', 'failed'], ['request', 'failed'], ['operation', 'failed'], ['event', 'failed'], ['subject', 'failed'], ['report', 'failed'], ['advisory', 'failed'], ['case', 'failed'], ['wiki', 'failed'],
            ['hull', 'failed'], ['stock', 'failed'], ['listing', 'failed'], ['contract', 'failed'], ['ledger', 'failed'], ['course', 'failed'], ['law', 'failed'], ['order', 'failed'], ['partner', 'failed'], ['blueprint', 'failed'],
        ]);
        expect(answer.queryUsed).toBe(SECRET);
        expect(serialised({ ...answer, queryUsed: '' })).not.toContain(SECRET);
        expect(h.logs.length).toBeGreaterThan(0);
        expect(serialised(h.logs)).not.toContain(SECRET);
        expect(serialised(h.audits)).not.toContain(SECRET);
        // What a failure does say: its kind and its code.
        expect(serialised(h.logs)).toContain('42883');
    });

    it('An event read by a member, their unit chain failing with a message that quotes the term: failed, the term nowhere', async () => {
        // A member without operations:manage reads their unit chain before the events (the read rule's reach); that read fails.
        const fake = fakeOf(baseWorld());
        fake.state.fail.users = { code: '42883', message: `operator does not exist: text ~* "${SECRET}"` };
        h.fake = fake;
        const p = parseSearchQuery(SECRET);
        if (!p.ok) throw new Error(p.problem);
        const answer = await runSearch({ organizationId: ORG, viewer: VIEWERS.member, query: p.query, kinds: ['event'], ended: false, maps: await liveGateMaps(), nowMs: NOW });
        expect(answer.groups.map((g) => [g.kind, g.state, g.hits.length])).toEqual([['event', 'failed', 0]]);
        expect(serialised({ ...answer, queryUsed: '' })).not.toContain(SECRET);
        expect(h.logs.length).toBeGreaterThan(0);
        expect(serialised(h.logs)).not.toContain(SECRET);
        expect(serialised(h.logs)).toContain('42883');
    });

    it('through the action: a refusal\'s words, the rate limit\'s record and its 429 never carry the term', async () => {
        h.fake = fakeOf(baseWorld());
        const call = (q: unknown, extra: Record<string, unknown> = {}) =>
            searchActions['search:global']({ q, user: VIEWERS.member, userId: VIEWERS.member.id, organizationId: ORG, ...extra });
        const refusals: string[] = [];
        for (const bad of [`${SECRET} `.repeat(20), `${SECRET}\u0007`, 'a b c d e f g', 'z']) {
            await call(bad).catch((e: Error) => { refusals.push(e.message); });
        }
        expect(refusals).toHaveLength(4);
        expect(serialised(refusals)).not.toContain(SECRET);
        for (let i = 0; i < SEARCHES_PER_MINUTE; i++) await call(SECRET);
        const denial = await call(SECRET).then(() => null, (e: unknown) => e);
        expect(denial).not.toBeNull();
        expect(serialised(denial)).not.toContain(SECRET);
        expect(serialised(h.logs)).not.toContain(SECRET);
        expect(serialised(h.audits)).not.toContain(SECRET);
    });
});
