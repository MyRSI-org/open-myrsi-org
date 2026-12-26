/**
 * Who sees which hull, and the org's hull read (the hrFilters precedent).
 *
 * EVERY fleet read goes through projectHull, the legacy `fleet` / `user_ship_detail` / `fleet_group_detail` reads
 * included (they are retired in 16.1). The rule is the ladder's (lib/fleet/claim.ts) and it has NO officer or Admin
 * bypass: a private hull that is not yours becomes no row at all, anywhere; a Visible or Pledge hull shows its
 * model, role, berth, condition, owner and its name, never the loadout notes; Loan out and org-owned hulls add the
 * notes. An archived hull is its owner's and fleet staff's only. The hull of a member who left, or of a Client (the
 * system Client ROLE ID, never a role name), leaves every list and count — and the counts say so.
 *
 * The org read is EXACT (lib/db/exactReads.ts readExactlyAfter: the count rides the first page, the rest are keyset pages by
 * id under PostgREST's 1,000-row cut, re-counted when it took more than one page) to FLEET_READ_MAX hulls: a read that fails
 * or runs over is an error the caller turns into `unavailable`, never an empty fleet.
 */
import { supabase, getSystemRoles, isModuleOn } from './common.js';
import { SecurityDenial, RenderableDenial } from '../errors.js';
import { FLEET_REFUSALS, type FleetRefusalCode } from '../fleet/refusals.js';
import type { FleetLoanRow } from '../fleet/rows.js';
import { readExactly, readExactlyAfter, chunksOf, chunkCut, ExactReadError } from './exactReads.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { viewerCanSeeOperation } from '../opVisibility.js';
import { claimOf, hullAccess, isHullBorrower, type FleetViewer, type HullFacts } from '../fleet/claim.js';
import { conditionOf, isArchivedRow, isArchiveReason, lentOf, storedOf } from '../fleet/condition.js';
import { capabilityOf } from '../fleet/capability.js';
import { sizeOf } from '../fleet/sizes.js';
import { containsForOr } from '../pgrest.js';
import { atPace, type ReadPace } from './readPace.js';
import type { FleetHull } from '../../types.js';

/** Every hull column a fleet read uses. cover_told (the sweep's marker) never leaves the server: projectHull drops it. */
export const HULL_COLS = 'id, user_id, ship_id, custom_name, loadout_notes, status, is_primary, created_at, updated_at, claim_level, condition, berth_id, cover_until, cover_lti, cover_told, org_owned, lent_out, in_storage, archived_at, archive_reason';
/** The model (pinned by its constraint name: user_ships now has two keys to users, one to platform_ships). */
export const HULL_SHIP_EMBED = 'ship:platform_ships!user_ships_ship_id_fkey(id, name, manufacturer, role, career, size, crew_min, crew_max, cargo_capacity, image_url)';
/** The owner (role_id and deleted_at decide the exclusions; neither leaves the server). */
export const HULL_OWNER_EMBED = 'owner:users!user_ships_user_id_fkey(id, name, avatar_url, role_id, deleted_at)';
export const HULL_SELECT = `${HULL_COLS}, ${HULL_SHIP_EMBED}, ${HULL_OWNER_EMBED}`;

/** The most live hulls one org read holds (an org past it reads `unavailable`, never a part). */
export const FLEET_READ_MAX = 10_000;

export interface HullRow {
    id: number;
    user_id: number;
    ship_id: number;
    custom_name: string | null;
    loadout_notes: string | null;
    status: string | null;
    is_primary: boolean | null;
    created_at: string | null;
    updated_at: string | null;
    claim_level: string | null;
    condition: string | null;
    berth_id: number | null;
    cover_until: string | null;
    cover_lti: boolean | null;
    cover_told?: number | null;
    org_owned: boolean | null;
    lent_out: boolean | null;
    in_storage: boolean | null;
    archived_at: string | null;
    archive_reason: string | null;
    ship?: {
        id: number; name: string; manufacturer: string; role: string | null; career: string | null; size: string | null;
        crew_min: number | null; crew_max: number | null; cargo_capacity: number | null; image_url: string | null;
    } | null;
    owner?: { id: number; name: string | null; avatar_url: string | null; role_id: number | null; deleted_at: string | null } | null;
}

