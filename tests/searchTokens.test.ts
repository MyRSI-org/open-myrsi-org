// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The query's tokens on the server. `@handle` is resolved only from a roster the viewer reads and applied only by a kind that
// declares it (every other kind is not asked); without the roster, or naming nobody on it, it is a word. `type:` is the chip,
// typed (one state: the term). A date window asks only dated kinds: a reader that takes it in SQL is handed it, any other is
// narrowed by its rows' dates, and a cut read that lost a row to the window reads RECENT RECORDS ONLY.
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
import { runSearch, narrowToWindow } from '../lib/db/search/run';
import { _resetSearchSlots } from '../lib/db/search/limits';
import { liveGateMaps } from '../api/actions/search';
import { parseSearchQuery, withSearchType, SEARCH_TYPE_WORD_OF_GROUP, SEARCH_TYPE_WORDS } from '../lib/search/parseQuery';
import { SEARCH_CAP, SEARCH_CAP_ONE_KIND, SEARCH_GROUPS, SEARCH_KINDS, SEARCH_KIND_SPECS, type SearchHit, type SearchKind } from '../lib/search/kinds';
import { SEARCH_ADAPTERS, type SearchAdapter, type SearchKindAdapter, type SearchKindRead, type SearchReadArgs } from '../lib/db/search/registry';
import type { SearchMirror } from '../lib/db/search/gates';
import { restateQuery } from '../components/views/search/queryWords';
import { baseWorld, fakeOf, userRow, VIEWERS, ORG, NOW, AT, uuid, opRow, contractRow, orderRow, blueprintRow, type ViewerName } from './fixtures/searchWorld';

beforeEach(() => { cache.clear(); _resetSearchSlots(); });

const hit = (kind: SearchKind, id: string, at: string | null = null): SearchHit => ({ id, kind, title: `kestrel ${id}`, sub: '', at, link: `?view=intel&subject=${id}`, rung: 2, why: 'Starts the name', mine: false });

/** A fake kind that records what it was handed. */
function spy(kind: SearchKind, mirrors: SearchMirror, facts: { dated?: boolean; involves?: boolean; readsWindow?: true }, rows: SearchHit[] = [hit(kind, `${kind}-1`, AT(10))], more = false) {
    const calls: SearchReadArgs[] = [];
    const adapter: SearchAdapter = {
        kind, mirrors, dated: facts.dated ?? false, involves: facts.involves ?? false, ...(facts.readsWindow ? { readsWindow: true as const } : {}),
        statements: 1, matches: ['x'],
        read: async (args) => { calls.push(args); return { rows, more, state: 'server' } satisfies SearchKindRead; },
        recheck: { statements: 1, read: async () => [] },
    };
    return { adapter, calls };
}

const registry = (entries: Partial<Record<SearchKind, SearchAdapter>>): Record<SearchKind, SearchKindAdapter | null> =>
    Object.fromEntries(SEARCH_KINDS.map((k) => [k, entries[k] ?? null])) as Record<SearchKind, SearchKindAdapter | null>;

async function run(q: string, adapters: Record<SearchKind, SearchKindAdapter | null>, viewer: ViewerName = 'member', kinds: SearchKind[] | null = null) {
    const p = parseSearchQuery(q, { nowMs: NOW, zone: 'UTC' });
    if (!p.ok) throw new Error(p.problem);
    return runSearch({ organizationId: ORG, viewer: VIEWERS[viewer], query: p.query, kinds, ended: false, maps: await liveGateMaps(), nowMs: NOW, adapters });
}

