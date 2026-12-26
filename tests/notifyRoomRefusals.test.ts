// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';
import { permissionCatalogue } from './fixtures/permissionCatalogue';
import { isRetiredPermission } from '../lib/retiredPermissions';

// =============================================================================
// notify()'s `room` (a declared post in the org's channel) and what it refuses before anything is written
// =============================================================================
// A room is read by people the notice was not written for, so a post carries only what the whole group may know. A
// caller bug is refused BEFORE a row is written, like every notify() check: a signal other than `recipients`, the
// emergency category, a voice, words per recipient, bell only, a retired permission and a group outside ROOM_GROUPS. A
// notice that reached fewer than two members writes its rows and posts nothing. The REAL notify() runs over a row
// store; the audience, the push transport and the post are stand-ins.

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    audiences: {} as Record<string, number[]>,
    audienceReads: 0,
}));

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
vi.mock('../lib/db/notificationAudience', () => ({
    resolveAudience: vi.fn(async (_org: string, to: Record<string, unknown>) => {
        h.audienceReads += 1;
        return h.audiences[JSON.stringify(to)] ?? [];
    }),
}));
vi.mock('../lib/pushTransport', () => ({
    deliverPush: vi.fn(async () => ({ byUser: new Map(), unreadUserIds: [] })),
    loadRecipientProfiles: vi.fn(async () => new Map()),
}));
vi.mock('../lib/db/notificationRooms', () => ({
    postNoticeToRoom: vi.fn(async () => 'posted'),
}));

const { notify } = await import('../lib/db/notifications');
const { postNoticeToRoom } = await import('../lib/db/notificationRooms');
const { deliverPush } = await import('../lib/pushTransport');
const { ROOM_GROUPS } = await import('../lib/notificationSpine');

const ORG = 'org-1';
const SIGNERS = { permission: 'alliance:sign' };
const ONE = { users: [5] };

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };

const base = {
    organizationId: ORG, to: SIGNERS, kind: 'fyi' as const, category: 'org_business' as const, source: 'alliances',
    sourceId: 'a-1', type: 'alliance_request_answered', title: 'Your request was accepted', body: "Another org accepted your org's request.",
    link: 'alliances', metadata: { allianceId: 'a-1' }, room: { group: 'alliance:sign' },
};

beforeEach(() => {
    h.db.reset();
    // Org business pushes nobody on the drawn default; these members turned it on, so the push stays to read.
    h.db.tables.notification_preferences = [1, 2, 3, 5].map((id) => ({ organization_id: ORG, user_id: id, push_org_business: true }));
    h.audienceReads = 0;
    h.audiences = { [JSON.stringify(SIGNERS)]: [1, 2, 3], [JSON.stringify(ONE)]: [5] };
    vi.mocked(postNoticeToRoom).mockClear();
    vi.mocked(deliverPush).mockClear();
});

/** Refused before anything: no audience read, no row, no push, no post. */
async function refused(input: Record<string, unknown>, message: RegExp) {
    await expect(notify({ ...base, ...input } as never)).rejects.toThrow(message);
    await settle();
    expect(h.audienceReads).toBe(0);
    expect(h.db.rows('notifications')).toHaveLength(0);
    expect(deliverPush).not.toHaveBeenCalled();
    expect(postNoticeToRoom).not.toHaveBeenCalled();
}

