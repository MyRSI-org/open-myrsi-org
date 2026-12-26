import { describe, it, expect, beforeEach, vi } from 'vitest';
import { capturedRealtimeSignals, resetRealtimeCapture } from './helpers/realtimeCapture';

// =============================================================================
// A member's own ready toggle and live status on an operation. A member who may reach the act but is not on the roster is
// refused in words ("You aren't on this operation."), with no line in the operation's log and no signal; on the roster it
// is written, logged and signalled as before; a ready read that failed is an error, never "not ready" (which flipped the
// member to ready). Through the REAL handlers (api/actions/operations.ts) over tests/fixtures/opGuestWorld.ts.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => {
    const w = await import('./fixtures/opGuestWorld');
    return { supabase: w.world.supabase, handleSupabaseError: w.handleSupabaseError };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, generation: () => 0, setIfCurrent: () => false, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined, clear: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { world, resetOpGuestWorld, HOST, OP, U, ROLE } = await import('./fixtures/opGuestWorld');
const { operationActions } = await import('../api/actions/operations');
const { RUN_WORDS } = await import('../lib/db/ops');

type Act = (p: Record<string, unknown>) => Promise<unknown>;
const toggleReady = operationActions['operation:toggle_ready'] as unknown as Act;
const setLiveStatus = operationActions['operation:update_participant_live_status'] as unknown as Act;

const member = (id: number, name: string) => ({ id, organizationId: HOST, roleId: ROLE.hostMember, permissions: ['operations:view'], name });
const as = (id: number, name: string, extra: Record<string, unknown> = {}) => ({ operationId: OP, organizationId: HOST, userId: id, user: member(id, name), ...extra });
const opSignals = () => capturedRealtimeSignals().filter((s) => s.event === 'operation_update');
const logLines = () => world.rows.operation_log_entries ?? [];
const seatOf = (id: number) => (world.rows.operation_participants ?? []).find((r) => r.user_id === id);

beforeEach(() => {
    resetOpGuestWorld();
    world.rows.operation_log_entries = [];
    world.rows.operation_participants = [
        { operation_id: OP, user_id: U.hana, is_ready: false, live_status: null },
        { operation_id: OP, user_id: U.alice, is_ready: false, live_status: null },
    ];
    resetRealtimeCapture();
});

describe('a member not on the roster', () => {
    it('toggling ready: the words, nothing written, nothing signalled', async () => {
        await expect(toggleReady(as(U.hugo, 'Hugo Host'))).rejects.toThrow(RUN_WORDS.selfNotOnRoster);
        expect(world.rows.operation_participants.map((r) => r.is_ready)).toEqual([false, false]);
        expect(opSignals()).toEqual([]);
    });

    it('setting a live status: the words, no line in the log, nothing signalled', async () => {
        await expect(setLiveStatus(as(U.hugo, 'Hugo Host', { liveStatus: 'Engaged' }))).rejects.toThrow(RUN_WORDS.selfNotOnRoster);
        expect(logLines()).toEqual([]);
        expect(opSignals()).toEqual([]);
    });
});

describe('a member on the roster (as before)', () => {
    it('toggling ready: written and signalled', async () => {
        await toggleReady(as(U.hana, 'Hana Host'));
        expect(seatOf(U.hana)?.is_ready).toBe(true);
        expect(opSignals().length).toBeGreaterThan(0);
    });

    it('setting a live status: written, logged and signalled', async () => {
        await setLiveStatus(as(U.hana, 'Hana Host', { liveStatus: 'Engaged' }));
        expect(seatOf(U.hana)?.live_status).toBe('Engaged');
        expect(logLines().at(-1)).toMatchObject({ entry_type: 'STATUS_CHANGE', log_entry: 'Hana Host set personal status to Engaged' });
        expect(opSignals().length).toBeGreaterThan(0);
    });
});

describe('the ready read failing', () => {
    it('an error: never read as "not ready", nothing written, nothing signalled', async () => {
        const from = world.supabase.from;
        world.supabase.from = (table: string) => {
            const q = from(table) as Record<string, unknown>;
            if (table !== 'operation_participants') return q;
            // The guard's own roster read passes; the ready read (`is_ready`) answers an error.
            const select = q.select as (cols?: string, opts?: unknown) => unknown;
            const maybeSingle = q.maybeSingle as () => Promise<unknown>;
            let readyRead = false;
            q.select = (cols?: string, opts?: unknown) => { readyRead = cols === 'is_ready'; return select(cols, opts); };
            q.maybeSingle = async () => (readyRead ? { data: null, error: { code: '57014', message: 'timeout' } } : maybeSingle());
            return q;
        };
        try {
            // A fault of ours, not the member's: the read's own words, never "You aren't on this operation."
            await expect(toggleReady(as(U.hana, 'Hana Host'))).rejects.toThrow('Failed to read your ready status');
        } finally {
            world.supabase.from = from;
        }
        expect(seatOf(U.hana)?.is_ready).toBe(false);
        expect(opSignals()).toEqual([]);
    });
});
