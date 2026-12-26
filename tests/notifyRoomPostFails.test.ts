// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// A declared post that fails loses nothing
// =============================================================================
// The post is fire-and-forget after the rows: a post that rejects, throws or never answers leaves every row and the push
// intact, never throws into notify() and never delays the push. The REAL notify() runs over a row store; the audience,
// the push transport and the post are stand-ins. An unhandled rejection fails this file, so a post whose failure escaped
// would be seen here.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb, warns: [] as Array<{ msg: string; fields: unknown }> }));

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
        log: { ...actual.log, warn: (msg: string, fields: unknown) => { h.warns.push({ msg, fields }); } },
    };
});

const { notify } = await import('../lib/db/notifications');
const { postNoticeToRoom } = await import('../lib/db/notificationRooms');
const { deliverPush } = await import('../lib/pushTransport');

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };

const input = {
    organizationId: 'org-1', to: { permission: 'warehouse:manage' }, kind: 'action' as const, category: 'work' as const,
    source: 'warehouse', sourceId: 'r-1', type: 'wh-request-r-1', title: 'Withdrawal request', body: 'A stock withdrawal has been requested.',
    link: 'warehouse', room: { group: 'warehouse:manage' },
};

beforeEach(() => {
    h.db.reset();
    h.warns = [];
    vi.mocked(postNoticeToRoom).mockReset();
    vi.mocked(deliverPush).mockClear();
});

async function rowsAndPushStand() {
    const out = await notify(input);
    expect(out.recipientIds).toEqual([1, 2, 3]);
    expect(out.notificationIds).toHaveLength(3);
    expect(h.db.rows('notifications').map((r) => r.user_id)).toEqual([1, 2, 3]);
    // The push is sent before notify() returns, whatever the post is doing.
    expect(deliverPush).toHaveBeenCalledTimes(1);
    expect(vi.mocked(deliverPush).mock.calls[0]?.[0]).toEqual([1, 2, 3]);
    await settle();
}

describe('a failed post loses nothing', () => {
    it('a post that rejects: the rows and the push stand, notify() resolves, the failure is logged', async () => {
        vi.mocked(postNoticeToRoom).mockRejectedValue(new Error('discord down'));
        await rowsAndPushStand();
        expect(postNoticeToRoom).toHaveBeenCalledTimes(1);
        expect(h.warns.some((w) => /channel post failed/.test(w.msg))).toBe(true);
    });

    it('a post that throws as it is called: the same', async () => {
        vi.mocked(postNoticeToRoom).mockImplementation(() => { throw new Error('boom'); });
        await rowsAndPushStand();
        expect(postNoticeToRoom).toHaveBeenCalledTimes(1);
        expect(h.warns.some((w) => /channel post failed/.test(w.msg))).toBe(true);
    });

    it('a post that never answers neither holds notify() nor delays the push', async () => {
        vi.mocked(postNoticeToRoom).mockReturnValue(new Promise(() => undefined));
        await rowsAndPushStand();
        expect(postNoticeToRoom).toHaveBeenCalledTimes(1);
    });

    it("the post's own outcome (no channel, failed) is its business: notify() answers the same", async () => {
        vi.mocked(postNoticeToRoom).mockResolvedValue('failed');
        await rowsAndPushStand();
        vi.mocked(postNoticeToRoom).mockResolvedValue('no_channel');
        h.db.reset();
        vi.mocked(deliverPush).mockClear();
        await rowsAndPushStand();
        expect(postNoticeToRoom).toHaveBeenCalledTimes(2);
    });
});
