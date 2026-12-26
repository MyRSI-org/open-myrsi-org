// One fixture world of watches and shifts, every row inside the week (Monday 23 November 2026) unless named otherwise, each
// placed where a viewer may not read it; another org's, a slot that starts before the week (the cover's rule; a slot sits in
// the week its start falls in) or after it, a slot held by a member over the viewer's unit, by a departed member or by a
// Client (both gaps), another member's live shift, the viewer's ended one, an open shift past its end. Seeded into the
// in-memory PostgREST with its logic trees on, so the readers' SQL runs as written. weekMatrix, weekNoOracle, weekNeverLogs,
// weekAddressParity, weekWindow, weekUnitScope and weekPace read it.

import { makeFakePostgrest, type FakePostgrest } from '../helpers/fakePostgrest';
import { ORG, VIEWERS } from './weekWorld';
import { PEOPLE, OTHER, at, type Person } from './weekOpsWorld';

const uuid = (n: number, prefix: string) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const watchId = (n: number) => uuid(n, 'da7cda7c');
export const shiftId = (n: number) => uuid(n, '5f5f5f5f');

/** A claim time, a reminder and a gap's notice on every slot: no answer may carry them. */
export const CLAIM_AT = '2026-11-20T07:07:07.000Z';

/** The plan's viewers as the duty kinds see them: the seeded Member baseline holds user:toggle_duty; the Dispatcher keeps the
 *  rota (request:dispatch) without it; the Admin fixture holds neither (outside the cover's gate). */
const withDuty = <V extends { permissions: string[] }>(v: V): V => ({ ...v, permissions: [...v.permissions, 'user:toggle_duty'] });
export const DUTY_VIEWERS = {
    member: withDuty(VIEWERS.member),
    dispatcher: VIEWERS.dispatcher,
    admin: VIEWERS.admin,
    recruiter: withDuty(VIEWERS.recruiter),
    noRoster: withDuty(VIEWERS.noRoster),
    sponsorPlain: withDuty(VIEWERS.sponsorPlain),
    sponsorProbation: withDuty(VIEWERS.sponsorProbation),
};
export type DutyViewerKey = keyof typeof DUTY_VIEWERS;

export const W = {
    ended: watchId(1), mine: watchId(2), tree: watchId(3), over: watchId(4), departed: watchId(5), gap: watchId(6),
    client: watchId(7), disp: watchId(8), before: watchId(9), after: watchId(10), other: watchId(11),
} as const;
export const S = { mine: shiftId(1), other: shiftId(2), ended: shiftId(3), expired: shiftId(4), otherOrg: shiftId(5), disp: shiftId(6) } as const;

export interface WatchDef { id: string; org?: string; holder: number | null; start: string; end: string; capability?: string | null }
export interface ShiftDef { id: string; org?: string; user: number; started: string; ends: string; ended?: string | null; capability?: string | null }

/** Units: 1 over 2 over 3 (weekOpsWorld). The viewers sit in 2; 20 in 3 (under them), 21 in 1 (over them); 22 departed and 23 a Client, both in 3. */
export const WATCH_DEFS: WatchDef[] = [
    { id: W.ended, holder: 10, start: at(23, 8), end: at(23, 10), capability: 'Medical' },
    { id: W.mine, holder: 10, start: at(24, 18), end: at(24, 20), capability: 'Medical' },
    { id: W.tree, holder: 20, start: at(25, 8), end: at(25, 12) },
    { id: W.over, holder: 21, start: at(25, 12), end: at(25, 16), capability: 'Medical' },
    { id: W.departed, holder: 22, start: at(26, 8), end: at(26, 12) },
    { id: W.gap, holder: null, start: at(26, 18), end: at(26, 22), capability: 'Medical' },
    { id: W.client, holder: 23, start: at(27, 8), end: at(27, 12) },
    { id: W.disp, holder: 11, start: at(27, 18), end: at(27, 20) },
    { id: W.before, holder: 10, start: at(22, 22), end: at(23, 2) },
    { id: W.after, holder: 10, start: at(30, 8), end: at(30, 10) },
    { id: W.other, org: OTHER, holder: 10, start: at(24, 8), end: at(24, 10) },
];

/** NOW is Wednesday 25 November, noon. */
export const SHIFT_DEFS: ShiftDef[] = [
    { id: S.mine, user: 10, started: at(25, 10), ends: at(25, 23), capability: 'Medical' },
    { id: S.other, user: 20, started: at(25, 9), ends: at(25, 21) },
    { id: S.ended, user: 10, started: at(25, 8), ends: at(25, 20), ended: at(25, 9) },
    { id: S.expired, user: 13, started: at(25, 6), ends: at(25, 11) },
    { id: S.otherOrg, org: OTHER, user: 15, started: at(25, 10), ends: at(25, 20) },
    { id: S.disp, user: 11, started: at(25, 10), ends: at(25, 20) },
];

