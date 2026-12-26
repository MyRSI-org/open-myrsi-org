// What v16 did to the Marketplace. Registered LAST (the registry is append-only). FYI only (`owedSources: []`): it owes
// nobody anything, so the registry's owed-work tripwire stays untouched.
//
//   plan()   counts, never names: whether the Marketplace is on, which roles resolve BOTH marketplace:list and
//            warehouse:manage (the roles that could list org stock in v15) and lack marketplace:sell_as_org, the org
//            desk's waiting reports, the member listings still active whose owner left on v15 with the open offers on
//            them, and the open offers on that owner's other listings (any other status). A dry run writes nothing; a
//            read that fails fails the org, never a count of 0. apply() 1. marketplace:sell_as_org to each of those
//            roles, never the system Client ROLE ID (only a role without the grant is written, and the insert ignores a
//            row already there). Once per org: the apply marks the org with one platform_audit_log row
//            (MARKETPLACE_UPLIFT_MARK, as help.v16 marks itself) after the grant, whichever way it went and whether the
//            Marketplace is on or off (an org with no roles has nothing decided and is not marked); where that mark, or
//            this step's notices stored for 16.0 by an apply before the mark existed, is found, an earlier apply
//            granted and a later run grants nothing, leaving the roles as an admin set them on v16. A failure between
//            the grant and the mark is finished by the re-run.
//            2. The one-off close: every member listing still ACTIVE whose owner left on v15 (notices.ts
//               isGoneMember's test: no row in the org, deleted, on the system Client ROLE ID, or a permanent
//               ban; a temporary ban is not gone) has each open offer on it withdrawn in gone's words,
//               claim-first on `proposed`, as gone.ts step 2 withdraws an offer on a leaver's listing, and is
//               then closed as gone, the module's own close (gone.ts step 1: closed, stamped gone_closed_at,
//               which a release never reopens and only the owner's own reopen clears), pinned to the status
//               and the stamp it read. Offers first: a failure between the two writes leaves the listing
//               active and unstamped, so the re-run's census reads it again and finishes both. Nothing is held
//               while an offer is proposed, so nothing is released, and an accepted contract stands.
//            3. The widening: every OTHER member listing of such an owner, in any status (paused, draft,
//               expired, sold out, or already stamped), has each open offer on it withdrawn with the same
//               claim-first write, and the listing is left exactly as it is: only the active ones close. Only
//               the listings with an open offer are written, so a re-run, which finds none, writes nothing. Owed
//               rows: the uplift runs before the deploy, when no Marketplace owed row exists (v15 writes none,
//               no migration backfills one); the step does not take that on trust: it counts the org's open
//               Marketplace owed rows first and, finding any, refuses the close and the withdrawal in words
//               before anything is written (a step never writes or resolves notifications: the runner owns
//               them). Org-scoped; the member listings (every status) and the open offers on them read keyset by
//               id past any row cap, the writes in id chunks. An org's own listing is never read, closed or
//               withdrawn on.
//
// RELEASE NOTICES (tag `marketplace`, module reach: dropped while the Marketplace is off; written only where it is on):
// marketplace_org_selling admin:config:features the org can trade as itself; org selling is off; turning it on sends the
//                                                   org's sales to the treasury as money expected. Links Modules.
//                                                   marketplace_report_desk marketplace:admin reports on members'
//                                                   listings come to the org's desk; N were waiting. Links Reports.
//                                                   marketplace_sell_as_org marketplace:sell_as_org N roles that could
//                                                   list the org's stock gained selling for the org (only where there
//                                                   is such a role). Links Listings.

import { moduleOn } from '../../../modules.js';
import { grantsSatisfying, rolesHolding } from '../../../permissionHolders.js';
import { OFFER_WITHDRAWN_GONE_WORDS, REPORT_WAITING_STATUSES } from '../../../marketplace.js';
import { marketplacePageLink } from '../../../marketplaceLinks.js';
import { placeOf } from '../../../adminConsole/pages.js';
import type { ReleaseNoticeDraft } from '../../../releaseNotices.js';
import { chunksOf, countExactly, readExactly } from '../reads.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep, UpliftWriteCtx } from '../types.js';
import { UpliftStepError } from '../types.js';
import { requireSystemClientRoleId, systemClientRoleId, type RoleRow } from './roles.js';
import { HELP_UPLIFT_ACTOR } from './helpV16.js';

