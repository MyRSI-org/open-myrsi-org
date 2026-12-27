// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
// These steps are 16.0's for ever; the build's release line moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));
import {
    marketplaceV16Step, marketplaceCensus, marketplaceV16Notices, reportDeskBody, sellAsOrgBody, LISTING_PAGE, MARKETPLACE_UPLIFT_MARK,
    ORG_SELLING_KEY, REPORT_DESK_KEY, SELL_AS_ORG_KEY, MODULES_PAGE_LINK, REPORTS_LINK, LISTINGS_LINK,
} from '../lib/db/uplift/steps/marketplaceV16';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import { guardDb } from '../lib/db/uplift/context';
import { runUplift } from '../lib/db/uplift/runner';
import type { StepOutcome, UpliftOrg } from '../lib/db/uplift/types';
import { releaseNoticeDraftProblems, releaseNoticeTagReach, releaseBodyPlain } from '../lib/releaseNotices';
import { OFFER_WITHDRAWN_GONE_WORDS } from '../lib/marketplace';
import { parseAddress } from '../lib/addressable';
import { MARKETPLACE_PAGES_BUILT } from '../components/views/marketplace/shell/marketplaceShellModel';
import { makeRowStore, makeFakeNotify, orgRow, systemRoleRows, type Row } from './fixtures/upliftRowStore';

// =============================================================================
// The Marketplace uplift step (lib/db/uplift/steps/marketplaceV16.ts)
// =============================================================================
// marketplace:sell_as_org to the roles that resolve both marketplace:list and warehouse:manage, never the system Client ROLE ID, once per org where
// its notices mark it done. Owner call (a): every member listing still ACTIVE whose owner left on v15 (no row, deleted, the Client role, a permanent
// ban) is closed as gone through gone's own close (closed, stamped gone_closed_at), its open offers withdrawn in gone's words, keyset past any row
// cap; a re-run closes nothing. The open offers on such an owner's listings in any other status are withdrawn too, claim-first, the listings left as
// they are. Three notices, only where the Marketplace is on, each to its audience, a link that opens a mounted page.

const ORG = '00000000-0000-4000-8000-0000000000b1';
const OFF = '00000000-0000-4000-8000-0000000000b2';
const org: UpliftOrg = { id: ORG, slug: 'traders', name: 'Traders', suspended: false };
const off: UpliftOrg = { id: OFF, slug: 'quiet', name: 'Quiet', suspended: false };
const LIST = 20;
const MANAGE = 21;
const SELL = 22;
const NOW = '2026-10-27T12:00:00.000Z';
const lid = (i: number) => `11111111-0000-4000-8000-${String(i).padStart(12, '0')}`;
const cid = (i: number) => `22222222-0000-4000-8000-${String(i).padStart(12, '0')}`;
const listing = (i: number, seller: number | null, over: Row = {}): Row => ({
    id: lid(i), organization_id: ORG, seller_id: seller, by_org: false, status: 'active', gone_closed_at: null,
    title: `Secret cargo ${i}`, updated_at: '2026-10-01T00:00:00.000Z', ...over,
});
const contract = (i: number, listingId: string, status: string): Row => ({
    id: cid(i), listing_id: listingId, listing_org_id: ORG, status, cancel_reason: null, cancelled_at: null, updated_at: '2026-10-01T00:00:00.000Z',
});

