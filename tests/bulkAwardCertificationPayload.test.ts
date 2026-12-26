import { describe, it, expect, beforeEach, vi } from 'vitest';

// A bulk certification award names the members it awarded on its user_update, so their open records re-read
// (a certification is not on the lite roster row). A member outside the org is never named. Executed over
// the constraint-true row store.

import type { Store } from './fixtures/personnelStore';

const h = vi.hoisted(() => ({ store: null as unknown as Store }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeStore } = await import('./fixtures/personnelStore');
    h.store = makeStore();
    return {
        supabase: h.store.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/pushTransport.js', () => ({
    deliverPush: vi.fn(async () => undefined),
    loadRecipientProfiles: vi.fn(async () => new Map()),
}));

import { systemRoles } from './fixtures/personnelStore';
import { cache } from '../lib/cache';
import { bulkAwardCertification } from '../lib/db/system';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const OFFICER = 20;

beforeEach(() => {
    h.store.reset({
        roles: [...systemRoles(ORG, 1), ...systemRoles(OTHER, 11)],
        users: [
            { id: 10, organization_id: ORG, role_id: 2, deleted_at: null },
            { id: 11, organization_id: ORG, role_id: 2, deleted_at: null },
            { id: OFFICER, organization_id: ORG, role_id: 4, deleted_at: null },
            { id: 90, organization_id: OTHER, role_id: 12, deleted_at: null },
        ],
        certifications: [{ id: 5, organization_id: ORG, name: 'Medic I' }],
        user_certifications: [],
        notifications: [],
    });
    cache.clear();
});

const userUpdates = () => h.store.broadcasts.filter((b) => b.event === 'user_update');

describe('bulkAwardCertification names the members it awarded', () => {
    it('carries the awarded ids, and never a member of another org', async () => {
        const res = await bulkAwardCertification([10, 90, 11], 5, OFFICER, ORG);
        expect(res.updated).toBe(2);
        expect(userUpdates()).toHaveLength(1);
        expect(userUpdates()[0].payload).toEqual({ bulk: true, count: 2, userIds: [10, 11] });
    });

    it('A repeated id awards that member once, counted and named once', async () => {
        const res = await bulkAwardCertification([10, 10, 11, 10], 5, OFFICER, ORG);
        expect(res).toEqual({ updated: 2, total: 2, skipped: 0, renewed: 0 });
        expect(h.store.rows.user_certifications.filter((r) => r.user_id === 10)).toHaveLength(1);
        expect(userUpdates()[0].payload).toEqual({ bulk: true, count: 2, userIds: [10, 11] });
    });

    it('names nobody when nobody was awarded', async () => {
        await bulkAwardCertification([90], 5, OFFICER, ORG);
        expect(userUpdates()[0].payload).toEqual({ bulk: true, count: 0 });
    });
});
