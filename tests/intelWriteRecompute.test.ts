import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// Every write that can move a word recomputes its subject's ONE row
// =============================================================================
// The row's lines, its max_level and its markers are the draws of what it rests on: a write that skipped its recompute
// would leave level-0 readers reading a score that now rests on a level-3 item (a reclassification), or a word the org no
// longer holds (an accept, a delete, an advisory issued, amended, rescinded or deleted), and the subject would not even be
// marked stale for the tick. Each case runs the REAL store (lib/db/intelStandingStore.ts) and checks the subject's rev moved
// and the row says what the facts now say.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async () => 0),
}));

const records = await import('../lib/db/intelRecords');
const advisories = await import('../lib/db/intelAdvisories');
const { ORG, FILER, LOW, HIGH, MANAGE, actor, seedWorld, subject, record, advisory } = await import('./fixtures/intelWorld');

const S1 = '00000000-0000-4000-8000-000000000101';
const S_ORG = '00000000-0000-4000-8000-000000000102';
const R1 = '00000000-0000-4000-8000-000000000201';
const R2 = '00000000-0000-4000-8000-000000000202';
const R3 = '00000000-0000-4000-8000-000000000203';
const A1 = '00000000-0000-4000-8000-000000000401';

const subj = (id = S1) => h.db.rows('intel_subjects').find((s) => s.id === id) as Record<string, unknown>;
const row = (id = S1) => h.db.rows('intel_standings').find((s) => s.subject_id === id) as Record<string, unknown> | undefined;
const accepted = (id: string, by: number, over: Record<string, unknown> = {}) =>
    record(id, S1, { created_by_id: by, review_state: 'accepted', accepted_at: '2026-10-12T00:00:00.000Z', created_at: '2026-10-12T00:00:00.000Z', ...over });

beforeEach(() => {
    seedWorld(h.db, {
        intel_subjects: [subject(S1, 'Target'), { ...subject(S_ORG, 'Target'), kind: 'org' }],
        // Three members' first-hand accepted reports: WATCH.
        intel_reports: [accepted(R1, FILER), accepted(R2, LOW), accepted(R3, HIGH)],
    });
});

/** Run the write; the subject's rev must move and the row must be written at the new rev. */
async function recomputes(run: () => Promise<unknown>, id = S1): Promise<Record<string, unknown>> {
    const before = Number(subj(id).standing_rev);
    await run();
    expect(Number(subj(id).standing_rev)).toBeGreaterThan(before);
    const r = row(id);
    expect(r?.rev).toBe(subj(id).standing_rev);
    return r as Record<string, unknown>;
}

describe('records', () => {
    it('intel:manage reclassifying an accepted record: the row now draws at its level', async () => {
        const r = await recomputes(() => records.updateReport(ORG, actor(MANAGE), R1, { classificationLevel: 3 }));
        expect(r.max_level).toBe(3);
    });

    it('an acceptance: the word moves (a third reporter)', async () => {
        Object.assign(h.db.rows('intel_reports').find((r) => r.id === R3) as Record<string, unknown>, { review_state: 'unverified', accepted_at: null });
        const r = await recomputes(() => records.acceptReport(ORG, actor(LOW), { reportId: R3, level: 0 }));
        expect(r.score).toBe(3);
        expect(r.decay_words).toEqual(['watch', 'unknown']);
    });

    it('an acceptance that moves the record to another kind of subject recomputes the subject it left', async () => {
        const moved = '00000000-0000-4000-8000-000000000204';
        h.db.rows('intel_reports').push(record(moved, S1, { created_by_id: MANAGE }));
        await recomputes(() => records.acceptReport(ORG, actor(HIGH), { reportId: moved, level: 0, subjectKind: 'org' }), S1);
        expect(h.db.rows('intel_reports').find((r) => r.id === moved)?.subject_id).toBe(S_ORG);
        expect(row(S_ORG)?.score).toBe(1);
    });

    it('a delete of an accepted record: the word drops', async () => {
        const r = await recomputes(() => records.deleteReport(ORG, actor(MANAGE), R1));
        expect(r.score).toBe(2);
    });

    it('a bulk delete: the word drops', async () => {
        const r = await recomputes(() => records.bulkDelete(ORG, actor(MANAGE), { reportIds: [R1, R2] }));
        expect(r.score).toBe(1);
    });
});

describe('advisories', () => {
    it('issued: an EXTREME advisory moves the word', async () => {
        const r = await recomputes(() => advisories.issueAdvisory(ORG, actor(HIGH), { subjectId: S1, severity: 'extreme', reason: 'Fired on a medevac.' }));
        expect(r.held).toBe(true);
        expect(Number(r.score)).toBeGreaterThan(3);
    });

    describe('an advisory on file', () => {
        beforeEach(() => {
            h.db.tables.warrants = [advisory(A1, S1, { severity: 'extreme', issued_by: MANAGE, created_at: '2026-10-13T00:00:00.000Z' })];
        });

        it('amended under a caveat: the row now draws on caveat 8', async () => {
            const r = await recomputes(() => advisories.amendAdvisory(ORG, actor(MANAGE), { advisoryId: A1, markerIds: [8] }));
            expect(r.markers).toEqual([8]);
        });

        it('rescinded: it no longer holds the word', async () => {
            const r = await recomputes(() => advisories.rescindAdvisory(ORG, actor(MANAGE), { advisoryId: A1, reason: 'Settled.' }));
            expect(r.score).toBe(3);
        });

        it('deleted: it no longer holds the word', async () => {
            const r = await recomputes(() => advisories.deleteAdvisory(ORG, actor(MANAGE), { advisoryId: A1 }));
            expect(r.score).toBe(3);
        });
    });
});
