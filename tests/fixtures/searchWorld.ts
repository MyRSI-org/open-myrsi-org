// One org's world for the search boundary tests (searchMatrix, searchNoOracle, searchNeverLogs, searchAddressParity). The
// tables run through the generic PostgREST evaluator (tests/fixtures/intelPostgrestFake.ts); the two database functions
// (the Index, the Wiki's search) are modelled from the arguments the readers pass, which ARE their gate (the SQL's own
// rules are proved by the modules' own tests).

import { makePostgrestFake, type Row } from './intelPostgrestFake';
import type { User } from '../../types';
import { THE_ORG_ID } from '../../lib/installation';

// uuids, as an org id is (the Marketplace's readers refuse any other shape).
export const ORG = '00000000-0000-4000-8000-0000000000a1';
export const OTHER = '00000000-0000-4000-8000-0000000000a2';
export const TERM = 'kestrel';
export const AT = (n: number) => new Date(Date.UTC(2026, 2, 1) + n * 3_600_000).toISOString();
export const NOW = Date.UTC(2026, 9, 1);

export const ROLE = { client: 1, member: 2, dispatcher: 3, admin: 4 } as const;

const MEMBER_PERMS = ['user:manage:self', 'user:view:roster', 'user:toggle_duty', 'operations:view', 'intel:view', 'intel:view:clearance',
    'wiki:view', 'request:create', 'request:accept', 'hr:view', 'fleet:view', 'academy:view', 'marketplace:contract', 'marketplace:view',
    'gov:view', 'finance:view', 'warehouse:view', 'blueprint:view'];

const viewer = (id: number, roleId: number, role: string, permissions: string[], level: number, markers: number[]): User => ({
    id, organizationId: ORG, roleId, role, permissions, name: `Viewer ${id}`, rsiHandle: `viewer${id}`, avatarUrl: '', discordId: '',
    isDuty: false, clearanceLevel: { id: level, level, name: `L${level}`, description: '' }, limitingMarkers: markers.map((m) => ({ id: m, name: `M${m}`, code: `M${m}` })),
} as unknown as User);

/** The four viewers of 27m. */
export const VIEWERS = {
    /** A seeded member: the roster, the board (request:accept), Operations, Intelligence, the Wiki; clearance 0, no caveat. */
    member: viewer(10, ROLE.member, 'Member', MEMBER_PERMS, 0, []),
    /** An officer: operations:manage, the dispatch board and its feedback; clearance 3 and caveat 7 (not intel:manage). */
    officer: viewer(11, ROLE.dispatcher, 'Dispatcher', [...MEMBER_PERMS, 'operations:manage', 'request:dispatch', 'request:view:feedback', 'finance:approve', 'qm:view', 'alliance:view', 'hr:recruiter'], 3, [7]),
    /** A narrow role: their own requests only, no module permission. */
    narrow: viewer(12, ROLE.member, 'Member', ['user:manage:self', 'request:create'], 0, []),
    /** On the system Client role, whatever it holds. */
    client: viewer(13, ROLE.client, 'Client', [...MEMBER_PERMS, 'operations:manage', 'request:dispatch', 'intel:manage'], 5, [7]),
} as const;
export type ViewerName = keyof typeof VIEWERS;

const ROLE_ROW = (id: number, name: string, org = ORG): Row => ({ id, name, is_system: true, organization_id: org, description: '' });

export function userRow(id: number, name: string, over: Row = {}): Row {
    return {
        id, organization_id: ORG, name, display_name: null, rsi_handle: name.replace(/\s+/g, ''), role_id: ROLE.member, created_at: AT(id),
        deleted_at: null, departed_at: null, discord_id: `d${id}`, avatar_url: '', admin_notes: null, personnel_notes: null,
        clearance_level_id: null, clearance_level: null, clearance_reviewed_at: null,
        role: { id: ROLE.member, name: 'Member', description: '', role_permissions: [] },
        ...over,
    };
}

export function requestRow(id: string, n: number, over: Row = {}): Row {
    return {
        id, organization_id: ORG, client_id: 30, unregistered_client_rsi_handle: null, service_type: 'Medical', location: 'Daymar',
        description: `${TERM} pilot down`, status: 'Pending', created_at: AT(n), updated_at: AT(n), client_feedback: null,
        client: { id: 30, name: 'Pat Client', avatar_url: '', rsi_handle: 'PatClient', reputation: 0, role_id: ROLE.client, created_at: AT(0) },
        request_responders: [], statusHistory: [],
        ...over,
    };
}

export const MARKER = (id: number) => ({ marker_id: id, marker: { id, name: `Marker ${id}`, code: `M${id}`, description: '', sync_restricted: false } });

export function opRow(id: string, n: number, over: Row = {}): Row {
    return {
        id, organization_id: ORG, name: `${TERM[0].toUpperCase()}${TERM.slice(1)} ${id}`, type: 'Escort', description: 'Close escort', status: 'Scheduled',
        is_special: false, clearance_level: 0, owner_id: 99, created_at: AT(n), updated_at: AT(n), scheduled_start: AT(n + 1), location_text: 'Crusader',
        owner: null, participants: [], operation_limiting_markers: [], unit: null, location: null, allied_orgs: [], series: null,
        ...over,
    };
}

export function reportRow(id: string, n: number, over: Row = {}): Row {
    return {
        id, organization_id: ORG, target_id: `${TERM}${n}`, subject_type: 'Person', threat_level: 'Low', tags: [], summary: `${TERM} sighted at Yela`,
        evidence_urls: [], external_author: null, affiliated_org: null, created_at: AT(n), classification_level: 0, created_by_id: 99,
        record_kind: 'report', origin: 'local', source_feed_id: null, subject_id: uuid(500 + n),
        createdBy: null, feed: null, intel_report_limiting_markers: [],
        ...over,
    };
}

/** An event (org_events, EVENT_SELECT): the whole org's, posted by someone else, upcoming unless told. */
export function eventRow(id: string, n: number, over: Row = {}): Row {
    return {
        id, organization_id: ORG, kind: 'event', offer_state: null, title: `${TERM[0].toUpperCase()}${TERM.slice(1)} muster ${n}`, starts_at: AT(n),
        place_label: 'Port Olisar', audience: 'org', unit_id: null, on_public_page: false, posted_by: 99, posted_at: AT(0), updated_at: AT(0),
        cancelled_at: null, patch_label: null,
        ...over,
    };
}

