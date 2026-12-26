import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Carrying a judgment out, and again (a lasting one ends failed with its words printed on the judgment")
// =============================================================================
// The answer says what was done and what waits. A failure that may pass leaves the row due behind retryJudgmentEffects,
// which carries it out once. A lasting one (the module off, the seat already ended, the member gone) ends the row failed
// with its words. Running the carry-out or the retry again writes nothing twice.

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/judgmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/judgmentWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/judgmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async (o) => (await import('./fixtures/judgmentWorld')).mockAbsences(await o()));
vi.mock('../lib/db/hrCases', async (o) => (await import('./fixtures/judgmentWorld')).mockHrCases(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/judgmentWorld')).mockStructure(await o()));
vi.mock('../lib/db/transfers', async (o) => (await import('./fixtures/judgmentWorld')).mockTransfers(await o()));
vi.mock('../lib/audit', async (o) => (await import('./fixtures/judgmentWorld')).mockAudit(await o()));

const { J, ORG, NOW, DAY, M, iso, BODY, HR_CASE, ACCUSED_SEAT, ACCOUNT, RANK, resetJudgmentWorld, seedCase, judge, tracker, caseRow } = await import('./fixtures/judgmentWorld');
const { enterJudgment, signJudgment } = await import('../lib/db/government/justice/judgment');
const { carryOutJudgment, retryJudgmentEffects } = await import('../lib/db/government/justice/effects');
const { answerSanctionAction, resumeSanction } = await import('../lib/db/sanctions');
const { withdrawOwedSanctionsOf } = await import('../lib/db/sanctionNotices');
const { JUDGMENT_EFFECT_WORDS } = await import('../lib/justice');

const at = { now: new Date(NOW), rng: () => 0 };
const SANCTIONS = [{ kind: 'conduct', type: 'Infraction' }, { kind: 'suspension', privilege: 'marketplace_listing', days: 14 }];
const failOnce = (table: string) => {
    let left = 1;
    const prev = J.db.fail;
    J.db.fail = (call) => (call.table === table && call.verb === 'insert' && left-- > 0 ? { code: '08006', message: 'connection lost' } : prev(call));
};

beforeEach(() => resetJudgmentWorld());

describe('a failure that may pass', () => {
    it('stays due, said in the answer, and the retry carries it out once', async () => {
        const caseId = seedCase({ mode: 'court' });
        failOnce('member_suspensions');
        const r = await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: SANCTIONS }, at);
        expect(r.effects?.done.map((l) => l.kind)).toEqual(['conduct']);
        expect(r.effects?.waiting.map((l) => [l.kind, l.state])).toEqual([['suspension', 'due']]);
        expect(caseRow(caseId).state).toBe('decided');
        expect(await retryJudgmentEffects(ORG)).toBe(1);
        expect(tracker({ kind: 'suspension' })[0]).toMatchObject({ state: 'done' });
        expect(J.db.tables.member_suspensions).toHaveLength(1);
        expect(caseRow(caseId).state).toBe('concluded');
    });

    it('running the carry-out and the retry again writes nothing twice', async () => {
        const caseId = seedCase({ mode: 'court' });
        const r = await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: SANCTIONS }, at);
        await carryOutJudgment(ORG, r.judgmentId);
        expect(await retryJudgmentEffects(ORG)).toBe(0);
        expect(J.db.tables.conduct_records.filter((c) => c.judgment_id === r.judgmentId)).toHaveLength(1);
        expect(J.db.tables.member_suspensions).toHaveLength(1);
    });

    it("a People Ops referral's case is closed by the judgment once, and again by the retry only while still with the court", async () => {
        J.db.tables.hr_applications.find((c) => c.id === HR_CASE)!.ladder_stage = 'with_court';
        const caseId = seedCase({ mode: 'court', kind: 'contested_conduct', basis: 'hr', referredById: M.officer, putterId: M.officer, otherPartyId: null, hrCaseId: HR_CASE });
        failOnce('member_suspensions');
        const r = await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: SANCTIONS }, at);
        expect(J.closes).toEqual([{ hrCaseId: HR_CASE, judgmentId: r.judgmentId, finding: 'proven' }]);
        J.db.tables.hr_applications.find((c) => c.id === HR_CASE)!.outcome = 'referred_court';
        await retryJudgmentEffects(ORG);
        expect(J.closes).toHaveLength(1);
    });
});

