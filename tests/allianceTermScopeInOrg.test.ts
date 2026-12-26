// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A term's scope is the GRANTOR's
// =============================================================================
// The REAL proposeTerm on the two-org row store. Kit on request and wiki pages are kept; here the registry is opened for
// those two (and only here) so the scope writer runs end to end: a scope names only the grantor's own pages and
// stockrooms; a partner's id, a mix, or a malformed one is a SecurityDenial (audited cross-org) BEFORE anything is
// written; the grantor's own are written as the term's rows in the grantor's tenant; a scope that cannot be written takes
// its term with it. The shape is the allowlist's: pages and a limit for wiki pages, stockrooms for kit, nothing else.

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
// The keepers of kit on request and wiki pages, landed early for this file only: both modules switch-gated.
vi.mock('../lib/alliances', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/alliances')>();
    return {
        ...real,
        WIRED_TERMS: Object.freeze(real.WIRED_TERMS.map((term) => (term.kind === 'kit_on_request' || term.kind === 'wiki_pages'
            ? Object.freeze({ ...term, available: (ctx: { featureOn: (f: string) => boolean }) => ctx.featureOn('wiki') })
            : term))),
    };
});

const { resetAllianceWorld, world, rowsOf, ORG_A, ORG_B, U } = await import('./fixtures/allianceWorld');
const { seedAlliance, terms, PAGE, ROOM } = await import('./fixtures/allianceTermsWorld');
const t = await import('../lib/db/alliances/terms');
const { SecurityDenial } = await import('../lib/errors');

const { SCOPE_CEILING_WORDS, SCOPE_WIKI_WORDS } = await import('../lib/db/alliances/pageScope');

/** A signer who may read every page here. */
const signer = (id: number) => ({ id, permissions: ['alliance:sign', 'wiki:view'], clearanceLevel: { level: 10 }, limitingMarkers: [] });
const propose = (kind: string, scope: unknown, viewer: Record<string, unknown> = signer(U.aSigner)) =>
    t.proposeTerm(ORG_A, { partnerOrgId: ORG_B, kind, scope }, U.aSigner, viewer);
const nothingWritten = () => {
    expect(terms()).toEqual([]);
    expect(world.store.tables.alliance_term_pages).toEqual([]);
    expect(world.store.tables.alliance_term_stockrooms).toEqual([]);
    expect(rowsOf('alliance_terms')).toEqual([]);
    expect(world.store.tables.diplomatic_events).toEqual([]);
};
const crossOrg = async (p: Promise<unknown>, message: string = t.TERMS_WORDS.SCOPE_NOT_OURS) => {
    const e = await p.then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(SecurityDenial);
    expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied', message });
};
/** A page's refusal: the words a page the signer may not read gets too. */
const pageCrossOrg = (p: Promise<unknown>) => crossOrg(p, t.TERMS_WORDS.SCOPE_PAGES);

beforeEach(() => {
    resetAllianceWorld();
    seedAlliance();
});

