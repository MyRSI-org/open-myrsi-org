// A closed site that lost its last admin: whoever has the setup code gets to the page that takes it, and nobody else gets any further.
import { beforeEach, expect, it, vi } from 'vitest';

const w = vi.hoisted(() => ({ admins: 0, state: 'placed', broken: false, slow: false, roles: {} as Record<number, string> }));
vi.mock('../lib/orgSetup', () => ({ adminRoleAsRead: async () => { if (w.slow) await new Promise(() => undefined); return { state: w.state, id: 'admin' }; }, seedNeverSeeded: async () => 'seeded' }));
vi.mock('../lib/db/clearanceGrant', () => ({ holdsSystemAdminRole: async (_org: string, role: unknown) => role === 'admin' }));
vi.mock('../lib/supabaseServer', () => ({
    supabase: { from: () => {
        let id = 0, ids: number[] = [];
        const q: Record<string, unknown> = {
            select: () => q, eq: (c: string, v: number) => { if (c === 'id') id = v; return q; }, in: (_c: string, v: number[]) => { ids = v; return q; },
            maybeSingle: async () => ({ data: { role_id: w.roles[id] }, error: null }),
            limit: async () => (w.broken ? { data: null, error: { code: '57014' } } : { data: ids.map((i) => ({ role_id: w.roles[i] })), error: null }),
            is: () => q, then: (ok: (v: unknown) => unknown) => Promise.resolve(w.broken ? { count: null, error: { code: '57014' } } : { count: w.admins, error: null }).then(ok),
        };
        return q;
    } },
    handleSupabaseError: () => undefined,
}));
const { claimsWithNoAdmin, nobodyIsAdmin } = await import('../lib/noAdmin');
const { isOnlyAdmin } = await import('../lib/adminRole');
beforeEach(() => { Object.assign(w, { admins: 0, state: 'placed', broken: false, slow: false, roles: { 1: 'admin', 2: 'other' } }); });

it('the claim alone passes a close, and only while nobody is on the Admin role', async () => {
    for (const a of ['auth:claim_org', 'auth:check_rsi', 'auth:finalize_setup', 'org:claim']) expect(await claimsWithNoAdmin(a), a).toBe(true);
    for (const a of ['user:heartbeat', 'admin:open_site', 'request:create', undefined, ['auth:claim_org']]) expect(await claimsWithNoAdmin(a), String(a)).toBe(false);
    w.admins = 1;
    expect(await claimsWithNoAdmin('auth:claim_org')).toBe(false);
});
it('a read that failed, or did not end, is no proof: the site stays closed', async () => {
    w.broken = true;
    expect(await nobodyIsAdmin()).toBe(false);
    w.broken = false; w.slow = true;
    expect(await nobodyIsAdmin()).toBe(false);
});
it('who leaves last: others count only when they are on the Admin role', async () => {
    expect(await isOnlyAdmin(1, [2])).toBe(true);
    expect(await isOnlyAdmin(2, [])).toBe(false);
    w.roles[3] = 'admin';
    expect(await isOnlyAdmin(1, [2, 3])).toBe(false);
    w.broken = true;
    await expect(isOnlyAdmin(1, [2])).rejects.toMatchObject({ code: '57014' });
});
