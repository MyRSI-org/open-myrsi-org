/**
 * The org notice's three writes (lib/db/system.ts addAnnouncement / updateAnnouncement / deleteAnnouncement) answer a
 * write the database refused with an error, never a quiet success. Before, each ignored Supabase's `{ error }`: the
 * Broadcasts desk's Take down then said "Notice taken down" with an Undo while the notice stayed up, and Delete said
 * nothing. A refused write also sends no `announcement_update` broadcast (nothing changed). Every write stays scoped to
 * the caller's org (`organization_id`), as tests/deleteOrgScoping.test.ts pins for the missing-org case.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { routeRealtimeSignals } from './helpers/realtimeCapture';

const h = vi.hoisted(() => {
    const failWith = { current: null as null | { code: string; message: string } };
    const filters: Array<{ table: string; col: string; val: unknown }> = [];
    const sends: unknown[] = [];
    const makeBuilder = (table: string) => {
        const b: Record<string, unknown> = {};
        for (const m of ['select', 'order', 'limit', 'insert', 'update', 'delete']) b[m] = () => b;
        b.eq = (col: string, val: unknown) => { filters.push({ table, col, val }); return b; };
        b.single = async () => ({ data: { name: 'Kael Drexler' }, error: null });
        // A write that lands answers the row it matched (`.select('id')`): the writers answer success only for a row of this org.
        b.then = (resolve: (v: unknown) => unknown) => resolve(table === 'announcements' && failWith.current
            ? { data: null, error: failWith.current }
            : { data: table === 'announcements' ? [{ id: 'n1' }] : null, error: null });
        return b;
    };
    const supabaseStub = {
        from: (t: string) => makeBuilder(t),
        channel: () => ({ send: async (m: unknown) => { sends.push(m); return {}; }, httpSend: async (m: unknown) => { sends.push(m); return {}; }, subscribe: () => ({}) }),
    };
    return { failWith, filters, sends, supabaseStub };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

const { addAnnouncement, updateAnnouncement, deleteAnnouncement } = await import('../lib/db/system');

const ORG = 'org-1';
const NOTICE = { id: 'n1', title: 'Storm season', body: 'Fly in pairs.', type: 'Warning', audience: ['Member'], expiryDate: null } as never;

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.sends.push(s.event); });

beforeEach(() => {
    h.failWith.current = null;
    h.filters.length = 0;
    h.sends.length = 0;
});

describe('org notice writes: a refused write is an error', () => {
    it('update, add and delete throw when the database refuses, with a plain message and no schema detail', async () => {
        h.failWith.current = { code: '23514', message: 'new row violates check constraint "announcements_kind_check"' };
        await expect(updateAnnouncement(NOTICE, ORG)).rejects.toThrow(/^Failed to update notice$/);
        await expect(addAnnouncement(NOTICE, 7, ORG)).rejects.toThrow(/^Failed to post notice$/);
        await expect(deleteAnnouncement('n1', ORG)).rejects.toThrow(/^Failed to delete notice$/);
    });

    it('a write that lands resolves, scoped to the caller\'s org', async () => {
        await expect(updateAnnouncement(NOTICE, ORG)).resolves.toBeUndefined();
        await expect(deleteAnnouncement('n1', ORG)).resolves.toBeUndefined();
        const scoped = h.filters.filter((f) => f.table === 'announcements' && f.col === 'organization_id');
        expect(scoped.map((f) => f.val)).toEqual([ORG, ORG]);
    });
});