/** The viewer's fleet:manage, through the implication ladder. */
export const fleetManages = (viewer: FleetViewer): boolean => permissionSatisfied(viewer.permissions ?? [], 'fleet:manage');

export const hullFactsOf = (row: Pick<HullRow, 'user_id' | 'claim_level' | 'org_owned' | 'archived_at' | 'status'>): HullFacts => ({
    ownerId: row.user_id,
    claimLevel: claimOf(row.claim_level),
    orgOwned: !!row.org_owned,
    archived: isArchivedRow(row),
});

/** The org's Client role id. Null when it cannot be placed — the callers then refuse (never "no Clients"). */
export async function clientRoleIdOf(organizationId: string): Promise<number | null> {
    if (!organizationId) throw new Error('clientRoleIdOf: organizationId is required');
    const sys = await getSystemRoles(organizationId);
    const id = sys?.client?.id;
    return typeof id === 'number' ? id : null;
}

/** The Client role could not be placed: a fleet read refuses rather than let a Client's hulls into a count. */
export class FleetClientRoleUnplaced extends Error {
    constructor() { super('the org\'s Client role could not be placed'); this.name = 'FleetClientRoleUnplaced'; }
}

export async function requireClientRoleId(organizationId: string): Promise<number> {
    const id = await clientRoleIdOf(organizationId);
    if (id === null) throw new FleetClientRoleUnplaced();
    return id;
}

/**
 * Out of every list and count: the hull of a member who left, or of a Client (by the Client ROLE ID). An org-owned
 * hull never is (its registering officer leaving changes nothing). An owner row that did not come back reads as
 * excluded (fail closed).
 */
export function ownerExcluded(row: { org_owned: boolean | null; owner?: { role_id: number | null; deleted_at: string | null } | null }, clientRoleId: number): boolean {
    if (row.org_owned) return false;
    const o = row.owner;
    if (!o) return true;
    if (o.deleted_at != null) return true;
    return o.role_id === clientRoleId;
}

export interface ProjectOpts {
    manage: boolean;
    clientRoleId: number;
    /** The hull record only: fleet staff may open a departed member's hull by id (to retire it). Never a list. */
    allowExcludedForManage?: boolean;
    /** The open issued loan's borrower (HullFacts.borrower), where the read knows it (the record, My hangar). */
    borrower?: HullFacts['borrower'];
}

/** The hull as this viewer may see it, or null (no row). See the file comment. */
export function projectHull(row: HullRow, viewer: FleetViewer, opts: ProjectOpts): FleetHull | null {
    if (ownerExcluded(row, opts.clientRoleId) && !(opts.allowExcludedForManage && opts.manage)) return null;
    const access = hullAccess({ ...hullFactsOf(row), borrower: opts.borrower ?? null }, viewer, opts.manage);
    if (access === 'none') return null;
    const orgOwned = !!row.org_owned;
    const ship = row.ship ?? null;
    const archived = isArchivedRow(row);
    const hull: FleetHull = {
        id: row.id,
        ownerId: orgOwned ? null : row.user_id,
        owner: orgOwned || !row.owner ? null : { id: row.owner.id, name: row.owner.name ?? 'Member', avatarUrl: row.owner.avatar_url ?? null },
        orgOwned,
        mine: !orgOwned && row.user_id === viewer.id,
        ship: ship ? {
            id: ship.id, name: ship.name, manufacturer: ship.manufacturer, role: ship.role ?? null, career: ship.career ?? null,
            size: ship.size ?? null, crewMin: ship.crew_min ?? null, crewMax: ship.crew_max ?? null,
            cargoCapacity: ship.cargo_capacity ?? null, imageUrl: ship.image_url ?? null,
        } : null,
        name: row.custom_name ?? null,
        claimLevel: claimOf(row.claim_level),
        condition: conditionOf(row),
        berthId: row.berth_id ?? null,
        coverUntil: row.cover_until ?? null,
        coverLti: !!row.cover_lti,
        lentOut: lentOf(row),
        inStorage: storedOf(row),
        isPrimary: !!row.is_primary,
        capability: capabilityOf(ship),
        size: sizeOf(ship?.size ?? null),
        archived: archived ? { at: row.archived_at ?? null, reason: isArchiveReason(row.archive_reason) ? row.archive_reason : (row.status === 'Sold' ? 'sold' : null) } : null,
        createdAt: row.created_at ?? null,
    };
    if (access === 'owner' || access === 'notes' || access === 'borrower') hull.loadoutNotes = row.loadout_notes ?? null;
    return hull;
}

