// =============================================================================
// Hull loans to an ally
// =============================================================================
// A `hull_loans` term (alliance_terms, organization_id the grantor: the LENDING org, partner_org_id the borrowing org) lets
// the grantor lend the partner org a live, flyable Loan out or org-owned hull. The loan is Fleet's one writer
// (lib/db/fleetLoans.ts issueLoan, its `partner` borrower); the term sits here:
//   - assertHullLoanTerm (the lend): termInForceId(ourOrg, partner, 'hull_loans'), Fleet on in BOTH orgs, the partner
//     not withheld from the lender; else TERM_NOT_IN_FORCE in words. Then Alliances on in BOTH. Returns the term id the
//     loan stamps. partnerBorrowerOf adds the label, read here from the directory (the partner's directory name, else
//     its org's name, at most 80: kit.ts labelOf, the kit precedent), never from the caller.
//   - readLendPartners (`fleet_lend_partners?hull=`, fleet:manage_own): the partners Lend it offers for this hull, only
//     where issueLoan would take it (the lender's rule, partnerHullAccess, no open loan, the term, Fleet in both).
//   - readPartnerHulls (`alliance_partner_hulls?org=`, alliance:manage, the BORROWING org's read): what the lender
//     offers us through partnerHullAccess (model, size and capability, counted), and the hulls it has lent our org
//     (model, out, due, the flyer we named). A drop ends the offer, never an open loan.
//   - nameFlyer: our alliance officer names one of OUR own live members, never a Client by the system Client ROLE ID,
//     nor anyone banned, to fly a hull lent to our org. The one partner column written outside fleet_lend:
//     borrower_guest_user_id, on a loan whose borrower_org_id is ours, whose composite key holds the member in our org.
//     The lender reads it only as the guest label (loanPartnersOf), and both orgs read a flyer only while they are still
//     one of our live members (flyersStillOf: gone, Client or banned since is unnamed again). A partner withheld from a
//     lender-side reader is drawn as another org, its flyer unread.
// Every read here is strict (a failed read throws); every refusal is words; another org's loan is the ONE 404.

import { supabase, handleSupabaseError, moduleSwitchOf } from '../common.js';
import { requireUuid } from '../../pgrest.js';
import { log as baseLog } from '../../log.js';
import { borrowerLabelOf } from '../../fleet/loans.js';
import type { GuestLabel } from '../../guestLabel.js';
import type { IntelReaderSource } from '../../intelReader.js';
import { chunksOf } from '../exactReads.js';
import { filterActivelyBanned } from '../bans.js';
import { readGuestLabels } from '../guestLabels.js';
import { clientRoleIdOf } from '../fleetFilters.js';
import { allianceRefusal } from './requests.js';
import { termContextOf, termInForceId } from './terms.js';
import { labelOf } from './kit.js';
import { orgsWithheldFrom, orgWithheldFrom } from './reads/partners.js';

const log = baseLog.child({ module: 'db.alliances.hullLoans' });
const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/** The label a loan names a partner by when the directory and the org row hold nothing usable. */
const PARTNER_LABEL_FALLBACK = 'A partner org';

/** The other org from the wire: a uuid other than ours, else the ONE 404. */
function otherOrgOf(orgId: string, raw: unknown): string {
    if (typeof raw !== 'string') throw allianceRefusal(orgId, 'RECORD_GONE', {});
    let other: string;
    try { other = requireUuid(raw, 'partnerOrgId').toLowerCase(); } catch { throw allianceRefusal(orgId, 'RECORD_GONE', {}); }
    if (other === orgId.toLowerCase()) throw allianceRefusal(orgId, 'RECORD_GONE', {});
    return other;
}

/** Fleet on in this org, as the registry reads it (a switch that cannot be read is off). */
const fleetOn = async (orgId: string): Promise<boolean> => (await termContextOf(orgId)).featureOn('fleet');