/** Selling for the org. */
export const MARKETPLACE_V16_RULE = 'D-599';
/** The step's release line for ever (registry.ts): its notices are keyed on it. */
export const MARKETPLACE_V16_RELEASE = '16.0';
/** The tag (lib/modules.ts `marketplace`, module reach). */
export const MARKETPLACE_NOTICE_MODULE = 'marketplace';
export const SELL_AS_ORG = 'marketplace:sell_as_org';
/** The audit row that says this org's grant is done (see the file comment). Not an RPC action: nothing can dispatch it. */
export const MARKETPLACE_UPLIFT_MARK = 'uplift:marketplace.v16';
/** The roles that could list org stock in v15 hold both. */
export const GRANT_NEEDS = ['marketplace:list', 'warehouse:manage'] as const;

export const ORG_SELLING_KEY = 'marketplace_org_selling';
export const REPORT_DESK_KEY = 'marketplace_report_desk';
export const SELL_AS_ORG_KEY = 'marketplace_sell_as_org';
const STEP_NOTICE_KEYS = [ORG_SELLING_KEY, REPORT_DESK_KEY, SELL_AS_ORG_KEY] as const;
/** Who sets the Marketplace's switches (Admin Console › Modules, `admin:update_features`). */
export const ORG_SELLING_AUDIENCE = 'admin:config:features';
export const REPORT_DESK_AUDIENCE = 'marketplace:admin';
export const SELL_AS_ORG_AUDIENCE = SELL_AS_ORG;
export const MODULES_PAGE_LINK = '?view=admin&page=modules';
export const REPORTS_LINK = marketplacePageLink('reports');
export const LISTINGS_LINK = marketplacePageLink('listings');

/** One keyset page of listings (well under PostgREST's 1,000-row cap; a shorter page never ends the read). */
export const LISTING_PAGE = 500;
const ORG_ROLE_CAP = 500;
const PERMISSION_ROW_CAP = 50;
const ROLE_GRANT_CAP = 5000;
const ACTIVE = 'active';

type GrantRow = { role_id: number; permission_id: number };
type ListingRow = { id: string; seller_id: number | null; status: string; gone_closed_at: string | null };
type OfferRow = { id: string; listing_id: string };
type MemberRow = { id: number; role_id: number | null; deleted_at: string | null };

export interface MarketplaceCensus {
    /** The Marketplace switch (lib/modules.ts moduleOn). */
    on: boolean;
    /** Roles resolving both GRANT_NEEDS, the system Client role left out. */
    qualifying: number[];
    /** Of those, the roles without the grant itself (none once an earlier apply granted here). */
    toGrant: number[];
    /**
     * The roles that hold marketplace:sell_as_org once this run's grant is written (their grants satisfy it on the ladder, or
     * this run grants it), the system Client role left out by id: the selling notice's count.
     */
    sellers: number;
    /** This step's notices already stored for its release in the org: an earlier apply's, the marker that it granted. */
    noticesStored: string[];
    /** The org carries this step's mark (an earlier apply granted here, the Marketplace on or off). */
    marked: boolean;
    /** The org's roles: with none, nothing is decided and no mark is written (its first run with roles is its first grant). */
    roleCount: number;
    /** A dry run could not read the notices or the mark: counted as the first run, and the report says so. */
    markerUnread: boolean;
    /** The grant's catalogue row (null only when no role is owed it). */
    sellAsOrgId: number | null;
    /** The org desk's waiting reports (0 while the Marketplace is off: no notice is written then). */
    waitingReports: number;
    /** Active member listings whose owner left on v15, by id. */
    goneListings: string[];
    /** Open offers on those listings. */
    goneOffers: number;
    /** The same owners' other member listings (any other status, or already stamped) with an open offer on them, by id. */
    otherGoneListings: string[];
    /** Open offers on those listings (withdrawn; the listings left as they are). */
    otherGoneOffers: number;
    /** The org's open Marketplace owed rows (the close and the withdrawal refuse while any is open). */
    owedOpen: number;
}

