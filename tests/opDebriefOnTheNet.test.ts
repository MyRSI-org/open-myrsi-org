import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A concluded operation's detail read carries "On the net", its comms record (copied at conclude, never swept), for a reader in the
// host org; an ally's reader gets none; a record that could not be read is null, never an empty one. The world:
// tests/fixtures/opGuestWorld.ts.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => {
    const w = await import('./fixtures/opGuestWorld');
    return { supabase: w.world.supabase, handleSupabaseError: w.handleSupabaseError };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { world, resetOpGuestWorld, HOST, OP, U, VIEWER } = await import('./fixtures/opGuestWorld');
const { getFullOperationDetails } = await import('../lib/db/ops');
import type { HydratedOperation, User } from '../types';

const T0 = Date.parse('2026-10-20T18:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

beforeEach(() => {
    resetOpGuestWorld();
    Object.assign(world.rows.operations[0], { status: 'Concluded', active_start_time: iso(T0), active_end_time: iso(T0 + 3_600_000), closed_spans: [] });
    world.rows.operation_comms_record = [
        { source_line_id: 'aaaaaaaa-0000-4000-8000-000000000001', organization_id: HOST, operation_id: OP, at: iso(T0 + 60_000), kind: 'joined', net_name: 'Op Net', actor_id: null, subject_id: U.hana, reached: null, words: null },
        { source_line_id: 'aaaaaaaa-0000-4000-8000-000000000002', organization_id: HOST, operation_id: OP, at: iso(T0 + 120_000), kind: 'all_stations', net_name: 'Op Net', actor_id: U.hana, subject_id: null, reached: 3, words: 'Hold the gate.' },
    ];
});

describe('the debrief\'s On the net', () => {
    it('a host reader gets the record, oldest first, ids only', async () => {
        const op = await getFullOperationDetails(OP, HOST, VIEWER.hostStaff as unknown as User) as HydratedOperation;
        expect(op.debrief?.onTheNet).toEqual([
            { at: iso(T0 + 60_000), kind: 'joined', netName: 'Op Net', fromNetName: null, actorId: null, subjectId: U.hana, reached: null, words: null },
            { at: iso(T0 + 120_000), kind: 'all_stations', netName: 'Op Net', fromNetName: null, actorId: U.hana, subjectId: null, reached: 3, words: 'Hold the gate.' },
        ]);
    });

    it('an ally\'s reader gets none, and the record is not read for them', async () => {
        const op = await getFullOperationDetails(OP, HOST, VIEWER.allyMember as unknown as User) as HydratedOperation | null;
        expect(op?.debrief?.onTheNet).toBeUndefined();
        expect(world.reads).not.toContain('operation_comms_record');
    });

    it('the comms record and an Even split\'s settings start beside the children for a host reader alone', async () => {
        // Both are read in the children's wave, behind the same host-reader gate.
        Object.assign(world.rows.operations[0], { payout_mode: 'equal', settled_at: null, closed_hulls: [] });
        world.rows.settings = [];
        const host = await getFullOperationDetails(OP, HOST, VIEWER.hostStaff as unknown as User) as HydratedOperation;
        expect(host.splitBasis?.state).toBe('live');
        expect(world.reads).toContain('operation_comms_record');
        expect(world.reads).toContain('settings');
        world.reads = [];
        await getFullOperationDetails(OP, HOST, VIEWER.allyMember as unknown as User);
        expect(world.reads).toContain('operation_phases');
        expect(world.reads).not.toContain('operation_comms_record');
        expect(world.reads).not.toContain('settings');
    });

    it('a record that could not be read is null, never an empty one', async () => {
        world.failTables.add('operation_comms_record');
        const op = await getFullOperationDetails(OP, HOST, VIEWER.hostStaff as unknown as User) as HydratedOperation;
        expect(op.debrief?.onTheNet).toBeNull();
    });
});
