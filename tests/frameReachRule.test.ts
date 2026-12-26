// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The picture's REACH RULE (lib/db/support/frames.ts reachCovers, triagerFrameRule)
// =============================================================================
// The REAL filing, readers and escalation over the support fake. The filing records the reporter's reach when it claims the
// picture (their resolved permissions as the dispatcher hands them; their clearance and limiting markers read from the
// database, never the payload). A triager is shown it, offered to send it, and can send it only when the screen rule passes
// (tests/frameScreenGate.test.ts) AND they hold every permission (an implying one passes), at least the clearance and every
// marker the reporter held. A picture with no recorded reach is withheld from every triager; the reporter always sees their
// own.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/supportDb')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/supportDb')).commonOverrides(),
}));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/supportDb')).noticeMocks());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/supportDb')).holderMocks());

const { resetSupportWorld, seedUser, seedObject, world, reports, ORG } = await import('./fixtures/supportDb');
const { readSupportReport } = await import('../lib/db/support/detail');
const { readTriageLanes } = await import('../lib/db/support/queue');
const { fileSupportReport } = await import('../lib/db/support/file');
const { supportActions } = await import('../api/actions/support');
const { FRAME_WORDS } = await import('../lib/support/frames');

type Viewer = { id: number; roleId: number; permissions: string[] };

// The screen is Places (logistics-places, org:places:view; uniform in lib/support/screenReach.ts), which every triager below
// opens: the reach rule alone decides. (Comms and Dispatch draw the comms board, which is relational, so their pictures are the
// reporter's alone.)
const FULL = ['support:triage', 'org:places:view', 'academy:view'];
const REPORTER: Viewer = { id: 11, roleId: 2, permissions: FULL };
const REACH = { permissions: [...FULL].sort(), clearance: 2, markers: [7] };
const EQUAL: Viewer = { id: 31, roleId: 2, permissions: FULL };
const MISSING_PERMISSION: Viewer = { id: 32, roleId: 2, permissions: ['support:triage', 'org:places:view'] };
const LOWER_CLEARANCE: Viewer = { id: 33, roleId: 2, permissions: FULL };
const MISSING_MARKER: Viewer = { id: 34, roleId: 2, permissions: FULL };
/** academy:manage implies academy:view (lib/permissionImplications.ts); a higher clearance and a marker more. */
const IMPLYING: Viewer = { id: 35, roleId: 2, permissions: ['support:triage', 'org:places:view', 'academy:manage'] };
const NO_CLEARANCE: Viewer = { id: 36, roleId: 2, permissions: FULL };

const SECRET = { level: 2, name: 'Secret' };
let n = 0;
function seedReport(over: Record<string, unknown> = {}): string {
    n += 1;
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const key = seedObject(`org/${ORG}/support/${REPORTER.id}-c${String(n).padStart(7, '0')}-0000-4000-8000-000000000000.webp`);
    const at = new Date().toISOString();
    world.tables.support_reports.push({
        id, organization_id: ORG, kind: 'bug', reporter_id: REPORTER.id, portal_user_id: null, screen: 'logistics-places', words: 'Refuse is greyed out',
        what_instead: null, blocking: false, envelope: { struck: [] }, frame_path: key, frame_bytes: 100_000, frame_sent: false, frame_deleted_at: null,
        frame_reach: REACH, lane: 'app', state: 'with_org', state_words: null, credit_ok: false, fingerprint: 'bug:0000000000000001', witness_count: 1,
        merged_into: null, thread_id: null, origin: 'org', escalated_at: null, escalated_by: null, question: null, answer: null,
        answered_at: null, valve_offered_at: null, billing_kind: null, billing_invoices: [], checklist: null, last_moved_at: at, closed_at: null,
        created_at: at, ...over,
    });
    return id;
}
const row = (id: string) => world.tables.support_reports.find((r) => r.id === id) as Record<string, unknown>;

beforeEach(() => {
    resetSupportWorld();
    n = 0;
    seedUser({ id: REPORTER.id, clearance: SECRET, markers: [7] });
    seedUser({ id: EQUAL.id, clearance: SECRET, markers: [7] });
    seedUser({ id: MISSING_PERMISSION.id, clearance: SECRET, markers: [7] });
    seedUser({ id: LOWER_CLEARANCE.id, clearance: { level: 1, name: 'Restricted' }, markers: [7] });
    seedUser({ id: MISSING_MARKER.id, clearance: SECRET, markers: [] });
    seedUser({ id: IMPLYING.id, clearance: { level: 3, name: 'Top' }, markers: [7, 9] });
    seedUser({ id: NO_CLEARANCE.id });
});