/** The org's units (a unit's event reaches it and the units under it): 50 over 51; 52 apart; 59 another org's. */
export const UNITS: Row[] = [
    { id: 50, organization_id: ORG, parent_unit_id: null }, { id: 51, organization_id: ORG, parent_unit_id: 50 },
    { id: 52, organization_id: ORG, parent_unit_id: null }, { id: 59, organization_id: OTHER, parent_unit_id: null },
];

/** The catalogue's models a hull search reads. */
export const SHIPS: Row[] = [
    { id: 1, name: 'Reclaimer', manufacturer: 'Aegis', role: 'Salvage', career: 'Industrial', size: 'large', crew_min: 4, crew_max: 5, cargo_capacity: 180, image_url: null },
    { id: 2, name: 'Cutlass Black', manufacturer: 'Drake', role: 'Fighter', career: 'Combat', size: 'medium', crew_min: 1, crew_max: 3, cargo_capacity: 46, image_url: null },
    { id: 3, name: 'Kestrel Runner', manufacturer: 'Origin', role: 'Courier', career: 'Transport', size: 'small', crew_min: 1, crew_max: 1, cargo_capacity: 2, image_url: null },
];
const OWNERS: Record<number, Row> = {
    10: { id: 10, name: 'Mina Tran', avatar_url: '', role_id: ROLE.member, deleted_at: null },
    11: { id: 11, name: 'Oskar Vale', avatar_url: '', role_id: ROLE.dispatcher, deleted_at: null },
    12: { id: 12, name: 'Ruth Narrow', avatar_url: '', role_id: ROLE.member, deleted_at: null },
    20: { id: 20, name: 'Kestrel Ace', avatar_url: '', role_id: ROLE.member, deleted_at: null },
    22: { id: 22, name: 'Kestrel Buyer', avatar_url: '', role_id: ROLE.client, deleted_at: null },
    24: { id: 24, name: 'Kestrel Deleted', avatar_url: '', role_id: ROLE.member, deleted_at: AT(3) },
};

/** A hull with its model and owner embedded as the register's select reads them; org-owned unless an owner is named. */
export function hullRow(id: number, shipId: number, over: Row = {}): Row {
    const owner = typeof over.user_id === 'number' ? over.user_id : 11;
    return {
        id, organization_id: ORG, user_id: owner, ship_id: shipId, custom_name: null, loadout_notes: `${TERM} loadout`, status: 'Active',
        is_primary: false, created_at: AT(id % 100), updated_at: AT(id % 100), claim_level: 'visible', condition: 'flyable', berth_id: null,
        cover_until: null, cover_lti: false, cover_told: null, org_owned: over.user_id === undefined, lent_out: false, in_storage: false,
        archived_at: null, archive_reason: null,
        ship: SHIPS.find((s) => s.id === shipId) ?? null, owner: OWNERS[owner] ?? null,
        ...over,
    };
}

/** A standing order (government_orders, ORDER_LIST_COLS). */
export function orderRow(id: string, n: number, over: Row = {}): Row {
    return {
        id, organization_id: ORG, number: `SO-${n}`, title: `${TERM[0].toUpperCase()}${TERM.slice(1)} order ${n}`, status: 'active',
        effective_at: AT(n), expires_at: null, issued_at: AT(n), revoked_at: null, created_at: AT(n), issuer_user_id: 99,
        issuer_position_id: null, applies_to_all: true, preamble: 'Standing doctrine', revoked_reason: null,
        body: '', rationale: null, revoked_by_user_id: null, revoked_by_position_id: null, related_bill_id: null,
        ...over,
    };
}

/** An Academy course as the catalogue reads it; published unless told. */
export function courseRow(id: string, title: string, over: Row = {}): Row {
    return {
        id, organization_id: ORG, title, description: 'A course', icon: null, image_url: null, delivery: 'cohort', access: 'open',
        certification_id: null, unit_id: null, min_rank_id: null, status: 'published', created_at: AT(1), updated_at: AT(1), ...over,
    };
}

/** A Marketplace contract between two members of other orgs unless told (`buyer_id`/`seller_id` place ours). */
export function contractRow(id: string, title: string, over: Row = {}): Row {
    return {
        id, listing_id: null, seller_id: 90, seller_org_id: ORG, seller_is_org: false, seller_org_name: null, buyer_id: 91, buyer_org_id: ORG,
        buyer_is_org: false, buyer_org_name: null, kind: 'item', title, quantity: 1, agreed_price_uec: 1000, terms_note: null, status: 'accepted',
        proposed_at: AT(Number(id.slice(-3))), accepted_at: null, delivered_at: null, completed_at: null, cancelled_at: null, cancel_reason: null,
        blueprint_id: null, updated_at: AT(1), ...over,
    };
}

/** A live Marketplace listing of ours by a member unless told. */
export function listingRow(id: string, title: string, over: Row = {}): Row {
    return {
        id, organization_id: ORG, by_org: false, seller_id: 20, kind: 'item', listing_type: 'sell', title, description: 'In good order',
        price_uec: 1000, price_type: 'per_unit', quantity: 2, category_id: null, platform_location_id: null, location: null, tags: [],
        created_at: AT(Number(id.slice(-3))), expires_at: null, status: 'active', review_hidden_at: null, moderation_closed_at: null,
        visibility: 'org', warehouse_stock_id: null, qm_inventory_id: null, blueprint_id: null, ...over,
    };
}

/** A bill or an act (government_legislation). */
export function lawRow(id: number, n: number, over: Row = {}): Row {
    return {
        id, organization_id: ORG, title: `${TERM[0].toUpperCase()}${TERM.slice(1)} Act ${id}`, summary: 'Salvage rights', status: 'Passed',
        author_id: 99, created_at: AT(n), updated_at: AT(n), passed_at: AT(n),
        ...over,
    };
}

/** A ledger line (treasury_ledger_entries, LEDGER_SELECT). */
export function ledgerRow(id: string, n: number, over: Row = {}): Row {
    return {
        id, organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 1000, status: 'confirmed', memo: null,
        counterparty_user_id: null, counterparty_text: null, category: null, source: null, source_id: null, operation_uuid: null,
        related_inventory_id: null, related_entry_id: null, transfer_group_id: null, created_by_user_id: 99, approved_by_user_id: null,
        approved_at: null, notes: `${TERM[0].toUpperCase()}${TERM.slice(1)} line ${n}`, created_at: AT(n), updated_at: AT(n),
        counterparty: null, created_by: null, approved_by: null,
        ...over,
    };
}

