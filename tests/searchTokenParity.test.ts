// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// `@` is resolved from ONE candidate list on both sides (the page's chip roster and the server's roster read: shown names,
// no departed member, no Client), so the chip, the sentence and the kinds the page asks agree with what the server searched.
// A date window reads the date a row shows: an operation's is its scheduled start (else its creation), and the Wiki, whose
// rows carry no date, is not asked under a window (never a confident empty).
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
import { resolveHandle } from '../lib/db/search/involves';
import { _resetSearchSlots } from '../lib/db/search/limits';
import { liveGateMaps } from '../api/actions/search';
import { memberNamedBy, parseSearchQuery, rosterHandleCandidates, shownMemberName } from '../lib/search/parseQuery';
import { SEARCH_KIND_SPECS, type SearchKind } from '../lib/search/kinds';
import { kindsInScope } from '../components/views/search/queryWords';
import { toUser } from '../lib/db/mappers';
import { directoryOf } from '../lib/directory';
import { baseWorld, fakeOf, opRow, requestRow, userRow, VIEWERS, ORG, NOW, ROLE, TERM, AT, type ViewerName } from './fixtures/searchWorld';
import type { User } from '../types';

beforeEach(() => { cache.clear(); _resetSearchSlots(); });

type World = ReturnType<typeof baseWorld>;

async function run(world: World, q: string, kinds: SearchKind[] | null, viewer: ViewerName = 'officer') {
    cache.clear();
    h.fake = fakeOf(world);
    const p = parseSearchQuery(q, { nowMs: NOW, zone: 'UTC' });
    if (!p.ok) throw new Error(p.problem);
    return { query: p.query, answer: await runSearch({ organizationId: ORG, viewer: VIEWERS[viewer], query: p.query, kinds, ended: false, maps: await liveGateMaps(), nowMs: NOW }) };
}

/**
 * The page's candidates: the chip roster as SearchPage reads it, MembersContext's directory over the roster window's users
 * (the org's, `deleted_at IS NULL`: lib/db/users.ts; departed members ride along).
 */
function pageCandidates(world: World) {
    const users = world.users.filter((u) => u.organization_id === ORG && !u.deleted_at).map((r) => toUser(r as never)).filter((u): u is User => !!u);
    return rosterHandleCandidates(directoryOf(users, { clientRoleId: ROLE.client }));
}

/** A member shown under a display name, who filed a request holding the term. */
function okonkwoWorld(): World {
    const w = baseWorld();
    w.users.push(userRow(40, 'mokonkwo_77', { display_name: 'Okonkwo', rsi_handle: 'MOKO' }));
    w.requests.push(requestRow('SR-OKO001', 50, { client_id: 40, client: { id: 40, name: 'mokonkwo_77', avatar_url: '', rsi_handle: 'MOKO', reputation: 0, role_id: ROLE.member, created_at: AT(0) } }));
    return w;
}

describe('@: one candidate list for the page and the server', () => {
    it('every handle names the same member (or no one) on both sides: shown names, handles, departed, Client, deleted, foreign', async () => {
        const world = okonkwoWorld();
        const handles = ['Okonkwo', 'okonkwo', 'mokonkwo_77', 'MOKO', 'Kestrel Gone', 'KestrelGone', 'KestrelBuyer', 'KestrelDeleted', 'KestrelAbroad', 'RuthNarrow', 'Ruth Narrow', 'PatClient'];
        const page = pageCandidates(world);
        for (const handle of handles) {
            cache.clear();
            h.fake = fakeOf(world);
            expect([handle, memberNamedBy(handle, page)]).toEqual([handle, await resolveHandle(ORG, handle)]);
        }
        // The cases the two once read apart: a shown name resolves on both, a Discord name under it and a departed member on neither.
        expect(memberNamedBy('Okonkwo', page)).toBe(40);
        expect(memberNamedBy('mokonkwo_77', page)).toBeNull();
        expect(memberNamedBy('KestrelGone', page)).toBeNull();
        expect(shownMemberName('mokonkwo_77', '  ')).toBe('mokonkwo_77');
    });

    it('@<shown name>: the server narrows to the kinds that show who they involve, as the page says it will', async () => {
        const world = okonkwoWorld();
        const { query, answer } = await run(world, `${TERM} @Okonkwo`, null);
        const pageScope = kindsInScope(query, memberNamedBy('Okonkwo', pageCandidates(world)) !== null);
        expect(answer.groups.map((g) => g.kind)).toEqual(['request', 'operation', 'contract', 'order', 'blueprint']);
        expect(pageScope).toEqual(['request', 'operation', 'contract', 'order', 'blueprint']);
        // The request she filed; she commands, signs, owns or trades none of the rest.
        expect(answer.groups.map((g) => [g.kind, g.hits.map((x) => x.id)])).toEqual([['request', ['SR-OKO001']], ['operation', []], ['contract', []], ['order', []], ['blueprint', []]]);
    });

    it('@<the Discord name under a shown name>: a word on both sides, every kind asked', async () => {
        const world = okonkwoWorld();
        const { query, answer } = await run(world, `${TERM} @mokonkwo_77`, null);
        expect(kindsInScope(query, memberNamedBy('mokonkwo_77', pageCandidates(world)) !== null).length).toBeGreaterThan(1);
        expect(answer.groups.length).toBeGreaterThan(1);
    });
});

describe('a date window reads the date a row shows', () => {
    // Created 10 January, scheduled for 10 March: the row is dated 10 March.
    const opWorld = (): World => {
        const w = baseWorld();
        w.ops = [opRow('00000000-0000-4000-8000-000000000150', -24 * 50, { scheduled_start: AT(24 * 9) })];
        return w;
    };

    it('an operation: since: and before: on its scheduled start, not its creation', async () => {
        const plain = (await run(opWorld(), TERM, ['operation'], 'member')).answer.groups.find((g) => g.kind === 'operation');
        expect(plain?.hits.map((x) => x.at)).toEqual([AT(24 * 9)]);
        const since = (await run(opWorld(), `${TERM} since:2026-03-05`, ['operation'], 'member')).answer.groups.find((g) => g.kind === 'operation');
        expect(since?.hits.map((x) => x.at)).toEqual([AT(24 * 9)]);
        const before = (await run(opWorld(), `${TERM} before:2026-03-05`, ['operation'], 'member')).answer.groups.find((g) => g.kind === 'operation');
        expect([before?.state, before?.hits.length]).toEqual(['server', 0]);
    });

    it('the Wiki carries no date: a window leaves it unasked, never a searched-everywhere empty', async () => {
        const plain = await run(baseWorld(), TERM, ['wiki'], 'member');
        expect(plain.answer.groups.map((g) => [g.kind, g.state])).toEqual([['wiki', 'server']]);
        expect(plain.answer.groups[0].hits.length).toBeGreaterThan(0);
        const windowed = await run(baseWorld(), `${TERM} since:2000-01-01`, ['wiki'], 'member');
        expect(windowed.answer.groups).toEqual([]);
        expect(SEARCH_KIND_SPECS.wiki.dated).toBe(false);
        expect(kindsInScope(windowed.query, false)).not.toContain('wiki');
    });
});