describe('a declared post is refused before a row is written', () => {
    it("a signal that names the whole audience (who was told is itself sensitive)", () =>
        refused({ signal: 'audience', signalAudience: { permission: 'alliance:view' } }, /room posts only a notice signalled to its recipients/));

    it('a signal that names nobody', () => refused({ signal: 'none' }, /room posts only a notice signalled to its recipients/));

    it('a voice', () => refused({ voice: 'platform' }, /room never carries a voice/));

    it('the emergency category (in the org voice, the only way it is ever sent)', () =>
        refused({ category: 'emergency', voice: 'org', source: 'eam', sourceId: 'eam-1', type: 'eam' }, /room never carries the emergency category/));

    it('words per recipient', () => refused({ perRecipient: () => ({ title: 'x' }) }, /room posts one title, never words per recipient/));

    it('bell only (push: false stays bell only)', () => refused({ push: false }, /room never posts a bell-only notice/));

    it('a group that is not a permission', () => refused({ room: { group: 'not:a_permission' } }, /room group is not a permission that may post/));

    it('a catalogue permission none of the declared sites draws from (Intelligence never posts)', () =>
        refused({ room: { group: 'intel:view' } }, /room group is not a permission that may post/));

    it('a retired permission', () => refused({ room: { group: 'warrant:view' } }, /room group is a retired permission/));

    it('a room with no group', () => refused({ room: {} }, /room names its group/));

    // v16.0.1: the group is the one the recipients were drawn from, so a room never reaches a wider group than was told.
    it('a permission notice posting under another group than its own', async () => {
        await refused({ to: { permission: 'gov:participate' }, room: { group: 'gov:view' } }, /room group is the permission the notice is sent to/);
        await refused({ to: { permission: 'finance:view' }, room: { group: 'finance:approve' } }, /room group is the permission the notice is sent to/);
    });

    it('a notice to roles, staff or command (drawn from no permission)', async () => {
        for (const to of [{ roles: [3] }, { staff: true }, { command: true }]) {
            await refused({ to, room: { group: 'alliance:sign' } }, /room posts only a notice sent to a permission or to members drawn from one/);
        }
    });

    it("a room naming a kind that has no channel of its own (the emergency category, or no kind at all)", async () => {
        await refused({ room: { group: 'alliance:sign', category: 'emergency' } }, /room category is a kind's channel/);
        await refused({ room: { group: 'alliance:sign', category: 'everyone' } }, /room category is a kind's channel/);
    });
});

describe('what is posted, and when', () => {
    it('a notice to one member writes its row and posts nothing', async () => {
        const out = await notify({ ...base, to: ONE });
        await settle();
        expect(out.recipientIds).toEqual([5]);
        expect(h.db.rows('notifications')).toHaveLength(1);
        expect(deliverPush).toHaveBeenCalledTimes(1);
        expect(postNoticeToRoom).not.toHaveBeenCalled();
    });

    it('two members left after the exclusions is the least that posts; one left posts nothing', async () => {
        await notify({ ...base, excludeUserIds: [1, 2] });
        await settle();
        expect(h.db.rows('notifications')).toHaveLength(1);
        expect(postNoticeToRoom).not.toHaveBeenCalled();
        await notify({ ...base, excludeUserIds: [1] });
        await settle();
        expect(postNoticeToRoom).toHaveBeenCalledTimes(1);
    });

    it("the group's notice posts once, after its rows, in its kind's channel: its title, its link, its source and type, nothing else", async () => {
        await notify(base);
        await settle();
        expect(h.db.rows('notifications')).toHaveLength(3);
        expect(postNoticeToRoom).toHaveBeenCalledTimes(1);
        expect(vi.mocked(postNoticeToRoom).mock.calls[0]).toEqual([
            ORG, 'org_business', { title: 'Your request was accepted', link: 'alliances', source: 'alliances', type: 'alliance_request_answered' },
        ]);
        const posted = JSON.stringify(vi.mocked(postNoticeToRoom).mock.calls[0]);
        expect(posted).not.toContain("Another org accepted");
        expect(posted).not.toContain('allianceId');
    });

    it('a dropped link posts no link, never the raw one', async () => {
        await notify({ ...base, link: 'https://evil.example/x' });
        await settle();
        expect(vi.mocked(postNoticeToRoom).mock.calls[0]?.[2]).toMatchObject({ link: null });
    });

    it("a room that names its kind posts in that kind's channel; the bell row keeps the notice's own", async () => {
        await notify({ ...base, kind: 'action', category: 'work', room: { group: 'alliance:sign', category: 'org_business' } });
        await settle();
        expect(vi.mocked(postNoticeToRoom).mock.calls.map((c) => c[1])).toEqual(['org_business']);
        expect(h.db.rows('notifications').map((r) => r.category)).toEqual(['work', 'work', 'work']);
    });

    it('a notice that declares nothing posts nothing', async () => {
        const { room: _room, ...plain } = base;
        await notify(plain);
        await settle();
        expect(h.db.rows('notifications')).toHaveLength(3);
        expect(postNoticeToRoom).not.toHaveBeenCalled();
    });
});

describe('the groups that may post', () => {
    it('each is a catalogue permission and none is retired', () => {
        const catalogue = permissionCatalogue();
        for (const g of ROOM_GROUPS) {
            expect(catalogue.has(g), g).toBe(true);
            expect(isRetiredPermission(g), g).toBe(false);
        }
    });
});