/** The three places the rule decides for a triager, each answering "shown" for one picture. */
const SURFACES: ReadonlyArray<readonly [string, (viewer: Viewer, id: string) => Promise<boolean>]> = [
    ['support_report (the picture)', async (viewer, id) => {
        const frame = (await readSupportReport(ORG, viewer, id))?.frame;
        if (frame?.state === 'shown') return true;
        if (viewer.id !== REPORTER.id) expect(frame).toEqual({ state: 'withheld', words: FRAME_WORDS.reach });
        return false;
    }],
    ["the lanes' hasFrame (Send the picture too)", async (viewer, id) => {
        const rows = (await readTriageLanes(ORG, { lane: 'app', after: null }, viewer)).supportTriage.app?.rows ?? [];
        const r = rows.find((x) => x.id === id);
        expect(r).toBeDefined();
        return r?.hasFrame === true;
    }],
];

describe.each(SURFACES)('%s', (_name, shown) => {
    it('is withheld from a triager missing one of the reporter\'s permissions', async () => {
        expect(await shown(MISSING_PERMISSION, seedReport())).toBe(false);
    });
    it('is withheld from a triager below the reporter\'s clearance', async () => {
        expect(await shown(LOWER_CLEARANCE, seedReport())).toBe(false);
    });
    it('is withheld from a triager missing one of the reporter\'s limiting markers', async () => {
        expect(await shown(MISSING_MARKER, seedReport())).toBe(false);
    });
    it('is withheld from every triager when no reach was recorded: fail closed', async () => {
        expect(await shown(EQUAL, seedReport({ frame_reach: null }))).toBe(false);
        expect(await shown(IMPLYING, seedReport({ frame_reach: null }))).toBe(false);
    });
    it('is withheld when the recorded reach does not fit its shape (a negative clearance, a marker that is not an id)', async () => {
        expect(await shown(IMPLYING, seedReport({ frame_reach: { ...REACH, clearance: -1 } }))).toBe(false);
        expect(await shown(IMPLYING, seedReport({ frame_reach: { ...REACH, markers: ['7'] } }))).toBe(false);
    });
    it('passes a triager holding an implying permission, a higher clearance and more markers', async () => {
        expect(await shown(IMPLYING, seedReport())).toBe(true);
    });
    it('passes a triager holding exactly what the reporter held', async () => {
        expect(await shown(EQUAL, seedReport())).toBe(true);
    });
    it('passes the reporter themself, their reach unchanged', async () => {
        expect(await shown(REPORTER, seedReport())).toBe(true);
    });
    it('judges a reporter who left by the recorded reach, unchanged', async () => {
        expect(await shown(EQUAL, seedReport({ reporter_id: null }))).toBe(true);
        expect(await shown(LOWER_CLEARANCE, seedReport({ reporter_id: null }))).toBe(false);
    });
    it('no clearance on both sides is equal', async () => {
        expect(await shown(NO_CLEARANCE, seedReport({ frame_reach: { ...REACH, clearance: 0, markers: [] } }))).toBe(true);
    });
    it('a retired permission the reporter\'s role still holds asks nothing (it gates nothing; Repair never gives it to Admin)', async () => {
        expect(await shown(EQUAL, seedReport({ frame_reach: { ...REACH, permissions: [...REACH.permissions, 'warrant:view'] } }))).toBe(true);
    });
});

describe('the reporter', () => {
    it('always sees their own, a reach or none, whatever they hold now', async () => {
        for (const reach of [REACH, null]) {
            const id = seedReport({ frame_reach: reach });
            expect((await readSupportReport(ORG, { id: REPORTER.id, roleId: 2, permissions: [] }, id))?.frame).toEqual({ state: 'shown', url: expect.any(String) });
        }
    });
});