/** An advisory (warrants, ADVISORY_COLS), open, on the subject kestrel-one. */
export function advisoryRow(id: string, n: number, over: Row = {}): Row {
    return {
        id, organization_id: ORG, subject_id: uuid(301), target_rsi_handle: `${TERM}-one`, severity: 'high', action: 'Detain', instruction: 'Hold at range',
        reason: 'Fake distress calls', status: 'Active', notes: null, classification_level: 0, closed_at: null, closed_by: null, closed_reason: null,
        review_due_at: null, issued_by: 99, source_feed_id: null, source_label: null, created_at: AT(n), updated_at: AT(n),
        warrant_limiting_markers: [],
        ...over,
    };
}

/** The places the stores hold stock at (quartermaster_locations); one archived. */
export const PLACES: Row[] = [
    { id: 61, organization_id: ORG, name: 'Area18', archived_at: null },
    { id: 62, organization_id: ORG, name: 'Everus', archived_at: null },
    { id: 63, organization_id: ORG, name: 'Port Tressler', archived_at: null },
    { id: 64, organization_id: ORG, name: 'Old Depot', archived_at: AT(2) },
    { id: 65, organization_id: OTHER, name: 'Abroad', archived_at: null },
];
const placeOf = (id: number | null): Row | null => PLACES.find((p) => p.id === id) ?? null;

/** A Warehouse commodity (warehouse_catalog). */
export const whCatalogRow = (id: number, name: string, over: Row = {}): Row => ({ id, organization_id: ORG, name, unit: 'SCU', category: 'refined', archived_at: null, ...over });

/** A stock line as v_warehouse_stock_with_qty reads it, its commodity and place embedded. */
export function whStockRow(id: number, catalogue: Row, placeId: number, quantity: number, minLevel: number | null = null, over: Row = {}): Row {
    return {
        id, organization_id: catalogue.organization_id, catalog_id: catalogue.id, location_id: placeId, quantity_on_hand: quantity, quantity_reserved: 0,
        min_level: minLevel, notes: null, created_at: AT(id % 100), updated_at: AT(id % 100), last_counted_at: null,
        catalog: catalogue, location: placeOf(placeId), ...over,
    };
}

/** An armoury catalogue row (quartermaster_catalog; organization_id null is the platform's). */
export const kitCatalogRow = (id: number, name: string, over: Row = {}): Row => ({ id, organization_id: null, name, category: 'consumable', ...over });

/** An armoury line (quartermaster_inventory), its catalogue row and place embedded; `quantity` is what the view sums. */
export function kitLineRow(id: number, catalogue: Row | null, placeId: number | null, quantity: number, over: Row = {}): Row {
    return {
        id, organization_id: ORG, catalog_id: catalogue?.id ?? null, custom_name: null, location_id: placeId, condition: 'pristine', is_archived: false,
        acquired_at: AT(1), notes: `${TERM} notes`, created_at: AT(id % 100), updated_at: AT(id % 100), catalog: catalogue, location: placeOf(placeId), quantity, ...over,
    };
}

/** A level (quartermaster_levels): an item's floor at a place. */
export const kitLevelRow = (id: number, placeId: number, catalogId: number | null, minLevel: number, over: Row = {}): Row =>
    ({ id, organization_id: ORG, location_id: placeId, catalog_id: catalogId, custom_name: null, min_level: minLevel, set_at: AT(1), set_by_id: null, ...over });

/** A registered blueprint (blueprints), its owner embedded as the Registry's select reads it. */
export const blueprintRow = (id: number, itemName: string, over: Row = {}): Row => ({
    id, organization_id: ORG, owner_id: 20, qm_catalog_id: null, item_name: itemName, category: 'Weapons', notes: null, offers_crafting: false,
    reference_url: null, created_at: AT(id % 100), updated_at: AT(id % 100), owner: { id: 20, name: 'Kestrel Ace', avatar_url: '', rsi_handle: 'KestrelAce' }, ...over,
});

export interface SubjectFixture { id: string; org: string; handle: string; level: number; markers: number[] }
/**
 * An org we may have a relationship with: its face (name, slug: the code is the slug's letters and digits), our pair with it
 * (or none: the directory only), and its Intelligence org subject (filed under its name) with one record at `level`.
 */
export interface PartnerFixture { id: string; name: string; slug: string; pair: Row | null; subject: { id: string; level: number } | null }
export function pairRow(id: string, partner: string, over: Row = {}): Row {
    const [a, b] = ORG < partner ? [ORG, partner] : [partner, ORG];
    return {
        id, org_a_id: a, org_b_id: b, type: 'Alliance', status: 'Active', initiated_by: ORG, created_at: AT(1), expires_at: null, nudged_at: null,
        closed_reason: null, closed_at: null, ...over,
    };
}
/** A People Ops case (hr_applications): a Routine conduct case about member 20 unless said. */
export function caseRow(id: string, n: number, over: Row = {}): Row {
    return {
        id, organization_id: ORG, kind: 'conduct', sensitivity: 'routine', origin: 'staff', applicant_name: 'Kestrel Ace', rsi_handle: 'KestrelAce',
        assigned_recruiter_id: null, subject_user_id: 20, linked_user_id: null, complainant_user_id: null, complainant_withheld: false, outcome: null,
        ladder_stage: null, court_from_stage: null, ban_id: null, stage_due_at: null, stage_id: null, vacancy_id: null, created_at: AT(n), decided_at: null,
        outcome_shown: null, reapply_after: null, notes: null, vetting_data: null, ...over,
    };
}
/** A member's own application (origin self) to an opening. */
export const ownApplication = (id: string, n: number, userId: number, name: string, vacancy: string, over: Row = {}): Row =>
    caseRow(id, n, { kind: 'application', origin: 'self', subject_user_id: null, linked_user_id: userId, applicant_name: name, rsi_handle: name.replace(/\s+/g, ''), vacancy_id: vacancy, ...over });
/** A case log line naming members (recusal reads them). */
export const caseLogRow = (id: string, caseId: string, named: number[]): Row => ({
    id, application_id: caseId, organization_id: ORG, named_user_ids: named, statement_by_user_id: null, entry_kind: 'note', internal: true, message: 'noted', user_id: 99, created_at: AT(1),
});
export const partnerOf = (id: string, name: string, slug: string, pair: Row | null, subject: { id: string; level: number } | null = null): PartnerFixture =>
    ({ id, name, slug, pair, subject });
