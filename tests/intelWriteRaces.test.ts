import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// The races and the classification changes the first build let through
// =============================================================================
// Each case is a request sequence that wrote something it should not have before the review's fixes:
//   - a filer's caveats-only edit had no compare-and-set: a review that landed first had its caveat taken off;
//   - a classification CHANGE by someone who reads the item only because they filed or issued it (or whose clearance fell)
//     lowered it for everyone (assertCanClassify lets a move to level 0 through as declassification);
//   - an override above the officer's clearance was replaced unseen, and a clear erased one that landed in between;
//   - the standing claim erased a stale mark it never saw, and two recomputes logged changes from the same word;
//   - a renewal overwrote a sighting's reset of the unanswered renewals.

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
vi.mock('../lib/db/permissionHolders', () => ({ usersHoldingPermission: vi.fn(async () => ({ ids: [], saturated: false })) }));

const { updateReport, acceptReport, previewAccept, overrideStanding, clearOverride } = await import('../lib/db/intelRecords');
const { amendAdvisory } = await import('../lib/db/intelAdvisories');
const { renewBulletin } = await import('../lib/db/intelBulletins');
const { recomputeSubject, markSubjectsStale } = await import('../lib/db/intelStandingStore');
const { ORG, FILER, LOW, HIGH, MANAGE, ADMIN, actor, seedWorld, subject, record, advisory } = await import('./fixtures/intelWorld');
const { RenderableDenial, SecurityDenial } = await import('../lib/errors');

const S1 = '00000000-0000-4000-8000-000000000101';
const R1 = '00000000-0000-4000-8000-000000000201';
const A1 = '00000000-0000-4000-8000-000000000401';
const B1 = '00000000-0000-4000-8000-000000000501';
const RECLASSIFY_WORDS = 'You cannot change the classification of something above your own clearance.';

async function refused(p: Promise<unknown>): Promise<Error> {
    try { await p; } catch (e) { return e as Error; }
    throw new Error('expected a refusal');
}
const httpOf = (e: Error) => (e as InstanceType<typeof RenderableDenial>).httpStatus;
const rec = () => h.db.rows('intel_reports').find((r) => r.id === R1) as Record<string, unknown>;
const caveatsOn = () => h.db.rows('intel_report_limiting_markers').filter((m) => m.report_id === R1).map((m) => m.marker_id).sort();
const subj = () => h.db.rows('intel_subjects').find((s) => s.id === S1) as Record<string, unknown>;
const adv = () => h.db.rows('warrants').find((w) => w.id === A1) as Record<string, unknown>;
const advCaveats = () => h.db.rows('warrant_limiting_markers').filter((m) => m.warrant_id === A1).map((m) => m.marker_id).sort();

beforeEach(() => {
    seedWorld(h.db, { intel_subjects: [subject(S1, 'Target')] });
});

describe('an amend made while the review is due never overwrites the date a crossing Keep chose', () => {
    const KEPT = '2027-03-01T00:00:00.000Z';
    beforeEach(() => {
        h.db.tables.warrants = [advisory(A1, S1, { review_due_at: '2026-10-01T00:00:00.000Z', review_flagged_at: '2026-10-02T03:40:00.000Z' })];
    });

    it('a Keep lands between the read and the write of the amend: the date the Keep chose and its cleared flag stand, the new words land', async () => {
        h.db.beforeWrite.push({ table: 'warrants', verb: 'update', run: () => { Object.assign(adv(), { review_due_at: KEPT, review_flagged_at: null }); } });
        await amendAdvisory(ORG, actor(HIGH), { advisoryId: A1, reason: 'Fired on a medevac twice.' });
        expect(adv()).toMatchObject({ review_due_at: KEPT, review_flagged_at: null, reason: 'Fired on a medevac twice.' });
    });

    it('with nothing crossing, the amend is the review: the next date is set and the flag cleared', async () => {
        await amendAdvisory(ORG, actor(HIGH), { advisoryId: A1, reason: 'Fired on a medevac twice.' });
        expect(adv().review_flagged_at).toBeNull();
        expect(Date.parse(String(adv().review_due_at))).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    });

    it('a date the amend sends is written whatever crossed', async () => {
        h.db.beforeWrite.push({ table: 'warrants', verb: 'update', run: () => { Object.assign(adv(), { review_due_at: KEPT, review_flagged_at: null }); } });
        const sent = new Date(Date.now() + 10 * 86_400_000).toISOString();
        await amendAdvisory(ORG, actor(HIGH), { advisoryId: A1, reason: 'Fired on a medevac twice.', reviewDueAt: sent });
        expect(Date.parse(String(adv().review_due_at))).toBe(Date.parse(sent));
    });
});

