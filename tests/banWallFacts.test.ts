import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeRowStore, type RowStore } from './fixtures/upliftRowStore';

// =============================================================================
// The wall's facts (ban:my_notice → getBanNotice)
// =============================================================================
// The wall states what happened, who decided, when and for how long, and the appeal's state: when it was filed and
// decided and, for a declined appeal, the reason the appellant reads (its case's shown line, else the appeal's note,
// else "No reason recorded"). Facts only, each read from the server's own rows, in the org; a failed read throws.

const h = vi.hoisted(() => ({ store: null as unknown as { client: { from: (t: string) => unknown } } }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.store.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

const { getBanNotice, NO_DECLINE_REASON } = await import('../lib/db/bans');

const ORG = 'org-wall';
const DISCORD = '123456789012345';
const BANNED_AT = '2026-09-01T10:00:00.000Z';
const CASE = '00000000-0000-4000-8000-000000000001';
let store: RowStore;
const ban = (over: Record<string, unknown> = {}) => ({
    id: 70, organization_id: ORG, user_id: 7, discord_id: DISCORD, reason: 'Repeated no-shows', expires_at: null,
    banned_at: BANNED_AT, banned_by: 3, lifted_at: null, ...over,
});

beforeEach(() => {
    store = makeRowStore({
        organization_bans: [ban()],
        organization_ban_appeals: [],
        hr_applications: [],
        users: [
            { id: 3, organization_id: ORG, name: 'Officer Kane', display_name: 'Kane' },
            { id: 4, organization_id: 'org-other', name: 'Not here', display_name: null },
        ],
    });
    h.store = store as unknown as typeof h.store;
});

const appeal = (over: Record<string, unknown> = {}) => store.tables.organization_ban_appeals.push({
    id: 700, organization_id: ORG, ban_id: 70, status: 'pending', created_at: '2026-09-02T00:00:00.000Z', reviewed_at: null,
    review_note: null, case_id: null, ...over,
});

describe('banWallFacts', () => {
    it('the four facts: the reason, who decided (as the roster names them), when, and how long', async () => {
        const n = await getBanNotice(ORG, 7, DISCORD);
        expect(n).toMatchObject({ banId: 70, reason: 'Repeated no-shows', decidedBy: 'Kane', bannedAt: BANNED_AT, expiresAt: null });
        expect(n).toMatchObject({ appealStatus: null, canAppeal: true, appealedAt: null, appealDecidedAt: null, declineReason: null });
    });

    it('who decided is read in this org only: a placer from elsewhere, or none recorded, is null', async () => {
        store.tables.organization_bans[0].banned_by = 4;
        expect((await getBanNotice(ORG, 7, DISCORD))?.decidedBy).toBeNull();
        store.tables.organization_bans[0].banned_by = null;
        expect((await getBanNotice(ORG, 7, DISCORD))?.decidedBy).toBeNull();
    });

    it('a pending appeal: filed when, nothing decided, no reason, no second appeal', async () => {
        appeal();
        expect(await getBanNotice(ORG, 7, DISCORD)).toMatchObject({
            appealStatus: 'pending', canAppeal: false, appealedAt: '2026-09-02T00:00:00.000Z', appealDecidedAt: null, declineReason: null,
        });
    });

    it('a declined appeal names when it was decided and the reason the appellant reads; with none written, the words say so', async () => {
        appeal({ status: 'rejected', reviewed_at: '2026-09-05T00:00:00.000Z', review_note: '  The record stands.  ' });
        expect(await getBanNotice(ORG, 7, DISCORD)).toMatchObject({
            appealStatus: 'rejected', canAppeal: false, appealDecidedAt: '2026-09-05T00:00:00.000Z', declineReason: 'The record stands.',
        });
        store.tables.organization_ban_appeals[0].review_note = '';
        expect((await getBanNotice(ORG, 7, DISCORD))?.declineReason).toBe(NO_DECLINE_REASON);
    });

    it("an appeal decided as a case reads the case's shown line and date, in this org only", async () => {
        appeal({ status: 'rejected', reviewed_at: '2026-09-05T00:00:00.000Z', review_note: 'internal note', case_id: CASE });
        store.tables.hr_applications.push(
            { id: CASE, organization_id: ORG, outcome: 'appeal_declined', outcome_shown: 'The panel upheld the ban.', decided_at: '2026-09-06T00:00:00.000Z' },
        );
        expect(await getBanNotice(ORG, 7, DISCORD)).toMatchObject({
            declineReason: 'The panel upheld the ban.', appealDecidedAt: '2026-09-06T00:00:00.000Z',
        });
        store.tables.hr_applications[0].organization_id = 'org-other';
        expect((await getBanNotice(ORG, 7, DISCORD))?.declineReason).toBe('internal note');
    });

    it('not banned: no notice at all', async () => {
        store.tables.organization_bans[0].lifted_at = '2026-09-10T00:00:00.000Z';
        expect(await getBanNotice(ORG, 7, DISCORD)).toBeNull();
    });

    it('strict: a failed appeal or placer read throws, never a wall with a fact missing', async () => {
        store.fail = (c) => (c.table === 'organization_ban_appeals' ? { code: 'XX000', message: 'down' } : null);
        await expect(getBanNotice(ORG, 7, DISCORD)).rejects.toThrow();
        store.fail = (c) => (c.table === 'users' ? { code: 'XX000', message: 'down' } : null);
        await expect(getBanNotice(ORG, 7, DISCORD)).rejects.toThrow();
    });
});
