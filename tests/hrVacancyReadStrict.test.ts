// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A failed vacancy read was [] inside an hr answer the client takes as read, so the gazette and the console said there were
// no vacancies. getJobPostings reads strictly now, as its two configuration siblings: a failed read fails the hr answer
// whole (the documented rule for a configuration read); a table not migrated yet is still none. The REAL getHRState.
// =============================================================================

const h = vi.hoisted(() => ({ failing: null as null | { table: string; error: { code: string; message: string } } }));

vi.mock('../lib/supabaseServer.js', () => {
    const from = (table: string) => {
        const answer = () => (h.failing?.table === table ? { data: null, error: h.failing.error } : { data: [], error: null });
        const b: Record<string, unknown> = new Proxy({}, {
            get(_t, prop: string) {
                if (prop === 'then') return (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(answer()).then(resolve, reject);
                if (prop === 'single' || prop === 'maybeSingle') return async () => ({ data: null, error: null });
                return () => b;
            },
        });
        return b;
    };
    return {
        supabase: { from, rpc: async () => ({ data: null, error: null }) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const { getHRState, getJobPostings } = await import('../lib/db/hr');

const ORG = '11111111-1111-4111-8111-111111111111';
const RECRUITER = { id: 1, permissions: ['hr:view', 'hr:recruiter', 'hr:manage'] };

beforeEach(() => { h.failing = null; });

describe('the vacancy read is strict', () => {
    it.each([['an unidentified caller', undefined], ['a recruiter', RECRUITER]])('getHRState for %s rejects when the vacancies cannot be read; it never answers jobs: []', async (_n, requester) => {
        h.failing = { table: 'hr_job_postings', error: { code: '57014', message: 'canceling statement due to statement timeout' } };
        await expect(getHRState(ORG, requester as never)).rejects.toThrow('Failed to fetch job gazette');
    });

    it('getJobPostings throws our words over a PostgREST failure', async () => {
        h.failing = { table: 'hr_job_postings', error: { code: 'PGRST301', message: 'JWT expired' } };
        await expect(getJobPostings(ORG)).rejects.toThrow('Failed to fetch job gazette');
    });

    it('a table not migrated yet is still no vacancies, and a read that worked answers the hr slice', async () => {
        h.failing = { table: 'hr_job_postings', error: { code: '42P01', message: 'relation does not exist' } };
        await expect(getJobPostings(ORG)).resolves.toEqual([]);
        h.failing = null;
        await expect(getHRState(ORG, undefined)).resolves.toMatchObject({ hr: { jobs: [] } });
    });
});