describe("a filer's caveats-only edit goes through the review's compare-and-set", () => {
    beforeEach(() => {
        h.db.tables.intel_reports = [record(R1, S1, { created_by_id: HIGH, classification_level: 1, suggested_level: 1 })];
        h.db.tables.intel_report_limiting_markers = [{ report_id: R1, marker_id: 7 }];
    });

    it('a review that lands between the read and the caveat drop wins: a 409, and the caveat stays on', async () => {
        // The verifier's acceptance at level 3 under caveat 7 lands at the edit's FIRST write, whichever that is.
        const accept = () => { Object.assign(rec(), { review_state: 'accepted', classification_level: 3, accepted_by: MANAGE }); };
        h.db.beforeWrite.push({ table: 'intel_reports', verb: 'update', run: accept });
        h.db.beforeWrite.push({ table: 'intel_report_limiting_markers', verb: 'delete', run: accept });
        const err = await refused(updateReport(ORG, actor(HIGH), R1, { markerIds: [] }));
        expect(httpOf(err)).toBe(409);
        expect(caveatsOn()).toEqual([7]);
        expect(rec()).toMatchObject({ review_state: 'accepted', classification_level: 3 });
    });

    it('a caveats-only ADD that an acceptance beat writes nothing (the acceptance stands exactly as it judged it)', async () => {
        h.db.tables.intel_report_limiting_markers = [];
        h.db.beforeWrite.push({ table: 'intel_reports', verb: 'update', run: () => { rec().review_state = 'accepted'; } });
        expect(httpOf(await refused(updateReport(ORG, actor(HIGH), R1, { markerIds: [7] })))).toBe(409);
        expect(caveatsOn()).toEqual([]);
    });

    it('a caveats-only ADD that a rejection beat comes off again (a rejection judges no classification)', async () => {
        h.db.tables.intel_report_limiting_markers = [];
        h.db.beforeWrite.push({ table: 'intel_reports', verb: 'update', run: () => { rec().review_state = 'rejected'; } });
        expect(httpOf(await refused(updateReport(ORG, actor(HIGH), R1, { markerIds: [7] })))).toBe(409);
        expect(caveatsOn()).toEqual([]);
    });

    it('a caveat change that crossed the read is a 409 with nothing written', async () => {
        // HIGH read the report under caveat 7; before its write the filer's other tab added caveat 8.
        h.db.beforeWrite.push({ table: 'intel_reports', verb: 'update', run: () => { h.db.rows('intel_report_limiting_markers').push({ report_id: R1, marker_id: 8 }); } });
        const err = await refused(updateReport(ORG, actor(HIGH), R1, { suggestedLevel: 2 }));
        expect(httpOf(err)).toBe(409);
        expect(err.message).toBe('This report changed while you were saving. Reload and try again.');
        expect(rec()).toMatchObject({ classification_level: 1 });
        expect(caveatsOn()).toEqual([7, 8]);
    });

    it('once accepted, the filer\'s caveats-only edit is refused in words, the caveats untouched', async () => {
        Object.assign(rec(), { review_state: 'accepted', accepted_at: '2026-10-12T00:00:00.000Z' });
        const err = await refused(updateReport(ORG, actor(HIGH), R1, { markerIds: [] }));
        expect(httpOf(err)).toBe(403);
        expect(err.message).toBe('This report was already reviewed: it can no longer be edited.');
        expect(caveatsOn()).toEqual([7]);
    });

    it('with no review in between, the caveats-only edit lands (the guarded write is a no-op of its state)', async () => {
        await updateReport(ORG, actor(HIGH), R1, { markerIds: [] });
        expect(caveatsOn()).toEqual([]);
        expect(rec().review_state).toBe('unverified');
    });
});

