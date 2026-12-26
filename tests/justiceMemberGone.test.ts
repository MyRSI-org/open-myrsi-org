import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, rowsWhere, type GovDb } from './fixtures/govClockDb';
import { ORG, NOW, M, HR_CASE, CONDUCT, justiceSeed, installOpenCase, firstPick } from './fixtures/justiceDb';
import { makeInbox, type Inbox } from './fixtures/justiceInbox';

// =============================================================================
// How a case ends before judgment
// =============================================================================
// The accused or the other party gone ends the case "Ended: the member left", with no finding: the bench leaves with it,
// every owed row closes, a People Ops referral goes back to People Ops, and a disputed finding stands. A judge gone leaves
// every bench (`left_org`) and the case is redrawn. Anyone else the case names leaving changes nothing. Whoever brought a
// case may withdraw it before judgment, with a reason.

const h = vi.hoisted(() => ({
    db: null as unknown as GovDb,
    inbox: null as unknown as Inbox,
    returned: [] as unknown[][],
}));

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
    notify: (i: never) => h.inbox.notify(i),
    resolveNotifications: (i: never) => h.inbox.resolve(i),
}));
vi.mock('../lib/db/hrCases', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/hrCases')>()),
    sendToCourt: async () => undefined,
    returnFromCourt: async (...args: unknown[]) => { h.returned.push(args); },
}));
vi.mock('../lib/db/absences', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/absences')>()),
    readAwayUntil: async () => new Map<number, string>(),
}));

const { referCase } = await import('../lib/db/government/justice/refer');
const { addStatement, callMember } = await import('../lib/db/government/justice/hearing');
const { onMemberGone, withdrawCase } = await import('../lib/db/government/justice/lifecycle');

const HOUR = 3_600_000;
const member = (id: number, permissions: string[] = ['gov:view']) => ({ id, permissions });
const opts = { rng: firstPick, now: new Date(NOW) };

beforeEach(() => {
    h.db = makeGovDb(justiceSeed());
    installOpenCase(h.db);
    h.inbox = makeInbox();
    h.returned = [];
});

const dispute = async () => (await referCase(ORG, member(M.filer), {
    basis: 'party', targetUserId: M.accused, inGame: true, allegation: 'Took the cargo and ran.',
}, opts)).caseId;
const referral = async () => (await referCase(ORG, member(M.officer, ['gov:view', 'hr:recruiter']), {
    basis: 'hr', hrCaseId: HR_CASE, inGame: true, allegation: 'Took the cargo and ran.',
}, opts)).caseId;
const theCase = (id: string) => rowsWhere(h.db, 'government_cases', { id })[0];
const bench = (id: string) => rowsWhere(h.db, 'government_case_bench', { case_id: id });

describe('the accused or the other party gone ends the case', () => {
    it('the accused leaves: "Ended: the member left", the bench leaves with it, every owed row closes', async () => {
        const caseId = await dispute();
        await addStatement(ORG, member(M.filer), { caseId, body: 'They took the cargo.' }, { now: new Date(NOW + HOUR) });
        expect(h.inbox.open().length).toBe(1);
        await onMemberGone(ORG, M.accused, opts);
        expect(theCase(caseId)).toEqual(expect.objectContaining({ state: 'ended', end_reason: 'member_left', end_note: null }));
        expect(theCase(caseId).ended_at).toBeTruthy();
        expect(bench(caseId).map((b) => b.left_reason)).toEqual(['case_ended', 'case_ended', 'case_ended']);
        expect(h.inbox.open()).toEqual([]);
        // A dispute is not a People Ops referral: nothing goes back.
        expect(h.returned).toEqual([]);
    });

    it('the other party leaves: the case ends the same way', async () => {
        const caseId = await dispute();
        await onMemberGone(ORG, M.filer, opts);
        expect(theCase(caseId)).toEqual(expect.objectContaining({ state: 'ended', end_reason: 'member_left' }));
    });

    it("a People Ops referral goes back to People Ops (returnFromCourt, 'member_left')", async () => {
        const caseId = await referral();
        await onMemberGone(ORG, M.accused, opts);
        expect(theCase(caseId).state).toBe('ended');
        expect(h.returned).toEqual([[ORG, HR_CASE, 'member_left']]);
    });

    it('a disputed finding stands: the conduct entry is untouched', async () => {
        const before = { ...rowsWhere(h.db, 'conduct_records', { id: CONDUCT })[0] };
        const opened = await referCase(ORG, member(M.accused), { basis: 'subject', conductRecordId: CONDUCT, inGame: true }, opts);
        await onMemberGone(ORG, M.accused, opts);
        expect(theCase(opened.caseId)).toEqual(expect.objectContaining({ state: 'ended', basis: 'subject' }));
        expect(rowsWhere(h.db, 'conduct_records', { id: CONDUCT })[0]).toEqual(before);
    });

    it('anyone else the case names leaving changes nothing (the member called)', async () => {
        const caseId = await dispute();
        await callMember(ORG, member(M.accused), { caseId, memberId: M.complainant });
        await onMemberGone(ORG, M.complainant, opts);
        expect(theCase(caseId).state).toBe('hearing');
        expect(bench(caseId).filter((b) => b.left_at == null)).toHaveLength(3);
    });
});

describe('a judge gone leaves every bench, and the case is redrawn', () => {
    it('left_org, then a recorded draw seats the next eligible judge', async () => {
        const caseId = await dispute();
        h.db.tables.users.find((u) => u.id === M.j2)!.departed_at = new Date(NOW).toISOString();
        await onMemberGone(ORG, M.j2, opts);
        expect(bench(caseId).find((b) => b.member_id === M.j2)!.left_reason).toBe('left_org');
        expect(bench(caseId).filter((b) => b.left_at == null).map((b) => b.member_id).sort()).toEqual([M.j1, M.j3, M.j4]);
        expect(rowsWhere(h.db, 'government_case_draws', { case_id: caseId }).map((d) => [d.draw_no, d.reason])).toEqual([[1, 'opening'], [2, 'seat_ended']]);
        expect(theCase(caseId).state).toBe('hearing');
    });
});

describe('withdrawn by whoever brought it, before judgment, with a reason', () => {
    it('only the one who brought it; the reason kept; a People Ops referral goes back; once only', async () => {
        const caseId = await referral();
        const notReferrer = await withdrawCase(ORG, member(M.accused), { caseId, reason: 'Drop it.' }).catch((e) => e);
        expect([notReferrer.clientCode, notReferrer.httpStatus]).toEqual(['NOT_REFERRER', 403]);
        const noReason = await withdrawCase(ORG, member(M.officer), { caseId, reason: '   ' }).catch((e) => e);
        expect(noReason.clientCode).toBe('BAD_REASON');
        expect(theCase(caseId).state).toBe('hearing');
        await withdrawCase(ORG, member(M.officer), { caseId, reason: ' Settled between them. ' });
        expect(theCase(caseId)).toEqual(expect.objectContaining({ state: 'withdrawn', end_reason: 'withdrawn', end_note: 'Settled between them.' }));
        expect(bench(caseId).every((b) => b.left_reason === 'case_ended')).toBe(true);
        expect(h.returned).toEqual([[ORG, HR_CASE, 'withdrawn']]);
        const again = await withdrawCase(ORG, member(M.officer), { caseId, reason: 'Again.' }).catch((e) => e);
        expect(again.clientCode).toBe('CASE_CLOSED');
        expect(h.returned).toHaveLength(1);
    });
});
