// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Withdrawing sharing
// =============================================================================
// The kill switch: both keys revoked FIRST (as their owning orgs), then both agreements withdrawn. The rows and the ledger
// are kept, the alliance stays Active, both timelines say so, and neither feed serves again. Signing again issues new keys.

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
const { signSharing, withdrawSharing } = await import('../lib/db/alliances/sharing');
const { ALLIANCE_WORDS } = await import('../lib/alliances');

beforeEach(async () => {
    resetAllianceWorld();
    fw.seedFeedIntel();
    _resetFeedKeyLimit();
    await allied();
    await signSharing(ORG_A, ORG_B, undefined, U.aSigner);
    await signSharing(ORG_B, ORG_A, undefined, U.bSigner);
    await served(fw.keyA());
});

const keyRow = (id: string) => table('api_keys').find((k) => k.id === id)!;

describe('withdraw', () => {
    it('revokes BOTH keys before either agreement is touched', async () => {
        const [a, b] = [fw.keyA(), fw.keyB()];
        const mark = world.store.calls.length;
        await withdrawSharing(ORG_A, ORG_B, U.aSigner);
        const after = world.store.calls.slice(mark).filter((c) => c.verb === 'update').map((c) => c.table);
        const lastKey = after.lastIndexOf('api_keys');
        expect(after.filter((t) => t === 'api_keys').length).toBeGreaterThanOrEqual(2);
        expect(after.indexOf('alliance_sharing')).toBeGreaterThan(lastKey);
        expect(keyRow(a).revoked_at).toBeTruthy();
        expect(keyRow(b).revoked_at).toBeTruthy();
    });

    it('keys stay revoked when the agreements could not be written (the keys were first)', async () => {
        const [a, b] = [fw.keyA(), fw.keyB()];
        world.store.fail = (c) => (c.table === 'alliance_sharing' && c.verb === 'update' ? { code: '08006', message: 'connection failure' } : null);
        await expect(withdrawSharing(ORG_A, ORG_B, U.aSigner)).rejects.toThrow();
        expect(keyRow(a).revoked_at).toBeTruthy();
        expect(keyRow(b).revoked_at).toBeTruthy();
    });

    it('keeps the rows and the ledger, withdraws both agreements, and the alliance stays Active', async () => {
        const ledger = table('alliance_share_ledger').length;
        expect(ledger).toBeGreaterThan(0);
        await withdrawSharing(ORG_A, ORG_B, U.aSigner);
        const rows = table('alliance_sharing');
        expect(rows).toHaveLength(2);
        for (const r of rows) expect(r).toMatchObject({ state: 'withdrawn', withdrawn_at: expect.any(String) });
        expect(table('alliance_share_ledger').length).toBe(ledger);
        expect(fw.pairRow()).toMatchObject({ status: 'Active', type: 'Alliance' });
    });

    it('goes on both timelines, and only the withdrawing org\'s member is named as the actor', async () => {
        await withdrawSharing(ORG_A, ORG_B, U.aSigner);
        const lines = table('diplomatic_events').filter((e) => (e.payload as { sharing?: string })?.sharing === 'withdrawn');
        expect(lines.map((e) => `${String(e.organization_id)}>${String(e.target_org_id)}:${String(e.actor_user_id)}`).sort())
            .toEqual([`${ORG_A}>${ORG_B}:${U.aSigner}`, `${ORG_B}>${ORG_A}:null`].sort());
    });

    it('neither feed serves afterwards: the old keys are revoked, and neither agreement is live', async () => {
        const [a, b] = [fw.keyA(), fw.keyB()];
        await withdrawSharing(ORG_A, ORG_B, U.aSigner);
        expect(await serve(a)).toEqual({ ok: false, reason: 'no_agreement' });
        expect(await serve(b, ORG_B)).toEqual({ ok: false, reason: 'no_agreement' });
        expect(keyRow(a).revoked_at && keyRow(b).revoked_at).toBeTruthy();
    });

    it('with nothing left to withdraw it is NO_AGREEMENT in words, and nothing is written', async () => {
        await withdrawSharing(ORG_A, ORG_B, U.aSigner);
        const before = world.store.writes().length;
        await expect(withdrawSharing(ORG_A, ORG_B, U.aSigner)).rejects.toMatchObject({ clientCode: 'NO_AGREEMENT', message: ALLIANCE_WORDS.NO_AGREEMENT.words });
        expect(world.store.writes().length).toBe(before);
    });
});

