import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// An AI read is built from records as they WERE. When a record on its subject changes its level or caveats, or is deleted,
// the subject's reads go (lib/db/intelCommon.ts dropAiReads, before AND after the record's own write), so a read never
// reaches a reader below what it now draws on, and a drop that fails writes nothing (a retry reaches it again). The REAL
// record writers run against the row-store fake.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async () => 1),
}));
vi.mock('../lib/discord', () => ({ sendDiscordChannelMessage: vi.fn(async () => undefined) }));
vi.mock('../lib/db/permissionHolders', () => ({
    usersHoldingPermission: vi.fn(async () => ({ ids: [12, 13, 14], saturated: false })),
}));

const records = await import('../lib/db/intelRecords');
const notifications = await import('../lib/db/notifications');
const { ORG, FILER, LOW, MANAGE, actor, seedWorld, subject, record } = await import('./fixtures/intelWorld');

const S1 = '00000000-0000-4000-8000-00000000c101';
const S2 = '00000000-0000-4000-8000-00000000c102';
const R1 = '00000000-0000-4000-8000-00000000c201';
const R2 = '00000000-0000-4000-8000-00000000c202';

const aiRead = (id: string, subjectId: string) => ({
    id, organization_id: ORG, subject_id: subjectId, generated_by: MANAGE, used_max_level: 0, used_markers: [],
    summary: 'A read.', model: 'gemini-2.5-flash', generated_at: '2026-10-11T00:00:00.000Z',
});
const reads = () => h.db.rows('intel_ai_reads').map((r) => r.subject_id);

beforeEach(() => {
    seedWorld(h.db, {
        intel_subjects: [subject(S1, 'Target'), subject(S2, 'Other')],
        intel_reports: [record(R1, S1), record(R2, S2)],
        intel_ai_reads: [aiRead('a1a1a1a1-0000-4000-8000-000000000001', S1), aiRead('a1a1a1a1-0000-4000-8000-000000000002', S2)],
    });
    vi.mocked(notifications.resolveNotifications).mockClear();
    vi.mocked(notifications.notify).mockClear();
});

describe('a record\'s level or caveats change: its subject\'s AI reads go, no other subject\'s', () => {
    it('accepted at a higher level', async () => {
        await records.acceptReport(ORG, actor(LOW), { reportId: R1, level: 1 });
        expect(reads()).toEqual([S2]);
    });

    it('accepted with a caveat added', async () => {
        await records.acceptReport(ORG, actor(MANAGE), { reportId: R1, level: 0, markerIds: [7] });
        expect(reads()).toEqual([S2]);
    });

    it('the filer\'s edit of its level', async () => {
        await records.updateReport(ORG, actor(FILER), R1, { suggestedLevel: 1 });
        expect(reads()).toEqual([S2]);
    });

    it('accepted as another kind at the same level: the record leaves its subject, and that subject read goes', async () => {
        const res = await records.acceptReport(ORG, actor(LOW), { reportId: R1, level: 0, subjectKind: 'org' });
        expect(res.subjectId).not.toBe(S1);
        expect((h.db.rows('intel_reports').find((r) => r.id === R1) as Record<string, unknown>).subject_id).toBe(res.subjectId);
        expect(reads()).toEqual([S2]);
    });

    it('an acceptance that changes neither keeps the read', async () => {
        await records.acceptReport(ORG, actor(LOW), { reportId: R1, level: 0 });
        expect(reads()).toEqual([S1, S2]);
    });
});

describe('a record deleted: its subject\'s AI reads go', () => {
    it('one record', async () => {
        await records.deleteReport(ORG, actor(MANAGE), R1);
        expect(reads()).toEqual([S2]);
    });

    it('in bulk', async () => {
        await records.bulkDelete(ORG, actor(MANAGE), { reportIds: [R1, R2] });
        expect(reads()).toEqual([]);
    });
});

