import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// The standing store: ONE row per subject, written through a compare-and-set
// =============================================================================
// lib/db/intelStandingStore.ts recomputeSubject reads every fact, computes through lib/intelStanding.ts computeStanding
// (the ONE place the arithmetic lives), claims the next `standing_rev` with a conditional UPDATE, and writes the row only
// over an OLDER rev. A writer that loses the claim reads everything again; after three losses it leaves the subject stale
// for the tick and writes no row. A changed word leaves one change-log line, gated by what caused it. The facts: records (a
// partner's weighed by its source's tier), advisories (open by isAdvisoryOpen; a v15-closed one's close time is its last
// change), the override, the org's floor, and a person's clean jobs.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});

const { recomputeSubject, RECOMPUTE_TRIES } = await import('../lib/db/intelStandingStore');
const { ORG, FILER, LOW, HIGH, seedWorld, subject, record, advisory } = await import('./fixtures/intelWorld');

const S1 = '00000000-0000-4000-8000-000000000101';
const NOW = '2026-10-14T12:00:00.000Z';
const at = () => NOW;
const accepted = (id: string, by: number, over: Record<string, unknown> = {}) =>
    record(id, S1, { created_by_id: by, review_state: 'accepted', accepted_at: '2026-10-12T00:00:00.000Z', created_at: '2026-10-12T00:00:00.000Z', ...over });
const subj = () => h.db.rows('intel_subjects').find((s) => s.id === S1) as Record<string, unknown>;
const row = () => h.db.rows('intel_standings').find((s) => s.subject_id === S1) as Record<string, unknown> | undefined;

beforeEach(() => {
    seedWorld(h.db, {
        intel_subjects: [subject(S1, 'Target')],
        intel_reports: [
            accepted('00000000-0000-4000-8000-000000000201', FILER),
            accepted('00000000-0000-4000-8000-000000000202', LOW),
            accepted('00000000-0000-4000-8000-000000000203', HIGH),
        ],
    });
});

describe('the one row, written through the compare-and-set', () => {
    it('computes through the engine and writes rev 1: three first-hand members read WATCH', async () => {
        const out = await recomputeSubject(ORG, S1, { cause: 'accept', by: FILER }, { now: at });
        expect(out).toEqual({ status: 'written', rev: 1, word: 'watch', changed: true });
        expect(subj()).toMatchObject({ standing_rev: 1, stale_at: null });
        expect(row()).toMatchObject({ rev: 1, score: 3, decay_words: ['watch', 'unknown'], confidence: 'confirmed', organization_id: ORG });
    });

    it('a lost claim reads again and wins the next time', async () => {
        h.db.beforeWrite.push({ table: 'intel_subjects', verb: 'update', run: () => { subj().standing_rev = 1; } });
        const out = await recomputeSubject(ORG, S1, { cause: 'record' }, { now: at });
        expect(out).toMatchObject({ status: 'written', rev: 2 });
        expect(row()?.rev).toBe(2);
        expect(h.db.calls.filter((c) => c.table === 'intel_subjects' && c.verb === 'update')).toHaveLength(2);
    });

    it(`after ${RECOMPUTE_TRIES} lost claims it writes NO row and leaves the subject stale for the tick`, async () => {
        for (let i = 0; i < RECOMPUTE_TRIES; i++) {
            h.db.beforeWrite.push({ table: 'intel_subjects', verb: 'update', run: () => { subj().standing_rev = Number(subj().standing_rev) + 1; } });
        }
        const out = await recomputeSubject(ORG, S1, { cause: 'record' }, { now: at });
        expect(out).toEqual({ status: 'stale' });
        expect(row()).toBeUndefined();
        expect(subj().stale_at).toEqual(expect.any(String));
    });

    it('a slow writer never puts an older answer over a newer row', async () => {
        subj().standing_rev = 2;
        h.db.rows('intel_standings').push({ subject_id: S1, organization_id: ORG, score: 6, decay_words: ['hostile'], decay_at: ['2026-10-01T00:00:00.000Z'], override_word: null, confidence: 'confirmed', reporters: 3, lines: [], max_level: 0, markers: [], clock_at: null, held: true, rev: 5, computed_at: '2026-10-13T00:00:00.000Z' });
        const out = await recomputeSubject(ORG, S1, { cause: 'record' }, { now: at });
        expect(out).toMatchObject({ status: 'written', rev: 3 });
        expect(row()).toMatchObject({ rev: 5, score: 6, decay_words: ['hostile'] });
        expect(h.db.rows('intel_standings')).toHaveLength(1);
    });

    it('a read that fails leaves the subject stale and never throws into the caller\'s mutation', async () => {
        h.db.failNext.push({ table: 'warrants', verb: 'select', error: { code: '57014', message: 'timeout' } });
        await expect(recomputeSubject(ORG, S1, { cause: 'record' }, { now: at })).resolves.toEqual({ status: 'stale' });
        expect(subj().stale_at).toEqual(expect.any(String));
        expect(row()).toBeUndefined();
    });

    it('a subject of another org is never computed (the read is org-scoped)', async () => {
        await expect(recomputeSubject('00000000-0000-4000-8000-00000000bbbb', S1, { cause: 'record' }, { now: at })).resolves.toEqual({ status: 'stale' });
        expect(row()).toBeUndefined();
    });
});

