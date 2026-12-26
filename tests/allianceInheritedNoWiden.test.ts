// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// An inherited agreement never widens
// =============================================================================
// 035 gives every Active Alliance with live credentials two `inherited` agreements set to what its v15 feed sent the day
// before: every kind and word, places on, the org's own ceiling. On the fixture, such an agreement serves EXACTLY v15's
// output (accepted reports at or under the ceiling with no sync-restricted caveat, the open unclassified advisories, the
// live bulletins at or under the ceiling with their places) LESS the reports about our own members and Clients, and
// nothing else: the same records a manual key now gets. Each record kept out is ledgered with its reason.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/allianceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/allianceWorld')).commonOverrides(),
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

const { resetAllianceWorld, world, ORG_A, ORG_B, U } = await import('./fixtures/allianceWorld');
const fw = await import('./fixtures/allianceFeedWorld');
const alliances = await import('../lib/db/alliances');
const { serveFeed, _resetFeedKeyLimit } = await import('../lib/db/feedGate');
const { getPublicFeedData } = await import('../lib/db/system');
type FeedGateClient = import('../lib/db/feedGate').FeedGateClient;

async function allied(): Promise<void> {
    await alliances.sendAllianceRequest(ORG_A, ORG_B, 'Alliance', null, U.aSender);
    await alliances.respondToAllianceRequest(fw.pairRow().id as string, ORG_B, 'alliance', U.bSigner);
}
const serve = (key: string, org: string = ORG_A) => serveFeed(key, org, undefined, {
    client: world.store.client as unknown as FeedGateClient,
    getFeedData: (s, o, scope) => getPublicFeedData(s, o, scope),
});
const ids = (xs: unknown[]) => (xs as Array<{ id: string }>).map((x) => x.id).sort();
async function served(key: string) {
    const out = await serve(key);
    if (!out.ok) throw new Error(`expected a feed, got ${out.reason}`);
    return out.payload;
}
const table = (t: string) => world.store.tables[t] ?? [];

beforeEach(async () => {
    resetAllianceWorld();
    fw.seedFeedIntel();
    _resetFeedKeyLimit();
    // Records v15's feed never sent: above the ceiling (3), unverified, imported from a feed, an advisory with a caveat.
    table('intel_reports').push(
        fw.report('r-above', fw.SUBJECT.hostile, 'Raider', 4),
        fw.report('r-unverified', fw.SUBJECT.hostile, 'Raider', 0, { review_state: 'unverified' }),
        fw.report('r-imported', fw.SUBJECT.hostile, 'Raider', 0, { source_feed_id: 'feed-9', created_by_id: null }),
    );
    table('warrants').push(fw.advisory('w-caveated'));
    table('warrant_limiting_markers').push({ warrant_id: 'w-caveated', marker_id: 'm-noforn' });
    await allied();
    // The backfill's row, as 035 writes it for ORG_A's side.
    Object.assign(fw.agreementA()!, {
        state: 'live', inherited: true, signed_by: null, signed_at: null,
        send_advisories: true, send_reports: true, send_bulletins: true, send_places: true,
        report_words: ['hostile', 'caution', 'watch', 'unknown', 'clear', 'trusted'], ceiling: fw.ORG_CEILING,
    });
});

/** v15's output on this fixture, worked out by v15's rules, less our member's and our Client's subjects. */
const V15_LESS_OURS = {
    reports: ['r-clear', 'r-high', 'r-hostile', 'r-nocheck', 'r-watch'],
    warrants: ['w-1'],
    bulletins: ['b-1'],
};

describe('the inherited agreement', () => {
    it('serves v15\'s output less our members\' and Clients\' subjects, places kept, and nothing more', async () => {
        const feed = await served(fw.keyA());
        expect({ reports: ids(feed.reports), warrants: ids(feed.warrants), bulletins: ids(feed.bulletins) }).toEqual(V15_LESS_OURS);
        expect(feed.bulletins).toEqual([expect.objectContaining({ id: 'b-1', location: 'Port Olisar' })]);
        expect(feed._meta.maxShareableLevel).toBe(fw.ORG_CEILING);
    });

    it('is the same output a manual key of the same org gets', async () => {
        const viaAlliance = await served(fw.keyA());
        _resetFeedKeyLimit();
        const viaManual = await served(fw.manualKeyA());
        expect(viaAlliance.reports).toEqual(viaManual.reports);
        expect(viaAlliance.warrants).toEqual(viaManual.warrants);
        expect(viaAlliance.bulletins).toEqual(viaManual.bulletins);
    });

    it('ledgers what it kept back with its reason (the never-member rule, the ceiling, the caveat)', async () => {
        await served(fw.keyA());
        expect(fw.ledgerLines()).toEqual(expect.arrayContaining([
            'r-member:withheld:member', 'r-client:withheld:client', 'r-above:withheld:ceiling', 'r-caveat:withheld:caveat',
            'b-2:withheld:ceiling', 'w-caveated:withheld:caveat',
        ]));
        // What v15 never selected is not a record the feed considered: no line.
        expect(fw.ledgerLines().filter((l) => l.startsWith('r-unverified') || l.startsWith('r-imported'))).toEqual([]);
    });
});