export interface WikiFixture { id: string; org: string; title: string; level: number; caveats: number[]; text: string }

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Every row, by kind, with who may read it. `withheld` rows are the ones a viewer's answer must never feel. */
export function baseWorld() {
    const users: Row[] = [
        userRow(10, 'Mina Tran'), userRow(11, 'Oskar Vale', { role_id: ROLE.dispatcher }), userRow(12, 'Ruth Narrow'), userRow(13, 'Cass Client', { role_id: ROLE.client }),
        userRow(20, 'Kestrel Ace'),
        userRow(21, 'Kestrel Gone', { departed_at: AT(2) }),
        userRow(22, 'Kestrel Buyer', { role_id: ROLE.client }),
        userRow(23, 'Kestrel Abroad', { organization_id: OTHER }),
        userRow(24, 'Kestrel Deleted', { deleted_at: AT(3) }),
        userRow(30, 'Pat Client', { role_id: ROLE.client }),
    ];
    const requests: Row[] = [
        requestRow('SR-KES001', 10, { client_id: 12, client: { id: 12, name: 'Ruth Narrow', avatar_url: '', rsi_handle: 'RuthNarrow', reputation: 0, role_id: ROLE.member, created_at: AT(0) } }),
        requestRow('SR-KES002', 11),
        requestRow('SR-KES003', 12, { organization_id: OTHER }),
        // The term only in the feedback: never matched, for anyone.
        requestRow('SR-KES004', 13, { description: 'pilot down', client_feedback: `${TERM} crew were late` }),
    ];
    const ops: Row[] = [
        opRow(uuid(101), 20),
        opRow(uuid(102), 21, { clearance_level: 3 }),
        opRow(uuid(103), 22, { operation_limiting_markers: [MARKER(7)] }),
        opRow(uuid(104), 23, { is_special: true }),
        opRow(uuid(105), 24, { status: 'Planning' }),
        opRow(uuid(106), 25, { is_special: true, participants: [{ operation_id: uuid(106), user_id: 10, joined_at: AT(25), user: null, ship: null }] }),
        // The term only beside a link in its description: a description carrying a link is never searched.
        opRow(uuid(107), 26, { name: 'Patrol', description: `${TERM} [[page:${uuid(900)}#abcdef]]` }),
        opRow(uuid(108), 27, { organization_id: OTHER }),
    ];
    const participants: Row[] = [{ operation_id: uuid(106), user_id: 10, joined_at: AT(25) }];
    const reports: Row[] = [
        reportRow(uuid(201), 30),
        reportRow(uuid(202), 31, { classification_level: 3 }),
        reportRow(uuid(203), 32, { intel_report_limiting_markers: [MARKER(7)] }),
        reportRow(uuid(204), 33, { organization_id: OTHER }),
    ];
    const subjects: SubjectFixture[] = [
        { id: uuid(301), org: ORG, handle: `${TERM}-one`, level: 0, markers: [] },
        { id: uuid(302), org: ORG, handle: `${TERM}-deep`, level: 3, markers: [] },
        { id: uuid(303), org: ORG, handle: `${TERM}-shadow`, level: 0, markers: [7] },
        { id: uuid(304), org: OTHER, handle: `${TERM}-abroad`, level: 0, markers: [] },
    ];
    const pages: WikiFixture[] = [
        { id: uuid(401), org: ORG, title: 'Kestrel handbook', level: 0, caveats: [], text: `how a ${TERM} flies` },
        { id: uuid(402), org: ORG, title: 'Kestrel deep notes', level: 3, caveats: [], text: `${TERM} routes` },
        { id: uuid(403), org: ORG, title: 'Kestrel shadow notes', level: 0, caveats: [7], text: `${TERM} drops` },
        { id: uuid(404), org: OTHER, title: 'Kestrel abroad', level: 0, caveats: [], text: TERM },
    ];
    // hulls. The org's own Reclaimer "Magpie" and Cutlass "Kestrel Wing"; three members' Reclaimers shared on a rung; and
    // the withheld: a private Reclaimer (the member viewer's own), a deleted member's, a Client's, another org's hull, an
    // archived one, and a member's Cutlass NAMED "Kestrel" (a member's hull name is never matched).
    const hulls: Row[] = [
        hullRow(1001, 1, { custom_name: 'Magpie' }),
        hullRow(1010, 2, { custom_name: 'Kestrel Wing' }),
        hullRow(1002, 1, { user_id: 20, claim_level: 'loanable' }),
        hullRow(1003, 1, { user_id: 11, claim_level: 'loanable' }),
        hullRow(1004, 1, { user_id: 12, claim_level: 'loanable' }),
        hullRow(1005, 1, { user_id: 10, claim_level: 'private' }),
        hullRow(1006, 1, { user_id: 24 }),
        hullRow(1007, 1, { user_id: 22 }),
        hullRow(1008, 1, { custom_name: 'Kestrel Abroad', organization_id: OTHER }),
        hullRow(1009, 2, { custom_name: 'Kestrel Old', archived_at: AT(4), archive_reason: 'sold' }),
        hullRow(1011, 2, { user_id: 20, custom_name: 'Kestrel' }),
        // A member's hull only shown or pledged is not lent to the org: never counted.
        hullRow(1012, 1, { user_id: 20, claim_level: 'visible' }),
        hullRow(1013, 1, { user_id: 11, claim_level: 'pledged' }),
    ];
    // courses. A published one; a draft, another org's, and one holding the word only in its description, withheld.
    const courses: Row[] = [
        courseRow(uuid(601), 'Kestrel basics'),
        courseRow(uuid(602), 'Kestrel advanced', { status: 'draft' }),
        courseRow(uuid(603), 'Kestrel abroad', { organization_id: OTHER }),
        courseRow(uuid(604), 'Pilot school', { description: `flying the ${TERM}` }),
    ];
    // contracts. The member viewer's own (a buyer) and the officer's (a seller), each on their member side; withheld:
    // another member's, another org's member with the same id, the org's own side (nobody here may act for the org), and
    // the viewer's own holding the word only in its terms.
    const contracts: Row[] = [
        contractRow(uuid(701), 'Kestrel hull sale', { buyer_id: 10 }),
        contractRow(uuid(702), 'Kestrel escort', { seller_id: 11 }),
        contractRow(uuid(703), 'Kestrel parts', { buyer_id: 20 }),
        contractRow(uuid(704), 'Kestrel abroad', { buyer_id: 10, buyer_org_id: OTHER }),
        contractRow(uuid(705), 'Kestrel org sale', { seller_is_org: true, seller_id: null }),
        contractRow(uuid(706), 'Medical run', { buyer_id: 10, terms_note: TERM }),
    ];
    // listings. Ours, live, by the word in the title and in the description; withheld: one under review, one closed by
    // moderation, an expired one, and an ally's and the platform's (a search never reaches past our org).
    const listings: Row[] = [
        listingRow(uuid(801), 'Kestrel parts'),
        listingRow(uuid(802), 'Pilot gear', { description: `spares for a ${TERM}` }),
        listingRow(uuid(803), 'Kestrel hidden', { review_hidden_at: AT(5) }),
        listingRow(uuid(804), 'Kestrel closed', { moderation_closed_at: AT(5) }),
        listingRow(uuid(805), 'Kestrel expired', { expires_at: AT(1) }),
        listingRow(uuid(806), 'Kestrel allied', { organization_id: OTHER, visibility: 'allied' }),
        listingRow(uuid(807), 'Kestrel platform', { organization_id: OTHER, visibility: 'platform' }),
    ];
    // Government. An order in force, one revoked and one past its expiry (ended: only on "Show ended orders too"), another
    // member's draft, another org's; an act, a bill in debate, an act matched by its summary, another member's draft bill,
    // another org's act.
    const orders: Row[] = [
        orderRow(uuid(601), 14),
        orderRow(uuid(602), 9, { status: 'revoked', revoked_at: AT(40) }),
        orderRow(uuid(603), 15, { expires_at: AT(16) }),
        orderRow(uuid(604), 41, { status: 'draft', issued_at: null }),
        orderRow(uuid(605), 42, { organization_id: OTHER }),
    ];
    const laws: Row[] = [
        lawRow(701, 50),
        lawRow(702, 51, { title: 'Kestrel salvage bill', status: 'Debate' }),
        lawRow(703, 52, { title: 'Salvage Act', summary: `Who may claim a ${TERM} wreck` }),
        lawRow(704, 53, { title: 'Kestrel draft bill', status: 'Draft' }),
        lawRow(705, 54, { organization_id: OTHER }),
    ];
    // The ledger. A line found by its note, one by its reference, one by its payee typed as text; a line tied to an
    // operation above the member's clearance (its memo withheld from them, the desk reads it whole); another org's.
    const ledger: Row[] = [
        ledgerRow(uuid(901), 60),
        ledgerRow(uuid(902), 61, { notes: 'Fuel run', memo: 'KESTREL-02' }),
        ledgerRow(uuid(903), 62, { notes: 'Fuel run', counterparty_text: 'Kestrel Traders', entry_type: 'withdrawal' }),
        ledgerRow(uuid(904), 63, { operation_uuid: uuid(102), entry_type: 'payout' }),
        ledgerRow(uuid(905), 64, { organization_id: OTHER }),
    ];
    // advisories, each holding the word in its handle unless said: open at the member's level; above clearance; behind a
    // caveat; on no subject (no record to open); closed; another org's; the word only in its reason.
    const advisories: Row[] = [
        advisoryRow(uuid(1201), 80),
        advisoryRow(uuid(1202), 81, { classification_level: 3 }),
        advisoryRow(uuid(1203), 82, { warrant_limiting_markers: [MARKER(7)] }),
        advisoryRow(uuid(1204), 83, { subject_id: null }),
        advisoryRow(uuid(1205), 84, { closed_at: AT(90), status: 'Closed' }),
        advisoryRow(uuid(1206), 85, { organization_id: OTHER, subject_id: uuid(304) }),
        advisoryRow(uuid(1207), 86, { target_rsi_handle: 'falcon', reason: `${TERM} sighted`, instruction: `${TERM} at range` }),
    ];
    // The stores. A commodity at three places, one below its level; withheld: an archived commodity, another org's line, and a line
    // whose word is only in its notes. The armoury: a catalogue item at two places (two condition lines at one, one below its level),
    // a typed name; withheld: an archived line, another org's line, a line with the word only in its notes.
    const fuel = whCatalogRow(51, 'Kestrel Fuel');
    const whStock: Row[] = [
        whStockRow(501, fuel, 61, 180), whStockRow(502, fuel, 62, 28, 10), whStockRow(503, fuel, 63, 6, 20),
        whStockRow(504, whCatalogRow(52, 'Kestrel Ore', { archived_at: AT(3) }), 61, 50),
        whStockRow(505, whCatalogRow(53, 'Kestrel Abroad', { organization_id: OTHER }), 65, 40),
        whStockRow(506, whCatalogRow(54, 'Titanium'), 61, 70, null, { notes: TERM }),
    ];
    const medigel = kitCatalogRow(71, 'Kestrel Medigel');
    const kit: Row[] = [
        kitLineRow(601, medigel, 61, 100), kitLineRow(602, medigel, 61, 20, { condition: 'used' }), kitLineRow(603, medigel, 63, 3),
        kitLineRow(604, null, 62, 40, { custom_name: 'Kestrel ration' }),
        kitLineRow(605, medigel, 62, 9, { is_archived: true }),
        kitLineRow(606, medigel, 65, 7, { organization_id: OTHER }),
        kitLineRow(607, kitCatalogRow(72, 'Visor'), 61, 5),
    ];
    const kitLevels: Row[] = [kitLevelRow(701, 63, 71, 10), kitLevelRow(702, 61, 71, 50)];
    // The Registry. Two of ours by their item name; withheld: another org's, and one holding the word only in its notes.
    const blueprints: Row[] = [
        blueprintRow(1301, 'Kestrel Rifle', { offers_crafting: true }), blueprintRow(1302, 'Kestrel Armour'),
        blueprintRow(1303, 'Kestrel Abroad', { organization_id: OTHER }), blueprintRow(1304, 'Pistol', { notes: `${TERM} variant` }),
    ];
    // Relations. An ally whose subject the officer clears (found); a neutral partner whose subject holds a record above the
    // officer (hatched: never found); a request we sent, still open (found); one found by its code alone; withheld: an ended
    // relationship, an expired request, another org's pair, an org in the directory only.
    const partners: PartnerFixture[] = [
        partnerOf(uuid(1601), 'Kestrel Wing', 'kwing', pairRow(uuid(1651), uuid(1601)), { id: uuid(1701), level: 0 }),
        partnerOf(uuid(1602), 'Kestrel Shadow', 'kshadow', pairRow(uuid(1652), uuid(1602), { type: 'Neutral' }), { id: uuid(1702), level: 5 }),
        partnerOf(uuid(1603), 'Kestrel Bound', 'kbound', pairRow(uuid(1653), uuid(1603), { status: 'Pending', expires_at: '2026-12-01T00:00:00.000Z' })),
        partnerOf(uuid(1604), 'Kestrel Ended', 'kended', pairRow(uuid(1654), uuid(1604), { status: 'Ended', closed_at: AT(3) })),
        partnerOf(uuid(1605), 'Kestrel Stranger', 'kstranger', null),
        partnerOf(uuid(1606), 'Kestrel Elsewhere', 'kelse', { ...pairRow(uuid(1656), uuid(1606)), org_a_id: OTHER, org_b_id: uuid(1606), initiated_by: OTHER }),
        partnerOf(uuid(1607), 'Kestrel Lapsed', 'klapsed', pairRow(uuid(1657), uuid(1607), { status: 'Pending', initiated_by: uuid(1607), expires_at: AT(5) })),
        partnerOf(uuid(1608), 'Falcon Group', 'kestrel9', pairRow(uuid(1658), uuid(1608), { type: 'Rivalry' })),
    ];
    // People Ops. A door application (no account) and the member's own application to the "Kestrel pilot" opening (both read
    // in full by the officer, a caseworker; the member finds their own by the self rule); another member's application (the
    // narrow viewer's own); a case about the member (the officer reads it, the member never finds it); withheld: a Restricted
    // case (the officer reads its row only), a Sealed one, one the officer is recused from (named in its log), one about the
    // officer, another org's, and one holding the word only in its notes.
    const openings: Row[] = [{ id: uuid(2201), organization_id: ORG, title: 'Kestrel pilot', department: 'Flight', status: 'open' }];
    const cases: Row[] = [
        caseRow(uuid(2101), 70, { kind: 'application', origin: 'self', subject_user_id: null, applicant_name: 'Kestrel Recruit', rsi_handle: 'KRecruit' }),
        caseRow(uuid(2102), 71, { sensitivity: 'restricted' }),
        caseRow(uuid(2103), 72, { sensitivity: 'sealed' }),
        caseRow(uuid(2104), 73),
        caseRow(uuid(2105), 74, { subject_user_id: 11, applicant_name: 'Kestrel Oskar' }),
        caseRow(uuid(2106), 75, { organization_id: OTHER }),
        ownApplication(uuid(2107), 76, 10, 'Mina Tran', uuid(2201)),
        ownApplication(uuid(2108), 77, 12, 'Ruth Narrow', uuid(2201)),
        caseRow(uuid(2109), 78, { applicant_name: 'Plain Case', rsi_handle: 'Plain', notes: TERM }),
        caseRow(uuid(2110), 79, { subject_user_id: 10, applicant_name: 'Mina Tran', rsi_handle: 'KestrelMina' }),
    ];
    const caseLogs: Row[] = [caseLogRow(uuid(2301), uuid(2104), [11])];
    // The events. The whole org's; a unit's the member is not under; a cancelled one (found, as the Cancelled tab lists it);
    // another org's for its allies; a patch day still only offered; one for allies of ours; one the member posted for a unit
    // they are not in.
    const events: Row[] = [
        eventRow(uuid(1401), 40),
        eventRow(uuid(1402), 41, { audience: 'unit', unit_id: 51 }),
        eventRow(uuid(1403), 42, { cancelled_at: AT(43), place_label: 'Everus' }),
        eventRow(uuid(1404), 44, { organization_id: OTHER, audience: 'allies' }),
        eventRow(uuid(1405), 45, { kind: 'patch_day', offer_state: 'offered', patch_label: TERM }),
        eventRow(uuid(1406), 46, { audience: 'allies' }),
        eventRow(uuid(1407), 47, { audience: 'unit', unit_id: 52, posted_by: 10 }),
    ];
    return { users, requests, ops, participants, reports, subjects, pages, hulls, courses, contracts, listings, orders, laws, ledger, advisories, whStock, kit, kitLevels, blueprints, partners, openings, cases, caseLogs, events, units: UNITS.map((u) => ({ ...u })) };
}
/** A warehouse stock row a listing may link, joined to its catalogue entry's platform commodity (045's `q` arm). */
export interface ShelfStock { id: string; org: string; commodity: string }
export type World = ReturnType<typeof baseWorld> & { shelfStock?: ShelfStock[] };

