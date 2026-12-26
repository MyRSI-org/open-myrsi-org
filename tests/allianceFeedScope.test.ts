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
const alliances = await import('../lib/db/alliances');
const { signSharing, setSharing } = await import('../lib/db/alliances/sharing');
const { serveFeed, _resetFeedKeyLimit } = await import('../lib/db/feedGate');
const { getPublicFeedData } = await import('../lib/db/system');
type FeedGateClient = import('../lib/db/feedGate').FeedGateClient;

beforeEach(() => {
    resetAllianceWorld();
    fw.seedFeedIntel();
    _resetFeedKeyLimit();
});

async function allied(): Promise<void> {
    await alliances.sendAllianceRequest(ORG_A, ORG_B, 'Alliance', null, U.aSender);
    await alliances.respondToAllianceRequest(fw.pairRow().id as string, ORG_B, 'alliance', U.bSigner);
}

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

describe('an alliance key serves only under a live agreement', () => {
    it('an UNSIGNED agreement (as Accept leaves it) serves nothing: no feed read, no ledger line', async () => {
        await allied();
        reads = 0;
        expect(await serve(fw.keyA())).toEqual({ ok: false, reason: 'no_agreement' });
        expect(reads).toBe(0);
        expect(fw.ledgerLines()).toEqual([]);
    });

    it('a key named ONLY by a credential column is an alliance key (its stamp cleared, still nothing while unsigned); a manual key is not', async () => {
        await allied();
        world.store.tables.api_keys.find((k) => k.id === fw.keyA())!.alliance_id = null;
        expect(await serve(fw.keyA())).toEqual({ ok: false, reason: 'no_agreement' });
        expect((await served(fw.manualKeyA())).countReports).toBeGreaterThan(0);
    });

    it('a pair that is no longer an Active Alliance serves nothing, even with the agreement live', async () => {
        await allied();
        await signSharing(ORG_A, ORG_B, undefined, U.aSigner);
        expect((await serve(fw.keyA())).ok).toBe(true);
        fw.pairRow().status = 'Dissolved';
        expect(await serve(fw.keyA())).toEqual({ ok: false, reason: 'no_agreement' });
    });

    it('a pair naming our key in the PARTNER\'s column is refused', async () => {
        await allied();
        await signSharing(ORG_A, ORG_B, undefined, U.aSigner);
        const p = fw.pairRow();
        [p.org_a_api_key_id, p.org_b_api_key_id] = [p.org_b_api_key_id, p.org_a_api_key_id];
        expect(await serve(p.org_b_api_key_id as string)).toEqual({ ok: false, reason: 'no_agreement' });
    });
});

describe('a signed agreement at NEW_AGREEMENT', () => {
    beforeEach(async () => {
        await allied();
        await signSharing(ORG_A, ORG_B, undefined, U.aSigner);
    });

    it('sends reports on hostile and watch subjects at ceiling 0 and advisories, no bulletins, and ledgers every record with its reason', async () => {
        const feed = await served(fw.keyA());
        expect(ids(feed.reports)).toEqual(['r-hostile', 'r-watch']);
        expect(ids(feed.warrants)).toEqual(['w-1']);
        expect(feed.bulletins).toEqual([]);
        expect(feed._meta.maxShareableLevel).toBe(0);
        expect(fw.ledgerLines()).toEqual([
            'b-1:withheld:kind_off', 'b-2:withheld:kind_off',
            'r-caveat:withheld:caveat', 'r-clear:withheld:word_off', 'r-client:withheld:client', 'r-high:withheld:ceiling',
            'r-hostile:sent:null', 'r-member:withheld:member', 'r-nocheck:withheld:word_off', 'r-watch:sent:null',
            'w-1:sent:null',
        ]);
    });

    it('kinds switched off are withheld kind_off; bulletins on with places off are sent with the place cut', async () => {
        await setSharing(ORG_A, ORG_B, { sendReports: false, sendAdvisories: false, sendBulletins: true }, U.aSigner);
        const feed = await served(fw.keyA());
        expect(feed.reports).toEqual([]);
        expect(feed.warrants).toEqual([]);
        expect(feed.bulletins).toEqual([expect.objectContaining({ id: 'b-1', location: null })]);
        expect(fw.ledgerLines()).toEqual(expect.arrayContaining([
            'b-1:sent:places_stripped', 'b-2:withheld:ceiling', 'r-hostile:withheld:kind_off', 'w-1:withheld:kind_off',
        ]));
    });

    it('places on keep the bulletin\'s place', async () => {
        await setSharing(ORG_A, ORG_B, { sendBulletins: true, sendPlaces: true }, U.aSigner);
        expect((await served(fw.keyA())).bulletins).toEqual([expect.objectContaining({ id: 'b-1', location: 'Port Olisar' })]);
        expect(fw.ledgerLines()).toContain('b-1:sent:null');
    });

    it('the words: every word sends a subject not yet checked; a narrowed set withholds it', async () => {
        await setSharing(ORG_A, ORG_B, { reportWords: ['clear'] }, U.aSigner);
        expect(ids((await served(fw.keyA())).reports)).toEqual(['r-clear']);
        _resetFeedKeyLimit();
        await setSharing(ORG_A, ORG_B, { reportWords: ['hostile', 'caution', 'watch', 'unknown', 'clear', 'trusted'] }, U.aSigner);
        expect(ids((await served(fw.keyA())).reports)).toEqual(['r-clear', 'r-hostile', 'r-nocheck', 'r-watch']);
    });

    it('the ceiling: the agreement\'s, never above the org\'s own (lowered after the agreement was set)', async () => {
        await setSharing(ORG_A, ORG_B, { ceiling: 2 }, U.aSigner);
        expect(ids((await served(fw.keyA())).reports)).toContain('r-high');
        _resetFeedKeyLimit();
        world.store.tables.settings.find((s) => s.key === 'intelSharingConfig')!.value = { maxShareableClearance: 1 };
        const feed = await served(fw.keyA());
        expect(ids(feed.reports)).not.toContain('r-high');
        expect(feed._meta.maxShareableLevel).toBe(1);
    });

    it('a sync-restricted caveat never leaves, whatever the scope', async () => {
        await setSharing(ORG_A, ORG_B, { reportWords: ['hostile', 'caution', 'watch', 'unknown', 'clear', 'trusted'], ceiling: 3 }, U.aSigner);
        expect(ids((await served(fw.keyA())).reports)).not.toContain('r-caveat');
        expect(fw.ledgerLines()).toContain('r-caveat:withheld:caveat');
    });
});

