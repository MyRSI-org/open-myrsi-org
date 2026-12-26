import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeOpsFake, type OpsFake, type Row } from './fixtures/opsPostgrestFake';

// A Custom split (operation:set_payout_splits): every share is a finite number from 0 to 100, the shares make 100% exactly,
// each person holds one, everyone named is on the operation, and what the operation holds afterwards is what was set. A write
// that failed is never a saved split. The editor and the server keep the one rule (lib/operations/customShares.ts).

const h = vi.hoisted(() => ({ fake: null as unknown as OpsFake, onFrom: null as ((table: string) => void) | null, onRpc: null as ((fn: string) => void) | null }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (t: string) => { h.onFrom?.(t); return h.fake.client.from(t); },
        rpc: (fn: string, args: Record<string, unknown>) => { h.onRpc?.(fn); return h.fake.client.rpc(fn, args); },
        channel: () => h.fake.client.channel(),
        removeChannel: () => undefined,
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => {
        if (error) throw new Error(message);
    },
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined, sendPushToPermission: async () => undefined }));

const { setOperationPayoutSplits, OPERATION_SETTLED_MESSAGE } = await import('../lib/db/ops');
const { cache } = await import('../lib/cache');
const { evenShares, shareHundredths, sharesMakeAll } = await import('../lib/operations/customShares');

const ORG = 'org-a';
const OP = '0b0b0b0b-0000-4000-8000-000000000001';
const row = (user_id: number, payout_share_percent: number | null = null): Row => ({
    operation_id: OP, user_id, is_ready: false, live_status: null, attendance_status: 'Registered', rsvp_status: 'Attending',
    joined_at: '2026-09-20T18:00:00.000000+00:00', payout_share_percent, payout_paid_at: null, payout_paid_by: null,
});
const held = () => Object.fromEntries(h.fake.state.tables.operation_participants.map((r) => [r.user_id, r.payout_share_percent]));
const save = (splits: unknown) => setOperationPayoutSplits(OP, splits as never, 7, ORG);

beforeEach(() => {
    cache.invalidatePrefix('verifyOpAccess:');
    h.onFrom = null;
    h.onRpc = null;
    h.fake = makeOpsFake({
        operations: [{
            id: OP, organization_id: ORG, name: 'RUSTED CROWN', status: 'Active', is_joint: false, is_special: false, clearance_level: 0,
            tracks_uec: true, total_uec: 1000, total_costs: 0, payout_mode: 'custom', settled_at: null, settle_ready_at: null,
        }],
        operation_participants: [row(11, 50), row(12, 50), row(13)],
        operation_allied_orgs: [],
    });
});

const SHARE = 'Each share is a number from 0 to 100';
const ALL = 'must add up to 100% exactly';
const ONE = 'one share';
const ROSTER = 'must be on the roster';

describe('each share of a split is judged, never only their sum', () => {
    it.each([
        ['one below zero, hidden by another above', SHARE, [{ userId: 11, percent: 200 }, { userId: 12, percent: -100 }]],
        ['a small one below zero', SHARE, [{ userId: 11, percent: 100.05 }, { userId: 12, percent: -0.05 }]],
        ['one above 100 in two rows that make 100', SHARE, [{ userId: 11, percent: 101 }, { userId: 12, percent: 0 }]],
        ['not a number', SHARE, [{ userId: 11, percent: Number.NaN }, { userId: 12, percent: 100 }]],
        ['endless', SHARE, [{ userId: 11, percent: Number.POSITIVE_INFINITY }, { userId: 12, percent: 100 }]],
        ['a text', SHARE, [{ userId: 11, percent: '50' }, { userId: 12, percent: 50 }]],
        ['nothing', SHARE, [{ userId: 11 }, { userId: 12, percent: 100 }]],
        ['a row that is nothing', SHARE, [null, { userId: 12, percent: 100 }]],
        ['finer than a hundredth', SHARE, [{ userId: 11, percent: 33.333 }, { userId: 12, percent: 66.667 }]],
        ['a hundredth short', ALL, [{ userId: 11, percent: 49.99 }, { userId: 12, percent: 50 }]],
        ['a hundredth over', ALL, [{ userId: 11, percent: 50.01 }, { userId: 12, percent: 50 }]],
        ['one person twice', ONE, [{ userId: 11, percent: 50 }, { userId: 11, percent: 50 }]],
        ['somebody off the operation', ROSTER, [{ userId: 11, percent: 50 }, { userId: 99, percent: 50 }]],
    ])('%s: refused in words, and nothing is written', async (_name, words, splits) => {
        await expect(save(splits)).rejects.toThrow(words);
        expect(held()).toEqual({ 11: 50, 12: 50, 13: null });
    });

    it('a split that makes 100% is saved, zero included', async () => {
        await save([{ userId: 11, percent: 33.34 }, { userId: 12, percent: 66.66 }, { userId: 13, percent: 0 }]);
        expect(held()).toEqual({ 11: 33.34, 12: 66.66, 13: 0 });
    });

    it('somebody the split does not name holds no share of an older one', async () => {
        await save([{ userId: 11, percent: 40 }, { userId: 13, percent: 60 }]);
        expect(held()).toEqual({ 11: 40, 12: null, 13: 60 });
    });

    it('a roster that could not be read is never "nobody is on it"', async () => {
        h.fake.state.faults['operation_participants:select'] = { code: '08006', message: 'lost' } as never;
        await expect(save([{ userId: 11, percent: 100 }])).rejects.toThrow('Failed to read the roster');
    });

    it('a share that could not be written is never a saved split', async () => {
        h.fake.state.faults['rpc:operation_set_payout_shares'] = { code: '08006', message: 'lost' } as never;
        await expect(save([{ userId: 11, percent: 50 }, { userId: 12, percent: 50 }])).rejects.toThrow('Failed to set payout splits');
    });
});