/** Who reads what: the ids each viewer's group holds (absent: the group is not in the answer). */
export const EXPECTED: Record<Exclude<ViewerName, 'client'>, Partial<Record<string, string[]>>> = {
    member: {
        member: ['20'], request: ['SR-KES001', 'SR-KES002'], operation: [uuid(101), uuid(106)], event: [uuid(1401), uuid(1403), uuid(1406), uuid(1407)],
        subject: [uuid(301)], report: [uuid(201)], wiki: [uuid(401)], hull: ['1010'], course: [uuid(601)], contract: [uuid(701)], listing: [uuid(801), uuid(802)],
        law: ['701', '702', '703'], order: [uuid(601)], ledger: [uuid(901), uuid(902), uuid(903)], advisory: [uuid(1201)],
        stock: ['wh-51'], blueprint: ['1301', '1302'], case: [uuid(2107)],
    },
    officer: {
        member: ['20'], request: ['SR-KES001', 'SR-KES002'],
        operation: [uuid(101), uuid(102), uuid(103), uuid(104), uuid(105), uuid(106)],
        event: [uuid(1401), uuid(1402), uuid(1403), uuid(1406), uuid(1407)],
        subject: [uuid(301), uuid(302), uuid(303)], report: [uuid(201), uuid(202), uuid(203)], wiki: [uuid(401), uuid(402), uuid(403)], hull: ['1010'], course: [uuid(601)], contract: [uuid(702)], listing: [uuid(801), uuid(802)],
        law: ['701', '702', '703'], order: [uuid(601)], ledger: [uuid(901), uuid(902), uuid(903), uuid(904)], advisory: [uuid(1201), uuid(1202), uuid(1203)],
        stock: ['wh-51', 'kit-71', 'kit-line-604'], blueprint: ['1301', '1302'], partner: [uuid(1601), uuid(1603), uuid(1608)],
        case: [uuid(2101), uuid(2107), uuid(2108), uuid(2110)],
    },
    narrow: { request: ['SR-KES001'], case: [uuid(2108)] },
};

