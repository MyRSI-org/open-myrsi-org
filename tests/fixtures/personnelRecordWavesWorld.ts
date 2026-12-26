// The performance pass, the record: one seeded org the member record is opened in, a round trip at a time, through the REAL
// `GET /api/query?target=state&subset=personnel_record` handler over the evaluating fake (tests/helpers/fakePostgrest.ts:
// project, projectEmbeds, logic, children) held by tests/helpers/statementWaves.ts. Every section has rows to read: the
// history, the seats, the profile, requests and operations past a page, the clearance history, the onboarding track with a
// tick (its sponsor is the Admin), the member's awards, conduct entries with a judgment and two Disputes (one heard in the
// open, one behind a closed hearing), a People Ops finding still disputable, and personnel notes with a Wiki link.
// `failWhere` makes the statements it names answer an error, the same whatever reads them.

import { heldFrom, inWaves } from '../helpers/statementWaves';
import type { FakePostgrest } from '../helpers/fakePostgrest';

type Row = Record<string, unknown>;

export const ORG = '11111111-1111-4111-8111-111111111111';
export const SLUG = 'acme';
/** The record's member; an Admin (the track's sponsor); a Member-role peer; a role with no staff view permission; a Client. */
export const SUBJECT = 20;
export const STAFF = 40;
export const PEER = 30;
export const RECRUIT = 33;
export const CLIENT_USER = 35;
/** No such member. */
export const MISSING = 999;
const HRLEAD = 41;
const CREATED = '2021-07-14T10:00:00+00:00';
/** The clock every open runs at (the away line, the Dispute window and the profile's zone read it). */
export const NOW = '2026-12-17T12:00:00.000Z';

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

const person = (id: number) => ({ id, name: `Discord ${id}`, display_name: `Name ${id}`, avatar_url: `https://cdn.example/${id}.png`, deleted_at: null, organization_id: ORG });

interface RoleSeed { id: number; name: string; perms: string[] }

function userRow(id: number, role: RoleSeed, rich: boolean): Row {
    const n = rich ? 1 : 0;
    return {
        id, organization_id: ORG, created_at: CREATED, discord_id: `99887766554433${id}`, name: `Discord ${id}`, display_name: `Name ${id}`,
        avatar_url: `https://cdn.example/${id}.png`, rsi_handle: `Handle${id}`, reputation: 40, role_id: role.id, rank_id: 3, unit_id: 11,
        clearance_level_id: 2, job_title: 'Pilot', is_duty: false, admin_notes: 'Admin note', personnel_notes: rich ? 'See [[page:00000000-0000-4000-8000-00000000abcd#nidabc12|Ops manual]] for the standard.' : null,
        voice_channel_name: null, deleted_at: null, rsi_handle_pending: null, rsi_verification_code: null, probation_start: null, probation_end: null,
        timezone: 'Europe/London', date_format: 'iso_24h', is_affiliate: false, is_vip: false, tenure_start_date: '2022-01-01', tokens_valid_from: null,
        departed_at: null, clearance_reviewed_at: '2026-11-01T00:00:00+00:00', home_layout: null,
        role: { id: role.id, name: role.name, description: role.name, role_permissions: role.perms.map((name) => ({ permission: { name } })) },
        rank: { id: 3, name: 'Petty Officer', icon_url: 'https://cdn.example/rank3.png', sort_order: 3 },
        unit: { id: 11, name: 'Rescue 3', parent_unit_id: null, sort_order: 1, leader_id: STAFF, logo_url: null, banner_url: null, motto: 'So others may live', description: 'Search and rescue', has_radio_channel: true, linked_channel_id: null, is_restricted: false },
        holdings: [
            { id: id * 10 + 1, started_at: '2026-01-01T00:00:00+00:00', ended_at: null, position: { id: 21, name: 'Flight Lead', description: 'Leads a flight', icon: null, department: null } },
        ],
        clearance_level: { id: 2, level: 3, name: 'SECRET', description: 'Secret' },
        limiting_markers: [{ marker: { id: 3, name: 'No foreign', code: 'NOFORN', description: 'x', sync_restricted: false } }],
        specializations: Array.from({ length: 2 * n }, (_, i) => ({ specialization: { id: 60 + i, name: `Spec ${i}`, description: 'A specialisation', icon: 'fa-search', image_url: null } })),
        certifications: Array.from({ length: 2 * n }, (_, i) => ({ awarded_at: `2025-0${1 + i}-01T00:00:00+00:00`, reviewed_at: null, awardedBy: person(STAFF), certification: { id: 61 + i, name: `Cert ${i}`, description: 'Certificate', icon: 'fa-plane', image_url: null, refresh_months: null, refresh_set_at: null } })),
        commendations: Array.from({ length: 2 * n }, (_, i) => ({ id: 900 + i, awarded_at: `2025-0${1 + i}-02T00:00:00+00:00`, reason: 'Held the line.', awardedBy: person(STAFF), commendation: { id: 71 + i, name: `Medal ${i}`, description: 'Medal', icon: null, image_url: null } })),
        conductRecord: Array.from({ length: 4 * n }, (_, i) => ({ id: 500 + i, type: 'Warning', reason: 'Conduct reason', created_at: `2025-0${1 + i}-03T00:00:00+00:00`, withdrawn_at: null, enteredBy: person(STAFF) })),
        profile: { callsign: `Call${id}` },
    };
}