/** A lend to an ally whose Alliances switches could not both be read. */
export const LEND_SWITCH_UNREAD_WORDS = 'Nothing was lent: Alliances could not be checked for both orgs. Try again in a few minutes.';

// ── The lend ────────────────────────────────────────────────────────────────

export interface HullLoanTerm { termId: string; allianceId: string }

/**
 * The hull-loan term `organizationId` (the lender) gives `partnerOrgId` today: an Active Alliance, our grant in force, Fleet
 * on in both orgs, and the partner not withheld from the lending member (none is the narrowest reader). Anything else is
 * TERM_NOT_IN_FORCE in words, the same bytes for a stranger, a dropped term and a withheld partner. Strict.
 */
export async function assertHullLoanTerm(organizationId: string, partnerOrgId: unknown, viewer: IntelReaderSource | null): Promise<HullLoanTerm> {
    if (!organizationId) throw new Error('assertHullLoanTerm: organizationId is required');
    const org = requireUuid(organizationId, 'organizationId').toLowerCase();
    const partner = otherOrgOf(org, partnerOrgId);
    const withheld = await orgWithheldFrom(org, viewer, partner);
    const term = await termInForceId(org, partner, 'hull_loans');
    const [ours, theirs] = await Promise.all([fleetOn(org), fleetOn(partner)]);
    if (!term || withheld || !ours || !theirs) throw allianceRefusal(org, 'TERM_NOT_IN_FORCE', { partnerOrgId: partner });
    // A switched-off Alliances takes no part in a cross-org exchange. Read only past the term, so a stranger's switch is
    // never told; a switch that could not be read lends nothing.
    const [alliesHere, alliesThere] = await Promise.all([moduleSwitchOf(org, 'alliances'), moduleSwitchOf(partner, 'alliances')]);
    if (alliesHere === null || alliesThere === null) throw new Error(LEND_SWITCH_UNREAD_WORDS);
    if (!alliesHere) throw allianceRefusal(org, 'ALLIANCES_OFF_HERE', { partnerOrgId: partner });
    if (!alliesThere) throw allianceRefusal(org, 'ALLIANCES_OFF_THERE_LEND', { partnerOrgId: partner });
    return term;
}

export interface PartnerBorrower { orgId: string; label: string; termId: string }

/** issueLoan's partner borrower: the term asserted, then the partner's label read here (never the caller's). */
export async function partnerBorrowerOf(organizationId: string, partnerOrgId: unknown, viewer: IntelReaderSource | null): Promise<PartnerBorrower> {
    const term = await assertHullLoanTerm(organizationId, partnerOrgId, viewer);
    const orgId = otherOrgOf(organizationId, partnerOrgId);
    return { orgId, termId: term.termId, label: borrowerLabelOf(await labelOf(orgId)) ?? PARTNER_LABEL_FALLBACK };
}
interface ModelRow { id: number; name: string; manufacturer: string | null; role: string | null; career: string | null; size: string | null }
const MODEL_COLS = 'id, name, manufacturer, role, career, size';

/** The catalogue models by id (platform_ships is the catalogue every org shares). Strict. */
async function modelsOf(ids: readonly number[]): Promise<Map<number, ModelRow>> {
    const out = new Map<number, ModelRow>();
    for (const chunk of chunksOf([...new Set(ids)])) {
        if (chunk.length === 0) continue;
        const { data, error } = await supabase.from('platform_ships').select(MODEL_COLS).in('id', chunk).limit(chunk.length);
        handleSupabaseError({ error, message: 'Failed to read the ship models' });
        for (const m of (data ?? []) as ModelRow[]) out.set(Number(m.id), m);
    }
    return out;
}

/**
 * One hull an ally lent our org that the viewer is named to fly: Lent to you's card fields only, never the hull's name,
 * owner, notes or lender.
 */
