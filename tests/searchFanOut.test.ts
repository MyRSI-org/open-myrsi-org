import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Each kind answers alone. An adapter that throws or is late reads `failed` and the others stand; a switch that cannot be
// read is `failed`, never `off` and never an empty group; `off` is only for a kind the viewer would otherwise read; a
// kind without its permission is absent (no chip, no state).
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
import { _resetSearchSlots, acquireSlots, searchSlotsInUse } from '../lib/db/search/limits';
import { liveGateMaps } from '../api/actions/search';
import { parseSearchQuery } from '../lib/search/parseQuery';
import { SEARCH_KINDS, type SearchedKind, type SearchHit, type SearchKind } from '../lib/search/kinds';
import type { SearchAdapter, SearchKindAdapter, SearchKindRead, SearchPart, SearchPartsAdapter } from '../lib/db/search/registry';
import { runRecheck } from '../lib/db/search/recheck';
import type { SearchMirror } from '../lib/db/search/gates';
import { baseWorld, fakeOf, VIEWERS, ORG, NOW, TERM } from './fixtures/searchWorld';
import { timeBudget } from './helpers/timeBudget';

beforeEach(() => { cache.clear(); _resetSearchSlots(); });

const hit = (kind: SearchKind, id: string): SearchHit => ({ id, kind, title: `kestrel ${id}`, sub: '', at: null, link: `?view=intel&subject=${id}`, rung: 2, why: 'Name starts with', mine: false });

function adapter(kind: SearchKind, mirrors: SearchMirror, read: () => Promise<SearchKindRead>): SearchAdapter {
    return { kind, mirrors, dated: false, involves: false, statements: 1, matches: ['x'], read, recheck: { statements: 1, read: async () => [] } };
}

const registry = (entries: Partial<Record<SearchKind, SearchAdapter>>): Record<SearchKind, SearchKindAdapter | null> =>
    Object.fromEntries(SEARCH_KINDS.map((k) => [k, entries[k] ?? null])) as Record<SearchKind, SearchKindAdapter | null>;

const ok = (kind: SearchKind, id: string) => async (): Promise<SearchKindRead> => ({ rows: [hit(kind, id)], more: false, state: 'server' });

async function run(adapters: Record<SearchKind, SearchKindAdapter | null>, viewer = VIEWERS.member, deadlineMs = timeBudget(400)) {
    const p = parseSearchQuery(TERM);
    if (!p.ok) throw new Error(p.problem);
    return runSearch({ organizationId: ORG, viewer, query: p.query, kinds: null, ended: false, maps: await liveGateMaps(), nowMs: NOW, adapters, deadlineMs });
}

describe('a kind that fails or is late never holds another', () => {
    it('an adapter that throws reads failed, with no hit and no word of the error; the rest stand', async () => {
        h.fake = fakeOf(baseWorld());
        const answer = await run(registry({
            member: adapter('member', { permission: 'user:view:roster' }, ok('member', 'a')),
            operation: adapter('operation', { subset: 'operations' }, async () => { throw new Error(`relation "${TERM}" broke`); }),
            wiki: adapter('wiki', { subset: 'wiki_search' }, ok('wiki', 'b')),
        }));
        expect(answer.groups.map((g) => [g.kind, g.state, g.hits.length])).toEqual([['member', 'server', 1], ['operation', 'failed', 0], ['wiki', 'server', 1]]);
        expect(JSON.stringify(answer)).not.toContain('broke');
    });

    it('a late adapter reads failed at its deadline, the rest answer, and its late answer is dropped', async () => {
        h.fake = fakeOf(baseWorld());
        let settle: (v: SearchKindRead) => void = () => undefined;
        const late = new Promise<SearchKindRead>((resolve) => { settle = resolve; });
        const answer = await run(registry({
            member: adapter('member', { permission: 'user:view:roster' }, ok('member', 'a')),
            request: adapter('request', { subset: 'requests' }, () => late),
        }), VIEWERS.member, timeBudget(60));
        expect(answer.groups.map((g) => [g.kind, g.state])).toEqual([['member', 'server'], ['request', 'failed']]);
        // Still held: the slot is released when the read settles, never at the deadline.
        expect(searchSlotsInUse().process).toBe(1);
        settle({ rows: [hit('request', 'late')], more: false, state: 'server' });
        await new Promise((r) => setTimeout(r, 0));
        expect(searchSlotsInUse().process).toBe(0);
    });
});