/** What one open needs of the seeder's role grants (lib/db/seeder.ts), passed in so this file imports no server code. */
export interface WorldPerms { member: string[]; dispatcher: string[] }

/** Seed the org. `grants`: the org's office grants are switched on (the admission reads the viewer's seats). */
export function seedWorld(fake: FakePostgrest, perms: WorldPerms, opts: { grants?: boolean } = {}): void {
    fake.reset();
    fake.project = true;
    fake.projectEmbeds = true;
    fake.logic = true;
    fake.children = { operations: 'operation_id', service_requests: 'request_id', hr_onboarding_tracks: 'track_id' };
    const admin = [...new Set([...perms.dispatcher, 'admin:user:manage_clearance', 'user:manage:personnel_notes', 'admin:user:update', 'admin:user:manage_notes', 'admin:user:delete', 'admin:user:ban', 'admin:config:roles', 'admin:view:audit', 'admin:user:assign_role', 'hr:manager'])];
    const roles: RoleSeed[] = [
        { id: 1, name: 'Client', perms: ['request:create'] },
        { id: 2, name: 'Member', perms: [...perms.member] },
        { id: 3, name: 'Dispatcher', perms: [...perms.dispatcher] },
        { id: 4, name: 'Admin', perms: admin },
        { id: 5, name: 'Recruit', perms: ['request:create'] },
    ];
    const role = (id: number) => roles.find((r) => r.id === id)!;
    const ops: Row[] = [];
    const parts: Row[] = [];
    for (let i = 1; i <= 40; i++) {
        const id = uuid(i);
        ops.push({
            id, organization_id: ORG, name: `Operation ${i}`, status: i % 10 === 0 ? 'Active' : 'Concluded', created_at: `2026-0${1 + (i % 9)}-01T00:00:00+00:00`,
            operation_ran_at: `2026-0${1 + (i % 9)}-${String(1 + (i % 27)).padStart(2, '0')}T00:00:00+00:00`, owner_id: i % 7 === 0 ? STAFF : HRLEAD,
            clearance_level: i % 5, is_special: false, classification: null,
        });
        parts.push({ operation_id: id, user_id: SUBJECT, role_requested: i % 3 ? 'Pilot' : null, rsvp_status: i % 11 === 0 ? 'Declined' : 'Accepted', attendance_status: i % 4 === 0 ? 'Attended' : 'Registered' });
    }
    const reqs: Row[] = [];
    const resp: Row[] = [];
    for (let i = 1; i <= 30; i++) {
        const id = `SR-${String(i).padStart(6, '0')}`;
        reqs.push({ id, organization_id: ORG, service_type: i % 2 ? 'Rescue' : 'Refuel', status: i % 8 === 0 ? 'Accepted' : 'Success', closed_at: i % 8 === 0 ? null : `2026-0${1 + (i % 9)}-${String(1 + (i % 27)).padStart(2, '0')}T00:00:00+00:00`, client_id: 99 });
        resp.push({ request_id: id, user_id: SUBJECT, created_at: '2026-01-01T00:00:00+00:00' });
    }
    const events = Array.from({ length: 8 }, (_, i) => ({
        id: uuid(1000 + i), organization_id: ORG, user_id: SUBJECT, kind: i % 3 ? 'rank' : 'unit', seat: null, field: i === 5 ? 'probation' : null,
        from_label: 'Crewman', to_label: 'Petty Officer', actor_system: null, reason: i % 3 ? 'Promoted for service' : null, source: 'admin',
        created_at: `2026-09-${String(1 + i).padStart(2, '0')}T10:00:00+00:00`, actor: person(STAFF),
    }));
    const subjectCase = (id: string, conductId: number, closed: boolean, seq: number): Row => ({
        id, organization_id: ORG, kind: 'dispute', mode: 'judge', basis: 'subject', conduct_record_id: conductId, state: 'decided', hearing_closed: closed,
        referred_by_id: SUBJECT, putter_id: SUBJECT, accused_id: null, ref_year: 2026, ref_seq: seq, opened_at: `2026-0${seq + 3}-01T00:00:00+00:00`,
    });
    fake.tables = {
        organizations: [{
            id: ORG, slug: SLUG, owner_id: 'owner-auth', subscription_status: 'active', suspended_at: null, over_cap_grace_until: null, member_count: 6,
            pricing_tier: 'pro', last_exported_at: null, features: { operations: { enabled: true }, hr: { enabled: true } },
        }],
        roles: roles.map((r) => ({ id: r.id, name: r.name, description: r.name, organization_id: ORG, is_system: true, role_permissions: r.perms.map((name) => ({ permission: { name } })) })),
        users: [
            userRow(SUBJECT, role(2), true), userRow(STAFF, role(4), false), userRow(PEER, role(2), false), userRow(HRLEAD, role(3), false),
            userRow(RECRUIT, role(5), false), userRow(CLIENT_USER, role(1), false),
        ],
        settings: [
            { organization_id: ORG, key: 'governmentsConfig', value: { enabled: true } },
            { organization_id: ORG, key: 'brandingConfig', value: { name: 'Acme' } },
        ],
        platform_settings: [{ id: 1, force_logout_timestamp: null }],
        member_record_events: events,
        user_hr_position_history: [
            { id: 1, organization_id: ORG, user_id: SUBJECT, position_id: 21, position_label: 'Flight Lead', started_at: '2026-01-01T00:00:00+00:00', ended_at: null, end_reason: null, position: { name: 'Flight Lead', description: 'x', icon: null } },
            { id: 3, organization_id: ORG, user_id: SUBJECT, position_id: 23, position_label: 'Gunner', started_at: '2025-01-01T00:00:00+00:00', ended_at: '2025-06-01T00:00:00+00:00', end_reason: 'moved', position: { name: 'Gunner', description: 'x', icon: null } },
        ],
        user_position_history_unified: [
            { kind: 'government', id: 7, organization_id: ORG, user_id: SUBJECT, position_id: 5, position_name: 'Senator', position_description: 'Seat', position_icon: null, started_at: '2026-03-01T00:00:00+00:00', ended_at: null, end_reason: null },
        ],
        member_profiles: [{ user_id: SUBJECT, organization_id: ORG, callsign: 'Kestrel', intro: 'Hello, I fly rescue.', intro_shown: true, week_days: null, week_note: 'Evenings', week_shown: true, tz_shown: true, updated_at: '2026-09-01T00:00:00+00:00', updated_by: SUBJECT }],
        service_requests: reqs,
        request_responders: resp,
        operations: ops,
        operation_participants: parts,
        operation_limiting_markers: [],
        operation_grants: [],
        clearance_history: Array.from({ length: 2 }, (_, i) => ({ id: i + 1, organization_id: ORG, user_id: SUBJECT, admin_id: STAFF, old_level_id: 1, new_level_id: 2, changes_description: 'Raised', created_at: `2025-0${i + 1}-01T00:00:00+00:00`, admin: { name: 'Name 40' }, oldLevel: { name: 'CONF' }, newLevel: { name: 'SECRET' } })),
        release_notices: [{ id: 1, organization_id: ORG, version: '16.0', module: 'personnel', key: 'records_and_profiles', created_at: '2026-10-01T00:00:00+00:00' }],
        hr_onboarding_tracks: [{ id: uuid(5000), organization_id: ORG, user_id: SUBJECT, verdict: null, started_at: '2026-10-01T00:00:00+00:00', accepted_at: '2026-09-30T00:00:00+00:00', ends_at: '2027-01-01T00:00:00+00:00', sponsor_user_id: STAFF, sponsor_word: 'Steady.', sponsor_word_at: '2026-10-05T00:00:00+00:00' }],
        hr_onboarding_checklist_items: [
            { id: uuid(6001), organization_id: ORG, label: 'Comms check', position: 1, archived_at: null },
            { id: uuid(6002), organization_id: ORG, label: 'First flight', position: 2, archived_at: null },
        ],
        hr_onboarding_ticks: [{ organization_id: ORG, track_id: uuid(5000), item_id: uuid(6002) }, { organization_id: ORG, track_id: uuid(5000), item_id: uuid(6001) }],
        user_commendations: Array.from({ length: 5 }, (_, i) => ({ id: 900 + i, user_id: SUBJECT, reputation_value: 10 + i })),
        absences: [],
        member_absences: [{ id: 1, organization_id: ORG, user_id: SUBJECT, starts_on: '2026-12-10', ends_on: '2026-12-20', ended_at: null, reason: 'Leave', created_at: '2026-12-01T00:00:00+00:00' }],
        conduct_records: Array.from({ length: 4 }, (_, i) => ({ id: 500 + i, organization_id: ORG, user_id: SUBJECT, judgment_id: i === 0 ? 'j-1' : null, case_id: i === 1 ? uuid(7001) : null, withdrawn_at: null })),
        government_judgments: [
            { id: 'j-1', organization_id: ORG, case_id: 'case-1', state: 'entered', finding: 'proven', replaced_by_judgment_id: null },
            { id: 'j-2', organization_id: ORG, case_id: 'case-2', state: 'entered', finding: 'proven', replaced_by_judgment_id: null },
            { id: 'j-3', organization_id: ORG, case_id: 'case-3', state: 'entered', finding: 'proven_no_sanction', replaced_by_judgment_id: null },
        ],
        government_cases: [
            { id: 'case-1', organization_id: ORG, kind: 'referral', mode: 'judge', basis: 'referral', conduct_record_id: null, state: 'decided', hearing_closed: false, referred_by_id: STAFF, putter_id: null, accused_id: SUBJECT, ref_year: 2026, ref_seq: 1, opened_at: '2026-03-01T00:00:00+00:00' },
            // A Dispute heard in the open (any gov:view reader), and one behind a closed hearing (only those in it):.
            subjectCase('case-2', 502, false, 2),
            subjectCase('case-3', 503, true, 3),
        ],
        government_case_bench: [],
        hr_applications: [{ id: uuid(7001), organization_id: ORG, subject_user_id: SUBJECT, outcome: 'upheld', decided_at: '2026-12-10T00:00:00+00:00' }],
        office_grant_policy: opts.grants ? [{ organization_id: ORG, grants_enabled: true, released: ['hr:view', 'admin:view:roster'], updated_at: '2026-01-01T00:00:00+00:00' }] : [],
        government_position_holders: [STAFF, SUBJECT, PEER].map((u, i) => ({ id: i + 1, organization_id: ORG, user_id: u, position_id: 5, term_ends_at: null, ended_at: null, position: { organization_id: ORG, archived_at: null, permissions_granted: ['hr:view'] } })),
        wiki_pages: [{ id: '00000000-0000-4000-8000-00000000abcd', organization_id: ORG, title: 'Ops manual', slug: 'ops-manual', clearance_level: 0, deleted_at: null }],
        wiki_page_links: [{ id: 1, organization_id: ORG, from_kind: 'staff_note', from_id: 'personnel:20', nid: 'nidabc12', to_kind: 'page', to_id: '00000000-0000-4000-8000-00000000abcd', label: 'Ops manual', removed: false }],
        security_clearances: [{ id: 1, organization_id: ORG, level: 1, name: 'CONF' }, { id: 2, organization_id: ORG, level: 3, name: 'SECRET' }],
    };
}

