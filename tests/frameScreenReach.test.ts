// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// THE SCREEN'S REACH CLASS (lib/support/screenReach.ts SCREEN_REACH; lib/db/support/frames.ts triagerFrameRule, its
// third layer)
// =============================================================================
// The reach rule compares permissions, clearance and markers, but some content reaches a member by a RELATION to a record. An
// operation's owner (operations:create, not manage) and its deputies read its commander's notes (lib/operations/projection.ts
// projectOperationForViewer); a restricted unit's members and lead read its feed, hulls, operations and availability, and the
// lead (or a member holding unit:manage:own) what it owes (lib/db/unitPage.ts). A triager whose reach equals the reporter's but
// who has no relation was shown, offered and sent those pictures. The REAL detail, lanes and escalation over the support fake: a
// picture of a uniform screen still reaches an equal triager; a relational screen only a holder of its full-view permission; a
// reporter-only screen nobody but its reporter. Withheld in the reach rule's words. A triager whose clearance or markers could
// not be read is told the picture could not load, never "only the reporter".

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/supportDb')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/supportDb')).commonOverrides(),
}));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/supportDb')).noticeMocks());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/supportDb')).holderMocks());

const { resetSupportWorld, seedUser, seedObject, world, ORG } = await import('./fixtures/supportDb');
const { readSupportReport } = await import('../lib/db/support/detail');
const { readTriageLanes } = await import('../lib/db/support/queue');
const { projectOperationForViewer, operationViewerFlags } = await import('../lib/operations/projection');
const { viewerCanSeeOperation } = await import('../lib/opVisibility');
const { FRAME_WORDS } = await import('../lib/support/frames');
const { SCREEN_REACH, screenReachOf } = await import('../lib/support/screenReach');
const { screenReachAdmits } = await import('../lib/db/support/frames');

type Viewer = { id: number; roleId: number; permissions: string[] };

let n = 0;
/** A picture `reporter` filed on `screen`, its reach what snapshotReach records for them (no clearance, no markers here). */
function framed(screen: string, reporter: Viewer): string {
    n += 1;
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const key = seedObject(`org/${ORG}/support/${reporter.id}-e${String(n).padStart(7, '0')}-0000-4000-8000-000000000000.webp`);
    const at = new Date().toISOString();
    world.tables.support_reports.push({
        id, organization_id: ORG, kind: 'bug', reporter_id: reporter.id, portal_user_id: null, screen, words: 'The box overflows',
        what_instead: null, blocking: false, envelope: { struck: [] }, frame_path: key, frame_bytes: 100_000, frame_sent: false, frame_deleted_at: null,
        frame_reach: { permissions: [...reporter.permissions].sort(), clearance: 0, markers: [] },
        lane: 'app', state: 'with_org', state_words: null, credit_ok: false, fingerprint: 'bug:0000000000000001', witness_count: 1,
        merged_into: null, thread_id: null, origin: 'org', escalated_at: null, escalated_by: null, question: null, answer: null,
        answered_at: null, valve_offered_at: null, billing_kind: null, billing_invoices: [], checklist: null, last_moved_at: at, closed_at: null,
        created_at: at,
    });
    return id;
}
const row = (id: string) => world.tables.support_reports.find((r) => r.id === id) as Record<string, unknown>;

/** The three places the one rule decides for a triager, each answering whether one picture is shown (a fresh picture each). */
const SURFACES: ReadonlyArray<readonly [string, (viewer: Viewer, id: string) => Promise<boolean>]> = [
    ['support_report (the picture)', async (viewer, id) => {
        const frame = (await readSupportReport(ORG, viewer, id))?.frame;
        if (frame?.state === 'shown') return true;
        expect(frame).toEqual({ state: 'withheld', words: FRAME_WORDS.reach });
        return false;
    }],
    ["the lanes' hasFrame (Send the picture too)", async (viewer, id) => {
        const r = (await readTriageLanes(ORG, { lane: 'app', after: null }, viewer)).supportTriage.app?.rows.find((x) => x.id === id);
        expect(r).toBeDefined();
        return r?.hasFrame === true;
    }],
];

// ── An operation's page, by its owner (operations:create, not manage): the commander's notes are theirs by the relation ──
const OP_PERMS = ['operations:view', 'operations:create', 'user:manage:self'];
const OWNER: Viewer = { id: 11, roleId: 2, permissions: OP_PERMS };
const OP_EQUAL: Viewer = { id: 40, roleId: 2, permissions: ['support:triage', ...OP_PERMS] };
/** operations:manage makes one staff on every operation OF THIS ORG, never on a joint one another org hosts (the class's evidence). */
const OP_MANAGER: Viewer = { id: 41, roleId: 2, permissions: ['support:triage', ...OP_PERMS, 'operations:manage'] };

