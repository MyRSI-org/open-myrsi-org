import { describe, it, expect, vi, beforeEach } from 'vitest';

// Your details saves one key at a time, so the REAL action over the REAL writer must write that key and no other. A literal {
// timezone, dateFormat } handed the writer both as own keys, and it cleared the one that was not sent.

const writes = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, ids: [] as unknown[] }));
vi.mock('../lib/supabaseServer.js', () => ({
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
    supabase: {
        from: () => ({
            update: (u: Record<string, unknown>) => {
                writes.rows.push(u);
                return { eq: async (_c: string, id: unknown) => { writes.ids.push(id); return { error: null }; } };
            },
        }),
    },
}));
const { userActions } = await import('../api/actions/user') as unknown as { userActions: Record<string, (p: unknown) => Promise<unknown>> };
const save = (p: Record<string, unknown>) => userActions['user:update_preferences']!({ userId: 5, organizationId: 'org-1', ...p });

beforeEach(() => { writes.rows = []; writes.ids = []; });

describe('user:update_preferences writes the keys it was sent', () => {
    it.each([
        ['the zone alone', { timezone: 'Europe/London' }, { timezone: 'Europe/London' }],
        ['the format alone', { dateFormat: 'iso_24h' }, { date_format: 'iso_24h' }],
        ['both', { timezone: 'Asia/Tokyo', dateFormat: 'us_12h' }, { timezone: 'Asia/Tokyo', date_format: 'us_12h' }],
        ['the zone cleared', { timezone: null }, { timezone: null }],
        ['the format cleared', { dateFormat: null }, { date_format: null }],
    ])('%s', async (_name, sent, written) => {
        await save(sent);
        expect(writes.rows).toEqual([written]);
        expect(writes.ids).toEqual([5]);
    });

    it('neither: nothing is written; a key this action does not own is never written', async () => {
        await save({});
        await save({ rsiHandle: 'x', role_id: 1 });
        expect(writes.rows).toEqual([]);
    });

    it('an unknown zone or format is refused and writes nothing', async () => {
        await expect(save({ timezone: 'Mars/Olympus_Mons' })).rejects.toThrow('Invalid timezone');
        await expect(save({ dateFormat: 'roman' })).rejects.toThrow('Invalid date format');
        expect(writes.rows).toEqual([]);
    });
});