/** A statement as `failWhere` sees it: its table and the columns it selected. */
export interface Statement { table: string; select: string }

/** A statement timeout: what failWhere's statements answer unless told otherwise. */
const STATEMENT_TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };

const failing: { when: ((s: Statement) => boolean) | null; error: { code: string; message: string } } = { when: null, error: STATEMENT_TIMEOUT };

/** From now until it is cleared, every statement `when` names answers an error (57014, or `error`), whoever sends it. */
export function failWhere(when: ((s: Statement) => boolean) | null, error: { code: string; message: string } = STATEMENT_TIMEOUT): void {
    failing.when = when;
    failing.error = error;
}

const cutting: { when: ((s: Statement) => boolean) | null; rows: number } = { when: null, rows: 0 };

/**
 * From now until it is cleared, every statement `when` names answers at most `rows` rows and nothing else changes (its
 * count included): an operator's max-rows set below the limit the read asked for.
 */
export function cutWhere(when: ((s: Statement) => boolean) | null, rows = 0): void {
    cutting.when = when;
    cutting.rows = rows;
}

const holding: { when: ((s: Statement) => boolean) | null; answer: Promise<never> | null; reject: (e: unknown) => void; sent: number } = {
    when: null, answer: null, reject: () => undefined, sent: 0,
};

