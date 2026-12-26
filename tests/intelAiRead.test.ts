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
        users: [user(9)],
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

describe('the feed: only what the requester clears at their OWN clearance, never the bypass', () => {
    it('sends the records at or below their level with no caveat they lack; nothing above, nothing caveated, no decision, partner, rejected or own-above record', async () => {
        await generateAiRead(ORG, GENERATOR(), { subjectId: S });
        expect(h.prompts).toHaveLength(1);
        const [prompt] = h.prompts;
        expect(prompt).toContain('RedWake');
        expect(prompt).toContain('LEVEL-ZERO');
        expect(prompt).toContain('LEVEL-TWO');
        expect(prompt).toContain('not yet reviewed');
        for (const never of ['ABOVE-FIVE', 'CAVEAT-SEVEN', 'DECISION-TEXT', 'PARTNER-TEXT', 'REJECTED-TEXT', 'OWN-ABOVE', 'FOREIGN-TEXT']) {
            expect(prompt, never).not.toContain(never);
        }
    });

    it('a caveat the requester holds is fed, and the stored basis carries it', async () => {
        await generateAiRead(ORG, GENERATOR([NOFORN]), { subjectId: S });
        expect(h.prompts[0]).toContain('CAVEAT-SEVEN');
        expect(stored()).toEqual([expect.objectContaining({
            organization_id: ORG, subject_id: S, generated_by: 9, used_max_level: 2, used_markers: [NOFORN],
            summary: 'Waits past a quantum marker and flies with a wingman.', model: 'gemini-2.5-flash',
        })]);
    });

    it('stores the read under the basis of what it was fed (the highest level, every caveat), one per generator, replaced', async () => {
        await generateAiRead(ORG, GENERATOR(), { subjectId: S });
        expect(stored()).toEqual([expect.objectContaining({ used_max_level: 2, used_markers: [] })]);
        h.answer = async () => ({ text: 'Second read.', model: 'gemini-2.5-pro' });
        await generateAiRead(ORG, GENERATOR(), { subjectId: S });
        expect(stored()).toEqual([expect.objectContaining({ summary: 'Second read.', model: 'gemini-2.5-pro', generated_by: 9 })]);
    });
});

describe('the read reaches only a reader who clears its basis; anyone else sees nothing, not that one exists', () => {
    it('level and caveat both hold', async () => {
        await generateAiRead(ORG, GENERATOR([NOFORN]), { subjectId: S });
        const cleared = await readSubjectFile(ORG, reader(2, [NOFORN]), S, NOW);
        expect(cleared?.aiRead).toEqual({ summary: 'Waits past a quantum marker and flies with a wingman.', model: 'gemini-2.5-flash', generatedAt: expect.any(String) });
        const below = await readSubjectFile(ORG, reader(1, [NOFORN]), S, NOW);
        expect(below).not.toBeNull();
        expect(below?.aiRead).toBeNull();
        const noCaveat = await readSubjectFile(ORG, reader(2), S, NOW);
        expect(noCaveat).not.toBeNull();
        expect(noCaveat?.aiRead).toBeNull();
        expect(JSON.stringify(noCaveat)).not.toContain('quantum marker and flies');
    });
});

