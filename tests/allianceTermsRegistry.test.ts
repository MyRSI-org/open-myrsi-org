// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The registry's keepers (only what the app keeps is offered)
// =============================================================================
// The REAL writers and readers (lib/db/alliances/terms.ts) on the two-org row store: a term whose keeper has not landed is refused TERM_NOT_OFFERED whatever is switched on, as is a kept term whose
// module is off in our org, or in theirs for a mutual kind, or whose switches cannot be read; an answer re-reads the switches. Offered with Marketplace on in both orgs, and inherited allied trade (035)
// in force, listed and droppable by its grantor from then.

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
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAllianceWorld, world, rowsOf, ORG_A, ORG_B, U } = await import('./fixtures/allianceWorld');
const { seedAlliance, seedInherited, terms, termWorld, PAGE, ROOM } = await import('./fixtures/allianceTermsWorld');
const t = await import('../lib/db/alliances/terms');
const { ALLIANCE_WORDS } = await import('../lib/alliances');

/** The signer as the dispatcher hands them on (a wiki-pages scope is judged against their Wiki: allianceTermPageScope). */
const SIGNER = { id: U.aSigner, permissions: ['alliance:sign', 'wiki:view'], clearanceLevel: { level: 10 }, limitingMarkers: [] };
const propose = (kind: string, extra: Record<string, unknown> = {}) => t.proposeTerm(ORG_A, { partnerOrgId: ORG_B, kind, ...extra }, U.aSigner, SIGNER);
/** TERM_NOT_OFFERED is left for a kind whose keeper has not landed. */
const notOffered = { clientCode: 'TERM_MODULE_OFF', httpStatus: 409, message: ALLIANCE_WORDS.TERM_MODULE_OFF.words };

beforeEach(() => {
    resetAllianceWorld();
    seedAlliance();
});

describe('only implemented terms are offered', () => {
    it('A kind whose module is off in our org is refused, writing nothing', async () => {
        for (const kind of ['intel_exchange', 'partner_priority', 'kit_on_request', 'wiki_pages', 'allied_trade', 'joint_ops', 'hull_loans'] as const) {
            expect(t.termKept(kind), kind).toBe(true);
        }
        termWorld.off = { [ORG_A]: ['fleet'] };
        await expect(propose('hull_loans')).rejects.toMatchObject(notOffered);
        expect(terms()).toEqual([]);
        expect(world.store.tables.alliance_term_pages).toEqual([]);
        expect(world.store.tables.alliance_term_stockrooms).toEqual([]);
        expect(rowsOf('alliance_terms')).toEqual([]);
        expect(world.store.tables.diplomatic_events).toEqual([]);
    });

    it('wiki pages are offered while the Wiki is on in the GRANTING org, a one-way kind; off there, refused', async () => {
        const pages = { scope: { pageIds: [PAGE.a1], ceiling: 0 } };
        termWorld.off = { [ORG_A]: ['wiki'] };
        await expect(propose('wiki_pages', pages)).rejects.toMatchObject(notOffered);
        expect(terms()).toEqual([]);
        expect(world.store.tables.alliance_term_pages).toEqual([]);
        termWorld.off = { [ORG_B]: ['wiki'] };
        await propose('wiki_pages', pages);
        expect(terms().map((r) => [r.kind, r.state, r.ceiling])).toEqual([['wiki_pages', 'proposed', 0]]);
        expect(world.store.tables.alliance_term_pages).toEqual([expect.objectContaining({ organization_id: ORG_A, page_id: PAGE.a1 })]);
    });

    it('hull loans are offered while Fleet is on in the GRANTING org, a one-way kind; off there, refused', async () => {
        termWorld.off = { [ORG_A]: ['fleet'] };
        await expect(propose('hull_loans')).rejects.toMatchObject(notOffered);
        expect(terms()).toEqual([]);
        termWorld.off = { [ORG_B]: ['fleet'] };
        await propose('hull_loans');
        expect(terms().map((r) => [r.organization_id, r.kind, r.state])).toEqual([[ORG_A, 'hull_loans', 'proposed']]);
    });
});

describe('inherited allied trade', () => {
    const TRADE_A = 'd0d00000-0000-4000-8000-0000000000d1';
    const TRADE_B = 'd0d00000-0000-4000-8000-0000000000d2';

    it('is in force and listed each way, so nothing that crossed before stops', async () => {
        seedInherited(ORG_A, 'allied_trade', TRADE_A);
        seedInherited(ORG_B, 'allied_trade', TRADE_B);
        expect(await t.termInForce(ORG_A, ORG_B, 'allied_trade')).toBe(true);
        expect(await t.termInForce(ORG_B, ORG_A, 'allied_trade')).toBe(true);
        expect(await t.partnersWithTerm(ORG_A, 'allied_trade', 'granted')).toEqual([ORG_B]);
        expect(await t.partnersWithTerm(ORG_A, 'allied_trade', 'received')).toEqual([ORG_B]);
    });
});
