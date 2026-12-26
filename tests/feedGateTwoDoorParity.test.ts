// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// 16.0.6 perf: the scheduled pull's gate facts and the HTTP door judge one row alike
// =============================================================================
// The scheduled pull reads the partner's org row, its agreements and its readings of the chunk's orgs once per chunk
// (lib/db/sweeps/federationFacts.ts, at most 60 s old) and hands them to serveFeed; the HTTP door (an outside partner's call)
// reads each on the serve, unchanged. Both go through the same deciders (feedOrgVerdict, pairsVerdict, partnerOfPair,
// agreementVerdict, scopeVerdict), so for every state of the org, the pair, the agreement and the reading the two doors
// answer the same (served, refused and why, the payload, the ledger's lines), as dispatchAsMemberParity holds the browser and
// the bot alike. And the facts are used, not read around: the scheduled door sends none of those three reads itself.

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
const { signSharing } = await import('../lib/db/alliances/sharing');
const { serveFeed, _resetFeedKeyLimit } = await import('../lib/db/feedGate');
const { getPublicFeedData } = await import('../lib/db/system');
const { FederationRunFacts } = await import('../lib/db/sweeps/federationFacts');
type FeedGateClient = import('../lib/db/feedGate').FeedGateClient;
type Row = Record<string, unknown>;

const verified = (key: string) => {
    const row = world.store.tables.api_keys.find((k) => k.id === key);
    return { id: key, organization_id: String(row?.organization_id ?? ORG_A), alliance_id: (row?.alliance_id as string | null | undefined) ?? null };
};
const deps = () => ({
    client: world.store.client as unknown as FeedGateClient,
    getFeedData: (s: string | undefined, o: string, scope: import('../lib/db/feedScope').FeedScope) => getPublicFeedData(s, o, scope),
});
/** ORG_B's chunk as the scheduled pull builds it: its feed of ORG_A. */
const pullFacts = () => {
    const feed = world.store.tables.trusted_intel_feeds.find((f) => f.organization_id === ORG_B && f.partner_organization_id === ORG_A)!;
    return new FederationRunFacts([ORG_B], new Map([[ORG_B, [{ id: String(feed.id), organization_id: ORG_B, partner_organization_id: ORG_A, last_synced_at: null }]]])).forOrg(ORG_B)!.pull.gate;
};
const GATE_TABLES = ['organizations', 'alliance_sharing', 'diplomatic_health_ratings'];
const ledger = () => fw.ledgerLines();

/** One serve through each door: what it answered, the ledger lines it wrote, and the gate reads it sent itself. */
async function bothDoors(key: string) {
    const run = async (facts: ReturnType<typeof pullFacts> | undefined) => {
        _resetFeedKeyLimit();
        world.store.tables.alliance_share_ledger = [];
        const gateFacts = facts;
        if (gateFacts) {
            // Read the chunk's facts first (as the run's first pull would), then count only what the serve itself sends.
            await gateFacts.org(ORG_A);
            await gateFacts.agreement(ORG_A, String(fw.pairRow().id));
            await gateFacts.reading(ORG_A, ORG_B);
        }
        const from = world.store.calls.length;
        const out = await serveFeed(verified(key), ORG_A, undefined, gateFacts ? { ...deps(), facts: gateFacts } : deps());
        const ownReads = world.store.calls.slice(from).filter((c) => c.verb === 'select' && GATE_TABLES.includes(c.table)).map((c) => c.table);
        return { out, lines: ledger(), ownReads };
    };
    const http = await run(undefined);
    const pull = await run(pullFacts());
    return { http, pull };
}

beforeEach(async () => {
    resetAllianceWorld();
    fw.seedFeedIntel();
    await alliances.sendAllianceRequest(ORG_A, ORG_B, 'Alliance', null, U.aSender);
    await alliances.respondToAllianceRequest(fw.pairRow().id as string, ORG_B, 'alliance', U.bSigner);
    await signSharing(ORG_A, ORG_B, undefined, U.aSigner);
});

