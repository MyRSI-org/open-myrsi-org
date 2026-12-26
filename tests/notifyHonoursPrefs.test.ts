import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// notify()'s push step honours each recipient's own choice for the notice's kind. A kind switched off gets no push and
// still gets its row (the bell is always on); a notice the module sends bell only stays bell only, whatever a member
// chose; a switch left NULL reads the drawn default (off for Org business and Trade). The REAL notify() and preference
// reader over a row store; the audience and the push transport are stand-ins.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    pushes: [] as Array<{ ids: number[] }>,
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
    resolveAudience: vi.fn(async (_org: string, to: { users?: number[] }) => to.users ?? []),
}));
vi.mock('../lib/pushTransport', () => ({
    deliverPush: vi.fn(async (ids: readonly number[]) => { h.pushes.push({ ids: [...ids] }); return { byUser: new Map(), unreadUserIds: [] }; }),
    loadRecipientProfiles: vi.fn(async () => new Map()),
}));

const { notify } = await import('../lib/db/notifications');

const ORG = 'org-prefs';
const OTHER_ORG = 'org-elsewhere';
const pref = (userId: number, more: Record<string, unknown>, org = ORG) =>
    h.db.rows('notification_preferences').push({ organization_id: org, user_id: userId, push_work: null, push_about_me: null, push_ops_duty: null, push_org_business: null, push_trade: null, quiet_start: null, quiet_end: null, ...more });
const tell = (category: 'work' | 'trade' | 'org_business' | 'ops_duty' | 'about_me', users: number[], push?: false) =>
    notify({ organizationId: ORG, to: { users }, kind: 'fyi', category, type: 'test_notice', title: 'Something is waiting', ...(push === false ? { push } : {}) });
const rowsFor = () => h.db.rows('notifications').map((r) => r.user_id);

beforeEach(() => {
    h.db.reset();
    h.pushes = [];
});

describe("a member's own choice for a kind", () => {
    it('off: no push for that member, the row still written; the others pushed', async () => {
        pref(1, { push_work: false });
        await tell('work', [1, 2]);
        expect(rowsFor()).toEqual([1, 2]);
        expect(h.pushes).toEqual([{ ids: [2] }]);
    });

    it('off for one kind only: another kind still pushes to them', async () => {
        pref(1, { push_trade: false });
        await tell('work', [1]);
        expect(h.pushes).toEqual([{ ids: [1] }]);
    });

    it('everyone off: no push at all, every row written', async () => {
        pref(1, { push_org_business: false });
        pref(2, { push_org_business: false });
        await tell('org_business', [1, 2]);
        expect(rowsFor()).toEqual([1, 2]);
        expect(h.pushes).toEqual([]);
    });

    it('on, stored: pushed', async () => {
        pref(1, { push_ops_duty: true });
        await tell('ops_duty', [1]);
        expect(h.pushes).toEqual([{ ids: [1] }]);
    });

    it('NULL, and no row at all: the drawn defaults, so Org business and Trade push nobody and the other kinds push', async () => {
        pref(1, {});
        await tell('org_business', [1, 2]);
        await tell('trade', [1, 2]);
        expect(h.pushes).toEqual([]);
        expect(rowsFor()).toEqual([1, 2, 1, 2]);
        for (const kind of ['work', 'about_me', 'ops_duty'] as const) await tell(kind, [1, 2]);
        expect(h.pushes).toEqual([{ ids: [1, 2] }, { ids: [1, 2] }, { ids: [1, 2] }]);
    });

    it('a member who turned Org business back on is pushed; one left on the default is not', async () => {
        pref(1, { push_org_business: true });
        await tell('org_business', [1, 2]);
        expect(h.pushes).toEqual([{ ids: [1] }]);
    });

    it("another org's row for the same member id is not their choice here", async () => {
        pref(1, { push_work: false }, OTHER_ORG);
        await tell('work', [1]);
        expect(h.pushes).toEqual([{ ids: [1] }]);
    });
});

describe('bell only stays bell only', () => {
    it('a notice sent with push false pushes nobody, whatever they chose, and reads no preference', async () => {
        pref(1, { push_work: true });
        await tell('work', [1, 2], false);
        expect(rowsFor()).toEqual([1, 2]);
        expect(h.pushes).toEqual([]);
        expect(h.db.calls.filter((c) => c.table === 'notification_preferences')).toEqual([]);
    });
});

describe('one read per notice, chunked at 100', () => {
    it('250 recipients: three preference reads, each scoped to the org', async () => {
        const many = Array.from({ length: 250 }, (_, i) => i + 1);
        pref(7, { push_work: false });
        await tell('work', many);
        const reads = h.db.calls.filter((c) => c.table === 'notification_preferences');
        expect(reads).toHaveLength(3);
        for (const r of reads) expect(r.preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
        expect(h.pushes).toHaveLength(1);
        expect(h.pushes[0].ids).toHaveLength(249);
        expect(h.pushes[0].ids).not.toContain(7);
    });
});
