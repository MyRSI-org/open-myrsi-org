// =============================================================================
// The two sides of a trade, and who may act for each
// =============================================================================
// A contract has a seller side and a buyer side, each a member or an org.
//   - A member side is that member, in their own org. Nobody else acts for it.
//   - An org side is any live member of THAT org who holds marketplace:sell_as_org, resolved through
//     userHoldsPermission (the role's grants through the ladder; never a role name, never the payload), never a
//     member on the system Client role (by ROLE ID, whatever a custom grant says), and never the member who is the
//     contract's other side: nobody answers for the org on a trade they are personally a party to.
// A caller stands on at most one side. What a standing permits (accept, deliver, receive, cancel, rate) is the
// writer's call (lib/db/marketplace.ts, ./orgListings.ts); every act it takes writes one marketplace_contract_acts row
// (writeAct), naming the org and the member who acted.
//
// Beside the sides: the org's own trading state (Marketplace, org selling, Trade beyond, suspended, locked), the
// default account, the reach of a listing to another org, and the refusals in words (lib/marketplace.ts
// MARKETPLACE_WORDS) with the ONE 404 every missing, foreign or unseen record answers with.

import { supabase, handleSupabaseError, hasFeature, featureIn, getOrgFeatures, isModuleSwitchOn, type OrgFeatures } from '../common.js';
import { switchOn } from '../../modules.js';
import { userHoldsPermission } from '../permissionHolders.js';
import { getOrgEnforcement } from '../organizations.js';
import { RenderableDenial, SecurityDenial } from '../../errors.js';
import { requireUuid } from '../../pgrest.js';
import { log as baseLog } from '../../log.js';
import { termInForce } from '../alliances/terms.js';
import { MARKETPLACE_WORDS, SELL_AS_ORG, type ContractAct, type ContractSide, type MarketplaceWordCode } from '../../marketplace.js';

const log = baseLog.child({ module: 'db.marketplace.sides' });

// ── Refusals ─────────────────────────────────────────────────────────────────

/** Ids only in `fields`. */
export function marketplaceRefusal(organizationId: string, code: MarketplaceWordCode, fields: Record<string, string | number | null>): RenderableDenial {
    const spec = MARKETPLACE_WORDS[code];
    return new RenderableDenial(spec.words, {
        auditEvent: code === 'RECORD_GONE' ? 'marketplace.record.not_found' : 'marketplace.write.refused',
        outcome: code === 'RECORD_GONE' ? 'denied' : 'refused',
        clientCode: code,
        httpStatus: spec.status,
        fields: { organizationId, ...fields },
    });
}

/** A listing's end date as written: none (null), or a date the server parses and writes as ISO; anything else is refused. */
export function listingExpiryOf(v: unknown): string | null {
    if (v === undefined || v === null || v === '') return null;
    const t = typeof v === 'string' ? Date.parse(v) : NaN;
    if (!Number.isFinite(t)) throw new Error('The expiry is not a date.');
    return new Date(t).toISOString();
}

/**
 * Whether a write's end date moves a listing's (read in its org). A moved end date is warned of again: the clock
 * (clock.ts warnExpiring) claims only a row with no `expiry_warned_at`, so each writer that moves `expires_at` clears it.
 * The same date again keeps the stamp (no second warning); a read that fails counts as moved, so a warning is never lost.
 */
export async function expiryMoves(organizationId: string, listingId: string, next: string | null, current?: string | null): Promise<boolean> {
    let was: string | null;
    if (current !== undefined) {
        was = current;
    } else {
        const { data, error } = await supabase.from('marketplace_listings').select('expires_at')
            .eq('id', listingId).eq('organization_id', organizationId).maybeSingle();
        if (error || !data) return true;
        was = (data as { expires_at: string | null }).expires_at;
    }
    if (was === null || next === null) return was !== next;
    return Date.parse(was) !== Date.parse(next);
}

/**
 * A new end date on an EXPIRED listing puts it back on sale. Whether this edit is that: it names an end date that is a date
 * still ahead (or no end date at all) and the listing, read in this org and on this side (a member's or the org's), is Expired
 * now. The caller then sends the edit as Put back on sale's own patch (status active), so it runs every check that act runs
 * (the suspension gate, a moderator's close, the owner who left, the org selling as itself, the stock and the build, an end
 * already past): nothing here decides them. A date already past, a listing in any other state, or a missing or foreign record
 * answers false (the writer says the ONE 404 itself). A read that fails throws, never "no".
 */
