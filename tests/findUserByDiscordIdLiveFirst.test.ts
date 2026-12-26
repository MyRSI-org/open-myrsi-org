import { describe, it, expect, beforeEach, vi } from 'vitest';

// The sign-in's own read of a member by Discord identity: one row answers. A live row comes before a deleted one, then the
// newest, so an identity with a deleted and a live row in one org signs in as the live member (never "nobody", which sends
// a member to the setup wizard), and one with only a deleted row answers that row with its deletedAt.

const h = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>> }));

vi.mock('../lib/db/common', () => {
    const makeBuilder = () => {
        const filters: Array<(r: Record<string, unknown>) => boolean> = [];
        const orders: Array<{ col: string; ascending: boolean; nullsFirst: boolean }> = [];
        let cap = Infinity;
        const run = () => {
            const hit = h.rows.filter((r) => filters.every((f) => f(r)));
            hit.sort((a, b) => {
                for (const o of orders) {
                    const [x, y] = [a[o.col], b[o.col]];
                    if (x === y) continue;
                    if (x == null) return o.nullsFirst ? -1 : 1;
                    if (y == null) return o.nullsFirst ? 1 : -1;
                    return (x < y ? -1 : 1) * (o.ascending ? 1 : -1);
                }
                return 0;
            });
            return hit.slice(0, cap);
        };
        const b: Record<string, unknown> = {
            select: () => b,
            eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
            is: (c: string, v: unknown) => { filters.push((r) => (v === null ? r[c] == null : r[c] === v)); return b; },
            order: (col: string, o: { ascending?: boolean; nullsFirst?: boolean } = {}) => { orders.push({ col, ascending: o.ascending !== false, nullsFirst: !!o.nullsFirst }); return b; },
            limit: (n: number) => { cap = n; return b; },
            in: () => b,
            // PostgREST: more than one row is PGRST116, which the reader passes as not found.
            maybeSingle: async () => {
                const rows = run();
                if (rows.length > 1) return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
                return { data: rows[0] ?? null, error: null };
            },
            then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: run(), error: null }).then(ok),
        };
        return b;
    };
    return {
        supabase: { from: () => makeBuilder() },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
        getSystemRoles: async () => ({ client: { id: 1, name: 'Client' }, member: { id: 2, name: 'Member' }, admin: { id: 4, name: 'Admin' } }),
        broadcastToOrg: async () => undefined,
        safeFetch: async (_q: unknown, fb: unknown) => fb,
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => undefined,
    };
});
vi.mock('../lib/db/organizations.js', () => ({ updateOrgMemberCount: async () => undefined, canAddMember: async () => ({ allowed: true }), calculateMemberCount: async () => 0, getTierLimits: async () => ({}) }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));

const { findUserByDiscordId } = await import('../lib/db/users');

const ORG = 'org-1';
const ID = '300000000000000003';
const row = (id: number, extra: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, discord_id: ID, name: `Member ${id}`, created_at: '2026-09-01T00:00:00.000Z', deleted_at: null, departed_at: null,
    role_id: 2, role: { id: 2, name: 'Member', description: null, role_permissions: [] }, clearance_level: null, limiting_markers: [], ...extra,
});

beforeEach(() => { h.rows = []; });

describe('findUserByDiscordId with the deleted rows included', () => {
    it('one deleted and one live row for one identity in the org: the live row answers, whichever is newer', async () => {
        h.rows = [row(5), row(9, { deleted_at: '2026-10-01T00:00:00.000Z' })];
        const user = await findUserByDiscordId(ID, ORG, true);
        expect(user?.id).toBe(5);
        expect((user as { deletedAt?: string } | null)?.deletedAt).toBeUndefined();
    });

    it('only a deleted row: that row answers, with its deletedAt', async () => {
        h.rows = [row(9, { deleted_at: '2026-10-01T00:00:00.000Z' })];
        const user = await findUserByDiscordId(ID, ORG, true);
        expect(user?.id).toBe(9);
        expect((user as { deletedAt?: string } | null)?.deletedAt).toBe('2026-10-01T00:00:00.000Z');
    });

    it('without the deleted rows, the live row answers and a deleted one alone is nobody', async () => {
        h.rows = [row(5), row(9, { deleted_at: '2026-10-01T00:00:00.000Z' })];
        expect((await findUserByDiscordId(ID, ORG))?.id).toBe(5);
        h.rows = [row(9, { deleted_at: '2026-10-01T00:00:00.000Z' })];
        expect(await findUserByDiscordId(ID, ORG)).toBeNull();
    });
});

// 065: the bot's read relies on ONE live row. The unique index makes two impossible; if it ever met two it throws, where the plain
// read would have answered the newest and the bot acted as that member.
describe('findUserByDiscordId for one live row (the bot)', () => {
    const ONE = { oneLiveRow: true };

    it('one live row answers; a deleted row beside it and another org\'s row are not counted', async () => {
        h.rows = [row(5), row(9, { deleted_at: '2026-10-01T00:00:00.000Z' }), row(11, { organization_id: 'org-2' })];
        expect((await findUserByDiscordId(ID, ORG, false, ONE))?.id).toBe(5);
    });

    it('two live rows throw DiscordIdHeldTwice, in words that name nobody; the plain read would pick the newest', async () => {
        const { DiscordIdHeldTwice } = await import('../lib/db/discordIdOnce');
        h.rows = [row(5), row(7, { departed_at: '2026-10-01T00:00:00.000Z' })];
        await expect(findUserByDiscordId(ID, ORG, false, ONE)).rejects.toBeInstanceOf(DiscordIdHeldTwice);
        await expect(findUserByDiscordId(ID, ORG, false, ONE)).rejects.toThrow('Two members of this organisation hold one Discord id.');
        expect((await findUserByDiscordId(ID, ORG))?.id).toBe(7);
    });

    it('no live row is nobody, a deleted one included', async () => {
        h.rows = [row(9, { deleted_at: '2026-10-01T00:00:00.000Z' })];
        expect(await findUserByDiscordId(ID, ORG, false, ONE)).toBeNull();
    });
});
