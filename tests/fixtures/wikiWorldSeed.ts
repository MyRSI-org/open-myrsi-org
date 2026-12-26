// Every org is fresh (newOrg), so the process caches (system roles, module switches) never carry one test's world into
// another.
import type { Row } from './wikiWorld';

let orgSeq = 0;
/** A fresh org id (the caches key on it). */
export function newOrg(): string {
    orgSeq += 1;
    return `0000000${orgSeq % 10}-0000-4000-8000-${String(orgSeq).padStart(12, '0')}`;
}
export const OTHER = '0000000f-0000-4000-8000-0000000000ff';

/** Page ids (lower-case uuids). */
export const P = {
    source: '5a000000-0000-4000-8000-000000000001',
    open: '5a000000-0000-4000-8000-000000000002',
    l3: '5a000000-0000-4000-8000-000000000003',
    alpha: '5a000000-0000-4000-8000-000000000004',
    foreign: '5a000000-0000-4000-8000-000000000005',
    missing: '5a000000-0000-4000-8000-000000000006',
    child: '5a000000-0000-4000-8000-000000000007',
    bound: '5a000000-0000-4000-8000-000000000008',
} as const;
/** Words planted on what a low reader must never see. */
export const PLANTED = {
    l3Title: 'Operation Nightglass doctrine',
    alphaTitle: 'Alpha compartment notes',
    foreignTitle: 'Another org entirely',
    clientName: 'Cora Clientname',
    l3OpName: 'Op Deepwater',
    l3RecordSummary: 'Sighting near Crusader L4 by a classified source',
    hiddenSubjectHandle: 'HiddenHandle77',
    draftOpName: 'Op Quietdraft',
    pinOpName: 'Op Pinnedname',
} as const;
export const ROLE = { client: 901, member: 902, dispatcher: 903, admin: 904 } as const;
export const U = { reader: 11, high: 15, client: 777001, departed: 13, owner: 16, stranger: 17 } as const;
export const MARK = { noforn: 1, alpha: 2, foreign: 9 } as const;
export const OP = {
    open: '0b000000-0000-4000-8000-000000000001', l3: '0b000000-0000-4000-8000-000000000003', mine: '0b000000-0000-4000-8000-000000000004',
    draft: '0b000000-0000-4000-8000-000000000005', pin: '0b000000-0000-4000-8000-000000000006',
} as const;
export const SUBJ = { open: '5b000000-0000-4000-8000-000000000001', hidden: '5b000000-0000-4000-8000-000000000002' } as const;
export const REC = { open: '9e000000-0000-4000-8000-000000000001', l3: '9e000000-0000-4000-8000-000000000003', decision: '9e000000-0000-4000-8000-000000000004' } as const;
export const COURSE = { published: 'c0000000-0000-4000-8000-000000000001', draft: 'c0000000-0000-4000-8000-000000000002' } as const;

export const ALL_VIEW = ['wiki:view', 'wiki:edit_page', 'wiki:add_page', 'wiki:delete_page', 'operations:view', 'user:view:roster', 'fleet:view',
    'intel:view', 'academy:view', 'blueprint:view'];

export interface Viewer {
    id: number; organizationId: string; roleId: number; permissions: string[];
    clearanceLevel: { level: number } | null; limitingMarkers: Array<{ id: number }>;
}
export const viewer = (org: string, over: Partial<Viewer> = {}): Viewer => ({
    id: U.reader, organizationId: org, roleId: ROLE.member, permissions: [...ALL_VIEW], clearanceLevel: { level: 1 }, limitingMarkers: [], ...over,
});

const page = (id: string, org: string, title: string, level: number, extra: Row = {}): Row => ({
    id, organization_id: org, parent_page_id: null, title, slug: `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-slug-x7`,
    content: { type: 'doc', content: [] }, classification_level: level, sort_order: 0, created_by_id: U.high, updated_by_id: U.high,
    created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-02-01T00:00:00.000Z', menu_structure_locked: false,
    template: 'plain', doctrine_status: null, summary: null, cover_image_url: null, facts: [], checked_at: null, checked_by_id: null,
    reading_minutes: null, excerpt: '', word_count: 0, helped_count: 0, stale_count: 0, stale_told_at: null, search_tsv: null, ...extra,
});

