import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';
import { capturedRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// One leading "@" a filer pasted is no part of a subject's handle at the server, as the screens compare; the bulk affiliation
// is an org's name as shown; no text is refused in words (never a 500), and the name is written through cleanDisplayName. The
// REAL fileRecord and bulkUpdateIntelAffiliation over the intelligence write store.
// =============================================================================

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
vi.mock('../lib/discord', () => ({ sendDiscordChannelMessage: vi.fn(async () => undefined) }));

const records = await import('../lib/db/intelRecords');
const { bulkUpdateIntelAffiliation } = await import('../lib/db/intel');
const { ORG, FILER, MANAGE, actor, seedWorld, subject, record } = await import('./fixtures/intelWorld');

const S1 = '00000000-0000-4000-8000-000000000101';
const R1 = '00000000-0000-4000-8000-000000000201';

async function refused(p: Promise<unknown>): Promise<Error> {
    try { await p; } catch (e) { return e as Error; }
    throw new Error('expected a refusal');
}

beforeEach(() => {
    seedWorld(h.db, { intel_subjects: [subject(S1, 'Target')], intel_reports: [record(R1, S1)] });
});

describe('a pasted "@" at filing', () => {
    it('"@Target" files onto the subject on file as "Target", no second subject made', async () => {
        const filed = await records.fileRecord(ORG, actor(FILER), { handle: '  @Target ', what: 'Seen at Yela.', sureness: 'first_hand' }, { kind: 'report' });
        expect(filed.subjectId).toBe(S1);
        expect(h.db.rows('intel_subjects').map((s) => s.handle)).toEqual(['Target']);
    });

    it('a new "@Name" is made as "Name"; a bare "@" is no handle', async () => {
        const filed = await records.fileRecord(ORG, actor(FILER), { handle: '@Nomad', what: 'Seen.', sureness: 'first_hand' }, { kind: 'report' });
        expect(h.db.rows('intel_subjects').find((s) => s.id === filed.subjectId)?.handle).toBe('Nomad');
        const e = await refused(records.fileRecord(ORG, actor(FILER), { handle: '@', what: 'Seen.', sureness: 'first_hand' }, { kind: 'report' }));
        expect(e.message).toBe('A subject needs a handle.');
    });
});

// A subject filed before the strip ("@Ace") is never joined by a new near-duplicate ("Ace"); pairs already on file stay.
describe('a subject still keyed with its "@"', () => {
    const S2 = '00000000-0000-4000-8000-000000000102';
    const S3 = '00000000-0000-4000-8000-000000000103';

    it("a filing that would make \"Ace\" beside \"@Ace\" files onto that one, with the filing's spelling", async () => {
        seedWorld(h.db, { intel_subjects: [subject(S2, '@ACE')] });
        for (const handle of ['Ace', '@ace']) {
            const filed = await records.fileRecord(ORG, actor(FILER), { handle, what: 'Seen.', sureness: 'first_hand' }, { kind: 'report' });
            expect(filed.subjectId).toBe(S2);
        }
        expect(h.db.rows('intel_subjects').map((s) => [s.id, s.handle])).toEqual([[S2, 'ace']]);
    });

    it('"Ace" and "@Ace" both on file: the filing lands on "Ace" and neither is merged; another kind never matches', async () => {
        seedWorld(h.db, { intel_subjects: [subject(S2, '@Ace'), subject(S3, 'Ace'), subject(S1, '@Nomad', { kind: 'org' })] });
        const filed = await records.fileRecord(ORG, actor(FILER), { handle: 'Ace', what: 'Seen.', sureness: 'first_hand' }, { kind: 'report' });
        expect(filed.subjectId).toBe(S3);
        const other = await records.fileRecord(ORG, actor(FILER), { handle: 'Nomad', what: 'Seen.', sureness: 'first_hand' }, { kind: 'report' });
        expect([S1, S2, S3]).not.toContain(other.subjectId);
        expect(h.db.rows('intel_subjects').map((s) => s.handle).sort()).toEqual(['@Ace', '@Nomad', 'Ace', 'Nomad']);
    });

    it('a "*" in a handle is itself: "A*e" never files onto "@a%e", and does file onto "@A*e"', async () => {
        seedWorld(h.db, { intel_subjects: [subject(S2, '@a%e')] });
        const apart = await records.fileRecord(ORG, actor(FILER), { handle: 'A*e', what: 'Seen.', sureness: 'first_hand' }, { kind: 'report' });
        expect(apart.subjectId).not.toBe(S2);
        expect(h.db.rows('intel_subjects').map((s) => s.handle).sort()).toEqual(['@a%e', 'A*e']);
        seedWorld(h.db, { intel_subjects: [subject(S3, '@A*e')] });
        const onto = await records.fileRecord(ORG, actor(FILER), { handle: 'a*E', what: 'Seen.', sureness: 'first_hand' }, { kind: 'report' });
        expect(onto.subjectId).toBe(S3);
    });
});

// 16.0.7: a member could not put a person in an org, neither filing the report nor editing it (only Set affiliation wrote it).
describe('a report puts its person in an org (16.0.7)', () => {
    const said = { what: 'Flying with them at Yela.', sureness: 'first_hand' };
    const theirs = (id: string) => h.db.rows('intel_reports').find((r) => r.id === id)?.affiliated_org;

    it('filed with the report by any filer; none, and it is empty', async () => {
        const filed = await records.fileRecord(ORG, actor(FILER), { subjectId: S1, ...said, affiliatedOrg: '  Nine-Tails ' }, { kind: 'report' });
        expect(theirs(filed.id)).toBe('Nine-Tails');
        const bare = await records.fileRecord(ORG, actor(FILER), { subjectId: S1, ...said }, { kind: 'report' });
        expect(theirs(bare.id)).toBeNull();
    });

    it('an org is put in no org: refused in words, and no file is made for it; a name past the limit is refused', async () => {
        const subjects = h.db.rows('intel_subjects').length;
        const e = await refused(records.fileRecord(ORG, actor(FILER), { handle: 'New Org', subjectKind: 'org', ...said, affiliatedOrg: 'Nine-Tails' }, { kind: 'report' }));
        expect(e.message).toBe('Only a person can be affiliated with an org.');
        expect(h.db.rows('intel_subjects')).toHaveLength(subjects);
        const long = await refused(records.fileRecord(ORG, actor(FILER), { subjectId: S1, ...said, affiliatedOrg: 'x'.repeat(201) }, { kind: 'report' }));
        expect(long.message).toBe('An affiliation is 200 characters at most.');
    });

    it('its filer sets, changes and clears it while the report waits, and never after it is decided', async () => {
        const { id } = await records.fileRecord(ORG, actor(FILER), { subjectId: S1, ...said }, { kind: 'report' });
        await records.updateReport(ORG, actor(FILER), id, { affiliatedOrg: 'Nine-Tails' });
        expect(theirs(id)).toBe('Nine-Tails');
        await records.updateReport(ORG, actor(FILER), id, { affiliatedOrg: null });
        expect(theirs(id)).toBeNull();
        (h.db.rows('intel_reports').find((r) => r.id === id) as Record<string, unknown>).review_state = 'accepted';
        const e = await refused(records.updateReport(ORG, actor(FILER), id, { affiliatedOrg: 'Nine-Tails' }));
        expect(e.message).toBe('This report was already reviewed: it can no longer be edited.');
    });
});

describe('an affiliation holds only on a person, spelled as the org\'s file is (16.0.7)', () => {
    const onOrg = (over: Record<string, unknown> = {}) => seedWorld(h.db, {
        intel_subjects: [subject(S1, 'Nine-Tails', { kind: 'org' })], intel_reports: [record(R1, S1, { review_state: 'unverified', created_by_id: FILER, ...over })],
    });
    const held = () => h.db.rows('intel_reports').find((r) => r.id === R1)?.affiliated_org ?? null;

    it('one leading "@" is dropped, at filing and in bulk', async () => {
        const filed = await records.fileRecord(ORG, actor(FILER), { subjectId: S1, what: 'Seen.', sureness: 'first_hand', affiliatedOrg: ' @Nine-Tails ' }, { kind: 'report' });
        expect(h.db.rows('intel_reports').find((r) => r.id === filed.id)?.affiliated_org).toBe('Nine-Tails');
        await bulkUpdateIntelAffiliation([R1], '@XenoThreat', ORG);
        expect(held()).toBe('XenoThreat');
    });

    it('a waiting report about an org is given none, and an older one is still cleared', async () => {
        onOrg({ affiliated_org: 'Old Word' });
        expect((await refused(records.updateReport(ORG, actor(FILER), R1, { affiliatedOrg: 'XenoThreat' }))).message).toBe('Only a person can be affiliated with an org.');
        expect(held()).toBe('Old Word');
        await records.updateReport(ORG, actor(FILER), R1, { affiliatedOrg: '' });
        expect(held()).toBeNull();
    });

    it('accepted as about an org, the report loses the affiliation; accepted as about a person, it keeps it', async () => {
        for (const [subjectKind, left] of [['org', null], ['person', 'XenoThreat']] as const) {
            seedWorld(h.db, { intel_subjects: [subject(S1, 'Nine-Tails')], intel_reports: [record(R1, S1, { review_state: 'unverified', created_by_id: FILER, affiliated_org: 'XenoThreat' })] });
            await records.acceptReport(ORG, actor(MANAGE), { reportId: R1, level: 0, subjectKind });
            expect(held(), subjectKind).toBe(left);
        }
    });
});

describe('the bulk affiliation is a name as shown', () => {
    it('a number is refused in words and nothing is written', async () => {
        const e = await refused(bulkUpdateIntelAffiliation([R1], 42 as unknown as string, ORG));
        expect([e.name, e.message]).toEqual(['BadRequest', 'An affiliation is the name of an organisation.']);
        expect(h.db.writes('intel_reports')).toEqual([]);
    });

    it('a name is written cleaned (control and invisible characters out, spaces folded); over 200 is refused', async () => {
        await bulkUpdateIntelAffiliation([R1], '  Crusader\u0007\u200B   Industries ', ORG);
        expect(h.db.rows('intel_reports').find((r) => r.id === R1)?.affiliated_org).toBe('Crusader Industries');
        const e = await refused(bulkUpdateIntelAffiliation([R1], 'x'.repeat(201), ORG));
        expect(e.message).toBe('An affiliation is 200 characters at most.');
    });
});

// 16.0.7: only a write that moved a standing said so, so an open file or queue went on showing what it had read.
describe('every write on a report tells the open files and queues (16.0.7)', () => {
    const ORG_OFFICER = () => actor(MANAGE);
    const said = () => capturedRealtimeSignals().filter((s) => s.event === 'intel_update');
    const standing = { subject_id: S1, organization_id: ORG, rev: 1, word: 'unknown' };

    it('filed on a subject already checked, edited, withdrawn, rejected and deleted: one id-less signal each', async () => {
        const R = ['202', '203', '204'].map((n) => `00000000-0000-4000-8000-000000000${n}`);
        const waiting = (id: string) => record(id, S1, { review_state: 'unverified', created_by_id: FILER });
        seedWorld(h.db, { intel_subjects: [subject(S1, 'Target')], intel_reports: R.map(waiting), intel_standings: [standing] });
        const steps: Array<() => Promise<unknown>> = [
            () => records.fileRecord(ORG, actor(FILER), { subjectId: S1, what: 'Seen.', sureness: 'first_hand' }, { kind: 'report' }),
            () => records.updateReport(ORG, actor(FILER), R[0], { what: 'Seen twice.' }),
            () => records.withdrawReport(ORG, actor(FILER), R[0]),
            () => records.rejectReport(ORG, ORG_OFFICER(), { reportId: R[1], reason: 'A rumour.' }),
            () => records.deleteReport(ORG, ORG_OFFICER(), R[2]),
        ];
        for (const [i, step] of steps.entries()) {
            await step();
            expect(said(), `step ${i + 1}`).toHaveLength(i + 1);
        }
        for (const s of said()) expect(s.payload).toEqual({});
    });

    it('a question asked tells the other officers with the report open', async () => {
        seedWorld(h.db, { intel_subjects: [subject(S1, 'Target')], intel_reports: [record(R1, S1, { review_state: 'unverified', created_by_id: FILER })] });
        await records.askReport(ORG, ORG_OFFICER(), { reportId: R1, question: 'Which moon?' });
        expect(said().map((s) => s.payload)).toEqual([{}]);
    });

    it("the filer's answer tells the officer's open queue", async () => {
        seedWorld(h.db, {
            intel_subjects: [subject(S1, 'Target')], intel_reports: [record(R1, S1, { review_state: 'unverified', created_by_id: FILER })],
            intel_report_questions: [{ id: 7, organization_id: ORG, report_id: R1, question: 'Which moon?', answer: null, answered_at: null, asked_by: MANAGE }],
        });
        await records.answerQuestion(ORG, actor(FILER), { questionId: 7, answer: 'Yela.' });
        expect(said()).toHaveLength(1);
        expect(h.db.rows('intel_report_questions')[0].answer).toBe('Yela.');
    });
});