describe('a drop that fails writes nothing: the record is unchanged, and the retry drops the read', () => {
    const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };

    it('an acceptance at a higher level', async () => {
        h.db.failNext.push({ table: 'intel_ai_reads', verb: 'delete', error: TIMEOUT });
        await expect(records.acceptReport(ORG, actor(LOW), { reportId: R1, level: 1 })).rejects.toBeTruthy();
        const rec = h.db.rows('intel_reports').find((r) => r.id === R1) as Record<string, unknown>;
        expect(rec.classification_level).toBe(0);
        expect(rec.review_state).toBe('unverified');
        expect(reads()).toEqual([S1, S2]);
        await records.acceptReport(ORG, actor(LOW), { reportId: R1, level: 1 });
        expect(reads()).toEqual([S2]);
        expect((h.db.rows('intel_reports').find((r) => r.id === R1) as Record<string, unknown>).classification_level).toBe(1);
    });

    it('a filer edit of its level', async () => {
        h.db.failNext.push({ table: 'intel_ai_reads', verb: 'delete', error: TIMEOUT });
        await expect(records.updateReport(ORG, actor(FILER), R1, { suggestedLevel: 1 })).rejects.toBeTruthy();
        expect(reads()).toEqual([S1, S2]);
        await records.updateReport(ORG, actor(FILER), R1, { suggestedLevel: 1 });
        expect(reads()).toEqual([S2]);
    });

    it('a delete, one and in bulk', async () => {
        h.db.failNext.push({ table: 'intel_ai_reads', verb: 'delete', error: TIMEOUT });
        await expect(records.deleteReport(ORG, actor(MANAGE), R1)).rejects.toBeTruthy();
        expect(h.db.rows('intel_reports').map((r) => r.id)).toContain(R1);
        expect(reads()).toEqual([S1, S2]);
        h.db.failNext.push({ table: 'intel_ai_reads', verb: 'delete', error: TIMEOUT });
        await expect(records.bulkDelete(ORG, actor(MANAGE), { reportIds: [R1, R2] })).rejects.toBeTruthy();
        expect(h.db.rows('intel_reports').map((r) => r.id).sort()).toEqual([R1, R2].sort());
        await records.bulkDelete(ORG, actor(MANAGE), { reportIds: [R1, R2] });
        expect(reads()).toEqual([]);
    });
});

describe('a drop that fails AFTER the write has committed: logged, and the act still finishes', () => {
    const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
    /** The first drop succeeds; the record's write then queues a failure for the second. */
    const failSecondDrop = (verb: 'update' | 'delete') => h.db.beforeWrite.push({
        table: 'intel_reports', verb, run: () => { h.db.failNext.push({ table: 'intel_ai_reads', verb: 'delete', error: TIMEOUT }); },
    });

    it('an acceptance at a higher level: the owed review closes, the filer is told and the standing recomputes', async () => {
        failSecondDrop('update');
        await records.acceptReport(ORG, actor(LOW), { reportId: R1, level: 1 });
        const rec = h.db.rows('intel_reports').find((r) => r.id === R1) as Record<string, unknown>;
        expect(rec.review_state).toBe('accepted');
        expect(rec.classification_level).toBe(1);
        expect(vi.mocked(notifications.resolveNotifications)).toHaveBeenCalled();
        expect(vi.mocked(notifications.notify)).toHaveBeenCalled();
        expect(h.db.calls.some((c) => c.table === 'intel_standings' && c.verb !== 'select')).toBe(true);
        expect(reads()).toEqual([S2]); // the first drop took it
    });

    it('a delete: the record goes and its owed review still closes', async () => {
        failSecondDrop('delete');
        await expect(records.deleteReport(ORG, actor(MANAGE), R1)).resolves.toEqual({ id: R1, subjectId: S1 });
        expect(h.db.rows('intel_reports').map((r) => r.id)).not.toContain(R1);
        expect(vi.mocked(notifications.resolveNotifications)).toHaveBeenCalled();
    });

    it('a bulk delete: the records go and their owed reviews still close', async () => {
        failSecondDrop('delete');
        await expect(records.bulkDelete(ORG, actor(MANAGE), { reportIds: [R1, R2] })).resolves.toEqual(expect.objectContaining({ reports: 2 }));
        expect(h.db.rows('intel_reports')).toEqual([]);
        expect(vi.mocked(notifications.resolveNotifications)).toHaveBeenCalled();
    });
});

describe('a read stored between the first drop and the write goes too', () => {
    it('an acceptance at a higher level', async () => {
        h.db.rows('intel_ai_reads').splice(0);
        h.db.beforeWrite.push({ table: 'intel_reports', verb: 'update', run: () => { h.db.rows('intel_ai_reads').push(aiRead('a1a1a1a1-0000-4000-8000-000000000009', S1)); } });
        await records.acceptReport(ORG, actor(LOW), { reportId: R1, level: 1 });
        expect(reads()).toEqual([]);
    });
});