export const link = (kind: string, id: string | undefined, nid: string, label?: string) => ({
    type: 'wikilink', attrs: { kind, ...(id === undefined ? {} : { id }), nid, ...(label === undefined ? {} : { label }) },
});
export const doc = (...nodes: unknown[]) => ({ type: 'doc', content: [{ type: 'paragraph', content: nodes }] });

/** The source page's body: one link of each interesting kind, each with its own nid. */
export const SOURCE_BODY = doc(
    link('page', P.open, 'nidOpen001'),
    link('page', P.l3, 'nidL3page01'),
    link('page', P.alpha, 'nidAlpha001'),
    link('page', P.foreign, 'nidForeign1'),
    link('page', P.missing, 'nidMissing1'),
    link('page', undefined, 'nidRed00001', 'Wanted words'),
    link('page', undefined, 'nidBound001', 'Old red words'),
    link('page', P.child, 'nidRemoved1'),
    link('member', String(U.client), 'nidClient01'),
    link('member', String(U.high), 'nidMember01'),
    link('member', String(U.departed), 'nidDepart01'),
    link('operation', OP.l3, 'nidOpL3_001'),
    link('subject', SUBJ.hidden, 'nidSubjH001'),
    link('record', REC.l3, 'nidRecL3_01'),
);

/** Clearance rungs (security_clearances ids) for the members' stored clearances. */
export const RUNG = { l1: 301, l2: 302, l3: 303 } as const;
/**
 * Give members a STORED clearance and held caveats (what a notice's audience reads: lib/db/actorClearance.ts), as levels
 * by member id and caveat ids by member id. Levels below 4 never lapse.
 */
export function seedClearances(rows: Record<string, Row[]>, org: string, levels: Record<number, 1 | 2 | 3>, held: Record<number, number[]> = {}): Record<string, Row[]> {
    rows.security_clearances = [
        { id: RUNG.l1, organization_id: org, level: 1, name: 'One', description: null },
        { id: RUNG.l2, organization_id: org, level: 2, name: 'Two', description: null },
        { id: RUNG.l3, organization_id: org, level: 3, name: 'Three', description: null },
    ];
    for (const u of rows.users) {
        const lvl = levels[Number(u.id)];
        if (lvl !== undefined) u.clearance_level_id = lvl === 1 ? RUNG.l1 : lvl === 2 ? RUNG.l2 : RUNG.l3;
    }
    rows.user_limiting_markers = Object.entries(held).flatMap(([id, ms]) => ms.map((m) => ({ user_id: Number(id), marker_id: m })));
    return rows;
}