const n = (count: number, one: string, many: string): string => `${count.toLocaleString('en-GB')} ${count === 1 ? one : many}`;

async function marketplaceOn(db: UpliftDb, organizationId: string): Promise<boolean> {
    const { data, error } = await db.from('organizations').select('features').eq('id', organizationId).maybeSingle();
    if (error) throw new UpliftStepError("could not read the org's module switches", { cause: error });
    if (!data) throw new UpliftStepError('the organisation row was not found');
    const raw = (data as { features?: unknown }).features;
    const features = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, { enabled?: boolean } | undefined> : {};
    return moduleOn(features, 'marketplace');
}

/**
 * This step's notices already stored for its release in the org. The runner writes a step's notices only after its apply
 * succeeded, so any of them means an earlier apply granted here (only where the Marketplace was then on: no notice is written
 * where it is off). `strict` (every apply): unreadable refuses the step, since whether to grant cannot be told. A dry run
 * (`plan()`) reads it leniently.
 */
async function storedStepNotices(db: UpliftDb, organizationId: string, strict: boolean): Promise<string[] | null> {
    const keys = [...STEP_NOTICE_KEYS];
    try {
        const rows = await readExactly<{ key: string }>("this step's stored notices", keys.length,
            () => db.from('release_notices').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId)
                .eq('version', MARKETPLACE_V16_RELEASE).eq('module', MARKETPLACE_NOTICE_MODULE).in('key', keys),
            (from, to) => db.from('release_notices').select('id, key').eq('organization_id', organizationId)
                .eq('version', MARKETPLACE_V16_RELEASE).eq('module', MARKETPLACE_NOTICE_MODULE).in('key', keys)
                .order('key', { ascending: true }).range(from, to));
        return rows.map((r) => r.key);
    } catch (e) {
        if (strict) throw e;
        return null;
    }
}

/** This step's mark in the org (strict: unreadable throws; a dry run's lenient read answers null). */
async function grantMarked(db: UpliftDb, organizationId: string, strict: boolean): Promise<boolean | null> {
    const mark = await db.from('platform_audit_log').select('id')
        .eq('action', MARKETPLACE_UPLIFT_MARK).eq('target_type', 'org').eq('target_id', organizationId).order('id', { ascending: true }).limit(1);
    if (mark.error) {
        if (strict) throw new UpliftStepError('could not tell whether an earlier apply granted here', { cause: mark.error });
        return null;
    }
    return ((mark.data ?? []) as unknown[]).length > 0;
}

/**
 * The org's roles, the grant's permission id, and which roles resolve both GRANT_NEEDS and which already hold the grant.
 * `grantedBefore`: an earlier apply granted here, so no role is owed it now.
 */
