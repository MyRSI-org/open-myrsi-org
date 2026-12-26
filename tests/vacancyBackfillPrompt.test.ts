// Accepting an Internal card writes the posting (the opening's position taken up as a holding), vacates the position the
// decider names (a holding the member has now, closed as history), and ASKS about the backfill: the answer names the
// position left and how it is advertised, and the server never publishes a vacancy on the org's behalf. A position the
// member does not hold is refused before anything is written.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SecurityDenial } from '../lib/errors';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/recruitmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/recruitmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/organizations', async (o) => (await import('./fixtures/recruitmentWorld')).mockOrganizations(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/recruitmentWorld')).mockUsers(await o()));
vi.mock('../lib/db/vacancies', async (o) => (await import('./fixtures/recruitmentWorld')).mockVacancies(await o()));

const { W, ORG, U, A, POS, VAC, resetRecruitment, application, theCase } = await import('./fixtures/recruitmentWorld');
const { refusal, writesSoFar } = await import('./fixtures/peopleOpsCaseWorld');
const { acceptApplication, RECRUITMENT_WORDS } = await import('../lib/db/hrRecruitment');

const CASE = '00000000-0000-4000-8000-000000000701';
const owner = { userId: U.owner, permissions: ['hr:recruiter'] };
const holdings = (userId: number) => W.db.tables.user_hr_position_history.filter((h) => h.user_id === userId);
const holding = (id: number, positionId: number) => ({ id, organization_id: ORG, user_id: A.member, position_id: positionId, started_at: '2026-01-01T00:00:00.000Z', ended_at: null, end_reason: null, position_label: 'x' });

beforeEach(() => {
    resetRecruitment();
    W.db.tables.user_hr_position_history.push(holding(900, POS.dispatcher));
    application(CASE, A.member, { internal: true, vacancy_id: VAC.medic });
});

describe('the backfill is asked, never published', () => {
    it('the posting is written, the position left is closed as history, and the answer asks about its backfill', async () => {
        const postings = W.db.tables.hr_job_postings.length;
        const r = await acceptApplication(ORG, owner, { caseId: CASE, vacatePositionId: POS.dispatcher });
        expect(r.backfill).toEqual({ positionId: POS.dispatcher, positionName: 'Dispatcher', advertise: 'internal' });
        expect(r.promoted).toBe(false);
        expect(r.trackId).toBeNull();
        const mine = holdings(A.member);
        expect(mine.find((h) => h.position_id === POS.dispatcher)).toMatchObject({ end_reason: 'moved' });
        expect(typeof mine.find((h) => h.position_id === POS.dispatcher)?.ended_at).toBe('string');
        expect(mine.find((h) => h.position_id === POS.medic)).toMatchObject({ reason: 'Accepted.', assigned_by: U.owner });
        expect(mine.find((h) => h.position_id === POS.medic)?.ended_at ?? null).toBeNull();
        // Never published on the org's behalf: no vacancy row was written.
        expect(W.db.tables.hr_job_postings).toHaveLength(postings);
        expect(W.db.writes('hr_job_postings')).toEqual([]);
        expect(theCase(CASE).outcome).toBe('accepted');
    });

    it('a move that leaves no position asks nothing', async () => {
        const r = await acceptApplication(ORG, owner, { caseId: CASE });
        expect(r.backfill).toBeNull();
        expect(holdings(A.member).find((h) => h.position_id === POS.dispatcher)?.ended_at).toBeNull();
    });

    it('a position they do not hold is refused before anything is written; another org\'s is one denial', async () => {
        const before = writesSoFar();
        const r = await refusal(acceptApplication(ORG, owner, { caseId: CASE, vacatePositionId: POS.pilot }));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'NOT_HOLDING', message: RECRUITMENT_WORDS.notHolding });
        await expect(acceptApplication(ORG, owner, { caseId: CASE, vacatePositionId: 99_999 })).rejects.toBeInstanceOf(SecurityDenial);
        expect(writesSoFar()).toBe(before);
        expect(theCase(CASE).outcome).toBeNull();
    });
});