describe('Nothing is stored when the AI gives no read, and the words say why', () => {
    for (const [kind, words] of [
        ['off', 'AI is turned off for this organisation.'],
        ['no_key', 'This organisation has no AI key.'],
        ['timeout', 'The AI took too long to answer. Try again shortly.'],
        ['declined', 'The AI declined to write this read.'],
    ] as const) {
        it(`${kind}: refused in its words (a refusal the dispatcher forwards as said), nothing stored`, async () => {
            h.answer = async () => { throw new AiCallFailure(kind, words); };
            const err = await generateAiRead(ORG, GENERATOR(), { subjectId: S }).then(() => null, (e: unknown) => e);
            expect(err).toBeInstanceOf(RenderableDenial);
            expect((err as InstanceType<typeof RenderableDenial>).message).toBe(words);
            expect((err as InstanceType<typeof RenderableDenial>).httpStatus).toBe(409);
            expect(stored()).toEqual([]);
        });
    }

    it('nothing at the requester\'s clearance: words, and the AI is never asked', async () => {
        await expect(generateAiRead(ORG, { ...GENERATOR(), clearanceLevel: { level: 0 } }, { subjectId: '5ab1ec70-0000-4000-8000-00000000a003' }))
            .rejects.toThrow('That file is no longer available.');
        // A subject that opens (a record at level 0 the requester clears) but every record sits above them.
        install([]);
        (h.fake as NonNullable<typeof h.fake>).state.tables.intel_reports = (h.fake as NonNullable<typeof h.fake>).state.tables.intel_reports
            .filter((r) => r.id !== R(1) && r.id !== R(2));
        await expect(generateAiRead(ORG, { ...GENERATOR(), clearanceLevel: { level: 0 } }, { subjectId: S })).rejects.toThrow(AI_READ_WORDS.empty);
        expect(h.prompts).toEqual([]);
        expect(stored()).toEqual([]);
    });

    it('another org\'s subject or a malformed id is the ONE 404, and the AI is never asked', async () => {
        await expect(generateAiRead(ORG, GENERATOR(), { subjectId: FOREIGN })).rejects.toThrow('That file is no longer available.');
        await expect(generateAiRead(ORG, GENERATOR(), { subjectId: 'not-a-uuid' })).rejects.toThrow('That file is no longer available.');
        expect(h.prompts).toEqual([]);
    });
});

describe('a record raised while the AI answers: the read is not kept', () => {
    it('the check after the store drops it and says so', async () => {
        h.answer = async () => {
            const rows = (h.fake as NonNullable<typeof h.fake>).state.tables.intel_reports;
            const two = rows.find((r) => r.id === R(2)) as Row;
            two.classification_level = 3;
            return { text: 'A read.', model: 'gemini-2.5-flash' };
        };
        await expect(generateAiRead(ORG, GENERATOR(), { subjectId: S })).rejects.toThrow(AI_READ_WORDS.moved);
        expect(stored()).toEqual([]);
    });
});

describe('our own records: filed here or before v16, never one naming a feed or a partner org', () => {
    it('a pre-v16 filing (origin v15) is fed like a v16 one; a v15 record linked to a feed and a record naming a partner org are not', async () => {
        install([
            record(S, { id: R(10), origin: 'v15', classification_level: 1, summary: 'V15-OWN-FILING seen at the pads', created_at: '2026-09-01T10:00:00.000Z' }),
            record(S, { id: R(11), origin: 'v15', source_feed_id: '0f0f0f0f-0000-4000-8000-000000000001', summary: 'V15-FEED-LINKED', created_at: '2026-09-02T10:00:00.000Z' }),
            record(S, { id: R(12), source_organization_id: OTHER_ORG, summary: 'SOURCE-ORG-NAMED', created_at: '2026-09-03T10:00:00.000Z' }),
        ]);
        await generateAiRead(ORG, GENERATOR(), { subjectId: S });
        expect(h.prompts[0]).toContain('V15-OWN-FILING');
        expect(h.prompts[0]).toContain('LEVEL-ZERO');
        for (const never of ['V15-FEED-LINKED', 'SOURCE-ORG-NAMED', 'PARTNER-TEXT']) expect(h.prompts[0], never).not.toContain(never);
    });

    it('a migrated file whose records are all pre-v16 gets a read, not "nothing at your clearance"', async () => {
        install([]);
        const fake = h.fake as NonNullable<typeof h.fake>;
        fake.state.tables.intel_reports = [record(S, { id: R(13), origin: 'v15', classification_level: 0, summary: 'V15-ONLY seen at the pads' })];
        fake.state.tables.intel_report_limiting_markers = [];
        await generateAiRead(ORG, GENERATOR(), { subjectId: S });
        expect(h.prompts[0]).toContain('V15-ONLY');
        expect(stored()).toEqual([expect.objectContaining({ used_max_level: 0, used_markers: [] })]);
    });
});