const agreementA = (): Row => fw.agreementA()!;
const orgA = (): Row => world.store.tables.organizations.find((o) => o.id === ORG_A)!;
const CASES: Array<[string, () => void]> = [
    ['a live agreement, no reading', () => undefined],
    ['our reading of them is Avoid', () => { world.store.tables.diplomatic_health_ratings.push({ id: 'dr-1', organization_id: ORG_A, target_org_id: ORG_B, reading: 'avoid' }); }],
    ['our reading of them is Trusted', () => { world.store.tables.diplomatic_health_ratings.push({ id: 'dr-1', organization_id: ORG_A, target_org_id: ORG_B, reading: 'trusted' }); }],
    ['two readings where one is allowed', () => {
        world.store.tables.diplomatic_health_ratings.push({ id: 'dr-1', organization_id: ORG_A, target_org_id: ORG_B, reading: 'avoid' }, { id: 'dr-2', organization_id: ORG_A, target_org_id: ORG_B, reading: 'trusted' });
    }],
    ['the agreement unsigned', () => { agreementA().state = 'unsigned'; }],
    ['the agreement withdrawn', () => { agreementA().state = 'withdrawn'; }],
    ['the agreement naming another partner', () => { agreementA().partner_org_id = '99999999-9999-4999-8999-999999999999'; }],
    ['the agreement malformed', () => { agreementA().report_words = ['not-a-word']; }],
    ['no agreement at all', () => { world.store.tables.alliance_sharing = world.store.tables.alliance_sharing.filter((r) => r.organization_id !== ORG_A); }],
    ['two agreements where one is allowed', () => { world.store.tables.alliance_sharing.push({ ...agreementA(), id: 'dup-agreement' }); }],
    ['the pair dissolved', () => { fw.pairRow().status = 'Dissolved'; }],
    ['the source org suspended by the operator', () => { orgA().suspended_at = '2026-12-01T00:00:00.000Z'; }],
    ['the source org deleted', () => { orgA().subscription_status = 'deleted'; }],
    ['Intelligence switched off', () => { orgA().features = { intel: { enabled: false } }; }],
    ['Alliances switched off', () => { orgA().features = { alliances: { enabled: false } }; }],
    ['the source org gone', () => { world.store.tables.organizations = world.store.tables.organizations.filter((o) => o.id !== ORG_A); }],
];

describe('the HTTP door and the scheduled pull answer the same for every state of the gate', () => {
    it.each(CASES)('%s', async (label, set) => {
        set();
        const { http, pull } = await bothDoors(fw.keyA());
        expect(pull.out).toEqual(http.out);
        expect(pull.lines).toEqual(http.lines);
        // The HTTP door reads each fact itself; the pull reads none it holds. A row the chunk does not hold (the source org
        // gone) it reads as the door does, so a missing fact is never taken for a refusal or a pass.
        expect(http.ownReads.length).toBeGreaterThan(0);
        if (label === 'the source org gone') expect(pull.ownReads).toEqual(http.ownReads);
        else expect(pull.ownReads.length).toBeLessThan(http.ownReads.length);
    });

    it('a manual key of the source org: the same feed on both doors, its org row from the facts', async () => {
        const { http, pull } = await bothDoors(fw.manualKeyA());
        expect(http.out.ok).toBe(true);
        expect(pull.out).toEqual(http.out);
        expect(pull.ownReads).toEqual([]);
    });
});

describe('a fact the chunk does not hold is read by the serve itself', () => {
    it('a set read that failed: the pull reads each fact as the HTTP door does, and answers alike', async () => {
        world.store.fail = (c) => (c.verb === 'select' && GATE_TABLES.includes(c.table) && (c.columns ?? '').match(/^(id, subscription_status|organization_id, alliance_id|organization_id, target_org_id)/) ? { code: '57014', message: 'timeout' } : null);
        const { http, pull } = await bothDoors(fw.keyA());
        expect(pull.out).toEqual(http.out);
        expect(pull.ownReads).toEqual(http.ownReads);
    });
});
