import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// Every piece of Intelligence owed work is written only beside its resolve path
// =============================================================================
// An action row nobody resolves is a permanent badge item the member cannot delete. So each owed-work source in
// lib/db/intelNotices.ts INTEL_NOTICE_SOURCES names the acts that resolve it (INTEL_RESOLVE_PAIRS), each a real,
// dispatchable action, and each act is proved here BY BEHAVIOUR to resolve its subject's rows: intel_report a
// report waiting for review: accepted, rejected, withdrawn, deleted (one or in bulk); intel_report_question
// answered by the filer; or the report accepted, rejected, withdrawn or deleted; intel_eyes answered with a task
// (posted against it, or named), or dismissed; intel_advisory the sweep's review row: kept, amended, rescinded
// or deleted (and the bulk delete); intel_bulletin the sweep's legacy-indefinite row: renewed with a window,
// ended or deleted. A resolve on ONE member's row signals nobody: the filer's own question rows close quietly.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb, notices: [] as Array<Record<string, unknown>>, resolves: [] as Array<Record<string, unknown>> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: Record<string, unknown>) => { h.notices.push(input); return { recipientIds: [], notificationIds: [] }; }),
    resolveNotifications: vi.fn(async (input: Record<string, unknown>) => { h.resolves.push(input); return 1; }),
}));
vi.mock('../lib/discord', () => ({ sendDiscordChannelMessage: vi.fn(async () => undefined) }));
// The holders the audiences walk, as the world's permissions say (tests/fixtures/intelWorld.ts): the verifiers are LOW,
// HIGH and MANAGE; MANAGE alone holds intel:manage. Their clearance and caveats are the world's own rows.
vi.mock('../lib/db/permissionHolders', () => ({
    usersHoldingPermission: vi.fn(async (_org: string, permission: string) => ({
        ids: permission === 'intel:manage' ? [14] : permission === 'intel:verify' ? [12, 13, 14] : [11, 12, 13, 14, 15],
        saturated: false,
    })),
}));

const records = await import('../lib/db/intelRecords');
const advisories = await import('../lib/db/intelAdvisories');
const bulletins = await import('../lib/db/intelBulletins');
const sources = await import('../lib/db/intelSources');
const tasks = await import('../lib/db/intelTasks');
const { INTEL_NOTICE_SOURCES, INTEL_RESOLVE_PAIRS } = await import('../lib/db/intelNotices');
const { ORG, FILER, LOW, HIGH, MANAGE, actor, seedWorld, subject, record, advisory } = await import('./fixtures/intelWorld');

const S1 = '00000000-0000-4000-8000-000000000101';
const R1 = '00000000-0000-4000-8000-000000000201';
const A1 = '00000000-0000-4000-8000-000000000401';

const resolvedFor = (source: string, sourceId: string) => h.resolves.filter((r) => r.source === source && r.sourceId === sourceId);

beforeEach(() => {
    h.notices = [];
    h.resolves = [];
    seedWorld(h.db, {
        intel_subjects: [subject(S1, 'Target')],
        intel_reports: [record(R1, S1)],
        warrants: [advisory(A1, S1)],
    });
});

describe('the pairs are real', () => {
    it('every owed-work source has at least one resolving act', () => {
        for (const source of Object.values(INTEL_NOTICE_SOURCES)) {
            expect(INTEL_RESOLVE_PAIRS[source]?.length, source).toBeGreaterThan(0);
        }
    });

    it('every resolving act is mapped in fullPermissionMap and has a handler', async () => {
        vi.resetModules();
        const { fullPermissionMap } = await import('../api/services');
        const { intelActions } = await import('../api/actions/intel');
        for (const act of Object.values(INTEL_RESOLVE_PAIRS).flat()) {
            expect(fullPermissionMap[act], act).toEqual(expect.any(String));
            expect(Object.hasOwn(intelActions, act), act).toBe(true);
        }
    });
});

describe('intel_report: the verifiers\' owed review of a waiting report', () => {
    async function file(): Promise<string> {
        const { id } = await records.fileRecord(ORG, actor(FILER), { subjectId: S1, what: 'Two ships at the pads.', sureness: 'first_hand' }, { kind: 'report' });
        const n = h.notices.find((x) => x.kind === 'action' && x.source === INTEL_NOTICE_SOURCES.report && x.sourceId === id);
        expect(n).toMatchObject({ category: 'work', push: false, signal: 'audience', signalAudience: { permission: 'intel:verify' } });
        return id;
    }

    for (const [act, run] of [
        ['accepted', (id: string) => records.acceptReport(ORG, actor(LOW), { reportId: id })],
        ['rejected', (id: string) => records.rejectReport(ORG, actor(LOW), { reportId: id, reason: 'Not enough.' })],
        ['withdrawn', (id: string) => records.withdrawReport(ORG, actor(FILER), id)],
        ['deleted', (id: string) => records.deleteReport(ORG, actor(MANAGE), id)],
        ['bulk-deleted', (id: string) => records.bulkDelete(ORG, actor(MANAGE), { reportIds: [id] })],
    ] as const) {
        it(`the report ${act} resolves it for every verifier`, async () => {
            const id = await file();
            expect(resolvedFor(INTEL_NOTICE_SOURCES.report, id)).toEqual([]);
            await run(id);
            expect(resolvedFor(INTEL_NOTICE_SOURCES.report, id)).toEqual([expect.objectContaining({ scope: 'group', signal: 'audience' })]);
        });
    }

    it('an encounter waits for review too', async () => {
        const { id } = await records.fileRecord(ORG, actor(FILER), { subjectId: S1 }, { kind: 'encounter' });
        expect(h.notices.find((x) => x.source === INTEL_NOTICE_SOURCES.report && x.sourceId === id)).toMatchObject({ kind: 'action' });
    });
});

