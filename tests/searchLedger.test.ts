import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The ledger in a search. Through the REAL kind, gate, plan (lib/db/ledgerSearch.ts), two-phase leg and redaction against
// the generic PostgREST evaluator and 025's function modelled from its arguments.
//   - a Treasurer (the desk) finds a line by its reference (memo), its note or its payee, the line tied to any operation;
//   - a member does not find a line tied to an operation they may not see, by any word in it, and the answer is the same
//     as if it were not there; their own line on it is theirs to find (the redaction leaves them its memo);
//   - it spends the ledger search's own limit: refused, the group did not answer and the other kinds stand;
//   - a partial plan, or a cut before every word was checked, is RECENT RECORDS ONLY; one word cut is a proved further match;
//   - no count is read; the Finances switch off is OFF.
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
import { ledgerSearchLimiter, LEDGER_SEARCHES_PER_MINUTE } from '../lib/authRateLimit';
import type { SearchKind } from '../lib/search/kinds';
import { baseWorld, fakeOf, VIEWERS, ORG, NOW, TERM, uuid, ledgerRow, opRow, userRow, type ViewerName, type World } from './fixtures/searchWorld';

beforeEach(() => { cache.clear(); ledgerSearchLimiter._reset(); });

type Fake = ReturnType<typeof fakeOf>;

async function answer(term: string, opts: { viewer?: ViewerName; world?: World; kinds?: SearchKind[]; features?: Record<string, unknown>; tweak?: (f: Fake) => void } = {}) {
    const fake = fakeOf(opts.world ?? baseWorld(), opts.features ?? {});
    opts.tweak?.(fake);
    h.fake = fake;
    const p = parseSearchQuery(term);
    if (!p.ok) throw new Error(p.problem);
    const a = await runSearch({ organizationId: ORG, viewer: VIEWERS[opts.viewer ?? 'member'], query: p.query, kinds: opts.kinds ?? ['ledger', 'member'], ended: false, maps: await liveGateMaps(), nowMs: NOW });
    return { a, fake };
}

async function ledger(term: string, opts: Parameters<typeof answer>[1] = {}) {
    const { a, fake } = await answer(term, opts);
    const g = a.groups.find((x) => x.kind === 'ledger');
    if (!g) throw new Error('no ledger group');
    return { g, ids: g.hits.map((x) => x.id).sort(), fake };
}

describe('who finds which line', () => {
    it('a Treasurer finds a line by its reference, its note or its payee, the one tied to an operation included', async () => {
        const { g, ids } = await ledger(TERM, { viewer: 'officer' });
        expect(ids).toEqual([uuid(901), uuid(902), uuid(903), uuid(904)]);
        expect(g.state).toBe('server');
        const byRef = await ledger('kestrel-02', { viewer: 'officer' });
        expect(byRef.g.hits.map((x) => [x.id, x.mono, x.rung, x.link])).toEqual([[uuid(902), 'KESTREL-02', 1, `?view=finances&page=ledger&entry=${uuid(902)}`]]);
    });

    it('a member does not find a line tied to an operation they may not see, by any word in it', async () => {
        const w = baseWorld();
        w.ledger.push(ledgerRow(uuid(906), 70, { operation_uuid: uuid(102), memo: 'BLACKBOX-7', notes: 'Blackbox salvage', counterparty_text: 'Blackbox Haulage' }));
        expect((await ledger(TERM)).ids).toEqual([uuid(901), uuid(902), uuid(903)]);
        for (const term of ['blackbox-7', 'blackbox', 'haulage']) {
            const { g } = await ledger(term, { world: w });
            expect(g, term).toEqual({ kind: 'ledger', state: 'server', hits: [], truncated: false, cap: 20 });
        }
        // The Treasurer reads it whole.
        expect((await ledger('blackbox-7', { viewer: 'officer', world: w })).ids).toEqual([uuid(906)]);
    });

    it("a member's own line on that operation is theirs: the redaction leaves them its memo, so it is found by it", async () => {
        const w = baseWorld();
        w.ledger.push(ledgerRow(uuid(907), 71, { operation_uuid: uuid(102), memo: 'MYPAY-3', counterparty_user_id: VIEWERS.member.id, entry_type: 'payout' }));
        const { g } = await ledger('mypay-3', { world: w });
        expect(g.hits.map((x) => [x.id, x.mono])).toEqual([[uuid(907), 'MYPAY-3']]);
    });

    it('a member without finance:view has no ledger group; the Finances switch off is OFF to a reader', async () => {
        const { a } = await answer(TERM, { viewer: 'narrow' });
        expect(a.groups.map((x) => x.kind)).toEqual([]);
        const off = await ledger(TERM, { features: { finances: { enabled: false } } });
        expect(off.g).toEqual({ kind: 'ledger', state: 'off', hits: [], truncated: false, cap: 20 });
    });
});