export interface HullLentToFlyer { loanId: string; model: string; manufacturer: string | null; dueAt: string | null; overdue: boolean; daysOverdue: number }
/** Open partner loans naming one flyer that one read holds (past it: unavailable, never a part). */
export const LENT_TO_FLYER_MAX = 50;
const DAY_MS = 86_400_000;

/**
 * The open loans an ally made to `organizationId` that name `flyerId` (our member, as nameFlyer wrote it) as the one who
 * flies the hull, for My hangar's "Lent to you". Cross-org by the loan alone: a loan row whose borrower_org_id is ours and
 * whose named flyer is this member; each hull read in its lender's org for its model only. Strict: a failed read, or more
 * open than one read holds, throws (the hangar draws it unavailable).
 */
export async function hullsLentToFlyer(organizationId: string, flyerId: number, nowMs = Date.now()): Promise<HullLentToFlyer[]> {
    if (!organizationId) throw new Error('hullsLentToFlyer: organizationId is required');
    if (!isId(flyerId)) return [];
    const { data, error } = await supabase.from('fleet_loans').select('id, organization_id, user_ship_id, due_at')
        .eq('borrower_org_id', organizationId).eq('borrower_guest_user_id', flyerId).is('returned_at', null)
        .order('id', { ascending: true }).limit(LENT_TO_FLYER_MAX + 1);
    handleSupabaseError({ error, message: 'Failed to read the hulls lent to you' });
    const loans = (data ?? []) as Array<{ id: string; organization_id: string; user_ship_id: number; due_at: string | null }>;
    if (loans.length > LENT_TO_FLYER_MAX) throw new Error('hullsLentToFlyer: more open loans than one read holds');
    if (loans.length === 0) return [];
    const shipOf = new Map<string, number>();
    const byLender = new Map<string, number[]>();
    for (const l of loans) byLender.set(l.organization_id, [...(byLender.get(l.organization_id) ?? []), Number(l.user_ship_id)]);
    for (const [lender, ids] of byLender) {
        const { data: hulls, error: hullError } = await supabase.from('user_ships').select('id, ship_id')
            .eq('organization_id', lender).in('id', ids).limit(ids.length);
        handleSupabaseError({ error: hullError, message: 'Failed to read the hulls lent to you' });
        for (const h of (hulls ?? []) as Array<{ id: number; ship_id: number }>) shipOf.set(`${lender}:${Number(h.id)}`, Number(h.ship_id));
    }
    const models = await modelsOf([...shipOf.values()]);
    const out = loans.map((l): HullLentToFlyer => {
        const m = models.get(shipOf.get(`${l.organization_id}:${Number(l.user_ship_id)}`) ?? -1);
        const overdue = l.due_at !== null && Date.parse(l.due_at) <= nowMs;
        return {
            loanId: l.id, model: m?.name ?? 'A hull', manufacturer: m?.manufacturer ?? null, dueAt: l.due_at, overdue,
            daysOverdue: overdue && l.due_at !== null ? Math.max(0, Math.floor((nowMs - Date.parse(l.due_at)) / DAY_MS)) : 0,
        };
    });
    const due = (h: HullLentToFlyer): number => (h.dueAt === null ? Number.POSITIVE_INFINITY : Date.parse(h.dueAt));
    return out.sort((a, b) => due(a) - due(b) || a.loanId.localeCompare(b.loanId));
}

/**
 * Of these named flyers, those still one of `org`'s own live members: not deleted or departed, off its system Client ROLE
 * ID and unbanned (nameFlyer's rule, asked again at every read, so a flyer gone, moved to Client or banned since is drawn
 * as not named). Strict: an unplaced Client role or a failed read throws.
 */