// ORG: 1 Client, 2 Member, 3 Dispatcher, 4 Admin (system), 5 a custom stores role, 6 a lister. OFF: 11..14 system.
const seed = (opts: { on?: boolean; extraListings?: Row[]; owed?: boolean } = {}): Record<string, Row[]> => ({
    organizations: [
        { ...orgRow(ORG, 'traders'), features: { marketplace: { enabled: opts.on ?? true } } },
        { ...orgRow(OFF, 'quiet'), features: { marketplace: { enabled: false } } },
    ],
    permissions: [{ id: LIST, name: 'marketplace:list' }, { id: MANAGE, name: 'warehouse:manage' }, { id: SELL, name: 'marketplace:sell_as_org' }],
    roles: [
        ...systemRoleRows(ORG, 1),
        { id: 5, organization_id: ORG, name: 'Stores', is_system: false },
        { id: 6, organization_id: ORG, name: 'Lister', is_system: false },
        ...systemRoleRows(OFF, 11),
    ],
    role_permissions: [
        // The Client role drifted into both: never granted (by role id).
        { role_id: 1, permission_id: LIST }, { role_id: 1, permission_id: MANAGE },
        { role_id: 2, permission_id: LIST },
        { role_id: 3, permission_id: LIST }, { role_id: 3, permission_id: MANAGE },
        { role_id: 4, permission_id: LIST }, { role_id: 4, permission_id: MANAGE }, { role_id: 4, permission_id: SELL },
        { role_id: 5, permission_id: LIST }, { role_id: 5, permission_id: MANAGE },
        { role_id: 6, permission_id: LIST },
        { role_id: 13, permission_id: LIST }, { role_id: 13, permission_id: MANAGE },
    ],
    users: [
        { id: 31, organization_id: ORG, role_id: 2, deleted_at: null },
        { id: 32, organization_id: ORG, role_id: 2, deleted_at: '2026-01-01T00:00:00.000Z' },
        { id: 33, organization_id: ORG, role_id: 1, deleted_at: null },
        { id: 34, organization_id: ORG, role_id: 2, deleted_at: null },
        { id: 35, organization_id: ORG, role_id: 2, deleted_at: null },
        // 36 has no row in ORG (they left); a namesake in OFF does not keep them in ORG.
        { id: 36, organization_id: OFF, role_id: 12, deleted_at: null },
    ],
    organization_bans: [
        { id: 1, organization_id: ORG, user_id: 34, lifted_at: null, expires_at: null },
        { id: 2, organization_id: ORG, user_id: 35, lifted_at: null, expires_at: '2027-01-01T00:00:00.000Z' },
        { id: 3, organization_id: ORG, user_id: 31, lifted_at: '2026-05-01T00:00:00.000Z', expires_at: null },
        // Another org's permanent ban naming 31 does not make 31 gone from ORG (the bans read is org-scoped).
        { id: 4, organization_id: OFF, user_id: 31, lifted_at: null, expires_at: null },
    ],
    marketplace_listings: [
        listing(1, 31), listing(2, 32), listing(3, 33), listing(4, 34), listing(5, 35), listing(6, 36),
        listing(7, 36, { status: 'paused' }), listing(8, null, { by_org: true }), listing(9, 36, { organization_id: OFF }),
        ...(opts.extraListings ?? []),
    ],
    marketplace_contracts: [contract(1, lid(2), 'proposed'), contract(2, lid(2), 'accepted'), contract(3, lid(1), 'proposed'), contract(4, lid(6), 'proposed')],
    marketplace_reports: [
        { id: 1, listing_org_id: ORG, queue: 'org', status: 'open' },
        { id: 2, listing_org_id: ORG, queue: 'org', status: 'reviewing' },
        { id: 3, listing_org_id: ORG, queue: 'org', status: 'dismissed' },
        { id: 4, listing_org_id: ORG, queue: 'platform', status: 'open' },
        { id: 5, listing_org_id: OFF, queue: 'org', status: 'open' },
    ],
    notifications: opts.owed ? [{ id: 1, organization_id: ORG, user_id: 4, source: 'marketplace', kind: 'action', type: 'marketplace_offer', resolved_at: null }] : [],
    release_notices: [],
});

const read = (store: ReturnType<typeof makeRowStore>) => guardDb(store.client, 'read', 't');
const write = (store: ReturnType<typeof makeRowStore>) => guardDb(store.client, 'step', 't');
const noPlan: StepOutcome = { notices: [], carried: 0, defaulted: [], unmatched: { count: 0, ids: [] } };
const grantsOf = (store: ReturnType<typeof makeRowStore>) =>
    store.tables.role_permissions.filter((g) => g.permission_id === SELL).map((g) => Number(g.role_id)).sort((a, b) => a - b);
const row = (store: ReturnType<typeof makeRowStore>, i: number) => store.tables.marketplace_listings.find((l) => l.id === lid(i))!;
const deal = (store: ReturnType<typeof makeRowStore>, i: number) => store.tables.marketplace_contracts.find((c) => c.id === cid(i))!;
const apply = (store: ReturnType<typeof makeRowStore>, o: UpliftOrg = org) =>
    marketplaceV16Step.apply!({ org: o, db: read(store), write: write(store) }, noPlan);

describe('the step', () => {
    it('is registered after wiki.v16, for 16.0, under the marketplace tag (module reach), owing nothing', () => {
        expect(UPLIFT_STEPS.at(-9)).toBe(marketplaceV16Step);
        expect(marketplaceV16Step).toMatchObject({ id: 'marketplace.v16', release: '16.0', module: 'marketplace', owedSources: [] });
        expect(releaseNoticeTagReach('marketplace')).toEqual({ kind: 'module', moduleKey: 'marketplace' });
    });
});

