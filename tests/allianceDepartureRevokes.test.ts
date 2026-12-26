// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// An org leaving the platform leaves no partner key or feed live (lib/db/system.ts deleteOrganization ->
// lib/db/alliances/gone.ts allianceOrgGone)
// =============================================================================
// The REAL deleteOrganization against the two-org row store (tests/fixtures/allianceWorld.ts), which does not cascade.
// Once the pair rows cascade, a partner's key keeps no alliance and would be read as a manual key: none may be live when
// the org row goes. The partner's own ledger, member line and reading stay; its sharing row with the departed org ends.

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
vi.mock('../lib/storage', () => ({ purgeOrgMediaPrefix: async () => undefined }));
vi.mock('../lib/crypto.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/crypto.js')>()),
    encryptSecret: (v: string) => `enc:${v}`,
    decryptSecret: (v: string) => (v.startsWith('enc:') ? v.slice(4) : v),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAllianceWorld, world, ORG_A, ORG_B, U } = await import('./fixtures/allianceWorld');
const alliances = await import('../lib/db/alliances');
const { deleteOrganization } = await import('../lib/db/system');

const ORG_C = '33333333-3333-4333-8333-333333333333';
const table = (t: string) => world.store.tables[t];
const other = (org: string) => (org === ORG_A ? ORG_B : ORG_A);

/** A and B allied (Accept provisions a key and a feed in each org). Returns the pair's id. */
async function ally(): Promise<string> {
    await alliances.sendAllianceRequest(ORG_A, ORG_B, 'Alliance', null, U.aSender);
    const id = table('org_alliances')[0].id as string;
    await alliances.respondToAllianceRequest(id, ORG_B, true, U.bSigner);
    expect(table('org_alliances')[0].status).toBe('Active');
    expect(table('api_keys')).toHaveLength(2);
    expect(table('trusted_intel_feeds')).toHaveLength(2);
    return id;
}

/** What was live at the moment the org row's delete ran. */
function watchTheCascade(): { liveKeys: () => Array<Record<string, unknown>>; feeds: () => Array<Record<string, unknown>> } {
    let keys: Array<Record<string, unknown>> = [];
    let feeds: Array<Record<string, unknown>> = [];
    world.store.fail = (call) => {
        if (call.table === 'organizations' && call.verb === 'delete') {
            keys = table('api_keys').filter((k) => (k.revoked_at ?? null) === null).map((k) => ({ ...k }));
            feeds = table('trusted_intel_feeds').map((f) => ({ ...f }));
        }
        return null;
    };
    return { liveKeys: () => keys, feeds: () => feeds };
}

beforeEach(() => { resetAllianceWorld(); });

describe.each([['the target', ORG_B], ['the requester', ORG_A]] as const)('%s leaves the platform', (_who, departing) => {
    const partner = other(departing);

    it('every key and feed the pair provisioned, the PARTNER\'s included, is withdrawn before the org row goes', async () => {
        const id = await ally();
        const seen = watchTheCascade();
        await deleteOrganization(departing);
        expect(table('organizations').map((o) => o.id)).not.toContain(departing);
        // At the delete: no key of either side live, and the partner's poller holds no credential.
        expect(seen.liveKeys()).toEqual([]);
        expect(seen.feeds().filter((f) => f.organization_id === partner && f.api_key !== '')).toEqual([]);
        // The pair no longer names a credential (nothing for a later teardown to miss).
        expect(table('org_alliances').find((r) => r.id === id)).toMatchObject({
            org_a_api_key_id: null, org_b_api_key_id: null, org_a_feed_id: null, org_b_feed_id: null,
        });
    });

    it('a live key still stamped with the pair but named by no column (it would read as manual) is revoked too; a manual key and another pair\'s stay', async () => {
        const id = await ally();
        table('api_keys').push(
            { id: 'stamped', organization_id: partner, alliance_id: id, revoked_at: null, label: 'Alliance', key_hash: 'h1' },
            { id: 'manual', organization_id: partner, alliance_id: null, revoked_at: null, label: 'Manual', key_hash: 'h2' },
            { id: 'third', organization_id: partner, alliance_id: 'pair-with-c', revoked_at: null, label: 'Alliance', key_hash: 'h3' },
        );
        table('org_alliances').push({ id: 'pair-with-c', org_a_id: partner < ORG_C ? partner : ORG_C, org_b_id: partner < ORG_C ? ORG_C : partner, type: 'Alliance', status: 'Active', initiated_by: partner });
        const seen = watchTheCascade();
        await deleteOrganization(departing);
        expect(seen.liveKeys().map((k) => k.id).sort()).toEqual(['manual', 'third']);
    });

    it('fails closed: a key that cannot be revoked refuses the delete, and the org stays', async () => {
        await ally();
        world.store.fail = (call) => (call.table === 'api_keys' && call.verb === 'update' ? { code: 'XX000', message: 'boom' } : null);
        await expect(deleteOrganization(departing)).rejects.toThrow();
        expect(table('organizations').map((o) => o.id)).toContain(departing);
    });

    it('the partner\'s sharing row with it ends; its ledger, member line, reading and notes stay', async () => {
        const id = await ally();
        table('alliance_sharing').push(
            { id: 's-1', organization_id: partner, alliance_id: id, partner_org_id: departing, state: 'live', signed_at: '2026-10-01T00:00:00.000Z', withdrawn_at: null },
            { id: 's-2', organization_id: partner, alliance_id: null, partner_org_id: ORG_C, state: 'live', signed_at: '2026-10-01T00:00:00.000Z', withdrawn_at: null },
        );
        world.store.tables.alliance_share_ledger = [{ id: 1, organization_id: partner, partner_org_id: departing, outcome: 'sent' }];
        world.store.tables.alliance_member_lines = [{ organization_id: partner, partner_org_id: departing, line: 'Good people' }];
        table('diplomatic_health_ratings').push({ id: 'r-1', organization_id: partner, target_org_id: departing, reading: 'working_well' });
        world.store.tables.diplomatic_notes = [{ id: 'n-1', organization_id: partner, target_org_id: departing, content: 'Note' }];
        await deleteOrganization(departing);
        expect(table('alliance_sharing').find((s) => s.id === 's-1')).toMatchObject({ state: 'withdrawn' });
        expect(table('alliance_sharing').find((s) => s.id === 's-1')!.withdrawn_at).toEqual(expect.any(String));
        expect(table('alliance_sharing').find((s) => s.id === 's-2')).toMatchObject({ state: 'live', withdrawn_at: null });
        expect(table('alliance_share_ledger')).toHaveLength(1);
        expect(table('alliance_member_lines')).toHaveLength(1);
        expect(table('diplomatic_health_ratings')).toHaveLength(1);
        expect(table('diplomatic_notes')).toHaveLength(1);
        const partnerWrites = world.store.writes().filter((c) => c.preds.some((p) => p.col === 'organization_id' && p.val === partner));
        for (const c of partnerWrites) expect(['api_keys', 'trusted_intel_feeds', 'alliance_sharing']).toContain(c.table);
    });
});