describe('intel_report_question: the filer\'s owed answer', () => {
    async function ask(): Promise<string> {
        const { id } = await records.askReport(ORG, actor(LOW), { reportId: R1, question: 'Which pad?' });
        const n = h.notices.find((x) => x.kind === 'action' && x.source === INTEL_NOTICE_SOURCES.question && x.sourceId === String(id));
        expect(n).toMatchObject({ to: { users: [FILER] }, category: 'about_me', signal: 'audience' });
        return String(id);
    }

    it('the filer\'s answer resolves it, quietly', async () => {
        const q = await ask();
        await records.answerQuestion(ORG, actor(FILER), { questionId: Number(q), answer: 'Pad 3.' });
        expect(resolvedFor(INTEL_NOTICE_SOURCES.question, q)).toEqual([expect.objectContaining({ scope: 'group', signal: 'none' })]);
    });

    it('only the filer answers: to anyone else the question does not exist', async () => {
        const q = await ask();
        await expect(records.answerQuestion(ORG, actor(LOW), { questionId: Number(q), answer: 'x' })).rejects.toThrow('That question is no longer available.');
        expect(resolvedFor(INTEL_NOTICE_SOURCES.question, q)).toEqual([]);
    });

    for (const [act, run] of [
        ['accept', () => records.acceptReport(ORG, actor(LOW), { reportId: R1, level: 0 })],
        ['reject', () => records.rejectReport(ORG, actor(LOW), { reportId: R1, reason: 'Not enough.' })],
        ['withdraw', () => records.withdrawReport(ORG, actor(FILER), R1)],
        ['delete', () => records.deleteReport(ORG, actor(MANAGE), R1)],
        ['bulk delete', () => records.bulkDelete(ORG, actor(MANAGE), { reportIds: [R1] })],
    ] as const) {
        it(`the report ${act === 'bulk delete' ? 'bulk-deleted' : `${act}ed`} resolves it, quietly`, async () => {
            const q = await ask();
            await run();
            expect(resolvedFor(INTEL_NOTICE_SOURCES.question, q)).toEqual([expect.objectContaining({ scope: 'group', signal: 'none' })]);
        });
    }
});

describe('intel_eyes: the verifiers\' owed look', () => {
    async function askEyes(): Promise<string> {
        // The asker can read the subject: their own record is on it.
        const { id } = await tasks.askForEyes(ORG, actor(FILER), { subjectId: S1, note: 'Seen him twice.' });
        // The verifiers who can read the subject (its record and advisory are level 0: all three), the asker left out.
        const n = h.notices.find((x) => x.source === INTEL_NOTICE_SOURCES.eyes && x.sourceId === id);
        expect(n).toMatchObject({ kind: 'action', signal: 'audience', signalAudience: { permission: 'intel:verify' } });
        expect([...((n?.to as { users: number[] }).users)].sort()).toEqual([LOW, HIGH, MANAGE]);
        return id;
    }

    it('dismissed resolves it', async () => {
        const e = await askEyes();
        await tasks.dismissEyes(ORG, actor(LOW), { eyesId: e });
        expect(resolvedFor(INTEL_NOTICE_SOURCES.eyes, e)).toHaveLength(1);
        expect(h.db.rows('intel_eyes_requests')[0]).toMatchObject({ dismissed_by: LOW });
    });

    it('a task posted against it answers it', async () => {
        const e = await askEyes();
        const { id } = await tasks.postTask(ORG, actor(LOW), { question: 'Where does he dock?', priority: 'standing', eyesId: e });
        expect(resolvedFor(INTEL_NOTICE_SOURCES.eyes, e)).toHaveLength(1);
        expect(h.db.rows('intel_eyes_requests')[0]).toMatchObject({ answer_task_id: id, answered_by: LOW });
    });

    it('naming a task already posted answers it', async () => {
        const e = await askEyes();
        const { id } = await tasks.postTask(ORG, actor(LOW), { question: 'Where?', priority: 'standing' });
        await tasks.answerEyes(ORG, actor(LOW), { eyesId: e, taskId: id });
        expect(resolvedFor(INTEL_NOTICE_SOURCES.eyes, e)).toHaveLength(1);
    });

    it('an ask on a subject the asker cannot read is the subject\'s 404, and tells nobody', async () => {
        h.db.rows('intel_reports')[0].classification_level = 3;
        h.db.rows('warrants')[0].classification_level = 3;
        await expect(tasks.askForEyes(ORG, actor(FILER, { id: 77 }), { subjectId: S1, note: 'x' })).rejects.toThrow('That file is no longer available.');
        expect(h.notices).toEqual([]);
    });
});

