import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// The override and collection
// =============================================================================
// The override: an intel:verify holder replaces a subject's word with a reason, at a level never above their own
// clearance (intel:manage bypasses). The score keeps running underneath (the store recomputes; the row carries both).
// Clearing it needs the officer to SEE it: one above their clearance reads as no override (the same words, no oracle).
// Overrides and recomputes notify nobody.
// Collection: a verifier posts a task (a priority one has a window ending within 30 days; a standing one none), at a level
// within their clearance; a member takes an open task they clear; a hand close is "withdrawn"; an answering report's
// acceptance closes it "answered" and tells its poster; the poster (or intel:manage) reopens it. A subject anyone acts on
// is one they can see something on, else its ONE 404; the watchlist is the member's own.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb, notices: [] as Array<Record<string, unknown>> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: Record<string, unknown>) => { h.notices.push(input); return { recipientIds: [], notificationIds: [] }; }),
    resolveNotifications: vi.fn(async () => 0),
}));

const { overrideStanding, clearOverride, acceptReport, fileRecord } = await import('../lib/db/intelRecords');
const { postTask, takeTask, closeTask, reopenTask, watchSubject, unwatchSubject } = await import('../lib/db/intelTasks');
const { ORG, FILER, LOW, HIGH, MANAGE, actor, seedWorld, subject, record } = await import('./fixtures/intelWorld');
const { RenderableDenial } = await import('../lib/errors');

const S1 = '00000000-0000-4000-8000-000000000101';
const R1 = '00000000-0000-4000-8000-000000000201';
const DAY = 86_400_000;

async function refused(p: Promise<unknown>): Promise<Error> {
    try { await p; } catch (e) { return e as Error; }
    throw new Error('expected a refusal');
}
const httpOf = (e: Error) => (e as InstanceType<typeof RenderableDenial>).httpStatus;
const subj = () => h.db.rows('intel_subjects')[0] as Record<string, unknown>;

beforeEach(() => {
    h.notices = [];
    seedWorld(h.db, { intel_subjects: [subject(S1, 'Target')], intel_reports: [record(R1, S1)] });
});

describe('the override', () => {
    it('writes the word, the reason, its level and who; the row carries it over the running score; nobody is told', async () => {
        await overrideStanding(ORG, actor(LOW), { subjectId: S1, word: 'hostile', reason: 'Fired on our medevac.', level: 1 });
        expect(subj()).toMatchObject({ override_word: 'hostile', override_reason: 'Fired on our medevac.', override_level: 1, override_by: LOW });
        expect(h.db.rows('intel_standings')[0]).toMatchObject({ override_word: 'hostile', score: 0 });
        expect(h.db.rows('intel_standing_changes')[0]).toMatchObject({ to_word: 'hostile', cause: 'override', by: LOW, cause_max_level: 1 });
        expect(h.notices).toEqual([]);
    });

    it('a level above the officer\'s own is refused; a word outside the six, or no reason, is refused in words', async () => {
        expect((await refused(overrideStanding(ORG, actor(LOW), { subjectId: S1, word: 'hostile', reason: 'x', level: 2 }))).message).toBe('You cannot classify content above your own clearance level.');
        expect((await refused(overrideStanding(ORG, actor(LOW), { subjectId: S1, word: 'evil', reason: 'x' }))).message).toMatch(/Hostile, Caution, Watch, Unknown, Clear or Trusted/);
        expect((await refused(overrideStanding(ORG, actor(LOW), { subjectId: S1, word: 'watch', reason: '  ' }))).message).toMatch(/Enter a reason/);
        await overrideStanding(ORG, actor(MANAGE), { subjectId: S1, word: 'watch', reason: 'Manager.', level: 5 });
        expect(subj().override_level).toBe(5);
    });

    it('a subject the officer can see nothing on is its ONE 404', async () => {
        h.db.rows('intel_reports')[0].classification_level = 3;
        expect(httpOf(await refused(overrideStanding(ORG, actor(LOW), { subjectId: S1, word: 'watch', reason: 'x' })))).toBe(404);
    });

    it('clearing needs the officer to see it: one above their clearance reads as none (no oracle)', async () => {
        await overrideStanding(ORG, actor(HIGH), { subjectId: S1, word: 'hostile', reason: 'Above you.', level: 3 });
        const err = await refused(clearOverride(ORG, actor(LOW), { subjectId: S1 }));
        expect(err.message).toBe('This file has no override to clear.');
        subj().override_word = null; subj().override_reason = null; subj().override_level = null; subj().override_at = null; subj().override_by = null;
        expect((await refused(clearOverride(ORG, actor(LOW), { subjectId: S1 }))).message).toBe(err.message);
        await overrideStanding(ORG, actor(HIGH), { subjectId: S1, word: 'hostile', reason: 'Above you.', level: 3 });
        await clearOverride(ORG, actor(HIGH), { subjectId: S1 });
        expect(subj()).toMatchObject({ override_word: null, override_reason: null, override_level: null });
        expect(h.db.rows('intel_standings')[0].override_word).toBeNull();
    });
});