// ── A hull's open loan, and Fleet's refusals ─────────────────────────────────────────────────────────────

/** Every fleet_loans column a loan read or writer uses. The clock's `overdue_told` is the sweep's alone. */
export const LOAN_COLS = 'id, user_ship_id, source, borrower_user_id, borrower_org_id, borrower_guest_user_id, borrower_label, issued_by, issued_at, due_at, condition_out, handover_note, extended_count, nudged_at, nudge_count, returned_at, returned_by, return_outcome, condition_back, created_at';
/**
 * `borrower_guest_user_id` (a partner's flyer, a member of THAT org) never leaves the server as an id: the reads turn it
 * into the guest label (lib/db/alliances/hullLoans.ts loanPartnersOf).
 */
export type LoanRow = { borrower_guest_user_id?: number | null } & Pick<FleetLoanRow,
    'id' | 'user_ship_id' | 'source' | 'borrower_user_id' | 'borrower_org_id' | 'borrower_label' | 'issued_by' | 'issued_at' | 'due_at'
    | 'condition_out' | 'handover_note' | 'extended_count' | 'nudged_at' | 'nudge_count' | 'returned_at' | 'returned_by' | 'return_outcome'
    | 'condition_back' | 'created_at'>;

/** The hull's open loan (one at most: 039's partial UNIQUE), or null. Org-scoped; a failed read throws. */
export async function readOpenLoan(organizationId: string, userShipId: number): Promise<LoanRow | null> {
    if (!organizationId) throw new Error('readOpenLoan: organizationId is required');
    const { data, error } = await supabase.from('fleet_loans').select(LOAN_COLS)
        .eq('organization_id', organizationId).eq('user_ship_id', userShipId).is('returned_at', null).maybeSingle();
    if (error) throw error;
    return (data as unknown as LoanRow | null) ?? null;
}

/** The open loans of these hulls, by hull id. Org-scoped, exact per chunk (a hull has one at most); a failed read throws. */
export async function readOpenLoansOf(organizationId: string, userShipIds: readonly number[]): Promise<Map<number, LoanRow>> {
    if (!organizationId) throw new Error('readOpenLoansOf: organizationId is required');
    const out = new Map<number, LoanRow>();
    for (const chunk of chunksOf([...new Set(userShipIds)])) {
        if (chunk.length === 0) continue;
        const rows = await readExactly<LoanRow>('the open loans', chunk.length,
            () => supabase.from('fleet_loans').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('user_ship_id', chunk).is('returned_at', null),
            (from, to) => supabase.from('fleet_loans').select(LOAN_COLS)
                .eq('organization_id', organizationId).in('user_ship_id', chunk).is('returned_at', null)
                .order('id', { ascending: true }).range(from, to));
        for (const r of rows) out.set(r.user_ship_id, r);
    }
    return out;
}

/** These hulls of this org (any state), by id, with the model and the owner. Exact per chunk; a failed read throws. */
export async function readHullsByIds(organizationId: string, userShipIds: readonly number[]): Promise<Map<number, HullRow>> {
    if (!organizationId) throw new Error('readHullsByIds: organizationId is required');
    const out = new Map<number, HullRow>();
    for (const chunk of chunksOf([...new Set(userShipIds)])) {
        if (chunk.length === 0) continue;
        const rows = await readExactly<HullRow>('the loaned hulls', chunk.length,
            () => supabase.from('user_ships').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).in('id', chunk),
            (from, to) => supabase.from('user_ships').select(HULL_SELECT).eq('organization_id', organizationId).in('id', chunk)
                .order('id', { ascending: true }).range(from, to));
        for (const r of rows) out.set(r.id, r);
    }
    return out;
}

/** The facts hullAccess reads of an open loan's borrower: an ISSUED loan's member, and whether they hold the Client role. */
export async function borrowerFactsOf(organizationId: string, loan: Pick<LoanRow, 'source' | 'borrower_user_id'> | null, clientRoleId: number): Promise<HullFacts['borrower']> {
    if (!loan || loan.source !== 'issued' || loan.borrower_user_id === null) return null;
    const { data, error } = await supabase.from('users').select('id, role_id')
        .eq('organization_id', organizationId).eq('id', loan.borrower_user_id).is('deleted_at', null).maybeSingle();
    if (error) throw error;
    const u = data as { id: number; role_id: number | null } | null;
    // Gone, or unplaced: no borrower access (fail closed).
    if (!u) return null;
    return { id: u.id, client: u.role_id === clientRoleId };
}

