// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { capturedRealtimeSignals } from './helpers/realtimeCapture';

// A departing caseworker's open cases are released in pages: over a fake that cuts every answer at PostgREST's 1,000 rows,
// 1,200 open cases get 1,200 "Released" lines and 1,200 signals; a case claimed by someone else between the read and the
// write stays theirs, with no line.

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
    apps: [] as Array<Record<string, unknown>>,
    logs: [] as Array<Record<string, unknown>>,
    beforeUpdate: null as null | (() => void),
}));

vi.mock('../lib/supabaseServer.js', () => {
    const CUT = 1000;
    const orMatch = (r: Row, expr: string) => expr.split(',').some((t) => {
        const [col, op, ...rest] = t.split('.');
        const v = rest.join('.');
        return op === 'is' && v === 'null' ? r[col] == null : op === 'eq' ? String(r[col]) === v : false;
    });
    const from = (table: string) => {
        const preds: Array<(r: Row) => boolean> = [];
        let patch: Row | null = null;
        let insert: Row | null = null;
        let limit = Infinity;
        let ordered = false;
        const run = () => {
            if (table === 'hr_application_logs' && insert) {
                const row = { id: `log-${h.logs.length + 1}`, ...insert };
                h.logs.push(row);
                return { data: { id: row.id }, error: null };
            }
            if (patch) h.beforeUpdate?.();
            let hit = h.apps.filter((r) => preds.every((p) => p(r)));
            if (ordered) hit = [...hit].sort((a, b) => String(a.id).localeCompare(String(b.id)));
            if (patch) for (const r of hit) Object.assign(r, patch);
            hit = hit.slice(0, Math.min(limit, CUT));
            return { data: hit.map((r) => ({ id: r.id, sensitivity: r.sensitivity })), error: null };
        };
        const b: Record<string, unknown> = {
            select: () => b,
            update: (p: Row) => { patch = p; return b; },
            insert: (r: Row) => { insert = r; return b; },
            eq: (c: string, v: unknown) => { preds.push((r) => String(r[c]) === String(v)); return b; },
            in: (c: string, v: unknown[]) => { preds.push((r) => v.map(String).includes(String(r[c]))); return b; },
            gt: (c: string, v: unknown) => { preds.push((r) => String(r[c]).localeCompare(String(v)) > 0); return b; },
            or: (expr: string) => { preds.push((r) => orMatch(r, expr)); return b; },
            order: () => { ordered = true; return b; },
            limit: (n: number) => { limit = n; return b; },
            single: () => Promise.resolve(run()),
            then: (f: (v: unknown) => unknown, r?: (e: unknown) => unknown) => Promise.resolve(run()).then(f, r),
        };
        return b;
    };
    return { supabase: { from }, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});

const { releaseCasesOf, CASE_RELEASED_MESSAGE } = await import('../lib/db/hrCases');

const ORG = 'org-a';
const OWNER = 41;
const caseId = (i: number) => `c-${String(i).padStart(5, '0')}`;

beforeEach(() => {
    h.logs = [];
    h.beforeUpdate = null;
    h.apps = Array.from({ length: 1200 }, (_, i) => ({ id: caseId(i), organization_id: ORG, assigned_recruiter_id: OWNER, outcome: null, sensitivity: 'routine' }));
    // Not the owner's open cases: closed, another owner's, another org's.
    h.apps.push({ id: 'z-closed', organization_id: ORG, assigned_recruiter_id: OWNER, outcome: 'rejected', sensitivity: 'routine' });
    h.apps.push({ id: 'z-other', organization_id: ORG, assigned_recruiter_id: 77, outcome: null, sensitivity: 'routine' });
    h.apps.push({ id: 'z-org', organization_id: 'org-b', assigned_recruiter_id: OWNER, outcome: null, sensitivity: 'routine' });
});

describe('releasing a departing owner\'s cases past 1,000', () => {
    it('1,200 open cases: every one released, 1,200 lines and 1,200 signals', async () => {
        expect(await releaseCasesOf(ORG, OWNER)).toBe(1200);
        const mine = h.apps.filter((r) => String(r.id).startsWith('c-'));
        expect(mine.every((r) => r.assigned_recruiter_id === null)).toBe(true);
        expect(h.logs).toHaveLength(1200);
        expect(new Set(h.logs.map((l) => l.application_id)).size).toBe(1200);
        expect(h.logs.every((l) => l.message === CASE_RELEASED_MESSAGE && l.organization_id === ORG)).toBe(true);
        expect(capturedRealtimeSignals().filter((s) => s.event === 'hr_update')).toHaveLength(1200);
        expect(h.apps.find((r) => r.id === 'z-closed')?.assigned_recruiter_id).toBe(OWNER);
        expect(h.apps.find((r) => r.id === 'z-other')?.assigned_recruiter_id).toBe(77);
        expect(h.apps.find((r) => r.id === 'z-org')?.assigned_recruiter_id).toBe(OWNER);
    });

    it('a case claimed by someone else between the read and the write: not released, no line', async () => {
        let once = false;
        h.beforeUpdate = () => {
            if (once) return;
            once = true;
            const r = h.apps.find((x) => x.id === caseId(3));
            if (r) r.assigned_recruiter_id = 88;
        };
        expect(await releaseCasesOf(ORG, OWNER)).toBe(1199);
        expect(h.apps.find((x) => x.id === caseId(3))?.assigned_recruiter_id).toBe(88);
        expect(h.logs.some((l) => l.application_id === caseId(3))).toBe(false);
        expect(h.logs).toHaveLength(1199);
        expect(capturedRealtimeSignals().filter((s) => s.event === 'hr_update')).toHaveLength(1199);
    });
});
