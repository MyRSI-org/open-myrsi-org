import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// 065: one live member row per Discord id per org, users_org_discord_live_unique. The writer of users.discord_id (createUser, the
// first sign-in's write) answers the database's refusal of a second row in words, the same words as the account it races, and never
// the raw error or its detail (which quotes the Discord id), in its answer or its log. A returning account (reactivateUser) meets the
// same index when a live row holds the identity, and answers the same words. The index itself is proved on PGlite.
// =============================================================================

const DISCORD = '300000000000000003';
const h = vi.hoisted(() => ({
    insertError: null as null | Record<string, unknown>,
    updateError: null as null | Record<string, unknown>,
    inserted: [] as Record<string, unknown>[],
    logged: [] as Array<{ level: string; msg: string; fields?: Record<string, unknown> }>,
}));

vi.mock('../lib/db/common', () => {
    const builder = (table: string) => {
        let row: Record<string, unknown> | null = null;
        let updating = false;
        const b: Record<string, unknown> = {
            select: () => b, eq: () => b, is: () => b, ilike: () => b, gte: () => b, limit: () => b, order: () => b,
            update: () => { updating = table === 'users'; return b; },
            insert: (r: Record<string, unknown>) => { row = r; return b; },
            maybeSingle: async () => ({ data: table === 'security_clearances' ? { id: 1 } : null, error: null }),
            single: async () => {
                if (updating) return h.updateError ? { data: null, error: h.updateError } : { data: { id: 7, organization_id: ORG, discord_id: DISCORD, name: 'Back', role: null, limiting_markers: [] }, error: null };
                if (row && h.insertError) return { data: null, error: h.insertError };
                if (row) h.inserted.push(row);
                return { data: row ? { id: 42, ...row, role: { id: 1, name: 'Client', description: null, role_permissions: [] }, limiting_markers: [] } : null, error: null };
            },
            then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok),
        };
        return b;
    };
    return {
        supabase: { from: (t: string) => builder(t) },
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
vi.mock('../lib/log', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/log')>();
    const at = (level: string) => (msg: string, fields?: Record<string, unknown>) => { h.logged.push({ level, msg, fields }); };
    const recorder = (): import('../lib/log').Logger => ({ debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error'), child: recorder });
    return { ...actual, log: recorder() };
});

const { createUser, reactivateUser } = await import('../lib/db/users');
const { isDiscordIdTaken, DISCORD_ID_ONCE_INDEXES } = await import('../lib/db/discordIdOnce');

const ORG = '06500000-0000-4000-8000-000000000001';
const duplicate = (index: string) => ({
    code: '23505',
    message: `duplicate key value violates unique constraint "${index}"`,
    details: `Key (organization_id, discord_id)=(${ORG}, ${DISCORD}) already exists.`,
    hint: null,
});
const signUp = () => createUser({ discordId: DISCORD, name: 'Chen', avatarUrl: '', rsiHandle: 'Chen_65', isAdmin: false, organizationId: ORG });

beforeEach(() => {
    h.insertError = null;
    h.updateError = null;
    h.inserted = [];
    h.logged = [];
});

describe('isDiscordIdTaken', () => {
    it('is a 23505 on either index that holds the rule, read from the code and the index name alone', () => {
        expect(DISCORD_ID_ONCE_INDEXES).toEqual(['users_org_discord_live_unique', 'users_active_discord_org_unique']);
        for (const index of DISCORD_ID_ONCE_INDEXES) expect(isDiscordIdTaken(duplicate(index))).toBe(true);
    });

    it('is not another unique key, another code, or nothing', () => {
        expect(isDiscordIdTaken(duplicate('users_org_former_member_no_key'))).toBe(false);
        expect(isDiscordIdTaken(duplicate('users_pkey'))).toBe(false);
        expect(isDiscordIdTaken({ ...duplicate('users_org_discord_live_unique'), code: '23503' })).toBe(false);
        expect(isDiscordIdTaken({ code: '23505' })).toBe(false);
        expect(isDiscordIdTaken(null)).toBe(false);
        expect(isDiscordIdTaken(undefined)).toBe(false);
    });
});

describe('createUser, the writer of users.discord_id', () => {
    it('writes the member when the identity is free', async () => {
        const user = await signUp();
        expect(user?.id).toBe(42);
        expect(h.inserted).toEqual([expect.objectContaining({ discord_id: DISCORD, organization_id: ORG })]);
    });

    for (const index of ['users_org_discord_live_unique', 'users_active_discord_org_unique']) {
        it(`a second live row refused by ${index}: the account words, and no Discord id answered or logged`, async () => {
            h.insertError = duplicate(index);
            const err = await signUp().then(() => null, (e: unknown) => e as Error);
            expect(err?.message).toBe('You already have an account in this organisation. Sign in with Discord again.');
            expect(JSON.stringify(h.logged)).not.toContain(DISCORD);
            expect(h.logged).toContainEqual({ level: 'warn', msg: 'a second account for one identity in one org was refused', fields: { organizationId: ORG, code: '23505' } });
        });
    }

    it('any other refusal keeps the plain failure words, never the account words', async () => {
        h.insertError = duplicate('users_pkey');
        await expect(signUp()).rejects.toThrow('Failed to create user');
        h.insertError = { code: '57014', message: 'canceling statement due to statement timeout' };
        await expect(signUp()).rejects.toThrow('Failed to create user');
    });
});

describe('reactivateUser, a returning account brought back into the rule', () => {
    it('comes back when the identity holds no live row', async () => {
        expect((await reactivateUser(7, { name: 'Back' }, ORG))?.id).toBe(7);
    });

    it('refused by the index (a live row made since the sign-in read): the account words, no Discord id answered or logged', async () => {
        h.updateError = duplicate('users_org_discord_live_unique');
        await expect(reactivateUser(7, { name: 'Back' }, ORG)).rejects.toThrow('You already have an account in this organisation. Sign in with Discord again.');
        expect(JSON.stringify(h.logged)).not.toContain(DISCORD);
        expect(h.logged).toContainEqual({ level: 'warn', msg: 'a returning account was refused: the identity holds a live row', fields: { organizationId: ORG, code: '23505' } });
    });

    it('any other refusal keeps its plain failure words', async () => {
        h.updateError = { code: '57014', message: 'canceling statement due to statement timeout' };
        await expect(reactivateUser(7, { name: 'Back' }, ORG)).rejects.toThrow('Failed to reactivate user');
    });
});
