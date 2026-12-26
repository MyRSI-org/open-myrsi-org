// One fixture world of operations and events, every row inside the week (Monday 23 November 2026) unless named otherwise,
// each placed above a clearance, behind a caveat, PIN, a draft, another org's, a pending or closed joint operation, a
// sub-unit's event the viewer is not under, a patch day still on offer, a departed member's or a Client's answer. Seeded
// into the in-memory PostgREST with its logic trees on, so the readers' SQL gates run as written. The parity suites
// (weekMatrix, weekNoOracle, weekNeverLogs, weekAddressParity) read it.

import { makeFakePostgrest, type FakePostgrest } from '../helpers/fakePostgrest';
import { ORG, CLIENT_ROLE_ID } from './weekWorld';

export const ALLY = 'org-ally';
export const OTHER = 'org-other';

const uuid = (n: number, prefix: string) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const opId = (n: number) => uuid(n, '0a0a0a0a');
export const evId = (n: number) => uuid(n, '0e0e0e0e');
/** An instant in the week of 23 November 2026 (day 23 is the Monday), or either side of it. */
export const at = (day: number, hour: number) => `2026-11-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`;

/** Words no answer, log or audit may hold (the brief, the notes, the code, a place). */
export const SECRET_WORDS = ['BRIEF-SECRET', 'NOTES-SECRET', 'JOIN-SECRET'];

export const OPS = {
    open: opId(1), command: opId(2), deputy: opId(3), roster: opId(4), seat: opId(5), classified: opId(6), marked: opId(7),
    pin: opId(8), draft: opId(9), outside: opId(10), span: opId(11), activeOnly: opId(12), otherOrg: opId(13), joint: opId(14),
    jointPending: opId(15), jointClassified: opId(16), dispCommand: opId(17), pinRoster: opId(18), jointConcluded: opId(19), jointNextWeek: opId(20),
} as const;
export const EVS = {
    org: evId(1), unit2: evId(2), unit3: evId(3), unit1: evId(4), posted: evId(5), maybe: evId(6), cant: evId(7),
    cancelled: evId(8), patch: evId(9), patchOffered: evId(10), outside: evId(11), other: evId(12), ghost: evId(13),
} as const;

/** Units: 1 over 2 over 3. The viewers sit in 2; member 20 in 3 (under them), 21 in 1 (over them). */
export interface Person { id: number; unit_id: number | null; deleted_at: string | null; role_id: number | null; organization_id: string }
const person = (id: number, unit: number | null, extra: Partial<Person> = {}): Person =>
    ({ id, unit_id: unit, deleted_at: null, role_id: 2, organization_id: ORG, ...extra });
export const PEOPLE: Person[] = [
    ...[10, 11, 12, 13, 14, 15, 16].map((id) => person(id, 2)),
    person(5, 2, { role_id: CLIENT_ROLE_ID }),
    person(20, 3), person(21, 1), person(22, 3, { deleted_at: '2026-11-01T00:00:00.000Z' }), person(23, 3, { role_id: CLIENT_ROLE_ID }),
    person(30, 1), person(99, null, { organization_id: ALLY }),
];

export interface OpDef {
    id: string; org?: string; name: string; owner?: number; status?: string; special?: boolean; clearance?: number;
    markers?: number[]; start?: string | null; end?: string | null; activeStart?: string | null; activeEnd?: string | null;
    roster?: number[]; ally?: { org: string; accepted: boolean } | null;
}

