// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Admin > Bans names a judgment ("Removal recommended by judgment 2026-04") only while Government is on: switched off,
// or its switch unread, the answer is the empty map and no Government table is read.

const h = vi.hoisted(() => ({ govOn: true as boolean, reads: [] as string[] }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const rows: Record<string, Array<Record<string, unknown>>> = {
        government_judgments: [{ id: 'j1', case_id: 'k1', state: 'entered', organization_id: 'org-a' }],
        government_cases: [{ id: 'k1', organization_id: 'org-a', hearing_closed: false, ref_year: 2026, ref_seq: 4, referred_by_id: 9, putter_id: null, accused_id: 8, other_party_id: null, advocate_id: null, called_id: null, respondent_id: null }],
        government_case_bench: [],
    };
    const from = (table: string) => {
        h.reads.push(table);
        const b: Record<string, unknown> = {
            select: () => b, eq: () => b, in: () => b, is: () => b, order: () => b, limit: () => b,
            then: (f: (v: unknown) => unknown, r?: (e: unknown) => unknown) => Promise.resolve({ data: rows[table] ?? [], error: null }).then(f, r),
        };
        return b;
    };
    return { ...actual, supabase: { from }, isGovernmentEnabled: async () => h.govOn };
});

const { readableJudgmentRefs } = await import('../lib/db/government/reads/justice/judgmentRefs');
const viewer = { id: 1, permissions: ['gov:view'] };

beforeEach(() => { h.govOn = true; h.reads = []; });

describe('a judgment is named outside Government only while Government is on', () => {
    it('Government off: an empty map and no government_judgments read', async () => {
        h.govOn = false;
        const refs = await readableJudgmentRefs('org-a', viewer, ['j1']);
        expect(refs.size).toBe(0);
        expect(h.reads).toEqual([]);
    });

    it('Government on: named as today', async () => {
        const refs = await readableJudgmentRefs('org-a', viewer, ['j1']);
        expect(refs.get('j1')).toMatch(/^2026-0?4$/);
        expect(h.reads).toContain('government_judgments');
    });
});