export function seedWiki(org: string, over: Partial<Record<string, Row[]>> = {}): Record<string, Row[]> {
    const member = (id: number, name: string, roleId: number, extra: Row = {}): Row => ({
        id, organization_id: org, name, display_name: null, role_id: roleId, deleted_at: null, clearance_level_id: null, clearance_reviewed_at: null, ...extra,
    });
    return {
        organizations: [
            { id: org, name: 'Org', slug: 'org', features: { academy: { enabled: true }, blueprints: { enabled: true }, logistics: { enabled: true }, quartermaster: { enabled: true } } },
            { id: OTHER, name: 'Other', slug: 'other', features: {} },
        ],
        roles: [
            { id: ROLE.client, organization_id: org, name: 'Client', is_system: true, description: null },
            { id: ROLE.member, organization_id: org, name: 'Member', is_system: true, description: null },
            { id: ROLE.dispatcher, organization_id: org, name: 'Dispatcher', is_system: true, description: null },
            { id: ROLE.admin, organization_id: org, name: 'Admin', is_system: true, description: null },
        ],
        security_limiting_markers: [
            { id: MARK.noforn, organization_id: org, name: 'Noforn', code: 'NOFORN', description: null, sync_restricted: false },
            { id: MARK.alpha, organization_id: org, name: 'Alpha', code: 'ALPHA', description: null, sync_restricted: false },
            { id: MARK.foreign, organization_id: OTHER, name: 'Theirs', code: 'THEIRS', description: null, sync_restricted: false },
        ],
        wiki_pages: [
            page(P.source, org, 'Source page', 1, { content: SOURCE_BODY }),
            page(P.open, org, 'Open page', 0, { template: 'doctrine' }),
            page(P.l3, org, PLANTED.l3Title, 3),
            page(P.alpha, org, PLANTED.alphaTitle, 0),
            page(P.foreign, OTHER, PLANTED.foreignTitle, 0),
            page(P.child, org, 'Child page', 0, { parent_page_id: P.l3 }),
            page(P.bound, org, 'Bound since', 0),
        ],
        wiki_page_limiting_markers: [{ page_id: P.alpha, marker_id: MARK.alpha }],
        wiki_page_links: [
            // The red link a page was later written from: the row now names it (the row wins over the stored words).
            { id: 1, organization_id: org, from_kind: 'page', from_page_id: P.source, from_id: P.source, nid: 'nidBound001', to_kind: 'page', to_id: P.bound, label: null, removed: false, required: false, created_at: '2026-01-01T00:00:00Z' },
            // A link to a deleted classified page: removed, no label, no id.
            { id: 2, organization_id: org, from_kind: 'page', from_page_id: P.source, from_id: P.source, nid: 'nidRemoved1', to_kind: 'page', to_id: null, label: null, removed: true, required: false, created_at: '2026-01-01T00:00:00Z' },
            { id: 3, organization_id: org, from_kind: 'page', from_page_id: P.source, from_id: P.source, nid: 'nidRed00001', to_kind: 'page', to_id: null, label: 'Wanted words', removed: false, required: false, created_at: '2026-01-01T00:00:00Z' },
        ],
        wiki_page_contributors: [
            { organization_id: org, page_id: P.source, user_id: U.high, first_at: '2026-01-01T00:00:00Z', last_at: '2026-02-01T00:00:00Z', seeded: true },
            { organization_id: org, page_id: P.source, user_id: U.reader, first_at: '2026-01-05T00:00:00Z', last_at: '2026-01-05T00:00:00Z', seeded: false },
        ],
        wiki_page_marks: [{ organization_id: org, page_id: P.source, user_id: U.reader, kind: 'helped', reason: null, note: null, created_at: '2026-01-06T00:00:00Z' }],
        users: [
            member(U.reader, 'Reader Eleven', ROLE.member),
            member(U.high, 'High Fifteen', ROLE.member, { display_name: 'H. Fifteen' }),
            member(U.client, PLANTED.clientName, ROLE.client),
            member(U.departed, 'Former member 4821', ROLE.member, { deleted_at: '2026-03-01T00:00:00Z' }),
            member(U.owner, 'Owner Sixteen', ROLE.member),
            { ...member(U.stranger, 'Stranger', 1), organization_id: OTHER },
        ],
        units: [{ id: 31, organization_id: org, name: 'Red Squadron', is_restricted: true }, { id: 32, organization_id: OTHER, name: 'Their unit', is_restricted: false }],
        operations: [
            { id: OP.open, organization_id: org, name: 'Op Open', status: 'Active', owner_id: U.high, clearance_level: 0 },
            { id: OP.l3, organization_id: org, name: PLANTED.l3OpName, status: 'Planning', owner_id: U.high, clearance_level: 3 },
            { id: OP.mine, organization_id: org, name: 'Op Mine', status: 'Active', owner_id: U.reader, clearance_level: 5 },
            // The Operations module's own read: a draft only to its staff, deputies and roster; a PIN operation's name the same.
            { id: OP.draft, organization_id: org, name: PLANTED.draftOpName, status: 'Planning', owner_id: U.high, clearance_level: 0 },
            { id: OP.pin, organization_id: org, name: PLANTED.pinOpName, status: 'Active', owner_id: U.high, clearance_level: 0, is_special: true },
        ],
        operation_limiting_markers: [],
        operation_participants: [],
        operation_grants: [],
        platform_ships: [{ id: 41, name: 'Cutlass Black', manufacturer: 'Drake' }],
        user_ships: [
            { id: 51, organization_id: org, user_id: U.high, ship_id: 41, custom_name: 'Shared Hull', claim_level: 'visible', org_owned: false, archived_at: null, status: 'Active' },
            { id: 52, organization_id: org, user_id: U.high, ship_id: 41, custom_name: 'Private Hull', claim_level: 'private', org_owned: false, archived_at: null, status: 'Active' },
            { id: 53, organization_id: org, user_id: U.reader, ship_id: 41, custom_name: 'My Private', claim_level: 'private', org_owned: false, archived_at: null, status: 'Active' },
            { id: 54, organization_id: org, user_id: U.client, ship_id: 41, custom_name: 'Client Hull', claim_level: 'visible', org_owned: false, archived_at: null, status: 'Active' },
        ],
        intel_subjects: [
            { id: SUBJ.open, organization_id: org, kind: 'person', handle: 'OpenHandle' },
            { id: SUBJ.hidden, organization_id: org, kind: 'person', handle: PLANTED.hiddenSubjectHandle },
        ],
        intel_reports: [
            { id: REC.open, organization_id: org, subject_id: SUBJ.open, record_kind: 'sighting', origin: 'local', classification_level: 0, created_by_id: U.high, summary: 'Open sighting', source_feed_id: null, source_organization_id: null, created_at: '2026-01-01T00:00:00Z' },
            { id: REC.l3, organization_id: org, subject_id: SUBJ.hidden, record_kind: 'sighting', origin: 'local', classification_level: 3, created_by_id: U.high, summary: PLANTED.l3RecordSummary, source_feed_id: null, source_organization_id: null, created_at: '2026-01-02T00:00:00Z' },
            { id: REC.decision, organization_id: org, subject_id: SUBJ.open, record_kind: 'decision', origin: 'local', classification_level: 0, created_by_id: U.high, summary: 'A board decision', source_feed_id: null, source_organization_id: null, created_at: '2026-01-03T00:00:00Z' },
        ],
        intel_report_limiting_markers: [],
        warrants: [],
        warrant_limiting_markers: [],
        intel_source_tiers: [],
        trusted_intel_feeds: [],
        service_requests: [
            { id: 'SR-AAAAAA', organization_id: org, service_type: 'Medical', client_id: U.client, lead_responder_id: null, created_at: '2026-01-01T00:00:00Z' },
            { id: 'SR-BBBBBB', organization_id: org, service_type: 'Escort', client_id: U.high, lead_responder_id: null, created_at: '2026-01-02T00:00:00Z' },
        ],
        request_responders: [{ request_id: 'SR-BBBBBB', user_id: U.owner, created_at: '2026-01-02T00:00:00Z', crew_callsign: null, element_id: null }],
        academy_courses: [
            { id: COURSE.published, organization_id: org, title: 'Basic Flight', status: 'published' },
            { id: COURSE.draft, organization_id: org, title: 'Draft Course', status: 'draft' },
        ],
        blueprints: [{ id: 61, organization_id: org, item_name: 'P4-AR Rifle' }, { id: 62, organization_id: OTHER, item_name: 'Their Blueprint' }],
        quartermaster_catalog: [{ id: 71, organization_id: null, name: 'Medpen', category: 'Medical' }, { id: 72, organization_id: org, name: 'Org Line Item', category: 'Kit' }],
        user_limiting_markers: [],
        ...over,
    } as Record<string, Row[]>;
}
