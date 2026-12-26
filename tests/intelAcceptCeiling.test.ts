import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// Acceptance is the only number-moving act, and it is held to the OFFICER's own clearance
// =============================================================================
// An intel:verify holder accepts a report at a level and under caveats never above their own (lib/db/actorClearance.ts
// assertCanClassify, the ceiling); intel:manage keeps the bypass; intel:verify and admin:access never bypass. The
// acceptance is a compare-and-set on `unverified`: a second decision, or one that a race beat, is a 409 in words with the
// caveats it added taken off again. A record the verifier cannot read is its ONE 404 (only verifiers cleared for it see
// it in the queue). An officer may accept a report they filed: the record then carries accepted_by = created_by_id.
// Caveats go on BEFORE the state moves and come off AFTER, so the record is never readable more widely than its final
// state.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb, notices: [] as unknown[], resolves: [] as unknown[] }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: unknown) => { h.notices.push(input); return { recipientIds: [], notificationIds: [] }; }),
    resolveNotifications: vi.fn(async (input: unknown) => { h.resolves.push(input); return 0; }),
}));

const { acceptReport, previewAccept } = await import('../lib/db/intelRecords');
const { INTEL_CAVEATS_MAX } = await import('../lib/db/intelCommon');
const { ORG, FILER, LOW, HIGH, MANAGE, ADMIN, actor, seedWorld, subject, record } = await import('./fixtures/intelWorld');
const { RenderableDenial, SecurityDenial } = await import('../lib/errors');

const S1 = '00000000-0000-4000-8000-000000000101';
const R1 = '00000000-0000-4000-8000-000000000201';

const rec = () => h.db.rows('intel_reports').find((r) => r.id === R1) as Record<string, unknown>;
const markersOn = () => h.db.rows('intel_report_limiting_markers').filter((m) => m.report_id === R1).map((m) => m.marker_id).sort();

async function refused(p: Promise<unknown>): Promise<Error> {
    try { await p; } catch (e) { return e as Error; }
    throw new Error('expected a refusal');
}

beforeEach(() => {
    h.notices = [];
    h.resolves = [];
    seedWorld(h.db, {
        intel_subjects: [{ id: S1, organization_id: ORG, kind: 'person', handle: 'Target', handle_key: 'target', request_only: false, standing_rev: 0, override_word: null, override_level: null, stale_at: null }],
        intel_reports: [{
            id: R1, organization_id: ORG, subject_id: S1, target_id: 'Target', subject_type: 'Person', threat_level: 'None', summary: 'x',
            created_by_id: FILER, classification_level: 1, suggested_level: 1, record_kind: 'report', origin: 'local', review_state: 'unverified',
            sureness: 'first_hand', weightless: false, carried_threat: null, accepted_at: null, accepted_by: null, source_feed_id: null,
            source_organization_id: null, platform_location_id: null, occurred_at: null, task_id: null, created_at: '2026-10-10T00:00:00.000Z',
        }],
    });
    void subject; void record;
});

describe('the caveats named are bounded as sent', () => {
    it('one past the bound, repeats counted, is refused in words before the caveats are read', async () => {
        const err = await refused(acceptReport(ORG, actor(MANAGE), { reportId: R1, level: 1, markerIds: Array(INTEL_CAVEATS_MAX + 1).fill(7) }));
        expect(err).toMatchObject({ message: `Choose up to ${INTEL_CAVEATS_MAX} caveats.`, httpStatus: 400, clientCode: 'BAD_CAVEATS' });
        expect(h.db.writes('intel_reports')).toHaveLength(0);
        expect(markersOn()).toEqual([]);
        await acceptReport(ORG, actor(MANAGE), { reportId: R1, level: 1, markerIds: Array(INTEL_CAVEATS_MAX).fill(7) });
        expect(markersOn()).toEqual([7]);
    });
});

describe('the ceiling: an acceptance never above the officer\'s own clearance', () => {
    it('a verifier at level 1 is refused a level-3 acceptance, with nothing written', async () => {
        const err = await refused(acceptReport(ORG, actor(LOW), { reportId: R1, level: 3 }));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.message).toBe('You cannot classify content above your own clearance level.');
        expect(rec().review_state).toBe('unverified');
        expect(rec().classification_level).toBe(1);
        expect(h.db.writes('intel_reports')).toHaveLength(0);
    });

    it('a verifier is refused a caveat they do not hold, with no caveat written', async () => {
        const err = await refused(acceptReport(ORG, actor(LOW), { reportId: R1, level: 1, markerIds: [7] }));
        expect(err.message).toBe('You cannot apply a limiting marker you do not hold.');
        expect(markersOn()).toEqual([]);
        expect(rec().review_state).toBe('unverified');
    });

    it("a caveat of another org is the one 404 before anything is judged", async () => {
        const err = await refused(acceptReport(ORG, actor(HIGH), { reportId: R1, level: 1, markerIds: [70] }));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.not_found.denied');
        expect(markersOn()).toEqual([]);
    });

    it('an officer at level 3 holding marker 7 accepts at 3 under 7: the real level and caveats replace the suggestion', async () => {
        const out = await acceptReport(ORG, actor(HIGH), { reportId: R1, level: 3, markerIds: [7] });
        expect(out).toEqual({ id: R1, subjectId: S1, subject: { id: S1, kind: 'person', handle: 'Target' }, acceptedByFiler: false });
        expect(rec()).toMatchObject({ review_state: 'accepted', accepted_by: HIGH, classification_level: 3 });
        expect(rec().accepted_at).toEqual(expect.any(String));
        expect(markersOn()).toEqual([7]);
    });

    it('acceptance can LOWER the level (the suggestion is not a floor)', async () => {
        await acceptReport(ORG, actor(LOW), { reportId: R1, level: 0 });
        expect(rec()).toMatchObject({ review_state: 'accepted', classification_level: 0 });
    });

    it('intel:manage keeps the bypass: a level-0 manager accepts at level 5', async () => {
        await acceptReport(ORG, actor(MANAGE), { reportId: R1, level: 5, markerIds: [8] });
        expect(rec()).toMatchObject({ review_state: 'accepted', classification_level: 5 });
        expect(markersOn()).toEqual([8]);
    });

    it('admin:access is not a bypass: an admin at level 0 cannot even read a level-1 report to accept it', async () => {
        const err = await refused(acceptReport(ORG, actor(ADMIN, { permissions: ['admin:access', 'intel:verify'] }), { reportId: R1, level: 1 }));
        expect(err).toBeInstanceOf(RenderableDenial);
        expect((err as InstanceType<typeof RenderableDenial>).httpStatus).toBe(404);
        expect(err.message).toBe('That record is no longer available.');
    });
});

