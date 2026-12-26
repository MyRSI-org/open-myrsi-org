// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { capturedRealtimeSignals } from './helpers/realtimeCapture';
import { IN_LIST_CHUNK } from '../lib/db/exactReads';

// A departing caseworker's cases released in pages on the wire: the REAL postgrest-js builds every URL, over a fetch stub
// that models the API gateway (a URL past 16 KB answers 414, as Cloudflare's limit in front of the REST API does). The page
// update names its ids in the PATCH URL; case ids are uuids, so a page of 500 built a 19.7 KB URL, was refused, and not one
// of 1,200 cases was released (review MEDIUM). Held: no request carries more than IN_LIST_CHUNK ids or passes the limit,
// and every case is released with its line and its signal.

const URL_LIMIT = 16 * 1024;
const ORG = '00000000-0000-4000-8000-000000000001';
const OWNER = 42;

const h = vi.hoisted(() => ({
    apps: [] as Array<{ id: string; organization_id: string; assigned_recruiter_id: number | null; outcome: string | null; sensitivity: string }>,
    logs: [] as Array<Record<string, unknown>>,
    requests: [] as Array<{ method: string; length: number; ids: number }>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { PostgrestClient: Client } = await import('@supabase/postgrest-js');
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const fetchStub = async (input: unknown, init?: RequestInit) => {
        const raw = String(input);
        const method = init?.method ?? 'GET';
        const u = new URL(raw);
        const idParam = u.searchParams.get('id') ?? '';
        const inList = idParam.startsWith('in.(') ? idParam.slice(4, -1).split(',') : null;
        h.requests.push({ method, length: raw.length, ids: inList?.length ?? 0 });
        if (raw.length > URL_LIMIT) {
            return new Response('<html>414 Request-URI Too Large</html>', { status: 414, headers: { 'content-type': 'text/html' } });
        }
        if (u.pathname.endsWith('/hr_application_logs')) {
            const row = { id: `log-${h.logs.length + 1}`, ...(JSON.parse(String(init?.body)) as Record<string, unknown>) };
            h.logs.push(row);
            return json({ id: row.id }, 201);
        }
        const org = (u.searchParams.get('organization_id') ?? '').replace(/^eq\./, '');
        const owner = Number((u.searchParams.get('assigned_recruiter_id') ?? '').replace(/^eq\./, ''));
        const gt = idParam.startsWith('gt.') ? idParam.slice(3) : null;
        let hit = h.apps
            .filter((r) => r.organization_id === org && r.assigned_recruiter_id === owner && (r.outcome === null || r.outcome === 'referred_command'))
            .filter((r) => gt === null || r.id > gt)
            .filter((r) => inList === null || inList.includes(r.id))
            .sort((a, b) => (a.id < b.id ? -1 : 1));
        if (method === 'PATCH') for (const r of hit) Object.assign(r, JSON.parse(String(init?.body)));
        hit = hit.slice(0, Math.min(Number(u.searchParams.get('limit') ?? '1000'), 1000));
        return json(hit.map((r) => (method === 'PATCH' ? { id: r.id, sensitivity: r.sensitivity } : { id: r.id })));
    };
    return {
        supabase: new Client('https://abcdefghijklmnopqrst.supabase.co/rest/v1', { fetch: fetchStub as typeof fetch }),
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const { releaseCasesOf, CASE_RELEASED_MESSAGE } = await import('../lib/db/hrCases');

beforeEach(() => {
    h.logs = [];
    h.requests = [];
    h.apps = Array.from({ length: 1200 }, () => ({ id: randomUUID(), organization_id: ORG, assigned_recruiter_id: OWNER, outcome: null, sensitivity: 'routine' }));
});

describe('releasing a departing owner\'s cases, on the wire', () => {
    it('the stub refuses an overlong URL, so the limit is real here: 500 uuids in one update are refused', async () => {
        const ids = h.apps.slice(0, 500).map((r) => r.id);
        const { supabase } = await import('../lib/supabaseServer.js');
        const { error } = await supabase.from('hr_applications').update({ assigned_recruiter_id: null }).in('id', ids).select('id');
        expect(error).not.toBeNull();
        expect(h.requests.at(-1)?.length).toBeGreaterThan(URL_LIMIT);
    });

    it('1,200 open cases with uuid ids: every request under the limit and at most IN_LIST_CHUNK ids; all released, lined and signalled', async () => {
        expect(await releaseCasesOf(ORG, OWNER)).toBe(1200);
        const patches = h.requests.filter((r) => r.method === 'PATCH');
        expect(patches.length).toBeGreaterThan(0);
        for (const r of h.requests) expect(r.length).toBeLessThanOrEqual(URL_LIMIT);
        for (const p of patches) expect(p.ids).toBeLessThanOrEqual(IN_LIST_CHUNK);
        expect(h.apps.every((r) => r.assigned_recruiter_id === null)).toBe(true);
        expect(h.logs).toHaveLength(1200);
        expect(new Set(h.logs.map((l) => l.application_id)).size).toBe(1200);
        expect(h.logs.every((l) => l.message === CASE_RELEASED_MESSAGE && l.organization_id === ORG)).toBe(true);
        expect(capturedRealtimeSignals().filter((s) => s.event === 'hr_update')).toHaveLength(1200);
    });
});