async function flyersStillOf(org: string, ids: readonly number[]): Promise<Set<number>> {
    const want = [...new Set(ids.filter(isId))];
    if (want.length === 0) return new Set();
    const clientRoleId = await clientRoleIdOf(org);
    if (clientRoleId === null) throw new Error("the borrowing org's Client role could not be placed");
    const live: number[] = [];
    for (const chunk of chunksOf(want)) {
        const { data, error } = await supabase.from('users').select('id, role_id, deleted_at, departed_at')
            .eq('organization_id', org).in('id', chunk).limit(chunk.length);
        handleSupabaseError({ error, message: 'Failed to read the flyers' });
        for (const u of (data ?? []) as Array<{ id: number; role_id: number | null; deleted_at: string | null; departed_at: string | null }>) {
            if (u.deleted_at === null && u.departed_at === null && u.role_id !== clientRoleId) live.push(Number(u.id));
        }
    }
    if (live.length === 0) return new Set();
    const banned = await filterActivelyBanned(org, live);
    return new Set(live.filter((id) => !banned.has(id)));
}

// ── The lender's side: a partner as its label, the flyer only as a guest label ─────

/** What a lender-side Fleet reader may draw of its loans' partners: those withheld from it, and each named flyer's label. */
export interface LoanPartners { withheld: ReadonlySet<string>; guests: ReadonlyMap<string, GuestLabel> }

/**
 * For a lender-side reader (fleet_loans, the hull record's band, the hangar line): the partner orgs withheld from `viewer`
 * (orgsWithheldFrom: drawn as another org, never their label or their flyer), and the guest label (callsign, else RSI
 * handle, and their org's short code: lib/guestLabel.ts) of each loan's named flyer, keyed by loan id, only while the flyer
 * is still one of that org's live members (flyersStillOf), each person read in their own org (guestLabels.ts). The lender
 * never reads the partner's member list, a name or an id. Never throws: a withheld read that fails draws every partner as
 * another org (the narrowest reader); a failed flyer read leaves the loans labelled by their org alone (logged).
 */
export async function loanPartnersOf(
    organizationId: string,
    viewer: IntelReaderSource | null | undefined,
    loans: ReadonlyArray<{ id: string; borrower_org_id: string | null; borrower_guest_user_id?: number | null }>,
): Promise<LoanPartners> {
    const guests = new Map<string, GuestLabel>();
    const partnerIds = [...new Set(loans.flatMap((l) => (l.borrower_org_id === null ? [] : [l.borrower_org_id.toLowerCase()])))];
    if (partnerIds.length === 0) return { withheld: new Set(), guests };
    let withheld: Set<string>;
    try {
        withheld = await orgsWithheldFrom(organizationId, viewer, partnerIds);
    } catch (err) {
        log.warn('fleet: whether the partners of loans are withheld could not be read; each drawn as another org', { organizationId, err });
        return { withheld: new Set(partnerIds), guests };
    }
    const named = loans.filter((l) => l.borrower_org_id !== null && !withheld.has(l.borrower_org_id.toLowerCase()) && isId(l.borrower_guest_user_id));
    if (named.length === 0) return { withheld, guests };
    try {
        const byOrg = new Map<string, number[]>();
        for (const l of named) byOrg.set(l.borrower_org_id as string, [...(byOrg.get(l.borrower_org_id as string) ?? []), l.borrower_guest_user_id as number]);
        const flying = new Set<string>();
        for (const [orgId, ids] of byOrg) for (const id of await flyersStillOf(orgId, ids)) flying.add(`${orgId}:${id}`);
        const live = named.filter((l) => flying.has(`${l.borrower_org_id}:${l.borrower_guest_user_id}`));
        const labels = await readGuestLabels(organizationId, live.map((l) => ({ userId: l.borrower_guest_user_id as number, orgId: l.borrower_org_id as string })));
        for (const l of live) {
            const label = labels.get(l.borrower_guest_user_id as number);
            if (label) guests.set(l.id, label);
        }
    } catch (err) {
        log.warn('fleet: the flyers of loans to allies could not be labelled', { organizationId, err });
    }
    return { withheld, guests };
}
