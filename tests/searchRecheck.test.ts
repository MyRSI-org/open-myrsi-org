import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The recents' re-check. Recents are ids at rest; on open one `search:global { recheck }` asks which the viewer may still
// open, each kind through its own gates by id. What they may no longer open must be ABSENT and must answer exactly as an id
// that never existed would: the same bytes, no count, no reason. Every scenario asks a readable record beside the withheld
// one, so an answer that dropped everything would not pass.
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
import { runRecheck } from '../lib/db/search/recheck';
import { SEARCH_ADAPTERS, type SearchAdapter, type SearchKindAdapter } from '../lib/db/search/registry';
import { liveGateMaps, searchActions } from '../api/actions/search';
import { searchLimiter } from '../lib/authRateLimit';
import {
    parseRecheck, SEARCH_KINDS, isSearchedKind, SEARCH_RECHECK_COUNT_WORDS, SEARCH_RECHECK_KIND_WORDS, SEARCH_RECHECK_SHAPE_WORDS,
    type SearchKind, type SearchRecheckItem, type SearchedKind,
} from '../lib/search/kinds';
import { baseWorld, fakeOf, VIEWERS, ORG, OTHER, NOW, uuid, reportRow, type ViewerName, type World } from './fixtures/searchWorld';

beforeEach(() => { cache.clear(); searchLimiter._reset(); });

async function recheck(viewer: ViewerName, items: SearchRecheckItem[], world: World = baseWorld(), features: Record<string, unknown> = {},
    adapters?: Readonly<Record<SearchKind, SearchKindAdapter | null>>) {
    cache.clear();
    h.fake = fakeOf(world, features);
    return runRecheck({ organizationId: ORG, viewer: VIEWERS[viewer], items, maps: await liveGateMaps(), nowMs: NOW, ...(adapters ? { adapters } : {}) });
}

/** Per kind: a record the viewer reads, the ones withheld from them (each with why), and an id that names nothing. */
const CASES: Array<{ kind: SearchedKind; viewer: ViewerName; readable: string; withheld: Array<[string, string]>; unknown: string }> = [
    { kind: 'member', viewer: 'member', readable: '20', unknown: '999',
        withheld: [['21', 'departed'], ['22', 'on the Client role'], ['23', "another org's"], ['24', 'deleted']] },
    { kind: 'request', viewer: 'narrow', readable: 'SR-KES001', unknown: 'SR-ZZZ999',
        withheld: [['SR-KES002', "another member's"], ['SR-KES003', "another org's"]] },
    { kind: 'operation', viewer: 'member', readable: uuid(101), unknown: uuid(199),
        withheld: [[uuid(102), 'above clearance'], [uuid(103), 'behind a caveat'], [uuid(104), 'a PIN stub'], [uuid(105), 'a draft'], [uuid(108), "another org's"]] },
    // Jump to's re-check of an event, through the events' read rule by id.
    { kind: 'event', viewer: 'member', readable: uuid(1401), unknown: uuid(1499),
        withheld: [[uuid(1402), "a unit's they are not under"], [uuid(1404), "another org's"], [uuid(1405), 'a patch day only offered']] },
    { kind: 'subject', viewer: 'member', readable: uuid(301), unknown: uuid(399),
        withheld: [[uuid(302), 'above clearance'], [uuid(303), 'behind a caveat'], [uuid(304), "another org's"]] },
    { kind: 'report', viewer: 'member', readable: uuid(201), unknown: uuid(299),
        withheld: [[uuid(202), 'above clearance'], [uuid(203), 'behind a caveat'], [uuid(204), "another org's"]] },
    { kind: 'wiki', viewer: 'member', readable: uuid(401), unknown: uuid(499),
        withheld: [[uuid(402), 'above clearance'], [uuid(403), 'behind a caveat'], [uuid(404), "another org's"]] },
];