describe('the report wire: the v15 shape, the subject\'s internal id stays home', () => {
    const WIRE = ['affiliated_org', 'classification_level', 'created_at', 'id', 'limiting_markers', 'subject_type', 'summary', 'tags', 'target_id', 'threat_level'];
    it('on an alliance key and on a manual key, every served report carries exactly the v15 keys (no subject_id)', async () => {
        await allied();
        await signSharing(ORG_A, ORG_B, undefined, U.aSigner);
        for (const key of [fw.keyA(), fw.manualKeyA()]) {
            _resetFeedKeyLimit();
            const reports = (await served(key)).reports as Array<Record<string, unknown>>;
            expect(reports.length).toBeGreaterThan(0);
            for (const r of reports) expect(Object.keys(r).sort()).toEqual(WIRE);
        }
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

    it('an alliance key sending everything: each is withheld member or client, with its line; a member who left is no longer ours', async () => {
        seedOurPeopleRecords();
        await allied();
        await signSharing(ORG_A, ORG_B, undefined, U.aSigner);
        await setSharing(ORG_A, ORG_B, { sendBulletins: true, sendPlaces: true }, U.aSigner);
        _resetFeedKeyLimit();
        const feed = await served(fw.keyA());
        expect(ids(feed.warrants)).toEqual(['w-1']);
        expect(ids(feed.bulletins)).toEqual(['b-1', 'b-raider']);
        expect(fw.ledgerLines()).toEqual(expect.arrayContaining([
            'w-member:withheld:member', 'w-client:withheld:client', 'b-member:withheld:member', 'b-client:withheld:client',
            'w-1:sent:null', 'b-raider:sent:null',
        ]));
        world.store.tables.users.find((u) => u.id === U.aSender)!.departed_at = '2026-10-01T00:00:00.000Z';
        _resetFeedKeyLimit();
        expect(ids((await served(fw.manualKeyA())).warrants)).toEqual(['w-1', 'w-member']);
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

    it("manual, unsigned, live, stamp cleared, no longer Active, our key in the partner's column: each verdict equal, no key read", async () => {
        const cases: Array<{ name: string; key: () => string; setup?: () => void | Promise<void> }> = [
            { name: 'manual', key: fw.manualKeyA },
            { name: 'unsigned', key: fw.keyA, setup: allied },
            { name: 'live', key: fw.keyA, setup: () => signSharing(ORG_A, ORG_B, undefined, U.aSigner).then(() => undefined) },
            { name: 'stamp cleared', key: fw.keyA, setup: () => { world.store.tables.api_keys.find((k) => k.id === fw.keyA())!.alliance_id = null; } },
            { name: 'not Active', key: fw.keyA, setup: () => { fw.pairRow().status = 'Dissolved'; } },
            {
                name: 'partner column', key: () => fw.pairRow().org_b_api_key_id as string, setup: () => {
                    const p = fw.pairRow();
                    [p.org_a_api_key_id, p.org_b_api_key_id] = [p.org_b_api_key_id, p.org_a_api_key_id];
                },
            },
        ];
        const seen = new Set<string>();
        for (const c of cases) {
            await c.setup?.();
            const { byRow, byId, keyReads } = await both(c.key());
            expect(byRow, c.name).toEqual(byId);
            expect(keyReads, c.name).toBe(0);
            seen.add(JSON.stringify(byRow.ok));
        }
        // The cases reach both a feed and a refusal, so the parity is not vacuous.
        expect(seen).toEqual(new Set(['true', 'false']));
    });

    it('a verified row of another org is refused, never served under ours', async () => {
        _resetFeedKeyLimit();
        const row = { ...verified(fw.manualKeyA()), organization_id: ORG_B };
        expect(await serveFeed(row, ORG_A, undefined, deps())).toEqual({ ok: false, reason: 'no_agreement' });
    });

    it('a row that does not say whether it is stamped is read as the id is (never taken as unstamped)', async () => {
        await allied();
        _resetFeedKeyLimit();
        const row = { id: fw.keyA(), organization_id: ORG_A } as unknown as Parameters<typeof serveFeed>[0];
        expect(await serveFeed(row, ORG_A, undefined, deps())).toEqual({ ok: false, reason: 'no_agreement' });
        expect(world.store.calls.filter((c) => c.table === 'api_keys' && c.verb === 'select')).not.toEqual([]);
    });
});
