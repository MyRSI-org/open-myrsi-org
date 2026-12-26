// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// hr:delete_job is kept for a vacancy no application names. While a case names it (hr_applications.vacancy_id) or a
// v15 job application does (hr_job_applications.job_id), the delete is refused 409 IN WORDS, "Applications name this
// vacancy. Close it instead.", and nothing is deleted. Another org's vacancy is a cross-org denial; a count that
// cannot be read refuses, never reads as none.
// =============================================================================

import type { ConsoleDb } from './fixtures/consoleDb';

const h = vi.hoisted(() => ({ db: null as unknown as ConsoleDb }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => k === 'channel'
            ? (name: string) => ({ httpSend: async (event: string, payload: unknown) => { h.db.broadcasts.push({ channel: name, event, payload }); return { success: true }; } })
            : k === 'removeChannel' ? () => undefined : (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToPermission: async () => undefined }));

import { makeConsoleDb } from './fixtures/consoleDb';
import { deleteJobPosting } from '../lib/db/hr';
import { VACANCY_NAMED_WORDS } from '../lib/vacancies';
import { RenderableDenial, SecurityDenial } from '../lib/errors';

const ORG = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000b2';
const V1 = '11111111-1111-4111-8111-111111111111';
const V2 = '22222222-2222-4222-8222-222222222222';
const THEIRS = '99999999-9999-4999-8999-999999999999';

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.db.broadcasts.push(asSent(s)); });

beforeEach(() => {
    h.db = makeConsoleDb({
        hr_job_postings: [
            { id: V1, organization_id: ORG, position_id: null, status: 'Closed', title: 'Named' },
            { id: V2, organization_id: ORG, position_id: null, status: 'Draft', title: 'Unnamed' },
            { id: THEIRS, organization_id: OTHER, position_id: null, status: 'Draft', title: 'Theirs' },
        ],
        hr_applications: [],
        hr_job_applications: [],
    });
});

const caught = async (p: Promise<unknown>): Promise<unknown> => { try { await p; } catch (e) { return e; } return null; };
const refusedNamed = (e: unknown, applications: number) => {
    expect(e).toBeInstanceOf(RenderableDenial);
    const d = e as RenderableDenial;
    expect(d.message).toBe('Applications name this vacancy. Close it instead.');
    expect(VACANCY_NAMED_WORDS).toBe(d.message);
    expect(d.httpStatus).toBe(409);
    expect(d.clientCode).toBe('VACANCY_NAMED');
    expect(d.clientData).toEqual({ applications });
};

describe('hr:delete_job — 409 in words while an application names the vacancy', () => {
    it('a case naming it refuses the delete; the vacancy stays', async () => {
        h.db.tables.hr_applications.push({ id: 'c1', organization_id: ORG, vacancy_id: V1, kind: 'application' });
        refusedNamed(await caught(deleteJobPosting(V1, ORG)), 1);
        expect(h.db.writes('hr_job_postings')).toEqual([]);
        expect(h.db.rows('hr_job_postings').map((r) => r.id)).toContain(V1);
    });

    it('a v15 job application naming it refuses the delete too (counted with the cases)', async () => {
        h.db.tables.hr_job_applications.push({ id: 'j1', job_id: V1, applicant_id: 5 }, { id: 'j2', job_id: V1, applicant_id: 6 });
        h.db.tables.hr_applications.push({ id: 'c1', organization_id: ORG, vacancy_id: V1, kind: 'application' });
        refusedNamed(await caught(deleteJobPosting(V1, ORG)), 3);
        expect(h.db.writes('hr_job_postings')).toEqual([]);
    });

    it('another vacancy\'s applications do not block this one: it is deleted', async () => {
        h.db.tables.hr_applications.push({ id: 'c1', organization_id: ORG, vacancy_id: V1, kind: 'application' });
        await deleteJobPosting(V2, ORG);
        expect(h.db.rows('hr_job_postings').map((r) => r.id)).not.toContain(V2);
        expect(h.db.rows('hr_job_postings').map((r) => r.id)).toContain(V1);
    });

    it('another org\'s vacancy, or a malformed id, is a cross-org denial and nothing is deleted', async () => {
        for (const id of [THEIRS, 'not-a-uuid']) {
            const e = await caught(deleteJobPosting(id, ORG));
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).not.toBeInstanceOf(RenderableDenial);
            expect((e as SecurityDenial).auditEvent).toBe('authz.cross_org.denied');
        }
        expect(h.db.writes('hr_job_postings')).toEqual([]);
    });

    it('a count that cannot be read refuses the delete in words, never as nobody', async () => {
        h.db.fail = (call) => (call.table === 'hr_job_applications' ? { code: '57014', message: 'canceling statement' } : null);
        const e = await caught(deleteJobPosting(V2, ORG));
        expect((e as Error).message).toBe("This couldn't be checked. Try again.");
        expect(h.db.writes('hr_job_postings')).toEqual([]);
    });
});