/** A refusal in words (lib/fleet/refusals.ts), audited once, its code and status for the client. */
export function fleetRefusal(organizationId: string, code: FleetRefusalCode, fields: Record<string, unknown> = {}, words?: string): RenderableDenial {
    const spec = FLEET_REFUSALS[code];
    return new RenderableDenial(words ?? spec.words, {
        auditEvent: 'fleet.write.refused', outcome: 'refused', clientCode: code, httpStatus: spec.status,
        fields: { organizationId, ...fields },
    });
}

/** The ONE "Ship not found." a writer answers for a hull it may not address (no oracle). */
export const HULL_NOT_FOUND = 'Ship not found.';

const INT4_MAX = 2_147_483_647;
/** A hull id off the wire, or null. */
export const hullIdOf = (v: unknown): number | null => {
    const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d{1,10}$/.test(v) ? Number(v) : NaN);
    return Number.isInteger(n) && n > 0 && n <= INT4_MAX ? n : null;
};

export function hullNotFound(organizationId: string, actor: FleetViewer, userShipId: unknown): SecurityDenial {
    return new SecurityDenial(HULL_NOT_FOUND, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actor.id, userShipId: hullIdOf(userShipId) } });
}

/**
 * Whether a loan's named member borrower may open the hull's record (so a notice's name and link): never a gone owner's hull
 * (a departed member's, a Client's, by the system Client ROLE ID), never one the ladder hides from them (a member's Private
 * hull, a retired one). An ISSUED loan's borrower opens it as its borrower; a carried loan's borrower is no borrower
 * (readHullRecord), so only as any reader of the register would, with fleet:view (`seesRegister`).
 */
export function borrowerMayOpen(row: HullRow, borrowerId: number, clientRoleId: number, loan: { issued: boolean; seesRegister: boolean }): boolean {
    if (ownerExcluded(row, clientRoleId)) return false;
    if (!loan.issued && !loan.seesRegister) return false;
    const facts = { ...hullFactsOf(row), borrower: loan.issued ? { id: borrowerId, client: false } : null };
    return hullAccess(facts, { id: borrowerId, permissions: [] }, false) !== 'none';
}

/**
 * May this viewer open the hull's record? The ONE rule: readHullRecord opens by it, and a repair is given only to a member
 * it lets in (fleetRepairs.ts assignRepair). Never a hull whose owner left or is a Client, unless they are fleet staff;
 * never one the ladder hides from them; then its owner, the open issued loan's borrower, or a fleet viewer.
 */
export function mayOpenHull(row: HullRow, viewer: FleetViewer, opts: { clientRoleId: number; borrower: HullFacts['borrower'] }): boolean {
    const manage = fleetManages(viewer);
    if (ownerExcluded(row, opts.clientRoleId) && !manage) return false;
    const facts = { ...hullFactsOf(row), borrower: opts.borrower };
    if (hullAccess(facts, viewer, manage) === 'none') return false;
    return (!facts.orgOwned && facts.ownerId === viewer.id) || isHullBorrower(facts, viewer) || permissionSatisfied(viewer.permissions ?? [], 'fleet:view');
}

/**
 * Whether anyone but its owner may reach this hull at all: org-owned, or a member's hull not at Private. A member's Private
 * hull is the ONE "Ship not found." to everyone else, fleet staff included (loadHullForWrite below), so work owed on it and
 * notices to staff about it go to its owner or to nobody (fleetNotices.ts reoweLoanDueToStaff, the loan clock).
 */
export const reachableByOthers = (row: Pick<HullRow, 'org_owned' | 'claim_level'>): boolean =>
    !!row.org_owned || claimOf(row.claim_level) !== 'private';

/**
 * The hull this actor may address in a write, or the one "Ship not found." — another org's, a private one not theirs, a
 * departed member's (or a Client's) hull unless they are fleet staff. Retired hulls are found: each writer says what it
 * refuses.
 */