const MARK_OPEN = String.fromCharCode(0xE000);
const MARK_CLOSE = String.fromCharCode(0xE001);

/** intel_index_page, modelled from its arguments: the reader's level, caveats and bypass; the handle match. */
function indexRpc(subjects: SubjectFixture[]) {
    return (args: Record<string, unknown>) => {
        const level = Number(args.p_level);
        const held = new Set((args.p_markers as number[]) ?? []);
        const clears = (s: SubjectFixture) => args.p_bypass === true || (s.level <= level && s.markers.every((m) => held.has(m)));
        const q = typeof args.p_q === 'string' ? args.p_q.toLowerCase() : null;
        const inOrg = subjects.filter((s) => s.org === args.p_org);
        const readable = inOrg.filter(clears).filter((s) => q === null || s.handle.toLowerCase().includes(q)).sort((a, b) => (a.handle < b.handle ? -1 : 1));
        const limit = Number(args.p_limit);
        const rows = readable.slice(0, limit).map((s) => ({
            id: s.id, kind: 'person', handle: s.handle, word: null, confidence: null, clearsAll: true, records: 1,
            lastAt: '2026-03-02T00:00:00+00:00', openAdvisory: false, nextStepAt: null,
        }));
        const above = inOrg.filter((s) => !clears(s)).length;
        return {
            data: {
                rows,
                next: readable.length > limit ? { rank: 1, last: null, id: rows[rows.length - 1].id } : null,
                // The figures and `above` move with every withheld subject: the search must never read them.
                above,
                figures: { hostile: above, underWatch: 0, goingStale: 0, total: inOrg.length, awaiting: 0, oldestAwaitingAt: null, filedWeek: 0, filedWeekMembers: 0, filedWeekSources: 0 },
                counts: {},
            },
            error: null,
        };
    };
}