describe('the triager\'s clearance and markers are read live on the server', () => {
    it('a triager whose markers cannot be read is not shown it, and the words say it could not load, never "only the reporter"', async () => {
        const id = seedReport();
        world.faults['user_limiting_markers:select'] = { code: 'XX000', message: 'down' };
        expect((await readSupportReport(ORG, EQUAL, id))?.frame).toEqual({ state: 'unavailable', words: FRAME_WORDS.unavailable });
        expect(world.signed).toEqual([]);
    });
    it('a marker taken off the triager since is withheld at once', async () => {
        const id = seedReport();
        expect((await readSupportReport(ORG, EQUAL, id))?.frame?.state).toBe('shown');
        world.tables.user_limiting_markers = world.tables.user_limiting_markers.filter((m) => m.user_id !== EQUAL.id);
        expect((await readSupportReport(ORG, EQUAL, id))?.frame).toEqual({ state: 'withheld', words: FRAME_WORDS.reach });
    });
    it('the screen rule still answers first, in its own words: the reach is never read for a screen the triager cannot open', async () => {
        const id = seedReport();
        const before = world.calls.length;
        const frame = (await readSupportReport(ORG, { id: EQUAL.id, roleId: 2, permissions: ['support:triage', 'academy:view'] }, id))?.frame;
        expect(frame).toEqual({ state: 'withheld', words: FRAME_WORDS.withheld });
        expect(world.calls.slice(before).some((c) => c.table === 'user_limiting_markers')).toBe(false);
    });
});

// ── The snapshot: what the filing records, and what it never takes from the payload ──
const envelope = { screen: { view: 'logistics-places', record: null }, build: { version: '16.0.0', deploy: 'd4a91f2' }, clicks: [], console: [], struck: [] };
const keyFor = (k: number) => seedObject(`org/${ORG}/support/${REPORTER.id}-d${String(k).padStart(7, '0')}-0000-4000-8000-000000000000.webp`);

describe('the snapshot (support:file_report claims the picture)', () => {
    it('records the reporter\'s resolved permissions as handed, and their clearance and markers from the database', async () => {
        world.tables.user_limiting_markers.push({ user_id: REPORTER.id, marker_id: 3 });
        const handed = ['org:places:view', 'support:triage', 'academy:view', 'org:places:view', 'gov:office:grant'];
        const r = await fileSupportReport(ORG, { id: REPORTER.id, roleId: 2, permissions: handed }, 'bug', { words: 'It froze', envelope, frameKey: keyFor(1) });
        expect(r.frameWords).toBeUndefined();
        expect(reports()[0].frame_reach).toEqual({ permissions: ['academy:view', 'gov:office:grant', 'org:places:view', 'support:triage'], clearance: 2, markers: [3, 7] });
    });

    it('a frameReach or frame_reach in the payload is ignored: the handler records the server\'s reach', async () => {
        const forged = { permissions: [], clearance: 0, markers: [] };
        await supportActions['support:file_report']({
            organizationId: ORG, user: REPORTER, words: 'It froze', envelope, frameKey: keyFor(2), frameReach: forged, frame_reach: forged,
        } as Parameters<(typeof supportActions)['support:file_report']>[0]);
        expect(reports()[0].frame_reach).toEqual(REACH);
        // And with no picture, no reach at all, whatever the payload says.
        await supportActions['support:file_report']({
            organizationId: ORG, user: REPORTER, words: 'Something else broke', envelope, frameReach: forged, frame_reach: forged,
        } as Parameters<(typeof supportActions)['support:file_report']>[0]);
        expect(reports()[1].frame_path ?? null).toBeNull();
        expect(reports()[1].frame_reach ?? null).toBeNull();
    });


    it('a reach that cannot be read whole files the report WITHOUT the picture, in words (never a smaller reach)', async () => {
        world.faults['user_limiting_markers:select'] = { code: 'XX000', message: 'down' };
        const r = await fileSupportReport(ORG, REPORTER, 'bug', { words: 'It froze', envelope, frameKey: keyFor(3) });
        expect(r.frameWords).toBe(FRAME_WORDS.unchecked);
        expect(reports()).toHaveLength(1);
        expect(reports()[0].frame_path ?? null).toBeNull();
        expect(reports()[0].frame_reach ?? null).toBeNull();
    });

    it('the reach it records is what the rule then reads: an equal triager is shown it, a lower one is not', async () => {
        await fileSupportReport(ORG, REPORTER, 'bug', { words: 'It froze', envelope, frameKey: keyFor(4) });
        const id = reports()[0].id as string;
        expect((await readSupportReport(ORG, EQUAL, id))?.frame?.state).toBe('shown');
        expect((await readSupportReport(ORG, LOWER_CLEARANCE, id))?.frame).toEqual({ state: 'withheld', words: FRAME_WORDS.reach });
    });
});