describe('@handle: resolved only from a roster the viewer reads', () => {
    it('a viewer without the roster: the handle is a word, every kind is asked, and no member is narrowed on', async () => {
        h.fake = fakeOf(baseWorld());
        const request = spy('request', { subset: 'requests' }, { dated: true, involves: true, readsWindow: true });
        const wiki = spy('wiki', { subset: 'wiki_search' }, { dated: true });
        // `narrow` holds no user:view:roster (VIEWERS in the fixture).
        const answer = await run('kestrel @RuthNarrow', registry({ request: request.adapter, wiki: wiki.adapter }), 'narrow');
        expect(request.calls.map((c) => [c.words, c.involves])).toEqual([[['kestrel', 'ruthnarrow'], null]]);
        // The same answer as typing the handle without the `@`.
        const plain = await run('kestrel RuthNarrow', registry({ request: spy('request', { subset: 'requests' }, { dated: true, involves: true, readsWindow: true }).adapter, wiki: spy('wiki', { subset: 'wiki_search' }, { dated: true }).adapter }), 'narrow');
        expect(answer.groups).toEqual(plain.groups);
    });

    it('a roster reader: the member it names narrows the kinds that declare it; every other kind is not asked', async () => {
        h.fake = fakeOf(baseWorld());
        const request = spy('request', { subset: 'requests' }, { dated: true, involves: true, readsWindow: true });
        const wiki = spy('wiki', { subset: 'wiki_search' }, { dated: true });
        const hull = spy('hull', { subset: 'fleet_register' }, {});
        const answer = await run('kestrel @RuthNarrow', registry({ request: request.adapter, wiki: wiki.adapter, hull: hull.adapter }), 'member');
        expect(request.calls.map((c) => [c.words, c.involves])).toEqual([[['kestrel'], 12]]);
        // A kind whose row does not show that member to every viewer of it (a member-owned hull's owner) is skipped, unasked.
        expect(wiki.calls).toEqual([]);
        expect(hull.calls).toEqual([]);
        expect(answer.groups.map((g) => g.kind)).toEqual(['request']);
    });

    it('a roster of a thousand names CONTAINING the handle still finds the one that IS it, by handle or by shown name', async () => {
        const world = baseWorld();
        // A thousand members first by id, each holding "kade" in a name and a handle, none being it.
        for (let i = 0; i < 1_000; i++) world.users.push(userRow(5_000 + i, `Kade Wing ${i}`));
        world.users.push(userRow(9_000, 'Mercer Kade', { rsi_handle: 'KADE' }));
        world.users.push(userRow(9_001, 'Oldname', { display_name: ' IvyKade ', rsi_handle: 'ivyk' }));
        h.fake = fakeOf(world);
        const byHandle = spy('request', { subset: 'requests' }, { dated: true, involves: true, readsWindow: true });
        await run('pilot @kade', registry({ request: byHandle.adapter }), 'member');
        expect(byHandle.calls.map((c) => c.involves)).toEqual([9_000]);
        const byName = spy('request', { subset: 'requests' }, { dated: true, involves: true, readsWindow: true });
        await run('pilot @ivykade', registry({ request: byName.adapter }), 'member');
        expect(byName.calls.map((c) => c.involves)).toEqual([9_001]);
        // A name shown under a display name is not named by the Discord name under it.
        const under = spy('request', { subset: 'requests' }, { dated: true, involves: true, readsWindow: true });
        await run('pilot @oldname', registry({ request: under.adapter }), 'member');
        expect(under.calls.map((c) => c.involves)).toEqual([null]);
    });

    it('a handle naming nobody the roster lists (departed, deleted, on the Client role) is a word', async () => {
        h.fake = fakeOf(baseWorld());
        for (const handle of ['KestrelGone', 'KestrelDeleted', 'PatClient', 'Nobody']) {
            const request = spy('request', { subset: 'requests' }, { dated: true, involves: true, readsWindow: true });
            const wiki = spy('wiki', { subset: 'wiki_search' }, { dated: true });
            await run(`medic @${handle}`, registry({ request: request.adapter, wiki: wiki.adapter }), 'member');
            expect(request.calls.map((c) => [c.words, c.involves])).toEqual([[['medic', handle.toLowerCase()], null]]);
            expect(wiki.calls).toHaveLength(1);
        }
    });

    it('the roster that could not be read fails every kind asked: never a search run on a guess', async () => {
        h.fake = fakeOf(baseWorld());
        (h.fake as unknown as { state: { fail: Record<string, unknown> } }).state.fail.users = { code: '57014', message: 'canceling statement' };
        const request = spy('request', { subset: 'requests' }, { dated: true, involves: true, readsWindow: true });
        const answer = await run('kestrel @RuthNarrow', registry({ request: request.adapter }), 'member');
        expect(answer.groups.map((g) => [g.kind, g.state, g.hits.length])).toEqual([['request', 'failed', 0]]);
        expect(request.calls).toEqual([]);
    });

    it('the registered kinds that take `@` are exactly those declared involving, and each declares what kinds.ts says', () => {
        for (const k of SEARCH_KINDS) {
            const a = SEARCH_ADAPTERS[k];
            if (a === null) continue;
            expect([k, a.involves, a.dated]).toEqual([k, SEARCH_KIND_SPECS[k].involves, SEARCH_KIND_SPECS[k].dated]);
        }
        expect(SEARCH_KINDS.filter((k) => SEARCH_KIND_SPECS[k].involves)).toEqual(['request', 'operation', 'contract', 'order', 'blueprint']);
    });
});

