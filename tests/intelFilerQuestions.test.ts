import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Release smalls review fix: a filer who may file but opens no file (intel:create without intel:view) is owed an answer to an
// officer's question, so `intel_my_questions` reads them the questions still waiting on their OWN unverified reports (the
// filer's page, components/views/intel/shell/IntelView.tsx FilerPage). The reader runs here over a small PostgREST-shaped
// evaluator (the one `!inner` to-one embed this read takes, its embedded filters applied to the joined row), so each case
// asserts what the database would answer: never another member's report, an answered question, a decided report, a decision
// record or another org's row; oldest first; past the cap `cut`, never a short list as all. The gate (intel:create,
// Client-denied, behind the switch) is tests/intelReadsGate.test.ts and tests/retiredSubsets.test.ts.
// =============================================================================

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, requests: [] as string[] }));

/** A select list split at its top-level commas (an embed may hold another). */
const partsOf = (select: string): string[] => {
    const out = [''];
    let depth = 0;
    for (const c of select) {
        depth += c === '(' ? 1 : c === ')' ? -1 : 0;
        if (c === ',' && depth === 0) out.push(''); else out[out.length - 1] += c;
    }
    return out.map((s) => s.trim());
};

function from(table: string) {
    let select = '';
    const filters: Array<[string, string, unknown]> = [];
    const orders: Array<[string, boolean]> = [];
    let limit = Infinity;
    const run = (): { data: Row[]; error: null } => {
        h.requests.push(table);
        const items = partsOf(select);
        const embeds = items.map((it) => /^(\w+):(\w+)!(\w+)!inner\((.*)\)$/.exec(it)).filter((m): m is RegExpExecArray => m !== null);
        const cols = items.filter((it) => !it.includes('('));
        const pass = (r: Row, c: string, op: string, v: unknown) =>
            op === 'eq' ? r[c] === v : op === 'neq' ? r[c] !== null && r[c] !== undefined && r[c] !== v
                : op === 'is' ? (v === null ? r[c] === null || r[c] === undefined : r[c] === v)
                    : Array.isArray(v) && v.includes(r[c]);
        let rows = (h.tables[table] ?? []).flatMap((r) => {
            if (!filters.filter(([c]) => !c.includes('.')).every(([c, op, v]) => pass(r, c, op, v))) return [];
            const out: Row = Object.fromEntries(cols.map((c) => [c, r[c]]));
            for (const [, alias, target, hint, inner] of embeds) {
                const fk = hint.slice(table.length + 1, -'_fkey'.length);
                const joined = (h.tables[target] ?? []).find((t) => t.id === r[fk]);
                const mine = filters.filter(([c]) => c.startsWith(`${alias}.`)).map(([c, op, v]) => [c.slice(alias.length + 1), op, v] as const);
                if (!joined || !mine.every(([c, op, v]) => pass(joined, c, op, v))) return [];
                out[alias] = Object.fromEntries(partsOf(inner).map((c) => c.replace(/\(.*$/, '')).map((c) => [c, joined[c]]));
            }
            return [{ ...out, __src: r }];
        });
        for (const [c, asc] of [...orders].reverse()) {
            rows = [...rows].sort((a, b) => {
                const x = (a.__src as Row)[c] as string | number; const y = (b.__src as Row)[c] as string | number;
                return (x < y ? -1 : x > y ? 1 : 0) * (asc ? 1 : -1);
            });
        }
        return { data: rows.slice(0, limit).map(({ __src: _s, ...r }) => r), error: null };
    };
    const b = {
        select: (s: string) => { select = s; return b; },
        eq: (c: string, v: unknown) => { filters.push([c, 'eq', v]); return b; },
        neq: (c: string, v: unknown) => { filters.push([c, 'neq', v]); return b; },
        is: (c: string, v: unknown) => { filters.push([c, 'is', v]); return b; },
        in: (c: string, v: unknown) => { filters.push([c, 'in', v]); return b; },
        order: (c: string, o?: { ascending?: boolean }) => { orders.push([c, o?.ascending !== false]); return b; },
        limit: (n: number) => { limit = n; return b; },
        then: (res: (a: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve().then(run).then(res, rej),
    };
    return b;
}

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return { ...actual, supabase: { from: (t: string) => from(t) } };
});

import { readMyWaitingQuestions } from '../lib/db/intel/reads/records';
import { intelReaderOf } from '../lib/intelReader';
import { INTEL_MY_QUESTIONS_MAX } from '../lib/intelReads';

const ORG = 'org-1';
const ME = 7;
const R = (n: number) => `9b1e2c3d-4e5f-4a6b-8c7d-${String(n).padStart(12, '0')}`;
const report = (n: number, over: Row = {}): Row => ({
    id: R(n), organization_id: ORG, created_by_id: ME, review_state: 'unverified', record_kind: 'report',
    summary: `Report ${n}`, classification_level: 0, intel_report_limiting_markers: [], created_at: `2026-11-01T00:00:${String(n % 60).padStart(2, '0')}.000Z`, ...over,
});
const question = (id: number, reportN: number, over: Row = {}): Row => ({
    id, organization_id: ORG, report_id: R(reportN), question: `Question ${id}?`, asked_by: 3,
    asked_at: `2026-11-02T00:${String(Math.floor(id / 60) % 60).padStart(2, '0')}:${String(id % 60).padStart(2, '0')}.000Z`,
    answer: null, answered_at: null, answered_by: null, ...over,
});
const filer = (id: number | null = ME) => intelReaderOf({ id, permissions: ['intel:create'], clearanceLevel: { level: 0 }, limitingMarkers: [] });

beforeEach(() => {
    h.requests = [];
    h.tables = { intel_report_questions: [], intel_reports: [], users: [{ id: 3, organization_id: ORG, name: 'Officer Vale', avatar_url: null }] };
});

describe('intel_my_questions: the questions still waiting on the reader\'s own reports', () => {
    it('only the reader\'s own waiting reports\' unanswered questions, oldest first, each with its report and asker', async () => {
        h.tables.intel_reports = [
            report(1), report(2),
            report(3, { review_state: 'accepted' }),
            report(4, { created_by_id: 9 }),
            report(5, { record_kind: 'decision' }),
            report(6, { organization_id: 'org-2' }),
        ];
        h.tables.intel_report_questions = [
            question(12, 2),
            question(11, 1),
            question(13, 1, { answer: 'Pad 3.', answered_at: '2026-11-02T01:00:00.000Z', answered_by: ME }),
            question(14, 3),
            question(15, 4),
            question(16, 5),
            question(17, 6, { organization_id: 'org-2' }),
            question(18, 6),
        ];
        const out = await readMyWaitingQuestions(ORG, filer());
        expect(out.cut).toBe(false);
        expect(out.questions.map((q) => q.id)).toEqual([11, 12]);
        expect(out.questions[0]).toEqual({
            id: 11, question: 'Question 11?', askedAt: '2026-11-02T00:00:11.000Z', askedBy: { id: 3, name: 'Officer Vale', avatarUrl: null },
            answer: null, answeredAt: null, report: { id: R(1), summary: 'Report 1', filedAt: '2026-11-01T00:00:01.000Z' },
        });
    });

    it('a report raised above the reader, or put under a caveat they do not hold: the question stays, its text is not sent', async () => {
        h.tables.intel_reports = [report(1, { classification_level: 3 }), report(2, { intel_report_limiting_markers: [{ marker_id: 7 }] }), report(3)];
        h.tables.intel_report_questions = [question(11, 1), question(12, 2), question(13, 3)];
        const { questions } = await readMyWaitingQuestions(ORG, filer());
        expect(questions.map((q) => [q.id, q.report.summary])).toEqual([[11, null], [12, null], [13, 'Report 3']]);
    });

    it('past the cap it says it was cut; at the cap it does not', async () => {
        h.tables.intel_reports = [report(1)];
        h.tables.intel_report_questions = Array.from({ length: INTEL_MY_QUESTIONS_MAX }, (_, i) => question(100 + i, 1));
        const full = await readMyWaitingQuestions(ORG, filer());
        expect(full.questions).toHaveLength(INTEL_MY_QUESTIONS_MAX);
        expect(full.cut).toBe(false);
        h.tables.intel_report_questions.push(question(100 + INTEL_MY_QUESTIONS_MAX, 1));
        const over = await readMyWaitingQuestions(ORG, filer());
        expect(over.questions).toHaveLength(INTEL_MY_QUESTIONS_MAX);
        expect(over.cut).toBe(true);
    });

    it('a reader with no member id is nobody\'s filer: nothing is read; a missing org throws', async () => {
        h.tables.intel_reports = [report(1)];
        h.tables.intel_report_questions = [question(11, 1)];
        expect(await readMyWaitingQuestions(ORG, filer(null))).toEqual({ questions: [], cut: false });
        expect(h.requests).toEqual([]);
        await expect(readMyWaitingQuestions('', filer())).rejects.toThrow(/organizationId/);
    });
});