describe('no slot inside the deadline is a group that did not answer', () => {
    it('with the org\'s slots held by reads still running, a kind reads failed and is never started', async () => {
        h.fake = fakeOf(baseWorld());
        const held = await acquireSlots(ORG, 2, 0);
        const read = vi.fn(ok('member', 'a'));
        const answer = await run(registry({ member: adapter('member', { permission: 'user:view:roster' }, read) }), VIEWERS.member, timeBudget(60));
        expect(answer.groups.map((g) => [g.kind, g.state, g.hits.length])).toEqual([['member', 'failed', 0]]);
        expect(read).not.toHaveBeenCalled();
        held?.();
    });
});

describe('the gate order: absent, off, failed', () => {
    it('a switch that could not be read is failed (fail closed), never off and never an empty group', async () => {
        h.fake = fakeOf(baseWorld());
        (h.fake as unknown as { state: { fail: Record<string, unknown> } }).state.fail.organizations = { code: '57014', message: 'canceling statement' };
        const read = vi.fn(ok('operation', 'x'));
        const answer = await run(registry({
            member: adapter('member', { permission: 'user:view:roster' }, ok('member', 'a')),
            operation: adapter('operation', { subset: 'operations' }, read),
        }));
        expect(answer.groups.map((g) => [g.kind, g.state])).toEqual([['member', 'server'], ['operation', 'failed']]);
        expect(read).not.toHaveBeenCalled();
    });

    it('off only for a kind the viewer would read: a switched-off module the viewer holds no permission for is absent', async () => {
        h.fake = fakeOf(baseWorld(), { operations: { enabled: false } });
        const read = vi.fn(ok('operation', 'x'));
        const reg = registry({ request: adapter('request', { subset: 'requests' }, ok('request', 'r')), operation: adapter('operation', { subset: 'operations' }, read) });
        const member = await run(reg, VIEWERS.member);
        expect(member.groups.map((g) => [g.kind, g.state, g.hits.length])).toEqual([['request', 'server', 1], ['operation', 'off', 0]]);
        cache.clear();
        const narrow = await run(reg, VIEWERS.narrow);
        expect(narrow.groups.map((g) => g.kind)).toEqual(['request']);
        expect(read).not.toHaveBeenCalled();
    });

    it('a kind without its permission is absent and never read; an unmapped mirrored action fails closed', async () => {
        h.fake = fakeOf(baseWorld());
        const roster = vi.fn(ok('member', 'a'));
        const unmapped = vi.fn(ok('report', 'b'));
        const answer = await run(registry({
            member: adapter('member', { permission: 'user:view:roster' }, roster),
            report: adapter('report', { action: 'intel:no_such_action' }, unmapped),
        }), VIEWERS.narrow);
        expect(answer.groups).toEqual([]);
        expect(roster).not.toHaveBeenCalled();
        expect(unmapped).not.toHaveBeenCalled();
    });
});