describe('type: is the chip, typed', () => {
    it('narrows the scope to its group; one kind in scope answers 50', async () => {
        h.fake = fakeOf(baseWorld());
        const hull = spy('hull', { subset: 'fleet_register' }, {});
        const wiki = spy('wiki', { subset: 'wiki_search' }, { dated: true });
        const answer = await run('type:ship kestrel', registry({ hull: hull.adapter, wiki: wiki.adapter }));
        expect(answer.groups.map((g) => [g.kind, g.cap])).toEqual([['hull', SEARCH_CAP_ONE_KIND]]);
        expect(wiki.calls).toEqual([]);
        expect(hull.calls.map((c) => [c.words, c.cap])).toEqual([[['kestrel'], SEARCH_CAP_ONE_KIND]]);
    });

    it('a group of two kinds (Intelligence) keeps the cap at 20', async () => {
        h.fake = fakeOf(baseWorld());
        const subject = spy('subject', { subset: 'intel_index' }, { dated: true });
        const report = spy('report', { action: 'intel:search' }, { dated: true });
        const answer = await run('type:intel kestrel', registry({ subject: subject.adapter, report: report.adapter }));
        expect(answer.groups.map((g) => [g.kind, g.cap])).toEqual([['subject', SEARCH_CAP], ['report', SEARCH_CAP]]);
    });

    it('chips and type: are one state: pressing a chip writes its type into the term, All takes it out, and the parse reads it back', () => {
        expect(Object.keys(SEARCH_TYPE_WORD_OF_GROUP).sort()).toEqual([...SEARCH_GROUPS].sort());
        for (const group of SEARCH_GROUPS) {
            const term = withSearchType('kestrel since:march', group);
            const p = parseSearchQuery(term, { nowMs: NOW });
            expect(p.ok && p.query.type).toBe(group);
            expect(SEARCH_TYPE_WORDS[SEARCH_TYPE_WORD_OF_GROUP[group]]).toBe(group);
            const back = withSearchType(term, null);
            const q = parseSearchQuery(back, { nowMs: NOW });
            expect(q.ok && [q.query.type, q.query.words]).toEqual([null, ['kestrel']]);
        }
        // One type at a time: pressing another chip replaces the typed one, never adds a second.
        expect(withSearchType('type:ship kestrel', 'stock')).toBe('type:stock kestrel');
        // A second known `type:` is searched as words: it stays words (quoted), never the type once the first comes out.
        const two = parseSearchQuery(withSearchType('type:ship type:stock kestrel', null), { nowMs: NOW });
        expect(two.ok && [two.query.type, two.query.words]).toEqual([null, ['type:stock', 'kestrel']]);
        expect(withSearchType('type:ship type:stock kestrel', 'ships')).toBe('type:ship "type:stock" kestrel');
        // An unknown `type:` is a word the chip leaves alone.
        expect(withSearchType('type:spaceship kestrel', 'ships')).toBe('type:ship type:spaceship kestrel');
        // A quoted phrase is the reader's words: a `type:` inside it stays, as does its spacing; the one outside comes out.
        expect(withSearchType('"cargo type:ship  run" kestrel', 'stock')).toBe('type:stock "cargo type:ship  run" kestrel');
        expect(withSearchType('"cargo type:ship  run" type:ship kestrel', null)).toBe('"cargo type:ship  run" kestrel');
        const phrase = parseSearchQuery(withSearchType('"cargo type:ship run" kestrel', null));
        expect(phrase.ok && [phrase.query.type, phrase.query.words]).toEqual([null, ['cargo type:ship run', 'kestrel']]);
    });
});

