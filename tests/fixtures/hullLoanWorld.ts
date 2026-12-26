// ORG (the lender) and OTHER (the borrowing ally) an Active Alliance, ORG's hull_loans grant to OTHER in force, both orgs'
// directory faces and names; OTHER's people (its alliance officer, the flyer with a callsign, a Client, one who left, one
// banned) and a THIRD org with its own alliance officer and no pair; the lender's hulls an ally may not see beside the two
// it may (WORKHORSE, Loan out. Each test file declares its vi.mock factories (hoisted per file) and builds the fake with
// HULL_LOAN_EXT.
import type { FakeDbExtension, FakeFleetDb, Row } from './fleetDb';
import { seedLoanWorld, ORG, OTHER, M, isoIn, DAY } from './fleetLoanWorld';

export * from './fleetLoanWorld';

export const THIRD = '77777777-7777-4777-8777-777777777777';
export const PAIR = 'abab0000-0000-4000-8000-0000000000ab';
export const TERM = 'c1c10000-0000-4000-8000-0000000000c1';
/** OTHER's people: its alliance officer, the flyer, a Client, one who left, one banned; THIRD's officer. */
export const P = { officer: M.other, flyer: 22, client: 23, departed: 24, banned: 25, third: 31 } as const;
/** More of the lender's hulls, none of which an ally may see. */
export const H = { needsWork: 41, lentAway: 42, retired: 43, goneOwners: 44 } as const;
export const DIRECTORY_NAME = 'Kestrel Salvage';
export const CALLSIGN = 'RAVEN';
/** Every word of the lender's that an ally must never read: hull names, owners, notes. */
export const LENDER_PRIVATE = ['WORKHORSE', 'APOLLO', 'ALBATROSS', 'GHOST', 'HIDDEN', 'Tom Halloran', 'Jo Vance', 'Mira Sovik', 'workhorse notes', 'apollo notes'];
/** Every word of the ally's that the lender must never read: the flyer's name. */
export const FLYER_NAME = 'Rook Flyer';

/** The Alliances tables and columns the lend reads, on the fleet fake. */
export const HULL_LOAN_EXT: FakeDbExtension = {
    columns: {
        organizations: ['name', 'slug'],
        org_alliances: ['id', 'org_a_id', 'org_b_id', 'type', 'status'],
        alliance_terms: ['id', 'organization_id', 'alliance_id', 'partner_org_id', 'kind', 'state'],
        org_directory_profiles: ['organization_id', 'display_name', 'rsi_org_url'],
        member_profiles: ['organization_id', 'user_id', 'callsign'],
    },
    uuidCols: ['org_a_id', 'org_b_id', 'partner_org_id', 'alliance_id', 'borrower_org_id', 'org_alliances.id', 'alliance_terms.id', 'fleet_loans.alliance_term_id'],
};

const hull = (id: number, userId: number, shipId: number, extra: Row): Row => ({
    id, organization_id: ORG, user_id: userId, ship_id: shipId, custom_name: `HULL${id}`, loadout_notes: null, status: 'Active', is_primary: false,
    created_at: isoIn(-30 * DAY), updated_at: isoIn(-DAY), claim_level: 'loanable', condition: 'flyable', berth_id: null, cover_until: null,
    cover_lti: false, cover_told: 0, org_owned: false, lent_out: false, in_storage: false, archived_at: null, archived_by: null, archive_reason: null,
    insurance_opened_at: null, insurance_due_at: null, ...extra,
});

export function seedHullLoanWorld(db: FakeFleetDb): void {
    seedLoanWorld(db);
    const t = db.tables;
    const names: Record<string, [string, string]> = { [ORG]: ['Crimson Wing Collective', 'crimson'], [OTHER]: ['Kestrel Salvage Company', 'kestrel'], [THIRD]: ['Third Wing', 'third'] };
    t.organizations.push({ id: THIRD, features: {}, suspended_at: null, subscription_status: 'active', member_count: 2, over_cap_grace_until: null, pricing_tier: 'free' });
    for (const o of t.organizations) Object.assign(o, { name: names[o.id as string][0], slug: names[o.id as string][1] });
    t.roles.push(...['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: 21 + i, organization_id: THIRD, name, is_system: true })));
    t.users.push(
        { id: P.flyer, organization_id: OTHER, name: FLYER_NAME, avatar_url: null, role_id: 12, deleted_at: null, rsi_handle: 'rook', departed_at: null },
        { id: P.client, organization_id: OTHER, name: 'Clia Client', avatar_url: null, role_id: 11, deleted_at: null, rsi_handle: 'clia', departed_at: null },
        { id: P.departed, organization_id: OTHER, name: 'Dex Departed', avatar_url: null, role_id: 12, deleted_at: null, rsi_handle: 'dex', departed_at: isoIn(-DAY) },
        { id: P.banned, organization_id: OTHER, name: 'Ban Ned', avatar_url: null, role_id: 12, deleted_at: null, rsi_handle: 'ned', departed_at: null },
        { id: P.third, organization_id: THIRD, name: 'Tia Third', avatar_url: null, role_id: 23, deleted_at: null, rsi_handle: 'tia', departed_at: null },
    );
    t.member_profiles = [{ organization_id: OTHER, user_id: P.flyer, callsign: CALLSIGN }];
    t.org_directory_profiles = [
        { organization_id: ORG, display_name: 'Crimson Wing', rsi_org_url: null },
        { organization_id: OTHER, display_name: DIRECTORY_NAME, rsi_org_url: null },
        { organization_id: THIRD, display_name: 'Third Wing', rsi_org_url: null },
    ];
    t.org_alliances = [{ id: PAIR, org_a_id: ORG, org_b_id: OTHER, type: 'Alliance', status: 'Active' }];
    t.alliance_terms = [{ id: TERM, organization_id: ORG, alliance_id: PAIR, partner_org_id: OTHER, kind: 'hull_loans', state: 'in_force' }];
    // An ally may see only WORKHORSE (a member's, Loan out) and APOLLO (org-owned) of the world's hulls; these it may not.
    t.user_ships.push(
        hull(H.needsWork, M.peer, 2, { condition: 'needs_work', status: 'Damaged' }),
        hull(H.lentAway, M.peer, 2, { lent_out: true, status: 'Lent' }),
        hull(H.retired, M.peer, 4, { status: 'Sold', archived_at: isoIn(-DAY), archive_reason: 'sold', archived_by: M.peer }),
        hull(H.goneOwners, M.gone, 4, {}),
    );
}

/** The hull-loan term's state, as a drop or an end leaves it. */
export const setTerm = (db: FakeFleetDb, state: string): void => { (db.tables.alliance_terms[0] as Row).state = state; };
/** An org's Fleet switch. */
export const setFleet = (db: FakeFleetDb, org: string, on: boolean): void => {
    (db.tables.organizations.find((o) => o.id === org) as Row).features = on ? {} : { fleet: { enabled: false } };
};