/**
 * From now until it is cleared, every statement `when` names is held: it answers nothing until the test rejects it (the
 * returned `reject`), however long the read that sent it waits. Cleared, a statement still held stays held.
 */
export function holdWhere(when: ((s: Statement) => boolean) | null): { reject: (e: unknown) => void; sent: () => number } {
    holding.when = when;
    holding.sent = 0;
    holding.answer = when ? new Promise<never>((_, reject) => { holding.reject = reject; }) : null;
    // The held answer itself is never unhandled: only what a read made of it can be.
    holding.answer?.catch(() => undefined);
    const reject = holding.reject;
    return { reject, sent: () => holding.sent };
}

/** The fake's `from`, held a wave at a time, with failWhere's statements answering an error. */
export function worldFrom(fake: FakePostgrest): (table: string) => unknown {
    const failingFrom = (table: string): unknown => {
        let select = '';
        const wrap = (b: Record<string, unknown>): unknown => new Proxy(b, {
            get(target, prop) {
                const v = target[prop as string];
                if (prop === 'then') {
                    const hold = holding.when;
                    const held = holding.answer;
                    if (hold && held && hold({ table, select })) {
                        holding.sent++;
                        return (onF: (x: unknown) => unknown, onR?: (e: unknown) => unknown) => held.then(onF, onR);
                    }
                    const when = failing.when;
                    if (when && when({ table, select })) {
                        const error = failing.error;
                        return (onF: (x: unknown) => unknown, onR?: (e: unknown) => unknown) =>
                            Promise.resolve({ data: null, error, count: null }).then(onF, onR);
                    }
                    const cut = cutting.when;
                    if (cut && cut({ table, select }) && typeof v === 'function') {
                        const rows = cutting.rows;
                        return (onF: (x: unknown) => unknown, onR?: (e: unknown) => unknown) =>
                            new Promise<unknown>((resolve, reject) => { (v as (a: unknown, b: unknown) => unknown).call(target, resolve, reject); })
                                .then((r) => {
                                    const res = r as { data?: unknown };
                                    return Array.isArray(res.data) ? { ...res, data: res.data.slice(0, rows) } : res;
                                })
                                .then(onF, onR);
                    }
                    return v;
                }
                if (typeof v !== 'function') return v;
                return (...args: unknown[]) => {
                    if (prop === 'select' && typeof args[0] === 'string') select = args[0];
                    const r = (v as (...x: unknown[]) => unknown).apply(target, args);
                    return r && typeof r === 'object' ? wrap(r as Record<string, unknown>) : r;
                };
            },
        });
        return wrap(fake.supabase.from(table) as Record<string, unknown>);
    };
    return heldFrom(failingFrom);
}

