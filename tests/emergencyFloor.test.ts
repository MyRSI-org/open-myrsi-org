import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// The floor. The emergency message (the org voice) reads NO preference and no quiet hours: a member who switched every
// kind off and sits inside their quiet hours still gets it on the device. The REAL notify() and the REAL preference reader
// run over a row store; only the audience and the push transport are stand-ins. Mutation-proved: drop notify()'s `voice
// !== 'org'` guard and the first test fails (the push is lost); give the emergency path a preference read and the second
// fails.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    pushes: [] as Array<{ ids: number[]; payload: unknown }>,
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
    deliverPush: vi.fn(async (ids: readonly number[], payload: unknown) => { h.pushes.push({ ids: [...ids], payload }); return { byUser: new Map(), unreadUserIds: [] }; }),
    loadRecipientProfiles: vi.fn(async () => new Map()),
}));

const { notify } = await import('../lib/db/notifications');

const ORG = 'org-floor';
const MEMBERS = [1, 2, 3];
/** Every kind off, push and Discord, and quiet hours all day but a minute (whatever the clock reads). */
const EVERYTHING_OFF = {
    push_work: false, push_about_me: false, push_ops_duty: false, push_org_business: false, push_trade: false,
    discord_work: false, discord_about_me: false, discord_ops_duty: false, discord_org_business: false, discord_trade: false,
};

const emergency = () => notify({
    organizationId: ORG, to: { users: MEMBERS }, kind: 'fyi', category: 'emergency', voice: 'org', source: 'eam', sourceId: 'eam-1',
    type: 'eam', title: 'Emergency message from Vance', body: 'Open it now.',
    push: { content: { title: 'Org · Emergency', body: 'Vance: return to base' } },
});
const prefReads = () => h.db.calls.filter((c) => c.table === 'notification_preferences');

beforeEach(() => {
    h.db.reset();
    h.pushes = [];
    for (const id of MEMBERS) {
        h.db.rows('notification_preferences').push({ organization_id: ORG, user_id: id, ...EVERYTHING_OFF, quiet_start: 0, quiet_end: 1439 });
    }
});

describe('the emergency message is the floor', () => {
    it('every kind off and inside quiet hours: it still pushes to every recipient, and a row is written for each', async () => {
        const out = await emergency();
        expect(out.recipientIds).toEqual(MEMBERS);
        expect(h.db.rows('notifications')).toHaveLength(3);
        expect(h.pushes).toHaveLength(1);
        expect(h.pushes[0].ids).toEqual(MEMBERS);
        expect((h.pushes[0].payload as { data?: { type?: string } }).data?.type).toBe('eam');
    });

    it('its path reads no preference at all', async () => {
        await emergency();
        expect(prefReads()).toEqual([]);
    });

    it('beside it, the same members get no push for a work notice (the choices are real, the floor ignores them)', async () => {
        await notify({ organizationId: ORG, to: { users: MEMBERS }, kind: 'fyi', category: 'work', type: 'finance_approval', title: 'An approval is waiting' });
        expect(h.db.rows('notifications')).toHaveLength(3);
        expect(h.pushes).toEqual([]);
        expect(prefReads()).toHaveLength(1);
    });
});