/** wiki_search, modelled from its arguments: the reader's level and held caveats, every quoted term in the page. */
function wikiRpc(pages: WikiFixture[]) {
    return (args: Record<string, unknown>) => {
        const level = Number(args.p_level);
        const held = new Set((args.p_held as number[]) ?? []);
        const terms = [...String(args.p_q).matchAll(/"([^"]*)"/g)].map((m) => m[1].toLowerCase()).filter((t) => t !== '');
        if (terms.length === 0) return { data: null, error: { code: 'PGRST100', message: 'the model reads only quoted terms' } };
        const limit = Number(args.p_limit);
        const rows = pages
            .filter((p) => p.org === args.p_org && p.level <= level && p.caveats.every((c) => held.has(c)))
            .filter((p) => terms.every((t) => `${p.title} ${p.text}`.toLowerCase().includes(t)))
            .slice(0, limit + 1)
            .map((p) => ({
                page_id: p.id, title: p.title, template: 'plain', classification_level: p.level, caveat_codes: p.caveats.map((c) => `M${c}`),
                heading_id: 'overview', heading: 'Overview', snippet: `${MARK_OPEN}${p.text}${MARK_CLOSE}`,
            }));
        return { data: rows, error: null };
    };
}

/**
 * 036's marketplace_shelf_page as 045 left it, modelled from its arguments: a listing's scope (ours, an ally's on
 * p_partners, the platform's when p_platform), live only (active, not under review, not closed, not expired), `q` in the
 * title, the description, any tag or the linked stock's commodity name (the stock in the listing's own org), the scope
 * filter, newest first, at most p_limit.
 */
function shelfRpc(listings: Row[], stock: readonly ShelfStock[]) {
    const commodityOf = (l: Row): string | null => (l.warehouse_stock_id == null ? null
        : stock.find((s) => s.id === l.warehouse_stock_id && s.org === l.organization_id)?.commodity ?? null);
    return (args: Record<string, unknown>) => {
        const partners = new Set((args.p_partners as string[]) ?? []);
        const f = (args.p_filters ?? {}) as { scope?: string; q?: string };
        const q = typeof f.q === 'string' ? f.q.toLowerCase() : null;
        const now = new Date().toISOString();
        const scopeOf = (l: Row): string | null => (l.organization_id === args.p_org ? 'own'
            : partners.has(String(l.organization_id)) && ['allied', 'platform'].includes(String(l.visibility)) ? 'allied'
                : args.p_platform === true && l.visibility === 'platform' ? 'platform' : null);
        const rows = listings
            .filter((l) => l.status === 'active' && l.review_hidden_at === null && l.moderation_closed_at === null && (l.expires_at === null || String(l.expires_at) > now))
            .filter((l) => q === null || String(l.title).toLowerCase().includes(q) || String(l.description ?? '').toLowerCase().includes(q)
                || ((l.tags as string[] | null) ?? []).some((t) => t.toLowerCase().includes(q))
                || (commodityOf(l)?.toLowerCase().includes(q) ?? false))
            .map((l) => ({ l, scope: scopeOf(l) }))
            .filter((x) => x.scope !== null && (f.scope === undefined || x.scope === f.scope))
            .sort((a, b) => (a.l.created_at === b.l.created_at ? (String(a.l.id) < String(b.l.id) ? 1 : -1) : String(a.l.created_at) < String(b.l.created_at) ? 1 : -1))
            .slice(0, Number(args.p_limit))
            .map(({ l, scope }) => ({
                id: l.id, organization_id: l.organization_id, scope, by_org: l.by_org, seller_id: l.seller_id, kind: l.kind, listing_type: l.listing_type,
                title: l.title, price_uec: l.price_uec, price_type: l.price_type, quantity: l.quantity, category_id: l.category_id,
                platform_location_id: l.platform_location_id, location: l.location, tags: l.tags, created_at: l.created_at, expires_at: l.expires_at, backed: null,
            }));
        return { data: { rows, next: null }, error: null };
    };
}

/**
 * finance_ledger_search (025), modelled from its arguments: the desk matches every row; anyone else a row with no
 * operation link, their own, or one of an operation in `p_ops` (the manage bypass, `every`, any linked row); a row whose
 * operation was purged only for the desk and its payee. A row matches on its memo, note or typed payee, or by naming a
 * member in `p_members`.
 */
