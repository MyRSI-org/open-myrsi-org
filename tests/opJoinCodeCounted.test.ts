import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeOpsFake, type OpsFake, type Row } from './fixtures/opsPostgrestFake';

// =============================================================================
// joinOperation's own code compare (`codeRequired`) goes through the PIN's one count: lib/opPinGuesses.ts, the bound the PIN
// entry's guard counts with. A miss here is a miss there, five inside fifteen minutes lock that member out of that
// operation's code (the right code too), another member is untouched, and the compare is the counted constant-time one
// (lib/guessBound.ts). Driven through the real lib/db/ops.ts writer against the ops fake.
// =============================================================================

const h = vi.hoisted(() => ({ fake: null as unknown as OpsFake }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (t: string) => h.fake.client.from(t),
        rpc: (fn: string, args: Record<string, unknown>) => h.fake.client.rpc(fn, args),
        channel: () => h.fake.client.channel(),
        removeChannel: () => undefined,
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/push.js', () => ({
    sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined, sendPushToPermission: async () => undefined,
}));
vi.mock('../lib/db/notifications', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/notifications')>()),
    createNotification: async () => undefined,
    notify: async () => ({ recipientIds: [], notificationIds: [] }),
}));

const { joinOperation, JOIN_CODE_MESSAGE } = await import('../lib/db/ops');
const { cache } = await import('../lib/cache');
const { PIN_MAX_MISSES, pinGuesses, pinGuessKey, pinLockedWords } = await import('../lib/opPinGuesses');
const { _resetPinGuesses } = await import('../api/actions/operations');

const ORG = 'org-a';
const OP = '0c0c0c0c-0000-4000-8000-000000000001';
const CODE = 'K7Q2ZX';
const GUESSER = 30;
const OTHER = 31;

beforeEach(() => {
    cache.invalidatePrefix('verifyOpAccess:');
    _resetPinGuesses();
    h.fake = makeOpsFake({
        operations: [{
            id: OP, organization_id: ORG, name: 'QUIET HOUR', status: 'Scheduled', is_joint: false, is_special: true, join_code: CODE,
            max_participants: null, clearance_level: 0, live_status: null, tracks_uec: false, total_uec: 0, total_costs: 0, payout_mode: 'equal',
            active_start_time: null, active_end_time: null, settle_ready_at: null, settled_at: null, settled_by: null,
        } as Row],
        operation_participants: [],
        operation_log_entries: [],
        users: [{ id: GUESSER, organization_id: ORG }, { id: OTHER, organization_id: ORG }],
    }, { validate: ['operations', 'operation_participants', 'operation_log_entries'] });
});

const join = (userId: number, code: unknown) => joinOperation(OP, userId, code, ORG, { codeRequired: true });
const onRoster = () => (h.fake.state.tables.operation_participants ?? []).map((r) => r.user_id);

describe("joinOperation's code: the PIN's one count", () => {
    it('a wrong code is a counted miss; the fifth locks the member, the right code too; another member still joins', async () => {
        for (let n = 1; n < PIN_MAX_MISSES; n++) await expect(join(GUESSER, 'WRONG1')).rejects.toThrow(JOIN_CODE_MESSAGE);
        await expect(join(GUESSER, 'WRONG1')).rejects.toThrow(pinLockedWords(15));
        await expect(join(GUESSER, CODE)).rejects.toThrow(pinLockedWords(15));
        expect(onRoster()).toEqual([]);
        await expect(join(OTHER, CODE)).resolves.toMatchObject({ joined: true });
        expect(onRoster()).toEqual([OTHER]);
    });

    it("a miss here counts on the PIN entry's own key (the operation in lower case, the member)", async () => {
        await expect(join(GUESSER, 'WRONG1')).rejects.toThrow(JOIN_CODE_MESSAGE);
        const verdict = pinGuesses.attempt(pinGuessKey(OP.toUpperCase(), GUESSER), 'WRONG2', CODE);
        expect(verdict).toMatchObject({ ok: false, locked: false, missesLeft: PIN_MAX_MISSES - 2 });
    });

    it('nothing typed is refused uncounted, and the right code joins', async () => {
        await expect(join(GUESSER, '')).rejects.toThrow(JOIN_CODE_MESSAGE);
        await expect(join(GUESSER, undefined)).rejects.toThrow(JOIN_CODE_MESSAGE);
        expect(pinGuesses.lockedFor(pinGuessKey(OP, GUESSER))).toBe(0);
        await expect(join(GUESSER, CODE)).resolves.toMatchObject({ joined: true });
    });
});