describe('collection', () => {
    const future = (days: number) => new Date(Date.now() + days * DAY).toISOString();

    it('a priority task needs a window ending within 30 days; a standing one none; a level within the poster\'s clearance', async () => {
        expect((await refused(postTask(ORG, actor(LOW), { question: 'Where does he dock?' }))).message).toMatch(/need an end time/);
        expect((await refused(postTask(ORG, actor(LOW), { question: 'x', windowEndsAt: future(31) }))).message).toMatch(/up to 30 days/);
        expect((await refused(postTask(ORG, actor(LOW), { question: 'x', priority: 'standing', level: 2 }))).message).toBe('You cannot classify content above your own clearance level.');
        const { id } = await postTask(ORG, actor(LOW), { question: 'Where does he dock?', windowEndsAt: future(3), subjectId: S1, placeKey: 501 });
        expect(h.db.rows('intel_collection_tasks')[0]).toMatchObject({ id, posted_by: LOW, priority: 'priority', subject_id: S1, platform_location_id: 501 });
        // An unclassified task tells the takers (signalling their whole audience); a classified one tells nobody.
        expect(h.notices[0]).toMatchObject({ to: { permission: 'intel:create' }, signal: 'audience', excludeUserIds: [LOW] });
        await postTask(ORG, actor(LOW), { question: 'Quiet one', priority: 'standing', level: 1 });
        expect(h.notices).toHaveLength(1);
    });

    it('a member takes an open task they clear (their own name only); a closed or above-clearance one is refused', async () => {
        const { id } = await postTask(ORG, actor(HIGH), { question: 'x', priority: 'standing', level: 3 });
        expect(httpOf(await refused(takeTask(ORG, actor(FILER), { taskId: id })))).toBe(404);
        const open = (await postTask(ORG, actor(LOW), { question: 'y', priority: 'standing' })).id;
        await takeTask(ORG, actor(FILER), { taskId: open });
        await takeTask(ORG, actor(FILER), { taskId: open });
        expect(h.db.rows('intel_task_takers')).toEqual([expect.objectContaining({ task_id: open, user_id: FILER, organization_id: ORG })]);
        await closeTask(ORG, actor(LOW), { taskId: open });
        expect(h.db.rows('intel_collection_tasks').find((t) => t.id === open)).toMatchObject({ closed_reason: 'withdrawn', closed_by: LOW });
        expect(httpOf(await refused(takeTask(ORG, actor(FILER), { taskId: open })))).toBe(409);
    });

    it('an answering report\'s acceptance closes the task "answered" and tells its poster; the poster reopens it', async () => {
        const { id: task } = await postTask(ORG, actor(LOW), { question: 'Where?', priority: 'standing' });
        h.notices = [];
        const filed = await fileRecord(ORG, actor(FILER), { handle: 'Target', what: 'Pad 3.', sureness: 'first_hand', taskId: task }, { kind: 'report' });
        await acceptReport(ORG, actor(HIGH), { reportId: filed.id, level: 0 });
        expect(h.db.rows('intel_collection_tasks')[0]).toMatchObject({ closed_reason: 'answered', closed_by: HIGH });
        expect(h.notices.find((n) => n.type === 'intel_task_answered')).toMatchObject({ to: { users: [LOW] } });
        expect((await refused(reopenTask(ORG, actor(HIGH), { taskId: task }))).message).toBe('Only its poster can reopen this task.');
        await reopenTask(ORG, actor(LOW), { taskId: task });
        expect(h.db.rows('intel_collection_tasks')[0]).toMatchObject({ closed_at: null, closed_reason: null });
    });

    it('the watchlist: a subject the member can read, as themselves; another subject is its 404', async () => {
        await watchSubject(ORG, actor(FILER), { subjectId: S1 });
        expect(h.db.rows('intel_watch')).toEqual([expect.objectContaining({ subject_id: S1, user_id: FILER, organization_id: ORG })]);
        h.db.rows('intel_reports')[0].classification_level = 3;
        expect(httpOf(await refused(watchSubject(ORG, actor(LOW), { subjectId: S1 })))).toBe(404);
        await unwatchSubject(ORG, actor(FILER), { subjectId: S1 });
        expect(h.db.rows('intel_watch')).toEqual([]);
    });
});
