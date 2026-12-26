// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore } from './fixtures/upliftRowStore';
import { seedRolesOrg, ROLE } from './fixtures/rolesEditorOrg';

// =============================================================================
// A Discord role's permission set is taken away only by someone who may hand one out. `admin:update_rank_mapping`
// writes BOTH columns of the mapping on every call, so a write without a set (a rank change from someone who may
// not map sets, or a clear) used to null the stored `role_id` with no admin:user:update_role check at all. Two
// ways in: a rank-only editor on the console's Discord page whose card predates another admin's set mapping (the
// mapping write broadcasts nothing, so open pages go stale), or any admin:config:discord holder posting the
// action without `roleId`. The Discord page says "A role that hands out a permission set is changed only by
// someone holding admin:user:update_role." — this pins it on the server. Behavioural: the real handler and db
// writer against the row-store fake of the service client.
// =============================================================================

const h = vi.hoisted(() => ({
    store: null as unknown as { client: { from: (t: string) => unknown } },
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.store.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { adminActions } = await import('../api/actions/admin');
const { SecurityDenial } = await import('../lib/errors');
const { mappingRefusal } = await import('../components/views/admin/console/connections/connectionsModel');

const update = adminActions['admin:update_rank_mapping'] as unknown as (p: Record<string, unknown>) => Promise<unknown>;

const DISCORD_ROLE = '201000000000000001';
const UNMAPPED = '201000000000000002';

let n = 0;
let ORG = '';
let store: RowStore;

beforeEach(() => {
    ORG = `org-rank-mapping-${++n}`;
    store = makeRowStore();
    seedRolesOrg(store, ORG);
    store.tables.ranks = [
        { id: 31, organization_id: ORG, name: 'Director' },
        { id: 32, organization_id: ORG, name: 'Lieutenant' },
    ];
    // @Command hands out rank Director AND the Recruiters set on a sync.
    store.tables.rank_mappings = [
        { discord_role_id: DISCORD_ROLE, rank_id: 31, role_id: ROLE.recruiters, organization_id: ORG },
        { discord_role_id: UNMAPPED, rank_id: 31, role_id: null, organization_id: ORG },
    ];
    h.store = store as unknown as typeof h.store;
});

/** A rank-only editor: may route and map ranks, may not hand out (or take away) a permission set. */
const rankOnly = () => ({ id: 121, roleId: ROLE.dispatcher, permissions: ['admin:config:discord'] });
/** Someone on the Admin set, who may map sets. */
const setMapper = () => ({ id: 131, roleId: ROLE.admin, permissions: ['admin:config:discord', 'admin:user:update_role'] });

const row = (id: string) => store.tables.rank_mappings.find((r) => r.discord_role_id === id);
const mappingWrites = () => store.writes().filter((c) => c.table === 'rank_mappings');

describe('admin:update_rank_mapping — a stored permission set stays with the people who may hand one out', () => {
    it.each([`${DISCORD_ROLE} `, ` ${DISCORD_ROLE}`, `\n${DISCORD_ROLE}\t`])('the same id sent with spaces round it (%j) is the same role: refused, nothing written', async (discordRoleId) => {
        await expect(update({ discordRoleId, rankId: '32', organizationId: ORG, user: rankOnly() })).rejects.toBeInstanceOf(SecurityDenial);
        await expect(update({ discordRoleId, rankId: '', roleId: '', organizationId: ORG, user: rankOnly() })).rejects.toBeInstanceOf(SecurityDenial);
        expect(row(DISCORD_ROLE)).toMatchObject({ rank_id: 31, role_id: ROLE.recruiters });
        expect(mappingWrites()).toEqual([]);
    });

    it('a rank-only editor changing the rank of a role that hands out a set is refused, and nothing is written', async () => {
        const refused = await update({ discordRoleId: DISCORD_ROLE, rankId: '32', roleId: '', organizationId: ORG, user: rankOnly() })
            .then(() => null, (e: unknown) => e);
        expect(refused).toBeInstanceOf(SecurityDenial);
        expect(row(DISCORD_ROLE)).toMatchObject({ rank_id: 31, role_id: ROLE.recruiters });
        expect(mappingWrites()).toEqual([]);
        // The Discord page's card says it in words (connectionsModel.mappingRefusal reads these exact words).
        expect(mappingRefusal((refused as Error).message)).toBe('This role hands out a permission set now, so changing it needs admin:user:update_role.');
    });

    it('the same with no roleId in the payload at all (a hand-made request)', async () => {
        await expect(update({ discordRoleId: DISCORD_ROLE, rankId: '32', organizationId: ORG, user: rankOnly() }))
            .rejects.toThrow(/admin:user:update_role/);
        expect(row(DISCORD_ROLE)).toMatchObject({ rank_id: 31, role_id: ROLE.recruiters });
    });

    it('clearing the whole mapping (no rank, no set) is refused too — the delete would take the set with it', async () => {
        await expect(update({ discordRoleId: DISCORD_ROLE, rankId: '', roleId: '', organizationId: ORG, user: rankOnly() }))
            .rejects.toBeInstanceOf(SecurityDenial);
        expect(row(DISCORD_ROLE)).toMatchObject({ rank_id: 31, role_id: ROLE.recruiters });
        expect(mappingWrites()).toEqual([]);
    });

    it('a rank-only editor may still change the rank of a role that hands out no set', async () => {
        await update({ discordRoleId: UNMAPPED, rankId: '32', roleId: '', organizationId: ORG, user: rankOnly() });
        expect(row(UNMAPPED)).toMatchObject({ rank_id: 32, role_id: null });
    });

    it('a rank-only editor may map a rank to a role that has no mapping yet', async () => {
        await update({ discordRoleId: '201000000000000009', rankId: '32', roleId: '', organizationId: ORG, user: rankOnly() });
        expect(row('201000000000000009')).toMatchObject({ rank_id: 32, role_id: null });
    });

    it('another org on the same Discord server (the same role ids) never decides this org\'s mapping', async () => {
        // Two tenants sharing a guild share discord_role_id values: theirs hands out a set, ours does not.
        store.tables.rank_mappings.push(
            { discord_role_id: UNMAPPED, rank_id: null, role_id: 90, organization_id: `${ORG}-b` },
            { discord_role_id: '201000000000000007', rank_id: null, role_id: 90, organization_id: `${ORG}-b` },
        );
        await update({ discordRoleId: UNMAPPED, rankId: '32', roleId: '', organizationId: ORG, user: rankOnly() });
        expect(row(UNMAPPED)).toMatchObject({ rank_id: 32, role_id: null });
        await update({ discordRoleId: '201000000000000007', rankId: '32', roleId: '', organizationId: ORG, user: rankOnly() });
        expect(store.tables.rank_mappings.find((r) => r.discord_role_id === '201000000000000007' && r.organization_id === ORG))
            .toMatchObject({ rank_id: 32, role_id: null });
    });

    it('someone who may map sets can take the set away', async () => {
        await update({ discordRoleId: DISCORD_ROLE, rankId: '31', roleId: '', organizationId: ORG, user: setMapper() });
        expect(row(DISCORD_ROLE)).toMatchObject({ rank_id: 31, role_id: null });
    });

    it('a mapping that could not be read refuses (fail closed), and nothing is written', async () => {
        store.fail = (call) => (call.table === 'rank_mappings' && call.verb === 'select' ? { code: 'XX000', message: 'boom' } : null);
        await expect(update({ discordRoleId: UNMAPPED, rankId: '32', roleId: '', organizationId: ORG, user: rankOnly() }))
            .rejects.toThrow(/couldn.t be checked/);
        expect(mappingWrites()).toEqual([]);
    });

    it('a write that failed is said, never a saved mapping (the Discord page reports a refusal on the card)', async () => {
        store.fail = (call) => (call.table === 'rank_mappings' && call.verb !== 'select' ? { code: 'XX000', message: 'boom' } : null);
        await expect(update({ discordRoleId: UNMAPPED, rankId: '32', roleId: '', organizationId: ORG, user: rankOnly() }))
            .rejects.toThrow('The mapping was not saved. Try again.');
        await expect(update({ discordRoleId: UNMAPPED, rankId: '', roleId: '', organizationId: ORG, user: rankOnly() }))
            .rejects.toThrow('The mapping was not removed. Try again.');
    });

    it('naming a set still goes through the escalation guard (unchanged): a rank-only editor is refused', async () => {
        await expect(update({ discordRoleId: DISCORD_ROLE, rankId: '32', roleId: String(ROLE.recruiters), organizationId: ORG, user: rankOnly() }))
            .rejects.toThrow(/admin:user:update_role/);
        expect(row(DISCORD_ROLE)).toMatchObject({ rank_id: 31, role_id: ROLE.recruiters });
    });
});
