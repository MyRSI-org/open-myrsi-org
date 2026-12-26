import { describe, it, expect, vi, beforeEach } from 'vitest';

// The subject file's AI read, written (lib/db/intelAiRead.ts) and read back (readSubjectFile's readAiRead), over the
// evaluating PostgREST fake (tests/fixtures/intelReadsFake.ts): the feed's gate is the database's answer to the query the
// writer built, so a feed widened to the intel:manage bypass, the own leg, a caveat not held, a decision record, a partner's
// record or a rejected one turns these red. The AI is a stub that keeps the prompt it was sent.

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
    fake: null as null | { state: { tables: Record<string, Row[]> }; client: { from: (t: string) => unknown; rpc: (fn: string, a: Record<string, unknown>) => unknown } },
    prompts: [] as string[],
    answer: null as null | ((prompt: string) => Promise<{ text: string; model: string }>),
    seq: 0,
    /** The next deletes of intel_ai_reads answer an error. */
    failDelete: false,
    /** Runs just before the opening's update (a drop landing between the check and the opening). */
    beforeOpen: null as null | (() => void),
    /** Stores so far (insert or upsert); the first store's answer waits on `holdFirstStore` (a slow response on the wire). */
    stores: 0,
    holdFirstStore: null as null | Promise<void>,
    /** Runs just before an insert (another press's insert landing between this call's delete and its insert). */
    beforeInsert: null as null | (() => void),
}));

vi.mock('../lib/ai', () => {
    class AiCallFailure extends Error {
        readonly kind: string;
        constructor(kind: string, words: string) { super(words); this.kind = kind; }
    }
    return {
        AiCallFailure,
        generateOrgText: vi.fn(async (_org: string, prompt: string) => {
            h.prompts.push(prompt);
            return (h.answer as NonNullable<typeof h.answer>)(prompt);
        }),
    };
});

/**
 * intel_ai_reads as a table the fake reads and this stub writes, as Postgres does: the key (subject_id, generated_by) refuses a
 * second insert with 23505, an upsert on it keeps the existing row's id (ON CONFLICT DO UPDATE), update and delete by filters.
 */
function aiReadsTable(): unknown {
    const fake = h.fake as NonNullable<typeof h.fake>;
    const rows = (): Row[] => (fake.state.tables.intel_ai_reads ??= []);
    const deleting = () => {
        const preds: Array<(r: Row) => boolean> = [];
        const b = {
            eq: (c: string, v: unknown) => { preds.push((r) => r[c] === v); return b; },
            in: (c: string, vs: unknown[]) => { preds.push((r) => vs.includes(r[c])); return b; },
            then: (onF: (v: { data: null; error: { code: string; message: string } | null }) => unknown) => {
                if (h.failDelete) return Promise.resolve({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }).then(onF);
                fake.state.tables.intel_ai_reads = rows().filter((r) => !preds.every((p) => p(r)));
                return Promise.resolve({ data: null, error: null }).then(onF);
            },
        };
        return b;
    };
    const updating = (patch: Row) => {
        const preds: Array<(r: Row) => boolean> = [];
        const b = {
            eq: (c: string, v: unknown) => { preds.push((r) => r[c] === v); return b; },
            select: async () => {
                h.beforeOpen?.();
                const hit = rows().filter((r) => preds.every((p) => p(r)));
                for (const r of hit) Object.assign(r, patch);
                return { data: hit.map((r) => ({ id: r.id })), error: null };
            },
        };
        return b;
    };
    return {
        select: (cols: string, opts?: unknown) => (fake.client.from('intel_ai_reads') as { select: (c: string, o?: unknown) => unknown }).select(cols, opts),
        insert: (row: Row) => ({
            select: async () => {
                h.beforeInsert?.();
                if (rows().some((r) => r.subject_id === row.subject_id && r.generated_by === row.generated_by)) {
                    return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "intel_ai_reads_generator_key"' } };
                }
                h.seq += 1;
                const id = `a1a1a1a1-0000-4000-8000-${String(h.seq).padStart(12, '0')}`;
                rows().push({ id, ...row });
                if (++h.stores === 1 && h.holdFirstStore) await h.holdFirstStore;
                return { data: [{ id }], error: null };
            },
        }),
        upsert: (row: Row, opts: { onConflict: string }) => ({
            select: async () => {
                expect(opts.onConflict).toBe('subject_id,generated_by');
                const hit = rows().find((r) => r.subject_id === row.subject_id && r.generated_by === row.generated_by);
                let id: string;
                if (hit) {
                    Object.assign(hit, row);
                    id = hit.id as string;
                } else {
                    h.seq += 1;
                    id = `a1a1a1a1-0000-4000-8000-${String(h.seq).padStart(12, '0')}`;
                    rows().push({ id, ...row });
                }
                if (++h.stores === 1 && h.holdFirstStore) await h.holdFirstStore;
                return { data: [{ id }], error: null };
            },
        }),
        delete: deleting,
        update: updating,
    };
}

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => (t === 'intel_ai_reads' ? aiReadsTable() : (h.fake as NonNullable<typeof h.fake>).client.from(t)),
            rpc: (fn: string, a: Record<string, unknown>) => (h.fake as NonNullable<typeof h.fake>).client.rpc(fn, a),
        },
    };
});