// ── A restricted unit's page, by one of its members (user:view:roster, a Member default) ──
const UNIT_PERMS = ['user:view:roster', 'user:toggle_duty', 'user:manage:self'];
const UNIT_MEMBER: Viewer = { id: 12, roleId: 2, permissions: UNIT_PERMS };
const UNIT_EQUAL: Viewer = { id: 42, roleId: 2, permissions: ['support:triage', ...UNIT_PERMS] };
/** units:view_all reads a restricted unit whole but not what it owes (admin:config:units or the lead): no one permission does. */
const UNIT_OVERSEER: Viewer = { id: 43, roleId: 2, permissions: ['support:triage', ...UNIT_PERMS, 'units:view_all'] };

// ── A relational screen with a full-view permission: Alliances (a partner withheld by Intelligence's reader, whose own leg is
//    what the viewer authored; intel:manage bypasses every leg) ──
const ALLY_PERMS = ['alliance:view', 'intel:view', 'user:manage:self'];
const DIPLOMAT: Viewer = { id: 14, roleId: 2, permissions: ALLY_PERMS };
const ALLY_EQUAL: Viewer = { id: 45, roleId: 2, permissions: ['support:triage', ...ALLY_PERMS] };
const ALLY_FULL: Viewer = { id: 46, roleId: 2, permissions: ['support:triage', ...ALLY_PERMS, 'intel:manage'] };

// ── Verify5: Warehouse's withdrawals name an allied asker only when Intelligence's reader does not withhold its org, whose own
//    leg is what the viewer authored (lib/db/warehouse.ts withholdAskers); intel:manage bypasses every leg, as on Alliances ──
const WH_PERMS = ['warehouse:view', 'warehouse:request', 'intel:view', 'user:manage:self'];
const STOREKEEPER: Viewer = { id: 15, roleId: 2, permissions: WH_PERMS };
const WH_EQUAL: Viewer = { id: 47, roleId: 2, permissions: ['support:triage', ...WH_PERMS] };
const WH_FULL: Viewer = { id: 48, roleId: 2, permissions: ['support:triage', ...WH_PERMS, 'intel:manage'] };

// ── Verify5: a live EAM's delivery panel names an operation net to its OWNER whatever its clearance (lib/db/eam.ts roomLabels,
//    lib/opVisibility.ts:70); operations:manage sees every operation of this org, the only ones roomLabels reads ──
const EAM_PERMS = ['admin:broadcast:eam', 'comms:manage', 'operations:create', 'user:manage:self'];
const SENDER: Viewer = { id: 16, roleId: 2, permissions: EAM_PERMS };
const EAM_EQUAL: Viewer = { id: 49, roleId: 2, permissions: ['support:triage', ...EAM_PERMS] };
const EAM_FULL: Viewer = { id: 50, roleId: 2, permissions: ['support:triage', ...EAM_PERMS, 'operations:manage'] };

// ── Comms draws the comms board for a comms manager without Dispatch, its operation nets by the owner's relation whatever the
// clearance, and a PIN operation's by its roster (lib/db/commsHear.ts, lib/opVisibility.ts) ──
const COMMS_PERMS = ['comms:manage', 'operations:view', 'operations:create', 'user:manage:self'];
const COMMS_MANAGER: Viewer = { id: 17, roleId: 2, permissions: COMMS_PERMS };
const COMMS_EQUAL: Viewer = { id: 51, roleId: 2, permissions: ['support:triage', ...COMMS_PERMS] };
const COMMS_FULL: Viewer = { id: 52, roleId: 2, permissions: ['support:triage', ...COMMS_PERMS, 'operations:manage', 'request:dispatch'] };

// ── A uniform screen, the control: Intelligence is a classified view (its content area is shapes), so the reach rule suffices ──
const INTEL_PERMS = ['intel:view', 'user:manage:self'];
const ANALYST: Viewer = { id: 13, roleId: 2, permissions: INTEL_PERMS };
const INTEL_EQUAL: Viewer = { id: 44, roleId: 2, permissions: ['support:triage', ...INTEL_PERMS] };

beforeEach(() => {
    resetSupportWorld();
    n = 0;
    world.features = { operations: { enabled: true }, intel: { enabled: true }, alliances: { enabled: true }, warehouse: { enabled: true } };
    for (const u of [OWNER, OP_EQUAL, OP_MANAGER, UNIT_MEMBER, UNIT_EQUAL, UNIT_OVERSEER, DIPLOMAT, ALLY_EQUAL, ALLY_FULL, STOREKEEPER, WH_EQUAL, WH_FULL, SENDER, EAM_EQUAL, EAM_FULL, COMMS_MANAGER, COMMS_EQUAL, COMMS_FULL, ANALYST, INTEL_EQUAL]) seedUser({ id: u.id, roleId: u.roleId });
});