describe('a record the viewer may no longer open is absent, byte-identical to an id that names nothing', () => {
    for (const c of CASES) {
        for (const [id, why] of c.withheld) {
            it(`${c.kind}, ${why}`, async () => {
                const unknown = await recheck(c.viewer, [{ kind: c.kind, id: c.readable }, { kind: c.kind, id: c.unknown }]);
                // The readable record is really there: an answer that dropped everything would pass the comparison.
                expect(unknown.records.map((r) => r.id)).toEqual([c.readable]);
                expect(unknown.failed).toEqual([]);
                const withheld = await recheck(c.viewer, [{ kind: c.kind, id: c.readable }, { kind: c.kind, id }]);
                expect(JSON.stringify(withheld)).toBe(JSON.stringify(unknown));
            });
        }
    }

    it('each kind opens its record at the address its search hit carries', async () => {
        const answer = await recheck('officer', CASES.filter((c) => c.viewer !== 'narrow').map((c) => ({ kind: c.kind, id: c.readable })));
        expect(answer.records.map((r) => [r.kind, r.link])).toEqual([
            ['member', '?view=member-record&member=20'],
            ['operation', `?view=operation-detail&operation=${uuid(101)}`],
            ['event', `?view=event-detail&event=${uuid(1401)}`],
            ['subject', `?view=intel&subject=${uuid(301)}`],
            ['report', `?view=intel&subject=${uuid(500 + 30)}&tab=record`],
            ['wiki', `?view=wiki&page=${uuid(401)}`],
        ]);
        // The order asked, each record rebuilt field by field.
        for (const r of answer.records) expect(Object.keys(r).every((k) => ['kind', 'id', 'title', 'sub', 'link', 'status', 'mono', 'classified'].includes(k))).toBe(true);
    });

    it('A wiki page and an operation carry their marking, so the recents judge them by it', async () => {
        const answer = await recheck('officer', [
            { kind: 'operation', id: uuid(101) }, { kind: 'operation', id: uuid(102) }, { kind: 'operation', id: uuid(103) }, { kind: 'operation', id: uuid(104) },
            { kind: 'operation', id: uuid(105) }, { kind: 'wiki', id: uuid(401) }, { kind: 'wiki', id: uuid(402) }, { kind: 'wiki', id: uuid(403) },
        ]);
        // Open; above a clearance; behind a caveat; a PIN operation; a draft.
        expect(answer.records.map((r) => [r.id, r.classified])).toEqual([
            [uuid(101), false], [uuid(102), true], [uuid(103), true], [uuid(104), true], [uuid(105), true],
            [uuid(401), false], [uuid(402), true], [uuid(403), true],
        ]);
    });

    it("another org's subject is absent even when a record here names it", async () => {
        const world = baseWorld();
        world.reports.push(reportRow(uuid(250), 40, { target_id: 'stray', summary: 'on file', subject_id: uuid(304) }));
        expect(await recheck('member', [{ kind: 'subject', id: uuid(301) }, { kind: 'subject', id: uuid(304) }], world))
            .toEqual({ records: [expect.objectContaining({ id: uuid(301) })], failed: [] });
    });

    it("another org's record is absent even to a viewer who reads every one of their own", async () => {
        const world = baseWorld();
        const answer = await recheck('officer', [
            { kind: 'member', id: '23' }, { kind: 'request', id: 'SR-KES003' }, { kind: 'operation', id: uuid(108) },
            { kind: 'subject', id: uuid(304) }, { kind: 'report', id: uuid(204) }, { kind: 'wiki', id: uuid(404) },
        ], world);
        expect(answer).toEqual({ records: [], failed: [] });
        expect(world.users.find((u) => u.id === 23)?.organization_id).toBe(OTHER);
    });

    it('a Client is answered nothing, whatever their role holds: every kind absent, none failed', async () => {
        const items = CASES.map((c) => ({ kind: c.kind, id: c.readable }));
        expect((await recheck('officer', items)).records.length).toBeGreaterThan(0);
        expect(await recheck('client', items)).toEqual({ records: [], failed: [] });
    });

    it('a kind the viewer may not read is absent; a module switched off is absent; neither is said', async () => {
        const items: SearchRecheckItem[] = [{ kind: 'request', id: 'SR-KES001' }, { kind: 'operation', id: uuid(101) }, { kind: 'wiki', id: uuid(401) }];
        expect(await recheck('narrow', items)).toEqual({ records: [expect.objectContaining({ id: 'SR-KES001' })], failed: [] });
        const off = await recheck('member', items, baseWorld(), { operations: { enabled: false }, wiki: { enabled: false } });
        expect(off.records.map((r) => r.kind)).toEqual(['request']);
        expect(off.failed).toEqual([]);
    });

    it('a kind whose check could not run is named failed, and the others stand', async () => {
        const broken: SearchAdapter = { ...SEARCH_ADAPTERS.wiki, recheck: { statements: 1, read: async () => { throw Object.assign(new Error('boom'), { code: '57014' }); } } };
        const answer = await recheck('member', [{ kind: 'member', id: '20' }, { kind: 'wiki', id: uuid(401) }], baseWorld(), {}, { ...SEARCH_ADAPTERS, wiki: broken });
        expect(answer.records.map((r) => r.id)).toEqual(['20']);
        expect(answer.failed).toEqual(['wiki']);
    });

    it('an adapter can never answer more than was asked, or a link that is not a record address', async () => {
        const loose: SearchAdapter = {
            ...SEARCH_ADAPTERS.wiki,
            recheck: { statements: 1, read: async () => [
                { kind: 'wiki', id: uuid(401), title: 'Asked', sub: '', link: `?view=wiki&page=${uuid(401)}`, extra: 'x' } as never,
                { kind: 'wiki', id: uuid(402), title: 'Not asked', sub: '', link: `?view=wiki&page=${uuid(402)}` },
            ] },
        };
        const answer = await recheck('member', [{ kind: 'wiki', id: uuid(401) }], baseWorld(), {}, { ...SEARCH_ADAPTERS, wiki: loose });
        expect(answer).toEqual({ records: [{ kind: 'wiki', id: uuid(401), title: 'Asked', sub: '', link: `?view=wiki&page=${uuid(401)}` }], failed: [] });
        const bad: SearchAdapter = { ...SEARCH_ADAPTERS.wiki, recheck: { statements: 1, read: async () => [{ kind: 'wiki', id: uuid(401), title: 'x', sub: '', link: 'javascript:alert(1)' }] } };
        expect((await recheck('member', [{ kind: 'wiki', id: uuid(401) }], baseWorld(), {}, { ...SEARCH_ADAPTERS, wiki: bad })).records).toEqual([]);
    });
});