const { generateAiRead, AI_READ_WORDS, AI_READ_SEALED } = await import('../lib/db/intelAiRead');
const { readSubjectFile } = await import('../lib/db/intel/reads/subject');
const { intelReaderOf } = await import('../lib/intelReader');
const { AiCallFailure } = await import('../lib/ai');
const { RenderableDenial } = await import('../lib/errors');
const { makeIntelReadsFake, subject, record, user, ORG, OTHER_ORG, NOW } = await import('./fixtures/intelReadsFake');

const S = '5ab1ec70-0000-4000-8000-00000000a001';
const FOREIGN = '5ab1ec70-0000-4000-8000-00000000a002';
const R = (n: number) => `4ec04d00-0000-4000-8000-00000000a${String(n).padStart(3, '0')}`;
const NOFORN = 7;

/** An intel:manage holder (the clearance bypass) on the board, at level 3, holding no caveat unless given one. */
const GENERATOR = (markers: number[] = []) => ({
    id: 9, permissions: ['intel:view', 'intel:manage', 'request:dispatch'], clearanceLevel: { level: 3 }, limitingMarkers: markers.map((id) => ({ id })),
});

function install(extra: Row[] = []) {
    h.fake = makeIntelReadsFake({
        intel_subjects: [subject({ id: S, handle: 'RedWake' }), subject({ id: FOREIGN, organization_id: OTHER_ORG, handle: 'Elsewhere' })],
        intel_reports: [
            record(S, { id: R(1), classification_level: 0, summary: 'LEVEL-ZERO waits past the quantum marker', created_at: '2026-10-01T10:00:00.000Z' }),
            record(S, { id: R(2), classification_level: 2, summary: 'LEVEL-TWO flies with a wingman', review_state: 'unverified', accepted_at: null, accepted_by: null, created_at: '2026-10-02T10:00:00.000Z' }),
            record(S, { id: R(3), classification_level: 5, summary: 'ABOVE-FIVE', created_at: '2026-10-03T10:00:00.000Z' }),
            record(S, { id: R(4), classification_level: 1, summary: 'CAVEAT-SEVEN', created_at: '2026-10-04T10:00:00.000Z' }),
            record(S, { id: R(5), record_kind: 'decision', summary: 'DECISION-TEXT', created_at: '2026-10-05T10:00:00.000Z' }),
            record(S, { id: R(6), origin: 'ext', summary: 'PARTNER-TEXT', external_author: 'Hawks', created_at: '2026-10-06T10:00:00.000Z' }),
            record(S, { id: R(7), review_state: 'rejected', summary: 'REJECTED-TEXT', created_at: '2026-10-07T10:00:00.000Z' }),
            // The generator's own filing, above their level now: the own leg is never the feed's.
            record(S, { id: R(8), classification_level: 6, created_by_id: 9, summary: 'OWN-ABOVE', created_at: '2026-10-08T10:00:00.000Z' }),
            record(FOREIGN, { id: R(9), organization_id: OTHER_ORG, summary: 'FOREIGN-TEXT' }),
            ...extra,
        ],
        intel_report_limiting_markers: [{ report_id: R(4), marker_id: NOFORN }],
        users: [user(9), user(10)],
        security_limiting_markers: [{ id: NOFORN, organization_id: ORG, name: 'NOFORN', code: 'NF' }],
        intel_ai_reads: [],
        intel_source_tiers: [], trusted_intel_feeds: [], platform_locations: [], warrants: [], warrant_limiting_markers: [],
        intel_standings: [], intel_bulletins: [], intel_bulletin_limiting_markers: [], intel_collection_tasks: [], intel_task_takers: [],
        intel_watch: [], intel_standing_changes: [], intel_report_questions: [], organizations: [], warrant_notes: [],
    });
}
const stored = (): Row[] => (h.fake as NonNullable<typeof h.fake>).state.tables.intel_ai_reads ?? [];
const reader = (level: number, markers: number[] = [], perms = ['intel:view']) =>
    intelReaderOf({ id: 50, permissions: perms, clearanceLevel: { level }, limitingMarkers: markers.map((id) => ({ id })) });