describe('wiki pages', () => {
    it('the grantor\'s own pages are the term\'s rows, in the grantor\'s tenant, with its classification limit', async () => {
        const { termId } = await propose('wiki_pages', { pageIds: [PAGE.a1, PAGE.a2, PAGE.a1], ceiling: 2 });
        expect(terms()).toEqual([expect.objectContaining({ id: termId, organization_id: ORG_A, kind: 'wiki_pages', ceiling: 2, state: 'proposed' })]);
        expect(world.store.tables.alliance_term_pages.map((r) => [r.organization_id, r.term_id, r.page_id])).toEqual([
            [ORG_A, termId, PAGE.a1], [ORG_A, termId, PAGE.a2],
        ]);
    });

    it('a partner\'s page, alone or among ours, or a malformed id, is refused cross-org before anything is written', async () => {
        await pageCrossOrg(propose('wiki_pages', { pageIds: [PAGE.b1], ceiling: 0 }));
        await pageCrossOrg(propose('wiki_pages', { pageIds: [PAGE.a1, PAGE.b1], ceiling: 0 }));
        await pageCrossOrg(propose('wiki_pages', { pageIds: ['not-a-page'], ceiling: 0 }));
        nothingWritten();
    });

    it('a signer without the Wiki, or with no session member, names no page: refused before any page is read', async () => {
        const noWiki = { id: U.aSigner, permissions: ['alliance:sign'], clearanceLevel: { level: 10 }, limitingMarkers: [] };
        for (const viewer of [noWiki, {}]) {
            const before = world.store.calls.filter((c) => c.table === 'wiki_pages').length;
            const e = await propose('wiki_pages', { pageIds: [PAGE.a1], ceiling: 0 }, viewer).then(() => null, (x: unknown) => x);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.permission.denied', message: SCOPE_WIKI_WORDS });
            expect(world.store.calls.filter((c) => c.table === 'wiki_pages').length).toBe(before);
        }
        nothingWritten();
    });

    it('a page of ours above the signer\'s level (or the limit) is refused in the words another org\'s page gets, writing nothing', async () => {
        (world.store.tables.wiki_pages.find((p) => p.id === PAGE.a2) as Record<string, unknown>).classification_level = 8;
        const low = { id: U.aSigner, permissions: ['alliance:sign', 'wiki:view'], clearanceLevel: { level: 2 }, limitingMarkers: [] };
        const e = await propose('wiki_pages', { pageIds: [PAGE.a1, PAGE.a2], ceiling: 2 }, low).then(() => null, (x: unknown) => x);
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.clearance.denied', message: t.TERMS_WORDS.SCOPE_PAGES });
        // A signer cleared to 10 cannot share it under a limit of 2 either.
        await expect(propose('wiki_pages', { pageIds: [PAGE.a2], ceiling: 2 })).rejects.toMatchObject({ message: t.TERMS_WORDS.SCOPE_PAGES });
        nothingWritten();
        await propose('wiki_pages', { pageIds: [PAGE.a2], ceiling: 8 });
        expect(world.store.tables.alliance_term_pages).toEqual([expect.objectContaining({ organization_id: ORG_A, page_id: PAGE.a2 })]);
    });

    it('the limit is never above the signer\'s own clearance', async () => {
        const low = { id: U.aSigner, permissions: ['alliance:sign', 'wiki:view'], clearanceLevel: { level: 2 }, limitingMarkers: [] };
        const e = await propose('wiki_pages', { pageIds: [PAGE.a1], ceiling: 3 }, low).then(() => null, (x: unknown) => x);
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.clearance.denied', message: SCOPE_CEILING_WORDS });
        nothingWritten();
        const { termId } = await propose('wiki_pages', { pageIds: [PAGE.a1], ceiling: 2 }, low);
        expect(terms()).toEqual([expect.objectContaining({ id: termId, ceiling: 2 })]);
    });

    it('the partner proposing to us names only ITS pages: ours are refused to it', async () => {
        await pageCrossOrg(t.proposeTerm(ORG_B, { partnerOrgId: ORG_A, kind: 'wiki_pages', scope: { pageIds: [PAGE.a1], ceiling: 0 } }, U.bSigner, signer(U.bSigner)));
        const { termId } = await t.proposeTerm(ORG_B, { partnerOrgId: ORG_A, kind: 'wiki_pages', scope: { pageIds: [PAGE.b1], ceiling: 0 } }, U.bSigner, signer(U.bSigner));
        expect(world.store.tables.alliance_term_pages).toEqual([expect.objectContaining({ organization_id: ORG_B, term_id: termId, page_id: PAGE.b1 })]);
    });
});

describe('stockrooms', () => {
    it('the grantor\'s own stockrooms are the term\'s rows; a partner\'s, a mix or a non-id is refused cross-org, writing nothing', async () => {
        await crossOrg(propose('kit_on_request', { stockroomIds: [ROOM.b1] }));
        await crossOrg(propose('kit_on_request', { stockroomIds: [ROOM.a1, ROOM.b1] }));
        await crossOrg(propose('kit_on_request', { stockroomIds: ['501'] }));
        nothingWritten();
        const { termId } = await propose('kit_on_request', { stockroomIds: [ROOM.a2, ROOM.a1] });
        expect(world.store.tables.alliance_term_stockrooms.map((r) => [r.organization_id, r.term_id, r.location_id])).toEqual([
            [ORG_A, termId, ROOM.a2], [ORG_A, termId, ROOM.a1],
        ]);
        expect(terms()[0]).toMatchObject({ kind: 'kit_on_request', ceiling: null });
    });
});

describe('the scope\'s shape and its write', () => {
    it('is the allowlist\'s: refused in words when missing, mixed, empty, over 50 or with a bad limit, writing nothing', async () => {
        await expect(propose('kit_on_request', undefined)).rejects.toThrow(t.TERMS_WORDS.SCOPE_EMPTY);
        await expect(propose('kit_on_request', { stockroomIds: [] })).rejects.toThrow(t.TERMS_WORDS.SCOPE_EMPTY);
        await expect(propose('kit_on_request', { stockroomIds: [ROOM.a1], pageIds: [PAGE.a1] })).rejects.toThrow(t.TERMS_WORDS.SCOPE_SHAPE);
        await expect(propose('wiki_pages', { pageIds: [PAGE.a1] })).rejects.toThrow(t.TERMS_WORDS.CEILING);
        await expect(propose('wiki_pages', { pageIds: [PAGE.a1], ceiling: 11 })).rejects.toThrow(t.TERMS_WORDS.CEILING);
        await expect(propose('wiki_pages', { pageIds: Array.from({ length: 51 }, () => PAGE.a1), ceiling: 0 })).rejects.toThrow(t.TERMS_WORDS.SCOPE_MAX);
        await expect(propose('joint_ops', { stockroomIds: [ROOM.a1] })).rejects.toThrow(t.TERMS_WORDS.SCOPE_SHAPE);
        nothingWritten();
    });

    it('a scope that cannot be written takes its term with it, and nobody is owed', async () => {
        world.store.fail = (c) => (c.table === 'alliance_term_pages' && c.verb === 'insert' ? { code: 'XX000', message: 'down' } : null);
        await expect(propose('wiki_pages', { pageIds: [PAGE.a1], ceiling: 0 })).rejects.toThrow();
        nothingWritten();
    });
});