describe("holds", () => {
    it('in every org, only to the roles resolving both permissions, never the Client role; a re-run grants nothing new', async () => {
        const store = makeRowStore(seed());
        // Whether or not the Marketplace is on: the OFF org's Dispatcher is granted too.
        await apply(store);
        await apply(store, off);
        // ORG: the Dispatcher (3) and the stores role (5); the Admin (4) held it already; never the Client (1), the
        // Member (2) or the lister (6), which hold one of the two. OFF: its Dispatcher (13).
        expect(grantsOf(store)).toEqual([3, 4, 5, 13]);
        const writes = store.writes().length;
        await apply(store);
        await apply(store, off);
        expect(grantsOf(store)).toEqual([3, 4, 5, 13]);
        expect(store.writes().length, 'a re-run writes nothing').toBe(writes);
    });

    it('a renamed system Client is still never granted; one that cannot be placed refuses the org, nothing granted', async () => {
        const renamed = makeRowStore(seed());
        renamed.tables.roles.find((r) => r.id === 1)!.name = 'Customers';
        await apply(renamed);
        expect(grantsOf(renamed)).toEqual([3, 4, 5]);
        const unplaced = makeRowStore(seed());
        unplaced.tables.roles.find((r) => r.id === 1)!.name = 'Customers';
        unplaced.tables.roles.find((r) => r.id === 2)!.name = 'Crew';
        await expect(apply(unplaced)).rejects.toThrow(/Client role could not be placed/);
        expect(grantsOf(unplaced)).toEqual([4]);
        expect(unplaced.writes()).toEqual([]);
    });

    it('the dry run counts what it would grant and writes nothing', async () => {
        const store = makeRowStore(seed());
        const out = await marketplaceV16Step.plan({ org, db: read(store) });
        expect(store.writes()).toEqual([]);
        expect(grantsOf(store)).toEqual([4]);
        expect(out.defaulted).toContainEqual({ what: expect.stringContaining('2 roles'), rule: 'D-599' });
    });

    it('once per org: a later --apply leaves the roles as an admin set them on v16 where the first one\'s notices are stored', async () => {
        const store = makeRowStore(seed());
        const run = () => runUplift({ mode: 'apply', client: store.client, notify: makeFakeNotify(store).notify, now: () => new Date(NOW), steps: [marketplaceV16Step] });
        await run();
        expect(grantsOf(store)).toEqual([3, 4, 5, 13]);
        // On v16 the admin takes selling back from the stores role (5) and gives the lister (6) warehouse:manage.
        store.tables.role_permissions = store.tables.role_permissions.filter((g) => !(g.role_id === 5 && g.permission_id === SELL));
        store.tables.role_permissions.push({ role_id: 6, permission_id: MANAGE });
        const dry = await marketplaceV16Step.plan({ org, db: read(store) });
        expect(dry.defaulted.some((d) => d.what.includes('sell_as_org')), 'the dry run owes no grant').toBe(false);
        const writes = store.writes().length;
        const again = await run();
        expect(grantsOf(store), 'not re-granted to 5, not granted to 6').toEqual([3, 4, 13]);
        expect(store.writes().slice(writes).filter((w) => w.table === 'role_permissions')).toEqual([]);
        const step = again.orgs.find((o) => o.id === ORG)!.steps[0];
        expect(step.status).toBe('ok');
        expect(step.defaulted).toEqual([]);
        expect(step.notices).toMatchObject({ written: 0, alreadyPresent: 3 });
        // A later run never adds the selling notice the first one did not write (it grants nothing).
        expect(marketplaceV16Notices({ on: true, qualifying: [6], sellers: 1, waitingReports: 0, noticesStored: [ORG_SELLING_KEY, REPORT_DESK_KEY] })
            .map((n) => n.key)).toEqual([ORG_SELLING_KEY, REPORT_DESK_KEY]);
    });

    it('once per org where the Marketplace was off at the first apply: the audit mark of the step keeps a later --apply from granting', async () => {
        const store = makeRowStore(seed());
        const run = () => runUplift({ mode: 'apply', client: store.client, notify: makeFakeNotify(store).notify, now: () => new Date(NOW), steps: [marketplaceV16Step] });
        await run();
        expect(grantsOf(store)).toEqual([3, 4, 5, 13]);
        expect(store.tables.release_notices.filter((r) => r.organization_id === OFF), 'no notice marks OFF').toEqual([]);
        const marks = () => (store.tables.platform_audit_log ?? []).filter((r) => r.action === MARKETPLACE_UPLIFT_MARK);
        expect(marks().map((r) => r.target_id).sort(), 'one mark per org, on or off').toEqual([ORG, OFF].sort());
        expect(marks().find((r) => r.target_id === OFF)).toMatchObject({ target_type: 'org', details: { roleIds: [13], granted: 1 } });
        // On v16 OFF's admin takes selling back from its Dispatcher (13) and gives its Member role (12) both permissions.
        store.tables.role_permissions = store.tables.role_permissions.filter((g) => !(g.role_id === 13 && g.permission_id === SELL));
        store.tables.role_permissions.push({ role_id: 12, permission_id: LIST }, { role_id: 12, permission_id: MANAGE });
        const dry = await marketplaceV16Step.plan({ org: off, db: read(store) });
        expect(dry.defaulted.some((d) => d.what.includes('sell_as_org')), 'the dry run owes no grant').toBe(false);
        const writes = store.writes().length;
        await run();
        expect(grantsOf(store), 'not re-granted to 13, not granted to 12').toEqual([3, 4, 5]);
        expect(store.writes().slice(writes).filter((w) => w.table === 'role_permissions' || w.table === 'platform_audit_log')).toEqual([]);
        expect(marks()).toHaveLength(2);
    });

    it('the mark unwritable: the grant stands, the apply fails in words, the re-run marks it; the mark unreadable refuses an apply before any write', async () => {
        const store = makeRowStore(seed());
        store.fail = (call) => (call.table === 'platform_audit_log' && call.verb === 'insert' ? { code: '42501', message: 'permission denied' } : null);
        await expect(apply(store, off)).rejects.toThrow(/granted selling for the org but could not record it; a re-run finishes this/);
        expect(grantsOf(store)).toEqual([4, 13]);
        store.fail = () => null;
        await apply(store, off);
        expect(grantsOf(store)).toEqual([4, 13]);
        expect((store.tables.platform_audit_log ?? []).filter((r) => r.action === MARKETPLACE_UPLIFT_MARK && r.target_id === OFF)).toHaveLength(1);

        const unread = makeRowStore(seed());
        unread.fail = (call) => (call.table === 'platform_audit_log' ? { code: '42501', message: 'permission denied' } : null);
        const out = await marketplaceV16Step.plan({ org: off, db: read(unread) });
        expect(out.defaulted).toContainEqual({ what: expect.stringMatching(/1 role.*could not be read, so this counts it as the first/), rule: 'D-599' });
        await expect(apply(unread, off)).rejects.toThrow(/could not tell whether an earlier apply granted here/);
        expect(unread.writes()).toEqual([]);
    });

    it('the stored notices unreadable: a dry run counts the grant as the first and says so; an apply refuses, nothing written', async () => {
        const store = makeRowStore(seed());
        store.fail = (call) => (call.table === 'release_notices' ? { code: '42P01', message: 'relation "public.release_notices" does not exist' } : null);
        const out = await marketplaceV16Step.plan({ org, db: read(store) });
        expect(out.defaulted).toContainEqual({ what: expect.stringMatching(/2 roles.*could not be read, so this counts it as the first/), rule: 'D-599' });
        await expect(apply(store)).rejects.toThrow(/this step's stored notices/);
        expect(store.writes()).toEqual([]);
    });

    it('a role owed the grant with no catalogue row to grant refuses the step, never skips it', async () => {
        const s = seed();
        s.permissions = s.permissions.filter((p) => p.id !== SELL);
        const store = makeRowStore(s);
        await expect(apply(store)).rejects.toThrow(/not in the catalogue/);
        expect(store.writes()).toEqual([]);
    });
});

describe("The one-off close of member listings whose owner left on v15", () => {
    it('closes exactly the active listings of members gone (no row, deleted, the Client role, a permanent ban) through gone\'s close', async () => {
        const store = makeRowStore(seed());
        const c = await marketplaceCensus(read(store), ORG);
        expect([...c.goneListings].sort()).toEqual([lid(2), lid(3), lid(4), lid(6)]);
        expect(c.goneOffers).toBe(2);
        await apply(store);
        for (const i of [2, 3, 4, 6]) {
            expect(row(store, i).status, `listing ${i}`).toBe('closed');
            expect(row(store, i).gone_closed_at, `listing ${i} stamped gone`).toBeTruthy();
        }
        // A live member (banned for ever in another org only), a temporary ban, a paused listing, the org's own listing and
        // another org's are left as they were.
        for (const i of [1, 5, 7, 8, 9]) {
            expect(row(store, i).gone_closed_at ?? null, `listing ${i}`).toBeNull();
            expect(row(store, i).status, `listing ${i}`).toBe(i === 7 ? 'paused' : 'active');
        }
        // The open offers on a closed listing withdrawn in gone's words; an accepted contract stands; another's offer too.
        expect(deal(store, 1)).toMatchObject({ status: 'cancelled', cancel_reason: OFFER_WITHDRAWN_GONE_WORDS });
        expect(deal(store, 4)).toMatchObject({ status: 'cancelled', cancel_reason: OFFER_WITHDRAWN_GONE_WORDS });
        expect(deal(store, 2)).toMatchObject({ status: 'accepted', cancel_reason: null });
        expect(deal(store, 3)).toMatchObject({ status: 'proposed', cancel_reason: null });
        // Every write was org-scoped and pinned to what it read.
        const listingWrites = store.writes().filter((w) => w.table === 'marketplace_listings');
        expect(listingWrites.length).toBeGreaterThan(0);
        for (const w of listingWrites) {
            expect(w.preds).toEqual(expect.arrayContaining([
                { op: 'eq', col: 'organization_id', val: ORG }, { op: 'eq', col: 'status', val: 'active' }, { op: 'is', col: 'gone_closed_at', val: null },
            ]));
        }
        for (const w of store.writes().filter((x) => x.table === 'marketplace_contracts')) {
            expect(w.preds).toEqual(expect.arrayContaining([{ op: 'eq', col: 'listing_org_id', val: ORG }, { op: 'eq', col: 'status', val: 'proposed' }]));
        }
    });

    it('across a page boundary: every one closed past the row cap, and a re-run closes nothing', async () => {
        const many = Array.from({ length: LISTING_PAGE + 20 }, (_, i) => listing(1000 + i, 36));
        const store = makeRowStore(seed({ extraListings: many }));
        store.maxRows = 200;
        const out = await apply(store);
        expect(many.every((l) => row(store, Number(String(l.id).slice(-12))).status === 'closed')).toBe(true);
        expect(out.defaulted).toContainEqual({ what: expect.stringContaining(`${(LISTING_PAGE + 24).toLocaleString('en-GB')} listings`), rule: 'D-599' });
        const reads = store.calls.filter((call) => call.table === 'marketplace_listings' && call.verb === 'select');
        expect(reads.length, 'the listings were read in more than one page').toBeGreaterThan(2);
        const writes = store.writes().length;
        const again = await apply(store);
        expect(store.writes().length, 'a re-run writes nothing').toBe(writes);
        expect(again.defaulted.some((d) => d.what.includes('closed as gone'))).toBe(false);
    });

    it('a write failing between the withdrawal and the close: the re-run finishes both, no offer left proposed on a closed listing', async () => {
        for (const failing of ['marketplace_contracts', 'marketplace_listings'] as const) {
            const store = makeRowStore(seed());
            let fail = true;
            store.fail = (call) => (fail && call.table === failing && call.verb === 'update' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
            await expect(apply(store), failing).rejects.toThrow(failing === 'marketplace_contracts' ? /could not withdraw the open offers/ : /could not close the listings/);
            // Whichever write failed, the listings are still active and unstamped, so the re-run's census reads them again.
            expect(row(store, 2), failing).toMatchObject({ status: 'active', gone_closed_at: null });
            fail = false;
            await apply(store);
            for (const i of [2, 6]) expect(row(store, i).gone_closed_at, `${failing}: listing ${i} stamped gone`).toBeTruthy();
            expect(deal(store, 1), failing).toMatchObject({ status: 'cancelled', cancel_reason: OFFER_WITHDRAWN_GONE_WORDS });
            expect(deal(store, 4), failing).toMatchObject({ status: 'cancelled', cancel_reason: OFFER_WITHDRAWN_GONE_WORDS });
            expect(deal(store, 2), failing).toMatchObject({ status: 'accepted' });
        }
    });

    it('a v15 offer landing between a chunk’s withdrawal and its close is withdrawn in the same run, never left proposed on a closed listing', async () => {
        const store = makeRowStore(seed());
        let landed = false;
        store.fail = (call) => {
            if (!landed && call.table === 'marketplace_listings' && call.verb === 'update') {
                landed = true;
                store.tables.marketplace_contracts.push(contract(9, lid(2), 'proposed'));
            }
            return null;
        };
        const out = await apply(store);
        expect(landed).toBe(true);
        expect(row(store, 2)).toMatchObject({ status: 'closed' });
        expect(deal(store, 9)).toMatchObject({ status: 'cancelled', cancel_reason: OFFER_WITHDRAWN_GONE_WORDS });
        expect(deal(store, 2), 'an accepted contract stands').toMatchObject({ status: 'accepted' });
        expect(out.defaulted).toContainEqual({ what: expect.stringMatching(/4 listings, 3 open offers withdrawn/), rule: 'D-599' });
    });

    it('the dry run counts the listings and offers it would close and writes nothing', async () => {
        const store = makeRowStore(seed());
        const out = await marketplaceV16Step.plan({ org, db: read(store) });
        expect(store.writes()).toEqual([]);
        expect(row(store, 2).status).toBe('active');
        expect(out.defaulted).toContainEqual({ what: expect.stringMatching(/4 listings, 2 open offers/), rule: 'D-599' });
    });

    it('an open Marketplace owed row (v16 already running) refuses the close in words before anything is written', async () => {
        const store = makeRowStore(seed({ owed: true }));
        await expect(marketplaceV16Step.plan({ org, db: read(store) })).rejects.toThrow(/refused, nothing of this step was written/);
        await expect(apply(store)).rejects.toThrow(/runs only before the deploy/);
        expect(store.writes()).toEqual([]);
    });

    it('only this org\'s open Marketplace action rows refuse it: another org\'s, another source\'s, a resolved one or an fyi does not', async () => {
        const s = seed();
        s.notifications = [
            { id: 1, organization_id: OFF, user_id: 14, source: 'marketplace', kind: 'action', type: 'marketplace_offer', resolved_at: null },
            { id: 2, organization_id: ORG, user_id: 4, source: 'warehouse', kind: 'action', type: 'warehouse_withdrawal', resolved_at: null },
            { id: 3, organization_id: ORG, user_id: 4, source: 'marketplace', kind: 'action', type: 'marketplace_offer', resolved_at: '2026-10-01T00:00:00.000Z' },
            { id: 4, organization_id: ORG, user_id: 4, source: 'marketplace', kind: 'fyi', type: 'marketplace_rated', resolved_at: null },
        ];
        const store = makeRowStore(s);
        await apply(store);
        expect(row(store, 2)).toMatchObject({ status: 'closed', gone_closed_at: expect.any(String) });
        expect(deal(store, 1)).toMatchObject({ status: 'cancelled', cancel_reason: OFFER_WITHDRAWN_GONE_WORDS });
    });
});

describe("The open offers on a gone owner's listings in any status", () => {
    // 32 (deleted): a sold-out (closed), a paused, a draft and an expired listing; 36 (no row in ORG): the paused listing 7.
    // 31 (live) and 35 (a temporary ban): a paused listing each. The org's own listing 8; another org's listing 9.
    // Listing 46: a paused member listing with no seller (gone). Listing 47: paused, owned by 37, a live member with no role.
    const widened = (opts: { owed?: boolean; onlyOthers?: boolean } = {}): Record<string, Row[]> => {
        const s = seed({
            owed: opts.owed,
            extraListings: [
                listing(40, 32, { status: 'closed', quantity: 2, quantity_claimed: 2 }),
                listing(41, 32, { status: 'paused', quantity: 3, quantity_claimed: 1 }),
                listing(42, 32, { status: 'draft' }),
                listing(43, 32, { status: 'expired' }),
                listing(44, 31, { status: 'paused' }),
                listing(45, 35, { status: 'paused' }),
                listing(46, null, { status: 'paused' }),
                listing(47, 37, { status: 'paused' }),
            ],
        });
        s.users.push({ id: 37, organization_id: ORG, role_id: null, deleted_at: null });
        // Only the gone owners' listings the close does not take: no active listing of theirs is left.
        if (opts.onlyOthers) s.marketplace_listings = s.marketplace_listings.filter((l) => ![lid(2), lid(3), lid(4), lid(6)].includes(String(l.id)));
        s.marketplace_contracts.push(
            contract(40, lid(40), 'proposed'), contract(41, lid(41), 'proposed'), contract(42, lid(42), 'proposed'),
            contract(43, lid(43), 'proposed'), contract(47, lid(7), 'proposed'), contract(51, lid(46), 'proposed'),
            contract(44, lid(41), 'accepted'),
            { ...contract(45, lid(43), 'cancelled'), cancel_reason: 'The buyer withdrew the offer.', cancelled_at: '2026-09-01T00:00:00.000Z' },
            contract(46, lid(44), 'proposed'), contract(48, lid(45), 'proposed'), contract(49, lid(8), 'proposed'),
            { ...contract(50, lid(9), 'proposed'), listing_org_id: OFF }, contract(52, lid(47), 'proposed'),
        );
        return s;
    };
    // The offers left open after an apply: a live member's (3, 46), a temporary ban's (48), the org's own listing's (49),
    // another org's (50) and the role-less live member's (52).
    const STILL_OPEN = [3, 46, 48, 49, 50, 52].map(cid);
    const openIds = (store: ReturnType<typeof makeRowStore>) =>
        store.tables.marketplace_contracts.filter((x) => x.status === 'proposed').map((x) => String(x.id)).sort();

    it('withdraws them in gone\'s words, claim-first, leaving each listing exactly as it was; nothing else moves; a second apply withdraws nothing', async () => {
        const store = makeRowStore(widened());
        const before = [40, 41, 42, 43, 46, 47, 7].map((i) => ({ ...row(store, i) }));
        const c = await marketplaceCensus(read(store), ORG);
        expect([...c.goneListings].sort(), 'only the active listings close').toEqual([lid(2), lid(3), lid(4), lid(6)]);
        // The seller-less listing 46 is gone; 37's listing 47 (a live member with no role) is not.
        expect([...c.otherGoneListings].sort()).toEqual([lid(7), lid(40), lid(41), lid(42), lid(43), lid(46)]);
        expect(c.otherGoneOffers).toBe(6);
        const out = await apply(store);
        for (const i of [40, 41, 42, 43, 47, 51]) {
            expect(deal(store, i), `offer ${i}`).toMatchObject({ status: 'cancelled', cancel_reason: OFFER_WITHDRAWN_GONE_WORDS, cancelled_at: expect.any(String) });
        }
        // The sold-out, paused, draft and expired listings keep their status, their quantity claimed and no gone stamp.
        for (const b of before) expect(store.tables.marketplace_listings.find((l) => l.id === b.id), String(b.id)).toEqual(b);
        // An accepted contract and an offer already withdrawn stand; a live member's (one with no role too), a temporary
        // ban's, the org's own listing's and another org's offers stay open.
        expect(deal(store, 44)).toMatchObject({ status: 'accepted', cancel_reason: null, cancelled_at: null });
        expect(deal(store, 45)).toMatchObject({ status: 'cancelled', cancel_reason: 'The buyer withdrew the offer.', cancelled_at: '2026-09-01T00:00:00.000Z' });
        for (const i of [3, 46, 48, 49, 50, 52]) expect(deal(store, i), `offer ${i}`).toMatchObject({ status: 'proposed', cancel_reason: null });
        expect(openIds(store)).toEqual(STILL_OPEN);
        // The active listings still close with their offers, as call (a) said.
        expect(row(store, 2)).toMatchObject({ status: 'closed', gone_closed_at: expect.any(String) });
        expect(deal(store, 1)).toMatchObject({ status: 'cancelled', cancel_reason: OFFER_WITHDRAWN_GONE_WORDS });
        expect(out.defaulted).toContainEqual({ what: expect.stringMatching(/4 listings, 2 open offers withdrawn/), rule: 'D-599' });
        expect(out.defaulted).toContainEqual({ what: expect.stringMatching(/listings left as they are\), now withdrawn: 6 open offers$/), rule: 'D-599' });
        for (const w of store.writes().filter((x) => x.table === 'marketplace_contracts')) {
            expect(w.preds).toEqual(expect.arrayContaining([{ op: 'eq', col: 'listing_org_id', val: ORG }, { op: 'eq', col: 'status', val: 'proposed' }]));
        }
        const writes = store.writes().length;
        const again = await apply(store);
        expect(store.writes().length, 'a second apply writes nothing').toBe(writes);
        expect(again.defaulted.some((d) => d.what.includes('withdrawn'))).toBe(false);
    });

    it('the dry run counts them beside the close and writes nothing', async () => {
        const store = makeRowStore(widened());
        const out = await marketplaceV16Step.plan({ org, db: read(store) });
        expect(store.writes()).toEqual([]);
        expect(deal(store, 40).status).toBe('proposed');
        expect(out.defaulted).toContainEqual({ what: expect.stringMatching(/4 listings, 2 open offers/), rule: 'D-599' });
        expect(out.defaulted).toContainEqual({ what: expect.stringMatching(/to be \(a dry run writes nothing\) withdrawn: 6 open offers$/), rule: 'D-599' });
    });

    it('pages past the row cap: more than a page of open offers on one paused listing, the dry run and the apply count all, none left open', async () => {
        const store = makeRowStore(widened());
        // LISTING_PAGE + 30 more open offers on 32's paused listing 41, and listing 48 (36's, expired) whose one open offer
        // sorts after every one of them, so a read that stopped at the first page would never name it.
        const extra = LISTING_PAGE + 30;
        for (let j = 0; j < extra; j++) store.tables.marketplace_contracts.push(contract(1000 + j, lid(41), 'proposed'));
        store.tables.marketplace_listings.push(listing(48, 36, { status: 'expired' }));
        store.tables.marketplace_contracts.push(contract(9000, lid(48), 'proposed'));
        store.maxRows = 200;
        const total = (6 + extra + 1).toLocaleString('en-GB');
        const plan = await marketplaceV16Step.plan({ org, db: read(store) });
        expect(store.writes()).toEqual([]);
        expect(plan.defaulted).toContainEqual({ what: expect.stringMatching(new RegExp(`writes nothing\\) withdrawn: ${total} open offers$`)), rule: 'D-599' });
        const out = await apply(store);
        expect(out.defaulted).toContainEqual({ what: expect.stringMatching(new RegExp(`now withdrawn: ${total} open offers$`)), rule: 'D-599' });
        expect(deal(store, 9000)).toMatchObject({ status: 'cancelled', cancel_reason: OFFER_WITHDRAWN_GONE_WORDS });
        expect(openIds(store), 'no offer on a gone owner\'s listing is left open').toEqual(STILL_OPEN);
    });

    it('their offers unreadable fails the org (never a count of 0); an open Marketplace owed row refuses before anything is written', async () => {
        const failing = makeRowStore(widened({ onlyOthers: true }));
        failing.fail = (call) => (call.table === 'marketplace_contracts' && call.verb === 'select' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        await expect(marketplaceV16Step.plan({ org, db: read(failing) })).rejects.toThrow(/could not read the open offers/);
        await expect(apply(failing)).rejects.toThrow(/could not read the open offers/);
        expect(failing.writes()).toEqual([]);
        const owed = makeRowStore(widened({ owed: true, onlyOthers: true }));
        await expect(marketplaceV16Step.plan({ org, db: read(owed) })).rejects.toThrow(/refused, nothing of this step was written/);
        await expect(apply(owed)).rejects.toThrow(/runs only before the deploy/);
        expect(owed.writes()).toEqual([]);
        expect(deal(owed, 40).status).toBe('proposed');
    });
});

describe('the notices', () => {
    it('the selling notice counts the roles that hold selling for the org after the run, never those that merely could list', async () => {
        // The Admin (4) already held it, Dispatcher (3) and Stores (5) gain it; Lister (6) holds it by a grant of its own without
        // qualifying; the Client role (1) holds it by a custom grant and is never counted.
        const rows = seed();
        rows.role_permissions.push({ role_id: 6, permission_id: SELL }, { role_id: 1, permission_id: SELL });
        const census = await marketplaceCensus(read(makeRowStore(rows)), ORG);
        expect(census.qualifying).toEqual([3, 4, 5]);
        expect(census.sellers).toBe(4);
        const out = await apply(makeRowStore(rows));
        expect(out.notices.find((n) => n.key === SELL_AS_ORG_KEY)!.body).toBe(sellAsOrgBody(4));
    });

    it('only where the Marketplace is on; each to its audience; counts and a link that opens a mounted page', async () => {
        const store = makeRowStore(seed());
        const out = await apply(store);
        expect(out.notices.map((n) => [n.key, n.audiencePermission])).toEqual([
            [ORG_SELLING_KEY, 'admin:config:features'], [REPORT_DESK_KEY, 'marketplace:admin'], [SELL_AS_ORG_KEY, 'marketplace:sell_as_org'],
        ]);
        for (const n of out.notices) {
            expect(releaseNoticeDraftProblems(n), n.key).toEqual([]);
            const body = releaseBodyPlain(n.body);
            expect(body, n.key).toMatch(/^When v16 arrived/);
            expect(`${n.title} ${body}`, n.key).not.toMatch(/Secret cargo|—|organization/);
        }
        expect(out.notices.find((n) => n.key === REPORT_DESK_KEY)!.body).toBe(reportDeskBody(2));
        expect(reportDeskBody(2)).toContain('2 reports were waiting.');
        expect(out.notices.find((n) => n.key === SELL_AS_ORG_KEY)!.body).toBe(sellAsOrgBody(3));
        expect(sellAsOrgBody(3)).toContain('3 roles hold it.');
        expect(sellAsOrgBody(1)).toBe("When v16 arrived, the roles that could list the org's stock gained the right to sell for it, once the org trades as itself. 1 role holds it.");
        expect(out.notices.find((n) => n.key === SELL_AS_ORG_KEY)!.title).toBe('You can sell for the org once it trades as itself');
        // The Marketplace off: the grant runs, no notice is written.
        expect((await apply(makeRowStore(seed()), off)).notices).toEqual([]);
        expect(marketplaceV16Notices({ on: false, qualifying: [3], sellers: 1, waitingReports: 2 })).toEqual([]);
        // No role could list org stock: no selling notice.
        expect(marketplaceV16Notices({ on: true, qualifying: [], sellers: 0, waitingReports: 0 }).map((n) => n.key)).toEqual([ORG_SELLING_KEY, REPORT_DESK_KEY]);
    });

    it('each link opens a mounted page: Admin › Modules, the Reports desk, Listings', () => {
        expect(parseAddress(MODULES_PAGE_LINK)).toMatchObject({ view: 'admin', page: 'modules' });
        for (const [link, page] of [[REPORTS_LINK, 'reports'], [LISTINGS_LINK, 'listings']] as const) {
            const a = parseAddress(link);
            expect(a).toMatchObject({ view: 'marketplace', marketplacePage: page });
            expect(MARKETPLACE_PAGES_BUILT.has(page)).toBe(true);
        }
    });

    it('through the runner: written in the org where the Marketplace is on and nowhere else; owes nothing', async () => {
        const store = makeRowStore(seed());
        const report = await runUplift({ mode: 'apply', client: store.client, notify: makeFakeNotify(store).notify, now: () => new Date(NOW), steps: [marketplaceV16Step] });
        expect(report.orgs.every((o) => o.steps.every((s) => s.status === 'ok'))).toBe(true);
        expect(store.tables.release_notices.map((r) => [r.organization_id, r.key]).sort()).toEqual(
            [[ORG, ORG_SELLING_KEY], [ORG, REPORT_DESK_KEY], [ORG, SELL_AS_ORG_KEY]].sort(),
        );
        expect(store.tables.notifications ?? []).toEqual([]);
        expect(grantsOf(store)).toEqual([3, 4, 5, 13]);
    });
});
