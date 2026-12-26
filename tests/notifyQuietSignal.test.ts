import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// A notice may choose what its one signal names
// =============================================================================
// notify() emits ONE id-only `notification_update { targetUserIds }` on the base channel, which every member's socket
// joins (Clients included). For a cleared-only notice, the recipients ARE the cleared: naming them tells every socket who
// is cleared, and when. So notify() takes the write-side choice resolveNotifications already has:
//   'recipients' (the default)  the members a row was written for, as before;
//   'audience'                  the whole `signalAudience` (a permission's audience), whoever got a row;
//   'none'                      nobody (the acting client reads its own inbox again).
// An audience that cannot be read sends NOTHING (never the recipients in its place). The REAL notify() runs over a row
// store; only the audience resolution and the push transport are stand-ins.

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    broadcasts: [] as Array<{ event: string; payload: unknown }>,
    audiences: {} as Record<string, number[] | Error>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return {
        ...actual,
        supabase: { from: (t: string) => (h.db.client as { from: (t: string) => unknown }).from(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
        broadcastToOrg: vi.fn(async (_org: string, event: string, payload: unknown) => { h.broadcasts.push({ event, payload }); }),
    };
});
vi.mock('../lib/db/notificationAudience', () => ({
    resolveAudience: vi.fn(async (_org: string, to: Record<string, unknown>) => {
        const key = JSON.stringify(to);
        const answer = h.audiences[key];
        if (answer instanceof Error) throw answer;
        return answer ?? [];
    }),
}));
vi.mock('../lib/pushTransport', () => ({
    deliverPush: vi.fn(async () => ({ byUser: new Map(), unreadUserIds: [] })),
    loadRecipientProfiles: vi.fn(async () => new Map()),
}));

const { notify, resolveNotifications } = await import('../lib/db/notifications');

const ORG = 'org-1';
const signals = () => h.broadcasts.filter((b) => b.event === 'notification_update').map((b) => (b.payload as { targetUserIds: number[] }).targetUserIds);
const CLEARED = { users: [3] };
const ALL_VERIFIERS = { permission: 'intel:verify' };

beforeEach(() => {
    h.db.reset();
    h.broadcasts = [];
    h.audiences = { [JSON.stringify(CLEARED)]: [3], [JSON.stringify(ALL_VERIFIERS)]: [1, 2, 3, 4] };
});

const base = { organizationId: ORG, to: CLEARED, kind: 'fyi' as const, category: 'work' as const, type: 'intel_pattern', title: 'A pattern was tripped', push: false as const };

describe('what the one signal names', () => {
    it('by default, the recipients (unchanged)', async () => {
        await notify(base);
        expect(signals()).toEqual([[3]]);
    });

    it("'audience': the whole permission audience, so the socket never learns which of them were told", async () => {
        const out = await notify({ ...base, signal: 'audience', signalAudience: ALL_VERIFIERS });
        expect(out.recipientIds).toEqual([3]);
        expect(h.db.rows('notifications').map((r) => r.user_id)).toEqual([3]);
        expect(signals()).toEqual([[1, 2, 3, 4]]);
    });

    it("'none': rows are written, nothing is signalled", async () => {
        await notify({ ...base, signal: 'none' });
        expect(h.db.rows('notifications')).toHaveLength(1);
        expect(signals()).toEqual([]);
    });

    it('an audience that cannot be read sends nothing, never the recipients in its place', async () => {
        h.audiences[JSON.stringify(ALL_VERIFIERS)] = new Error('timeout');
        await notify({ ...base, signal: 'audience', signalAudience: ALL_VERIFIERS });
        expect(h.db.rows('notifications')).toHaveLength(1);
        expect(signals()).toEqual([]);
    });

    it('a recipient outside the audience is not named on their own', async () => {
        h.audiences[JSON.stringify(CLEARED)] = [3, 9];
        await notify({ ...base, signal: 'audience', signalAudience: ALL_VERIFIERS });
        expect(signals()).toEqual([[1, 2, 3, 4]]);
    });

    it('a caller bug is refused before anything is written: an unknown signal, or an audience signal with no audience', async () => {
        await expect(notify({ ...base, signal: 'everyone' as never })).rejects.toThrow('notify: unknown signal');
        await expect(notify({ ...base, signal: 'audience' })).rejects.toThrow('notify: an audience signal needs its signalAudience');
        expect(h.db.rows('notifications')).toHaveLength(0);
    });
});

// An owed-work opening written to the verifiers LESS the asker, or to the cleared officers alone, makes its rows'
// recipients a statement. A resolve may name the opening's permission audience.
describe("what a resolve's signal names", () => {
    const seedAction = (userId: number) => h.db.rows('notifications').push({
        id: 100 + userId, organization_id: ORG, user_id: userId, kind: 'action', source: 'intel_eyes', source_id: 'e-1',
        type: 'intel_eyes', resolved_at: null, resolved_by: null, read: false, created_at: '2026-10-14T00:00:00.000Z',
    });
    beforeEach(() => { [1, 2, 4].forEach(seedAction); }); // the verifiers [1, 2, 3, 4] less the asker, 3

    const input = { organizationId: ORG, source: 'intel_eyes', sourceId: 'e-1', resolvedBy: { by: 'user' as const, userId: 1 }, scope: 'group' as const };

    it("'audience' with a signalAudience: the whole permission audience, so the asker is not named by omission", async () => {
        await resolveNotifications({ ...input, signal: 'audience', signalAudience: ALL_VERIFIERS });
        expect(h.db.rows('notifications').every((r) => r.resolved_at !== null)).toBe(true);
        expect(signals()).toEqual([[1, 2, 3, 4]]);
    });

    it("'audience' without one: the subject's recipients, as before", async () => {
        await resolveNotifications({ ...input, signal: 'audience' });
        expect(signals()).toEqual([[1, 2, 4]]);
    });

    it('an audience that cannot be read sends nothing; a signalAudience with another signal is a caller bug', async () => {
        h.audiences[JSON.stringify(ALL_VERIFIERS)] = new Error('timeout');
        await resolveNotifications({ ...input, signal: 'audience', signalAudience: ALL_VERIFIERS });
        expect(signals()).toEqual([]);
        await expect(resolveNotifications({ ...input, signal: 'resolved', signalAudience: ALL_VERIFIERS })).rejects.toThrow('a signalAudience needs signal audience');
    });
});