describe('a classification change is written only at the level it judged (a raise that lands first is never undone)', () => {
    const raiseTo3 = () => { Object.assign(rec(), { classification_level: 3, suggested_level: 3 }); };

    it('a filer cannot lower a level an officer raised between the read and the write: a 409, the raise stands', async () => {
        h.db.tables.intel_reports = [record(R1, S1, { created_by_id: FILER, classification_level: 1, suggested_level: 1 })];
        h.db.beforeWrite.push({ table: 'intel_reports', verb: 'update', run: raiseTo3 });
        const err = await refused(updateReport(ORG, actor(FILER), R1, { suggestedLevel: 0 }));
        expect(httpOf(err)).toBe(409);
        expect(err.message).toBe('This report changed while you were saving. Reload and try again.');
        expect(rec().classification_level).toBe(3);
    });

    it('a level-1 verifier\'s acceptance at the level it read misses a raise to 3 that landed first: a 409, still unverified at 3', async () => {
        h.db.tables.intel_reports = [record(R1, S1, { created_by_id: FILER, classification_level: 1, suggested_level: 1 })];
        h.db.beforeWrite.push({ table: 'intel_reports', verb: 'update', run: raiseTo3 });
        const err = await refused(acceptReport(ORG, actor(LOW), { reportId: R1 }));
        expect(httpOf(err)).toBe(409);
        expect(rec()).toMatchObject({ review_state: 'unverified', classification_level: 3 });
    });

    it('an officer\'s edit of the level misses a raise that landed first too (intel:manage writes at the level it judged)', async () => {
        h.db.tables.intel_reports = [record(R1, S1, { classification_level: 1, suggested_level: 1, review_state: 'accepted', accepted_at: '2026-10-12T00:00:00.000Z' })];
        h.db.beforeWrite.push({ table: 'intel_reports', verb: 'update', run: raiseTo3 });
        expect(httpOf(await refused(updateReport(ORG, actor(MANAGE), R1, { classificationLevel: 2 })))).toBe(409);
        expect(rec().classification_level).toBe(3);
    });

    it('an advisory amend at the level it read misses a raise that landed first: a 409, the raise stands', async () => {
        h.db.tables.warrants = [advisory(A1, S1, { issued_by: HIGH, classification_level: 1 })];
        h.db.beforeWrite.push({ table: 'warrants', verb: 'update', run: () => { adv().classification_level = 3; } });
        const err = await refused(amendAdvisory(ORG, actor(HIGH), { advisoryId: A1, level: 0 }));
        expect(httpOf(err)).toBe(409);
        expect(err.message).toBe('This advisory changed while you were saving. Reload and try again.');
        expect(adv().classification_level).toBe(3);
    });

});

describe('A classification change is ONE database call, so a crossing write never lands half-applied', () => {
    // Before 026 a change was written in steps (caveats added, the row, caveats dropped, then put back after a crossing write),
    // so a review landing between the filer's row write and their caveat drop saw a record half changed.
    const viaFn = () => h.db.writes().filter((c) => c.via === 'intel_report_reclassify');
    const outside = () => h.db.writes().filter((c) => ['intel_reports', 'intel_report_limiting_markers'].includes(c.table) && c.via === undefined);
    beforeEach(() => {
        h.db.tables.intel_reports = [record(R1, S1, { created_by_id: HIGH, classification_level: 1, suggested_level: 1 })];
        h.db.tables.intel_report_limiting_markers = [{ report_id: R1, marker_id: 7 }];
    });

    it("an acceptance that lands during the filer's caveat drop: nothing of the edit lands, the acceptance stands whole", async () => {
        h.db.beforeWrite.push({ table: 'intel_report_limiting_markers', verb: 'delete', run: () => {
            Object.assign(rec(), { review_state: 'accepted', classification_level: 3, accepted_by: MANAGE, accepted_at: '2026-10-15T00:00:00.000Z' });
        } });
        const err = await refused(updateReport(ORG, actor(HIGH), R1, { what: 'Edited.', markerIds: [] }));
        expect(httpOf(err)).toBe(409);
        expect(err.message).toBe('This report was already reviewed: it can no longer be edited.');
        expect(viaFn()).toEqual([]);
        expect(outside()).toEqual([]);
        expect(rec()).toMatchObject({ review_state: 'accepted', classification_level: 3, summary: 'Seen at the pads.' });
        expect(caveatsOn()).toEqual([7]);
    });

    it("the filer's drop that lands first: the acceptance that judged the old caveats writes nothing", async () => {
        h.db.beforeWrite.push({ table: 'intel_reports', verb: 'update', run: () => {
            h.db.tables.intel_report_limiting_markers = h.db.rows('intel_report_limiting_markers').filter((m) => m.report_id !== R1);
        } });
        const err = await refused(acceptReport(ORG, actor(HIGH), { reportId: R1 }));
        expect(httpOf(err)).toBe(409);
        expect(err.message).toBe('This report changed while you were saving. Reload and try again.');
        expect(viaFn()).toEqual([]);
        expect(rec()).toMatchObject({ review_state: 'unverified', classification_level: 1 });
        expect(caveatsOn()).toEqual([]);
    });

    it('with nothing crossing, the caveats and the row change in the one call and nowhere else', async () => {
        await updateReport(ORG, actor(HIGH), R1, { what: 'Edited.', suggestedLevel: 2, markerIds: [] });
        expect(h.db.rpcs.map((r) => r.fn)).toEqual(['intel_report_reclassify']);
        expect(viaFn().map((c) => `${c.table}:${c.verb}`)).toEqual(['intel_report_limiting_markers:delete', 'intel_reports:update']);
        expect(outside()).toEqual([]);
        expect(rec()).toMatchObject({ review_state: 'unverified', classification_level: 2, suggested_level: 2, summary: 'Edited.' });
        expect(caveatsOn()).toEqual([]);
    });
});

