// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// `alliance_partners?for=` read (lib/db/alliances/reads/partners.ts)
// =============================================================================
// The REAL reader on the two-org row store, a third org added: joint_ops lists the partners with the joint-operations
// term in force BOTH ways inside an Active ALLIANCE; bulletins lists the partners our live agreement sends bulletins to,
// each with the level a copy may carry (the lower of the agreement's ceiling and the org's), the copier's own rule. Both
// are the caller's org's pairs only, each partner its id, name and code and nothing else; a failed read throws.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/allianceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/allianceWorld')).commonOverrides(),
    getOrgFeatures: (await import('./fixtures/allianceTermsWorld')).termFeatures,
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAllianceWorld, world, ORG_A, ORG_B } = await import('./fixtures/allianceWorld');
const { seedAlliance, seedInherited, PAIR } = await import('./fixtures/allianceTermsWorld');
const { readAlliancePartners } = await import('../lib/db/alliances/reads/partners');

/** The reader (no Intelligence subject on file here, so nothing is withheld; alliancePartnersWithheld covers that). */
const V = { id: 101, permissions: ['operations:create', 'intel:create'], clearanceLevel: { level: 0 }, limitingMarkers: [] };
const THIRD = '33333333-3333-4333-8333-333333333333';
const PAIR_BT = 'b3b30000-0000-4000-8000-0000000000b3';
const sends = { send_advisories: true, send_reports: true, send_places: false, report_words: ['hostile', 'watch'] };

const agreement = (org: string, patch: Record<string, unknown>) =>
    Object.assign(world.store.tables.alliance_sharing.find((r) => r.organization_id === org)!, sends, patch);
const term = (from: string, to: string, alliance: string, state = 'in_force', kind = 'joint_ops') =>
    world.store.tables.alliance_terms.push({ id: `t-${from}-${to}-${kind}-${state}`, organization_id: from, partner_org_id: to, alliance_id: alliance, kind, state, inherited: false });
const orgCeiling = (org: string, n: number) => world.store.tables.settings.push({ organization_id: org, key: 'intelSharingConfig', value: { maxShareableClearance: n } });

beforeEach(() => {
    resetAllianceWorld();
    seedAlliance();
    const t = world.store.tables;
    t.organizations.push({ id: THIRD, slug: 'third-wing' });
    t.org_directory_profiles.push({ organization_id: THIRD, display_name: 'Third Wing', is_listed: true });
    t.org_alliances.push({ id: PAIR_BT, org_a_id: ORG_B, org_b_id: THIRD, type: 'Alliance', status: 'Active' });
    t.alliance_sharing.push({ id: 'sharing-b-third', organization_id: ORG_B, alliance_id: PAIR_BT, partner_org_id: THIRD, state: 'live', inherited: false, ...sends, send_bulletins: true, ceiling: 4 });
});

describe('for=joint_ops: the term in force both ways', () => {
    it('lists a partner only when each org grants the other joint operations', async () => {
        expect((await readAlliancePartners(ORG_A, V, 'joint_ops')).partners).toEqual([]);
        seedInherited(ORG_A, 'joint_ops', 'a0a00000-0000-4000-8000-0000000000a0');
        expect((await readAlliancePartners(ORG_A, V, 'joint_ops')).partners).toEqual([]);
        seedInherited(ORG_B, 'joint_ops', 'b0b00000-0000-4000-8000-0000000000b0');
        expect(await readAlliancePartners(ORG_A, V, 'joint_ops')).toEqual({
            for: 'joint_ops', partners: [{ orgId: ORG_B, name: 'Azure Lantern Syndicate', code: 'AZURE' }],
        });
    });

    it('a dropped half, another kind or a Neutral standing lists nobody', async () => {
        term(ORG_A, ORG_B, PAIR, 'dropped');
        term(ORG_B, ORG_A, PAIR);
        term(ORG_A, ORG_B, PAIR, 'in_force', 'intel_exchange');
        expect((await readAlliancePartners(ORG_A, V, 'joint_ops')).partners).toEqual([]);
        term(ORG_A, ORG_B, PAIR);
        expect((await readAlliancePartners(ORG_A, V, 'joint_ops')).partners.map((p) => p.orgId)).toEqual([ORG_B]);
        world.store.tables.org_alliances.find((r) => r.id === PAIR)!.type = 'Neutral';
        expect((await readAlliancePartners(ORG_A, V, 'joint_ops')).partners).toEqual([]);
    });

    it("is the caller's org's own pairs: another pair's terms never reach it", async () => {
        term(ORG_B, THIRD, PAIR_BT);
        term(THIRD, ORG_B, PAIR_BT);
        expect((await readAlliancePartners(ORG_A, V, 'joint_ops')).partners).toEqual([]);
        expect((await readAlliancePartners(ORG_B, V, 'joint_ops')).partners).toEqual([{ orgId: THIRD, name: 'Third Wing', code: 'THIRDWING' }]);
    });
});