export async function loadHullForWrite(organizationId: string, actor: FleetViewer, rawId: unknown): Promise<HullRow> {
    if (!organizationId) throw new Error('fleet writer: organizationId is required');
    const id = hullIdOf(rawId);
    const row = id === null ? null : await readHull(organizationId, id);
    if (!row) throw hullNotFound(organizationId, actor, rawId);
    const facts = hullFactsOf(row);
    const mine = !facts.orgOwned && facts.ownerId === actor.id;
    if (!mine) {
        const manage = fleetManages(actor);
        if (!reachableByOthers(row)) throw hullNotFound(organizationId, actor, rawId);
        const clientRoleId = await requireClientRoleId(organizationId);
        if (ownerExcluded(row, clientRoleId) && !manage) throw hullNotFound(organizationId, actor, rawId);
    }
    return row;
}

/**
 * Every live hull of the org (archived and v15-Sold left out unless asked for), EXACT, ascending id, with the model and the
 * owner: keyset pages of 1,000 by id (user_ships_org_id_key), the count on the first. Throws on a failed or over-cap read.
 */
export async function readOrgHulls(organizationId: string, opts: { archived?: boolean } = {}): Promise<HullRow[]> {
    if (!organizationId) throw new Error('readOrgHulls: organizationId is required');
    const recount = () => {
        const q = supabase.from('user_ships').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId);
        return opts.archived ? q : q.is('archived_at', null).neq('status', 'Sold');
    };
    const page = (after: HullRow | null, take: number) => {
        const q = supabase.from('user_ships').select(HULL_SELECT, after === null ? { count: 'exact' } : undefined).eq('organization_id', organizationId)
            .order('id', { ascending: true }).limit(take);
        const live = opts.archived ? q : q.is('archived_at', null).neq('status', 'Sold');
        return after === null ? live : live.gt('id', after.id);
    };
    return readExactlyAfter<HullRow>("the org's hulls", FLEET_READ_MAX, (r) => r.id, page, recount);
}

/**
 * readOrgHulls narrowed to these ids: the same live rule (archived and v15-Sold left out) and the same select, for a read
 * that already knows which hulls it needs. One statement per chunk of ids (a hull id is unique, so a chunk holds at most its
 * length); a chunk that comes back short is checked against a head count of the same filters, and a cut one throws, never a
 * hull missing. Ascending id.
 */
export async function readLiveHullsByIds(organizationId: string, userShipIds: readonly number[]): Promise<HullRow[]> {
    if (!organizationId) throw new Error('readLiveHullsByIds: organizationId is required');
    const out: HullRow[] = [];
    for (const chunk of chunksOf([...new Set(userShipIds)].sort((a, b) => a - b))) {
        if (chunk.length === 0) continue;
        const { data, error } = await supabase.from('user_ships').select(HULL_SELECT)
            .eq('organization_id', organizationId).is('archived_at', null).neq('status', 'Sold').in('id', chunk)
            .order('id', { ascending: true }).limit(chunk.length);
        if (error) throw new ExactReadError("could not read the org's hulls", 'read_failed', { cause: error });
        const cut = await chunkCut(data, chunk.length, () => supabase.from('user_ships').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).is('archived_at', null).neq('status', 'Sold').in('id', chunk));
        if (cut) throw new ExactReadError("the org's hulls came back cut", 'changed');
        out.push(...((data ?? []) as unknown as HullRow[]));
    }
    return out;
}

/** What a haul count reads of a hull: its model and condition, whether it is private, and what decides ownerExcluded. No name, no notes. */
const HAUL_HULL_SELECT = 'id, ship_id, claim_level, org_owned, condition, status, ship:platform_ships!user_ships_ship_id_fkey(id, name, cargo_capacity), owner:users!user_ships_user_id_fkey(role_id, deleted_at)';
export type HaulHullRow = Pick<HullRow, 'id' | 'ship_id' | 'claim_level' | 'org_owned' | 'condition' | 'status'> & {
    ship?: { id: number; name: string; cargo_capacity: number | null } | null;
    owner?: { role_id: number | null; deleted_at: string | null } | null;
};

