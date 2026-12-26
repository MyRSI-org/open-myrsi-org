// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

// =============================================================================
// Wave 5: the sweeps' keyset listings end on an exact count instead of reading an empty last page
// =============================================================================
// Five listings read on until a page came back EMPTY: the Government switches (orgGate listGovernmentOnOrgIds), the orgs the module
// sweeps tick (orgGate listModuleOrgSets), the feeds federation_pull may pull (listPullableFeeds), the gateway's enabled links
// (listEnabledGatewayLinks) and the orgs with a LiveKit (commsCut orgsWithLiveKit). Under 500 rows that is a page, then the empty
// page: two requests where one would do, on every tick of jobs that run every minute.
//
// Now the FIRST page asks `{ count: 'exact' }` beside its rows, and a first page answering exactly as many rows as its count is the
// whole listing (lib/db/keysetRead.ts firstPageWhole): one statement, one snapshot. Anything else reads on to an empty page as before:
// a page the server's max-rows trimmed (rows fewer than the count), a missing or invalid count, more rows than the count. A short
// page is never the end, and a later page's count is never asked or trusted (a row inserted between pages lands anywhere in a
// keyset's order: tests/keysetReadInserts.test.ts).
//
// Measured (fakePostgrest, each FakeCall one request): a listing one page holds costs 1 statement, was 2.
// =============================================================================

const h = vi.hoisted(() => ({
    fake: null as unknown as FakePostgrest,
    edit: null as null | { table: string; fn: (answer: Record<string, unknown>) => Record<string, unknown> },
}));

/** Each builder the client hands out, its answer passed through `h.edit` when one is set for its table (a count dropped or bent). */
function edited(b: Record<string, unknown>, table: string): unknown {
    return new Proxy(b, {
        get(target, prop) {
            const v = target[prop as string];
            if (prop === 'then') {
                return (onF: (x: unknown) => unknown, onR?: (e: unknown) => unknown) => (v as (f: typeof onF, r?: typeof onR) => Promise<unknown>).call(
                    target, (x) => onF(h.edit && h.edit.table === table ? h.edit.fn(x as Record<string, unknown>) : x), onR,
                );
            }
            return typeof v === 'function'
                ? (...args: unknown[]) => { const r = (v as (...a: unknown[]) => unknown).apply(target, args); return r && typeof r === 'object' ? edited(r as Record<string, unknown>, table) : r; }
                : v;
        },
    });
}

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => edited(h.fake.supabase.from(t) as Record<string, unknown>, t), rpc: async () => ({ data: null, error: { code: '42883', message: 'no' } }) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/livekitRooms.js', async () => (await import('./fixtures/fakeLiveKitRooms')).fakeRooms);

const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
const { firstPageWhole } = await import('../lib/db/keysetRead');
const { listGovernmentClockOrgs, listModuleOrgSets, GATE_PAGE_SIZE, MODULE_ORG_PAGE } = await import('../lib/db/sweeps/orgGate');
const { listPullableFeeds, PULL_FEED_LIST_PAGE } = await import('../lib/db/sweeps/federation');
const { listEnabledGatewayLinks } = await import('../lib/db/commsDiscord');
const { runNetChecks, NET_CHECK_PAGE } = await import('../lib/commsCut');

const NOW = Date.parse('2026-12-16T10:00:00.000Z');
const orgId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ids = (n: number) => Array.from({ length: n }, (_, i) => orgId(i + 1));

function seed(orgs: number) {
    const fake = makeFakePostgrest();
    const all = ids(orgs);
    fake.tables.organizations = all.map((id) => ({
        id, features: { intel: { enabled: true } }, suspended_at: null, subscription_status: 'active', member_count: 5, over_cap_grace_until: null, pricing_tier: 'free',
    }));
    fake.tables.pricing_tiers = [{ tier_name: 'free', max_members: null, is_active: true }];
    // The Government switch: the fake keys the JSON path by its text, and the alias rides on the row (rows come back whole).
    fake.tables.settings = all.flatMap((id) => [
        { organization_id: id, key: 'governmentsConfig', 'value->>enabled': 'true', enabled: true, value: { enabled: true } },
        // A LiveKit row nobody set up (empty fields): judged from its listed row, no read and no LiveKit call (commsNetCheck).
        { organization_id: id, key: 'radioConfig', value: { channelName: 'dispatch', url: '', apiKey: '', apiSecret: '' } },
    ]);
    fake.tables.government_clock = [];
    fake.tables.trusted_intel_feeds = all.map((id, i) => ({ id: `feed-${String(i).padStart(6, '0')}`, organization_id: id, api_key: 'enc:k', last_pull_at: null }));
    fake.tables.comms_discord_links = all.map((id) => ({
        organization_id: id, enabled: true, application_id: 'app', guild_id: 'guild', state: 'live', last_heartbeat_at: null, told_lost_at: null, updated_at: null,
    }));
    h.fake = fake;
    return fake;
}