function mockRes() {
    const res = { statusCode: 0, body: undefined as unknown, headers: {} as Record<string, unknown> } as {
        statusCode: number; body: unknown; headers: Record<string, unknown>;
        status(c: number): unknown; json(b: unknown): unknown; setHeader(k: string, v: unknown): unknown; set(k: string, v: unknown): unknown;
    };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; return res; };
    res.set = res.setHeader;
    return res;
}

/** One open: what the handler answered, and the tables of each round trip. */
export interface Opened { status: number; body: unknown; waves: string[][] }

/** The subsets this world opens a member by: the record, and the roster row the record's people read. */
export type OpenSubset = 'personnel_record' | 'user_detail' | 'personnel_history_page';

function openRequest(token: string, id: number | string, subset: OpenSubset, extra: Record<string, string>) {
    return {
        method: 'GET', query: { target: 'state', subset, id: String(id), ...extra },
        headers: { host: `${SLUG}.localhost:3000`, cookie: `myrsi_session=${token}` }, ip: '127.0.0.1', socket: {},
    };
}

/** Open member `id`'s record (or another subset naming them) as the token's member, a wave at a time. */
export async function openRecord(
    handler: (req: never, res: never) => unknown, token: string, id: number | string, subset: OpenSubset = 'personnel_record', extra: Record<string, string> = {},
): Promise<Opened> {
    const req = openRequest(token, id, subset, extra);
    const res = mockRes();
    const { waves } = await inWaves(async () => { await handler(req as never, res as never); });
    // The answer as it goes on the wire.
    return { status: res.statusCode, body: JSON.parse(JSON.stringify(res.body ?? null)) as unknown, waves };
}

