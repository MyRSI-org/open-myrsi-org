// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A term's life
// =============================================================================
// The REAL writers (lib/db/alliances/terms.ts) on the two-org row store: a term is the grantor's row, granted one way and
// owed to the partner's signers; a MUTUAL kind accepted writes the acceptor's own grant back, in its own tenant, by its
// own act; either side drops only its own grant (a written term either party), and a drop holds at once; a written term
// is 1 to 140 characters, never cut; one open term per grantor, alliance and kind; only the receiving org answers; only
// between allies. Each act goes on both timelines and is signalled to both orgs.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/allianceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/allianceWorld')).commonOverrides(),
    getOrgFeatures: (await import('./fixtures/allianceTermsWorld')).termFeatures,
}));
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/allianceWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/db/permissionHolders', async (importOriginal) => {
    const w = await import('./fixtures/allianceWorld');
    return {
        ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
        usersHoldingPermission: w.holdersOf,
        userHoldsPermission: w.holdsPermission,
        liveMembersOnRoles: w.membersOnRoles,
    };
});
vi.mock('../lib/crypto.js', () => ({
    encryptSecret: (v: string) => `enc:${v}`,
    decryptSecret: (v: string) => (v.startsWith('enc:') ? v.slice(4) : v),
    SENSITIVE_FIELDS: {},
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAllianceWorld, world, rowsOf, owedTo, ORG_A, ORG_B, U } = await import('./fixtures/allianceWorld');
const { seedAlliance, seedInherited, terms, termsOf, termEvents } = await import('./fixtures/allianceTermsWorld');
const t = await import('../lib/db/alliances/terms');
const { ALLIANCE_WORDS } = await import('../lib/alliances');
const { ALLIANCE_NOTICE_WORDS } = await import('../lib/db/alliances/notices');
const { SecurityDenial } = await import('../lib/errors');

const THIRD = '33333333-3333-4333-8333-333333333333';
const propose = (kind: string, extra: Record<string, unknown> = {}, org = ORG_A, actor: number = U.aSigner) =>
    t.proposeTerm(org, { partnerOrgId: org === ORG_A ? ORG_B : ORG_A, kind, ...extra }, actor);
const rowOf = (id: string) => terms().find((r) => r.id === id)!;

beforeEach(() => {
    resetAllianceWorld();
    seedAlliance();
});

describe('a proposal', () => {
    it('is the grantor\'s row, proposed by the session\'s member, owed to the partner\'s signers in their tenant; nothing in force yet', async () => {
        const { termId } = await propose('intel_exchange');
        expect(rowOf(termId)).toMatchObject({
            organization_id: ORG_A, partner_org_id: ORG_B, kind: 'intel_exchange', state: 'proposed', inherited: false,
            proposed_by: U.aSigner, body: null, ceiling: null,
        });
        expect(await t.termInForce(ORG_A, ORG_B, 'intel_exchange')).toBe(false);
        expect(owedTo('alliance_terms', termId)).toEqual([`B:${U.bSigner}`, `B:${U.bSigner2}`]);
        expect(termEvents(termId).sort()).toEqual(['A:proposed', 'B:proposed']);
        expect(world.broadcasts.filter((b) => b.event === 'alliance_update').map((b) => [b.org, b.payload])).toEqual([
            [ORG_A, { allianceId: expect.any(String), kind: 'terms' }], [ORG_B, { allianceId: expect.any(String), kind: 'terms' }],
        ]);
    });

    it('one open term per grantor, alliance and kind: a second is TERM_OPEN (409), and so is the database\'s 23505; nothing more written', async () => {
        await propose('joint_ops');
        await expect(propose('joint_ops')).rejects.toMatchObject({ clientCode: 'TERM_OPEN', httpStatus: 409 });
        expect(termsOf(ORG_A, 'joint_ops')).toHaveLength(1);
        world.store.fail = (c) => (c.table === 'alliance_terms' && c.verb === 'insert' ? { code: '23505', message: 'dup' } : null);
        await expect(propose('intel_exchange')).rejects.toMatchObject({ clientCode: 'TERM_OPEN', httpStatus: 409 });
        expect(termsOf(ORG_A, 'intel_exchange')).toHaveLength(0);
    });

    it('only between allies: a Neutral standing is NOT_ALLIES, no relationship (or a third org) the ONE 404; nothing written', async () => {
        await expect(t.proposeTerm(ORG_A, { partnerOrgId: THIRD, kind: 'written', body: 'Fly together' }, U.aSigner))
            .rejects.toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404 });
        await expect(t.proposeTerm(ORG_A, { partnerOrgId: 'not-an-org', kind: 'written', body: 'x' }, U.aSigner)).rejects.toBeInstanceOf(SecurityDenial);
        world.store.tables.org_alliances[0].type = 'Neutral';
        await expect(propose('written', { body: 'Fly together' })).rejects.toMatchObject({ clientCode: 'NOT_ALLIES', message: ALLIANCE_WORDS.NOT_ALLIES.words, httpStatus: 409 });
        expect(terms()).toEqual([]);
        expect(rowsOf('alliance_terms')).toEqual([]);
    });
});

describe('a written term: 1 to 140 characters, never cut', () => {
    it('takes 140 after trimming, and refuses 141, nothing, or words on a wired term, in words, writing nothing', async () => {
        const words = 'w'.repeat(140);
        const { termId } = await propose('written', { body: `  ${words}  ` });
        expect(rowOf(termId)).toMatchObject({ kind: 'written', body: words, state: 'proposed' });
        for (const body of ['w'.repeat(141), '   ', 42]) {
            await expect(propose('written', { body })).rejects.toThrow(t.TERMS_WORDS.BODY);
        }
        await expect(propose('joint_ops', { body: 'and this' })).rejects.toThrow(t.TERMS_WORDS.BODY_WIRED);
        await expect(propose('intel_exchange', { scope: { pageIds: [] } })).rejects.toThrow(t.TERMS_WORDS.SCOPE_SHAPE);
        await expect(propose('alliance_of_one')).rejects.toThrow(t.TERMS_WORDS.KIND);
        expect(terms()).toHaveLength(1);
    });
});

describe('the intelligence exchange rides on the sharing agreement', () => {
    const agreementOf = (org: string) => world.store.tables.alliance_sharing.find((r) => r.organization_id === org)!;

    it('proposing it needs our own agreement live: unsigned or withdrawn is NO_AGREEMENT and nothing is written', async () => {
        for (const state of ['unsigned', 'withdrawn']) {
            agreementOf(ORG_A).state = state;
            await expect(propose('intel_exchange')).rejects.toMatchObject({ clientCode: 'NO_AGREEMENT', httpStatus: 409 });
        }
        expect(terms()).toEqual([]);
        await propose('joint_ops');
        expect(termsOf(ORG_A, 'joint_ops')).toHaveLength(1);
    });
});
