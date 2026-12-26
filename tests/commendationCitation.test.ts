import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A commendation carries its citation, and its errors are said
// =============================================================================
// user_commendations.reason is NOT NULL. A blank bulk citation used to reach the insert, fail there,
// and be counted as "skipped" (the modal advertised it as optional); a single award ignored its
// insert error and reported success; deleting an awarded catalogue item failed on its FK and still
// reported success. Executed over the constraint-true row store (NOT NULL, FK RESTRICT, column lists).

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
vi.mock('../lib/pushTransport.js', () => ({
    deliverPush: vi.fn(async () => undefined),
    loadRecipientProfiles: vi.fn(async () => new Map()),
}));

import { systemRoles } from './fixtures/personnelStore';
import { cache } from '../lib/cache';
import {
    awardCommendation, bulkAwardCommendation, revokeCommendation, deleteCommendation, citationOf,
    COMMENDATION_CITATION_MAX, CITATION_REQUIRED, CITATION_TOO_LONG, COMMENDATION_AWARDED_REFUSAL,
} from '../lib/db/system';
import { SecurityDenial } from '../lib/errors';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const OFFICER = 20;

beforeEach(() => {
    h.store.reset({
        roles: [...systemRoles(ORG, 1), ...systemRoles(OTHER, 11)],
        users: [
            { id: 10, organization_id: ORG, role_id: 2, deleted_at: null },
            { id: 11, organization_id: ORG, role_id: 2, deleted_at: null },
            { id: OFFICER, organization_id: ORG, role_id: 4, deleted_at: null },
            { id: 90, organization_id: OTHER, role_id: 12, deleted_at: null },
        ],
        commendations: [{ id: 7, organization_id: ORG, name: 'Rescue Star' }, { id: 8, organization_id: OTHER, name: 'Their Star' }, { id: 9, organization_id: ORG, name: 'Unawarded' }],
        user_commendations: [],
        notifications: [],
        member_record_events: [],
    });
    cache.clear();
});

const awards = () => h.store.rows.user_commendations;
const insertCalls = () => h.store.calls.filter((c) => c.table === 'user_commendations' && c.verb === 'insert');

describe('the citation is required and capped', () => {
    it.each([
        ['empty', ''], ['whitespace', '   \n\t '], ['null', null], ['a number', 42], ['NUL only', String.fromCharCode(0)],
    ])('a %s citation is refused in words — single and bulk — and nothing is written', async (_label, reason) => {
        await expect(awardCommendation(10, 7, reason as string, OFFICER, ORG)).rejects.toThrow(CITATION_REQUIRED);
        await expect(bulkAwardCommendation([10, 11], 7, reason as string | null, OFFICER, ORG)).rejects.toThrow(CITATION_REQUIRED);
        expect(insertCalls()).toHaveLength(0);
        expect(awards()).toHaveLength(0);
    });

    it('over the cap is refused, never truncated; exactly the cap (counted in characters) is kept whole', async () => {
        await expect(awardCommendation(10, 7, 'x'.repeat(COMMENDATION_CITATION_MAX + 1), OFFICER, ORG)).rejects.toThrow(CITATION_TOO_LONG);
        await expect(bulkAwardCommendation([10], 7, 'x'.repeat(COMMENDATION_CITATION_MAX + 1), OFFICER, ORG)).rejects.toThrow(CITATION_TOO_LONG);
        expect(awards()).toHaveLength(0);
        const atCap = '🎖'.repeat(COMMENDATION_CITATION_MAX);
        await awardCommendation(10, 7, atCap, OFFICER, ORG);
        expect(awards()[0].reason).toBe(atCap);
    });

    it('the stored citation is trimmed, with NUL and lone surrogates dropped', () => {
        expect(citationOf(`  For Yela.${String.fromCharCode(0)}  `)).toBe('For Yela.');
        expect(citationOf(`A${String.fromCharCode(0xdc00)}B`)).toBe('AB');
    });

    it('a single award writes the citation and its author', async () => {
        await awardCommendation(10, 7, '  For pulling three crews out of Yela.  ', OFFICER, ORG);
        expect(awards()).toEqual([expect.objectContaining({ user_id: 10, commendation_id: 7, reason: 'For pulling three crews out of Yela.', awarded_by: OFFICER })]);
    });
});