describe('the classes the fix rests on', () => {
    it("the operations board is reporter-only; an operation's page, a unit's, a wiki page and a hull's record follow the recorded relation; Intelligence is uniform", () => {
        expect(SCREEN_REACH['operation-detail']).toEqual({ relation: 'operation' });
        expect(SCREEN_REACH.operations).toBe('reporterOnly');
        expect(SCREEN_REACH['unit-detail']).toEqual({ relation: 'unit' });
        expect(SCREEN_REACH.wiki).toEqual({ relation: 'wiki' });
        expect(SCREEN_REACH.fleet).toEqual({ relation: 'hull' });
        expect(SCREEN_REACH.intel).toBe('uniform');
        expect(SCREEN_REACH.alliances).toEqual({ fullView: 'intel:manage' });
        expect(SCREEN_REACH['warehouse-withdrawals']).toEqual({ fullView: 'intel:manage' });
        expect(SCREEN_REACH.broadcasts).toEqual({ fullView: 'operations:manage' });
        // Stock draws only the asks' quantities, and a withheld ask is relabelled, never dropped: the same for every viewer.
        expect(SCREEN_REACH.warehouse).toBe('uniform');
    });
    it('marketplace-listing, the old address, is reporter-only: DashboardApp draws Home under it', () => {
        expect(SCREEN_REACH['marketplace-listing']).toBe('reporterOnly');
        expect(screenReachOf('marketplace-listing')).toBe('reporterOnly');
        expect(screenReachOf('marketplace-listing')).toBe(screenReachOf('dashboard'));
    });
    it('a full-view permission is read through the implication ladder; uniform passes; reporter-only never', () => {
        expect(screenReachAdmits({ fullView: 'academy:view' }, { id: 1, permissions: ['academy:manage'] })).toBe(true);
        expect(screenReachAdmits({ fullView: 'academy:manage' }, { id: 1, permissions: ['academy:view'] })).toBe(false);
        expect(screenReachAdmits('uniform', { id: 1, permissions: [] })).toBe(true);
        expect(screenReachAdmits('reporterOnly', { id: 1, permissions: ['admin:access', 'operations:manage', 'units:view_all'] })).toBe(false);
    });
    it('control: the owner reads the commander\'s notes, an equal triager is sent none (the relation the class answers for)', () => {
        const op = {
            id: 'op-1', name: 'Fuel run', status: 'Scheduled', type: 'Logistics', organizationId: ORG, ownerId: OWNER.id,
            isSpecial: false, clearanceLevel: 0, limitingMarkers: [], commanderNotes: 'Defector meets us at bay 3', joinCode: null,
        } as never;
        const as = (v: Viewer) => {
            const reader = { id: v.id, organizationId: ORG, permissions: v.permissions };
            return projectOperationForViewer(op, reader, operationViewerFlags(op, reader, { onRoster: false, liveRunGrant: false })) as { commanderNotes?: string };
        };
        expect(as(OWNER).commanderNotes).toBe('Defector meets us at bay 3');
        expect(as(OP_EQUAL).commanderNotes).toBeUndefined();
    });
    it('Comms, which draws the comms board for a comms manager without Dispatch, is reporter-only as Dispatch is', () => {
        expect(SCREEN_REACH.dispatch).toBe('reporterOnly');
        expect(SCREEN_REACH['radio-control']).toBe('reporterOnly');
        expect(screenReachAdmits(screenReachOf('radio-control'), { id: COMMS_FULL.id, permissions: COMMS_FULL.permissions })).toBe(false);
    });
    it('control: the board\'s operation net rides the owner\'s relation, whatever the clearance (the relation the class answers for)', () => {
        const op = { ownerId: COMMS_MANAGER.id, organizationId: ORG, clearanceLevel: 5, limitingMarkers: [] } as never;
        const as = (v: Viewer) => ({ id: v.id, organizationId: ORG, permissions: v.permissions, clearanceLevel: { level: 0 }, limitingMarkers: [] }) as never;
        expect(viewerCanSeeOperation(op, as(COMMS_MANAGER))).toBe(true);
        expect(viewerCanSeeOperation(op, as(COMMS_EQUAL))).toBe(false);
    });
});

