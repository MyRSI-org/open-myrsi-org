import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, rowsWhere, type GovDb } from './fixtures/govClockDb';
import { ORG, NOW, M, iso, justiceSeed, installOpenCase, firstPick, OFFICE, CONDUCT, HR_FINDING, seat } from './fixtures/justiceDb';

// =============================================================================
// The recusal the referral builds holds at every redraw, and a closed hearing is absent for the uninvolved
// =============================================================================
// A Dispute leaves out the People Ops case's complainant, statement authors and named members and the finding's decider, at
// the opening and at a redraw. An election challenge leaves out the officer who certified it at a redraw too. The
// one-open-case refusal never tells a member a closed hearing they are not in is there: they get the words a member who
// cannot be named gets.

const h = vi.hoisted(() => ({ db: null as unknown as GovDb }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, args: Record<string, unknown>) => h.db.client.rpc(fn, args) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: () => Promise.resolve(),
        getSystemRoles: async () => ({ client: { id: 1, name: 'Client' } }),
        isGovernmentEnabled: async () => true,
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: async () => ({ recipientIds: [], notificationIds: [] }),
    resolveNotifications: async () => 0,
}));
vi.mock('../lib/db/hrCases', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/hrCases')>()),
    sendToCourt: async () => undefined,
    returnFromCourt: async () => undefined,
}));
vi.mock('../lib/db/absences', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/absences')>()),
    readAwayUntil: async () => new Map<number, string>(),
}));
// The finding's decider no longer holds People Ops casework, so nobody puts the Dispute and the decider is recused only as
// the decision disputed.
vi.mock('../lib/db/permissionHolders', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async () => false,
}));

const { referCase, previewCase } = await import('../lib/db/government/justice/refer');
const { releaseBenchSeatsOf } = await import('../lib/db/government/justice/bench');
const { setHearingClosed, addStatement } = await import('../lib/db/government/justice/hearing');

const HOUR = 3_600_000;
const member = (id: number) => ({ id, permissions: ['gov:view'] });
const at = (ms: number) => ({ rng: firstPick, now: new Date(ms) });
const benchOf = (caseId: string) => rowsWhere(h.db, 'government_case_bench', { case_id: caseId })
    .filter((b) => b.left_at == null).map((b) => b.member_id as number).sort((a, b) => a - b);
/** j1's judging seat ends and the hook redraws: the lowest eligible judge takes the seat. */
const j1Leaves = async () => {
    for (const s of rowsWhere(h.db, 'government_position_holders', { user_id: M.j1, position_id: OFFICE.judging })) {
        Object.assign(s, { ended_at: iso(NOW + HOUR), end_reason: 'resigned' });
    }
    await releaseBenchSeatsOf(ORG, [M.j1], 'seat_ended', at(NOW + 2 * HOUR));
};
const dispute = () => referCase(ORG, member(M.accused), { basis: 'subject', conductRecordId: CONDUCT, inGame: true }, at(NOW));

beforeEach(() => {
    h.db = makeGovDb(justiceSeed());
    installOpenCase(h.db);
});

describe('a Dispute: the People Ops case and the finding stay out of the bench', () => {
    it('at the opening, a statement author and a named member on the finding never sit', async () => {
        h.db.tables.hr_application_logs.push(
            { id: 'l1', organization_id: ORG, application_id: HR_FINDING, statement_by_user_id: M.j1, named_user_ids: null },
            { id: 'l2', organization_id: ORG, application_id: HR_FINDING, statement_by_user_id: null, named_user_ids: [M.j2] },
        );
        const { caseId } = await dispute();
        expect(benchOf(caseId)).toEqual([M.j3, M.j4, M.j5]);
    });

    it('at a redraw, the complainant, the decider and a member the finding names still never sit', async () => {
        // The complainant and the decider hold judging seats; j4 is named on the finding.
        h.db.tables.government_position_holders.push(seat(120, OFFICE.judging, M.complainant), seat(121, OFFICE.judging, M.decider));
        h.db.tables.hr_application_logs.push({ id: 'l1', organization_id: ORG, application_id: HR_FINDING, statement_by_user_id: null, named_user_ids: [M.j4] });
        const { caseId } = await dispute();
        expect(benchOf(caseId)).toEqual([M.j1, M.j2, M.j3]);
        await j1Leaves();
        // 21 and 40 would be the lowest eligible, then j4: the seat goes to j5.
        expect(benchOf(caseId)).toEqual([M.j2, M.j3, M.j5]);
    });
});

describe('an election challenge: the certifying officer stays out at a redraw', () => {
    it('the officer who certified the election is not drawn when a judge leaves', async () => {
        h.db.tables.government_elections.push({ id: 9, organization_id: ORG, status: 'Certified', created_by_id: M.officer, certified_by_id: M.officer2 });
        h.db.tables.government_position_holders.push(seat(122, OFFICE.judging, M.officer2));
        const { caseId } = await referCase(ORG, member(M.senator), { basis: 'seat', electionId: 9, inGame: true, allegation: 'The count was wrong.' }, at(NOW));
        expect(benchOf(caseId)).toEqual([M.j1, M.j2, M.j3]);
        await j1Leaves();
        expect(benchOf(caseId)).toEqual([M.j2, M.j3, M.j4]);
    });
});

describe('the one-open-case refusal never reveals a closed hearing', () => {
    const party = { basis: 'party', targetUserId: M.accused } as const;
    let caseId: string;
    let cantBeNamed: string;
    beforeEach(async () => {
        ({ caseId } = await referCase(ORG, member(M.filer), { ...party, inGame: true, allegation: 'Took the cargo and ran.' }, at(NOW)));
        await setHearingClosed(ORG, member(M.accused), { caseId, closed: true });
        // The words a member who cannot be named (here: departed) gets.
        cantBeNamed = await referCase(ORG, member(M.officer2), { basis: 'party', targetUserId: M.departed, inGame: true, allegation: 'Probe.' }, at(NOW))
            .then(() => 'opened', (e: Error) => e.message);
    });

    it('a member the closed hearing is closed to: the case writers 404, and preview and refer say what a departed target gets', async () => {
        await expect(addStatement(ORG, member(M.officer2), { caseId, body: 'x' })).rejects.toMatchObject({ clientCode: 'CASE_GONE' });
        await expect(previewCase(ORG, member(M.officer2), party, new Date(NOW)))
            .rejects.toMatchObject({ clientCode: 'CANT_BE_NAMED', httpStatus: 400, message: cantBeNamed });
        await expect(referCase(ORG, member(M.officer2), { ...party, inGame: true, allegation: 'Probe.' }, at(NOW)))
            .rejects.toMatchObject({ clientCode: 'CANT_BE_NAMED', httpStatus: 400, message: cantBeNamed });
        expect(h.db.tables.government_cases).toHaveLength(1);
    });

    it('a member in the case is still told it is open', async () => {
        const p = await previewCase(ORG, member(M.filer), party, new Date(NOW));
        expect(p.refusal?.code).toBe('CASE_OPEN');
        await expect(referCase(ORG, member(M.filer), { ...party, inGame: true, allegation: 'Again.' }, at(NOW)))
            .rejects.toMatchObject({ clientCode: 'CASE_OPEN', httpStatus: 409 });
    });
});