beforeEach(() => {
    h.prompts = [];
    h.failDelete = false;
    h.beforeOpen = null;
    h.stores = 0;
    h.holdFirstStore = null;
    h.beforeInsert = null;
    h.answer = async () => ({ text: 'Waits past a quantum marker and flies with a wingman.', model: 'gemini-2.5-flash' });
    install();
});

const tick = async (n = 50) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const deferred = () => {
    const answers: Array<(v: { text: string; model: string }) => void> = [];
    h.answer = () => new Promise((resolve) => { answers.push(resolve); });
    return answers;
};
const G = (id: number, level: number, markers: number[] = []) => ({
    id, permissions: ['intel:view', 'intel:manage'], clearanceLevel: { level }, limitingMarkers: markers.map((m) => ({ id: m })),
});
const seen = async (lvl: number, markers: number[] = []) => {
    const file = await readSubjectFile(ORG, reader(lvl, markers), S, NOW);
    expect(file).not.toBeNull();
    return { summary: file?.aiRead?.summary ?? null, json: JSON.stringify(file) };
};

describe('Each reader sees only a read whose basis they clear', () => {
    it('low generator stores first (held), high generator completes, low then opens', async () => {
        const answers = deferred();
        let release!: () => void;
        h.holdFirstStore = new Promise<void>((r) => { release = r; });
        const hi = generateAiRead(ORG, G(9, 3, [NOFORN]), { subjectId: S }).then(() => null, (e: unknown) => e);
        await tick();
        const lo = generateAiRead(ORG, G(10, 1), { subjectId: S }).then(() => null, (e: unknown) => e);
        await tick();
        expect(h.prompts[0]).toContain('CAVEAT-SEVEN');
        expect(h.prompts[1]).not.toContain('CAVEAT-SEVEN');
        expect(h.prompts[1]).not.toContain('LEVEL-TWO');
        answers[1]({ text: 'SUMMARY-LO.', model: 'm' });
        await tick();
        answers[0]({ text: 'SUMMARY-HI (CAVEAT-SEVEN).', model: 'm' });
        expect(await hi).toBeNull();
        release();
        expect(await lo).toBeNull();
        const basis = stored().map((r) => `${String(r.generated_by)}:${String(r.used_max_level)}:${JSON.stringify(r.used_markers)}`).sort();
        expect(basis).toEqual(['10:0:[]', `9:2:[${NOFORN}]`]);
        for (const [lvl, mk] of [[0, []], [1, []], [2, []], [3, []], [1, [NOFORN]]] as Array<[number, number[]]>) {
            const v = await seen(lvl, mk);
            expect(v.json, `reader ${lvl} ${mk.join(',')}`).not.toContain('SUMMARY-HI');
            expect(v.summary, `reader ${lvl} ${mk.join(',')}`).toBe('SUMMARY-LO.');
        }
        expect((await seen(2, [NOFORN])).summary).toBe('SUMMARY-HI (CAVEAT-SEVEN).');
    });
});

describe('one member presses twice, demoted between the presses', () => {
    it('X: the high press stores first (held), the low press clears it and opens its own; the high press is refused, its text gone', async () => {
        const answers = deferred();
        let release!: () => void;
        h.holdFirstStore = new Promise<void>((r) => { release = r; });
        const a = generateAiRead(ORG, G(9, 3, [NOFORN]), { subjectId: S }).then(() => null, (e: unknown) => e);
        await tick();
        const b = generateAiRead(ORG, G(9, 0), { subjectId: S }).then(() => null, (e: unknown) => e);
        await tick();
        answers[0]({ text: 'SUMMARY-A (CAVEAT-SEVEN).', model: 'm' });
        await tick();
        answers[1]({ text: 'SUMMARY-B.', model: 'm' });
        expect(await b).toBeNull();
        release();
        expect(((await a) as Error | null)?.message).toBe(AI_READ_WORDS.moved);
        expect(stored()).toEqual([expect.objectContaining({ summary: 'SUMMARY-B.', used_max_level: 0, used_markers: [] })]);
        for (const [lvl, mk] of [[0, []], [2, []], [2, [NOFORN]], [9, [NOFORN]]] as Array<[number, number[]]>) {
            const v = await seen(lvl, mk);
            expect(v.json).not.toContain('SUMMARY-A');
            expect(v.summary).toBe('SUMMARY-B.');
        }
    });

    it('Y: the low press stores first (held), the high press clears it and opens its own; the low press is refused', async () => {
        const answers = deferred();
        let release!: () => void;
        h.holdFirstStore = new Promise<void>((r) => { release = r; });
        const a = generateAiRead(ORG, G(9, 3, [NOFORN]), { subjectId: S }).then(() => null, (e: unknown) => e);
        await tick();
        const b = generateAiRead(ORG, G(9, 0), { subjectId: S }).then(() => null, (e: unknown) => e);
        await tick();
        answers[1]({ text: 'SUMMARY-B.', model: 'm' });
        await tick();
        answers[0]({ text: 'SUMMARY-A (CAVEAT-SEVEN).', model: 'm' });
        expect(await a).toBeNull();
        release();
        expect(((await b) as Error | null)?.message).toBe(AI_READ_WORDS.moved);
        expect(stored()).toEqual([expect.objectContaining({ summary: 'SUMMARY-A (CAVEAT-SEVEN).', used_max_level: 2, used_markers: [NOFORN] })]);
        for (const [lvl, mk] of [[0, []], [1, [NOFORN]], [2, []], [9, []]] as Array<[number, number[]]>) {
            const v = await seen(lvl, mk);
            expect(v.json).not.toContain('SUMMARY-A');
            expect(v.summary).toBeNull();
        }
        expect((await seen(2, [NOFORN])).summary).toBe('SUMMARY-A (CAVEAT-SEVEN).');
    });
});