describe('the read is stored sealed and opened only once its check holds', () => {
    it('a check that finds a record raised and a drop that fails leave the read sealed: no reader its old basis reached sees it', async () => {
        h.answer = async () => {
            const two = (h.fake as NonNullable<typeof h.fake>).state.tables.intel_reports.find((r) => r.id === R(2)) as Row;
            two.classification_level = 3;
            h.beforeInsert = () => { h.failDelete = true; }; // the drop after the check fails, not the store's own clear
            return { text: 'Flies with a wingman.', model: 'gemini-2.5-flash' };
        };
        await expect(generateAiRead(ORG, GENERATOR(), { subjectId: S })).rejects.toThrow(AI_READ_WORDS.moved);
        expect(stored()).toEqual([expect.objectContaining({ used_max_level: AI_READ_SEALED.level, used_markers: [...AI_READ_SEALED.markers] })]);
        for (const r of [reader(2), reader(3), reader(9, [NOFORN])]) {
            const file = await readSubjectFile(ORG, r, S, NOW);
            expect(file).not.toBeNull();
            expect(file?.aiRead).toBeNull();
        }
    });

    it('a drop that takes the read between the check and the opening refuses in words; nothing is opened', async () => {
        h.beforeOpen = () => { (h.fake as NonNullable<typeof h.fake>).state.tables.intel_ai_reads = []; };
        await expect(generateAiRead(ORG, GENERATOR(), { subjectId: S })).rejects.toThrow(AI_READ_WORDS.moved);
        expect(stored()).toEqual([]);
    });
});

describe('two presses by one member on one subject: each call opens only the row it stored', () => {
    const SECRET = record(S, { id: R(14), classification_level: 3, summary: 'LEVEL-THREE-SECRET meets the buyer at Grim HEX', created_at: '2026-10-09T10:00:00.000Z' });
    const tick = async (n = 50) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
    /** The AI answers each press only when the test says so. */
    const deferred = () => {
        const answers: Array<(v: { text: string; model: string }) => void> = [];
        h.answer = () => new Promise((resolve) => { answers.push(resolve); });
        return answers;
    };

    it('the first press, fed less, never opens the second press\'s summary of a higher record to its own lower basis', async () => {
        const answers = deferred();
        let releaseFirstStore!: () => void;
        h.holdFirstStore = new Promise<void>((r) => { releaseFirstStore = r; });
        const a = generateAiRead(ORG, GENERATOR(), { subjectId: S }).then(() => null, (e: unknown) => e);
        await tick();
        // A level-3 record is filed while A's AI answers (filing drops no read); press B, from a second tab, is fed it too.
        (h.fake as NonNullable<typeof h.fake>).state.tables.intel_reports.push(SECRET);
        const b = generateAiRead(ORG, GENERATOR(), { subjectId: S });
        await tick();
        expect(h.prompts).toHaveLength(2);
        expect(h.prompts[0]).not.toContain('LEVEL-THREE-SECRET');
        expect(h.prompts[1]).toContain('LEVEL-THREE-SECRET');

        answers[0]({ text: 'SUMMARY-A: waits past the quantum marker.', model: 'gemini-2.5-flash' });
        await tick();                                    // A stores; its answer is slow on the wire
        answers[1]({ text: 'SUMMARY-B: meets the buyer at Grim HEX (LEVEL-THREE-SECRET).', model: 'gemini-2.5-flash' });
        await b;                                         // B stores its own row, its check holds, opened to level 3
        releaseFirstStore();
        const errA = await a;                            // A's check holds (its records are unchanged), but its row is gone
        expect((errA as Error | null)?.message).toBe(AI_READ_WORDS.moved);

        expect(stored()).toEqual([expect.objectContaining({ summary: expect.stringContaining('SUMMARY-B'), used_max_level: 3, used_markers: [] })]);
        const levelTwo = await readSubjectFile(ORG, reader(2), S, NOW);
        expect(levelTwo).not.toBeNull();
        expect(levelTwo?.aiRead).toBeNull();
        expect(JSON.stringify(levelTwo)).not.toContain('LEVEL-THREE-SECRET');
        const levelThree = await readSubjectFile(ORG, reader(3), S, NOW);
        expect(levelThree?.aiRead?.summary).toContain('SUMMARY-B');
    });

    it('a first press whose check fails drops only its own row, never the second press\'s read it already reported', async () => {
        const answers = deferred();
        let releaseFirstStore!: () => void;
        h.holdFirstStore = new Promise<void>((r) => { releaseFirstStore = r; });
        const a = generateAiRead(ORG, GENERATOR(), { subjectId: S }).then(() => null, (e: unknown) => e);
        await tick();
        // Press B is fed it at level 3.
        ((h.fake as NonNullable<typeof h.fake>).state.tables.intel_reports.find((r) => r.id === R(2)) as Row).classification_level = 3;
        const b = generateAiRead(ORG, GENERATOR(), { subjectId: S });
        await tick();
        answers[0]({ text: 'SUMMARY-A.', model: 'gemini-2.5-flash' });
        await tick();
        answers[1]({ text: 'SUMMARY-B.', model: 'gemini-2.5-flash' });
        await expect(b).resolves.toEqual(expect.objectContaining({ model: 'gemini-2.5-flash' }));
        releaseFirstStore();
        expect(((await a) as Error | null)?.message).toBe(AI_READ_WORDS.moved);
        expect(stored()).toEqual([expect.objectContaining({ summary: 'SUMMARY-B.', used_max_level: 3 })]);
    });

    it('a press that inserts between this call\'s clear and its insert holds the key: this one is refused in words, the other kept', async () => {
        h.beforeInsert = () => {
            h.beforeInsert = null;
            stored().push({ id: 'a1a1a1a1-0000-4000-8000-0000000000ff', organization_id: ORG, subject_id: S, generated_by: 9, used_max_level: 2, used_markers: [], summary: 'OTHER-PRESS.', model: 'gemini-2.5-flash', generated_at: NOW });
        };
        const err = await generateAiRead(ORG, GENERATOR(), { subjectId: S }).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect((err as Error).message).toBe(AI_READ_WORDS.moved);
        expect(stored()).toEqual([expect.objectContaining({ summary: 'OTHER-PRESS.' })]);
    });
});

