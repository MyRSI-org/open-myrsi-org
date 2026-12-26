import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeRowStore, systemRoleRows, type RowStore } from './fixtures/upliftRowStore';

// =============================================================================
// A returning account comes back as a Client with NOTHING restored
// =============================================================================
// reactivateUser is the login's un-delete (api/actions/auth.ts, after the identity resolves and before the ban gate). Now
// the same row returns on the system Client ROLE ID with no rank, unit or clearance, every open holding closed as
// history, no duty and no voice room; only the name and picture are refreshed. A Client role that cannot be placed fails
// closed, before anything is written.

const h = vi.hoisted(() => ({ store: null as unknown as { client: { from: (t: string) => unknown } } }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.store.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

const { reactivateUser } = await import('../lib/db/users');

const ORG = 'org-return';
const RETURNER = {
    id: 7, organization_id: ORG, name: 'Former member 3', avatar_url: 'https://cdn.discordapp.com/embed/avatars/0.png',
    deleted_at: '2026-09-01T00:00:00.000Z', role_id: 44, rank_id: 5, unit_id: 6, clearance_level_id: 9,
    clearance_reviewed_at: '2026-08-01T00:00:00.000Z', is_duty: true, voice_channel_name: 'room-1', reputation: 61,
    former_member_no: 3, discord_id: '123456789012345',
};
let store: RowStore;
const rowOf = (table: string, id: unknown) => store.tables[table].find((r) => r.id === id)!;

beforeEach(() => {
    store = makeRowStore({
        roles: systemRoleRows(ORG, 41),
        users: [{ ...RETURNER }],
        user_hr_position_history: [
            { id: 1, organization_id: ORG, user_id: 7, position_id: 11, ended_at: null, end_reason: null },
            { id: 2, organization_id: ORG, user_id: 7, position_id: 12, ended_at: '2026-02-01T00:00:00.000Z', end_reason: 'moved' },
        ],
    });
    h.store = store as unknown as typeof h.store;
});

describe('reactivateAsClient', () => {
    it('the same row returns on the Client role, with no rank, unit, clearance, duty or voice room', async () => {
        await reactivateUser(7, { name: 'Nova', avatar_url: 'https://cdn.discordapp.com/avatars/123456789012345/a.png' }, ORG);
        expect(rowOf('users', 7)).toMatchObject({
            deleted_at: null, role_id: 41, rank_id: null, unit_id: null, clearance_level_id: null, clearance_reviewed_at: null,
            is_duty: false, voice_channel_name: null, name: 'Nova', avatar_url: 'https://cdn.discordapp.com/avatars/123456789012345/a.png',
        });
        // What follows the identity stays: the reputation, the number, the Discord id.
        expect(rowOf('users', 7)).toMatchObject({ reputation: 61, former_member_no: 3, discord_id: '123456789012345' });
    });

    it('every open position holding is closed as history (never deleted); a closed one is untouched', async () => {
        await reactivateUser(7, { name: 'Nova' }, ORG);
        expect(rowOf('user_hr_position_history', 1).ended_at).not.toBeNull();
        expect(rowOf('user_hr_position_history', 1).end_reason).toBe('departed');
        expect(rowOf('user_hr_position_history', 2)).toMatchObject({ ended_at: '2026-02-01T00:00:00.000Z', end_reason: 'moved' });
        expect(store.tables.user_hr_position_history).toHaveLength(2);
    });

    it('a wider updates blob still restores nothing: only the name and picture are taken from it', async () => {
        await reactivateUser(7, { name: 'Nova', role_id: 44, rank_id: 5, unit_id: 6, clearance_level_id: 9 } as never, ORG);
        expect(rowOf('users', 7)).toMatchObject({ role_id: 41, rank_id: null, unit_id: null, clearance_level_id: null });
    });

    it('with no Client role to place, it fails closed: the account stays deleted, its holdings open, nothing written', async () => {
        store = makeRowStore({
            roles: [],
            users: [{ ...RETURNER, organization_id: 'org-roleless' }],
            user_hr_position_history: [{ id: 1, organization_id: 'org-roleless', user_id: 7, position_id: 11, ended_at: null, end_reason: null }],
        });
        h.store = store as unknown as typeof h.store;
        await expect(reactivateUser(7, { name: 'Nova' }, 'org-roleless')).rejects.toThrow(/try again/i);
        expect(rowOf('users', 7)).toMatchObject({ deleted_at: RETURNER.deleted_at, role_id: 44 });
        expect(rowOf('user_hr_position_history', 1).ended_at).toBeNull();
        expect(store.writes()).toEqual([]);
    });
});