export async function expiredListingRelistsOn(organizationId: string, listingId: unknown, expiresAt: unknown, byOrg: boolean): Promise<boolean> {
    if (!organizationId) throw new Error('expiredListingRelistsOn: organizationId is required');
    if (expiresAt === undefined || typeof listingId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(listingId)) return false;
    const ends = listingExpiryOf(expiresAt);
    if (ends !== null && Date.parse(ends) <= Date.now()) return false;
    const { data, error } = await supabase.from('marketplace_listings').select('status')
        .eq('id', listingId).eq('organization_id', organizationId).eq('by_org', byOrg).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the listing' });
    return (data as { status: string } | null)?.status === 'expired';
}

/**
 * A listing put back on sale ends in the future or never. `expiresAt` is the end date it would carry after the write (the
 * patch's, else the one it has); one already past is refused in words, asking for a new one: the clock's next run would
 * expire it again and resolve its offers again.
 */
export function assertReopenEndsAhead(organizationId: string, expiresAt: string | null | undefined, fields: Record<string, string | number | null>): void {
    if (expiresAt === null || expiresAt === undefined) return;
    if (Date.parse(expiresAt) > Date.now()) return;
    throw marketplaceRefusal(organizationId, 'LISTING_ENDED', fields);
}

/** The ONE 404: a missing record, another org's, or one the caller may not see all answer with these words. */
export const recordGone = (organizationId: string, fields: Record<string, string | number | null>): RenderableDenial =>
    marketplaceRefusal(organizationId, 'RECORD_GONE', fields);

// ── Who may act for an org ──────────────────────────────────────────────────

/**
 * May this member act for their org on the Marketplace? A live member of THAT org holding marketplace:sell_as_org
 * through their role, never on the system Client role (by id). The permission is never office-grantable
 * (lib/officeGrants.ts NEVER_OFFICE_GRANTABLE, 036's CHECK), so the role is the whole answer. A read that fails
 * throws (HolderLookupUnavailable): an answer that could not be read is never "yes".
 */
export async function mayActForOrg(organizationId: string, userId: number): Promise<boolean> {
    if (!organizationId) throw new Error('mayActForOrg: organizationId is required');
    return userHoldsPermission(organizationId, userId, SELL_AS_ORG, { source: 'role' });
}

/** The six side columns of a contract (036). */
export interface ContractSideColumns {
    seller_id: number | null;
    seller_org_id: string | null;
    seller_is_org?: boolean | null;
    buyer_id: number | null;
    buyer_org_id: string | null;
    buyer_is_org?: boolean | null;
}

/** Where a caller stands on a contract: the side, and whether they act for its org. */
export interface Standing {
    side: ContractSide;
    asOrg: boolean;
}

const other = (side: ContractSide): ContractSide => (side === 'seller' ? 'buyer' : 'seller');
const sideId = (row: ContractSideColumns, side: ContractSide): number | null => (side === 'seller' ? row.seller_id : row.buyer_id);
const sideOrg = (row: ContractSideColumns, side: ContractSide): string | null => (side === 'seller' ? row.seller_org_id : row.buyer_org_id);
export const sideIsOrg = (row: ContractSideColumns, side: ContractSide): boolean =>
    (side === 'seller' ? row.seller_is_org : row.buyer_is_org) === true;

/** The member side the caller IS (their own id, in their own org), if any. */
function memberSideOf(row: ContractSideColumns, userId: number, organizationId: string): ContractSide | null {
    for (const side of ['seller', 'buyer'] as const) {
        if (!sideIsOrg(row, side) && sideId(row, side) === userId && sideOrg(row, side) === organizationId) return side;
    }
    return null;
}

/**
 * The one side this caller stands on, or null. Their member side first; else an org side of THEIR org, when they may
 * act for it. A member who is one side never stands on the other for the org (the conflict rule above). No permission
 * read happens on a contract with no org side of the caller's org, so member contracts behave exactly as before.
 */
