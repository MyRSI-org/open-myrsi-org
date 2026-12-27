// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
// These steps are 16.0's for ever; the build's release line moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));
import {
    seatsClaimedStep, seatApplicationsStep, shipNamesStep, SEATS_NOTICE_KEY, APPLICATIONS_NOTICE_KEY, OPERATIONS_LINK,
} from '../lib/db/uplift/steps/operations';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import { guardDb } from '../lib/db/uplift/context';
import { runUplift } from '../lib/db/uplift/runner';
import type { UpliftOrg } from '../lib/db/uplift/types';
import { releaseNoticeDraftProblems, releaseNoticeTagReach } from '../lib/releaseNotices';
import { itemForView } from '../lib/navManifest';
import { makeRowStore, orgRow, type Row } from './fixtures/upliftRowStore';

// =============================================================================
// What v16 did to operations, in the reader's words, and the one back-fill it offers
// (lib/db/uplift/steps/operations.ts).
//   - seats_claimed: one FYI notice to operations:view, reading nothing;
//   - seat_applications: the applications left waiting are COUNTED (no approval is invented, none is
//     named), in the org's own operations only, and told to operations:manage only when there are any;
//   - ship_names: a typed ship name is pointed at the member's ONE matching hull (by its name or its
//     model's), only where the row points at none, only in this org; the text is kept; a dry-run
//     reads and writes nothing; a re-run writes nothing;
//   - all three owe nothing, belong to 16.0 and ride the `operations` module tag.
// =============================================================================

const ORG = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000b2';
const org: UpliftOrg = { id: ORG, slug: 'ops-org', name: 'Ops Org', suspended: false };
const OPA = 'a0000000-0000-4000-8000-000000000001';
const OPA2 = 'a0000000-0000-4000-8000-000000000002';
const OPB = 'b0000000-0000-4000-8000-000000000001';

function seed(): Record<string, Row[]> {
    return {
        organizations: [orgRow(ORG, 'ops-org'), orgRow(OTHER, 'other-org')],
        release_notices: [],
        notifications: [],
        users: [],
        settings: [],
        operations: [{ id: OPA, organization_id: ORG }, { id: OPA2, organization_id: ORG }, { id: OPB, organization_id: OTHER }],
        operation_slot_assignments: [
            { id: 1, operation_id: OPA, slot_id: 11, user_id: 1, status: 'applied' },
            { id: 2, operation_id: OPA2, slot_id: 12, user_id: 2, status: 'applied' },
            { id: 3, operation_id: OPA, slot_id: 11, user_id: 3, status: 'assigned' },
            { id: 4, operation_id: OPB, slot_id: 21, user_id: 9, status: 'applied' },
        ],
        operation_participants: [
            { operation_id: OPA, user_id: 1, ship_utilized: 'kestrel ', user_ship_id: null },     // one hull by its name
            { operation_id: OPA, user_id: 2, ship_utilized: 'Cutlass Black', user_ship_id: null }, // two hulls of that model
            { operation_id: OPA, user_id: 3, ship_utilized: 'Ghost', user_ship_id: null },         // none fits
            { operation_id: OPA, user_id: 4, ship_utilized: 'Kestrel', user_ship_id: 55 },         // already points at a hull
            { operation_id: OPA2, user_id: 5, ship_utilized: 'Avenger Titan', user_ship_id: null }, // one hull by its model
            { operation_id: OPA2, user_id: 6, ship_utilized: '  ', user_ship_id: null },           // typed nothing
            { operation_id: OPB, user_id: 9, ship_utilized: 'Kestrel', user_ship_id: null },       // another org's
        ],
        user_ships: [
            { id: 100, organization_id: ORG, user_id: 1, custom_name: 'Kestrel', ship_id: null },
            { id: 101, organization_id: ORG, user_id: 2, custom_name: null, ship_id: 7 },
            { id: 102, organization_id: ORG, user_id: 2, custom_name: null, ship_id: 7 },
            { id: 103, organization_id: ORG, user_id: 3, custom_name: 'Other', ship_id: 8 },
            { id: 104, organization_id: ORG, user_id: 5, custom_name: null, ship_id: 8 },
            { id: 105, organization_id: ORG, user_id: 1, custom_name: 'Ghost', ship_id: null },   // user 1's, not user 3's
            { id: 900, organization_id: OTHER, user_id: 9, custom_name: 'Kestrel', ship_id: null },
        ],
        platform_ships: [{ id: 7, name: 'Cutlass Black' }, { id: 8, name: 'Avenger Titan' }],
    };
}

const participant = (store: ReturnType<typeof makeRowStore>, op: string, user: number) =>
    store.tables.operation_participants.find((r) => r.operation_id === op && r.user_id === user);

describe('operations.seats_claimed', () => {
    it('plans one FYI notice to operations:view, in its words, reading nothing', async () => {
        const store = makeRowStore({});
        const out = await seatsClaimedStep.plan({ org, db: guardDb(store.client, 'read', 'test') });
        expect(out.notices).toEqual([{
            module: 'operations', key: SEATS_NOTICE_KEY, priority: 28, audiencePermission: 'operations:view',
            title: 'Claiming a seat replaced the RSVP',
            body: 'In v16, picking a seat on an operation became your RSVP and your check-in. Answers you gave before stayed on the roster.',
            link: 'operations', linkLabel: 'Open operations',
        }]);
        expect(store.calls).toEqual([]);
        expect(releaseNoticeDraftProblems(out.notices[0])).toEqual([]);
    });
});

