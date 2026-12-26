// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The grantor's Withdrawals queue never names an allied org withheld from its reader
// =============================================================================
// An allied org's kit ask sits in the GRANTOR's own queue (`warehouse_requests`, read on warehouse:view alone). Its id and
// label name the asking org and prove a live kit term with it, so they go only to a reader that org is not withheld from
// (lib/db/alliances/reads/partners.ts orgsWithheldFrom: our Intelligence's own readers; none is the narrowest reader). A
// withheld asker is still an org's ask (`orgAsk`), with no id and its label the one withheld constant, and a sight read
// that fails draws every asker so (fail closed). The REAL writer (kit.requestKit) and readers (lib/db/warehouse.ts, the
// `warehouse:list_withdrawals` action) on the two-org row store; whether ORG_A is withheld from ORG_B's reader is modelled
// per subject by its records' level, as allianceWithheldWrites models it.

const h = vi.hoisted(() => ({ level: {} as Record<string, number> }));
vi.mock('../lib/db/intel/reads/subject', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/intel/reads/subject')>()),
    readListedSubjects: async (_org: string, reader: { level: number }, _b: unknown, ids: readonly string[]) =>
        new Set(ids.filter((id) => h.level[id] !== undefined && reader.level >= h.level[id])),
    readSubjectSight: async (_org: string, reader: { level: number }, _b: unknown, id: string) => {
        const clears = h.level[id] !== undefined && reader.level >= h.level[id];
        return { records: clears ? 1 : 0, listing: clears ? 1 : 0, above: h.level[id] !== undefined && !clears ? 1 : 0 };
    },
}));
vi.mock('../lib/supabaseServer.js', async () =>
    (await import('./fixtures/allianceKitWorld')).kitSupabaseMock((await import('./fixtures/allianceWorld')).supabaseServerMock()));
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
vi.mock('../lib/push.js', async (importOriginal) => {
    const k = await import('./fixtures/allianceKitWorld');
    return { ...(await importOriginal<typeof import('../lib/push.js')>()), sendPushToPermission: k.fakePushToPermission, sendPushToUsers: k.fakePushToUsers };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAllianceWorld, world, ORG_A, ORG_B, ORG_NAMES, U } = await import('./fixtures/allianceWorld');
const { seedKit, STOCK } = await import('./fixtures/allianceKitWorld');
const kit = await import('../lib/db/alliances/kit');
const wh = await import('../lib/db/warehouse');
const { warehouseActions } = await import('../api/actions/warehouse');
const { orgAskWords } = await import('../components/views/warehouse/warehouseModel');
const { PARTNER_WITHHELD_LABEL } = await import('../lib/guestLabel');

/** ORG_A, as an org subject in ORG_B's Intelligence, its records at level 3. */
const SUBJECT = '5b000000-0000-4000-8000-0000000000c9';
/** ORG_B's Withdrawals reader (warehouse:view, no Intelligence permission) at a clearance level. */
const reader = (level: number) => ({ id: U.bViewer, permissions: ['warehouse:view'], clearanceLevel: { level }, limitingMarkers: [] });
const listed = (viewer: unknown) => wh.listWithdrawalRequests(ORG_B, { status: 'open' }, viewer as never);
const askerOf = (r: { orgAsk?: boolean; requesterOrgId?: string | null; requesterLabel?: string | null }) =>
    ({ orgAsk: r.orgAsk, requesterOrgId: r.requesterOrgId, requesterLabel: r.requesterLabel, words: orgAskWords(r) });

const NAMED = { orgAsk: true, requesterOrgId: ORG_A, requesterLabel: ORG_NAMES[ORG_A], words: `Requested by ${ORG_NAMES[ORG_A]}` };
const WITHHELD = { orgAsk: true, requesterOrgId: null, requesterLabel: PARTNER_WITHHELD_LABEL, words: `Requested by ${PARTNER_WITHHELD_LABEL}` };

let requestId = '';
beforeEach(async () => {
    resetAllianceWorld();
    seedKit();
    h.level = {};
    world.store.tables.intel_subjects = [];
    world.store.tables.intel_source_tiers ??= [];
    ({ requestId } = await kit.requestKit(ORG_A, { partnerOrgId: ORG_B, stockId: STOCK.inScope, quantity: 5, reason: 'For the Pyro run' }, U.aSender));
    // ORG_A's subject in the GRANTOR's Intelligence: withheld from a reader below level 3.
    world.store.tables.intel_subjects = [{ id: SUBJECT, organization_id: ORG_B, kind: 'org', handle: ORG_NAMES[ORG_A] }];
    h.level = { [SUBJECT]: 3 };
});

describe('the grantor\'s queue names the asking org only to a reader it is not withheld from', () => {
    it('the list: below the subject\'s level, an org\'s ask with no id, drawn as another org; at it, the org by id and label', async () => {
        expect((await listed(reader(2))).map(askerOf)).toEqual([WITHHELD]);
        expect((await listed(reader(3))).map(askerOf)).toEqual([NAMED]);
    });

    it('the by-id read (realtime hydration) answers as the list does, for the same reader', async () => {
        expect(askerOf((await wh.getWithdrawalRequest(ORG_B, requestId, reader(2)))!)).toEqual(WITHHELD);
        expect(askerOf((await wh.getWithdrawalRequest(ORG_B, requestId, reader(3)))!)).toEqual(NAMED);
    });

    it('warehouse:list_withdrawals reads as the dispatcher\'s session member', async () => {
        const run = async (user: unknown) => (await warehouseActions['warehouse:list_withdrawals']({ organizationId: ORG_B, user, status: 'open' } as never)) as Array<Parameters<typeof askerOf>[0]>;
        expect((await run(reader(2))).map(askerOf)).toEqual([WITHHELD]);
        expect((await run(reader(3))).map(askerOf)).toEqual([NAMED]);
    });

    it('a reader who cannot be placed is the narrowest: withheld', async () => {
        expect((await listed(null)).map(askerOf)).toEqual([WITHHELD]);
        expect(askerOf((await wh.getWithdrawalRequest(ORG_B, requestId, undefined))!)).toEqual(WITHHELD);
    });

    it('with nothing above anyone in our Intelligence, every reader is told the org', async () => {
        world.store.tables.intel_subjects = [];
        expect((await listed(reader(0))).map(askerOf)).toEqual([NAMED]);
        expect((await listed(null)).map(askerOf)).toEqual([NAMED]);
    });

    it('a failed sight read withholds every asker, even from a reader who clears them: never a name drawn on a guess', async () => {
        world.store.fail = (call) => (call.table === 'intel_subjects' ? { code: 'XX000', message: 'the read failed' } : null);
        expect((await listed(reader(3))).map(askerOf)).toEqual([WITHHELD]);
        expect(askerOf((await wh.getWithdrawalRequest(ORG_B, requestId, reader(3)))!)).toEqual(WITHHELD);
    });

    it('a member\'s own withdrawal is no org\'s ask and costs no sight read', async () => {
        world.store.tables.warehouse_requests = [];
        await wh.createWithdrawalRequest(ORG_B, U.bViewer, { stockId: STOCK.inScope, requestedQuantity: 2, reasonCategory: 'other', reasonNotes: null });
        world.store.calls.length = 0;
        const rows = await listed(reader(0));
        expect(rows.map(askerOf)).toEqual([{ orgAsk: false, requesterOrgId: null, requesterLabel: null, words: null }]);
        expect(world.store.calls.map((c) => c.table)).not.toContain('intel_subjects');
    });
});