async function rolesToGrant(db: UpliftDb, organizationId: string, grantedBefore: boolean): Promise<{ roles: RoleRow[]; qualifying: number[]; toGrant: number[]; sellers: number; sellAsOrgId: number | null }> {
    const names = [...new Set([...GRANT_NEEDS.flatMap((p) => grantsSatisfying(p)), ...grantsSatisfying(SELL_AS_ORG), SELL_AS_ORG])];
    const perms = await readExactly<{ id: number; name: string }>('the Marketplace permissions', PERMISSION_ROW_CAP,
        () => db.from('permissions').select('id', { count: 'exact', head: true }).in('name', names),
        (from, to) => db.from('permissions').select('id, name').in('name', names).order('id', { ascending: true }).range(from, to));
    const sellAsOrgId = perms.find((p) => p.name === SELL_AS_ORG)?.id ?? null;
    const roles = await readExactly<RoleRow>("the org's roles", ORG_ROLE_CAP,
        () => db.from('roles').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => db.from('roles').select('id, name, is_system').eq('organization_id', organizationId).order('id', { ascending: true }).range(from, to));
    if (roles.length === 0) return { roles, qualifying: [], toGrant: [], sellers: 0, sellAsOrgId };
    const roleIds = roles.map((r) => r.id);
    const permissionIds = perms.map((p) => p.id);
    const grants = await readExactly<GrantRow>("the roles' Marketplace and Warehouse grants", ROLE_GRANT_CAP,
        () => db.from('role_permissions').select('role_id', { count: 'exact', head: true }).in('role_id', roleIds).in('permission_id', permissionIds),
        (from, to) => db.from('role_permissions').select('role_id, permission_id').in('role_id', roleIds).in('permission_id', permissionIds)
            .order('role_id', { ascending: true }).order('permission_id', { ascending: true }).range(from, to));
    const nameOf = new Map(perms.map((p) => [p.id, p.name]));
    const grantsOf = new Map<number, string[]>(roles.map((r) => [r.id, []]));
    for (const g of grants) {
        const name = nameOf.get(g.permission_id);
        const held = grantsOf.get(g.role_id);
        if (name !== undefined && held !== undefined) held.push(name);
    }
    const client = requireSystemClientRoleId(roles);
    const both = GRANT_NEEDS.map((p) => new Set(rolesHolding(grantsOf, p)));
    const qualifying = roleIds.filter((id) => id !== client && both.every((s) => s.has(id)));
    const toGrant = grantedBefore ? [] : qualifying.filter((id) => !(grantsOf.get(id) ?? []).includes(SELL_AS_ORG));
    // A role is owed the grant and the catalogue has no row to grant: v16-upgrade.sql has not run. Refused, never skipped.
    if (toGrant.length > 0 && sellAsOrgId === null) {
        throw new UpliftStepError('the marketplace:sell_as_org permission is not in the catalogue (v16-upgrade.sql has not run); nothing was granted');
    }
    // Who holds selling for the org after this run: through the ladder (never a role name or tier), the Client role out by id.
    const holding = new Set([...rolesHolding(grantsOf, SELL_AS_ORG), ...toGrant]);
    const sellers = roleIds.filter((id) => id !== client && holding.has(id)).length;
    return { roles, qualifying, toGrant, sellers, sellAsOrgId };
}

/**
 * Every member listing of the org in any status (an org's own listing never), keyset by id (a page a row cap shortened never
 * ends the read). The census sorts them: the active unstamped ones close, the rest only lose their open offers.
 */
async function memberListings(db: UpliftDb, organizationId: string): Promise<ListingRow[]> {
    const out: ListingRow[] = [];
    let after: string | null = null;
    for (;;) {
        let q = db.from('marketplace_listings').select('id, seller_id, status, gone_closed_at')
            .eq('organization_id', organizationId).eq('by_org', false);
        if (after !== null) q = q.gt('id', after);
        const { data, error } = await q.order('id', { ascending: true }).limit(LISTING_PAGE);
        if (error) throw new UpliftStepError("could not read the org's member listings", { cause: error });
        const rows = (data ?? []) as ListingRow[];
        if (rows.length === 0) return out;
        out.push(...rows);
        after = rows[rows.length - 1].id;
    }
}

/**
 * The listings' owners who left (notices.ts isGoneMember's test, read in bulk): no row in the org, deleted, on the system
 * Client ROLE ID, or a permanent ban (not lifted, no end). A temporary ban is not gone.
 */
async function goneOwners(db: UpliftDb, organizationId: string, ownerIds: readonly number[], clientRoleId: number): Promise<Set<number>> {
    const gone = new Set<number>(ownerIds);
    for (const ids of chunksOf([...ownerIds].sort((a, b) => a - b))) {
        const members = await readExactly<MemberRow>("the listings' owners", ids.length,
            () => db.from('users').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).in('id', ids),
            (from, to) => db.from('users').select('id, role_id, deleted_at').eq('organization_id', organizationId).in('id', ids)
                .order('id', { ascending: true }).range(from, to));
        for (const m of members) if (!m.deleted_at && m.role_id !== clientRoleId) gone.delete(m.id);
        const banned = await readExactly<{ user_id: number }>("the owners' permanent bans", ROLE_GRANT_CAP,
            () => db.from('organization_bans').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId)
                .in('user_id', ids).is('lifted_at', null).is('expires_at', null),
            (from, to) => db.from('organization_bans').select('id, user_id').eq('organization_id', organizationId)
                .in('user_id', ids).is('lifted_at', null).is('expires_at', null).order('id', { ascending: true }).range(from, to));
        for (const b of banned) gone.add(b.user_id);
    }
    return gone;
}