describe('operations.seat_applications', () => {
    it("counts the applications waiting in THIS org's operations, and tells operations:manage how many", async () => {
        const store = makeRowStore(seed());
        const out = await seatApplicationsStep.plan({ org, db: guardDb(store.client, 'read', 'test') });
        expect(out.notices).toEqual([expect.objectContaining({
            module: 'operations', key: APPLICATIONS_NOTICE_KEY, audiencePermission: 'operations:manage',
            title: '2 seat applications were left as they were',
            body: 'Members claim seats themselves since v16, so the 2 waiting at the upgrade were neither approved nor refused. Seat anyone you still want in.',
        })]);
        expect(out.defaulted).toEqual([{ what: '2 seat applications left as they were', rule: 'D-61' }]);
        expect(releaseNoticeDraftProblems(out.notices[0])).toEqual([]);
        // Read only, counted only: no row is written, and the other org's operation is never named.
        expect(store.writes()).toEqual([]);
        expect(JSON.stringify(store.calls.map((c) => c.preds))).not.toContain(OPB);
    });

    it('no waiting application, no notice', async () => {
        const s = seed();
        s.operation_slot_assignments = s.operation_slot_assignments.filter((r) => r.status !== 'applied' || r.operation_id === OPB);
        const store = makeRowStore(s);
        const out = await seatApplicationsStep.plan({ org, db: guardDb(store.client, 'read', 'test') });
        expect(out.notices).toEqual([]);
        expect(out.defaulted).toEqual([]);
    });
});

describe('operations.ship_names', () => {
    const run = (store: ReturnType<typeof makeRowStore>, mode: 'dry-run' | 'apply') =>
        runUplift({ mode, client: store.client, notify: vi.fn(), now: () => new Date(0), steps: [shipNamesStep], orgFilter: 'ops-org' });

    it('a dry-run reports the matches and writes nothing', async () => {
        const store = makeRowStore(seed());
        const report = await run(store, 'dry-run');
        expect(store.writes()).toEqual([]);
        const step = report.orgs[0].steps.find((x) => x.stepId === 'operations.ship_names');
        expect(step?.status).toBe('ok');
        expect(step?.carried).toBe(2);
        expect(step?.unmatched.count).toBe(2);
        expect(participant(store, OPA, 1)?.user_ship_id).toBeNull();
    });

    it('apply points a typed name at the member\'s ONE matching hull and keeps the text; ambiguity and no match stay as typed', async () => {
        const store = makeRowStore(seed());
        await run(store, 'apply');
        expect(participant(store, OPA, 1)).toMatchObject({ user_ship_id: 100, ship_utilized: 'kestrel ' });
        expect(participant(store, OPA2, 5)).toMatchObject({ user_ship_id: 104, ship_utilized: 'Avenger Titan' });
        expect(participant(store, OPA, 2)?.user_ship_id).toBeNull();   // two hulls fit
        expect(participant(store, OPA, 3)?.user_ship_id).toBeNull();   // a hull named Ghost is user 1's, not theirs
        expect(participant(store, OPA, 4)?.user_ship_id).toBe(55);     // already pointed
        expect(participant(store, OPA2, 6)?.user_ship_id).toBeNull();  // typed nothing
        expect(participant(store, OPB, 9)?.user_ship_id).toBeNull();   // another org's
        // Only participant rows are written, each only where it still points at no hull.
        const writes = store.writes();
        expect(writes.every((w) => w.table === 'operation_participants' && w.verb === 'update')).toBe(true);
        for (const w of writes) expect(w.preds).toContainEqual({ op: 'is', col: 'user_ship_id', val: null });
    });

    it('a second apply writes nothing', async () => {
        const store = makeRowStore(seed());
        await run(store, 'apply');
        const after = JSON.stringify(store.tables.operation_participants);
        const before = store.writes().length;
        await run(store, 'apply');
        expect(store.writes().length).toBe(before);
        expect(JSON.stringify(store.tables.operation_participants)).toBe(after);
    });
});

describe('the three steps', () => {
    it('owe nothing, belong to 16.0, ride the operations module tag, and are registered', () => {
        for (const step of [seatsClaimedStep, seatApplicationsStep, shipNamesStep]) {
            expect(step).toMatchObject({ release: '16.0', module: 'operations' });
            expect(step.owedSources).toEqual([]);
            expect(UPLIFT_STEPS.map((s) => s.id)).toContain(step.id);
        }
        expect(releaseNoticeTagReach('operations')).toEqual({ kind: 'module', moduleKey: 'operations' });
    });

    it('the place is real: the link is the Operations view, gated on the notices\' audiences', () => {
        const item = itemForView(OPERATIONS_LINK);
        expect(item).not.toBeNull();
        const ctx = (perms: string[]) => ({ hasPermission: (p: string) => perms.includes(p), isClient: false, features: {}, governmentsEnabled: false });
        expect(item?.gate(ctx(['operations:view']))).toBe(true);
        expect(item?.gate(ctx([]))).toBe(false);
    });
});