// A kind may read through two mirrors (two stores, or a read and its "else self"), each part gated on its own from the
// maps, in its own slots and deadline. `stock` and `case` are registered so; these hold the shell with synthetic parts.
describe('A two-mirror kind', () => {
    const rows = (id: string) => async (): Promise<SearchKindRead> => ({ rows: [hit('stock', id)], more: false, state: 'server' });
    const part = (key: string, mirrors: SearchMirror, read: () => Promise<SearchKindRead>, extra: Partial<SearchPart> = {}): SearchPart =>
        ({ key, mirrors, statements: 1, read, recheck: { statements: 1, read: async () => [] }, ...extra });
    const two = (a: SearchPart, b: SearchPart): SearchPartsAdapter => ({ kind: 'stock', parts: [a, b], dated: false, involves: false, matches: ['x'] });
    const reg = (a: SearchPart, b: SearchPart) => ({ ...registry({}), stock: two(a, b) });
    const groupOf = async (r: Record<SearchKind, SearchKindAdapter | null>, viewer = VIEWERS.member, deadlineMs = timeBudget(400)) =>
        (await run(r, viewer, deadlineMs)).groups.map((g) => [g.state, g.hits.map((x) => x.id).sort(), g.truncated]);

    it('each part on its own gate: a viewer who holds one part reads that part only, the other never read', async () => {
        h.fake = fakeOf(baseWorld());
        const other = vi.fn(rows('b'));
        expect(await groupOf(reg(part('a', { subset: 'operations' }, rows('a')), part('b', { permission: 'fleet:manage' }, other)))).toEqual([['server', ['a'], false]]);
        expect(other).not.toHaveBeenCalled();
        // Both held: both parts' rows, ranked as one group.
        expect(await groupOf(reg(part('a', { subset: 'operations' }, rows('a')), part('b', { subset: 'wiki_search' }, rows('b'))))).toEqual([['server', ['a', 'b'], false]]);
        // Neither held: absent, nothing read.
        const first = vi.fn(rows('a'));
        expect(await groupOf(reg(part('a', { subset: 'operations' }, first), part('b', { permission: 'fleet:manage' }, other)), VIEWERS.narrow)).toEqual([]);
        expect(first).not.toHaveBeenCalled();
    });

    it('a part switched off is left out with no word; both off is off; neither part held while off is absent', async () => {
        h.fake = fakeOf(baseWorld(), { operations: { enabled: false } });
        const off = vi.fn(rows('a'));
        expect(await groupOf(reg(part('a', { subset: 'operations' }, off), part('b', { subset: 'wiki_search' }, rows('b'))))).toEqual([['server', ['b'], false]]);
        expect(off).not.toHaveBeenCalled();
        cache.clear();
        h.fake = fakeOf(baseWorld(), { operations: { enabled: false }, wiki: { enabled: false } });
        expect(await groupOf(reg(part('a', { subset: 'operations' }, off), part('b', { subset: 'wiki_search' }, rows('b'))))).toEqual([['off', [], false]]);
        expect(await groupOf(reg(part('a', { subset: 'operations' }, off), part('b', { subset: 'wiki_search' }, rows('b'))), VIEWERS.narrow)).toEqual([]);
    });

    it("a part that fails or is late reads failed for the group while the other part's rows stand; both failing is failed and empty", async () => {
        h.fake = fakeOf(baseWorld());
        const broken = async (): Promise<SearchKindRead> => { throw Object.assign(new Error(`relation "${TERM}" broke`), { code: '57014' }); };
        const answer = await run(reg(part('a', { subset: 'operations' }, rows('a')), part('b', { subset: 'wiki_search' }, broken)));
        expect(answer.groups.map((g) => [g.state, g.hits.map((x) => x.id)])).toEqual([['failed', ['a']]]);
        expect(JSON.stringify(answer)).not.toContain('broke');
        const late = () => new Promise<SearchKindRead>(() => undefined);
        expect(await groupOf(reg(part('a', { subset: 'operations' }, late), part('b', { subset: 'wiki_search' }, rows('b'))), VIEWERS.member, timeBudget(60))).toEqual([['failed', ['b'], false]]);
        _resetSearchSlots();
        expect(await groupOf(reg(part('a', { subset: 'operations' }, broken), part('b', { subset: 'wiki_search' }, broken)))).toEqual([['failed', [], false]]);
    });

    it("a part whose switch could not be read is failed for the group (fail closed, never read) while the other part's rows stand", async () => {
        h.fake = fakeOf(baseWorld());
        (h.fake as unknown as { state: { fail: Record<string, unknown> } }).state.fail.organizations = { code: '57014', message: 'canceling statement' };
        const switched = vi.fn(rows('a'));
        expect(await groupOf(reg(part('a', { subset: 'operations' }, switched), part('b', { permission: 'operations:view' }, rows('b'))))).toEqual([['failed', ['b'], false]]);
        expect(switched).not.toHaveBeenCalled();
    });

    it('a further row one part proves is truncated; a recent part makes the group recent', async () => {
        h.fake = fakeOf(baseWorld());
        const more = async (): Promise<SearchKindRead> => ({ rows: [hit('stock', 'm')], more: true, state: 'server' });
        const recent = async (): Promise<SearchKindRead> => ({ rows: [hit('stock', 'r')], more: false, state: 'recent' });
        expect(await groupOf(reg(part('a', { subset: 'operations' }, more), part('b', { subset: 'wiki_search' }, recent)))).toEqual([['recent', ['m', 'r'], true]]);
    });

    it('an "else" part is read only when the viewer holds no earlier part, never beside one they hold (even switched off)', async () => {
        h.fake = fakeOf(baseWorld());
        const self = vi.fn(rows('self'));
        const elseSelf = part('self', { permission: 'user:manage:self' }, self, { otherwise: true });
        expect(await groupOf(reg(part('board', { subset: 'operations' }, rows('board')), elseSelf))).toEqual([['server', ['board'], false]]);
        expect(self).not.toHaveBeenCalled();
        expect(await groupOf(reg(part('board', { subset: 'operations' }, rows('board')), elseSelf), VIEWERS.narrow)).toEqual([['server', ['self'], false]]);
        expect(self).toHaveBeenCalledTimes(1);
        cache.clear();
        h.fake = fakeOf(baseWorld(), { operations: { enabled: false } });
        expect(await groupOf(reg(part('board', { subset: 'operations' }, rows('board')), elseSelf))).toEqual([['off', [], false]]);
        expect(self).toHaveBeenCalledTimes(1);
    });

    it('the re-check: each part by its own gate; a part that fails names the kind failed, so the device keeps its ids', async () => {
        h.fake = fakeOf(baseWorld());
        const rec = (id: string) => ({ statements: 1, read: async () => [{ kind: 'stock' as const, id, title: id, sub: '', link: '?view=warehouse' }] });
        const items = [{ kind: 'stock' as SearchedKind, id: 'wh-1' }, { kind: 'stock' as SearchedKind, id: 'kit-2' }];
        const go = async (a: SearchPart, b: SearchPart) => runRecheck({
            organizationId: ORG, viewer: VIEWERS.member, items, maps: await liveGateMaps(), nowMs: NOW, adapters: reg(a, b), deadlineMs: timeBudget(400),
        });
        const both = await go(part('a', { subset: 'operations' }, rows('a'), { recheck: rec('wh-1') }), part('b', { subset: 'wiki_search' }, rows('b'), { recheck: rec('kit-2') }));
        expect(both).toEqual({ records: [{ kind: 'stock', id: 'wh-1', title: 'wh-1', sub: '', link: '?view=warehouse' }, { kind: 'stock', id: 'kit-2', title: 'kit-2', sub: '', link: '?view=warehouse' }], failed: [] });
        const one = await go(part('a', { subset: 'operations' }, rows('a'), { recheck: rec('wh-1') }), part('b', { permission: 'fleet:manage' }, rows('b'), { recheck: rec('kit-2') }));
        expect(one.records.map((r) => r.id)).toEqual(['wh-1']);
        const broken = { statements: 1, read: async () => { throw Object.assign(new Error('x'), { code: '57014' }); } };
        const failing = await go(part('a', { subset: 'operations' }, rows('a'), { recheck: rec('wh-1') }), part('b', { subset: 'wiki_search' }, rows('b'), { recheck: broken }));
        expect(failing).toEqual({ records: [], failed: ['stock'] });
    });
});
