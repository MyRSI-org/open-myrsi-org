import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// A preference read that fails sends NO push for that notice, logged; the bell has every row. Quieter, never louder:
// never a push a member may have turned off. The emergency message reads nothing, so a broken preference store never
// touches it. The REAL notify() and preference reader over a row store.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    pushes: [] as Array<{ ids: number[] }>,
    logs: [] as Array<{ level: string; msg: string; fields?: Record<string, unknown> }>,
}));

vi.mock('../lib/log', () => {
    const mk = (): Record<string, unknown> => ({
        debug: () => undefined,
        info: () => undefined,
        warn: (msg: string, fields?: Record<string, unknown>) => { h.logs.push({ level: 'warn', msg, fields }); },
        error: (msg: string, fields?: Record<string, unknown>) => { h.logs.push({ level: 'error', msg, fields }); },
        child: () => mk(),
    });
    return { log: mk(), refreshLogLevel: () => undefined };
});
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

const ORG = 'org-prefs-fail';
const failPrefsRead = () => h.db.failNext.push({ table: 'notification_preferences', verb: 'select', error: { code: '57014', message: 'canceling statement due to statement timeout' } });
const work = (users: number[]) => notify({ organizationId: ORG, to: { users }, kind: 'fyi', category: 'work', type: 'finance_approval', title: 'An approval is waiting' });

beforeEach(() => {
    h.db.reset();
    h.pushes = [];
    h.logs = [];
});

describe('a preference read that fails', () => {
    it('sends no push for that notice, writes every row, and says so in the log (with no member named)', async () => {
        failPrefsRead();
        const out = await work([1, 2]);
        expect(out.recipientIds).toEqual([1, 2]);
        expect(h.db.rows('notifications').map((r) => r.user_id)).toEqual([1, 2]);
        expect(h.pushes).toEqual([]);
        const said = h.logs.filter((l) => /no push sent/.test(l.msg));
        expect(said).toHaveLength(1);
        expect(said[0].fields).toMatchObject({ organizationId: ORG, type: 'finance_approval', recipients: 2 });
    });

    it('a later chunk failing still sends nobody a push (never the members read so far)', async () => {
        const many = Array.from({ length: 150 }, (_, i) => i + 1);
        // The first chunk (100 members) reads; the failure is armed for the second.
        const client = h.db.client as unknown as { from: (t: string) => unknown };
        const real = client.from;
        let reads = 0;
        client.from = (t: string) => {
            if (t === 'notification_preferences' && ++reads === 2) failPrefsRead();
            return real.call(client, t);
        };
        try {
            await work(many);
        } finally {
            client.from = real;
        }
        expect(reads).toBe(2);
        expect(h.db.rows('notifications')).toHaveLength(150);
        expect(h.pushes).toEqual([]);
    });

    it('the next notice reads again and pushes as usual', async () => {
        failPrefsRead();
        await work([1]);
        await work([1]);
        expect(h.pushes).toEqual([{ ids: [1] }]);
    });

    it('the emergency message is unaffected: it reads no preference, so it pushes', async () => {
        failPrefsRead();
        await notify({
            organizationId: ORG, to: { users: [1, 2] }, kind: 'fyi', category: 'emergency', voice: 'org', source: 'eam', sourceId: 'eam-9',
            type: 'eam', title: 'Emergency message from Vance', body: 'Open it now.',
        });
        expect(h.pushes).toEqual([{ ids: [1, 2] }]);
        // The armed failure was never consumed: nothing on the emergency path asked for a preference.
        expect(h.db.failNext).toHaveLength(1);
    });
});