function ledgerSearchIds(rows: Row[], args: Record<string, unknown>): string[] {
    const re = new RegExp(String(args.p_pattern), 'i');
    const ops = new Set((args.p_ops as string[]) ?? []);
    const members = new Set((args.p_members as number[]) ?? []);
    const viewerId = Number(args.p_viewer);
    const linked = (r: Row) => r.operation_uuid != null || (r.source === 'operation' && r.source_id != null);
    const may = (r: Row) => args.p_scope === 'desk' || r.counterparty_user_id === viewerId || !linked(r)
        || (r.operation_uuid != null && (args.p_scope === 'every' || ops.has(String(r.operation_uuid))));
    const text = (r: Row) => [r.memo, r.notes, r.counterparty_text].some((t) => typeof t === 'string' && re.test(t));
    return rows.filter((r) => r.organization_id === args.p_org && may(r) && (text(r) || members.has(Number(r.counterparty_user_id)))).map((r) => String(r.id));
}

/** A fake holding the world. */
export function fakeOf(world: World, features: Record<string, unknown> = {}, government = true) {
    const fake = makePostgrestFake();
    const roles = [ROLE_ROW(ROLE.client, 'Client'), ROLE_ROW(ROLE.member, 'Member'), ROLE_ROW(ROLE.dispatcher, 'Dispatcher'), ROLE_ROW(ROLE.admin, 'Admin')];
    fake.state.tables = {
        roles,
        // The optional modules a searched kind sits behind are on unless a test switches one off. Finances is off unless
        // switched on (lib/modules.ts): on here, as the other modules are by default.
        organizations: [
            { id: ORG, features: { academy: { enabled: true }, marketplace: { enabled: true }, finances: { enabled: true }, warehouse: { enabled: true }, quartermaster: { enabled: true }, blueprints: { enabled: true }, alliances: { enabled: true }, hr: { enabled: true }, ...features } },
            // The partners' faces (the board's name and code).
            ...world.partners.map((p) => ({ id: p.id, name: p.name, slug: p.slug, member_count: 12, features: {} })),
        ],
        alliance_peers: world.partners.map((p) => ({ id: p.id, organization_id: THE_ORG_ID, label: p.name, peer_org_name: p.name, peer_org_tag: p.slug.toUpperCase(), status: pairedWith(p) ? 'Active' : 'Dissolved' })),
        // People Ops' cases, their openings and log lines (the access list, break glass and overrides are empty).
        hr_applications: world.cases,
        hr_job_postings: world.openings,
        hr_application_logs: world.caseLogs,
        hr_case_access: [],
        hr_case_glass: [],
        hr_case_overrides: [],
        hr_pipeline_stages: [],
        hr_interviews: [],
        units: world.units,
        org_events: world.events,
        organization_bans: [],
        users: world.users,
        service_requests: world.requests,
        request_responders: [],
        // The ledger lines each operation is named on (lib/db/ledgerSearch.ts referencedOperations' embed).
        operations: world.ops.map((o) => ({ ...o, treasury_ledger_entries: world.ledger.filter((l) => l.operation_uuid === o.id).map((l) => ({ id: l.id })) })),
        operation_limiting_markers: world.ops.flatMap((o) => ((o.operation_limiting_markers as Array<{ marker_id: number }>) ?? []).map((m) => ({ operation_id: o.id, marker_id: m.marker_id }))),
        treasury_ledger_entries: world.ledger,
        member_profiles: [],
        operation_participants: world.participants,
        operation_grants: [],
        // Each subject is listed on one record at its own level and caveats (the re-check reads the file's rule, not the Index's
        // function); none holds the word, so no search finds them.
        intel_reports: [...world.reports, ...world.subjects.map((s, i) => reportRow(uuid(800 + i), 0, {
            organization_id: s.org, target_id: `listing${i}`, summary: 'on file', subject_id: s.id, classification_level: s.level,
            intel_report_limiting_markers: s.markers.map(MARKER),
        })), ...world.partners.flatMap((p, i) => (p.subject ? [reportRow(uuid(1750 + i), 0, {
            target_id: `partner${i}`, subject_type: 'Organization', summary: 'on file', subject_id: p.subject.id, classification_level: p.subject.level,
        })] : []))],
        intel_source_tiers: [],
        trusted_intel_feeds: [],
        warrants: world.advisories,
        intel_subjects: [
            ...world.subjects.map((s) => ({ id: s.id, organization_id: s.org, kind: 'person', handle: s.handle })),
            ...world.partners.flatMap((p) => (p.subject ? [{ id: p.subject.id, organization_id: ORG, kind: 'org', handle: p.name }] : [])),
        ],
        user_ships: world.hulls,
        platform_ships: SHIPS,
        academy_courses: world.courses,
        marketplace_contracts: world.contracts,
        marketplace_listings: world.listings,
        settings: [{ organization_id: ORG, key: 'governmentsConfig', value: { enabled: government } }],
        government_orders: world.orders,
        government_order_scopes: [],
        government_positions: [],
        government_legislation: world.laws,
        // The stores (the view's rows carry their own sums; the armoury's view is summed from each line's quantity).
        v_warehouse_stock_with_qty: world.whStock,
        quartermaster_inventory: world.kit,
        v_qm_inventory_with_qty: world.kit.map((k) => ({ id: k.id, organization_id: k.organization_id, quantity_on_hand: k.quantity })),
        quartermaster_levels: world.kitLevels,
        blueprints: world.blueprints,
        wiki_pages: world.pages.map((p) => ({
            id: p.id, organization_id: p.org, title: p.title, classification_level: p.level, wiki_page_limiting_markers: p.caveats.map(MARKER),
        })),
    };
    fake.state.rpcs = { intel_index_page: indexRpc(world.subjects), wiki_search: wikiRpc(world.pages), marketplace_shelf_page: shelfRpc(world.listings, world.shelfStock ?? []) };
    // finance_ledger_search returns ledger rows that PostgREST then filters, orders and pages: modelled as the ledger table
    // narrowed to the rows the function would return for these arguments.
    const rpc = fake.client.rpc;
    (fake.client as { rpc: unknown }).rpc = (fn: string, args: Record<string, unknown> = {}) => {
        if (fn !== 'finance_ledger_search') return rpc(fn, args);
        fake.state.rpcCalls.push({ fn, args });
        return (fake.client.from('treasury_ledger_entries') as { in: (c: string, v: unknown[]) => unknown }).in('id', ledgerSearchIds(world.ledger, args));
    };
    return fake;
}

function pairedWith(p: PartnerFixture): boolean {
    const r = p.pair;
    if (!r || (p.subject?.level ?? 0) > 3 || ![r.org_a_id, r.org_b_id].includes(ORG)) return false;
    return r.status === 'Active' || (r.status === 'Pending' && Date.parse(String(r.expires_at)) > NOW);
}