export async function standingOn(row: ContractSideColumns, userId: number, organizationId: string): Promise<Standing | null> {
    if (!organizationId || !Number.isSafeInteger(userId) || userId <= 0) return null;
    const member = memberSideOf(row, userId, organizationId);
    if (member) return { side: member, asOrg: false };
    for (const side of ['seller', 'buyer'] as const) {
        if (!sideIsOrg(row, side) || sideOrg(row, side) !== organizationId) continue;
        // The other side is not this member (memberSideOf found none), so the only question left is the permission.
        if (await mayActForOrg(organizationId, userId)) return { side, asOrg: true };
        return null;
    }
    return null;
}

/** The other side of a standing: the member (an id) or the org it names. */
export function otherSideOf(row: ContractSideColumns, side: ContractSide): { side: ContractSide; isOrg: boolean; memberId: number | null; orgId: string | null } {
    const o = other(side);
    const isOrg = sideIsOrg(row, o);
    return { side: o, isOrg, memberId: isOrg ? null : sideId(row, o), orgId: sideOrg(row, o) };
}

// ── The record of who acted ─────────────────────────────────────────────────

export interface ActInput {
    contractId: string;
    /** The actor's own org (036's party guard holds it to the side's org). */
    organizationId: string;
    actorId: number;
    standing: Standing;
    act: ContractAct;
    stageId?: number | null;
}

/**
 * One marketplace_contract_acts row for an act already taken (the transition before it is the truth). A row that could
 * not be written is logged, never thrown: refusing the call would report failure for work that happened.
 */
export async function writeAct(a: ActInput): Promise<boolean> {
    const { error } = await supabase.from('marketplace_contract_acts').insert({
        contract_id: a.contractId,
        organization_id: a.organizationId,
        actor_id: a.actorId,
        side: a.standing.side,
        as_org: a.standing.asOrg,
        act: a.act,
        stage_id: a.stageId ?? null,
    });
    if (error) {
        log.error('marketplace act not recorded', { contractId: a.contractId, organizationId: a.organizationId, act: a.act, code: error.code });
        return false;
    }
    return true;
}

// ── The org's trading state ─────────────────────────────────────────────────

/**
 * How a judge that withdraws reads an org's switches: `strict` throws when the features could not be read, where a gate
 * reads them off. A withdrawal cannot be undone, so "could not tell" must never read as "off".
 */
export interface SwitchRead { strict?: boolean }

/** isModuleSwitchOn's answer for org selling, on a features blob already read. */
const sellingIn = (features: OrgFeatures): boolean =>
    switchOn(features as Record<string, { enabled?: boolean } | undefined>, 'marketplace', 'org_selling');

/** The org's features, or a throw when they could not be read (never `{}`, never "off"). */
async function featuresOrThrow(organizationId: string): Promise<OrgFeatures> {
    const features = await getOrgFeatures(organizationId);
    if (!features) throw new Error("The org's switches could not be read");
    return features;
}

/**
 * Is the org selling as itself (Admin › Modules: marketplace.org_selling, lib/modules.ts MODULE_SWITCHES)? Marketplace on,
 * the flag on and Finances on; off when unread (strict: a throw). A stored flag reads off while Finances is off.
 */
export async function orgSellingOn(organizationId: string, read: SwitchRead = {}): Promise<boolean> {
    if (!organizationId) throw new Error('orgSellingOn: organizationId is required');
    if (read.strict) return sellingIn(await featuresOrThrow(organizationId));
    return isModuleSwitchOn(organizationId, 'marketplace', 'org_selling');
}

/** The org's default account for its listings (marketplace.default_account_id), or null when none is set or unread. */
export async function orgDefaultAccountId(organizationId: string): Promise<number | null> {
    if (!organizationId) throw new Error('orgDefaultAccountId: organizationId is required');
    const features = await getOrgFeatures(organizationId);
    const raw = (features?.marketplace as { default_account_id?: unknown } | undefined)?.default_account_id;
    return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 ? raw : null;
}

/**
 * The org account an org side trades through (an org listing, an offer made for the org): the one named, else the org's
 * default; in this org and active (NEEDS_ACCOUNT in words).
 */