describe('changing a classification needs the actor to clear what it is NOW, by clearance', () => {
    it("a filer never lowers what an officer raised: FILER (level 1) is refused a level-0 edit of a report intel:manage put at 3", async () => {
        h.db.tables.intel_reports = [record(R1, S1, { classification_level: 1, suggested_level: 1 })];
        await updateReport(ORG, actor(MANAGE), R1, { classificationLevel: 3 });
        expect(rec().classification_level).toBe(3);
        const err = await refused(updateReport(ORG, actor(FILER), R1, { suggestedLevel: 0 }));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.message).toBe(RECLASSIFY_WORDS);
        expect(rec().classification_level).toBe(3);
        // The four fields are still the filer's while it waits (they read it as its filer).
        await updateReport(ORG, actor(FILER), R1, { what: 'Two ships.' });
        expect(rec()).toMatchObject({ summary: 'Two ships.', classification_level: 3 });
    });

    it("the filer's own suggestion they still clear can be lowered", async () => {
        h.db.tables.intel_reports = [record(R1, S1, { classification_level: 1, suggested_level: 1 })];
        await updateReport(ORG, actor(FILER), R1, { suggestedLevel: 0 });
        expect(rec().classification_level).toBe(0);
    });

    it('a filer-verifier whose clearance fell is refused accepting their own report at a lower level', async () => {
        h.db.tables.intel_reports = [record(R1, S1, { created_by_id: LOW, classification_level: 3, suggested_level: 3 })];
        for (const run of [() => acceptReport(ORG, actor(LOW), { reportId: R1, level: 0 }), () => previewAccept(ORG, actor(LOW), { reportId: R1, level: 0 })]) {
            const err = await refused(run());
            expect(err.message).toBe(RECLASSIFY_WORDS);
        }
        expect(rec()).toMatchObject({ review_state: 'unverified', classification_level: 3 });
        // An officer who clears it accepts it lower (declassification stays an officer's act).
        await acceptReport(ORG, actor(HIGH), { reportId: R1, level: 0 });
        expect(rec()).toMatchObject({ review_state: 'accepted', classification_level: 0 });
    });

    it('an issuer who reads an advisory by authorship cannot declassify it; they may still amend its words', async () => {
        // An officer raised it to level 3 under caveat 7.
        h.db.tables.warrants = [advisory(A1, S1, { issued_by: ADMIN, classification_level: 3 })];
        h.db.tables.warrant_limiting_markers = [{ warrant_id: A1, marker_id: 7, organization_id: ORG }];
        const err = await refused(amendAdvisory(ORG, actor(ADMIN), { advisoryId: A1, level: 0, markerIds: [] }));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.message).toBe(RECLASSIFY_WORDS);
        expect(adv().classification_level).toBe(3);
        expect(advCaveats()).toEqual([7]);
        await amendAdvisory(ORG, actor(ADMIN), { advisoryId: A1, reason: 'Fired on a medevac twice.' });
        expect(adv()).toMatchObject({ reason: 'Fired on a medevac twice.', classification_level: 3 });
        // HIGH (level 3, holds 7) clears it, and may lower it.
        await amendAdvisory(ORG, actor(HIGH), { advisoryId: A1, level: 0, markerIds: [] });
        expect(adv().classification_level).toBe(0);
        expect(advCaveats()).toEqual([]);
    });
});