const countOffersOn = async (db: UpliftDb, organizationId: string, listingIds: readonly string[]): Promise<number> => {
    let total = 0;
    for (const ids of chunksOf(listingIds)) {
        total += await countExactly('the open offers on those listings', () => db.from('marketplace_contracts')
            .select('id', { count: 'exact', head: true }).eq('listing_org_id', organizationId).in('listing_id', ids).eq('status', 'proposed'));
    }
    return total;
};

/** The open offers on `listingIds`, per id chunk, keyset by id (a shorter page never ends the read; a failure throws). */
async function openOffersOn(db: UpliftDb, organizationId: string, listingIds: readonly string[]): Promise<OfferRow[]> {
    const out: OfferRow[] = [];
    for (const ids of chunksOf(listingIds)) {
        let after: string | null = null;
        for (;;) {
            let q = db.from('marketplace_contracts').select('id, listing_id')
                .eq('listing_org_id', organizationId).in('listing_id', ids).eq('status', 'proposed');
            if (after !== null) q = q.gt('id', after);
            const { data, error } = await q.order('id', { ascending: true }).limit(LISTING_PAGE);
            if (error) throw new UpliftStepError('could not read the open offers on the other listings of members who left', { cause: error });
            const rows = (data ?? []) as OfferRow[];
            if (rows.length === 0) break;
            out.push(...rows);
            after = rows[rows.length - 1].id;
        }
    }
    return out;
}

/**
 * The org's Marketplace as v16 finds it: counts and ids only, every read exact. Org-scoped: throws without an org.
 * `dryRun` (plan() only) reads the stored notices leniently; an apply reads them strictly.
 */
export async function marketplaceCensus(db: UpliftDb, organizationId: string, opts: { dryRun?: boolean } = {}): Promise<MarketplaceCensus> {
    if (!organizationId) throw new Error('marketplaceCensus: organizationId is required');
    const on = await marketplaceOn(db, organizationId);
    const read = await storedStepNotices(db, organizationId, opts.dryRun !== true);
    const noticesStored = read ?? [];
    const mark = await grantMarked(db, organizationId, opts.dryRun !== true);
    const { roles, qualifying, toGrant, sellers, sellAsOrgId } = await rolesToGrant(db, organizationId, noticesStored.length > 0 || mark === true);
    const waitingReports = on
        ? await countExactly("the desk's waiting reports", () => db.from('marketplace_reports').select('id', { count: 'exact', head: true })
            .eq('listing_org_id', organizationId).eq('queue', 'org').in('status', [...REPORT_WAITING_STATUSES]))
        : 0;
    const listings = await memberListings(db, organizationId);
    let goneListings: string[] = [];
    let othersOfGone: string[] = [];
    if (listings.length > 0) {
        const clientRoleId = systemClientRoleId(roles);
        // A Client role that cannot be placed fails closed: nothing is judged gone, so nothing is closed or withdrawn.
        if (clientRoleId === null) throw new UpliftStepError("the org's Client role could not be placed; no listing was closed and no offer withdrawn");
        const owners = [...new Set(listings.map((l) => l.seller_id).filter((id): id is number => typeof id === 'number' && id > 0))];
        const gone = await goneOwners(db, organizationId, owners, clientRoleId);
        const ofGone = listings.filter((l) => l.seller_id === null || gone.has(l.seller_id));
        // Call (a): the active unstamped ones close. The rest (any other status, or stamped) only lose their open offers.
        const closes = (l: ListingRow) => l.status === ACTIVE && l.gone_closed_at === null;
        goneListings = ofGone.filter(closes).map((l) => l.id);
        othersOfGone = ofGone.filter((l) => !closes(l)).map((l) => l.id);
    }
    const goneOffers = goneListings.length > 0 ? await countOffersOn(db, organizationId, goneListings) : 0;
    const otherOffers = othersOfGone.length > 0 ? await openOffersOn(db, organizationId, othersOfGone) : [];
    const otherGoneListings = [...new Set(otherOffers.map((o) => o.listing_id))];
    const owedOpen = goneListings.length > 0 || otherGoneListings.length > 0
        ? await countExactly("the org's open Marketplace owed rows", () => db.from('notifications').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('source', 'marketplace').eq('kind', 'action').is('resolved_at', null))
        : 0;
    return {
        on, qualifying, toGrant, sellers, noticesStored, marked: mark === true, roleCount: roles.length, markerUnread: read === null || mark === null, sellAsOrgId, waitingReports, goneListings, goneOffers,
        otherGoneListings, otherGoneOffers: otherOffers.length, owedOpen,
    };
}

