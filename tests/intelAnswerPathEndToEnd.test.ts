import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// The reviewer's question as owed work, end to end through the action handlers the dispatcher calls. An officer asks; the
// filer is owed an answer (an `action` row on intel_report_question for the filer alone); the filer answers through
// `intel:answer_question` by the question's id (the payload the screen sends, tests/ intelAnswerPath.test.tsx); the
// question row holds the answer and the owed row resolves, quietly. Nobody else can answer.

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
vi.mock('../lib/db/permissionHolders', () => ({
    usersHoldingPermission: vi.fn(async () => ({ ids: [12, 13, 14], saturated: false })),
}));

const { intelActions } = await import('../api/actions/intel');
const { INTEL_NOTICE_SOURCES } = await import('../lib/db/intelNotices');
const { ORG, FILER, LOW, HIGH, actor, seedWorld, subject, record } = await import('./fixtures/intelWorld');

const S1 = '00000000-0000-4000-8000-00000000d101';
const R1 = '00000000-0000-4000-8000-00000000d201';
const as = (id: number) => ({ organizationId: ORG, userId: id, user: actor(id) as never });

beforeEach(() => {
    h.notices = [];
    h.resolves = [];
    seedWorld(h.db, { intel_subjects: [subject(S1, 'Target')], intel_reports: [record(R1, S1)] });
});

describe('a reviewer\'s question, owed by the filer, answered by the filer', () => {
    it('ask, owed to the filer alone, answered by the question id, stored, resolved quietly; nobody else may answer', async () => {
        const { id } = await intelActions['intel:ask_report']({ ...as(LOW), reportId: R1, question: 'Which pad were they holding?' });
        const owed = h.notices.filter((n) => n.kind === 'action' && n.source === INTEL_NOTICE_SOURCES.question && n.sourceId === String(id));
        expect(owed).toEqual([expect.objectContaining({ to: { users: [FILER] } })]);
        expect(h.db.rows('intel_report_questions')).toEqual([expect.objectContaining({ id, report_id: R1, asked_by: LOW, question: 'Which pad were they holding?' })]);
        expect(h.db.rows('intel_report_questions')[0].answered_at ?? null).toBeNull();

        await expect(intelActions['intel:answer_question']({ ...as(HIGH), questionId: id, answer: 'Not mine.' }))
            .rejects.toThrow('That question is no longer available.');

        await intelActions['intel:answer_question']({ ...as(FILER), questionId: id, answer: 'Pad 3, at Area18.' });
        expect(h.db.rows('intel_report_questions')).toEqual([expect.objectContaining({ id, answer: 'Pad 3, at Area18.', answered_by: FILER, answered_at: expect.any(String) })]);
        expect(h.resolves.filter((r) => r.source === INTEL_NOTICE_SOURCES.question && r.sourceId === String(id)))
            .toEqual([expect.objectContaining({ signal: 'none' })]);

        await expect(intelActions['intel:answer_question']({ ...as(FILER), questionId: id, answer: 'Again.' }))
            .rejects.toThrow('This question was already answered.');
    });
});