/** The rows nobody is ever shown (another org's, outside the week, another member's shift, an ended or lapsed one). */
export const DUTY_NEVER = new Set<string>([W.before, W.after, W.other, S.other, S.ended, S.expired, S.otherOrg]);

export interface DutyWorldOpts {
    /** The org's duty mode (default Watches); null: no brandingConfig row (reads Availability). */
    mode?: string | null;
    base?: boolean;
    leaveOut?: ReadonlySet<string>;
    watches?: WatchDef[];
    shifts?: ShiftDef[];
    people?: Person[];
}

export function seedDutyWorld(fake: FakePostgrest, opts: DutyWorldOpts = {}): void {
    fake.logic = true;
    const leaveOut = opts.leaveOut ?? new Set<string>();
    const watches = [...(opts.base === false ? [] : WATCH_DEFS), ...(opts.watches ?? [])].filter((d) => !leaveOut.has(d.id));
    const shifts = [...(opts.base === false ? [] : SHIFT_DEFS), ...(opts.shifts ?? [])].filter((d) => !leaveOut.has(d.id));
    const people = [...PEOPLE, ...(opts.people ?? [])];
    const byId = new Map(people.map((p) => [p.id, p] as const));
    fake.tables.users = people.map((p) => ({ ...p }));
    fake.tables.units = [
        { id: 1, organization_id: ORG, name: 'Command', parent_unit_id: null },
        { id: 2, organization_id: ORG, name: 'Vanguard', parent_unit_id: 1 },
        { id: 3, organization_id: ORG, name: 'Recon', parent_unit_id: 2 },
    ];
    fake.tables.settings = [
        { organization_id: OTHER, key: 'brandingConfig', value: { name: 'Other', dutyMode: 'off' } },
        ...(opts.mode === null ? [] : [{ organization_id: ORG, key: 'brandingConfig', value: { name: 'Org', dutyMode: opts.mode ?? 'watches' } }]),
    ];
    fake.tables.duty_watches = watches.map((d) => ({
        id: d.id, organization_id: d.org ?? ORG, capability: d.capability ?? null, starts_at: d.start, ends_at: d.end, holder_id: d.holder,
        claimed_at: CLAIM_AT, reminded_at: CLAIM_AT, gap_told_at: CLAIM_AT, created_by: 30,
        // The holder's row, as the leg's embed reads it (PostgREST resolves the composite key in its org).
        holder: d.holder === null ? null : { ...(byId.get(d.holder) as Person) },
    }));
    fake.tables.duty_shifts = shifts.map((d) => ({
        id: d.id, organization_id: d.org ?? ORG, user_id: d.user, capability: d.capability ?? null, started_at: d.started, ends_at: d.ends,
        topped_up_at: null, ended_at: d.ended ?? null, ended_reason: d.ended ? 'ended' : null, cleared_by: null, location: 'SECRET-PLACE',
    }));
    fake.tables.notifications = [];
    fake.tables.member_profiles = [];
}

export function dutyWorld(opts: DutyWorldOpts = {}): FakePostgrest {
    const fake = makeFakePostgrest();
    seedDutyWorld(fake, opts);
    return fake;
}

const UNIT_WATCHES = [W.ended, W.mine, W.tree, W.disp];
const ORG_WATCHES = [W.ended, W.mine, W.tree, W.over, W.departed, W.gap, W.client, W.disp];

/** The ids each viewer reads in each scope; a kind missing from a scope's entry is absent there. */
export const DUTY_EXPECTED: Record<DutyViewerKey, Record<'mine' | 'unit' | 'org', { watch?: string[]; shift?: string[] } | 'refused'>> = {
    member: { mine: { watch: [W.ended, W.mine], shift: [S.mine] }, unit: { watch: UNIT_WATCHES }, org: { watch: ORG_WATCHES } },
    dispatcher: { mine: { watch: [W.disp] }, unit: { watch: UNIT_WATCHES }, org: { watch: ORG_WATCHES } },
    admin: { mine: {}, unit: {}, org: {} },
    recruiter: { mine: { watch: [], shift: [] }, unit: { watch: UNIT_WATCHES }, org: { watch: ORG_WATCHES } },
    noRoster: { mine: { watch: [], shift: [] }, unit: 'refused', org: { watch: ORG_WATCHES } },
    sponsorPlain: { mine: { watch: [], shift: [] }, unit: { watch: UNIT_WATCHES }, org: { watch: ORG_WATCHES } },
    sponsorProbation: { mine: { watch: [], shift: [] }, unit: { watch: UNIT_WATCHES }, org: { watch: ORG_WATCHES } },
};