describe.each(SURFACES)('%s', (_name, shown) => {
    it('an operation-detail picture by its owner is withheld from a triager of equal reach', async () => {
        expect(await shown(OP_EQUAL, framed('operation-detail', OWNER))).toBe(false);
    });
    it('and from one holding operations:manage too: it never makes one staff on a joint operation another org hosts', async () => {
        expect(await shown(OP_MANAGER, framed('operation-detail', OWNER))).toBe(false);
        expect(await shown(OP_MANAGER, framed('operations', OWNER))).toBe(false);
    });
    it('a restricted unit\'s page by one of its members is withheld from a triager of equal reach outside the unit', async () => {
        expect(await shown(UNIT_EQUAL, framed('unit-detail', UNIT_MEMBER))).toBe(false);
    });
    it('and from a units:view_all holder: what the unit owes is the lead\'s, not theirs', async () => {
        expect(await shown(UNIT_OVERSEER, framed('unit-detail', UNIT_MEMBER))).toBe(false);
    });
    it('a relational screen\'s picture is withheld from a triager of equal reach without its full-view permission', async () => {
        expect(await shown(ALLY_EQUAL, framed('alliances', DIPLOMAT))).toBe(false);
    });
    it('and shown to one holding it', async () => {
        expect(await shown(ALLY_FULL, framed('alliances', DIPLOMAT))).toBe(true);
    });
    it('a withdrawals picture (an allied asker named through the reporter\'s own filing) is withheld from an equal triager, shown with intel:manage', async () => {
        expect(await shown(WH_EQUAL, framed('warehouse-withdrawals', STOREKEEPER))).toBe(false);
        expect(await shown(WH_FULL, framed('warehouse-withdrawals', STOREKEEPER))).toBe(true);
    });
    it('a Broadcasts picture (an owned operation\'s net named on the delivery panel) is withheld from an equal triager, shown with operations:manage', async () => {
        expect(await shown(EAM_EQUAL, framed('broadcasts', SENDER))).toBe(false);
        expect(await shown(EAM_FULL, framed('broadcasts', SENDER))).toBe(true);
    });
    it('a Comms picture by a comms manager without Dispatch (the board, an owned operation\'s net on it) is withheld from an equal triager, and from one holding operations:manage and Dispatch too', async () => {
        expect(await shown(COMMS_EQUAL, framed('radio-control', COMMS_MANAGER))).toBe(false);
        expect(await shown(COMMS_FULL, framed('radio-control', COMMS_MANAGER))).toBe(false);
        expect(await shown(COMMS_FULL, framed('dispatch', COMMS_MANAGER))).toBe(false);
    });
    it('control: Warehouse\'s Stock stays uniform: its picture reaches an equal triager', async () => {
        expect(await shown(WH_EQUAL, framed('warehouse', STOREKEEPER))).toBe(true);
    });
    it('control: a uniform screen\'s picture still reaches a triager of equal reach', async () => {
        expect(await shown(INTEL_EQUAL, framed('intel', ANALYST))).toBe(true);
    });
});

describe('a triager whose clearance or markers could not be read', () => {
    it('reads the picture as unavailable, in the words for a picture that cannot be shown now, and nothing is signed', async () => {
        const id = framed('intel', ANALYST);
        world.faults['user_limiting_markers:select'] = { code: 'XX000', message: 'down' };
        expect((await readSupportReport(ORG, INTEL_EQUAL, id))?.frame).toEqual({ state: 'unavailable', words: FRAME_WORDS.unavailable });
        expect(world.signed).toEqual([]);
    });
    it('a failed clearance read too', async () => {
        world.tables.users = world.tables.users.filter((u) => u.id !== INTEL_EQUAL.id);
        seedUser({ id: INTEL_EQUAL.id, roleId: INTEL_EQUAL.roleId, clearance: { level: 1, name: 'Restricted' } });
        const id = framed('intel', ANALYST);
        world.faults['security_clearances:select'] = { code: 'XX000', message: 'down' };
        expect((await readSupportReport(ORG, INTEL_EQUAL, id))?.frame).toEqual({ state: 'unavailable', words: FRAME_WORDS.unavailable });
        expect(world.signed).toEqual([]);
    });
    it('still fails closed: no picture on the lanes', async () => {
        const lane = framed('intel', ANALYST);
        world.faults['user_limiting_markers:select'] = { code: 'XX000', message: 'down' };
        const r = (await readTriageLanes(ORG, { lane: 'app', after: null }, INTEL_EQUAL)).supportTriage.app?.rows.find((x) => x.id === lane);
        expect(r?.hasFrame).toBe(false);
    });
    it('a picture the class alone withholds says so as a fact, the read never asked', async () => {
        const id = framed('operation-detail', OWNER);
        world.faults['user_limiting_markers:select'] = { code: 'XX000', message: 'down' };
        expect((await readSupportReport(ORG, OP_EQUAL, id))?.frame).toEqual({ state: 'withheld', words: FRAME_WORDS.reach });
    });
});
