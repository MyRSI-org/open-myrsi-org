import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, rowsWhere } from './fixtures/govClockDb';

// =============================================================================
// reactivateUser fails CLOSED without an org
// =============================================================================
// Un-deleting a member is a write to one tenant's roster. It now refuses before touching the
// database, and always scopes the write to the org it was given.

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/govClockDb').GovDb }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual, supabase: { from: (t: string) => h.db.client.from(t) }, broadcastToOrg: () => Promise.resolve(),
        // getSystemRoles reads through common's own client binding, so it is answered from the same rows here.
        getSystemRoles: async (org: string) => {
            const rows = h.db.tables.roles?.filter((r) => r.organization_id === org && r.is_system === true) ?? [];
            return rows.length >= 4 ? { client: rows[0], member: rows[1], dispatcher: rows[2], admin: rows[3] } : {};
        },
    };
});

const { reactivateUser } = await import('../lib/db/users');

beforeEach(() => {
    h.db = makeGovDb({
        // A return lands on the system Client role, so the org it is asked for has one.
        roles: ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: 1 + i, organization_id: 'org-1', name, is_system: true })),
        users: [
            { id: 7, organization_id: 'org-1', name: 'Old', deleted_at: '2026-01-01T00:00:00.000Z' },
            { id: 8, organization_id: 'org-2', name: 'Elsewhere', deleted_at: '2026-01-01T00:00:00.000Z' },
        ],
    });
});

describe('reactivateUser', () => {
    it('refuses without an org, before any database call', async () => {
        for (const org of [undefined, '']) {
            await expect(reactivateUser(7, { name: 'Back' }, org)).rejects.toThrow(/organizationId is required/);
        }
        expect(h.db.calls).toEqual([]);
        expect(rowsWhere(h.db, 'users', { id: 7 })[0].deleted_at).not.toBeNull();
    });

    it('never un-deletes a member of another org', async () => {
        await expect(reactivateUser(8, { name: 'Back' }, 'org-1')).rejects.toThrow();
        expect(rowsWhere(h.db, 'users', { id: 8 })[0].deleted_at).not.toBeNull();
        const write = h.db.writes('users')[0];
        expect(write.preds).toEqual(expect.arrayContaining([{ op: 'eq', col: 'organization_id', val: 'org-1' }]));
    });
});