// 064: the split is written in one transaction under the roster lock the settle takes, so what was read before it no longer
// decides what is written. Row by row, a settle or a leave landing after the server's reads left shares written anyway.
describe('a split racing a settle or a leave', () => {
    it('a settle that lands after the not-settled read: refused in the settled words, and no share is written', async () => {
        h.onFrom = (t) => { if (t === 'operation_participants') h.fake.state.tables.operations[0].settled_at = '2026-09-24T12:00:00.000Z'; };
        await expect(save([{ userId: 11, percent: 30 }, { userId: 12, percent: 70 }])).rejects.toThrow(OPERATION_SETTLED_MESSAGE);
        expect(held()).toEqual({ 11: 50, 12: 50, 13: null });
    });

    it('somebody who leaves after the roster was read: the roster words, and nothing is written, the clear neither', async () => {
        h.onRpc = () => {
            const rows = h.fake.state.tables.operation_participants;
            rows.splice(rows.findIndex((r) => r.user_id === 13), 1);
        };
        await expect(save([{ userId: 11, percent: 40 }, { userId: 13, percent: 60 }])).rejects.toThrow('The roster changed while the shares were being saved');
        expect(held()).toEqual({ 11: 50, 12: 50 });
    });

    it('the shares travel in one call, in the host org', async () => {
        await save([{ userId: 11, percent: 25 }, { userId: 12, percent: 75 }]);
        expect(h.fake.state.rpcs).toEqual([{ fn: 'operation_set_payout_shares', args: { p_org: ORG, p_operation: OP, p_shares: [{ user_id: 11, share: 25 }, { user_id: 12, share: 75 }] } }]);
        expect(held()).toEqual({ 11: 25, 12: 75, 13: null });
    });
});

// mig-064 review-money LOW 2: a share a hair off two decimals passes the one rule (it counts in whole hundredths) and was sent
// as typed, so 064's exact-decimal check refused it as a fault ("Failed to set payout splits", an error logged). Each share
// now travels as the hundredths it was judged on.
describe('a share a hair off two decimals', () => {
    it('is saved as the hundredths it was judged on, every share sent an exact decimal', async () => {
        await save([{ userId: 11, percent: 33.330000001 }, { userId: 12, percent: 33.33 }, { userId: 13, percent: 33.34 }]);
        const sent = (h.fake.state.rpcs[0].args as { p_shares: Array<{ user_id: number; share: number }> }).p_shares;
        expect(sent).toEqual([{ user_id: 11, share: 33.33 }, { user_id: 12, share: 33.33 }, { user_id: 13, share: 33.34 }]);
        for (const { share } of sent) expect(String(share)).toMatch(/^\d{1,3}(\.\d{1,2})?$/);
        expect(held()).toEqual({ 11: 33.33, 12: 33.33, 13: 33.34 });
    });
});

describe('the one rule', () => {
    it('counts in whole hundredths', () => {
        expect([shareHundredths(33.33), shareHundredths(0), shareHundredths(100), shareHundredths(100.01), shareHundredths(-0.01), shareHundredths(1.005)]).toEqual([3333, 0, 10000, null, null, null]);
        expect([sharesMakeAll([33.33, 33.33, 33.34]), sharesMakeAll([33.33, 33.33, 33.33]), sharesMakeAll([]), sharesMakeAll([0.1, 0.2, 99.7])]).toEqual([true, false, false, true]);
    });

    it('an even split always makes 100%', () => {
        for (let n = 1; n <= 250; n++) {
            const even = evenShares(n);
            expect(even).toHaveLength(n);
            expect(sharesMakeAll(even), String(n)).toBe(true);
            // What the editor types from it (two decimals) is the same split.
            expect(sharesMakeAll(even.map((v) => Number(v.toFixed(2)))), String(n)).toBe(true);
        }
        expect(evenShares(3)).toEqual([33.34, 33.33, 33.33]);
        expect(evenShares(0)).toEqual([]);
    });
});
