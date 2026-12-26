// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// hr:add_log answers success only when its line is on the file: the insert failing or refused is an error in our words
// (never the database's), and a landing insert writes as today.

const h = vi.hoisted(() => ({
    inserted: [] as Array<Record<string, unknown>>,
    insertError: null as null | { code: string; message: string },
}));

vi.mock('../lib/supabaseServer.js', () => {
    const from = (table: string) => {
        let insert: Record<string, unknown> | null = null;
        const b: Record<string, unknown> = {
            select: () => b,
            eq: () => b,
            insert: (row: Record<string, unknown>) => { insert = row; return b; },
            then: (f: (v: unknown) => unknown, r?: (e: unknown) => unknown) => {
                if (table === 'hr_applications') return Promise.resolve({ count: 1, data: null, error: null }).then(f, r);
                if (table === 'hr_application_logs' && insert) {
                    if (h.insertError) return Promise.resolve({ data: null, error: h.insertError }).then(f, r);
                    h.inserted.push(insert);
                    return Promise.resolve({ data: null, error: null }).then(f, r);
                }
                return Promise.resolve({ data: [], error: null }).then(f, r);
            },
        };
        return b;
    };
    return { supabase: { from }, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});

const { addApplicationLog } = await import('../lib/db/hr');
const ORG = 'org-a';

beforeEach(() => { h.inserted = []; h.insertError = null; });

describe("an application's log line", () => {
    it('the insert failing: the act is refused in our words, not answered success', async () => {
        h.insertError = { code: '42501', message: 'new row violates row-level security policy for table "hr_application_logs"' };
        await expect(addApplicationLog('app-1', 'note', 'Called the applicant.', 7, ORG)).rejects.toThrow('Failed to add the log entry');
        expect(h.inserted).toEqual([]);
    });

    it('landing: written as today', async () => {
        await expect(addApplicationLog('app-1', 'note', 'Called the applicant.', 7, ORG)).resolves.toBeUndefined();
        expect(h.inserted).toEqual([{ organization_id: ORG, application_id: 'app-1', user_id: 7, action_type: 'note', message: 'Called the applicant.' }]);
    });
});