describe('who sees the record: the queue is only the cleared verifier\'s', () => {
    it('a record above the verifier\'s clearance is the ONE 404, the same words as a missing or foreign one', async () => {
        rec().classification_level = 3;
        const above = await refused(acceptReport(ORG, actor(LOW), { reportId: R1, level: 1 }));
        const missing = await refused(acceptReport(ORG, actor(LOW), { reportId: '00000000-0000-4000-8000-000000000999', level: 1 }));
        rec().organization_id = '00000000-0000-4000-8000-00000000bbbb';
        const foreign = await refused(acceptReport(ORG, actor(HIGH), { reportId: R1, level: 1 }));
        for (const e of [above, missing, foreign]) {
            expect(e.message).toBe('That record is no longer available.');
            expect((e as InstanceType<typeof RenderableDenial>).httpStatus).toBe(404);
        }
    });

    it('a caveat the verifier does not hold hides the record the same way', async () => {
        h.db.rows('intel_report_limiting_markers').push({ report_id: R1, marker_id: 7 });
        const err = await refused(acceptReport(ORG, actor(LOW), { reportId: R1, level: 1 }));
        expect((err as InstanceType<typeof RenderableDenial>).httpStatus).toBe(404);
        await expect(acceptReport(ORG, actor(HIGH), { reportId: R1, level: 1, markerIds: [7] })).resolves.toMatchObject({ id: R1 });
    });
});

describe('the compare-and-set', () => {
    it('a second acceptance is a 409 in words, and moves nothing', async () => {
        await acceptReport(ORG, actor(HIGH), { reportId: R1, level: 1 });
        const err = await refused(acceptReport(ORG, actor(HIGH), { reportId: R1, level: 3 }));
        expect((err as InstanceType<typeof RenderableDenial>).httpStatus).toBe(409);
        expect(err.message).toBe('This report was already reviewed.');
        expect(rec().classification_level).toBe(1);
    });

    it('a rejection that lands between the read and the write wins: the acceptance is a 409 and its caveat never goes on', async () => {
        h.db.beforeWrite.push({ table: 'intel_reports', verb: 'update', run: () => { rec().review_state = 'rejected'; rec().rejected_reason = 'No.'; } });
        const err = await refused(acceptReport(ORG, actor(HIGH), { reportId: R1, level: 3, markerIds: [7] }));
        expect((err as InstanceType<typeof RenderableDenial>).httpStatus).toBe(409);
        expect(rec().review_state).toBe('rejected');
        expect(markersOn()).toEqual([]);
    });

    it('the caveats and the state move together in ONE database call (026: never wider for an instant)', async () => {
        h.db.rows('intel_report_limiting_markers').push({ report_id: R1, marker_id: 8 });
        await acceptReport(ORG, actor(MANAGE), { reportId: R1, level: 2, markerIds: [7] });
        const writes = h.db.writes().filter((c) => ['intel_report_limiting_markers', 'intel_reports'].includes(c.table));
        expect(writes.map((c) => `${c.table}:${c.verb}`)).toEqual(['intel_report_limiting_markers:upsert', 'intel_report_limiting_markers:delete', 'intel_reports:update']);
        expect(writes.every((c) => c.via === 'intel_report_reclassify')).toBe(true);
        expect(h.db.rpcs.filter((r) => r.fn === 'intel_report_reclassify')).toHaveLength(1);
        expect(markersOn()).toEqual([7]);
    });
});

describe('An officer may accept a report they filed; the record says so', () => {
    it('accepted_by is the filer; nothing is refused', async () => {
        rec().created_by_id = HIGH;
        const out = await acceptReport(ORG, actor(HIGH), { reportId: R1, level: 1 });
        expect(out.acceptedByFiler).toBe(true);
        expect(rec().accepted_by).toBe(rec().created_by_id);
    });
});

describe('the preview is held to the same ceiling and the same 404', () => {
    it('refuses a level above the officer\'s own, and a record they cannot read', async () => {
        expect((await refused(previewAccept(ORG, actor(LOW), { reportId: R1, level: 3 }))).message).toBe('You cannot classify content above your own clearance level.');
        rec().classification_level = 3;
        expect((await refused(previewAccept(ORG, actor(LOW), { reportId: R1, level: 1 }))).message).toBe('That record is no longer available.');
    });

    it('says the word before and after, and writes nothing', async () => {
        const out = await previewAccept(ORG, actor(HIGH), { reportId: R1, level: 1 });
        expect(out.before.word).toBe('unknown');
        expect(out.after.word).toBe('unknown');
        expect(out.after.confidence).toBe('single_source');
        expect(h.db.writes()).toHaveLength(0);
    });
});
