import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// An amend made while an advisory's review is due (its date passed, not yet flagged) can cross the 03:40 nightly's flag. Its
// conditional review write then misses (review_flagged_at moved), and the owed rows the nightly just wrote must stay owed:
// resolving them would leave the advisory flagged, its date past and owed to nobody, and the nightly never flags it again.
// The REAL amend runs against the row-store fake; the nightly's claim lands just before the amend's first warrants write.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb }));
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async () => 1),
}));
vi.mock('../lib/db/permissionHolders', () => ({ usersHoldingPermission: vi.fn(async () => ({ ids: [], saturated: false })) }));

const { amendAdvisory } = await import('../lib/db/intelAdvisories');
const { resolveNotifications } = await import('../lib/db/notifications');
const { ORG, HIGH, actor, seedWorld, subject, advisory } = await import('./fixtures/intelWorld');
const S1 = '00000000-0000-4000-8000-000000000101';
const A1 = '00000000-0000-4000-8000-000000000401';
const DUE = '2026-10-01T00:00:00.000Z';
const FLAGGED = '2026-11-21T03:40:00.000Z';
const adv = () => h.db.rows('warrants').find((w) => w.id === A1) as Record<string, unknown>;

beforeEach(() => {
    vi.mocked(resolveNotifications).mockClear();
    seedWorld(h.db, { intel_subjects: [subject(S1, 'Target')] });
    h.db.tables.warrants = [advisory(A1, S1, { review_due_at: DUE, review_flagged_at: null })];
});

describe('an amend of an advisory whose review is due', () => {
    it('the control: no nightly in between, the review moves on and its owed rows are resolved', async () => {
        await amendAdvisory(ORG, actor(HIGH), { advisoryId: A1, reason: 'Fired on a medevac twice.' });
        expect(adv().review_flagged_at).toBeNull();
        expect(adv().review_due_at).not.toBe(DUE);
        expect(vi.mocked(resolveNotifications)).toHaveBeenCalled();
    });

    it('crossing the nightly flag: the review stays flagged and owed, nothing resolved', async () => {
        let first = true;
        h.db.beforeWrite.push({ table: 'warrants', verb: 'update', run: () => {
            if (!first) return;
            first = false;
            Object.assign(adv(), { review_flagged_at: FLAGGED });
        } });
        await amendAdvisory(ORG, actor(HIGH), { advisoryId: A1, reason: 'Fired on a medevac twice.' });
        expect(adv()).toMatchObject({ review_flagged_at: FLAGGED, review_due_at: DUE });
        expect(vi.mocked(resolveNotifications)).not.toHaveBeenCalled();
    });

    it('already flagged when read: the amend moves the review on and resolves what was owed', async () => {
        adv().review_flagged_at = FLAGGED;
        await amendAdvisory(ORG, actor(HIGH), { advisoryId: A1, reason: 'Fired on a medevac twice.' });
        expect(adv().review_flagged_at).toBeNull();
        expect(vi.mocked(resolveNotifications)).toHaveBeenCalled();
    });
});
