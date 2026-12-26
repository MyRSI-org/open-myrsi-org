import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The board's admission verdict (16.0.6 perf, the Supabase volume plan item 5, the verdict half): operation:board_admit runs at
// every board door and again every 30 s for every board stream (lib/live/recheck.ts), and it read getOperationById in full
// (OPS_SELECT with up to 500 log lines and their authors, then the texts, the seat counts, the viewer's answer, the series
// drafts and the guest projection's people, labels, certificates and books preset) to ask one thing: null, the stub, or the
// record. operationBoardVerdict asks it of the same head (readOperationHead: the row, the org link, the viewer's flags and
// projection) on the list select with no log, and of the reader rule alone (operationReaderKeeps: projectOperationForReader's
// null). Read fresh on every ask: never cached, never a loader's result carried across the gate (both declined).
//
// For every viewer here the verdict is what getOperationById's answer says (null 'none', the stub 'stub', else 'full').
//
// The verdict's own statements against getOperationById's, before and after, 17 to 2 for the host's staff, 22 to 2 for a
// host member, 14 to 3 for an accepted ally's member (the org boundary and the dispatcher's gates are the action's,
// unchanged).
//
// Mutation-proved: operationBoardVerdict without the reader rule (the ally's Client, the ally whose Client cannot be placed and
// the closed joint operation read 'full'); the verdict on OPS_SELECT (the select case).
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => {
    const w = await import('./fixtures/opGuestWorld');
    return { supabase: w.world.supabase, handleSupabaseError: w.handleSupabaseError };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, generation: () => 0, setIfCurrent: () => false, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));
vi.mock('../lib/db/permissionHolders', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async () => true,
}));

const { world, resetOpGuestWorld, liveAlliance, HOST, ALLY, OP, U, ROLE, VIEWER } = await import('./fixtures/opGuestWorld');
const { getOperationById, operationBoardVerdict } = await import('../lib/db/ops');
const { isOperationStub } = await import('../lib/operations/projection');
import type { User } from '../types';
import { LIVE_RECHECK_OMITS } from '../lib/sessionUser';
import { sessionTripwire, trippedReads } from './helpers/sessionTripwire';

const OTHER = 'c0000000-0000-4000-8000-00000000000c';
const MISSING = 'd0000000-0000-4000-8000-0000000000ff';
const HOST_MEMBER = 503;

type Viewer = Record<string, unknown> & { id: number; organizationId: string };
const as = (v: Viewer): User => v as unknown as User;
const hostMember: Viewer = { id: HOST_MEMBER, organizationId: HOST, roleId: ROLE.hostMember, permissions: ['operations:view'], name: 'Hal Host' };
const outsider: Viewer = { id: 700, organizationId: OTHER, roleId: 301, permissions: ['operations:view', 'operations:manage'], name: 'Otto Other' };
const op = () => world.rows.operations[0];

/** What getOperationById's answer says of access, as the board door read it before. */
const answerOf = (read: unknown): 'full' | 'stub' | 'none' => (!read ? 'none' : isOperationStub(read) ? 'stub' : 'full');

beforeEach(() => {
    resetOpGuestWorld();
    world.rows.users.push({ id: HOST_MEMBER, organization_id: HOST, name: 'Hal Host', role_id: ROLE.hostMember, deleted_at: null, avatar_url: null });
    world.rows.users.push({ id: 700, organization_id: OTHER, name: 'Otto Other', role_id: 301, deleted_at: null, avatar_url: null });
});