describe('the notice', () => {
    const told = (org: string) => world.store.tables.notifications
        .filter((n) => n.type === 'alliance_sharing_withdrawn' && n.organization_id === org).map((n) => n.user_id as number).sort((x, y) => x - y);

    it('both orgs\' signers and intel officers are told, each in their own tenant; never the member who withdrew it, never a Client', async () => {
        (world.grants as Record<number, string[]>)[U.aSender] = ['alliance:manage', 'intel:manage'];
        (world.grants as Record<number, string[]>)[U.bViewer] = ['alliance:view', 'intel:manage'];
        world.holderCalls = [];
        await withdrawSharing(ORG_A, ORG_B, U.aSigner);
        expect(told(ORG_A)).toEqual([U.aSender]);
        expect(told(ORG_B)).toEqual([U.bSigner, U.bSigner2, U.bViewer]);
        const asked = world.holderCalls.filter((c) => c.permission === 'alliance:sign' || c.permission === 'intel:manage').map((c) => `${c.org === ORG_A ? 'A' : 'B'}:${c.permission}`).sort();
        expect(asked).toEqual(['A:alliance:sign', 'A:intel:manage', 'B:alliance:sign', 'B:intel:manage']);
    });

    it('fyi, generic and fixed: no scope, no reason, no partner name', async () => {
        await withdrawSharing(ORG_A, ORG_B, U.aSigner);
        const sent = world.notifies.filter((n) => n.type === 'alliance_sharing_withdrawn');
        expect(sent.length).toBe(2);
        for (const n of sent) {
            expect(n).toMatchObject({ kind: 'fyi', category: 'org_business', title: 'Intel sharing withdrawn', body: 'Intel sharing with a partner org has been withdrawn.' });
            expect(JSON.stringify(n)).not.toMatch(/Crimson|Azure|ceiling|report_words|sendBulletins/i);
        }
    });

    it('a notice that cannot be sent never undoes or fails the withdrawal', async () => {
        world.spineDown = true;
        await expect(withdrawSharing(ORG_A, ORG_B, U.aSigner)).resolves.toMatchObject({ state: 'withdrawn' });
        expect(table('alliance_sharing').every((r) => r.state === 'withdrawn')).toBe(true);
    });
});

describe('signing again after a withdrawal', () => {
    it('issues NEW keys, stamped with the alliance; ours serves, theirs waits for their own signature', async () => {
        const old = [fw.keyA(), fw.keyB()];
        await withdrawSharing(ORG_A, ORG_B, U.aSigner);
        await signSharing(ORG_A, ORG_B, undefined, U.aSigner);
        const fresh = [fw.keyA(), fw.keyB()];
        expect(fresh.every((k) => k && !old.includes(k))).toBe(true);
        for (const k of fresh) expect({ alliance: keyRow(k).alliance_id, revoked: keyRow(k).revoked_at ?? null }).toEqual({ alliance: fw.pairRow().id, revoked: null });
        _resetFeedKeyLimit();
        expect((await serve(fw.keyA())).ok).toBe(true);
        expect(await serve(fw.keyB(), ORG_B)).toEqual({ ok: false, reason: 'no_agreement' });
    });

    it('names the partner on both new feeds, so a block on the partner covers the reissued feed: the pull leaves it alone', async () => {
        const { readBlockedSources } = await import('../lib/db/intel/reads/common');
        const { federationPullForOrg } = await import('../lib/db/sweeps/federation');
        await withdrawSharing(ORG_A, ORG_B, U.aSigner);
        await signSharing(ORG_B, ORG_A, undefined, U.bSigner); // their signature reissues the keys and the feeds
        const p = fw.pairRow();
        const ours = table('trusted_intel_feeds').find((f) => f.id === p.org_a_feed_id)!;
        const theirs = table('trusted_intel_feeds').find((f) => f.id === p.org_b_feed_id)!;
        expect([ours.organization_id, ours.partner_organization_id]).toEqual([ORG_A, ORG_B]);
        expect([theirs.organization_id, theirs.partner_organization_id]).toEqual([ORG_B, ORG_A]);
        // The row store mints ids that are not uuids, and the block list reads uuids only.
        const feedId = 'cccccccc-0000-4000-8000-000000000002';
        ours.id = feedId;
        p.org_a_feed_id = feedId;
        (world.store.tables.intel_source_tiers ??= []).push({ id: 't-1', organization_id: ORG_A, partner_organization_id: ORG_B, feed_id: null, tier: 'blocked' });
        expect((await readBlockedSources(ORG_A)).feedIds).toContain(feedId);
        const pulled: string[] = [];
        const tick = await federationPullForOrg(ORG_A, Date.now(), Date.now() + 600_000, async (_o, f) => { pulled.push(f); return { outcome: 'ok' as const }; }, []);
        expect(pulled).not.toContain(feedId);
        expect(tick.blocked).toBeGreaterThan(0);
    });
});