/** The operations, by what each is placed behind. */
export const OP_DEFS: OpDef[] = [
    // 22 departed and 23 a Client: on its roster, never named in My unit.
    { id: OPS.open, name: 'Op Open', roster: [20, 22, 23], start: at(24, 20), end: at(24, 23) },
    // 21 sits over the viewers' unit: on its roster, never a reason for My unit.
    { id: OPS.command, name: 'Op Command', owner: 10, roster: [21], start: at(25, 18), end: at(25, 21) },
    { id: OPS.deputy, name: 'Op Deputy', start: at(25, 19) },
    { id: OPS.roster, name: 'Op Roster', roster: [10], start: at(26, 18), end: at(26, 20) },
    { id: OPS.seat, name: 'Op Seat', roster: [10], start: at(26, 21), end: at(26, 23) },
    { id: OPS.classified, name: 'Op Classified', clearance: 3, roster: [20], start: at(27, 18) },
    { id: OPS.marked, name: 'Op Marked', markers: [7], roster: [20], start: at(27, 19) },
    { id: OPS.pin, name: 'Op Pin', special: true, roster: [20], start: at(27, 20) },
    { id: OPS.pinRoster, name: 'Op Pin Roster', special: true, roster: [10], start: at(27, 21) },
    { id: OPS.draft, name: 'Op Draft', status: 'Planning', roster: [20], start: at(28, 18) },
    { id: OPS.outside, name: 'Op Next Week', roster: [10, 20], owner: 10, start: at(30, 18) },
    { id: OPS.span, name: 'Op Span', roster: [20], start: at(22, 20), end: at(23, 2) },
    { id: OPS.activeOnly, name: 'Op Active', status: 'Active', start: null, activeStart: at(26, 10) },
    { id: OPS.otherOrg, name: 'Op Elsewhere', org: OTHER, roster: [10], start: at(25, 12) },
    { id: OPS.joint, name: 'Op Joint', org: ALLY, owner: 99, roster: [10, 99], start: at(28, 20), ally: { org: ORG, accepted: true } },
    { id: OPS.jointPending, name: 'Op Invite', org: ALLY, owner: 99, roster: [99], start: at(28, 21), ally: { org: ORG, accepted: false } },
    { id: OPS.jointClassified, name: 'Op Joint Classified', org: ALLY, owner: 99, clearance: 3, roster: [10], start: at(28, 22), ally: { org: ORG, accepted: true } },
    { id: OPS.jointConcluded, name: 'Op Joint Closed', org: ALLY, owner: 99, status: 'Concluded', roster: [10], start: at(24, 10), end: at(24, 12), ally: { org: ORG, accepted: true } },
    { id: OPS.dispCommand, name: 'Op Dispatcher', owner: 11, start: at(29, 18) },
    { id: OPS.jointNextWeek, name: 'Op Joint Later', org: ALLY, owner: 99, roster: [10], start: at(30, 20), ally: { org: ORG, accepted: true } },
];

export interface EvDef {
    id: string; org?: string; kind?: string; offer?: string | null; title: string; startsAt: string; place?: string | null;
    audience?: string; unit?: number | null; postedBy?: number | null; cancelled?: boolean; answers?: Array<[number, string]>;
}

export const EV_DEFS: EvDef[] = [
    { id: EVS.org, title: 'Fleet night', startsAt: at(25, 19), place: 'Hangar', answers: [[10, 'going'], [20, 'going'], [21, 'cant']] },
    { id: EVS.unit2, title: 'Vanguard drill', startsAt: at(25, 20), audience: 'unit', unit: 2 },
    { id: EVS.unit3, title: 'Recon drill', startsAt: at(25, 21), audience: 'unit', unit: 3, answers: [[20, 'going']] },
    { id: EVS.unit1, title: 'Command brief', startsAt: at(25, 22), audience: 'unit', unit: 1, answers: [[21, 'going']] },
    { id: EVS.posted, title: 'My meetup', startsAt: at(26, 19), postedBy: 10 },
    { id: EVS.maybe, title: 'Racing', startsAt: at(26, 20), place: 'Track', answers: [[10, 'maybe']] },
    { id: EVS.cant, title: 'Mining', startsAt: at(26, 21), place: 'Belt', answers: [[10, 'cant']] },
    { id: EVS.cancelled, title: 'Called off', startsAt: at(27, 19), place: 'Port', postedBy: 10, cancelled: true, answers: [[10, 'cant']] },
    { id: EVS.patch, kind: 'patch_day', offer: 'taken', title: 'Patch day', startsAt: at(28, 9) },
    { id: EVS.patchOffered, kind: 'patch_day', offer: 'offered', title: 'Patch on offer', startsAt: at(28, 10) },
    { id: EVS.outside, title: 'Next week', startsAt: at(30, 19), postedBy: 10, answers: [[10, 'going']] },
    { id: EVS.other, org: OTHER, title: 'Elsewhere', startsAt: at(25, 12), postedBy: 10 },
    { id: EVS.ghost, title: 'Ghost night', startsAt: at(29, 19), answers: [[22, 'going'], [23, 'going']] },
];

/** The rows a viewer may never be shown, whoever they are (another org, a pending or closed joint one, an offer, outside). */
export const NEVER = new Set<string>([OPS.outside, OPS.otherOrg, OPS.jointPending, OPS.jointClassified, OPS.jointConcluded, OPS.jointNextWeek, EVS.patchOffered, EVS.outside, EVS.other]);

/** The withheld rows weekNoOracle adds and takes away: none of them readable by the plain member. */
export const WITHHELD_FROM_MEMBER = new Set<string>([OPS.classified, OPS.marked, OPS.pin, OPS.draft, EVS.unit3, ...NEVER]);

