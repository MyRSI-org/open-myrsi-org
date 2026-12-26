import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Unit posts are bounded, and the unit gate fails CLOSED
// =============================================================================
//   - createUnitPost took any body: empty, whitespace, megabytes. Now 1–2,000 characters after
//     trimming, refused (never cut) in words before anything is written.
//   - assertUnitAccess returned early — every door open — on a missing unit or viewer id, and
//     soft-failed OPEN on 42703 (a pre-migration `is_restricted`). Both now refuse; a read error
//     refuses; the org boundary and the restriction come from ONE org-scoped read.
// Executed through the REAL handlers (api/actions/user.ts) over the constraint-true row store.

import type { Store } from './fixtures/personnelStore';

const h = vi.hoisted(() => ({ store: null as unknown as Store }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeStore } = await import('./fixtures/personnelStore');
    h.store = makeStore();
    return {
        supabase: h.store.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

import { userActions } from '../api/actions/user';
import { assertUnitAccess, createUnitPost, UNIT_POST_MAX, UNIT_POST_BOUNDS } from '../lib/db/system';
import { SecurityDenial } from '../lib/errors';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const MEMBER = 10;     // in Open (100)
const OUTSIDER = 11;   // in no unit
const CLOSED_LEAD = 12; // leads Closed (200) while sitting in Open (100)
const CLOSED_MEMBER = 13; // in Closed (200)

beforeEach(() => {
    h.store.reset({
        users: [
            { id: MEMBER, organization_id: ORG, role_id: 2, deleted_at: null, unit_id: 100, name: 'M', rsi_handle: 'm' },
            { id: OUTSIDER, organization_id: ORG, role_id: 2, deleted_at: null, unit_id: null, name: 'O', rsi_handle: 'o' },
            { id: CLOSED_LEAD, organization_id: ORG, role_id: 2, deleted_at: null, unit_id: 100, name: 'L', rsi_handle: 'l' },
            { id: CLOSED_MEMBER, organization_id: ORG, role_id: 2, deleted_at: null, unit_id: 200, name: 'C', rsi_handle: 'c' },
        ],
        units: [
            { id: 100, organization_id: ORG, name: 'Open', is_restricted: false },
            { id: 200, organization_id: ORG, name: 'Closed', is_restricted: true, leader_id: CLOSED_LEAD },
            { id: 900, organization_id: OTHER, name: 'Theirs', is_restricted: false },
        ],
        unit_posts: [],
    });
});

const posts = () => h.store.rows.unit_posts;
const post = (unitId: unknown, userId: unknown, content: unknown) =>
    userActions['unit:create_post']({ unitId: unitId as number, userId: userId as number, content: content as string, organizationId: ORG });

describe('a unit post is 1–2,000 characters', () => {
    it.each([['empty', ''], ['whitespace', '  \n\t  '], ['not text', 42]])('%s is refused in words, nothing written', async (_l, content) => {
        await expect(post(100, MEMBER, content)).rejects.toThrow(UNIT_POST_BOUNDS);
        expect(posts()).toHaveLength(0);
    });

    it('over 2,000 is refused (never cut); exactly 2,000 characters — counted as characters — is kept whole', async () => {
        await expect(post(100, MEMBER, 'x'.repeat(UNIT_POST_MAX + 1))).rejects.toThrow(UNIT_POST_BOUNDS);
        expect(posts()).toHaveLength(0);
        const atCap = '🛰'.repeat(UNIT_POST_MAX);
        await post(100, MEMBER, atCap);
        expect(posts()[0].content).toBe(atCap);
    });

    it('the stored body is trimmed', async () => {
        await post(100, MEMBER, '   Wheels up at 2000.  ');
        expect(posts()[0]).toMatchObject({ unit_id: 100, author_id: MEMBER, content: 'Wheels up at 2000.' });
    });

    it('a NUL is refused (Postgres text cannot hold it)', async () => {
        await expect(createUnitPost(100, MEMBER, `a${String.fromCharCode(0)}b`, ORG)).rejects.toThrow(UNIT_POST_BOUNDS);
    });

    it('a post into another org\'s unit is a cross-org denial', async () => {
        await expect(post(900, MEMBER, 'hello')).rejects.toBeInstanceOf(SecurityDenial);
        expect(posts()).toHaveLength(0);
    });
});

describe('assertUnitAccess fails closed', () => {
    it('an open unit admits any member of the org', async () => {
        await expect(assertUnitAccess(100, OUTSIDER, ORG)).resolves.toBeUndefined();
    });

    it('a restricted unit admits its own member', async () => {
        h.store.rows.users.find((u) => u.id === OUTSIDER)!.unit_id = 200;
        await expect(assertUnitAccess(200, OUTSIDER, ORG)).resolves.toBeUndefined();
        await post(200, OUTSIDER, 'On it.');
        expect(posts()).toHaveLength(1);
    });

    it('a restricted unit refuses a non-member (and the post handler writes nothing)', async () => {
        await expect(assertUnitAccess(200, OUTSIDER, ORG)).rejects.toThrow('This unit is restricted to its members.');
        await expect(post(200, OUTSIDER, 'hello')).rejects.toThrow('This unit is restricted to its members.');
        expect(posts()).toHaveLength(0);
    });

    it.each([
        ['no unit id', undefined, MEMBER, 'Invalid unit.'],
        ['a zero unit id', 0, MEMBER, 'Invalid unit.'],
        ['no viewer id', 200, undefined, 'viewerUserId is required'],
        ['a zero viewer id', 200, 0, 'viewerUserId is required'],
    ])('%s REFUSES (it used to return early, admitting)', async (_l, unitId, viewer, words) => {
        await expect(assertUnitAccess(unitId as number, viewer as number, ORG)).rejects.toThrow(words);
    });

    it('no org refuses', async () => {
        await expect(assertUnitAccess(100, MEMBER, undefined)).rejects.toThrow(/organizationId is required/);
    });

    it('a pre-migration 42703 on is_restricted REFUSES (the soft-fail open is gone), and so does any read error', async () => {
        h.store.fail((c) => (c.table === 'units' ? { code: '42703', message: 'column units.is_restricted does not exist' } : null));
        await expect(assertUnitAccess(200, OUTSIDER, ORG)).rejects.toThrow("This unit couldn't be checked. Try again.");
        await expect(assertUnitAccess(100, OUTSIDER, ORG)).rejects.toThrow("This unit couldn't be checked. Try again.");
        h.store.fail((c) => (c.table === 'units' ? { code: '57P01', message: 'down' } : null));
        await expect(assertUnitAccess(100, MEMBER, ORG)).rejects.toThrow("This unit couldn't be checked. Try again.");
    });

    it('the org boundary and the restriction are ONE org-scoped read', async () => {
        await assertUnitAccess(100, MEMBER, ORG);
        const reads = h.store.calls.filter((c) => c.table === 'units');
        expect(reads).toHaveLength(1);
        expect(reads[0].preds).toEqual([{ op: 'eq', col: 'id', val: 100 }, { op: 'eq', col: 'organization_id', val: ORG }]);
    });

    it('another org\'s unit is a cross-org denial', async () => {
        await expect(assertUnitAccess(900, MEMBER, ORG)).rejects.toBeInstanceOf(SecurityDenial);
    });

    it('unit:get_feed with no unit id refuses before any read', async () => {
        await expect(userActions['unit:get_feed']({ unitId: undefined as unknown as number, userId: MEMBER, organizationId: ORG })).rejects.toThrow('Invalid unit.');
        expect(h.store.calls).toHaveLength(0);
    });

    it('A failed read of a restricted unit\'s MEMBER is "couldn\'t be checked", never "restricted to its members"', async () => {
        h.store.fail((c) => (c.table === 'users' && c.verb === 'select' ? { code: '57P01', message: 'down' } : null));
        const err = await userActions['unit:get_feed']({ unitId: 200, userId: CLOSED_MEMBER, organizationId: ORG }).then(() => null, (e: unknown) => e);
        expect((err as Error).message).toBe("This unit couldn't be checked. Try again.");
        expect((err as { code?: string }).code).not.toBe('UNIT_RESTRICTED');
        expect(err).not.toBeInstanceOf(SecurityDenial);
    });
});

// Fold 3: a unit's lead is let into its posts even when they sit in another unit. The lead is
// chosen by an admin, so nobody new gets in; the radio net stays membership-only (lib/radio.ts).
describe('The lead of a restricted unit, sitting in another unit', () => {
    it('reads the feed, posts, and deletes a member\'s post there', async () => {
        h.store.rows.unit_posts.push({ id: '00000000-0000-4000-8000-000000000777', unit_id: 200, author_id: CLOSED_MEMBER, content: 'Mine', created_at: '2026-09-27T10:00:00.000Z', pinned: false });
        await expect(assertUnitAccess(200, CLOSED_LEAD, ORG)).resolves.toBeUndefined();
        const feed = await userActions['unit:get_feed']({ unitId: 200, userId: CLOSED_LEAD, organizationId: ORG });
        expect(feed.map((p) => p.id)).toEqual(['00000000-0000-4000-8000-000000000777']);
        await userActions['unit:create_post']({ unitId: 200, userId: CLOSED_LEAD, content: 'Briefing at 20:00.', organizationId: ORG });
        expect(posts().some((p) => p.author_id === CLOSED_LEAD && p.unit_id === 200)).toBe(true);
        await userActions['unit:delete_post']({ postId: '00000000-0000-4000-8000-000000000777', unitId: 200, userId: CLOSED_LEAD, organizationId: ORG, user: { permissions: [] } } as never);
        expect(posts().some((p) => p.id === '00000000-0000-4000-8000-000000000777')).toBe(false);
    });

    it('a non-member who does not lead it is still refused', async () => {
        await expect(assertUnitAccess(200, MEMBER, ORG)).rejects.toThrow('This unit is restricted to its members.');
    });

    it('leading one restricted unit opens no other', async () => {
        h.store.rows.units.push({ id: 300, organization_id: ORG, name: 'Other closed', is_restricted: true, leader_id: MEMBER });
        await expect(assertUnitAccess(300, CLOSED_LEAD, ORG)).rejects.toThrow('This unit is restricted to its members.');
    });
});

// Fold 3 (FX-mech): a failed unit read says so. The feed used to come back empty ("No posts yet."), a
// failed unit read was a false cross-org SecurityDenial (with an audit record), and a failed post read
// in a delete reported success for a delete that did nothing.
describe('a failed unit read says so', () => {
    it('a failed feed read rejects in words (it used to resolve [])', async () => {
        h.store.fail((c) => (c.table === 'unit_posts' && c.verb === 'select' ? { code: '57P01', message: 'down' } : null));
        await expect(userActions['unit:get_feed']({ unitId: 100, userId: MEMBER, organizationId: ORG })).rejects.toThrow("Couldn't load the posts. Try again.");
    });

    it('a failed in-org read of the unit is words, not a SecurityDenial, and nothing is written', async () => {
        // assertUnitAccess's own read (id, is_restricted, leader_id) passes; the post path's in-org check (id) fails.
        h.store.fail((c) => (c.table === 'units' && c.verb === 'select' && c.columns === 'id' ? { code: '57P01', message: 'down' } : null));
        const err = await post(100, MEMBER, 'hello').then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).toBe("This unit couldn't be checked. Try again.");
        expect(posts()).toHaveLength(0);
        const feedErr = await userActions['unit:get_feed']({ unitId: 100, userId: MEMBER, organizationId: ORG }).then(() => null, (e: unknown) => e);
        expect(feedErr).not.toBeInstanceOf(SecurityDenial);
        expect((feedErr as Error).message).toBe("This unit couldn't be checked. Try again.");
    });

    it('a failed post read in a delete rejects, and the post is still there', async () => {
        h.store.rows.unit_posts.push({ id: '00000000-0000-4000-8000-000000000778', unit_id: 100, author_id: MEMBER, content: 'x', created_at: '2026-09-27T10:00:00.000Z', pinned: false });
        h.store.fail((c) => (c.table === 'unit_posts' && c.verb === 'select' ? { code: '57P01', message: 'down' } : null));
        await expect(userActions['unit:delete_post']({ postId: '00000000-0000-4000-8000-000000000778', unitId: 100, userId: MEMBER, organizationId: ORG, user: { permissions: [] } } as never))
            .rejects.toThrow("This post couldn't be deleted. Try again.");
        expect(posts()).toHaveLength(1);
    });

    it('a failed read of the post through its unit is words, not a SecurityDenial, and the post is still there', async () => {
        h.store.rows.unit_posts.push({ id: '00000000-0000-4000-8000-000000000779', unit_id: 100, author_id: MEMBER, content: 'x', created_at: '2026-09-27T10:00:00.000Z', pinned: false });
        h.store.fail((c) => (c.table === 'unit_posts' && c.verb === 'select' && String(c.columns).includes('unit:units') ? { code: '57P01', message: 'down' } : null));
        const err = await userActions['unit:delete_post']({ postId: '00000000-0000-4000-8000-000000000779', unitId: 100, userId: MEMBER, organizationId: ORG, user: { permissions: [] } } as never)
            .then(() => null, (e: unknown) => e);
        expect(err).not.toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).toBe("This post couldn't be deleted. Try again.");
        expect(posts()).toHaveLength(1);
    });
});