/** Each listing: what it answers, and the table whose reads are the listing's. */
const LISTINGS: Array<{ name: string; page: number; table: string; run: (n: number) => Promise<string[]> }> = [
    // Before it, `.in()` chunks of up to 100 ids, which a server max-rows under the chunk cut with no error (those orgs left
    // out).
    { name: 'the Government switches (listGovernmentOnOrgIds)', page: GATE_PAGE_SIZE, table: 'settings', run: () => listGovernmentClockOrgs(NOW) },
    { name: 'the module sweeps\' orgs (listModuleOrgSets)', page: MODULE_ORG_PAGE, table: 'organizations', run: async () => (await listModuleOrgSets(['intel'], NOW))[0] },
    { name: 'the pullable feeds (listPullableFeeds)', page: PULL_FEED_LIST_PAGE, table: 'trusted_intel_feeds', run: async (n) => [...(await listPullableFeeds(ids(Math.min(n, 100)))).keys()].sort() },
    { name: 'the gateway\'s enabled links (listEnabledGatewayLinks)', page: 500, table: 'comms_discord_links', run: async () => (await listEnabledGatewayLinks()).map((l) => l.organizationId) },
    {
        name: 'the orgs with a LiveKit (orgsWithLiveKit, the minute pass)', page: NET_CHECK_PAGE, table: 'settings',
        run: async (n) => { const pass = await runNetChecks(NOW); expect(pass.failed).toBe(false); return ids(n); },
    },
];

const reads = (fake: FakePostgrest, table: string) => fake.calls.filter((c) => c.table === table && c.op === 'select');

beforeEach(() => { h.edit = null; });

describe('firstPageWhole: only a whole number equal to the rows the first page answered', () => {
    it.each([
        [3, 3, true], [0, 0, true], [2, 3, false], [4, 3, false], [3, null, false], [3, undefined, false], [3, 3.5, false], [3, -1, false], [3, '3', false],
    ])('%i rows, count %s: %s', (rows, count, whole) => {
        expect(firstPageWhole(rows, count)).toBe(whole);
    });
});

describe.each(LISTINGS)('$name', ({ page, table, run }) => {
    it('a first page holding every row is the whole listing: 1 statement, was 2 (the page, then the empty page)', async () => {
        const fake = seed(3);
        expect(await run(3)).toEqual(ids(3));
        const listing = reads(fake, table);
        expect(listing).toHaveLength(1);
        expect(listing[0].limit).toBe(page);
    });

    it('a first page the server trimmed below its count reads on, page by page, to an empty page: every row', async () => {
        const fake = seed(5);
        fake.maxRows = 2;
        expect(await run(5)).toEqual(ids(5));
        // 2 + 2 + 1, then the empty page: the short pages were never taken for the end.
        expect(reads(fake, table)).toHaveLength(4);
    });

    it.each([
        ['no count', (a: Record<string, unknown>) => ({ ...a, count: null })],
        ['a count that is not a number', (a: Record<string, unknown>) => ({ ...a, count: '3' })],
        ['more rows than the count', (a: Record<string, unknown>) => ({ ...a, count: typeof a.count === 'number' ? a.count - 1 : a.count })],
    ])('%s: reads on to an empty page, as before', async (_why, edit) => {
        const fake = seed(3);
        h.edit = { table, fn: edit };
        expect(await run(3)).toEqual(ids(3));
        expect(reads(fake, table)).toHaveLength(2);
    });
});

describe('a failed page still fails the listing', () => {
    it('the gate listings throw (nothing advances), the feed listing throws, the gateway listing throws, the pass fails', async () => {
        let fake = seed(5);
        fake.maxRows = 2;
        fake.failOn('organizations', 2);
        await expect(listModuleOrgSets(['intel'], NOW)).rejects.toThrow();
        fake = seed(5);
        fake.maxRows = 2;
        fake.failOn('settings', 2);
        await expect(listGovernmentClockOrgs(NOW)).rejects.toThrow();
        fake = seed(5);
        fake.maxRows = 2;
        fake.failOn('trusted_intel_feeds', 2);
        await expect(listPullableFeeds(ids(5))).rejects.toThrow();
        fake = seed(5);
        fake.maxRows = 2;
        fake.failOn('comms_discord_links', 2);
        await expect(listEnabledGatewayLinks()).rejects.toThrow();
        fake = seed(5);
        fake.maxRows = 2;
        fake.failOn('settings', 2);
        expect((await runNetChecks(NOW)).failed).toBe(true);
    });
});
