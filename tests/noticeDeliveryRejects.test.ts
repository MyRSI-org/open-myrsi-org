// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// A held delivery that rejects: no unhandled rejection, and the wait still ends
// =============================================================================
// notify() holds each delivery it starts and does not wait for (the push, the private messages, the channel post) until it
// has run, and noticeDeliveriesSettled() resolves once every one has. Each delivery ends in its own catch today, so none
// rejects; this file makes one reject (the channel post's own catch throws, through a logger that throws on its words) and
// shows the bookkeeping around it raises nothing unhandled and still lets the wait end. The REAL notify() runs over a row
// store; the audience, the push transport, the post and the logger are stand-ins.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return {
        ...actual,
        supabase: { from: (t: string) => (h.db.client as { from: (t: string) => unknown }).from(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
        broadcastToOrg: vi.fn(async () => undefined),
    };
});
vi.mock('../lib/db/notificationAudience', () => ({ resolveAudience: vi.fn(async () => [1, 2, 3]) }));
vi.mock('../lib/pushTransport', () => ({
    deliverPush: vi.fn(async () => ({ byUser: new Map(), unreadUserIds: [] })),
    loadRecipientProfiles: vi.fn(async () => new Map()),
}));
vi.mock('../lib/db/notificationRooms', () => ({ postNoticeToRoom: vi.fn() }));
vi.mock('../lib/log', async (importOriginal) => {
    const actual = await importOriginal<{ log: Record<string, unknown> }>();
    return {
        ...actual,
        log: {
            ...actual.log,
            // The channel post's catch logs these words: throwing here makes that held delivery itself reject.
            warn: (msg: string) => { if (/channel post failed/.test(msg)) throw new Error('the logger fell over'); },
        },
    };
});

const { notify, noticeDeliveriesSettled } = await import('../lib/db/notifications');
const { postNoticeToRoom } = await import('../lib/db/notificationRooms');

const input = {
    organizationId: 'org-1', to: { permission: 'warehouse:manage' }, kind: 'action' as const, category: 'work' as const,
    source: 'warehouse', sourceId: 'r-1', type: 'wh-request-r-1', title: 'Withdrawal request', body: 'A stock withdrawal has been requested.',
    link: 'warehouse', room: { group: 'warehouse:manage' },
};

beforeEach(() => {
    h.db.reset();
    vi.mocked(postNoticeToRoom).mockReset();
});

describe('a held delivery that rejects', () => {
    it('leaves no unhandled rejection and still drains noticeDeliveriesSettled', async () => {
        const unhandled: unknown[] = [];
        const heard = (e: unknown) => { unhandled.push(e); };
        process.on('unhandledRejection', heard);
        try {
            let fail!: (e: Error) => void;
            vi.mocked(postNoticeToRoom).mockReturnValue(new Promise((_, reject) => { fail = reject; }));
            const out = await notify(input);
            expect(out.notificationIds).toHaveLength(3);
            let settled = false;
            const waited = noticeDeliveriesSettled().then(() => { settled = true; });
            await new Promise((r) => setTimeout(r, 0));
            // The post has not answered: the wait holds.
            expect(settled).toBe(false);
            fail(new Error('discord down'));
            await waited;
            expect(settled).toBe(true);
            // Node reports an unhandled rejection once the microtasks run dry: give it turns to do so.
            for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
        } finally {
            process.off('unhandledRejection', heard);
        }
        expect(unhandled).toEqual([]);
        // The wait is empty now: a second call ends at once.
        await noticeDeliveriesSettled();
    });
});