const opTimes = (d: OpDef) => ({
    id: d.id, organization_id: d.org ?? ORG, status: d.status ?? 'Scheduled',
    scheduled_start: d.start === undefined ? null : d.start, scheduled_end: d.end ?? null,
    active_start_time: d.activeStart ?? null, active_end_time: d.activeEnd ?? null,
});

function opRow(d: OpDef, personOf: (id: number) => Person): Record<string, unknown> {
    const markers = d.markers ?? [];
    return {
        ...opTimes(d),
        name: d.name, owner_id: d.owner ?? 30, type: 'Combat', is_special: d.special === true, clearance_level: d.clearance ?? 0,
        created_at: '2026-11-01T00:00:00.000Z', updated_at: '2026-11-01T00:00:00.000Z',
        description: 'BRIEF-SECRET at the yard', commander_notes: 'NOTES-SECRET', join_code: 'JOIN-SECRET', total_uec: 987654, location_text: 'Yard',
        owner: { id: d.owner ?? 30, name: 'Owner', avatar_url: null },
        participants: (d.roster ?? []).map((u) => ({ operation_id: d.id, user_id: u, joined_at: '2026-11-02T00:00:00.000Z', user: { id: u, name: `Member ${u}` } })),
        limiting_markers: markers.map((m) => ({ marker: { id: m, name: `Caveat ${m}`, code: `C${m}` } })),
        allied_orgs: d.ally ? [{ id: 1, operation_id: d.id, organization_id: d.ally.org, accepted: d.ally.accepted, invited_at: '2026-11-01T00:00:00.000Z', accepted_at: null }] : [],
        ...(markers.length > 0 ? { unheld: markers.map((m) => ({ marker_id: m })) } : {}),
        ...(d.ally ? { ally: [{ organization_id: d.ally.org, accepted: d.ally.accepted }] } : {}),
        // My unit's reach (readWeekOperations): the roster with each member, filtered by the leg as PostgREST would.
        crew: (d.roster ?? []).map((u) => ({ user_id: u, member: { ...personOf(u) } })),
    };
}

export interface WorldOpts {
    /** Ids of the world's rows to leave out. */
    leaveOut?: ReadonlySet<string>;
    /** The world's own rows (default) or none of them. */
    base?: boolean;
    /** Rows beside them. */
    ops?: OpDef[];
    evs?: EvDef[];
    /** People beside the world's own (rosters and answers may name them). */
    people?: Person[];
}

/** Seed a world (all of it, or without the rows `leaveOut` names, plus any extra), with the logic trees on. */
export function seedOpsEventsWorld(fake: FakePostgrest, opts: WorldOpts = {}): void {
    fake.logic = true;
    const leaveOut = opts.leaveOut ?? new Set<string>();
    const ops = [...(opts.base === false ? [] : OP_DEFS), ...(opts.ops ?? [])].filter((d) => !leaveOut.has(d.id));
    const evs = [...(opts.base === false ? [] : EV_DEFS), ...(opts.evs ?? [])].filter((d) => !leaveOut.has(d.id));
    const people = [...PEOPLE, ...(opts.people ?? [])];
    const byId = new Map(people.map((p) => [p.id, p] as const));
    const personOf = (id: number): Person => byId.get(id) as Person;
    fake.tables.users = people.map((p) => ({ ...p }));
    fake.tables.units = [
        { id: 1, organization_id: ORG, name: 'Command', parent_unit_id: null },
        { id: 2, organization_id: ORG, name: 'Vanguard', parent_unit_id: 1 },
        { id: 3, organization_id: ORG, name: 'Recon', parent_unit_id: 2 },
    ];
    fake.tables.operations = ops.map((d) => opRow(d, personOf));
    fake.tables.operation_participants = ops.flatMap((d) => (d.roster ?? []).map((u) => ({
        operation_id: d.id, user_id: u, joined_at: '2026-11-02T00:00:00.000Z', op: opTimes(d), member: { ...personOf(u) },
    })));
    fake.tables.operation_grants = ops.filter((d) => d.id === OPS.deputy).map((d) => ({
        organization_id: ORG, user_id: 10, scope: 'run', operation_id: d.id, op: opTimes(d),
    }));
    fake.tables.operation_slot_assignments = ops.filter((d) => d.id === OPS.seat).map((d) => ({
        operation_id: d.id, slot_id: 501, user_id: 10, status: 'assigned', op: opTimes(d),
    }));
    fake.tables.operation_ship_slots = ops.some((d) => d.id === OPS.seat) ? [
        { id: 500, operation_id: OPS.seat, parent_slot_id: null, label: 'Albatross' },
        { id: 501, operation_id: OPS.seat, parent_slot_id: 500, label: 'pilot' },
        { id: 502, operation_id: OPS.seat, parent_slot_id: 500, label: 'medic' },
    ] : [];
    fake.tables.org_events = evs.map((d) => ({
        id: d.id, organization_id: d.org ?? ORG, kind: d.kind ?? 'event', offer_state: d.offer ?? null, title: d.title, starts_at: d.startsAt,
        place_label: d.place ?? null, audience: d.audience ?? 'org', unit_id: d.unit ?? null, on_public_page: false,
        posted_by: d.postedBy ?? 30, posted_at: '2026-11-01T00:00:00.000Z', updated_at: '2026-11-01T00:00:00.000Z',
        cancelled_at: d.cancelled ? '2026-11-20T00:00:00.000Z' : null, patch_label: null,
        // My unit's Going reach (readWeekEvents): the answers with each member, filtered by the leg as PostgREST would.
        going: (d.answers ?? []).map(([u, answer]) => ({ organization_id: d.org ?? ORG, user_id: u, answer, member: { ...personOf(u) } })),
    }));
    fake.tables.org_event_answers = evs.flatMap((d) => (d.answers ?? []).map(([u, answer]) => ({
        organization_id: d.org ?? ORG, event_id: d.id, user_id: u, answer, ev: { id: d.id, starts_at: d.startsAt }, member: { ...personOf(u) },
    })));
    fake.tables.notifications = [];
    fake.tables.member_profiles = [];
}