describe('the override: never replaced or cleared unseen', () => {
    const at = '2026-10-14T09:00:00.123456+00:00';
    // Every officer here sees something on the file (an unclassified record), so the override is the only question.
    beforeEach(() => { h.db.tables.intel_reports = [record(R1, S1)]; });

    it('an override above the officer\'s clearance is not replaced; one who clears it, or intel:manage, may', async () => {
        Object.assign(subj(), { override_word: 'hostile', override_reason: 'Above you.', override_level: 3, override_by: HIGH, override_at: at });
        const err = await refused(overrideStanding(ORG, actor(LOW), { subjectId: S1, word: 'watch', reason: 'Mine.', level: 1 }));
        expect(httpOf(err)).toBe(403);
        expect(subj()).toMatchObject({ override_word: 'hostile', override_reason: 'Above you.', override_level: 3 });
        await overrideStanding(ORG, actor(MANAGE), { subjectId: S1, word: 'watch', reason: 'Lead.', level: 0 });
        expect(subj()).toMatchObject({ override_word: 'watch', override_level: 0, override_by: MANAGE });
    });

    it('a replace that a higher override beat is a 409, the higher one standing', async () => {
        h.db.beforeWrite.push({ table: 'intel_subjects', verb: 'update', run: () => {
            Object.assign(subj(), { override_word: 'hostile', override_reason: 'Above you.', override_level: 3, override_by: HIGH, override_at: at });
        } });
        const err = await refused(overrideStanding(ORG, actor(LOW), { subjectId: S1, word: 'clear', reason: 'Mine.', level: 0 }));
        expect(httpOf(err)).toBe(409);
        expect(subj()).toMatchObject({ override_word: 'hostile', override_level: 3, override_by: HIGH });
    });

    it('a clear that a higher override beat is a 409, and the higher one stands', async () => {
        Object.assign(subj(), { override_word: 'watch', override_reason: 'Mine.', override_level: 1, override_by: LOW, override_at: '2026-10-14T08:00:00.000+00:00' });
        h.db.beforeWrite.push({ table: 'intel_subjects', verb: 'update', run: () => {
            Object.assign(subj(), { override_word: 'hostile', override_reason: 'Above you.', override_level: 3, override_by: HIGH, override_at: at });
        } });
        const err = await refused(clearOverride(ORG, actor(LOW), { subjectId: S1 }));
        expect(httpOf(err)).toBe(409);
        expect(subj()).toMatchObject({ override_word: 'hostile', override_reason: 'Above you.', override_level: 3 });
    });

    it('with nothing in between, the clear lands', async () => {
        Object.assign(subj(), { override_word: 'watch', override_reason: 'Mine.', override_level: 1, override_by: LOW, override_at: at });
        await clearOverride(ORG, actor(LOW), { subjectId: S1 });
        expect(subj()).toMatchObject({ override_word: null, override_level: null, override_at: null });
    });
});