describe('since: and before: ask only dated kinds', () => {
    it('a kind with no date is not asked; a reader that takes the window in SQL is handed it; any other is read whole', async () => {
        h.fake = fakeOf(baseWorld());
        const member = spy('member', { permission: 'user:view:roster' }, {});
        const request = spy('request', { subset: 'requests' }, { dated: true, involves: true, readsWindow: true });
        const wiki = spy('wiki', { subset: 'wiki_search' }, { dated: true }, [hit('wiki', 'in', '2026-09-20T00:00:00.000Z'), hit('wiki', 'out', '2026-08-01T00:00:00.000Z')]);
        const answer = await run('kestrel since:2026-09-01', registry({ member: member.adapter, request: request.adapter, wiki: wiki.adapter }));
        expect(member.calls).toEqual([]);
        expect(request.calls.map((c) => [c.since, c.before])).toEqual([['2026-09-01T00:00:00.000Z', null]]);
        expect(wiki.calls.map((c) => [c.since, c.before])).toEqual([[null, null]]);
        const wikiGroup = answer.groups.find((g) => g.kind === 'wiki');
        expect([wikiGroup?.state, wikiGroup?.hits.map((x) => x.id)]).toEqual(['server', ['in']]);
        expect(answer.groups.map((g) => g.kind)).toEqual(['request', 'wiki']);
    });

    it('a cut read that lost a row to the window reads RECENT RECORDS ONLY, never a short count', () => {
        const rows = Array.from({ length: 21 }, (_, i) => hit('wiki', `w${i}`, i === 0 ? '2026-01-01T00:00:00.000Z' : '2026-09-20T00:00:00.000Z'));
        const read: SearchKindRead = { rows, more: true, state: 'server' };
        const narrowed = narrowToWindow(read, '2026-09-01T00:00:00.000Z', null, 20);
        expect([narrowed.state, narrowed.rows.length, narrowed.more]).toEqual(['recent', 20, false]);
        // Whole (not cut): what it dropped is truly out, so the group stays SERVER.
        const whole = narrowToWindow({ rows: rows.slice(0, 5), more: false, state: 'server' }, '2026-09-01T00:00:00.000Z', null, 20);
        expect([whole.state, whole.rows.length]).toEqual(['server', 4]);
        // Nothing dropped from a cut read: its further row matched the words, its date unread, so no "N+" inside the window.
        const kept = narrowToWindow({ rows: rows.slice(1), more: true, state: 'server' }, '2026-09-01T00:00:00.000Z', null, 20);
        expect([kept.state, kept.more]).toEqual(['recent', false]);
        // More than the cap of its own rows inside the window proves the "N+".
        const proved = narrowToWindow({ rows: [...rows.slice(1), hit('wiki', 'w21', '2026-09-21T00:00:00.000Z')], more: true, state: 'server' }, '2026-09-01T00:00:00.000Z', null, 20);
        expect([proved.state, proved.more, proved.rows.length]).toEqual(['server', true, 21]);
        // A complete read longer than the cap (the case kind reads every match) narrows exactly: SERVER, never RECENT.
        const complete = narrowToWindow({ rows, more: false, state: 'server' }, '2026-09-01T00:00:00.000Z', null, 20);
        expect([complete.state, complete.rows.length, complete.more]).toEqual(['server', 20, false]);
        // `before:` is exclusive, `since:` inclusive; a row with no date is never inside a window.
        const edge = narrowToWindow({ rows: [hit('wiki', 'a', '2026-09-01T00:00:00.000Z'), hit('wiki', 'b', '2026-09-02T00:00:00.000Z'), hit('wiki', 'c', null)], more: false, state: 'server' }, '2026-09-01T00:00:00.000Z', '2026-09-02T00:00:00.000Z', 20);
        expect(edge.rows.map((x) => x.id)).toEqual(['a']);
    });
});

