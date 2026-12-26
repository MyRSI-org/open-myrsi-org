// The applicant reads four things of their application: its stage in the org's own name, who holds it, their place in
// the stage's queue (a real number, counted in SQL, or none), and, if declined, the line the decider wrote for them with
// the date they may apply again. Never the recruiter's notes, the staff reason, the score, the sponsor, the tier or
// another applicant. Through the real dispatcher, for a Client.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/recruitmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/recruitmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/organizations', async (o) => (await import('./fixtures/recruitmentWorld')).mockOrganizations(await o()));

const { W, R, ORG, U, A, STAGE, resetRecruitment, application } = await import('./fixtures/recruitmentWorld');
const { readMyApplication } = await import('../lib/db/hrRecruitment');
const { hrActions } = await import('../api/actions/hr');

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const MINE = uuid(1001);
// Beside the four, the org's stage NAMES for the card's rail and the capacity word.
const FOUR_AND_CARD = ['createdAt', 'declinedLine', 'holder', 'id', 'queuePlace', 'reapplyAfter', 'stage', 'stages', 'status', 'waitingOnCapacity'];

beforeEach(() => {
    resetRecruitment();
    // Two others ahead in the same stage, one behind, one in another stage, one decided: only a count ever reaches the reader.
    application(uuid(1002), A.client2, { stage_id: STAGE.chat, stage_entered_at: '2026-10-01T00:00:00.000Z', notes: 'OTHER APPLICANT' });
    application(uuid(1003), A.member, { stage_id: STAGE.chat, stage_entered_at: '2026-10-02T00:00:00.000Z', notes: 'OTHER APPLICANT' });
    application(uuid(1004), 61, { stage_id: STAGE.chat, stage_entered_at: '2026-10-09T00:00:00.000Z', notes: 'OTHER APPLICANT' });
    application(uuid(1005), 62, { stage_id: STAGE.read, stage_entered_at: '2026-09-01T00:00:00.000Z' });
    application(uuid(1006), 63, { stage_id: STAGE.chat, stage_entered_at: '2026-09-01T00:00:00.000Z', outcome: 'declined' });
    application(MINE, A.client, {
        stage_id: STAGE.chat, stage_entered_at: '2026-10-05T00:00:00.000Z', created_at: '2026-10-04T00:00:00.000Z',
        notes: 'RECRUITER NOTES', outcome_reason: 'STAFF REASON', match_met: 1, match_total: 4, sponsor_user_id: U.worker, sensitivity: 'restricted',
    });
});

describe('the applicant reads four things', () => {
    it('their stage by its own name, who holds it, a real queue place, and nothing else', async () => {
        const mine = await readMyApplication(ORG, A.client);
        expect(Object.keys(mine ?? {}).sort()).toEqual(FOUR_AND_CARD);
        expect(mine).toEqual({
            id: MINE, status: 'Chat', createdAt: '2026-10-04T00:00:00.000Z', stage: 'Chat', holder: 'Member 10',
            queuePlace: 3, declinedLine: null, reapplyAfter: null, stages: ['Applied', 'Read', 'Chat', 'Decided'], waitingOnCapacity: false,
        });
        const bytes = JSON.stringify(mine);
        for (const secret of ['RECRUITER NOTES', 'STAFF REASON', 'OTHER APPLICANT', 'Member 53', 'restricted']) expect(bytes).not.toContain(secret);
    });

    it('the queue is counted in SQL as a number, never read as rows: no other applicant\'s row is ever selected', async () => {
        await readMyApplication(ORG, A.client);
        const caseReads = W.db.calls.filter((c) => c.verb === 'select' && c.table === 'hr_applications');
        expect(caseReads.filter((c) => !c.head).every((c) => c.preds.some((p) => p.col === 'linked_user_id' && p.val === A.client))).toBe(true);
        expect(caseReads.filter((c) => c.head)).toHaveLength(1);
    });

    it('a declined application shows the line written for them and the date; nobody holding it reads as nobody', async () => {
        Object.assign(W.db.tables.hr_applications.find((r) => r.id === MINE)!, {
            outcome: 'declined', outcome_shown: 'Come back after the next season.', reapply_after: '2026-11-03T00:00:00.000Z', assigned_recruiter_id: null,
        });
        expect(await readMyApplication(ORG, A.client)).toMatchObject({
            status: 'Declined', holder: null, queuePlace: null, declinedLine: 'Come back after the next season.', reapplyAfter: '2026-11-03T00:00:00.000Z',
        });
    });

    it('a place that cannot be counted is none, never a guess; on hold has no place', async () => {
        W.db.fail = (c) => (c.table === 'hr_applications' && c.head ? { code: '57014', message: 'timeout' } : null);
        expect((await readMyApplication(ORG, A.client))?.queuePlace).toBeNull();
        W.db.fail = () => null;
        W.db.tables.hr_applications.find((r) => r.id === MINE)!.outcome = 'on_hold';
        expect(await readMyApplication(ORG, A.client)).toMatchObject({ status: 'On hold', queuePlace: null });
    });

    it('An open application to join waits on capacity while the org is full; a word, never the count or the limit', async () => {
        R.cap = { allowed: false, currentCount: 50, limit: 50, tier: 'free', reason: 'MEMBER_LIMIT' };
        const full = await readMyApplication(ORG, A.client);
        expect(full?.waitingOnCapacity).toBe(true);
        expect(JSON.stringify(full)).not.toMatch(/"50"|:50\b|MEMBER_LIMIT/);
        // A cap that cannot be read says nothing, never a guess either way.
        R.capThrows = new Error('down');
        expect((await readMyApplication(ORG, A.client))?.waitingOnCapacity).toBeNull();
        R.capThrows = null;
        // A decided application waits on nothing.
        W.db.tables.hr_applications.find((r) => r.id === MINE)!.outcome = 'declined';
        expect((await readMyApplication(ORG, A.client))?.waitingOnCapacity).toBe(false);
    });

    it('hr:my_application answers the caller\'s own (the dispatcher forces userId), and null when they never applied', async () => {
        expect(await hrActions['hr:my_application']({ organizationId: ORG, userId: A.client })).toMatchObject({ id: MINE });
        expect(await hrActions['hr:my_application']({ organizationId: ORG, userId: A.deleted })).toBeNull();
    });
});
