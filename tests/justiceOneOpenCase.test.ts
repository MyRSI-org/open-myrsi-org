import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { makeGovDb } from './fixtures/govClockDb';
import { ORG, NOW, M, HR_CASE, justiceSeed, installOpenCase, firstPick, type OpenCaseLog } from './fixtures/justiceDb';

// =============================================================================
// One open case per subject: two concurrent referrals, one wins
// =============================================================================
// Both referrals pass every check the server makes before the call; gov_open_case decides under the org's advisory
// lock (the fixture models the lock as one synchronous step) and the loser is CASE_OPEN in words, with nothing of its own
// written: no second case, no second People Ops move.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/govClockDb').GovDb,
    sendToCourt: null as unknown as Mock<(...args: unknown[]) => Promise<void>>,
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
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: async () => 0,
}));
vi.mock('../lib/db/hrCases', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/hrCases')>()),
    sendToCourt: (...args: unknown[]) => h.sendToCourt(...args),
}));
vi.mock('../lib/db/absences', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/absences')>()),
    readAwayUntil: async () => new Map<number, string>(),
}));

const { referCase, previewCase } = await import('../lib/db/government/justice/refer');

let rpc: OpenCaseLog;
beforeEach(() => {
    h.db = makeGovDb(justiceSeed());
    rpc = installOpenCase(h.db);
    h.sendToCourt = vi.fn(async () => undefined);
});

const refer = (actor: { id: number; permissions: string[] }, input: Record<string, unknown>) =>
    referCase(ORG, actor, { inGame: true, allegation: 'Took the cargo and ran.', ...input }, { rng: firstPick, now: new Date(NOW) });
const settle = (ps: Promise<unknown>[]) => Promise.allSettled(ps);
const codeOf = (r: PromiseSettledResult<unknown>) => (r.status === 'rejected' ? (r.reason as { clientCode?: string }).clientCode : 'opened');

describe('two concurrent referrals on one subject: one wins', () => {
    it('two members bring a dispute about the same member at once: one case, the other CASE_OPEN (409)', async () => {
        const results = await settle([
            refer({ id: M.filer, permissions: ['gov:view'] }, { basis: 'party', targetUserId: M.accused }),
            refer({ id: M.complainant, permissions: ['gov:view'] }, { basis: 'party', targetUserId: M.accused }),
        ]);
        // Both reached the function: the database, not a check before it, decided.
        expect(rpc.calls).toHaveLength(2);
        expect(results.map(codeOf).sort()).toEqual(['CASE_OPEN', 'opened']);
        const loser = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
        expect((loser.reason as { httpStatus?: number }).httpStatus).toBe(409);
        expect((loser.reason as Error).message).toBe("There's already an open case about this.");
        expect(h.db.tables.government_cases).toHaveLength(1);
        expect(h.db.tables.government_case_draws).toHaveLength(1);
        expect(h.db.tables.government_case_bench).toHaveLength(3);
    });

    it('two officers refer the same People Ops case at once: one court case, and People Ops moves once', async () => {
        const officer = (id: number) => ({ id, permissions: ['gov:view', 'hr:recruiter'] });
        // Both may act on it: officer2 is on its access list with write.
        h.db.tables.hr_case_access.push({ organization_id: ORG, case_id: HR_CASE, user_id: M.officer2, can_write: true, removed_at: null });
        const results = await settle([
            refer(officer(M.officer), { basis: 'hr', hrCaseId: HR_CASE }),
            refer(officer(M.officer2), { basis: 'hr', hrCaseId: HR_CASE }),
        ]);
        expect(rpc.calls).toHaveLength(2);
        expect(results.map(codeOf).sort()).toEqual(['CASE_OPEN', 'opened']);
        expect(h.db.tables.government_cases).toHaveLength(1);
        expect(h.sendToCourt).toHaveBeenCalledTimes(1);
        expect(h.sendToCourt.mock.calls[0][2]).toBe(h.db.tables.government_cases[0].id);
    });

    it('the one-hearing index answering a race the lock missed reads the same', async () => {
        // The winner's case (an open hearing the filer may read with gov:view) is what the index saw.
        h.db.tables.government_cases.push({
            id: '00000000-0000-4000-8000-0000000000ff', organization_id: ORG, kind: 'member_dispute', mode: 'tribunal', state: 'hearing',
            basis: 'party', referred_by_id: M.complainant, putter_id: M.complainant, accused_id: M.accused, other_party_id: M.complainant,
            subject_key: `member:${M.accused}`, hearing_closed: false, paused_at: null,
        });
        h.db.rpc = async () => ({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "government_cases_one_open"' } });
        await expect(refer({ id: M.filer, permissions: ['gov:view'] }, { basis: 'party', targetUserId: M.accused }))
            .rejects.toMatchObject({ clientCode: 'CASE_OPEN', httpStatus: 409 });
    });

    it('once one is open, the preview says so before the click, and a referral is CASE_OPEN', async () => {
        await refer({ id: M.filer, permissions: ['gov:view'] }, { basis: 'party', targetUserId: M.accused });
        const preview = await previewCase(ORG, { id: M.complainant, permissions: ['gov:view'] }, { basis: 'party', targetUserId: M.accused }, new Date(NOW));
        expect(preview.refusal).toEqual({ code: 'CASE_OPEN', words: "There's already an open case about this." });
        expect(preview.forecast).toBeNull();
        await expect(refer({ id: M.complainant, permissions: ['gov:view'] }, { basis: 'party', targetUserId: M.accused }))
            .rejects.toMatchObject({ clientCode: 'CASE_OPEN' });
        expect(h.db.tables.government_cases).toHaveLength(1);
    });
});