describe('a raise lands while the high generator\'s sealed store is in flight (both drops run)', () => {
    it('drop1 + raise + drop2 between insert and check: refused, nothing open', async () => {
        await generateAiRead(ORG, G(10, 1), { subjectId: S });
        const fake = h.fake as NonNullable<typeof h.fake>;
        expect(stored()).toHaveLength(1);
        const answers = deferred();
        let release!: () => void;
        h.stores = 0;
        h.holdFirstStore = new Promise<void>((r) => { release = r; });
        const a = generateAiRead(ORG, G(9, 3, [NOFORN]), { subjectId: S }).then(() => null, (e: unknown) => e);
        await tick();
        answers[0]({ text: 'SUMMARY-HI.', model: 'm' });
        await tick();
        fake.state.tables.intel_ai_reads = stored().filter((r) => r.subject_id !== S);
        (fake.state.tables.intel_reports.find((r) => r.id === R(2)) as Row).classification_level = 3;
        fake.state.tables.intel_ai_reads = stored().filter((r) => r.subject_id !== S);
        release();
        expect(((await a) as Error | null)?.message).toBe(AI_READ_WORDS.moved);
        expect(stored()).toEqual([]);
    });
});

describe('the sealed basis: no ladder reader clears it', () => {
    it('a reader at the int4 top holding every caveat sees no sealed row', async () => {
        stored().push({ id: 'a1a1a1a1-0000-4000-8000-0000000000ee', organization_id: ORG, subject_id: S, generated_by: 9, used_max_level: AI_READ_SEALED.level,
            used_markers: [...AI_READ_SEALED.markers], summary: 'SEALED-TEXT', model: 'm', generated_at: NOW });
        for (const [lvl, mk] of [[2147483647, [NOFORN]], [Number.MAX_SAFE_INTEGER, [NOFORN, 1, 2, 3]]] as Array<[number, number[]]>) {
            const v = await seen(lvl, mk);
            expect(v.json).not.toContain('SEALED-TEXT');
        }
    });
});

describe('What an intel:manage reader is shown', () => {
    it('a refused read whose drop failed stays sealed: no reader is shown it, intel:manage included', async () => {
        h.answer = async () => {
            const two = (h.fake as NonNullable<typeof h.fake>).state.tables.intel_reports.find((r) => r.id === R(2)) as Row;
            two.classification_level = 3;
            h.beforeInsert = () => { h.failDelete = true; };
            return { text: 'REFUSED-SUMMARY flies with a wingman.', model: 'm' };
        };
        const err = await generateAiRead(ORG, GENERATOR(), { subjectId: S }).then(() => null, (e: unknown) => e);
        expect((err as Error | null)?.message).toBe(AI_READ_WORDS.moved);
        expect(AI_READ_WORDS.moved).toContain('it was not kept');
        h.failDelete = false;
        const manage = await readSubjectFile(ORG, reader(0, [], ['intel:view', 'intel:manage']), S, NOW);
        expect(manage?.aiRead ?? null).toBeNull();
    });

    it('an opening that errors: the member is told it failed, and no reader is shown the sealed summary', async () => {
        h.answer = async () => ({ text: 'UNOPENED-SUMMARY.', model: 'm' });
        h.beforeOpen = () => { throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }); };
        const err = await generateAiRead(ORG, GENERATOR(), { subjectId: S }).then(() => null, (e: unknown) => e);
        expect(err).not.toBeNull();
        h.beforeOpen = null;
        expect(stored()).toEqual([expect.objectContaining({ used_max_level: AI_READ_SEALED.level })]);
        const manage = await readSubjectFile(ORG, reader(0, [], ['intel:view', 'intel:manage']), S, NOW);
        expect(manage?.aiRead ?? null).toBeNull();
        const plain = await readSubjectFile(ORG, reader(9, [NOFORN]), S, NOW);
        expect(plain?.aiRead).toBeNull();
    });
});