/** The close and the withdrawal refuse while any Marketplace owed row is open (neither can resolve one: the runner owns notifications). */
function assertCloseMayRun(c: MarketplaceCensus): void {
    if ((c.goneListings.length > 0 || c.otherGoneListings.length > 0) && c.owedOpen > 0) {
        throw new UpliftStepError(`refused, nothing of this step was written: ${n(c.owedOpen, 'Marketplace notice is', 'Marketplace notices are')} open in this org, so v16 is already running here; the one-off close of listings whose owner left, with the withdrawal of the open offers on any listing of theirs, runs only before the deploy`);
    }
}

/** marketplace:sell_as_org to each role in `roleIds` (never the Client role; the census left it out). */
export async function grantSellAsOrg(write: UpliftDb, roleIds: readonly number[], permissionId: number | null): Promise<number> {
    if (roleIds.length === 0) return 0;
    if (permissionId === null) throw new UpliftStepError('the marketplace:sell_as_org permission is not in the catalogue; nothing was granted');
    const { data, error } = await write.from('role_permissions')
        .upsert(roleIds.map((role_id) => ({ role_id, permission_id: permissionId })), { onConflict: 'role_id,permission_id', ignoreDuplicates: true })
        .select('role_id');
    if (error) throw new UpliftStepError('could not grant selling for the org', { cause: error });
    return ((data ?? []) as unknown[]).length;
}

/**
 * gone.ts step 2's write for one id chunk: the open offers on the listings in `ids` withdrawn in gone's words, claim-first
 * (pinned to `proposed`, so an accept or a cancel that got there first stands and a re-run moves nothing), org-scoped.
 */
async function withdrawGoneOffers(write: UpliftDb, organizationId: string, ids: readonly string[], nowIso: string): Promise<number> {
    const { data, error } = await write.from('marketplace_contracts')
        .update({ status: 'cancelled', cancelled_at: nowIso, cancel_reason: OFFER_WITHDRAWN_GONE_WORDS, updated_at: nowIso })
        .eq('listing_org_id', organizationId).in('listing_id', ids).eq('status', 'proposed')
        .select('id');
    if (error) throw new UpliftStepError('could not withdraw the open offers on the listings whose owner left', { cause: error });
    return ((data ?? []) as unknown[]).length;
}

/**
 * The one-off close of the ACTIVE listings (call (a)), per id chunk: first the open offers on the listings in `listingIds`
 * withdrawn (withdrawGoneOffers), then each listing closed as gone (gone.ts step 1's write, pinned to `active` and no stamp).
 * Offers first, so a failure between the two writes leaves the listing active and unstamped: the re-run's census reads it
 * again and finishes both. Offers once more after the close, for an offer v15 took between the two writes. The same owner's other listings lose their offers in withdrawOffersOnGoneListings, never closed.
 * Returns what moved.
 */
