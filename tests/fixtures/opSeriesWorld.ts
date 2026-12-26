// The world of tests/operationSeries.test.ts and tests/operationSeriesFill.test.ts: tests/fixtures/opAwardsWorld.ts (the REAL dispatcher,
// write guard and op writers over the PostgREST-shaped row store, 043's series key modelled there), plus one series and its instances,
// the org rows the fill's real gate reads, and the mock factories only these two files need. Each is built from what the row store
// holds, so a test changes a row and reads a row.
import { ID, ORG, STRANGER_ORG, world } from './opAwardsWorld';
import type { Row } from './m02Fake';

export * from './opAwardsWorld';

export const SERIES = 'ee000000-0000-4000-8000-000000000001';
export const instanceId = (n: number): string => `11000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const HOUR = 3_600_000;
export const hoursAhead = (h: number): string => new Date(Date.now() + h * HOUR).toISOString();

export const BRIEF = {
    name: 'Medical drill',
    type: 'PvE',
    description: 'Drill the triage.',
    situation: 'A quiet week.',
    roe: 'Hold fire.',
    commsPlan: [{ label: 'Command' }],
    locationText: 'Area18',
    locationId: null,
    unitId: null,
    tracksUec: false,
    additionalLocationTexts: [],
    clearanceLevel: 0,
    markerIds: [] as number[],
};

export const seriesPayload = (over: Row = {}): Row => ({
    phases: [{ name: 'Muster', tasks: [{ title: 'Check kits' }] }],
    elements: [{ label: 'Rescue 1', seats: [{ label: 'Medic' }] }],
    brief: { ...BRIEF },
    firstDate: hoursAhead(24).slice(0, 10),
    carried: { payoutMode: null, maxParticipants: 12, isTraining: false },
    ...over,
});

export const seriesRow = (over: Row = {}): Row => ({
    id: SERIES,
    organization_id: ORG,
    every_weeks: 1,
    weekday: new Date(Date.now() + 24 * HOUR).getUTCDay(),
    local_time: '20:00:00',
    time_zone: 'UTC',
    duration_minutes: 120,
    occurrences: 8,
    made: 1,
    payload: seriesPayload(),
    rev: 1,
    next_make_at: hoursAhead(-1),
    stopped_at: null,
    stopped_by: null,
    created_by: ID.cmdr,
    created_at: hoursAhead(-48),
    updated_at: hoursAhead(-48),
    ...over,
});

export const instanceRow = (n: number, over: Row = {}): Row => ({
    id: instanceId(n),
    organization_id: ORG,
    owner_id: ID.cmdr,
    name: 'Medical drill',
    type: 'PvE',
    status: 'Scheduled',
    description: 'Drill the triage.',
    situation: 'A quiet week.',
    roe: 'Hold fire.',
    comms_plan: [{ label: 'Command' }],
    location_text: 'Area18',
    location_id: null,
    unit_id: null,
    tracks_uec: false,
    additional_location_texts: [],
    is_special: false,
    join_code: null,
    commander_notes: null,
    clearance_level: 0,
    is_joint: false,
    payout_mode: 'equal',
    scheduled_start: hoursAhead(24 * 7 * n),
    scheduled_end: hoursAhead(24 * 7 * n + 2),
    active_start_time: null,
    active_end_time: null,
    debrief_locks_at: null,
    settled_at: null,
    limiting_markers: [],
    allied_orgs: [],
    participants: [],
    log: [],
    aar_summary: null,
    series_id: SERIES,
    series_seq: n,
    series_detached_at: null,
    created_at: hoursAhead(-48),
    updated_at: hoursAhead(-48),
    ...over,
});

export const seriesRows = (): Row[] => world.fake.tables.operation_series ?? [];
export const theSeries = (): Row => seriesRows().find((s) => s.id === SERIES) as Row;
export const opRow = (id: string): Row | undefined => world.fake.tables.operations.find((o) => o.id === id);
export const instancesOf = (seriesId: string = SERIES): Row[] => world.fake.tables.operations
    .filter((o) => o.series_id === seriesId)
    .sort((a, b) => Number(a.series_seq) - Number(b.series_seq));

/** The org rows the fill's real gate reads (listModuleOrgs): Operations on, a tier with room. */
export function seedGateRows(): void {
    world.fake.tables.organizations = [
        { id: ORG, features: { operations: { enabled: true } }, suspended_at: null, subscription_status: 'active', member_count: 3, over_cap_grace_until: null, pricing_tier: 'free' },
        { id: STRANGER_ORG, features: { operations: { enabled: true } }, suspended_at: null, subscription_status: 'active', member_count: 3, over_cap_grace_until: null, pricing_tier: 'free' },
    ];
    world.fake.tables.pricing_tiers = [{ tier_name: 'free', max_members: 100, is_active: true }];
    // The roles a notice about one operation reads back through (lib/db/ops.ts rolesHoldingOpRead).
    world.fake.tables.permissions = [{ id: 1, name: 'operations:view' }];
    world.fake.tables.role_permissions = [2, 3, 4, 5, 6].map((role_id) => ({ role_id, permission_id: 1 }));
}

/** A chainable read that answers a failure, for one select the row store cannot fault on its own. */
export function failingRead(code = 'XX000'): unknown {
    const q: unknown = new Proxy({}, {
        get: (_t, k) => {
            if (k === 'then') return (resolve: (v: unknown) => unknown) => resolve({ data: null, error: { code, message: 'read failed' }, count: null });
            if (k === 'maybeSingle' || k === 'single') return async () => ({ data: null, error: { code, message: 'read failed' } });
            return () => q;
        },
    });
    return q;
}

/** Makes one `select` on one table fail, by what it asks for. The row store faults a whole table and verb. */
export function failSelect(table: string, columns: string | ((cols: string) => boolean)): void {
    const client = world.fake.client as unknown as { from: (t: string) => Record<string, unknown> };
    const real = client.from;
    client.from = (t: string) => {
        const q = real(t);
        if (t !== table) return q;
        const select = (q.select as (c: string, o?: unknown) => unknown).bind(q);
        q.select = (c: string, o?: unknown) => ((typeof columns === 'string' ? c === columns : columns(c)) ? failingRead() : select(c, o));
        return q;
    };
}
