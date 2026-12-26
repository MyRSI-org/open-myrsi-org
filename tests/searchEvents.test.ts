import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Search finds an event through the events' own read rule, in SQL before the cut. A member outside the event's unit tree, a
// Client, a member of an allied org and anyone while Operations is off find nothing and learn nothing (each answer
// byte-identical with the withheld events in the world or not); a reader the rule admits finds it, a cancelled one as the
// Cancelled tab lists it; Jump to's re-check by id runs the same rule.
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
import type { SearchAnswer, SearchKind } from '../lib/search/kinds';
import type { User } from '../types';
import { baseWorld, fakeOf, eventRow, VIEWERS, ORG, OTHER, NOW, TERM, AT, uuid, type ViewerName, type World } from './fixtures/searchWorld';

beforeEach(() => { cache.clear(); });

/** A member of the allied org (joint operations both ways do not open our records to its members). */
const ALLY: User = { ...VIEWERS.member, id: 23, organizationId: OTHER, roleId: 102 } as User;

const KINDS: SearchKind[] = ['event', 'member'];

function fakeFor(world: World, features: Record<string, unknown> = {}) {
    const fake = fakeOf(world, features);
    // The allied org's own roles and switches, so its member passes the Client gate by role id and reads its own events.
    const tables = fake.state.tables as Record<string, Array<Record<string, unknown>>>;
    tables.roles.push({ id: 101, name: 'Client', is_system: true, organization_id: OTHER, description: '' }, { id: 102, name: 'Member', is_system: true, organization_id: OTHER, description: '' });
    tables.organizations.push({ id: OTHER, features: {} });
    return fake;
}

async function search(world: World, viewer: ViewerName | User, opts: { org?: string; features?: Record<string, unknown>; kinds?: SearchKind[] } = {}): Promise<SearchAnswer> {
    cache.clear();
    h.fake = fakeFor(world, opts.features);
    const p = parseSearchQuery(TERM);
    if (!p.ok) throw new Error(p.problem);
    const v = typeof viewer === 'string' ? VIEWERS[viewer] : viewer;
    return runSearch({ organizationId: opts.org ?? ORG, viewer: v, query: p.query, kinds: opts.kinds ?? KINDS, ended: false, maps: await liveGateMaps(), nowMs: NOW });
}

async function recheck(world: World, viewer: ViewerName | User, ids: string[], opts: { org?: string; features?: Record<string, unknown> } = {}) {
    cache.clear();
    h.fake = fakeFor(world, opts.features);
    const v = typeof viewer === 'string' ? VIEWERS[viewer] : viewer;
    return runRecheck({ organizationId: opts.org ?? ORG, viewer: v, items: ids.map((id) => ({ kind: 'event' as const, id })), maps: await liveGateMaps(), nowMs: NOW });
}

const eventIds = (a: SearchAnswer): string[] | null => a.groups.find((g) => g.kind === 'event')?.hits.map((x) => x.id) ?? null;

/** A world of events alone (the other kinds' rows hold the word too, so they are left out), the member in `unit`. */
function eventsWorld(events: World['events'], unit: number | null = null): World {
    const w = baseWorld();
    return { ...w, users: w.users.map((u) => (u.id === 10 ? { ...u, unit_id: unit } : u)), events };
}

// Three unit events: 50 (over 51), 51, and 52 apart; one for the whole org.
const UNIT_EVENTS = (): World['events'] => [
    eventRow(uuid(1450), 10, { audience: 'unit', unit_id: 50 }),
    eventRow(uuid(1451), 11, { audience: 'unit', unit_id: 51 }),
    eventRow(uuid(1452), 12, { audience: 'unit', unit_id: 52 }),
    eventRow(uuid(1453), 13),
];

describe('a unit\'s event reaches that unit and the units under it, in SQL before the cut', () => {
    it('a member of 51 (under 50) finds the events of 51 and of 50; never 52\'s', async () => {
        expect(eventIds(await search(eventsWorld(UNIT_EVENTS(), 51), 'member'))).toEqual([uuid(1453), uuid(1451), uuid(1450)]);
    });

    it('a member of 50 finds 50\'s, never the event of 51 below them, and learns nothing of it', async () => {
        const all = await search(eventsWorld(UNIT_EVENTS(), 50), 'member');
        expect(eventIds(all)).toEqual([uuid(1453), uuid(1450)]);
        const without = await search(eventsWorld(UNIT_EVENTS().filter((e) => e.id !== uuid(1451) && e.id !== uuid(1452)), 50), 'member');
        expect(JSON.stringify(all)).toBe(JSON.stringify(without));
    });

    it('a member in no unit finds none of them; the officer (operations:manage) finds every one', async () => {
        expect(eventIds(await search(eventsWorld(UNIT_EVENTS(), null), 'member'))).toEqual([uuid(1453)]);
        expect(eventIds(await search(eventsWorld(UNIT_EVENTS(), null), 'officer'))).toEqual([uuid(1453), uuid(1452), uuid(1451), uuid(1450)]);
    });

    it('Jump to\'s re-check runs the same rule by id: the event below them is absent, as an id that names nothing', async () => {
        const below = await recheck(eventsWorld(UNIT_EVENTS(), 50), 'member', [uuid(1450), uuid(1451)]);
        expect(below).toEqual({ records: [expect.objectContaining({ id: uuid(1450), link: `?view=event-detail&event=${uuid(1450)}` })], failed: [] });
        expect(JSON.stringify(below)).toBe(JSON.stringify(await recheck(eventsWorld(UNIT_EVENTS(), 50), 'member', [uuid(1450), uuid(1499)])));
    });
});

