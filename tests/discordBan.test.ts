import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Platform Discord-ID ban — db-layer gating
// =============================================================================
// isDiscordIdBanned gates the Discord OAuth callback (api/actions/auth.ts) and a
// read that failed throws: the sign-in is refused as a fault to try again, never
// let through. addBannedDiscordId validates the snowflake before it writes; what
// placing it ends is tests/platformBanList.test.ts. These pin the row.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        touched: {} as Record<string, number>,
        errorOnSelect: false,
        /** Every table a statement was built on, in order. */
        froms: [] as string[],
    };
    type Pred = { col: string; val: unknown };
    const matches = (r: Record<string, unknown>, preds: Pred[]) => preds.every((p) => String(r[p.col]) === String(p.val));

    function makeBuilder(table: string) {
        const preds: Pred[] = [];
        let verb: 'select' | 'insert' | 'delete' | 'update' = 'select';
        let insertRows: Array<Record<string, unknown>> = [];
        let patch: Record<string, unknown> = {};
        state.froms.push(table);

        const settle = (): Array<Record<string, unknown>> => {
            if (verb === 'insert') {
                state.touched[table] = (state.touched[table] || 0) + insertRows.length;
                state.rows[table] = [...(state.rows[table] || []), ...insertRows];
                return insertRows;
            }
            if (verb === 'delete') {
                const before = (state.rows[table] || []).length;
                state.rows[table] = (state.rows[table] || []).filter((r) => !matches(r, preds));
                state.touched[`${table}_del`] = (state.touched[`${table}_del`] || 0) + (before - (state.rows[table] || []).length);
                return [];
            }
            return (state.rows[table] || []).filter((r) => matches(r, preds));
        };

        const builder: any = {
            select: () => builder,
            insert: (rows: any) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            // The sessions a placed ban ends: nobody here holds the account.
            update: (p: Record<string, unknown>) => { verb = 'update'; patch = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ col, val }); return builder; },
            order: () => builder,
            maybeSingle: async () => state.errorOnSelect
                ? { data: null, error: { code: '42P01', message: 'relation does not exist' } }
                : { data: settle()[0] ?? null, error: null },
            then: (resolve: (v: unknown) => unknown) => {
                const rows = state.rows[table] || [];
                // The ban's unique discord_id, and its reason re-written when placed again.
                if (table === 'platform_banned_discord_ids' && verb === 'insert' && insertRows.some((n) => rows.some((r) => r.discord_id === n.discord_id))) {
                    return resolve({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } });
                }
                if (table === 'platform_banned_discord_ids' && verb === 'update') {
                    for (const r of rows.filter((x) => matches(x, preds))) Object.assign(r, patch);
                    return resolve({ data: null, error: null });
                }
                return resolve({ data: settle(), error: null });
            },
        };
        return builder;
    }

    return { state, supabaseStub: { from: (t: string) => makeBuilder(t) } };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
}));

import { isDiscordIdBanned, addBannedDiscordId, removeBannedDiscordId } from '../lib/db/system';

const TABLE = 'platform_banned_discord_ids';
const SNOWFLAKE = '123456789012345678';

beforeEach(() => {
    h.state.rows = {};
    h.state.touched = {};
    h.state.errorOnSelect = false;
    h.state.froms = [];
});

describe('isDiscordIdBanned', () => {
    it('returns true when the id is on the ban list', async () => {
        h.state.rows[TABLE] = [{ id: 1, discord_id: SNOWFLAKE }];
        expect(await isDiscordIdBanned(SNOWFLAKE)).toBe(true);
    });

    it('returns false when the id is not banned', async () => {
        h.state.rows[TABLE] = [{ id: 1, discord_id: '999' }];
        expect(await isDiscordIdBanned(SNOWFLAKE)).toBe(false);
    });

    it('returns false for an empty id (no query)', async () => {
        expect(await isDiscordIdBanned('')).toBe(false);
    });

    it('a read that failed throws: it is never "not banned"', async () => {
        h.state.errorOnSelect = true;
        await expect(isDiscordIdBanned(SNOWFLAKE)).rejects.toThrow();
    });
});

describe('addBannedDiscordId', () => {
    it('rejects a non-snowflake id (no write)', async () => {
        await expect(addBannedDiscordId('not-a-number')).rejects.toThrow(/valid Discord id/i);
        expect(h.state.touched[TABLE] || 0).toBe(0);
    });

    it('a number that is no Discord id (6 digits, 22 digits) is refused, nothing written', async () => {
        for (const id of ['123456', '1234567890123456789012']) {
            await expect(addBannedDiscordId(id, 'x', 'admin-uid')).rejects.toThrow(/valid Discord id/i);
        }
        expect(h.state.touched[TABLE] || 0).toBe(0);
        expect(h.state.froms).toEqual([]);
    });

    // A snowflake never starts with 0, so a zero-padded number is no Discord id and a ban on it bans nobody.
    it('a zero-padded number is refused, nothing written', async () => {
        for (const id of ['00000000000000001', '0123456789012345678', ' 0123456789012345678 ']) {
            await expect(addBannedDiscordId(id, 'x', 'admin-uid')).rejects.toThrow(/valid Discord id/i);
        }
        expect(h.state.touched[TABLE] || 0).toBe(0);
        expect(h.state.froms).toEqual([]);
    });

    it('placed again with a new reason: the row carries the new reason and who placed it, and its sessions are ended again', async () => {
        await addBannedDiscordId(SNOWFLAKE, 'ban evasion', 'admin-uid');
        const endedFirst = h.state.froms.filter((t) => t === 'users').length;
        expect(endedFirst).toBeGreaterThan(0);
        await addBannedDiscordId(SNOWFLAKE, 'alt account', 'admin-2');
        expect(h.state.rows[TABLE]).toHaveLength(1);
        expect(h.state.rows[TABLE][0]).toMatchObject({ discord_id: SNOWFLAKE, reason: 'alt account', created_by: 'admin-2' });
        expect(h.state.froms.filter((t) => t === 'users').length).toBe(endedFirst * 2);
    });

    it('inserts a valid snowflake', async () => {
        await addBannedDiscordId(SNOWFLAKE, 'ban evasion', 'admin-uid');
        expect(h.state.touched[TABLE]).toBe(1);
        expect((h.state.rows[TABLE] || [])[0]).toMatchObject({ discord_id: SNOWFLAKE, reason: 'ban evasion', created_by: 'admin-uid' });
    });
});

describe('removeBannedDiscordId', () => {
    it('deletes the ban row by id', async () => {
        h.state.rows[TABLE] = [{ id: 5, discord_id: SNOWFLAKE }];
        await removeBannedDiscordId(5);
        expect((h.state.rows[TABLE] || []).length).toBe(0);
    });
});
