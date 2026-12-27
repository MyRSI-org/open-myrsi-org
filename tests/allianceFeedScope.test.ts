// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The feed's scope
// =============================================================================
// The REAL serve path (serveFeed -> resolveFeedScope -> getPublicFeedData -> the ledger) over the two-org row store.
// An alliance key (stamped with its alliance, OR named by a pair's credential column) serves only under its org's live
// agreement with that partner: only the kinds, report words and ceiling it sends, places cut when they are off, a
// sync-restricted caveat never. A report whose subject is our live member or Client is never served on ANY key, a manual
// key included; a manual key keeps the org's ceiling and nothing else of an agreement.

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
const { serveFeed, _resetFeedKeyLimit } = await import('../lib/db/feedGate');
const { getPublicFeedData } = await import('../lib/db/system');
type FeedGateClient = import('../lib/db/feedGate').FeedGateClient;

beforeEach(() => {
    resetAllianceWorld();
    fw.seedFeedIntel();
    _resetFeedKeyLimit();
});

let reads = 0;
/** The key row as verifyApiKey accepts it (id, org and alliance stamp), read from the store at the serve. */
const verified = (key: string) => {
    const row = world.store.tables.api_keys.find((k) => k.id === key);
    return { id: key, organization_id: String(row?.organization_id ?? ORG_A), alliance_id: (row?.alliance_id as string | null | undefined) ?? null };
};
const deps = () => ({
    client: world.store.client as unknown as FeedGateClient,
    getFeedData: (s: string | undefined, o: string, scope: import('../lib/db/feedScope').FeedScope) => { reads++; return getPublicFeedData(s, o, scope); },
});
// Both doors (the HTTP feed and the same-platform sync) hand serveFeed the row verifyApiKey accepted.
const serve = (key: string) => serveFeed(verified(key), ORG_A, undefined, deps());
/** The id alone (resolveFeedScope reads the key): the verdict the verified row must equal. */
const serveById = (key: string) => serveFeed(key, ORG_A, undefined, deps());
const ids = (xs: unknown[]) => (xs as Array<{ id: string }>).map((x) => x.id).sort();
async function served(key: string) {
    const out = await serve(key);
    if (!out.ok) throw new Error(`expected a feed, got ${out.reason}`);
    return out.payload;
}

describe('a bulletin raised without "Share with allies" leaves by no key', () => {
    const HOME = [false, null].map((shared, i) => ({ ...fw.bulletin(`b-home-${i}`, 0, null), shared_with_allies: shared }));

    it('a manual key: not served', async () => {
        world.store.tables.intel_bulletins.push(...HOME);
        expect(ids((await served(fw.manualKeyA())).bulletins)).toEqual(['b-1']);
    });
});

describe('Never our member\'s or Client\'s subject, on ANY key', () => {
    it('a manual key: the member and the Client are withheld, the org\'s ceiling kept, no ledger', async () => {
        const feed = await served(fw.manualKeyA());
        expect(ids(feed.reports)).toEqual(['r-clear', 'r-high', 'r-hostile', 'r-nocheck', 'r-watch']);
        expect(feed.bulletins).toEqual([expect.objectContaining({ id: 'b-1', location: 'Port Olisar' })]);
        expect(feed._meta.maxShareableLevel).toBe(fw.ORG_CEILING);
        expect(world.store.tables.alliance_share_ledger).toEqual([]);
    });

    it('by the wire\'s handle alone too (a Person report with no subject), and a member who left is no longer ours', async () => {
        world.store.tables.intel_reports.push(fw.report('r-target-only', null, 'RUIZ'));
        world.store.tables.users.find((u) => u.id === U.aSender)!.departed_at = '2026-10-01T00:00:00.000Z';
        const feed = await served(fw.manualKeyA());
        expect(ids(feed.reports)).toContain('r-member');
        expect(ids(feed.reports)).not.toContain('r-target-only');
        expect(ids(feed.reports)).not.toContain('r-client');
    });

    // An officer may move a report filed under a misspelled handle to the right subject.
    it('a moved report is sent under the handle of the subject it is on, and the rule is judged on that one, never the handle as filed', async () => {
        world.store.tables.intel_reports.push(
            fw.report('r-moved', fw.SUBJECT.hostile, 'Raidr'),
            // Filed under a member's handle by mistake, now on a stranger; and the other way round.
            fw.report('r-moved-off-ours', fw.SUBJECT.watch, 'halvorsen'),
            fw.report('r-moved-onto-ours', fw.SUBJECT.member, 'Raider'),
        );
        const feed = await served(fw.manualKeyA());
        const wire = new Map((feed.reports as Array<{ id: string; target_id: string }>).map((r) => [r.id, r.target_id]));
        expect([wire.get('r-moved'), wire.get('r-moved-off-ours'), wire.has('r-moved-onto-ours')]).toEqual(['Raider', 'Lurker', false]);
        expect(JSON.stringify(feed)).not.toMatch(/Raidr\b|halvorsen/i);
    });

    it('a read the rule needs that fails serves nothing (the feed\'s one opaque error)', async () => {
        world.store.fail = (c) => (c.table === 'users' ? { code: '08006', message: 'connection failure' } : null);
        await expect(serve(fw.manualKeyA())).rejects.toThrow(/^Feed temporarily unavailable$/);
    });
});

