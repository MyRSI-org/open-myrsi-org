import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Partners in a search. Through the REAL kind, gate and reader against the generic PostgREST evaluator.
//   - a live relationship of ours (Active, or a request still open) found by the name or the code the board shows;
//   - the hatch: a partner whose Intelligence subject holds something above the reader is never a result, and a reader
//     cleared for it finds it (so the hatch, not the match, is what leaves it out);
//   - never the directory, an ended relationship, an expired request or another org's pair;
//   - the read holds ONE statement at a time, as it declares (the board's sight reads at once);
//   - the re-check by the partner's org id answers the same rule.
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
import { SEARCH_ADAPTERS } from '../lib/db/search/registry';
import { baseWorld, fakeOf, VIEWERS, ORG, NOW, TERM, uuid } from './fixtures/searchWorld';
import { watchStatements } from './helpers/statementWatch';
import type { User } from '../types';

beforeEach(() => { cache.clear(); });

const cleared: User = { ...VIEWERS.officer, clearanceLevel: { id: 5, level: 5, name: 'L5', description: '' } } as User;

async function group(term: string, viewer: User = VIEWERS.officer, alone = false) {
    const fake = fakeOf(baseWorld());
    const watch = watchStatements(fake.client);
    h.fake = fake;
    const p = parseSearchQuery(term);
    if (!p.ok) throw new Error(p.problem);
    const a = await runSearch({ organizationId: ORG, viewer, query: p.query, kinds: alone ? ['partner'] : ['partner', 'member'], ended: false, maps: await liveGateMaps(), nowMs: NOW });
    return { g: a.groups.find((x) => x.kind === 'partner'), most: watch.most() };
}

describe('partners', () => {
    it('a partner by its name or its tag, opening its page', async () => {
        const { g } = await group(TERM);
        expect(g?.state).toBe('server');
        expect(g?.hits.map((x) => [x.id, x.title, x.mono, x.sub, x.link]).sort()).toEqual([
            [uuid(1601), 'Kestrel Wing', 'KWING', 'Partner', `?view=alliances&partner=${uuid(1601)}`],
            [uuid(1603), 'Kestrel Bound', 'KBOUND', 'Partner', `?view=alliances&partner=${uuid(1603)}`],
            [uuid(1608), 'Falcon Group', 'KESTREL9', 'Partner', `?view=alliances&partner=${uuid(1608)}`],
        ].sort());
    });

    it('never the directory, an ended relationship, an expired request or another org\'s pair', async () => {
        for (const word of ['stranger', 'ended', 'lapsed', 'elsewhere']) expect((await group(word, cleared)).g?.hits, word).toEqual([]);
    });

    it('a member without alliance:view reads no partner group at all', async () => {
        expect((await group(TERM, VIEWERS.member)).g).toBeUndefined();
    });

    it('holds one statement at a time, as it declares', async () => {
        const { g, most } = await group(TERM, cleared, true);
        expect(g?.hits).toHaveLength(3);
        expect(SEARCH_ADAPTERS.partner?.statements).toBe(1);
        expect(most).toBe(1);
    });

    it('the re-check: a live, unhatched partner by its org id; the hatched, the ended and a stranger are absent', async () => {
        const ids = [uuid(1601), uuid(1602), uuid(1604), uuid(1605)];
        const check = async (viewer: User) => {
            h.fake = fakeOf(baseWorld());
            return runRecheck({ organizationId: ORG, viewer, items: ids.map((id) => ({ kind: 'partner' as const, id })), maps: await liveGateMaps(), nowMs: NOW });
        };
        expect((await check(VIEWERS.officer)).records.map((r) => r.id)).toEqual([uuid(1601)]);
        expect((await check(cleared)).records.map((r) => r.id)).toEqual([uuid(1601)]);
    });
});