/** The register's live hulls for a count, exact as readOrgHulls is; a read that fails or runs over throws. Private hulls come back and the caller leaves them out. */
export async function readHaulHulls(organizationId: string): Promise<HaulHullRow[]> {
    if (!organizationId) throw new Error('readHaulHulls: organizationId is required');
    return readExactly<HaulHullRow>("the org's hulls", FLEET_READ_MAX,
        () => supabase.from('user_ships').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).is('archived_at', null).neq('status', 'Sold'),
        (from, to) => supabase.from('user_ships').select(HAUL_HULL_SELECT).eq('organization_id', organizationId).is('archived_at', null).neq('status', 'Sold')
            .order('id', { ascending: true }).range(from, to));
}

/**
 * A hull a berth's occupancy counts: a shared one whose owner is not out of every count (a departed member's, a
 * Client's). The ONE rule the berths view, the delete's check and the capacity warnings share, so no answer can be
 * compared with another to place a private hull.
 */
export function countsAsBerthOccupant(row: HullRow, clientRoleId: number): boolean {
    if (ownerExcluded(row, clientRoleId)) return false;
    return !!row.org_owned || row.claim_level !== 'private';
}

/** The live hulls at one berth of this org (every rung — callers apply countsAsBerthOccupant), EXACT. Throws on a failed read. */
export async function readBerthHulls(organizationId: string, berthId: number): Promise<HullRow[]> {
    if (!organizationId) throw new Error('readBerthHulls: organizationId is required');
    return readExactly<HullRow>("the berth's hulls", FLEET_READ_MAX,
        () => supabase.from('user_ships').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId)
            .eq('berth_id', berthId).is('archived_at', null).neq('status', 'Sold'),
        (from, to) => supabase.from('user_ships').select(HULL_SELECT).eq('organization_id', organizationId)
            .eq('berth_id', berthId).is('archived_at', null).neq('status', 'Sold').order('id', { ascending: true }).range(from, to));
}

/**
 * The live hulls at these berths of this org (every rung: callers apply countsAsBerthOccupant), by berth, EXACT in ONE paged
 * read (the berth map: never one read a berth, up to 200 at once). Throws on a failed read.
 */
export async function readHullsAtBerths(organizationId: string, berthIds: readonly number[]): Promise<Map<number, HullRow[]>> {
    if (!organizationId) throw new Error('readHullsAtBerths: organizationId is required');
    const ids = [...new Set(berthIds)];
    const out = new Map<number, HullRow[]>(ids.map((id) => [id, []]));
    if (ids.length === 0) return out;
    const rows = await readExactly<HullRow>("the berths' hulls", FLEET_READ_MAX,
        () => supabase.from('user_ships').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId)
            .in('berth_id', ids).is('archived_at', null).neq('status', 'Sold'),
        (from, to) => supabase.from('user_ships').select(HULL_SELECT).eq('organization_id', organizationId)
            .in('berth_id', ids).is('archived_at', null).neq('status', 'Sold').order('id', { ascending: true }).range(from, to));
    for (const r of rows) if (r.berth_id !== null) out.get(r.berth_id)?.push(r);
    return out;
}

/** One member's hulls (their hangar), archived included, EXACT. A member holds at most 1,000. */
export async function readMemberHulls(organizationId: string, userId: number): Promise<HullRow[]> {
    if (!organizationId) throw new Error('readMemberHulls: organizationId is required');
    return readExactly<HullRow>("the member's hulls", 1_000,
        () => supabase.from('user_ships').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId)
            .eq('user_id', userId).eq('org_owned', false),
        (from, to) => supabase.from('user_ships').select(HULL_SELECT).eq('organization_id', organizationId)
            .eq('user_id', userId).eq('org_owned', false).order('id', { ascending: true }).range(from, to));
}

/**
 * The live hulls these members hold or keep for the org (the unit page's "what it flies"), EXACT under
 * FLEET_READ_MAX, read in chunks of members. Every row still passes projectHull for the viewer: a private hull of
 * somebody else never leaves the server.
 */