describe('the standing store: the stale mark and the change log', () => {
    const NOW = '2026-10-14T12:00:00.000Z';
    const clock = { now: () => NOW };
    // Three first-hand members' accepted reports: the engine reads WATCH.
    const accepted = (id: string, by: number) => record(id, S1, { created_by_id: by, review_state: 'accepted', accepted_at: '2026-10-12T00:00:00.000Z', created_at: '2026-10-12T00:00:00.000Z' });
    beforeEach(() => {
        h.db.tables.intel_reports = [accepted(R1, FILER), accepted('00000000-0000-4000-8000-000000000202', LOW), accepted('00000000-0000-4000-8000-000000000203', HIGH)];
    });

    it('a stale mark stamped after the facts were read survives the recompute (the tick still owes it)', async () => {
        // A source's tier moves while the recompute is between its read and its claim.
        h.db.beforeWrite.push({ table: 'intel_subjects', verb: 'update', run: () => { subj().stale_at = '2026-10-14T11:59:59.999Z'; } });
        const out = await recomputeSubject(ORG, S1, { cause: 'record' }, clock);
        expect(out).toMatchObject({ status: 'written' });
        expect(subj().stale_at).toBe('2026-10-14T11:59:59.999Z');
    });

    it('the mark the recompute read is cleared; a fresh one stamped over it is not', async () => {
        subj().stale_at = '2026-10-14T10:00:00.000Z';
        await recomputeSubject(ORG, S1, { cause: 'record' }, clock);
        expect(subj().stale_at).toBeNull();
        subj().stale_at = '2026-10-14T10:00:00.000Z';
        h.db.beforeWrite.push({ table: 'intel_subjects', verb: 'update', run: () => { subj().stale_at = '2026-10-14T11:00:00.000Z'; } });
        await recomputeSubject(ORG, S1, { cause: 'record' }, clock);
        expect(subj().stale_at).toBe('2026-10-14T11:00:00.000Z');
    });

    it('a mark is stamped afresh on a subject already marked (so an older read clears nothing)', async () => {
        subj().stale_at = '2026-10-14T10:00:00.000Z';
        await markSubjectsStale(ORG, [S1]);
        expect(subj().stale_at).not.toBe('2026-10-14T10:00:00.000Z');
    });

    it('a recompute whose row a newer rev replaced first logs nothing (its word was never shown)', async () => {
        h.db.tables.intel_standings = [{ subject_id: S1, organization_id: ORG, score: 0, decay_words: ['unknown'], decay_at: ['2026-10-01T00:00:00.000Z'], override_word: null, confidence: 'unconfirmed', reporters: 0, lines: [], max_level: 0, markers: [], clock_at: null, held: false, rev: 0, computed_at: '2026-10-13T00:00:00.000Z' }];
        // Another writer claims rev 2 and writes its row (CAUTION) while this one is about to write rev 1.
        h.db.beforeWrite.push({ table: 'intel_standings', verb: 'update', run: () => {
            subj().standing_rev = 2;
            Object.assign(h.db.rows('intel_standings')[0], { rev: 2, decay_words: ['caution'], decay_at: ['2026-10-14T00:00:00.000Z'] });
        } });
        const out = await recomputeSubject(ORG, S1, { cause: 'record' }, clock);
        expect(out).toMatchObject({ status: 'written', changed: false });
        expect(h.db.rows('intel_standings')[0]).toMatchObject({ rev: 2, decay_words: ['caution'] });
        expect(h.db.rows('intel_standing_changes')).toEqual([]);
    });

    it("a change line's from is the word of the row it replaced", async () => {
        h.db.tables.intel_standings = [{ subject_id: S1, organization_id: ORG, score: 6, decay_words: ['hostile'], decay_at: ['2026-10-01T00:00:00.000Z'], override_word: null, confidence: 'confirmed', reporters: 3, lines: [], max_level: 0, markers: [], clock_at: null, held: true, rev: 0, computed_at: '2026-10-13T00:00:00.000Z' }];
        await recomputeSubject(ORG, S1, { cause: 'record' }, clock);
        expect(h.db.rows('intel_standing_changes').map((c) => [c.from_word, c.to_word])).toEqual([['hostile', 'watch']]);
    });
});

describe('a renewal and a sighting that crosses it', () => {
    it('a sighting that resets the unanswered renewals before the renewal writes makes the renewal read again', async () => {
        h.db.tables.intel_bulletins = [{
            id: B1, organization_id: ORG, title: 'Pirates', body: 'At Yela.', threat_level: 'hostile', location: null, created_by_id: FILER,
            classification_level: 0, expires_at: new Date(Date.now() + 3_600_000).toISOString(), duration_minutes: 60, filed_at: null,
            renewals: 1, renewals_unsighted: 1, subject_id: null, source_organization_id: null,
        }];
        h.db.beforeWrite.push({ table: 'intel_bulletins', verb: 'update', run: () => { h.db.rows('intel_bulletins')[0].renewals_unsighted = 0; } });
        const err = await refused(renewBulletin(ORG, actor(FILER), { bulletinId: B1, durationMinutes: 60 }));
        expect(httpOf(err)).toBe(409);
        expect(h.db.rows('intel_bulletins')[0]).toMatchObject({ renewals: 1, renewals_unsighted: 0 });
        // Read again, it renews from the reset: one unanswered renewal, not two.
        await renewBulletin(ORG, actor(FILER), { bulletinId: B1, durationMinutes: 60 });
        expect(h.db.rows('intel_bulletins')[0]).toMatchObject({ renewals: 2, renewals_unsighted: 1 });
    });
});