describe('the change log: one line when the word moved, gated by what caused it', () => {
    it('writes from / to / cause / by with the cause\'s draws, and nothing when the word did not move', async () => {
        await recomputeSubject(ORG, S1, { cause: 'accept', by: HIGH, draws: { maxLevel: 3, markers: [7] } }, { now: at });
        expect(h.db.rows('intel_standing_changes')).toEqual([expect.objectContaining({ from_word: null, to_word: 'watch', cause: 'accept', by: HIGH, cause_max_level: 3, cause_markers: [7], subject_id: S1 })]);
        await recomputeSubject(ORG, S1, { cause: 'record' }, { now: at });
        expect(h.db.rows('intel_standing_changes')).toHaveLength(1);
        h.db.rows('warrants').push(advisory('00000000-0000-4000-8000-000000000401', S1, { severity: 'extreme', created_at: '2026-10-13T00:00:00.000Z' }));
        await recomputeSubject(ORG, S1, { cause: 'advisory', by: HIGH }, { now: at });
        expect(h.db.rows('intel_standing_changes').map((c) => [c.from_word, c.to_word])).toEqual([[null, 'watch'], ['watch', 'caution']]);
        // Without draws from the caller, the line is gated by the whole row's union (the widest gate).
        expect(h.db.rows('intel_standing_changes')[1]).toMatchObject({ cause_max_level: 0, cause_markers: [] });
    });
});

describe('the facts the store hands the engine', () => {
    it('an open NEGATIVE advisory of ours holds the word; a NOTICE does not', async () => {
        h.db.tables.intel_reports = [accepted('00000000-0000-4000-8000-000000000201', FILER, { accepted_at: '2026-06-01T00:00:00.000Z', created_at: '2026-06-01T00:00:00.000Z' }),
            accepted('00000000-0000-4000-8000-000000000202', LOW, { accepted_at: '2026-06-01T00:00:00.000Z', created_at: '2026-06-01T00:00:00.000Z' })];
        h.db.tables.intel_clock = [];
        h.db.rows('warrants').push(advisory('00000000-0000-4000-8000-000000000401', S1, { severity: 'notice', created_at: '2026-06-01T00:00:00.000Z' }));
        expect((await recomputeSubject(ORG, S1, { cause: 'advisory' }, { now: at }))).toMatchObject({ word: 'unknown' });
        h.db.rows('warrants')[0].severity = 'caution';
        expect((await recomputeSubject(ORG, S1, { cause: 'advisory' }, { now: at }))).toMatchObject({ word: 'watch' });
        expect(row()?.held).toBe(true);
    });

    it('an advisory v15 closed with no close time closes at its last change; a closed advisory weighs nothing', async () => {
        h.db.rows('warrants').push(advisory('00000000-0000-4000-8000-000000000401', S1, { severity: 'extreme', status: 'Cancelled', closed_at: null, updated_at: '2026-10-13T00:00:00.000Z', created_at: '2026-10-13T00:00:00.000Z' }));
        const out = await recomputeSubject(ORG, S1, { cause: 'advisory' }, { now: at });
        expect(out).toMatchObject({ word: 'watch' });
        expect(row()?.score).toBe(3);
    });

    it('a blocked partner\'s record weighs nothing; an accepted partner\'s weighs half', async () => {
        const feed = '00000000-0000-4000-8000-000000000f01';
        h.db.tables.trusted_intel_feeds = [{ id: feed, organization_id: ORG, partner_organization_id: null }];
        h.db.tables.intel_source_tiers = [{ id: 't1', organization_id: ORG, partner_organization_id: null, feed_id: feed, tier: 'blocked' }];
        h.db.tables.intel_reports = [accepted('00000000-0000-4000-8000-000000000209', 0, { origin: 'ext', created_by_id: null, source_feed_id: feed })];
        await recomputeSubject(ORG, S1, { cause: 'feed' }, { now: at });
        expect(row()?.score).toBe(0);
        h.db.rows('intel_source_tiers')[0].tier = 'accepted';
        await recomputeSubject(ORG, S1, { cause: 'tier' }, { now: at });
        expect(row()?.score).toBe(0.5);
    });

    it('a person\'s clean jobs are their Success requests only, matched on the database\'s case-insensitive handle', async () => {
        h.db.tables.intel_reports = [];
        h.db.tables.users.push({ id: 41, organization_id: ORG, role_id: 1, rsi_handle: 'TARGET', deleted_at: null });
        h.db.tables.service_requests = [
            { id: 'q1', organization_id: ORG, client_id: 41, status: 'Success', closed_at: '2026-10-01T00:00:00.000Z', created_at: '2026-09-30T00:00:00.000Z', unregistered_client_rsi_handle: null },
            { id: 'q2', organization_id: ORG, client_id: 41, status: 'Failed', closed_at: '2026-10-02T00:00:00.000Z', created_at: '2026-10-01T00:00:00.000Z', unregistered_client_rsi_handle: null },
            { id: 'q3', organization_id: ORG, client_id: 41, status: 'GameError', closed_at: '2026-10-03T00:00:00.000Z', created_at: '2026-10-02T00:00:00.000Z', unregistered_client_rsi_handle: null },
            { id: 'q4', organization_id: ORG, client_id: null, status: 'Success', closed_at: '2026-10-04T00:00:00.000Z', created_at: '2026-10-03T00:00:00.000Z', unregistered_client_rsi_handle: 'target' },
            { id: 'q5', organization_id: '00000000-0000-4000-8000-00000000bbbb', client_id: null, status: 'Success', closed_at: '2026-10-04T00:00:00.000Z', created_at: '2026-10-03T00:00:00.000Z', unregistered_client_rsi_handle: 'Target' },
        ];
        await recomputeSubject(ORG, S1, { cause: 'commercial' }, { now: at });
        const ledger = (row()?.lines as Array<{ kind: string; jobs?: number }>).find((l) => l.kind === 'ledger');
        expect(ledger?.jobs).toBe(2);
        expect(row()?.decay_words).toEqual(['clear', 'unknown']);
    });
});