export async function readMembersHulls(organizationId: string, userIds: readonly number[]): Promise<HullRow[]> {
    if (!organizationId) throw new Error('readMembersHulls: organizationId is required');
    const out: HullRow[] = [];
    for (const chunk of chunksOf([...new Set(userIds)])) {
        const rows = await readExactly<HullRow>("the unit's hulls", FLEET_READ_MAX,
            () => supabase.from('user_ships').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId)
                .in('user_id', chunk).is('archived_at', null).neq('status', 'Sold'),
            (from, to) => supabase.from('user_ships').select(HULL_SELECT).eq('organization_id', organizationId)
                .in('user_id', chunk).is('archived_at', null).neq('status', 'Sold').order('id', { ascending: true }).range(from, to));
        out.push(...rows);
        if (out.length > FLEET_READ_MAX) throw new Error("readMembersHulls: the unit's hulls are past the read cap");
    }
    return out;
}

/** One hull of this org (any state), or null. */
export async function readHull(organizationId: string, userShipId: number): Promise<HullRow | null> {
    if (!organizationId) throw new Error('readHull: organizationId is required');
    if (!Number.isInteger(userShipId) || userShipId <= 0) return null;
    const { data, error } = await supabase.from('user_ships').select(HULL_SELECT)
        .eq('id', userShipId).eq('organization_id', organizationId).maybeSingle();
    if (error) throw error;
    return (data as unknown as HullRow | null) ?? null;
}

// ── Operations named on a fleet read: through the viewer's gate, else "Another operation" ─────────────────

export type OpRef = { visible: true; id: string; name: string } | { visible: false };

/** The fields of the viewer the operation gate reads (the dispatcher's user, never a payload value). */
export interface FleetOpViewer extends FleetViewer {
    organizationId?: string | null;
    clearanceLevel?: { level?: number | null } | null;
    limitingMarkers?: Array<{ id: number }> | null;
}

/** Markers read per chunk of operations; a chunk that fills it is read as incomplete (every op in it hidden). */
const MARKER_READ_CAP = 1000;
const OP_CHUNK = 25;

/**
 * The operations a fleet read names, each `{ visible: true, name }` only when this viewer could read it: Operations
 * on, the viewer holds operations:view (or manage), the clearance and marker rule (viewerCanSeeOperation, the host-org
 * bypass), never a draft unless they run it, never a PIN operation's name. Anything else — unknown, another org's,
 * a failed read — is `{ visible: false }`. Never throws. `pace`: the week's slot passes SEQUENCED (one statement at a time).
 */
export async function operationRefsFor(organizationId: string, ids: readonly string[], viewer: FleetOpViewer, pace?: ReadPace): Promise<Map<string, OpRef>> {
    const out = new Map<string, OpRef>();
    const distinct = [...new Set(ids.filter((id) => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)))];
    for (const id of distinct) out.set(id, { visible: false });
    if (distinct.length === 0) return out;
    const perms = [...(viewer.permissions ?? [])];
    const manage = permissionSatisfied(perms, 'operations:manage');
    if (!manage && !permissionSatisfied(perms, 'operations:view')) return out;
    try {
        if (!(await isModuleOn(organizationId, 'operations'))) return out;
        for (const chunk of chunksOf(distinct, OP_CHUNK)) {
            const [ops, marks] = await atPace<{ data: unknown; error: unknown }>(pace, [
                async () => await supabase.from('operations').select('id, name, status, owner_id, clearance_level, is_special')
                    .eq('organization_id', organizationId).in('id', chunk).order('id', { ascending: true }).limit(chunk.length),
                async () => await supabase.from('operation_limiting_markers').select('operation_id, marker_id')
                    .in('operation_id', chunk).order('operation_id', { ascending: true }).order('marker_id', { ascending: true }).limit(MARKER_READ_CAP),
            ]);
            if (ops.error || marks.error) continue;
            const markRows = (marks.data ?? []) as Array<{ operation_id: string; marker_id: number }>;
            if (markRows.length >= MARKER_READ_CAP) continue;
            for (const op of (ops.data ?? []) as Array<{ id: string; name: string; status: string; owner_id: number | null; clearance_level: number | null; is_special: boolean | null }>) {
                const markers = markRows.filter((m) => String(m.operation_id).toLowerCase() === op.id.toLowerCase()).map((m) => ({ id: m.marker_id }));
                const seen = viewerCanSeeOperation(
                    { ownerId: op.owner_id ?? undefined, organizationId, clearanceLevel: op.clearance_level, limitingMarkers: markers },
                    { id: viewer.id, organizationId: viewer.organizationId ?? organizationId, permissions: perms, clearanceLevel: viewer.clearanceLevel, limitingMarkers: viewer.limitingMarkers },
                );
                const runs = manage || op.owner_id === viewer.id;
                if (!seen || op.is_special || (op.status === 'Planning' && !runs)) continue;
                out.set(op.id, { visible: true, id: op.id, name: op.name });
            }
        }
    } catch {
        // Every op stays "Another operation": a name is never guessed.
    }
    return out;
}