export async function orgAccountFor(organizationId: string, raw: unknown, fields: Record<string, string | number | null>): Promise<number> {
    if (!organizationId) throw new Error('orgAccountFor: organizationId is required');
    const named = raw === undefined || raw === null ? await orgDefaultAccountId(organizationId) : raw;
    if (typeof named !== 'number' || !Number.isSafeInteger(named) || named <= 0) throw marketplaceRefusal(organizationId, 'NEEDS_ACCOUNT', fields);
    const { data, error } = await supabase.from('treasury_accounts')
        .select('id, is_active')
        .eq('id', named)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to validate the account' });
    const account = data as { id: number; is_active: boolean | null } | null;
    if (!account) {
        throw new SecurityDenial('Treasury account does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { ...fields, organizationId, accountId: named },
        });
    }
    if (account.is_active === false) throw marketplaceRefusal(organizationId, 'NEEDS_ACCOUNT', { ...fields, accountId: named });
    return named;
}

/** What another org's listing or offer reads of an org. */
export interface OrgTradeState {
    marketplace: boolean;
    orgSelling: boolean;
    tradeBeyond: boolean;
    suspended: boolean;
    locked: boolean;
}

/**
 * The org's live trading state. A switch that could not be read is off (strict: a throw); enforcement that could not be read
 * throws.
 */
export async function orgTradeState(organizationId: string, read: SwitchRead = {}): Promise<OrgTradeState> {
    if (!organizationId) throw new Error('orgTradeState: organizationId is required');
    if (read.strict) {
        const [features, enforcement] = await Promise.all([featuresOrThrow(organizationId), getOrgEnforcement(organizationId)]);
        return {
            marketplace: featureIn(features, 'marketplace'),
            orgSelling: sellingIn(features),
            tradeBeyond: featureIn(features, 'marketplace.cross_org_visible'),
            suspended: enforcement.suspended,
            locked: enforcement.locked,
        };
    }
    const [marketplace, orgSelling, tradeBeyond, enforcement] = await Promise.all([
        hasFeature(organizationId, 'marketplace'),
        isModuleSwitchOn(organizationId, 'marketplace', 'org_selling'),
        hasFeature(organizationId, 'marketplace.cross_org_visible'),
        getOrgEnforcement(organizationId),
    ]);
    return { marketplace, orgSelling, tradeBeyond, suspended: enforcement.suspended, locked: enforcement.locked };
}

const trading = (s: OrgTradeState): boolean => s.marketplace && !s.suspended && !s.locked;

/**
 * The listing org gives the party's org allied trade today. Either org drops its own grant; once the listing org's drops,
 * its listings stop crossing to that partner.
 */
async function alliedTrade(listingOrgId: string, partyOrgId: string): Promise<boolean> {
    return termInForce(requireUuid(listingOrgId, 'listingOrgId'), requireUuid(partyOrgId, 'partyOrgId'), 'allied_trade');
}

/** The listing as its reach is judged: its org, its scope and whether the org is the seller. */
export interface ListingReachRow {
    id: string;
    organization_id: string;
    visibility: string;
    by_org: boolean;
}

/**
 * Is this listing live for that party's org? `selling_off`: an org listing whose org has stopped selling as itself
 * (asked first, whoever asks). For another org, `gone` unless the listing's org is trading (Marketplace on, not
 * suspended, not locked), the party's org is trading, and the listing reaches it: a platform listing while both orgs
 * trade beyond, an allied or platform listing while the listing org's allied-trade grant to the party's org is in force
 * (`alliedTrade`). An internal listing never reaches another org. `read.strict`: a switch that could not be read
 * throws, never answers `gone` or `selling_off`.
 */
export async function listingLiveFor(listing: ListingReachRow, partyOrgId: string, read: SwitchRead = {}): Promise<'live' | 'selling_off' | 'gone'> {
    if (!partyOrgId) throw new Error('listingLiveFor: partyOrgId is required');
    if (listing.by_org && !(await orgSellingOn(listing.organization_id, read))) return 'selling_off';
    // In the org the dispatcher has already judged the org's own switch, suspension and lock: nothing more to read.
    if (listing.organization_id === partyOrgId) return 'live';
    if (listing.visibility === 'internal') return 'gone';
    const owner = await orgTradeState(listing.organization_id, read);
    if (!trading(owner)) return 'gone';
    const party = await orgTradeState(partyOrgId, read);
    if (!trading(party)) return 'gone';
    if (listing.visibility === 'platform' && owner.tradeBeyond && party.tradeBeyond) return 'live';
    return (await alliedTrade(listing.organization_id, partyOrgId)) ? 'live' : 'gone';
}
