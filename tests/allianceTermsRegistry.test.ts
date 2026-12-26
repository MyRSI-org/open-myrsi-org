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

    it('kit on request is offered once Warehouse is on in the GRANTING org, a one-way kind; off there, refused', async () => {
        const kit = { scope: { stockroomIds: [ROOM.a1] } };
        termWorld.on = { [ORG_B]: ['warehouse'] };
        await expect(propose('kit_on_request', kit)).rejects.toMatchObject(notOffered);
        expect(terms()).toEqual([]);
        termWorld.on = { [ORG_A]: ['warehouse'] };
        expect(t.offeredTermKinds(await t.termContextOf(ORG_A), await t.termContextOf(ORG_B))).toEqual(['intel_exchange', 'partner_priority', 'kit_on_request', 'wiki_pages', 'joint_ops', 'hull_loans']);
        await propose('kit_on_request', kit);
        expect(terms().map((r) => [r.kind, r.state])).toEqual([['kit_on_request', 'proposed']]);
        expect(world.store.tables.alliance_term_stockrooms).toEqual([expect.objectContaining({ organization_id: ORG_A, location_id: ROOM.a1 })]);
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

    it('the two keeps, and a written term, are offered between allies with their modules on', async () => {
        const on = await t.termContextOf(ORG_A);
        expect(t.offeredTermKinds(on, await t.termContextOf(ORG_B))).toEqual(['intel_exchange', 'partner_priority', 'wiki_pages', 'joint_ops', 'hull_loans']);
        for (const kind of ['intel_exchange', 'joint_ops']) await propose(kind);
        await propose('written', { body: 'We fly escort' });
        expect(terms().map((r) => r.kind).sort()).toEqual(['intel_exchange', 'joint_ops', 'written']);
    });

    it('allied trade is offered once Marketplace is on in both orgs, a mutual kind; off in either, refused', async () => {
        termWorld.on = { [ORG_A]: ['marketplace'] };
        await expect(propose('allied_trade')).rejects.toMatchObject(notOffered);
        termWorld.on = { [ORG_A]: ['marketplace'], [ORG_B]: ['marketplace'] };
        expect(t.offeredTermKinds(await t.termContextOf(ORG_A), await t.termContextOf(ORG_B))).toEqual(['intel_exchange', 'partner_priority', 'wiki_pages', 'allied_trade', 'joint_ops', 'hull_loans']);
        await propose('allied_trade');
        expect(terms().map((r) => r.kind)).toEqual(['allied_trade']);
    });
});

describe('partner priority', () => {
    it('is offered with no module on, a one-way kind: accepted, only the grantor’s row is in force', async () => {
        termWorld.off = { [ORG_A]: ['operations', 'intel'], [ORG_B]: ['operations', 'intel'] };
        expect(t.termKept('partner_priority')).toBe(true);
        const { termId } = await propose('partner_priority');
        await t.acceptTerm(ORG_B, termId, U.bSigner);
        expect(terms().map((r) => [r.organization_id, r.kind, r.state])).toEqual([[ORG_A, 'partner_priority', 'in_force']]);
        expect(await t.termInForce(ORG_A, ORG_B, 'partner_priority')).toBe(true);
        expect(await t.termInForce(ORG_B, ORG_A, 'partner_priority')).toBe(false);
    });
});

describe('a term whose module is off is not offered', () => {
    it('our module off refuses it; theirs off refuses a mutual one (it is granted back); unreadable switches are off', async () => {
        termWorld.off[ORG_A] = ['operations'];
        await expect(propose('joint_ops')).rejects.toMatchObject(notOffered);
        termWorld.off = { [ORG_B]: ['intel'] };
        await expect(propose('intel_exchange')).rejects.toMatchObject(notOffered);
        termWorld.off = {};
        termWorld.unreadable.add(ORG_A);
        await expect(propose('joint_ops')).rejects.toMatchObject(notOffered);
        // Partner priority needs no module, so unreadable switches leave it on offer.
        expect(t.offeredTermKinds(await t.termContextOf(ORG_A), await t.termContextOf(ORG_B))).toEqual(['partner_priority']);
        expect(terms()).toEqual([]);
        termWorld.unreadable.clear();
        await propose('written', { body: 'Words need no module' });
        expect(terms()).toHaveLength(1);
    });

    it('an answer reads the switches again: a module switched off since the proposal refuses the accept, and the term waits', async () => {
        const { termId } = await propose('joint_ops');
        termWorld.off[ORG_B] = ['operations'];
        await expect(t.acceptTerm(ORG_B, termId, U.bSigner)).rejects.toMatchObject(notOffered);
        expect(terms().find((r) => r.id === termId)).toMatchObject({ state: 'proposed' });
        expect(terms().filter((r) => r.organization_id === ORG_B)).toEqual([]);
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

    it('its grantor drops its own half at once; the partner\'s half stays, and the partner cannot drop ours', async () => {
        seedInherited(ORG_A, 'allied_trade', TRADE_A);
        seedInherited(ORG_B, 'allied_trade', TRADE_B);
        await expect(t.dropTerm(ORG_B, TRADE_A, U.bSigner)).rejects.toMatchObject({ clientCode: 'TERM_NOT_YOURS' });
        await t.dropTerm(ORG_A, TRADE_A, U.aSigner);
        expect(terms().find((r) => r.id === TRADE_A)).toMatchObject({ state: 'dropped', dropped_by_org: ORG_A });
        expect(await t.termInForce(ORG_A, ORG_B, 'allied_trade')).toBe(false);
        expect(await t.termInForce(ORG_B, ORG_A, 'allied_trade')).toBe(true);
    });
});