/** The same open with no waves: every statement answered as soon as it is sent (or held by holdWhere). The wire bytes. */
export async function openDirect(
    handler: (req: never, res: never) => unknown, token: string, id: number | string, subset: OpenSubset = 'personnel_record',
): Promise<{ status: number; bytes: string }> {
    const res = mockRes();
    await handler(openRequest(token, id, subset, {}) as never, res as never);
    return { status: res.statusCode, bytes: JSON.stringify(res.body ?? null) };
}

export const SESSION_CREATED = CREATED;

/** A record open the waves test makes, and the recorded answer it must equal. */
export interface Scenario {
    key: string;
    viewer: number;
    id: number;
    grants?: boolean;
    /** The statements that fail in this open (the same statements whatever reads them). */
    fail?: (s: Statement) => boolean;
    /** The statements the server cuts in this open, and to how many rows (its max-rows below the read's limit). */
    cut?: { when: (s: Statement) => boolean; rows: number };
    /** The world as this open finds it, changed from seedWorld's. */
    seed?: (tables: Record<string, Row[]>) => void;
}

/** A Dispute's judgment past its hearing, read with its finding (the kept judgments, never the entries' own). */
const keptRead = (s: Statement) => s.table === 'government_judgments' && s.select.includes('finding');
/** The closed hearing's judgment sorts first, so a read cut to one row keeps only it. */
const closedJudgmentFirst = (t: Record<string, Row[]>) => { t.government_judgments.find((j) => j.id === 'j-3')!.id = 'j-0'; };
/** Both Disputes behind a closed hearing: one with no seat on either bench reads neither. */
const bothHearingsClosed = (t: Record<string, Row[]>) => { t.government_cases.find((c) => c.id === 'case-2')!.hearing_closed = true; };