describe('for=bulletins: who a copy goes to, at what level', () => {
    it('only a live agreement from us sending bulletins, at the lower of its ceiling and ours', async () => {
        orgCeiling(ORG_A, 3);
        agreement(ORG_A, { send_bulletins: false, ceiling: 5 });
        expect((await readAlliancePartners(ORG_A, V, 'bulletins')).partners).toEqual([]);
        agreement(ORG_A, { send_bulletins: true, ceiling: 5 });
        expect(await readAlliancePartners(ORG_A, V, 'bulletins')).toEqual({
            for: 'bulletins', partners: [{ orgId: ORG_B, name: 'Azure Lantern Syndicate', code: 'AZURE', ceiling: 3 }],
        });
        agreement(ORG_A, { ceiling: 1 });
        expect((await readAlliancePartners(ORG_A, V, 'bulletins')).partners[0].ceiling).toBe(1);
        for (const state of ['unsigned', 'withdrawn']) {
            agreement(ORG_A, { state });
            expect((await readAlliancePartners(ORG_A, V, 'bulletins')).partners).toEqual([]);
        }
    });

    it("is our agreement, not theirs, and our pairs only; no sharing ceiling set reads as level 0", async () => {
        agreement(ORG_A, { send_bulletins: false, ceiling: 5 });
        agreement(ORG_B, { send_bulletins: true, ceiling: 5 });
        expect((await readAlliancePartners(ORG_A, V, 'bulletins')).partners).toEqual([]);
        expect((await readAlliancePartners(ORG_B, V, 'bulletins')).partners.map((p) => [p.orgId, p.ceiling])).toEqual([[ORG_A, 0], [THIRD, 0]].sort());
    });

    it('a read that fails throws (never a confident empty)', async () => {
        agreement(ORG_A, { send_bulletins: true, ceiling: 2 });
        world.store.fail = (c) => (c.table === 'alliance_sharing' ? { code: 'XX000', message: 'down' } : null);
        await expect(readAlliancePartners(ORG_A, V, 'bulletins')).rejects.toThrow();
    });
});

describe('the face', () => {
    it("a partner's code is its RSI id unless another profile names the same one, then its address", async () => {
        seedInherited(ORG_A, 'joint_ops', 'a0a00000-0000-4000-8000-0000000000a0');
        seedInherited(ORG_B, 'joint_ops', 'b0b00000-0000-4000-8000-0000000000b0');
        const azure = world.store.tables.org_directory_profiles.find((r) => r.organization_id === ORG_B)!;
        azure.rsi_org_url = 'https://robertsspaceindustries.com/orgs/AZLS';
        expect((await readAlliancePartners(ORG_A, V, 'joint_ops')).partners[0].code).toBe('AZLS');
        world.store.tables.org_directory_profiles.find((r) => r.organization_id === THIRD)!.rsi_org_url = 'https://robertsspaceindustries.com/en/orgs/azls/about';
        expect((await readAlliancePartners(ORG_A, V, 'joint_ops')).partners[0].code).toBe('AZURE');
    });

    it('needs an org', async () => {
        await expect(readAlliancePartners(undefined as unknown as string, V, 'joint_ops')).rejects.toThrow(/organizationId is required/);
    });
});