const CASES: Array<{ name: string; viewer: Viewer; operationId?: string; arrange?: () => void; expected: 'full' | 'stub' | 'none' }> = [
    { name: 'the host\'s staff', viewer: VIEWER.hostStaff as unknown as Viewer, expected: 'full' },
    { name: 'a host member off the roster of an open operation', viewer: hostMember, expected: 'full' },
    { name: 'a host member off the roster of a PIN operation (the stub)', viewer: hostMember, arrange: () => { op().is_special = true; }, expected: 'stub' },
    { name: 'the host\'s staff on a PIN operation', viewer: VIEWER.hostStaff as unknown as Viewer, arrange: () => { op().is_special = true; }, expected: 'full' },
    { name: 'a host member off the roster of a draft (hidden)', viewer: hostMember, arrange: () => { op().status = 'Planning'; }, expected: 'none' },
    { name: 'a host member below the operation\'s clearance (hidden)', viewer: hostMember, arrange: () => { op().clearance_level = 3; }, expected: 'none' },
    {
        name: 'a host member without the operation\'s marker (hidden)', viewer: hostMember,
        arrange: () => { op().limiting_markers = [{ marker: { id: 7, name: 'BLACK', code: 'BLK', description: null, sync_restricted: false } }]; },
        expected: 'none',
    },
    {
        name: 'a host member holding the operation\'s marker', viewer: { ...hostMember, limitingMarkers: [{ id: 7, name: 'BLACK', code: 'BLK' }] },
        arrange: () => { op().limiting_markers = [{ marker: { id: 7, name: 'BLACK', code: 'BLK', description: null, sync_restricted: false } }]; },
        expected: 'full',
    },
    { name: 'an accepted ally\'s member', viewer: VIEWER.allyMember as unknown as Viewer, expected: 'full' },
    { name: 'the accepted ally\'s Client (D-755)', viewer: VIEWER.allyClient as unknown as Viewer, expected: 'none' },
    {
        name: 'an ally whose Client role cannot be placed (fail closed)', viewer: VIEWER.allyMember as unknown as Viewer,
        arrange: () => { world.rows.roles = world.rows.roles.filter((r) => r.organization_id !== ALLY); }, expected: 'none',
    },
    {
        name: 'a pending invitee (not accepted)', viewer: VIEWER.allyMember as unknown as Viewer,
        arrange: () => { world.rows.operation_allied_orgs[0].accepted = false; }, expected: 'none',
    },
    { name: 'another org with no link, its manager', viewer: outsider, expected: 'none' },
    {
        name: 'a closed joint operation past its debrief lock, to the ally', viewer: VIEWER.allyMember as unknown as Viewer,
        arrange: () => { liveAlliance(); op().status = 'Concluded'; op().debrief_locks_at = '2026-01-01T00:00:00.000Z'; }, expected: 'none',
    },
    {
        name: 'a closed joint operation inside its debrief window, the alliance live, to the ally', viewer: VIEWER.allyMember as unknown as Viewer,
        arrange: () => { liveAlliance(); op().status = 'Concluded'; op().debrief_locks_at = '2099-01-01T00:00:00.000Z'; }, expected: 'full',
    },
    {
        name: 'the same closed joint operation to the host', viewer: VIEWER.hostStaff as unknown as Viewer,
        arrange: () => { op().status = 'Concluded'; op().debrief_locks_at = '2026-01-01T00:00:00.000Z'; }, expected: 'full',
    },
    { name: 'no such operation (the ONE 404)', viewer: VIEWER.hostStaff as unknown as Viewer, operationId: MISSING, expected: 'none' },
];

