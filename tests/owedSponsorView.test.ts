// @vitest-environment node
// A case that waits on a person is never hidden from them by recusal or case access. A required sponsorship asks the member
// the applicant named (`hr_sponsor`), and hr:answer_sponsorship takes their answer, but no screen sent it and the application
// was none or withheld to them. Now `people_case` by the application's id answers `sponsor`
// (lib/db/peopleOpsReads/sponsorAsk.ts) to that member while their ask is open: the applicant, what they applied to, nothing
// else; a reader in full whom the ask names keeps the file with `sponsorAsk`; and `people_needs_you` carries the same facts on
// their own open row, marked to open. Anyone else, an answered or decided ask, a sponsor who became a Client: the ONE 404 as
// before. Driven over the row store through the real readers and the real answer.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/recruitmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/recruitmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/organizations', async (o) => (await import('./fixtures/recruitmentWorld')).mockOrganizations(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/recruitmentWorld')).mockUsers(await o()));
vi.mock('../lib/db/vacancies', async (o) => (await import('./fixtures/recruitmentWorld')).mockVacancies(await o()));

const { W, ORG, U, A, ROLE, VAC, resetRecruitment, application } = await import('./fixtures/recruitmentWorld');
const R = await import('../lib/db/hrRecruitment');
const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');
const { readNeedsYou } = await import('../lib/db/peopleOpsReads/needsYou');

/** A plain member: no People Ops permission at all. */
const SPONSOR = U.other;
const plain = (userId: number) => ({ userId, permissions: [] as string[] });
const ASKED = '00000000-0000-4000-8000-000000000711';
const OPENING_ASKED = '00000000-0000-4000-8000-000000000712';
const SPONSOR_KEYS = ['applicant', 'caseId', 'internal', 'opening'];

function askedCase(id = ASKED, over: Record<string, unknown> = {}): string {
    application(id, A.client, { sponsorship: 'asked', sponsor_user_id: SPONSOR, assigned_recruiter_id: U.owner, notes: 'Background: flagged twice.', ...over });
    // The owed row the apply wrote (askSponsor), on the spine as the band reads it.
    W.db.tables.notifications = [...(W.db.tables.notifications ?? []), {
        id: (W.db.tables.notifications?.length ?? 0) + 900, organization_id: ORG, user_id: SPONSOR, kind: 'action', source: 'hr_sponsor', source_id: id,
        type: 'hr_sponsor', title: 'Sponsor an applicant', link: '?view=people-ops&page=needs-you', resolved_at: null, created_at: '2026-10-02T00:00:00.000Z',
    }];
    return id;
}
const theCase = (id: string) => W.db.tables.hr_applications.find((r) => String(r.id) === id) as Record<string, unknown>;

beforeEach(() => resetRecruitment());

describe('people_case answers the named sponsor a sponsor view while the ask is open', () => {
    it('a plain member the ask names reads the applicant and the general path, and nothing else', async () => {
        askedCase();
        const a = await readPeopleCase(ORG, plain(SPONSOR), ASKED);
        expect(a?.view).toBe('sponsor');
        const v = (a as unknown as { view: 'sponsor'; sponsor: Record<string, unknown> }).sponsor;
        expect(Object.keys(v).sort()).toEqual(SPONSOR_KEYS);
        expect(v).toEqual({ caseId: ASKED, applicant: { name: `Member ${A.client}`, handle: `handle${A.client}`, memberId: null }, opening: null, internal: false });
        // No note, background, owner or tier anywhere in the answer.
        const wire = JSON.stringify(a);
        for (const leak of ['Background', 'routine', 'assigned', String(U.owner)]) expect(wire).not.toContain(leak);
    });

    it('the opening it was made to, and a member applicant through their member id', async () => {
        askedCase(OPENING_ASKED, { vacancy_id: VAC.open, linked_user_id: U.subject, applicant_name: 'Sam Subject', rsi_handle: 'samsub', internal: true });
        const v = (await readPeopleCase(ORG, plain(SPONSOR), OPENING_ASKED) as unknown as { sponsor: Record<string, unknown> }).sponsor;
        expect(v).toMatchObject({ applicant: { name: 'Sam Subject', handle: 'samsub', memberId: U.subject }, opening: { title: 'An opening' }, internal: true });
    });

    it('answered, the same read is the ONE 404 (the ask is no longer theirs), and the owed row is resolved', async () => {
        askedCase();
        await R.answerSponsorship(ORG, plain(SPONSOR), { caseId: ASKED, answer: 'accept' });
        expect(await readPeopleCase(ORG, plain(SPONSOR), ASKED)).toBeNull();
        expect(W.resolves.filter((r) => r.source === 'hr_sponsor' && r.sourceId === ASKED)).toHaveLength(1);
    });

    it('a decided application, a sponsor now a Client and a plain member it does not name: the ONE 404, as before', async () => {
        askedCase();
        expect(await readPeopleCase(ORG, plain(U.glass), ASKED)).toBeNull();
        expect(await readPeopleCase(ORG, plain(U.glass), ASKED, null, Date.now(), 'handle')).toBeNull();
        const sponsorRow = W.db.tables.users.find((u) => u.id === SPONSOR) as Record<string, unknown>;
        sponsorRow.role_id = ROLE.client;
        expect(await readPeopleCase(ORG, plain(SPONSOR), ASKED)).toBeNull();
        sponsorRow.role_id = ROLE.member;
        theCase(ASKED).outcome = 'declined';
        expect(await readPeopleCase(ORG, plain(SPONSOR), ASKED)).toBeNull();
    });

    it('on hold, the ask still waits on them (the answer takes it)', async () => {
        askedCase(ASKED, { outcome: 'on_hold' });
        expect((await readPeopleCase(ORG, plain(SPONSOR), ASKED))?.view).toBe('sponsor');
    });

    it('a reader in full whom the ask names keeps the file, which offers their answer; another full reader gets no offer', async () => {
        askedCase(ASKED, { sponsor_user_id: U.worker });
        const mine = await readPeopleCase(ORG, { userId: U.worker, permissions: ['hr:recruiter'] }, ASKED);
        expect(mine?.view).toBe('full');
        expect((mine as { sponsorAsk?: true }).sponsorAsk).toBe(true);
        const owner = await readPeopleCase(ORG, { userId: U.owner, permissions: ['hr:recruiter'] }, ASKED);
        expect(owner?.view).toBe('full');
        expect(owner).not.toHaveProperty('sponsorAsk');
    });
});

describe("the sponsor's Action required row carries what they answer on", () => {
    it('their open hr_sponsor row has the facts and opens; answered, the row is gone from the band', async () => {
        askedCase();
        const before = await readNeedsYou(ORG, plain(SPONSOR), Date.now());
        const row = before.owed.rows.find((r) => r.source === 'hr_sponsor');
        expect(row?.sponsor).toMatchObject({ caseId: ASKED, applicant: { memberId: null } });
        expect(row?.opensCase).toBe(true);
        // Home's read never marks it to open.
        const home = await readNeedsYou(ORG, plain(SPONSOR), Date.now(), { marks: false });
        expect(home.owed.rows.find((r) => r.source === 'hr_sponsor')?.opensCase).toBeUndefined();
        // Decided under them: the row stays (until its resolve) with nothing to answer.
        theCase(ASKED).outcome = 'accepted';
        const after = await readNeedsYou(ORG, plain(SPONSOR), Date.now());
        const stale = after.owed.rows.find((r) => r.source === 'hr_sponsor');
        expect(stale?.sponsor).toBeUndefined();
        expect(stale?.opensCase).toBeUndefined();
    });
});