// ── The hulls a search finds ─────────────────────────────

/**
 * What a hull search matches, for the contract and searchMatrix: an ORG hull's name and the model's name. A member's hull
 * matches on its model alone, because the search shows it only as its model's count: its name is never on that row.
 */
export const HULL_SEARCH_COLUMNS: readonly string[] = Object.freeze(['user_ships.custom_name (org-owned)', 'platform_ships.name']);
/** The claim rungs a member's hull is shared on: a private hull is neither matched nor counted, the owner's own included. */
const SHARED_CLAIMS = ['visible', 'pledged', 'loanable'] as const;
/** The most hulls one search reads: past it the count could be short, so the read fails (never a floor drawn as a count). */
export const HULL_SEARCH_READ_MAX = 1000;

const searchedHulls = (organizationId: string) => supabase.from('user_ships').select(HULL_SELECT)
    .eq('organization_id', organizationId).is('archived_at', null).neq('status', 'Sold')
    .or(`org_owned.is.true,claim_level.in.(${SHARED_CLAIMS.join(',')})`)
    .order('id', { ascending: true }).limit(HULL_SEARCH_READ_MAX);

/** Rows or a throw that carries the PostgREST code alone (a message can quote the filter, and with it the term). */
function hullRowsOrThrow<T>(res: { data: unknown; error: unknown }, what: string): T[] {
    if (res.error || !Array.isArray(res.data)) {
        const e = new Error(`could not read ${what}`) as Error & { code?: string };
        const code = (res.error as { code?: unknown } | null)?.code;
        if (typeof code === 'string' && /^[0-9A-Z]{2,8}$/.test(code)) e.code = code;
        throw e;
    }
    if (res.data.length >= HULL_SEARCH_READ_MAX) throw new Error(`could not read ${what}: over the search's read`);
    return res.data as T[];
}

/**
 * The org's live hulls holding every word, a private hull never among them: an org hull by its name or its model, a
 * member's (shared on a rung) by its model. One read of the catalogue's models for the words, then the hulls through the
 * register's select (HULL_SELECT); the caller projects each through projectHull. Each word is a quoted regex literal.
 */
export async function searchHullRows(organizationId: string, words: readonly string[]): Promise<HullRow[]> {
    if (!organizationId) throw new Error('searchHullRows: organizationId is required');
    if (words.length === 0) return [];
    const models = hullRowsOrThrow<{ id: number; name: string }>(await supabase.from('platform_ships').select('id, name')
        .or(words.map((w) => `name.imatch.${containsForOr(w)}`).join(','))
        .order('id', { ascending: true }).limit(HULL_SEARCH_READ_MAX), 'the models searched');
    let q = searchedHulls(organizationId);
    for (const w of words) {
        const ids = models.filter((m) => typeof m.name === 'string' && m.name.toLowerCase().includes(w.toLowerCase())).map((m) => m.id);
        const arms = [`and(org_owned.is.true,custom_name.imatch.${containsForOr(w)})`];
        if (ids.length > 0) arms.push(`ship_id.in.(${ids.join(',')})`);
        q = q.or(arms.join(','));
    }
    return hullRowsOrThrow<HullRow>(await q, 'the hulls searched');
}

/** The same hulls by id (an org hull) and by model (a member's), for the recents' re-check: the same filter, no words. */
export async function readSearchedHulls(organizationId: string, hullIds: readonly number[], modelIds: readonly number[]): Promise<HullRow[]> {
    if (!organizationId) throw new Error('readSearchedHulls: organizationId is required');
    const arms: string[] = [];
    if (hullIds.length > 0) arms.push(`and(org_owned.is.true,id.in.(${hullIds.join(',')}))`);
    if (modelIds.length > 0) arms.push(`and(org_owned.is.false,ship_id.in.(${modelIds.join(',')}))`);
    if (arms.length === 0) return [];
    return hullRowsOrThrow<HullRow>(await searchedHulls(organizationId).or(arms.join(',')), 'the hulls checked');
}