describe('a reader the rule admits finds the event, a cancelled one as the Cancelled tab lists it', () => {
    it('the title, then the place (the ladder rungs), the latest start first in a rung; the row opens the event page and says who it is for', async () => {
        const world = eventsWorld([
            eventRow(uuid(1460), 20, { title: 'Kestrel muster', place_label: 'Port Olisar' }),
            eventRow(uuid(1461), 21, { title: 'Race night', place_label: 'Kestrel Ring', audience: 'allies' }),
            eventRow(uuid(1462), 22, { title: 'Kestrel drill', cancelled_at: AT(23) }),
            eventRow(uuid(1463), 23, { title: 'Quiet night', place_label: 'Everus' }),
        ]);
        const group = (await search(world, 'member')).groups.find((g) => g.kind === 'event');
        expect(group?.state).toBe('server');
        expect(group?.hits.map((x) => [x.id, x.title, x.sub, x.link, x.at, x.status ?? null])).toEqual([
            [uuid(1462), 'Kestrel drill', 'Port Olisar · Everyone in the org', `?view=event-detail&event=${uuid(1462)}`, AT(22), 'Cancelled'],
            [uuid(1460), 'Kestrel muster', 'Port Olisar · Everyone in the org', `?view=event-detail&event=${uuid(1460)}`, AT(20), null],
            [uuid(1461), 'Race night', 'Kestrel Ring · Allies too', `?view=event-detail&event=${uuid(1461)}`, AT(21), null],
        ]);
    });

    it('the author finds their own unit\'s event though they are not in that unit', async () => {
        const world = eventsWorld([eventRow(uuid(1470), 10, { audience: 'unit', unit_id: 52, posted_by: 10, updated_at: AT(10) })]);
        expect(eventIds(await search(world, 'member'))).toEqual([uuid(1470)]);
    });
});

describe('who finds nothing and learns nothing', () => {
    const ours = (): World['events'] => [eventRow(uuid(1401), 40), eventRow(uuid(1406), 46, { audience: 'allies' }), eventRow(uuid(1403), 42, { cancelled_at: AT(43) })];

    it('a Client, by role id, whatever its role holds: no event group, the re-check answers nothing', async () => {
        const answer = await search(eventsWorld(ours()), 'client');
        expect(answer.groups).toEqual([]);
        expect(JSON.stringify(answer)).toBe(JSON.stringify(await search(eventsWorld([]), 'client')));
        expect(await recheck(eventsWorld(ours()), 'client', [uuid(1401), uuid(1406)])).toEqual({ records: [], failed: [] });
    });

    it('a member of an allied org (joint operations both ways): their own events only, never ours, even those for allies', async () => {
        const theirs = eventRow(uuid(1404), 44, { organization_id: OTHER, audience: 'allies' });
        const answer = await search(eventsWorld([...ours(), theirs]), ALLY, { org: OTHER, kinds: ['event'] });
        const group = answer.groups.find((g) => g.kind === 'event');
        expect(group?.state).toBe('server');
        expect(group?.hits.map((x) => x.id)).toEqual([uuid(1404)]);
        expect(JSON.stringify(answer)).toBe(JSON.stringify(await search(eventsWorld([theirs]), ALLY, { org: OTHER, kinds: ['event'] })));
        expect(await recheck(eventsWorld([...ours(), theirs]), ALLY, [uuid(1401), uuid(1406)], { org: OTHER })).toEqual({ records: [], failed: [] });
    });

    it('Operations switched off: the group says OFF with no row and nothing read moves it; the re-check answers nothing', async () => {
        const off = { operations: { enabled: false } };
        const answer = await search(eventsWorld(ours()), 'member', { features: off });
        expect(answer.groups.find((g) => g.kind === 'event')).toEqual({ kind: 'event', state: 'off', hits: [], truncated: false, cap: 20 });
        expect(JSON.stringify(answer)).toBe(JSON.stringify(await search(eventsWorld([]), 'member', { features: off })));
        expect(await recheck(eventsWorld(ours()), 'member', [uuid(1401), uuid(1406)], { features: off })).toEqual({ records: [], failed: [] });
    });

    it('a member without operations:view has no event group at all', async () => {
        expect((await search(eventsWorld(ours()), 'narrow', { kinds: ['event', 'request'] })).groups.map((g) => g.kind)).toEqual(['request']);
    });
});