describe('the sweep\'s owed work: every resolving act resolves its subject', () => {
    for (const [act, run] of [
        ['keep', () => advisories.keepAdvisory(ORG, actor(HIGH), { advisoryId: A1 })],
        ['amend', () => advisories.amendAdvisory(ORG, actor(HIGH), { advisoryId: A1, severity: 'extreme' })],
        ['rescind', () => advisories.rescindAdvisory(ORG, actor(HIGH), { advisoryId: A1, reason: 'Done.' })],
        ['delete', () => advisories.deleteAdvisory(ORG, actor(HIGH), { advisoryId: A1 })],
        ['bulk delete', () => records.bulkDelete(ORG, actor(MANAGE), { advisoryIds: [A1] })],
    ] as const) {
        it(`an advisory's review: ${act}`, async () => {
            // The review is owed only once the nightly flagged it (its date passed).
            Object.assign(h.db.rows('warrants').find((w) => w.id === A1) as Record<string, unknown>, {
                review_due_at: new Date(Date.now() - 3_600_000).toISOString(), review_flagged_at: new Date(Date.now() - 60_000).toISOString(),
            });
            await run();
            expect(resolvedFor(INTEL_NOTICE_SOURCES.advisory, A1)).toEqual([expect.objectContaining({ scope: 'group' })]);
        });
    }

    for (const act of ['renew', 'end', 'delete'] as const) {
        it(`a legacy-indefinite bulletin: ${act}`, async () => {
            const id = '00000000-0000-4000-8000-000000000501';
            h.db.rows('intel_bulletins').push({ id, organization_id: ORG, title: 'Old', body: 'Pinned.', threat_level: 'High', location: null, created_by_id: FILER, classification_level: 0, expires_at: '9999-12-31T23:59:59.000Z', duration_minutes: 0, filed_at: null, renewals: 0, renewals_unsighted: 0, subject_id: null, source_organization_id: null, indefinite_flagged_at: '2026-10-13T00:00:00.000Z' });
            if (act === 'renew') await bulletins.renewBulletin(ORG, actor(LOW), { bulletinId: id, durationMinutes: 60 });
            if (act === 'end') await bulletins.endBulletin(ORG, actor(LOW), { bulletinId: id });
            if (act === 'delete') await bulletins.deleteBulletin(ORG, actor(MANAGE), { bulletinId: id });
            expect(resolvedFor(INTEL_NOTICE_SOURCES.bulletin, id)).toHaveLength(1);
            if (act === 'renew') expect(h.db.rows('intel_bulletins')[0]).toMatchObject({ duration_minutes: 60, indefinite_flagged_at: null });
        });
    }

    it('a flagged feed bulletin whose source is then blocked: its flag clears and its rows close; another tier closes nothing', async () => {
        const F1 = '00000000-0000-4000-8000-000000000701';
        const id = '00000000-0000-4000-8000-000000000502';
        const other = '00000000-0000-4000-8000-000000000503';
        h.db.tables.trusted_intel_feeds = [{ id: F1, organization_id: ORG, partner_organization_id: null, name: 'Feed' }];
        h.db.tables.intel_source_tiers = [];
        const flagged = (bid: string, feed: string | null) => ({ id: bid, organization_id: ORG, title: 'Old', body: 'Pinned.', threat_level: 'High', location: null, created_by_id: null, classification_level: 0, expires_at: '9999-12-31T23:59:59.000Z', duration_minutes: 0, filed_at: null, renewals: 0, renewals_unsighted: 0, subject_id: null, source_organization_id: null, source_feed_id: feed, indefinite_flagged_at: '2026-10-13T00:00:00.000Z' });
        h.db.rows('intel_bulletins').push(flagged(id, F1), flagged(other, null));
        await sources.setSourceTier(ORG, actor(MANAGE), { feedId: F1, tier: 'review' });
        expect(resolvedFor(INTEL_NOTICE_SOURCES.bulletin, id)).toEqual([]);
        await sources.setSourceTier(ORG, actor(MANAGE), { feedId: F1, tier: 'blocked' });
        expect(resolvedFor(INTEL_NOTICE_SOURCES.bulletin, id)).toEqual([expect.objectContaining({ resolvedBy: { by: 'system', reason: 'blocked' }, scope: 'group' })]);
        expect(h.db.rows('intel_bulletins').find((b) => b.id === id)?.indefinite_flagged_at).toBeNull();
        expect(resolvedFor(INTEL_NOTICE_SOURCES.bulletin, other)).toEqual([]);
        expect(h.db.rows('intel_bulletins').find((b) => b.id === other)?.indefinite_flagged_at).toBe('2026-10-13T00:00:00.000Z');
    });
});