describe('the read looks past the newest page of reads (one per generator) for one the reader clears', () => {
    it('an older read the reader clears is found behind thirty newer ones they do not', async () => {
        const at = (n: number) => `2026-10-${String(10 + Math.floor(n / 24)).padStart(2, '0')}T${String(n % 24).padStart(2, '0')}:00:00.000Z`;
        const row = (n: number, level: number, markers: number[], summary: string): Row => ({
            id: `a3a3a3a3-0000-4000-8000-${String(n).padStart(12, '0')}`, organization_id: ORG, subject_id: S, generated_by: 100 + n,
            used_max_level: level, used_markers: markers, summary, model: 'gemini-2.5-flash', generated_at: at(n),
        });
        const t = (h.fake as NonNullable<typeof h.fake>).state.tables;
        t.intel_ai_reads = [
            row(1, 1, [], 'OLDEST-CLEARED'),
            ...Array.from({ length: 25 }, (_, i) => row(10 + i, 0, [NOFORN], `CAVEATED-${i}`)),
            ...Array.from({ length: 5 }, (_, i) => row(40 + i, 3, [], `HIGHER-${i}`)),
            row(50, 2_147_483_647, [-1], 'SEALED'),
        ];
        const file = await readSubjectFile(ORG, reader(1), S, NOW);
        expect(file?.aiRead?.summary).toBe('OLDEST-CLEARED');
        const caveated = await readSubjectFile(ORG, reader(1, [NOFORN]), S, NOW);
        expect(caveated?.aiRead?.summary).toBe('CAVEATED-24');
        const none = await readSubjectFile(ORG, reader(0), S, NOW);
        expect(none?.aiRead).toBeNull();
        const bypass = await readSubjectFile(ORG, reader(0, [], ['intel:view', 'intel:manage']), S, NOW);
        expect(bypass?.aiRead?.summary).toBe('HIGHER-4');
    });
});