// `@` beyond requests. Each new leg through its real reader on the fixture world: the member's rows of that kind and only
// theirs, taken in SQL before the cut (sixty newer rows that do not involve them fill every read first, so a leg applied
// after the cut finds none of theirs). A kind whose row hides the member is never asked.
describe('@ on operations, contracts, orders and blueprints', () => {
    const ACE = 20;
    const NEWER = 60;
    /** The base world with one kind's table replaced: `NEWER` newer rows of others, three older rows of Ace's. */
    function legWorld(kind: 'operation' | 'contract' | 'order' | 'blueprint') {
        const w = baseWorld();
        if (kind === 'operation') {
            w.ops = [...Array.from({ length: NEWER }, (_, i) => opRow(uuid(5100 + i), 100 + i)), ...[1, 2, 3].map((i) => opRow(uuid(5000 + i), i, { owner_id: ACE }))];
        } else if (kind === 'contract') {
            w.contracts = [...Array.from({ length: NEWER }, (_, i) => contractRow(uuid(7100 + i), `Kestrel deal ${i}`, { buyer_id: 10 })),
                ...[1, 2, 3].map((i) => contractRow(uuid(7000 + i), `Kestrel ace deal ${i}`, { buyer_id: 10, seller_id: ACE }))];
        } else if (kind === 'order') {
            w.orders = [...Array.from({ length: NEWER }, (_, i) => orderRow(uuid(6100 + i), 100 + i)), ...[1, 2, 3].map((i) => orderRow(uuid(6000 + i), i, { issuer_user_id: ACE }))];
        } else {
            const other = { owner_id: 99, owner: { id: 99, name: 'Someone Else', avatar_url: '', rsi_handle: 'SomeoneElse' } };
            w.blueprints = [...Array.from({ length: NEWER }, (_, i) => blueprintRow(1600 + i, `Kestrel AAA ${String(i).padStart(2, '0')}`, other)),
                ...[1, 2, 3].map((i) => blueprintRow(1700 + i, `Kestrel ZZZ ${i}`))];
        }
        return w;
    }
    const aceIds: Record<'operation' | 'contract' | 'order' | 'blueprint', string[]> = {
        operation: [3, 2, 1].map((i) => uuid(5000 + i)),
        contract: [3, 2, 1].map((i) => uuid(7000 + i)),
        order: [3, 2, 1].map((i) => uuid(6000 + i)),
        blueprint: ['1701', '1702', '1703'],
    };

    for (const kind of ['operation', 'contract', 'order', 'blueprint'] as const) {
        it(`@ finds the ${kind}s that involve the member and only theirs, in SQL before the cut`, async () => {
            h.fake = fakeOf(legWorld(kind));
            const answer = await run('kestrel @KestrelAce', SEARCH_ADAPTERS, 'member', [kind]);
            expect(answer.groups.map((g) => [g.kind, g.state, g.truncated])).toEqual([[kind, 'server', false]]);
            expect(answer.groups[0].hits.map((x) => x.id).sort()).toEqual([...aceIds[kind]].sort());
            // Without the `@`, the newer rows of others fill the group.
            cache.clear();
            const plain = await run('kestrel', SEARCH_ADAPTERS, 'member', [kind]);
            expect(plain.groups[0].hits.some((x) => aceIds[kind].includes(x.id))).toBe(false);
        });
    }

    it('a kind whose row hides the member (a member-owned hull, a case, a listing, a ledger line, Intelligence) is never asked', async () => {
        // Ace owns a loanable hull, is the subject of a case, and is named across the base world.
        h.fake = fakeOf(baseWorld());
        const answer = await run('kestrel @KestrelAce', SEARCH_ADAPTERS, 'officer', null);
        expect(answer.groups.map((g) => g.kind)).toEqual(['request', 'operation', 'contract', 'order', 'blueprint']);
    });

    it('a call that asks no kind declaring `@` reads no roster: the handle is a word, as without the roster', async () => {
        h.fake = fakeOf(baseWorld());
        // A roster read would fail here; a call that asks only the Wiki never makes it.
        (h.fake as unknown as { state: { fail: Record<string, unknown> } }).state.fail.users = { code: '57014', message: 'canceling statement' };
        const wiki = spy('wiki', { subset: 'wiki_search' }, {});
        const answer = await run('type:wiki kestrel @KestrelAce', registry({ wiki: wiki.adapter }), 'member');
        expect(wiki.calls.map((c) => [c.words, c.involves])).toEqual([[['kestrel', 'kestrelace'], null]]);
        expect(answer.groups.map((g) => [g.kind, g.state])).toEqual([['wiki', 'server']]);
    });
});

describe('The restatement names a kind by its plural noun', () => {
    it('"Pages do not show who they involve", never "Wiki do not"; "Ledger lines carry no date"-style for every group', () => {
        const said = (q: string) => { const p = parseSearchQuery(q, { nowMs: NOW, zone: 'UTC' }); if (!p.ok) throw new Error(p.problem); return restateQuery(p.query, 'Kestrel Ace', 2026); };
        expect(said('type:wiki kestrel @KestrelAce')).toBe('Wiki whose record mentions “kestrel”, involving Kestrel Ace. Pages do not show who they involve, so nothing is searched.');
        expect(said('type:ledger kestrel @KestrelAce')).toContain('Ledger lines do not show who they involve, so nothing is searched.');
        expect(said('type:wiki kestrel since:march')).toContain('Pages carry no date, so nothing is searched.');
        // A mass noun takes a countable plural, so the verb agrees.
        expect(said('type:stock medigel since:march')).toContain('Stock items carry no date, so nothing is searched.');
        expect(said('type:stock medigel @KestrelAce')).toContain('Stock items do not show who they involve, so nothing is searched.');
        // A group that holds a kind showing who it involves says nothing of the kind.
        expect(said('type:order kestrel @KestrelAce')).toBe('Standing orders whose record mentions “kestrel”, involving Kestrel Ace.');
    });
});