describe('operationBoardVerdict is getOperationById\'s access decision, for every viewer', () => {
    for (const c of CASES) {
        it(`${c.name}: ${c.expected}`, async () => {
            c.arrange?.();
            const id = c.operationId ?? OP;
            const verdict = await operationBoardVerdict(id, as(c.viewer));
            const read = answerOf(await getOperationById(id, as(c.viewer)));
            expect(verdict).toBe(read);
            expect(verdict).toBe(c.expected);
        });
    }

    // The board pass runs this verdict on the member re-judging read (lib/sessionUser.ts LIVE_RECHECK_OMITS). Every viewer here,
    // armed as re-judging hands them (a read of a field it leaves out throws), gets the same verdict and reads none of them.
    for (const c of CASES) {
        it(`${c.name}, as re-judging reads the viewer: ${c.expected}, no field it leaves out read`, async () => {
            c.arrange?.();
            trippedReads.length = 0;
            const armed = sessionTripwire({ ...c.viewer }, LIVE_RECHECK_OMITS);
            expect(await operationBoardVerdict(c.operationId ?? OP, as(armed))).toBe(c.expected);
            expect(trippedReads).toEqual([]);
        });
    }

    it('no viewer, or one with no org: none, as getOperationById answers null', async () => {
        expect(await operationBoardVerdict(OP, null)).toBe('none');
        expect(await getOperationById(OP, null)).toBeNull();
        const orgless = as({ ...hostMember, organizationId: '' });
        expect(await operationBoardVerdict(OP, orgless)).toBe('none');
        expect(await getOperationById(OP, orgless)).toBeNull();
    });

    it('a read that fails throws (the dispatcher\'s 500, a hold), never "none"', async () => {
        world.failTables.add('operations');
        await expect(operationBoardVerdict(OP, as(VIEWER.hostStaff as unknown as Viewer))).rejects.toBeTruthy();
        world.failTables.delete('operations');
        world.failTables.add('operation_allied_orgs');
        await expect(operationBoardVerdict(OP, as(VIEWER.allyMember as unknown as Viewer))).rejects.toBeTruthy();
    });
});

describe('the verdict reads lean', () => {
    function selectsOn(table: string): string[] {
        const seen: string[] = [];
        const from = world.supabase.from;
        world.supabase.from = (t: string) => {
            const b = from(t) as Record<string, unknown>;
            if (t !== table) return b;
            return new Proxy(b, {
                get(target, prop) {
                    const v = (target as Record<string | symbol, unknown>)[prop];
                    if (prop !== 'select') return v;
                    return (cols: string, opts?: unknown) => { seen.push(cols); return (v as (c: string, o?: unknown) => unknown)(cols, opts); };
                },
            });
        };
        return seen;
    }

    it('the operation\'s row without its log (the list select)', async () => {
        const from = world.supabase.from;
        try {
            const seen = selectsOn('operations');
            await operationBoardVerdict(OP, as(VIEWER.hostStaff as unknown as Viewer));
            expect(seen).toHaveLength(1);
            expect(seen[0]).not.toMatch(/operation_log_entries/);
            const verdictSelect = seen[0];
            seen.length = 0;
            // The by-id read is the same row on the same select: the log is the detail's alone.
            await getOperationById(OP, as(VIEWER.hostStaff as unknown as Viewer));
            expect(seen[0]).toBe(verdictSelect);
            expect(seen[0]).not.toMatch(/operation_log_entries/);
        } finally {
            world.supabase.from = from;
        }
    });

    it('the statements: fewer for every viewer than the full read made', async () => {
        const counts: Record<string, [number, number]> = {};
        for (const [name, viewer] of [['host staff', VIEWER.hostStaff], ['host member', hostMember], ['ally member', VIEWER.allyMember]] as const) {
            world.reads = [];
            await getOperationById(OP, as(viewer as unknown as Viewer));
            const before = world.reads.length;
            world.reads = [];
            await operationBoardVerdict(OP, as(viewer as unknown as Viewer));
            counts[name] = [before, world.reads.length];
            expect(world.reads.length).toBeLessThan(before);
        }
        // Recorded for the commit and the report (before, after). Measured (the world's cache is off, so every roles read is
        // counted): before, after. The viewer's own run grant rides the row's statement, so a host viewer's verdict is one
        // statement, was two on e28651d, and the by-id read one fewer (17 and 22 on e28651d). An ally's own grant is never asked
        // (unchanged).
        expect(counts).toEqual({ 'host staff': [16, 1], 'host member': [21, 1], 'ally member': [14, 3] });
    });
});
