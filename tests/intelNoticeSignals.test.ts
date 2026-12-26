import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// =============================================================================
// The one `notification_update` rides the base channel every member's socket joins (Clients included). A notice whose
// signal named its recipients would tell every socket who filed (a review's filer), who posted a classified task (its
// answer), who asked for eyes (the verifiers LESS the asker) or who is cleared for a classified advisory (its review rows).
// So EVERY Intelligence notice signals a permission's whole audience, and every resolve of owed work signals the SAME
// audience its opening did (INTEL_SIGNAL_AUDIENCE), never the rows' recipients; a question's resolve, one member's row,
// signals nobody. Each act below is the real writer; only the spine is captured.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb, notices: [] as Array<Record<string, unknown>>, resolves: [] as Array<Record<string, unknown>> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: Record<string, unknown>) => { h.notices.push(input); return { recipientIds: [], notificationIds: [] }; }),
    resolveNotifications: vi.fn(async (input: Record<string, unknown>) => { h.resolves.push(input); return 0; }),
}));
vi.mock('../lib/db/permissionHolders', () => ({ usersHoldingPermission: vi.fn(async () => ({ ids: [11, 12, 13, 14, 15], saturated: false })) }));
vi.mock('../lib/discord', () => ({ sendDiscordChannelMessage: vi.fn(async () => undefined) }));

const records = await import('../lib/db/intelRecords');
const tasks = await import('../lib/db/intelTasks');
const bulletins = await import('../lib/db/intelBulletins');
const advisories = await import('../lib/db/intelAdvisories');
const { INTEL_NOTICE_SOURCES, INTEL_NOTICE_TYPES, INTEL_SIGNAL_AUDIENCE } = await import('../lib/db/intelNotices');
const { ORG, FILER, LOW, HIGH, MANAGE, actor, seedWorld, subject, record, advisory } = await import('./fixtures/intelWorld');

const S1 = '00000000-0000-4000-8000-000000000101';
const R1 = '00000000-0000-4000-8000-000000000201';
const R2 = '00000000-0000-4000-8000-000000000202';
const A1 = '00000000-0000-4000-8000-000000000401';

beforeEach(() => {
    h.notices = [];
    h.resolves = [];
    seedWorld(h.db, {
        intel_subjects: [subject(S1, 'Target')],
        intel_reports: [record(R1, S1), record(R2, S1)],
        warrants: [advisory(A1, S1)],
    });
});

/** Every Intelligence notice type, and the permission audience its signal must name. */
const NOTICE_AUDIENCE: Record<string, string> = {
    [INTEL_NOTICE_TYPES.reportFiled]: 'intel:verify',
    [INTEL_NOTICE_TYPES.question]: 'intel:create',
    [INTEL_NOTICE_TYPES.accepted]: 'intel:create',
    [INTEL_NOTICE_TYPES.rejected]: 'intel:create',
    [INTEL_NOTICE_TYPES.eyes]: 'intel:verify',
    [INTEL_NOTICE_TYPES.taskPosted]: 'intel:create',
    [INTEL_NOTICE_TYPES.taskAnswered]: 'intel:verify',
    [INTEL_NOTICE_TYPES.bulletin]: 'intel:view',
};

describe('every notice signals its permission\'s whole audience, never its recipients', () => {
    it('each act\'s notice, table-driven', async () => {
        await records.askReport(ORG, actor(HIGH), { reportId: R2, question: 'Which pad?' });
        const { id: task } = await tasks.postTask(ORG, actor(LOW), { question: 'Where?', priority: 'standing' });
        const filed = await records.fileRecord(ORG, actor(FILER), { subjectId: S1, what: 'Pad 3.', sureness: 'first_hand', taskId: task }, { kind: 'report' });
        await records.acceptReport(ORG, actor(HIGH), { reportId: filed.id, level: 0 });
        await records.rejectReport(ORG, actor(HIGH), { reportId: R1, reason: 'Not enough.' });
        await tasks.askForEyes(ORG, actor(FILER), { subjectId: S1, note: 'Eyes?' });
        await bulletins.raiseBulletin(ORG, actor(FILER), { title: 'Pirates', body: 'At Yela.', severity: 'hostile', durationMinutes: 60 });
        await bulletins.raiseBulletin(ORG, actor(HIGH), { title: 'Quiet', body: 'Classified.', severity: 'watch', durationMinutes: 60, classificationLevel: 3 });

        const types = h.notices.map((n) => n.type);
        expect(new Set(types)).toEqual(new Set(Object.keys(NOTICE_AUDIENCE)));
        for (const n of h.notices) {
            expect(n.signal, String(n.type)).toBe('audience');
            expect(n.signalAudience, String(n.type)).toEqual({ permission: NOTICE_AUDIENCE[n.type as string] });
        }
    });
});

describe('every resolve of owed work signals its opening\'s audience; a question\'s signals nobody', () => {
    const resolvedFor = (source: string) => h.resolves.filter((r) => r.source === source);

    it('eyes, an advisory\'s review and a bulletin\'s owed work: the permission audience (never the rows\' recipients)', async () => {
        const { id: eyes } = await tasks.askForEyes(ORG, actor(FILER), { subjectId: S1, note: 'Eyes?' });
        await tasks.dismissEyes(ORG, actor(LOW), { eyesId: eyes });
        await advisories.keepAdvisory(ORG, actor(HIGH), { advisoryId: A1 });
        const { id: b } = await bulletins.raiseBulletin(ORG, actor(FILER), { title: 'Pirates', body: 'At Yela.', severity: 'hostile', durationMinutes: 60 });
        await bulletins.endBulletin(ORG, actor(FILER), { bulletinId: b });
        // A report waiting for review, rejected: its rows went only to the verifiers who clear it, so its resolve names
        // the verifiers' whole audience too.
        const filed = await records.fileRecord(ORG, actor(FILER), { subjectId: S1, what: 'Pad 3.', sureness: 'first_hand' }, { kind: 'report' });
        await records.rejectReport(ORG, actor(LOW), { reportId: filed.id, reason: 'Not enough.' });
        for (const source of [INTEL_NOTICE_SOURCES.report, INTEL_NOTICE_SOURCES.eyes, INTEL_NOTICE_SOURCES.advisory, INTEL_NOTICE_SOURCES.bulletin]) {
            const rows = resolvedFor(source);
            expect(rows.length, source).toBeGreaterThan(0);
            for (const r of rows) expect(r, source).toMatchObject({ signal: 'audience', signalAudience: INTEL_SIGNAL_AUDIENCE[source], scope: 'group' });
        }
        expect(INTEL_SIGNAL_AUDIENCE[INTEL_NOTICE_SOURCES.eyes]).toEqual({ permission: 'intel:verify' });
    });

    it('a question\'s row is one member\'s: its resolve signals nobody', async () => {
        await records.askReport(ORG, actor(HIGH), { reportId: R2, question: 'Which pad?' });
        await records.acceptReport(ORG, actor(MANAGE), { reportId: R2, level: 0 });
        const rows = resolvedFor(INTEL_NOTICE_SOURCES.question);
        expect(rows.length).toBeGreaterThan(0);
        for (const r of rows) expect(r).toMatchObject({ signal: 'none' });
    });
});