describe('the payload is refused in words unless it is one to eight distinct ids of their kind', () => {
    const viewer = VIEWERS.member;
    const call = (payload: Record<string, unknown>) => searchActions['search:global']({ ...payload, user: viewer, userId: viewer.id, organizationId: ORG });
    const nine = Array.from({ length: 9 }, (_, i) => ({ kind: 'member', id: String(i + 1) }));

    it('nine pairs are refused, and eight are not', async () => {
        await expect(call({ recheck: nine })).rejects.toMatchObject({ name: 'BadRequest', message: SEARCH_RECHECK_COUNT_WORDS });
        h.fake = fakeOf(baseWorld());
        await expect(call({ recheck: nine.slice(0, 8) })).resolves.toMatchObject({ failed: [] });
    });

    it('a bad shape is refused in words, each kind by its own id shape', () => {
        for (const bad of [
            [], 'member:20', [null], [['member', '20']], [{ kind: 'member' }], [{ kind: 'member', id: 20 }], [{ kind: 'member', id: '020' }],
            [{ kind: 'member', id: '20', extra: 1 }], [{ kind: 'request', id: 'SR-1' }], [{ kind: 'request', id: uuid(1) }],
            [{ kind: 'operation', id: 'SR-KES001' }], [{ kind: 'subject', id: `${uuid(1)}x` }], [{ kind: 'wiki', id: '../x' }],
            [{ kind: 'ships', id: '1' }], [{ kind: 'member', id: '20' }, { kind: 'member', id: '20' }],
            // `users.id` is int4: past its top is no member's id (the read would fail the whole kind, not answer absent).
            [{ kind: 'member', id: '2147483648' }], [{ kind: 'member', id: '9999999999' }],
        ]) {
            expect(parseRecheck(bad), JSON.stringify(bad)).toEqual({ ok: false, problem: SEARCH_RECHECK_SHAPE_WORDS });
        }
        expect(parseRecheck([{ kind: 'member', id: '2147483647' }])).toEqual({ ok: true, items: [{ kind: 'member', id: '2147483647' }] });
    });

    it('A kind search does not yet read is refused in words of its own', () => {
        // No declared kind is left unread. The refusal stays for a kind declared later.
        expect(SEARCH_KINDS.filter((k) => !isSearchedKind(k))).toEqual([]);
        for (const kind of SEARCH_KINDS.filter((k) => !isSearchedKind(k))) {
            expect(parseRecheck([{ kind, id: '1' }])).toEqual({ ok: false, problem: SEARCH_RECHECK_KIND_WORDS });
        }
        expect(parseRecheck([{ kind: 'case', id: '00000000-0000-4000-8000-000000002101' }])).toEqual({ ok: true, items: [{ kind: 'case', id: '00000000-0000-4000-8000-000000002101' }] });
        expect(parseRecheck([{ kind: 'partner', id: '00000000-0000-4000-8000-000000001601' }])).toEqual({ ok: true, items: [{ kind: 'partner', id: '00000000-0000-4000-8000-000000001601' }] });
    });

    it('a term, kinds or the orders\' switch beside it is refused, and nothing is checked or counted', async () => {
        const spent = vi.spyOn(searchLimiter, 'check');
        for (const extra of [{ q: 'kestrel' }, { kinds: ['member'] }, { ended: false }]) {
            await expect(call({ recheck: [{ kind: 'member', id: '20' }], ...extra })).rejects.toMatchObject({ name: 'BadRequest' });
        }
        for (const bad of [nine, [{ kind: 'hull', id: 'model-x' }], [{ kind: 'member', id: 'x' }]]) {
            await expect(call({ recheck: bad })).rejects.toMatchObject({ name: 'BadRequest' });
        }
        expect(spent).not.toHaveBeenCalled();
        spent.mockRestore();
    });

    it('ids are normalised as their records compare them', () => {
        expect(parseRecheck([{ kind: 'request', id: 'sr-kes001' }, { kind: 'wiki', id: uuid(401).toUpperCase() }]))
            .toEqual({ ok: true, items: [{ kind: 'request', id: 'SR-KES001' }, { kind: 'wiki', id: uuid(401) }] });
    });
});