export async function closeGoneListings(write: UpliftDb, organizationId: string, listingIds: readonly string[], nowIso: string): Promise<{ closed: number; withdrawn: number }> {
    if (!organizationId) throw new Error('closeGoneListings: organizationId is required');
    let closed = 0;
    let withdrawn = 0;
    for (const ids of chunksOf(listingIds)) {
        withdrawn += await withdrawGoneOffers(write, organizationId, ids, nowIso);
        const { data, error } = await write.from('marketplace_listings')
            .update({ status: 'closed', gone_closed_at: nowIso, updated_at: nowIso })
            .eq('organization_id', organizationId).eq('by_org', false).eq('status', ACTIVE).is('gone_closed_at', null).in('id', ids)
            .select('id');
        if (error) throw new UpliftStepError('could not close the listings whose owner left', { cause: error });
        closed += ((data ?? []) as unknown[]).length;
        // v15 is live while the uplift runs: an offer it took between the two writes is withdrawn the same way, in this run.
        withdrawn += await withdrawGoneOffers(write, organizationId, ids, nowIso);
    }
    return { closed, withdrawn };
}

/**
 * The open offers on a gone owner's OTHER member listings (any other status, or already stamped; the census names only those
 * with an open offer) withdrawn with the same claim-first write, per id chunk. No listing is written: each keeps its status,
 * its quantity claimed and its stamp. Returns the offers withdrawn.
 */
export async function withdrawOffersOnGoneListings(write: UpliftDb, organizationId: string, listingIds: readonly string[], nowIso: string): Promise<number> {
    if (!organizationId) throw new Error('withdrawOffersOnGoneListings: organizationId is required');
    let withdrawn = 0;
    for (const ids of chunksOf(listingIds)) withdrawn += await withdrawGoneOffers(write, organizationId, ids, nowIso);
    return withdrawn;
}

export const ORG_SELLING_TITLE = 'The org can trade as itself';
export const ORG_SELLING_BODY = `When v16 arrived, the org could start trading as itself on the Marketplace. Org selling was left **off**: turning it on in ${placeOf('modules')} sends the org's sales to the treasury as money expected.`;
export const REPORT_DESK_TITLE = "Reports on members' listings come to you";
export function reportDeskBody(waiting: number): string {
    const lead = "When v16 arrived, reports on your members' listings began coming to the org's own desk.";
    return waiting === 0 ? `${lead} None were waiting.` : `${lead} ${n(waiting, 'report was', 'reports were')} waiting.`;
}
export const SELL_AS_ORG_TITLE = 'You can sell for the org once it trades as itself';
export function sellAsOrgBody(roles: number): string {
    // The count stays the roles that hold selling after the run: a role that already held it, or holds it without listing the
    // org's stock, is counted, so the figure never qualifies "the roles that could list".
    return `When v16 arrived, the roles that could list the org's stock gained the right to sell for it, once the org trades as itself. ${n(roles, 'role holds', 'roles hold')} it.`;
}

/**
 * The step's notices for a census (pure, so the tests read the words the run writes). Only where the Marketplace is on. A later
 * run (`noticesStored` not empty) grants nothing, so it never adds the selling notice an earlier apply did not write.
 */
export function marketplaceV16Notices(c: Pick<MarketplaceCensus, 'on' | 'qualifying' | 'sellers' | 'waitingReports'> & { noticesStored?: readonly string[] }): ReleaseNoticeDraft[] {
    if (!c.on) return [];
    const stored = c.noticesStored ?? [];
    const out: ReleaseNoticeDraft[] = [
        {
            module: MARKETPLACE_NOTICE_MODULE, key: ORG_SELLING_KEY, priority: 54, audiencePermission: ORG_SELLING_AUDIENCE,
            title: ORG_SELLING_TITLE, body: ORG_SELLING_BODY, link: MODULES_PAGE_LINK, linkLabel: 'Open Modules →',
        },
        {
            module: MARKETPLACE_NOTICE_MODULE, key: REPORT_DESK_KEY, priority: 55, audiencePermission: REPORT_DESK_AUDIENCE,
            title: REPORT_DESK_TITLE, body: reportDeskBody(c.waitingReports), link: REPORTS_LINK, linkLabel: 'Open Reports →',
        },
    ];
    if (c.qualifying.length > 0 && (stored.length === 0 || stored.includes(SELL_AS_ORG_KEY))) {
        out.push({
            module: MARKETPLACE_NOTICE_MODULE, key: SELL_AS_ORG_KEY, priority: 56, audiencePermission: SELL_AS_ORG_AUDIENCE,
            title: SELL_AS_ORG_TITLE, body: sellAsOrgBody(c.sellers), link: LISTINGS_LINK, linkLabel: 'Open the Marketplace →',
        });
    }
    return out;
}