export const SCENARIOS: readonly Scenario[] = [
    // The track's sponsor (an Admin), the member, a Member-role peer, and staff who sponsor no one (the filter in SQL).
    { key: 'staff', viewer: STAFF, id: SUBJECT },
    { key: 'self', viewer: SUBJECT, id: SUBJECT },
    { key: 'peer', viewer: PEER, id: SUBJECT },
    { key: 'dispatcher', viewer: HRLEAD, id: SUBJECT },
    { key: 'staff_grants', viewer: STAFF, id: SUBJECT, grants: true },
    { key: 'self_grants', viewer: SUBJECT, id: SUBJECT, grants: true },
    // Refused: no staff view permission (403), a Client (refused by role id), and no such member (the ONE 404).
    { key: 'recruit', viewer: RECRUIT, id: SUBJECT },
    { key: 'client', viewer: CLIENT_USER, id: SUBJECT },
    { key: 'missing', viewer: STAFF, id: MISSING },
    // A section that cannot be read is said, and the rest still arrives.
    { key: 'self_request_rows_fail', viewer: SUBJECT, id: SUBJECT, fail: (s) => s.table === 'service_requests' && s.select.includes('service_type') },
    { key: 'staff_operations_fail', viewer: STAFF, id: SUBJECT, fail: (s) => s.table === 'operations' },
    { key: 'self_ticks_fail', viewer: SUBJECT, id: SUBJECT, fail: (s) => s.table === 'hr_onboarding_ticks' || s.select.includes('hr_onboarding_ticks') },
    { key: 'self_checklist_fail', viewer: SUBJECT, id: SUBJECT, fail: (s) => s.table === 'hr_onboarding_checklist_items' },
    { key: 'self_reputation_fail', viewer: SUBJECT, id: SUBJECT, fail: (s) => s.table === 'user_commendations' },
    { key: 'staff_cases_fail', viewer: STAFF, id: SUBJECT, fail: (s) => s.table === 'government_cases' },
    { key: 'self_judgments_fail', viewer: SUBJECT, id: SUBJECT, fail: (s) => s.table === 'government_judgments' },
    { key: 'staff_bench_fail', viewer: STAFF, id: SUBJECT, fail: (s) => s.table === 'government_case_bench' },
    { key: 'self_findings_fail', viewer: SUBJECT, id: SUBJECT, fail: (s) => s.table === 'hr_applications' },
    { key: 'self_notes_fail', viewer: SUBJECT, id: SUBJECT, fail: (s) => s.table.startsWith('wiki_') },
    // The review's cases. The sponsor's ticks failing (to anyone but the member, nothing); the heard Disputes' judgments
    // failing for a viewer who may read a heard Dispute and for one who may read none (never asked of them before).
    { key: 'staff_ticks_fail', viewer: STAFF, id: SUBJECT, fail: (s) => s.table === 'hr_onboarding_ticks' || s.select.includes('hr_onboarding_ticks') },
    { key: 'staff_kept_fail', viewer: STAFF, id: SUBJECT, fail: keptRead },
    { key: 'staff_closed_kept_fail', viewer: STAFF, id: SUBJECT, fail: keptRead, seed: bothHearingsClosed },
    // On the closed hearing's bench (the bench reaches its case), and a server cutting the heard judgments' read.
    { key: 'staff_bench', viewer: STAFF, id: SUBJECT, seed: (t) => { t.government_case_bench = [{ organization_id: ORG, case_id: 'case-3', member_id: STAFF, left_at: null }]; } },
    { key: 'staff_kept_cut', viewer: STAFF, id: SUBJECT, seed: closedJudgmentFirst, cut: { when: keptRead, rows: 1 } },
    { key: 'dispatcher_kept_cut', viewer: HRLEAD, id: SUBJECT, seed: closedJudgmentFirst, cut: { when: keptRead, rows: 1 } },
    // A subject departed, or of another org: the ONE 404.
    { key: 'departed', viewer: STAFF, id: SUBJECT, seed: (t) => { t.users.find((u) => u.id === SUBJECT)!.deleted_at = '2026-12-01T00:00:00+00:00'; } },
    { key: 'cross_org', viewer: STAFF, id: SUBJECT, seed: (t) => { t.users.find((u) => u.id === SUBJECT)!.organization_id = '22222222-2222-4222-8222-222222222222'; } },
    // Zero rows: a member with no history, track, awards, conduct or notes, opened by staff and by themselves.
    { key: 'staff_empty', viewer: STAFF, id: PEER },
    { key: 'self_empty', viewer: PEER, id: PEER },
    // Many awards: the member's total past one page.
    { key: 'self_many_awards', viewer: SUBJECT, id: SUBJECT, seed: (t) => { t.user_commendations = Array.from({ length: 1234 }, (_, i) => ({ id: 2000 + i, user_id: SUBJECT, reputation_value: 1 + (i % 7) })); } },
];