describe('the read', () => {
    it("spends the ledger search's own limit: refused, the ledger did not answer and the other kinds stand", async () => {
        for (let i = 0; i < LEDGER_SEARCHES_PER_MINUTE; i++) expect(ledgerSearchLimiter.check(`${ORG}:${VIEWERS.member.id}`).ok).toBe(true);
        const { a } = await answer(TERM);
        expect(a.groups.find((x) => x.kind === 'ledger')).toEqual({ kind: 'ledger', state: 'failed', hits: [], truncated: false, cap: 20 });
        expect(a.groups.find((x) => x.kind === 'member')?.state).toBe('server');
        // Another member's bucket is their own.
        expect((await ledger(TERM, { viewer: 'officer' })).g.state).toBe('server');
    });

    it('a plan that could not read what it needs is RECENT RECORDS ONLY, never a complete search', async () => {
        const { g } = await ledger(TERM, { tweak: (f) => { f.state.fail.member_profiles = { code: '57014', message: 'timeout' }; } });
        expect(g.state).toBe('recent');
        expect(g.hits.map((x) => x.id).sort()).toEqual([uuid(901), uuid(902), uuid(903)]);
    });

    it('one word cut is a proved further match; more words cut before the check are RECENT RECORDS ONLY', async () => {
        const w = { ...baseWorld(), ledger: [] as World['ledger'] };
        for (let i = 0; i < 51; i++) w.ledger.push(ledgerRow(uuid(9500 + i), 100 + i));
        const one = await ledger(TERM, { world: w, kinds: ['ledger'] });
        expect(one.g.state).toBe('server');
        expect(one.g.hits).toHaveLength(50);
        expect(one.g.truncated).toBe(true);
        w.ledger.push(ledgerRow(uuid(9600), 10, { notes: 'Kestrel landed at Daymar' }));
        const two = await ledger('kestrel daymar', { world: w, kinds: ['ledger'] });
        expect(two.g).toMatchObject({ state: 'recent', hits: [], truncated: false });
    });

    it('reads the ids first, then the rows kept; never a count', async () => {
        const { fake } = await ledger(TERM, { viewer: 'officer' });
        const reads = fake.state.requests.filter((r) => r.table === 'treasury_ledger_entries');
        expect(reads.length).toBeGreaterThanOrEqual(2);
        expect(reads.every((r) => (r as { count?: unknown }).count == null)).toBe(true);
        expect(reads[0].select.replace(/\s+/g, '')).toBe('id,created_at');
        expect(fake.state.rpcCalls.filter((c) => c.fn === 'finance_ledger_search')).toHaveLength(1);
    });

    it('a line on an operation the member may not see stays out when the operation is visible to them only through a marker they do not hold', async () => {
        const w = baseWorld();
        w.ops.push(opRow(uuid(109), 28, { operation_limiting_markers: [{ marker_id: 7, marker: { id: 7, name: 'Marker 7', code: 'M7', description: '', sync_restricted: false } }] }));
        w.ledger.push(ledgerRow(uuid(908), 72, { operation_uuid: uuid(109), memo: 'CAVEAT-1' }));
        expect((await ledger('caveat-1', { world: w })).ids).toEqual([]);
        expect((await ledger('caveat-1', { world: w, viewer: 'officer' })).ids).toEqual([uuid(908)]);
    });
});

describe('a payee by the name the app shows (the names the ledger search matches a member by)', () => {
    const world = () => {
        const w = baseWorld();
        w.users.push(userRow(40, 'okk_123', { display_name: 'Okonkwo' }));
        w.ledger.push(ledgerRow(uuid(9901), 70, { notes: 'Fuel run', counterparty_user_id: 40, counterparty: { id: 40, name: 'okk_123', avatar_url: '', rsi_handle: 'okk' } }));
        return w;
    };

    it('a line found by its payee\'s display name is drawn with that name, and the search is complete', async () => {
        const { g } = await ledger('okonkwo', { viewer: 'officer', world: world() });
        expect(g.state).toBe('server');
        expect(g.hits.map((x) => [x.id, x.sub])).toEqual([[uuid(9901), 'Deposit · Okonkwo']]);
    });

    it('a line found by its payee\'s callsign shows the callsign', async () => {
        const { g } = await ledger('redtail', {
            viewer: 'officer', world: world(),
            tweak: (f) => { (f.state.tables.member_profiles as Array<Record<string, unknown>>).push({ user_id: 40, organization_id: ORG, callsign: 'Redtail' }); },
        });
        expect(g.state).toBe('server');
        expect(g.hits.map((x) => [x.id, x.sub])).toEqual([[uuid(9901), 'Deposit · Okonkwo · Redtail']]);
    });
});