const outcome = (c: MarketplaceCensus, granted: number, closed: number, withdrawn: number, withdrawnElsewhere: number, verb: string): StepOutcome => {
    const defaulted: StepOutcome['defaulted'] = [];
    const unread = c.markerUnread ? "; whether an earlier apply granted here could not be read, so this counts it as the first" : '';
    if (granted > 0) defaulted.push({ what: `marketplace:sell_as_org ${verb}: ${n(granted, 'role', 'roles')} resolving marketplace:list and warehouse:manage${unread}`, rule: MARKETPLACE_V16_RULE });
    if (closed > 0) defaulted.push({ what: `member listings whose owner left on v15, ${verb} closed as gone: ${n(closed, 'listing', 'listings')}, ${n(withdrawn, 'open offer', 'open offers')} withdrawn`, rule: MARKETPLACE_V16_RULE });
    if (withdrawnElsewhere > 0) defaulted.push({ what: `open offers on the other listings of members who left on v15 (paused, draft, expired or sold out; the listings left as they are), ${verb} withdrawn: ${n(withdrawnElsewhere, 'open offer', 'open offers')}`, rule: MARKETPLACE_V16_RULE });
    return { notices: marketplaceV16Notices(c), carried: 0, defaulted, unmatched: { count: 0, ids: [] } };
};

export const marketplaceV16Step: UpliftStep = Object.freeze({
    id: 'marketplace.v16',
    // The v16.0 step, for ever: a 16.1 run never re-runs it (registry.ts).
    release: MARKETPLACE_V16_RELEASE,
    module: MARKETPLACE_NOTICE_MODULE,
    rule: MARKETPLACE_V16_RULE,
    owedSources: Object.freeze([]),
    async plan(ctx: UpliftReadCtx): Promise<StepOutcome> {
        if (!ctx.org.id) throw new Error('marketplace.v16 plan: organizationId is required');
        const c = await marketplaceCensus(ctx.db, ctx.org.id, { dryRun: true });
        assertCloseMayRun(c);
        return outcome(c, c.toGrant.length, c.goneListings.length, c.goneOffers, c.otherGoneOffers, 'to be (a dry run writes nothing)');
    },
    async apply(ctx: UpliftWriteCtx): Promise<StepOutcome> {
        if (!ctx.org.id) throw new Error('marketplace.v16 apply: organizationId is required');
        const c = await marketplaceCensus(ctx.db, ctx.org.id);
        assertCloseMayRun(c);
        const granted = await grantSellAsOrg(ctx.write, c.toGrant, c.sellAsOrgId);
        if (!c.marked && c.roleCount > 0) {
            const { error } = await ctx.write.from('platform_audit_log').insert({
                actor_uid: HELP_UPLIFT_ACTOR, action: MARKETPLACE_UPLIFT_MARK, target_type: 'org', target_id: ctx.org.id,
                summary: 'The uplift gave marketplace:sell_as_org to the roles that could list org stock',
                details: { roleIds: c.toGrant, granted },
            });
            if (error) throw new UpliftStepError('granted selling for the org but could not record it; a re-run finishes this', { cause: error });
        }
        const nowIso = new Date().toISOString();
        const { closed, withdrawn } = c.goneListings.length > 0
            ? await closeGoneListings(ctx.write, ctx.org.id, c.goneListings, nowIso)
            : { closed: 0, withdrawn: 0 };
        const withdrawnElsewhere = c.otherGoneListings.length > 0
            ? await withdrawOffersOnGoneListings(ctx.write, ctx.org.id, c.otherGoneListings, nowIso)
            : 0;
        return outcome(c, granted, closed, withdrawn, withdrawnElsewhere, 'now');
    },
});