describe('the case concludes once every row is settled, whoever settles the last one', () => {
    it('removal answered by the ban, then the owed demotion withdrawn as the member is gone for good', async () => {
        const caseId = seedCase({ mode: 'court' });
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [{ kind: 'org_removal' }, { kind: 'rank_demotion', toRankId: RANK.private }] }, at);
        await answerSanctionAction(ORG, tracker({ kind: 'org_removal' })[0].id as string, M.officer, 'done');
        expect(caseRow(caseId).state).toBe('decided');
        await withdrawOwedSanctionsOf(ORG, M.accused, { by: 'user', userId: M.officer });
        expect(tracker({ kind: 'rank_demotion' })[0]).toMatchObject({ state: 'withdrawn' });
        expect(caseRow(caseId).state).toBe('concluded');
    });

    it("people_ops_daily's retry carrying the last due row out", async () => {
        const caseId = seedCase({ mode: 'court' });
        failOnce('member_suspensions');
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: SANCTIONS }, at);
        expect(caseRow(caseId).state).toBe('decided');
        expect(await resumeSanction(ORG, tracker({ kind: 'suspension' })[0].id as string)).toBe(true);
        expect(J.db.tables.member_suspensions).toHaveLength(1);
        expect(caseRow(caseId).state).toBe('concluded');
    });

    it("people_ops_daily's retry never carries out a row of a version that was not entered", async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [{ kind: 'fine', amount: 5000, accountId: ACCOUNT.live }] }, at);
        // v2 (no sanction) is saved but v1's fine is not withdrawn (a write fails once after the bump).
        const prev = J.db.fail;
        let armed = true;
        J.db.fail = (call) => (armed && call.table === 'sanction_actions' && call.verb === 'update' ? ((armed = false), { code: '08006', message: 'connection lost' }) : prev(call));
        await enterJudgment(ORG, judge(M.j2), { caseId, version: 1, finding: 'proven', body: `${BODY} No fine.`, sanctions: [] }, at).catch(() => undefined);
        J.db.fail = prev;
        expect((await signJudgment(ORG, judge(M.j1), { caseId, version: 2 }, at)).entered).toBe(false);
        // j3's sign enters v2 (029) and the request dies before its carry-out: v1's fine is left due.
        await J.db.rpc('gov_enter_judgment', { p_org: ORG, p_case: caseId, p_signer: M.j3, p_version: 2, p_now: iso(NOW) });
        const fine = tracker({ kind: 'fine' })[0];
        expect(fine).toMatchObject({ state: 'due' });
        expect(await resumeSanction(ORG, fine.id as string)).toBe(true);
        expect(tracker({ kind: 'fine' }).map((r) => r.state)).toEqual(['withdrawn']);
        expect(J.db.tables.treasury_ledger_entries).toEqual([]);
        expect(caseRow(caseId).state).toBe('concluded');
    });

    it("a row of a version not entered is never withdrawn under a carry-out's claim: it waits for the claim, then goes", async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [{ kind: 'fine', amount: 5000, accountId: ACCOUNT.live }] }, at);
        const prev = J.db.fail;
        let armed = true;
        J.db.fail = (call) => (armed && call.table === 'sanction_actions' && call.verb === 'update' ? ((armed = false), { code: '08006', message: 'connection lost' }) : prev(call));
        await enterJudgment(ORG, judge(M.j2), { caseId, version: 1, finding: 'proven', body: `${BODY} No fine.`, sanctions: [] }, at).catch(() => undefined);
        J.db.fail = prev;
        await signJudgment(ORG, judge(M.j1), { caseId, version: 2 }, at);
        await J.db.rpc('gov_enter_judgment', { p_org: ORG, p_case: caseId, p_signer: M.j3, p_version: 2, p_now: iso(NOW) });
        const fine = tracker({ kind: 'fine' })[0];
        expect(fine.state).toBe('due');
        expect(fine.notified_at ?? null).toBeNull();
        // A carry-out took the row up (its claim) before the court's carry-out read it: the court leaves it to that claim.
        const claim = iso(NOW + 1000);
        fine.notified_at = claim;
        await carryOutJudgment(ORG, fine.judgment_id as string);
        expect(tracker({ kind: 'fine' })[0]).toMatchObject({ state: 'due', notified_at: claim });
        expect(caseRow(caseId).state).toBe('decided');
        // The claim given back (or freed when stale), the next carry-out withdraws it: nothing posted, the case concluded.
        fine.notified_at = null;
        await carryOutJudgment(ORG, fine.judgment_id as string);
        expect(tracker({ kind: 'fine' }).map((r) => r.state)).toEqual(['withdrawn']);
        expect(J.db.tables.treasury_ledger_entries).toEqual([]);
        expect(caseRow(caseId).state).toBe('concluded');
    });
});

describe('a lasting failure ends failed with its words', () => {
    const cases: Array<[string, () => void, Record<string, unknown>, string]> = [
        ['its module was switched off', () => { (J.db.tables.organizations[0].features as Record<string, unknown>).marketplace = { enabled: false }; },
            { kind: 'suspension', privilege: 'marketplace_listing', days: 14 }, JUDGMENT_EFFECT_WORDS.moduleOff],
        ['the seat had already ended', () => { J.db.tables.government_position_holders.find((h) => h.id === ACCUSED_SEAT.title)!.ended_at = iso(NOW - DAY); },
            { kind: 'seat_removal', holderId: ACCUSED_SEAT.title }, JUDGMENT_EFFECT_WORDS.seatEnded],
        ['the member had left', () => { J.db.tables.users.find((u) => u.id === M.accused)!.departed_at = iso(NOW); },
            { kind: 'conduct', type: 'Warning' }, JUDGMENT_EFFECT_WORDS.memberLeft],
    ];
    for (const [what, between, sanction, words] of cases) {
        it(`when ${what} between the entry and the carry-out`, async () => {
            J.atEntry = between;
            const caseId = seedCase({ mode: 'court' });
            const r = await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [sanction] }, at);
            expect(tracker({ kind: sanction.kind })[0]).toMatchObject({ state: 'failed', answered_reason: words });
            expect(r.effects?.failed).toEqual([expect.objectContaining({ kind: sanction.kind, words })]);
            expect(J.unseats).toEqual([]);
            expect(J.db.tables.member_suspensions).toEqual([]);
            // Settled, so the case concludes; the retry takes nothing up.
            expect(caseRow(caseId).state).toBe('concluded');
            expect(await retryJudgmentEffects(ORG)).toBe(0);
        });
    }
});
