import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The operator's catalogue writers on an id another operator removed answer the portal's one 404 (PlatformRefusal,
// RECORD_GONE) with nothing written, never a success; a platform location's edit and delete, a platform ship's edit and
// delete, a Marketplace category's delete (found first, so a missing one nulls no listing). A ship's reference count that
// could not be read refuses the delete in our words. Live rows are written as today. Mutation-proved: each `.select('id')`
// check dropped (its missing case red: 'ok'); the count read's error ignored (the failed-count case red: deleted); the
// category's read dropped (the orphan listing nulled).
// =============================================================================

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
    tables: {} as Record<string, Array<Record<string, unknown>>>,
    fail: null as null | { table: string; verb: string },
    writes: [] as Array<{ table: string; verb: string }>,
}));

vi.mock('../lib/supabaseServer.js', () => {
    const builder = (table: string) => {
        const preds: Array<(r: Row) => boolean> = [];
        let verb: 'select' | 'update' | 'delete' = 'select';
        let patch: Row = {};
        let head = false;
        let returning = false;
        let limit: number | null = null;
        const settle = () => {
            if (h.fail && h.fail.table === table && h.fail.verb === verb) return { data: null, error: { code: '57014', message: 'canceling statement' }, count: null };
            const rows = (h.tables[table] ?? []).filter((r) => preds.every((p) => p(r)));
            if (verb === 'update') { h.writes.push({ table, verb }); rows.forEach((r) => Object.assign(r, patch)); }
            if (verb === 'delete') { h.writes.push({ table, verb }); h.tables[table] = (h.tables[table] ?? []).filter((r) => !rows.includes(r)); }
            if (head) return { data: null, error: null, count: rows.length };
            if (verb !== 'select' && !returning) return { data: null, error: null, count: null };
            const out = rows.map((r) => ({ id: r.id }));
            return { data: limit === null ? out : out.slice(0, limit), error: null, count: null };
        };
        const b: Record<string, unknown> = {
            select: (_c: string, o?: { head?: boolean }) => { if (verb === 'select') head = o?.head === true; else returning = true; return b; },
            update: (p: Row) => { verb = 'update'; patch = { ...p }; return b; },
            delete: () => { verb = 'delete'; return b; },
            eq: (c: string, v: unknown) => { preds.push((r) => !c.includes('.') && r[c] === v); return b; },
            in: (c: string, vs: readonly unknown[]) => { preds.push((r) => vs.includes(r[c])); return b; },
            order: () => b,
            limit: (n: number) => { limit = n; return b; },
            maybeSingle: async () => { const s = settle(); return { data: (s.data as Row[] | null)?.[0] ?? null, error: s.error }; },
            then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(settle()).then(res, rej),
        };
        return b;
    };
    return {
        supabase: { from: (t: string) => builder(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

import { updatePlatformLocation, deletePlatformLocation } from '../lib/db/locations';
import { updatePlatformShip, deletePlatformShip } from '../lib/db/fleet';
import { deleteMarketplaceCategory } from '../lib/db/marketplace';
import { RECORD_GONE_WORDS } from '../lib/db/recordGone';
import { PlatformRefusal } from '../lib/errors';

const MISSING = 987654;

beforeEach(() => {
    h.fail = null;
    h.writes = [];
    h.tables = {
        platform_locations: [{ id: 1, name: 'Stanton', parent_id: null }, { id: 2, name: 'Port Olisar', parent_id: null }],
        quartermaster_locations: [],
        platform_ships: [{ id: 11, name: 'Cutlass' }, { id: 12, name: 'Prospector' }],
        user_ships: [{ id: 101, ship_id: 12 }],
        marketplace_categories: [{ id: 21, name: 'Ships' }],
        marketplace_listings: [{ id: 31, category_id: 21 }, { id: 32, category_id: MISSING }],
    };
});

type Answer = 'ok' | { status: number; words: string; code?: string };
const answer = (p: Promise<unknown>): Promise<Answer> => p.then(() => 'ok' as const, (e: unknown) => ({
    status: e instanceof PlatformRefusal ? e.httpStatus : 500,
    words: (e as Error).message,
    ...(e instanceof PlatformRefusal ? { code: e.clientCode } : {}),
}));
const GONE: Answer = { status: 404, words: RECORD_GONE_WORDS, code: 'RECORD_GONE' };
const snap = () => JSON.stringify(h.tables);

describe('a catalogue row another operator removed: the portal\'s one 404, nothing written', () => {
    it('platform location edit and delete', async () => {
        const before = snap();
        expect(await answer(updatePlatformLocation(MISSING, { notes: 'X' } as never))).toEqual(GONE);
        expect(await answer(deletePlatformLocation(MISSING))).toEqual(GONE);
        expect(snap()).toBe(before);
        expect(await answer(updatePlatformLocation(1, { notes: 'Checked' } as never))).toBe('ok');
        expect(h.tables.platform_locations.find((r) => r.id === 1)!.notes).toBe('Checked');
        expect(await answer(deletePlatformLocation(2))).toBe('ok');
        expect(h.tables.platform_locations.map((r) => r.id)).toEqual([1]);
    });

    it('platform ship edit and delete', async () => {
        const before = snap();
        expect(await answer(updatePlatformShip(MISSING, { name: 'X' }))).toEqual(GONE);
        expect(await answer(deletePlatformShip(MISSING))).toEqual(GONE);
        expect(snap()).toBe(before);
        expect(await answer(updatePlatformShip(11, { name: 'Cutlass Black' }))).toBe('ok');
        expect(h.tables.platform_ships.find((r) => r.id === 11)!.name).toBe('Cutlass Black');
        expect(await answer(deletePlatformShip(11))).toBe('ok');
        expect(h.tables.platform_ships.map((r) => r.id)).toEqual([12]);
        // A ship members still hold is refused in words, as before.
        expect(await answer(deletePlatformShip(12))).toMatchObject({ status: 500, words: expect.stringMatching(/^Cannot delete: 1 user ship/) });
    });

    it('a ship whose reference count could not be read: refused in our words, nothing deleted', async () => {
        h.fail = { table: 'user_ships', verb: 'select' };
        expect(await answer(deletePlatformShip(11))).toEqual({ status: 500, words: "The ships using this entry couldn't be counted. Nothing was deleted." });
        expect(h.tables.platform_ships.map((r) => r.id)).toEqual([11, 12]);
        expect(h.writes).toEqual([]);
    });

    it('Marketplace category delete: a missing one nulls no listing; a live one nulls its listings and goes', async () => {
        const before = snap();
        expect(await answer(deleteMarketplaceCategory(MISSING))).toEqual(GONE);
        expect(snap()).toBe(before);
        expect(h.writes).toEqual([]);
        expect(await answer(deleteMarketplaceCategory(21))).toBe('ok');
        expect(h.tables.marketplace_listings.find((r) => r.id === 31)!.category_id).toBeNull();
        expect(h.tables.marketplace_categories).toEqual([]);
    });
});