/** A fresh fake PostgREST holding the world. */
export function opsEventsWorld(opts: WorldOpts = {}): FakePostgrest {
    const fake = makeFakePostgrest();
    seedOpsEventsWorld(fake, opts);
    return fake;
}

/** The ids each viewer reads in each scope, kind by kind. */
export const EXPECTED: Record<'member' | 'dispatcher' | 'recruiter', Record<'mine' | 'unit' | 'org', { operation: string[]; event: string[] }>> = {
    member: {
        mine: { operation: [OPS.command, OPS.deputy, OPS.roster, OPS.seat, OPS.pinRoster, OPS.joint], event: [EVS.org, EVS.posted, EVS.maybe, EVS.cancelled] },
        unit: { operation: [OPS.span, OPS.open, OPS.roster, OPS.seat, OPS.pinRoster, OPS.joint], event: [EVS.org, EVS.unit2] },
        org: {
            operation: [OPS.span, OPS.open, OPS.command, OPS.deputy, OPS.activeOnly, OPS.roster, OPS.seat, OPS.pinRoster, OPS.joint, OPS.dispCommand],
            event: [EVS.org, EVS.unit2, EVS.unit1, EVS.posted, EVS.maybe, EVS.cant, EVS.cancelled, EVS.patch, EVS.ghost],
        },
    },
    dispatcher: {
        mine: { operation: [OPS.dispCommand], event: [] },
        unit: {
            operation: [OPS.span, OPS.open, OPS.roster, OPS.seat, OPS.classified, OPS.marked, OPS.pin, OPS.pinRoster, OPS.draft, OPS.joint],
            event: [EVS.org, EVS.unit2, EVS.unit3],
        },
        org: {
            operation: [OPS.span, OPS.open, OPS.command, OPS.deputy, OPS.activeOnly, OPS.roster, OPS.seat, OPS.classified, OPS.marked, OPS.pin, OPS.pinRoster, OPS.draft, OPS.joint, OPS.dispCommand],
            event: [EVS.org, EVS.unit2, EVS.unit3, EVS.unit1, EVS.posted, EVS.maybe, EVS.cant, EVS.cancelled, EVS.patch, EVS.ghost],
        },
    },
    recruiter: {
        mine: { operation: [], event: [] },
        unit: { operation: [OPS.span, OPS.open, OPS.roster, OPS.seat, OPS.joint], event: [EVS.org, EVS.unit2] },
        org: {
            operation: [OPS.span, OPS.open, OPS.command, OPS.deputy, OPS.activeOnly, OPS.roster, OPS.seat, OPS.joint, OPS.dispCommand],
            event: [EVS.org, EVS.unit2, EVS.unit1, EVS.posted, EVS.maybe, EVS.cant, EVS.cancelled, EVS.patch, EVS.ghost],
        },
    },
};
