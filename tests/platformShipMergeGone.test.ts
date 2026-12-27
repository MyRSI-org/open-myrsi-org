import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The operator's ship merge and the ship and location writes say a gone row is gone.
//   - A merge naming a ship merged or deleted in another tab is the portal's one 404 before anything moves, never { merged: true }.
//   - A ship merged into itself is refused in words; a seat move that failed stops the merge before the delete.
//   - An id that is no integer, on the ship and location writes, is the one 404 with no query (Postgres would refuse it: 22P02).
// tests/fixtures/wikiWorld.ts evaluates the writes and their RETURNING.
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    froms: 0,
    failSeats: false,
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => {
            const client = clientOf(h.world) as unknown as Record<string | symbol, unknown>;
            if (k !== 'from') return client[k];
            return (table: string) => {
                h.froms += 1;
                if (table === 'operation_participants' && h.failSeats) {
                    const stub: Record<string, unknown> = {};
                    stub.update = () => stub;
                    stub.eq = () => stub;
                    stub.then = (f: (v: unknown) => unknown) => f({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } });
                    return stub;
                }
                return (client.from as (t: string) => unknown)(table);
            };
        },
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { mergePlatformShips, updatePlatformShip, deletePlatformShip } from '../lib/db/fleet';
import { updatePlatformLocation, deletePlatformLocation } from '../lib/db/locations';
import { RECORD_GONE_WORDS } from '../lib/db/recordGone';
import { PlatformRefusal } from '../lib/errors';

const KEEP = 11;
const DUP = 12;

beforeEach(() => {
    h.world = makeWorld({
        platform_ships: [{ id: KEEP, name: 'Cutlass Black' }, { id: DUP, name: 'Cutlass  Black' }],
        user_ships: [{ id: 1, ship_id: DUP }, { id: 2, ship_id: KEEP }],
        operation_participants: [{ id: 'p1', ship_id: DUP }],
        platform_locations: [{ id: 5, name: 'Lorville', parent_id: null }],
        quartermaster_locations: [],
    } as Record<string, Row[]>);
    h.froms = 0;
    h.failSeats = false;
});

const outcome = (p: Promise<unknown>) => p.then((v) => ({ ok: v }), (e: unknown) => ({
    status: e instanceof PlatformRefusal ? e.httpStatus : 500,
    words: (e as Error).message,
}));
const GONE = { status: 404, words: RECORD_GONE_WORDS };
const shipsOf = (table: string) => (h.world.tables[table] ?? []).map((r) => r.ship_id);

describe('the ship merge', () => {
    it('a live pair: merged, the hulls and seats moved, the duplicate gone', async () => {
        expect(await outcome(mergePlatformShips(KEEP, DUP))).toEqual({ ok: { merged: true } });
        expect(shipsOf('user_ships')).toEqual([KEEP, KEEP]);
        expect(shipsOf('operation_participants')).toEqual([KEEP]);
        expect(h.world.tables.platform_ships!.map((r) => r.id)).toEqual([KEEP]);
    });

    it('the duplicate already merged or deleted in another tab: the one 404, nothing reassigned', async () => {
        h.world.tables.platform_ships = h.world.tables.platform_ships!.filter((r) => r.id !== DUP);
        expect(await outcome(mergePlatformShips(KEEP, DUP))).toEqual(GONE);
        expect(shipsOf('user_ships')).toEqual([DUP, KEEP]);
        expect(shipsOf('operation_participants')).toEqual([DUP]);
    });

    it('the ship to keep gone: the one 404, nothing moved or deleted', async () => {
        h.world.tables.platform_ships = h.world.tables.platform_ships!.filter((r) => r.id !== KEEP);
        expect(await outcome(mergePlatformShips(KEEP, DUP))).toEqual(GONE);
        expect(shipsOf('user_ships')).toEqual([DUP, KEEP]);
        expect(h.world.tables.platform_ships!.map((r) => r.id)).toEqual([DUP]);
    });

    it('a ship merged into itself: refused in words, nothing read or written', async () => {
        expect(await outcome(mergePlatformShips(KEEP, KEEP))).toEqual({ status: 400, words: "A ship can't be merged into itself. Select another ship to keep." });
        expect(h.froms).toBe(0);
    });

    it('the seat move failing: an error in our words, the duplicate kept', async () => {
        h.failSeats = true;
        const answer = await outcome(mergePlatformShips(KEEP, DUP));
        expect(answer).toEqual({ status: 500, words: 'Failed to reassign operation seats during merge. The duplicate was kept.' });
        expect(h.world.tables.platform_ships!.map((r) => r.id)).toEqual([KEEP, DUP]);
    });
});

describe('an id that is no integer', () => {
    const writes: Array<[string, (id: never) => Promise<unknown>]> = [
        ['updatePlatformShip', (id) => updatePlatformShip(id, { name: 'Renamed' })],
        ['deletePlatformShip', (id) => deletePlatformShip(id)],
        ['mergePlatformShips (keep)', (id) => mergePlatformShips(id, DUP)],
        ['mergePlatformShips (delete)', (id) => mergePlatformShips(KEEP, id)],
        ['updatePlatformLocation', (id) => updatePlatformLocation(id, { name: 'Renamed' } as never)],
        ['deletePlatformLocation', (id) => deletePlatformLocation(id)],
    ];
    for (const [name, run] of writes) {
        it(`${name} with "abc" (and NaN): the one 404, no query`, async () => {
            expect(await outcome(run('abc' as never))).toEqual(GONE);
            expect(await outcome(run(Number('abc') as never))).toEqual(GONE);
            expect(h.froms).toBe(0);
        });
    }
});