// Sweep. An advisory whose target handle is our live member's or Client's, and a bulletin whose subject is, are withheld
// on every key the way such a report is, with their line on an alliance key; a bulletin's subject never rides the wire.
describe('Never about our member or Client, on ANY key', () => {
    const seedOurPeopleRecords = () => {
        const t = world.store.tables;
        t.warrants.push({ ...fw.advisory('w-member'), target_rsi_handle: 'HALVORSEN' }, { ...fw.advisory('w-client'), target_rsi_handle: 'ruiz' });
        t.intel_bulletins.push(
            { ...fw.bulletin('b-member', 0, null), subject_id: fw.SUBJECT.member, subject_kind: 'person', subject_handle: 'halvorsen' },
            { ...fw.bulletin('b-client', 0, null), subject_id: null, subject_kind: 'person', subject_handle: 'Ruiz' },
            { ...fw.bulletin('b-raider', 0, null), subject_id: fw.SUBJECT.hostile, subject_kind: 'person', subject_handle: 'Raider' },
        );
    };

    it('a manual key: the advisory on our member\'s or Client\'s handle and the bulletin about them are withheld; the rest served, no subject on the wire', async () => {
        seedOurPeopleRecords();
        const feed = await served(fw.manualKeyA());
        expect(ids(feed.warrants)).toEqual(['w-1']);
        expect(ids(feed.bulletins)).toEqual(['b-1', 'b-raider']);
        for (const b of feed.bulletins as Array<Record<string, unknown>>) {
            expect(Object.keys(b).filter((k) => k.startsWith('subject'))).toEqual([]);
        }
    });
});

// 16.0.6 perf: the verified row stands in for the scope's own read of the key. Every verdict is the one the id alone
// reaches (resolveFeedScope), the key is not read again, and a row of another org is refused.
describe('the verified key row: the same verdict as the id, without reading the key again', () => {
    const verdict = async (serveIt: (k: string) => ReturnType<typeof serve>, key: string) => {
        _resetFeedKeyLimit();
        const out = await serveIt(key);
        return out.ok ? { ok: true, reports: ids(out.payload.reports), warrants: ids(out.payload.warrants), bulletins: ids(out.payload.bulletins) } : out;
    };
    const both = async (key: string) => {
        const before = world.store.calls.length;
        const byRow = await verdict(serve, key);
        const keyReads = world.store.calls.slice(before).filter((c) => c.table === 'api_keys').length;
        world.store.tables.alliance_share_ledger = [];
        const byId = await verdict(serveById, key);
        return { byRow, byId, keyReads };
    };

    it('a verified row of another org is refused, never served under ours', async () => {
        _resetFeedKeyLimit();
        const row = { ...verified(fw.manualKeyA()), organization_id: ORG_B };
        expect(await serveFeed(row, ORG_A, undefined, deps())).toEqual({ ok: false, reason: 'no_agreement' });
    });
});