describe('errors are said, not swallowed', () => {
    it('a single award whose insert fails throws in words (it used to report success)', async () => {
        h.store.fail((c) => (c.table === 'user_commendations' && c.verb === 'insert' ? { code: '57P01', message: 'terminating connection' } : null));
        await expect(awardCommendation(10, 7, 'For Yela.', OFFICER, ORG)).rejects.toThrow('The commendation was not awarded.');
    });

    it('a bulk award is ONE insert: a failure writes nobody and throws in words (never "skipped")', async () => {
        h.store.fail((c) => (c.table === 'user_commendations' && c.verb === 'insert' ? { code: '57P01', message: 'terminating connection' } : null));
        await expect(bulkAwardCommendation([10, 11], 7, 'For Yela.', OFFICER, ORG)).rejects.toThrow('The commendations were not awarded.');
        expect(awards()).toHaveLength(0);
        expect(h.store.rows.notifications).toHaveLength(0);
    });

    it('a bulk award skips members outside the org, awards a duplicate id once, and counts honestly', async () => {
        const res = await bulkAwardCommendation([10, 10, 11, 90, 999], 7, 'For Yela.', OFFICER, ORG);
        expect(res).toEqual({ updated: 2, total: 5, skipped: 3 });
        expect(awards().map((a) => a.user_id).sort()).toEqual([10, 11]);
        expect(insertCalls()).toHaveLength(1);
    });

    it('a commendation from another org is refused as a cross-org denial (bulk and single)', async () => {
        await expect(bulkAwardCommendation([10], 8, 'For Yela.', OFFICER, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(awardCommendation(10, 8, 'For Yela.', OFFICER, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        expect(awards()).toHaveLength(0);
    });

    it('deleting an awarded catalogue item is refused in words (its awards hold it: FK 23503)', async () => {
        await awardCommendation(10, 7, 'For Yela.', OFFICER, ORG);
        await expect(deleteCommendation(7, ORG)).rejects.toThrow(COMMENDATION_AWARDED_REFUSAL);
        expect(h.store.rows.commendations.some((c) => c.id === 7)).toBe(true);
    });

    it('Postgres 18\'s code for the same refusal (23001) reads the same words', async () => {
        h.store.fail((c) => (c.table === 'commendations' && c.verb === 'delete' ? { code: '23001', message: 'restrict_violation' } : null));
        await expect(deleteCommendation(9, ORG)).rejects.toThrow(COMMENDATION_AWARDED_REFUSAL);
    });

    it('an unawarded item deletes; another org\'s id deletes nothing and answers the one 404', async () => {
        await deleteCommendation(9, ORG);
        expect(h.store.rows.commendations.some((c) => c.id === 9)).toBe(false);
        await expect(deleteCommendation(8, ORG)).rejects.toThrow('That is no longer available.');
        expect(h.store.rows.commendations.some((c) => c.id === 8)).toBe(true);
    });

    it('any other delete failure is said (it used to report success)', async () => {
        h.store.fail((c) => (c.table === 'commendations' && c.verb === 'delete' ? { code: '57P01', message: 'down' } : null));
        await expect(deleteCommendation(9, ORG)).rejects.toThrow('The commendation was not deleted.');
    });

    it('withdrawing another org\'s award is a cross-org denial and deletes nothing', async () => {
        h.store.rows.user_commendations.push({ id: 700, user_id: 90, commendation_id: 8, reason: 'x', awarded_by: 90 });
        await expect(revokeCommendation(700, ORG, OFFICER)).rejects.toBeInstanceOf(SecurityDenial);
        expect(awards()).toHaveLength(1);
        // Fold 3: no withdrawal line either, and the catalogue was never read (the denial comes first).
        expect(h.store.rows.member_record_events).toHaveLength(0);
        expect(h.store.calls.some((c) => c.table === 'commendations')).toBe(false);
    });

    it('a withdrawal whose delete fails throws in words, tells nobody and leaves no line', async () => {
        h.store.rows.user_commendations.push({ id: 701, user_id: 10, commendation_id: 7, reason: 'x', awarded_by: OFFICER });
        h.store.fail((c) => (c.table === 'user_commendations' && c.verb === 'delete' ? { code: '57P01', message: 'down' } : null));
        await expect(revokeCommendation(701, ORG, OFFICER)).rejects.toThrow('The commendation was not withdrawn.');
        expect(h.store.rows.notifications).toHaveLength(0);
        expect(h.store.rows.member_record_events).toHaveLength(0);
    });
});
