// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { capturedRealtimeSignals } from './helpers/realtimeCapture';

// A departing caseworker's open cases are released even when a step fails: over the REAL postgrest-js client and a fetch
// stub as the database, a failed "Released" line never stops the release, and a page whose update failed (or committed and
// lost its answer) is stepped past, so the later pages are still released and the failure names how many were in it. Only
// a failed page read stops the loop.

const ORG = '00000000-0000-4000-8000-000000000001';
const OWNER = 42;

const h = vi.hoisted(() => ({
    apps: [] as Array<{ id: string; organization_id: string; assigned_recruiter_id: number | null; outcome: string | null; sensitivity: string }>,
    logs: [] as Array<Record<string, unknown>>,
    failLogAt: -1,
    logAttempts: 0,
    reads: 0,
    failReadAt: -1,
    patches: 0,
    /** The update commits, then its answer is lost (a gateway timeout). */
    losePatchAt: -1,
    /** The update fails before it changes anything (a statement timeout). */
    failPatchAt: -1,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { PostgrestClient: Client } = await import('@supabase/postgrest-js');
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const timeout = () => json({ code: '57014', message: 'canceling statement due to statement timeout' }, 500);
    const fetchStub = async (input: unknown, init?: RequestInit) => {
        const u = new URL(String(input));
        const method = init?.method ?? 'GET';
        if (u.pathname.endsWith('/hr_application_logs')) {
            h.logAttempts += 1;
            if (h.logAttempts === h.failLogAt) return timeout();
            const row = { id: `log-${h.logs.length + 1}`, ...(JSON.parse(String(init?.body)) as Record<string, unknown>) };
            h.logs.push(row);
            return json({ id: row.id }, 201);
        }
        const idParam = u.searchParams.get('id') ?? '';
        const inList = idParam.startsWith('in.(') ? idParam.slice(4, -1).split(',') : null;
        const gt = idParam.startsWith('gt.') ? idParam.slice(3) : null;
        const org = (u.searchParams.get('organization_id') ?? '').replace(/^eq\./, '');
        const owner = Number((u.searchParams.get('assigned_recruiter_id') ?? '').replace(/^eq\./, ''));
        if (method === 'GET') {
            h.reads += 1;
            if (h.reads === h.failReadAt) return timeout();
        }
        if (method === 'PATCH') {
            h.patches += 1;
            if (h.patches === h.failPatchAt) return timeout();
        }
        let hit = h.apps
            .filter((r) => r.organization_id === org && r.assigned_recruiter_id === owner && (r.outcome === null || r.outcome === 'referred_command'))
            .filter((r) => gt === null || r.id > gt)
            .filter((r) => inList === null || inList.includes(r.id))
            .sort((a, b) => (a.id < b.id ? -1 : 1));
        if (method === 'PATCH') for (const r of hit) Object.assign(r, JSON.parse(String(init?.body)));
        if (method === 'PATCH' && h.patches === h.losePatchAt) return new Response('<html>504</html>', { status: 504, headers: { 'content-type': 'text/html' } });
        hit = hit.slice(0, Math.min(Number(u.searchParams.get('limit') ?? '1000'), 1000));
        return json(hit.map((r) => (method === 'PATCH' ? { id: r.id, sensitivity: r.sensitivity } : { id: r.id })));
    };
    return {
        supabase: new Client('https://abcdefghijklmnopqrst.supabase.co/rest/v1', { fetch: fetchStub as typeof fetch }),
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const { releaseCasesOf, CASE_RELEASED_MESSAGE } = await import('../lib/db/hrCases');

const seed = (n: number) => {
    h.apps = Array.from({ length: n }, () => ({ id: randomUUID(), organization_id: ORG, assigned_recruiter_id: OWNER, outcome: null, sensitivity: 'routine' }));
};
const byId = () => [...h.apps].sort((a, b) => (a.id < b.id ? -1 : 1));
const stillOwned = () => h.apps.filter((r) => r.assigned_recruiter_id === OWNER);
const signals = () => capturedRealtimeSignals().filter((s) => s.event === 'hr_update').length;

beforeEach(() => {
    h.logs = []; h.failLogAt = -1; h.logAttempts = 0; h.reads = 0; h.failReadAt = -1;
    h.patches = 0; h.losePatchAt = -1; h.failPatchAt = -1;
});

describe('a release that hits a failure goes on', () => {
    it('150 open cases, the 3rd "Released" line fails: every case released, the other 149 lined, 150 signals', async () => {
        seed(150);
        h.failLogAt = 3;
        expect(await releaseCasesOf(ORG, OWNER)).toBe(150);
        expect(stillOwned()).toHaveLength(0);
        expect(h.logs).toHaveLength(149);
        expect(h.logs.every((l) => l.message === CASE_RELEASED_MESSAGE)).toBe(true);
        expect(signals()).toBe(150);
    });

    it('a page update that committed but lost its answer: the later pages are released, and the failure names the page', async () => {
        seed(250);
        h.losePatchAt = 1;
        await expect(releaseCasesOf(ORG, OWNER)).rejects.toThrow(/100 open cases were in pages whose release failed \(150 released\)/);
        expect(stillOwned()).toHaveLength(0);
        // The later pages got their lines; the first page's answer was lost, so none were written for it.
        const firstPage = new Set(byId().slice(0, 100).map((r) => r.id));
        expect(h.logs).toHaveLength(150);
        expect(h.logs.some((l) => firstPage.has(String(l.application_id)))).toBe(false);
        expect(signals()).toBe(150);
    });

    it('a page update that failed before it changed anything: that page alone stays, the pages after it are released', async () => {
        seed(250);
        h.failPatchAt = 2;
        await expect(releaseCasesOf(ORG, OWNER)).rejects.toThrow(/100 open cases were in pages whose release failed \(150 released\)/);
        const secondPage = byId().slice(100, 200).map((r) => r.id);
        expect(stillOwned().map((r) => r.id).sort()).toEqual([...secondPage].sort());
        expect(h.logs).toHaveLength(150);
        expect(signals()).toBe(150);
    });

    it('a failed page read stops it: the pages before it stay released, nothing after it is touched', async () => {
        seed(250);
        h.failReadAt = 2;
        await expect(releaseCasesOf(ORG, OWNER)).rejects.toThrow('releaseCasesOf: 57014');
        expect(stillOwned()).toHaveLength(150);
        expect(h.logs).toHaveLength(100);
        expect(h.patches).toBe(1);
    });

    it('two releases at once for the same owner: every case released and lined exactly once', async () => {
        seed(450);
        const [a, b] = await Promise.all([releaseCasesOf(ORG, OWNER), releaseCasesOf(ORG, OWNER)]);
        const ids = h.logs.map((l) => l.application_id);
        expect(a + b).toBe(450);
        expect(ids).toHaveLength(450);
        expect(new Set(ids).size).toBe(450);
        expect(stillOwned()).toHaveLength(0);
    });
});
