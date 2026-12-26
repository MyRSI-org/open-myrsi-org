import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The judgment's gate
// =============================================================================
// Only the case's LIVE, UNCONFLICTED bench enters, signs or dissents, checked again at the act: still on the bench by a
// live judging seat, never on the Client role (by ROLE ID), not banned, not gone. At the act that may enter, recusal runs
// again: a judge found unfit or conflicted leaves the bench, the case is redrawn (a recorded draw) and the act is refused in
// words with nothing else written. A Tribunal enters on two signatures of ONE version; a new version voids the old one's.

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/judgmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/judgmentWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/judgmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async (o) => (await import('./fixtures/judgmentWorld')).mockAbsences(await o()));
vi.mock('../lib/db/hrCases', async (o) => (await import('./fixtures/judgmentWorld')).mockHrCases(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/judgmentWorld')).mockStructure(await o()));
vi.mock('../lib/db/transfers', async (o) => (await import('./fixtures/judgmentWorld')).mockTransfers(await o()));
vi.mock('../lib/audit', async (o) => (await import('./fixtures/judgmentWorld')).mockAudit(await o()));

const { J, ORG, NOW, DAY, M, iso, BODY, UNIT, ACCOUNT, resetJudgmentWorld, seedCase, judge, rowsOf, caseRow, judgmentOf, liveBench, refusal } = await import('./fixtures/judgmentWorld');
const { enterJudgment, signJudgment, dissentJudgment, previewJudgment } = await import('../lib/db/government/justice/judgment');
const { carryOutJudgment } = await import('../lib/db/government/justice/effects');
const { JUDGMENT_LINE_WORDS, JUSTICE_WORDS, signaturesShortWords } = await import('../lib/justice');

const at = { now: new Date(NOW), rng: () => 0 };
const enter = (who: number, caseId: string, over: Record<string, unknown> = {}, perms?: string[]) =>
    enterJudgment(ORG, judge(who, perms), { caseId, finding: 'not_proven', body: BODY, ...over }, at);
const nothingWritten = (caseId: string) => {
    expect(rowsOf('government_judgments', { case_id: caseId })).toEqual([]);
    expect(rowsOf('government_judgment_signatures')).toEqual([]);
    expect(rowsOf('sanction_actions')).toEqual([]);
};

beforeEach(() => resetJudgmentWorld());

describe('only the case\'s live bench', () => {
    it('a member off the bench is NOT_BENCH, gov:admin and every permission included, and nothing is written', async () => {
        const caseId = seedCase({ mode: 'court', bench: [M.j1] });
        for (const who of [M.j2, M.officer]) {
            expect(await refusal(enter(who, caseId, {}, ['gov:view', 'gov:admin', 'gov:manage', 'hr:admin']))).toMatchObject({ httpStatus: 403, clientCode: 'NOT_BENCH' });
        }
        nothingWritten(caseId);
        expect(caseRow(caseId).state).toBe('hearing');
    });

    const unfit: Array<[string, () => void]> = [
        ['moved to the Client role (by role id)', () => { J.db.tables.users.find((u) => u.id === M.j1)!.role_id = 1; }],
        ['banned', () => { J.db.tables.organization_bans.push({ id: 1, organization_id: ORG, user_id: M.j1, lifted_at: null, expires_at: null }); }],
        ['departed', () => { J.db.tables.users.find((u) => u.id === M.j1)!.departed_at = iso(NOW - DAY); }],
        ['whose seat ended', () => { J.db.tables.government_position_holders.find((h) => h.id === 101)!.ended_at = iso(NOW - DAY); }],
    ];
    for (const [what, make] of unfit) {
        it(`a judge ${what} after the draw is refused at the act, leaves the bench and the case is redrawn`, async () => {
            const caseId = seedCase({ mode: 'court', bench: [M.j1] });
            make();
            expect(await refusal(enter(M.j1, caseId))).toMatchObject({ httpStatus: 403, clientCode: 'NOT_BENCH' });
            nothingWritten(caseId);
            expect(liveBench(caseId)).not.toContain(M.j1);
            expect(rowsOf('government_case_draws', { case_id: caseId }).map((d) => d.draw_no)).toEqual([1, 2]);
        });
    }

    it('a judge conflicted after the draw (still seated) neither dissents nor reads the preview, and nothing is written', async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        await enter(M.j1, caseId);
        // j2 comes to lead the accused's unit: the conflict the acts that may enter find.
        J.db.tables.units.find((u) => u.id === UNIT.accused)!.leader_id = M.j2;
        const draws = rowsOf('government_case_draws', { case_id: caseId }).length;
        expect(await refusal(dissentJudgment(ORG, judge(M.j2), { caseId, version: 1, text: 'I would not find it proven.' }, at))).toMatchObject({ httpStatus: 403, clientCode: 'NOT_BENCH' });
        expect(await refusal(previewJudgment(ORG, judge(M.j2), { caseId, finding: 'proven' }, at))).toMatchObject({ httpStatus: 403, clientCode: 'NOT_BENCH' });
        expect(rowsOf('government_judgment_signatures', { member_id: M.j2 })).toEqual([]);
        expect(rowsOf('government_case_draws', { case_id: caseId })).toHaveLength(draws);
        expect(liveBench(caseId)).toContain(M.j2);
    });

    it('a dissent by a judge who has since left the bench is not on the judgment entered', async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        await enter(M.j1, caseId);
        await dissentJudgment(ORG, judge(M.j2), { caseId, version: 1, text: 'I would not find it proven.' }, at);
        J.db.tables.units.find((u) => u.id === UNIT.accused)!.leader_id = M.j2;
        expect(await refusal(signJudgment(ORG, judge(M.j3), { caseId, version: 1 }, at))).toMatchObject({ clientCode: 'BENCH_REDRAWN' });
        const drawn = liveBench(caseId).find((m) => !([M.j1, M.j2, M.j3] as number[]).includes(m as number)) as number;
        expect((await signJudgment(ORG, judge(drawn), { caseId, version: 1 }, at)).entered).toBe(true);
        expect(rowsOf('government_judgment_signatures', { kind: 'dissent' })).toEqual([]);
        expect(rowsOf('government_judgment_signatures', { kind: 'sign', version: 1 }).map((s) => s.member_id).sort()).toEqual([M.j1, drawn].sort());
    });

    it('a dissent checks the actor alone and writes nothing when they cannot sit', async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        await enter(M.j1, caseId);
        J.db.tables.users.find((u) => u.id === M.j3)!.role_id = 1;
        expect(await refusal(dissentJudgment(ORG, judge(M.j3), { caseId, version: 1, text: 'I would not find it proven.' }, at))).toMatchObject({ clientCode: 'NOT_BENCH' });
        expect(rowsOf('government_judgment_signatures', { kind: 'dissent' })).toEqual([]);
        expect(liveBench(caseId)).toContain(M.j3);
    });
});

describe('a conflict found at entry', () => {
    it('takes the conflicted judge off, records the redraw, and refuses in words with nothing else written', async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        // After the draw, j2 comes to lead the accused's unit.
        J.db.tables.units.find((u) => u.id === UNIT.accused)!.leader_id = M.j2;
        const r = await refusal(enter(M.j1, caseId));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'BENCH_REDRAWN', message: JUSTICE_WORDS.BENCH_REDRAWN.words });
        nothingWritten(caseId);
        expect(rowsOf('government_case_bench', { case_id: caseId, member_id: M.j2 })[0]).toMatchObject({ left_reason: 'conflicted' });
        const draws = rowsOf('government_case_draws', { case_id: caseId });
        expect(draws.map((d) => [d.draw_no, d.reason])).toEqual([[1, 'opening'], [2, 'conflicted']]);
        expect(liveBench(caseId).sort()).toEqual([M.j1, M.j3, M.j4]);
    });

    it("a judge's own questions never recuse them", async () => {
        const caseId = seedCase({ mode: 'court', bench: [M.j1] });
        J.db.tables.government_case_statements.push({ id: 's1', organization_id: ORG, case_id: caseId, author_id: M.j1, role: 'bench', turn: 4, body: 'A question.', created_at: iso(NOW) });
        await enter(M.j1, caseId);
        expect(judgmentOf(caseId).state).toBe('entered');
    });
});

describe('a Tribunal enters on two signatures of one version', () => {
    it('the drafter signs; a second judge signing the same version enters it', async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        const first = await enter(M.j1, caseId);
        expect(first).toMatchObject({ entered: false, version: 1, signatures: 1, needed: 2 });
        expect(judgmentOf(caseId).state).toBe('draft');
        expect(caseRow(caseId).state).toBe('hearing');
        const second = await signJudgment(ORG, judge(M.j2), { caseId, version: 1 }, at);
        expect(second.entered).toBe(true);
        expect(judgmentOf(caseId).state).toBe('entered');
        expect(caseRow(caseId).state).not.toBe('hearing');
    });

    it('a new version voids every signature on the old one', async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        await enter(M.j1, caseId);
        const v2 = await enter(M.j2, caseId, { version: 1, body: `${BODY} Amended.` });
        expect(v2).toMatchObject({ entered: false, version: 2 });
        // j1 signed version 1 and j2 version 2: two judges, two versions, nothing entered.
        expect(judgmentOf(caseId).state).toBe('draft');
        expect(await refusal(signJudgment(ORG, judge(M.j3), { caseId, version: 1 }, at))).toMatchObject({ clientCode: 'DRAFT_MOVED' });
        expect(judgmentOf(caseId).state).toBe('draft');
        expect((await signJudgment(ORG, judge(M.j3), { caseId, version: 2 }, at)).entered).toBe(true);
    });

    it('an edit names the version it read; a stale one is DRAFT_MOVED', async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        await enter(M.j1, caseId);
        expect(await refusal(enter(M.j2, caseId, {}))).toMatchObject({ clientCode: 'DRAFT_MOVED' });
        expect(await refusal(enter(M.j2, caseId, { version: 7 }))).toMatchObject({ clientCode: 'DRAFT_MOVED' });
        expect(judgmentOf(caseId).version).toBe(1);
    });

    it('a judge signs once; a dissent is signed and published with the draft', async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        await enter(M.j1, caseId);
        expect(await refusal(signJudgment(ORG, judge(M.j1), { caseId, version: 1 }, at))).toMatchObject({ clientCode: 'ALREADY_SIGNED' });
        await dissentJudgment(ORG, judge(M.j3), { caseId, version: 1, text: 'I would not find it proven.' }, at);
        expect(rowsOf('government_judgment_signatures', { member_id: M.j3 })[0]).toMatchObject({ kind: 'dissent', version: 1, dissent: 'I would not find it proven.' });
        expect(judgmentOf(caseId).state).toBe('draft');
    });
});

describe('a signer is told what the draft\'s own lines do before the click', () => {
    it("the preview and the sign's answer list the stored lines of the version signed, each in words with its desk", async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        await enter(M.j1, caseId, { finding: 'proven', sanctions: [{ kind: 'fine', amount: 5000, accountId: ACCOUNT.live }, { kind: 'org_removal' }] });
        const told = [
            { kind: 'fine', words: JUDGMENT_LINE_WORDS.fine, desk: null },
            { kind: 'org_removal', words: JUDGMENT_LINE_WORDS.orgRemoval, desk: 'admin:user:ban' },
        ];
        const p = await previewJudgment(ORG, judge(M.j2), { caseId }, at);
        expect(p.draft).toMatchObject({ version: 1, signed: [M.j1], lines: told });
        expect(p.lines).toEqual(told);
        // Drafting the next version, the preview says that version's picks instead; the draft's own stay on `draft`.
        const next = await previewJudgment(ORG, judge(M.j2), { caseId, finding: 'proven', sanctions: [] }, at);
        expect(next.lines).toEqual([]);
        expect(next.draft?.lines).toEqual(told);
        const s = await signJudgment(ORG, judge(M.j2), { caseId, version: 1 }, at);
        expect(s).toMatchObject({ entered: true, lines: told });
    });
});

describe('a version carries its own lines only', () => {
    it("a version whose lines failed to write enters with none of the old version's lines", async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        await enter(M.j1, caseId, { finding: 'proven', sanctions: [{ kind: 'fine', amount: 5000, accountId: ACCOUNT.live }] });
        // j2 saves v2 with no sanction; the old version's lines are not withdrawn (a write fails once after the bump).
        const prev = J.db.fail;
        let armed = true;
        J.db.fail = (call) => (armed && call.table === 'sanction_actions' && call.verb === 'update' ? ((armed = false), { code: '08006', message: 'connection lost' }) : prev(call));
        expect(await refusal(enter(M.j2, caseId, { version: 1, finding: 'proven', body: `${BODY} No fine.`, sanctions: [] }))).toMatchObject({ httpStatus: 503 });
        J.db.fail = prev;
        expect(judgmentOf(caseId).version).toBe(2);
        // The others are told v2 carries nothing, and sign it.
        expect((await previewJudgment(ORG, judge(M.j1), { caseId }, at)).lines).toEqual([]);
        await signJudgment(ORG, judge(M.j1), { caseId, version: 2 }, at);
        expect((await signJudgment(ORG, judge(M.j3), { caseId, version: 2 }, at)).entered).toBe(true);
        expect(J.db.tables.treasury_ledger_entries).toEqual([]);
        expect(rowsOf('sanction_actions', { kind: 'fine' }).map((r) => r.state)).toEqual(['withdrawn']);
        expect(caseRow(caseId).state).toBe('concluded');
    });

    it('lines written after two others entered the version are taken back, and the drafter is refused with nothing else written', async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        await enter(M.j1, caseId, { finding: 'proven', sanctions: [{ kind: 'fine', amount: 5000, accountId: ACCOUNT.live }] });
        // Between j2's compare-and-set to v2 and its lines' write, j1 and j3 sign v2 and it enters (029, modelled).
        const after = J.db.after;
        J.db.after = (call) => {
            after(call);
            if (call.table === 'government_judgments' && call.verb === 'update' && call.patch?.version === 2) {
                J.db.after = after;
                const j = judgmentOf(caseId);
                J.db.tables.government_judgment_signatures.push({ id: 'sig-j1-v2', organization_id: ORG, judgment_id: j.id, member_id: M.j1, version: 2, kind: 'sign', dissent: null, office_label: 'Judge', signed_at: iso(NOW) });
                void J.db.rpc('gov_enter_judgment', { p_org: ORG, p_case: caseId, p_signer: M.j3, p_version: 2, p_now: iso(NOW) });
            }
        };
        const notices = J.notices.length;
        expect(await refusal(enter(M.j2, caseId, { version: 1, finding: 'proven', body: `${BODY} A warning only.`, sanctions: [{ kind: 'conduct', type: 'Warning' }] }))).toMatchObject({ clientCode: 'CASE_CLOSED' });
        expect(judgmentOf(caseId)).toMatchObject({ state: 'entered', version: 2 });
        expect(rowsOf('government_judgment_signatures', { member_id: M.j2 })).toEqual([]);
        expect(J.notices.slice(notices).filter((n) => n.type === 'case_sign_due')).toEqual([]);
        // The signer's own carry-out: v1's fine never carried out, nothing left planned, and the case concludes.
        await carryOutJudgment(ORG, judgmentOf(caseId).id as string);
        expect(J.db.tables.treasury_ledger_entries).toEqual([]);
        expect(rowsOf('sanction_actions').filter((r) => r.state === 'planned' || r.state === 'due' || r.state === 'owed')).toEqual([]);
        expect(caseRow(caseId).state).toBe('concluded');
    });
});

describe('a Court', () => {
    it('enters in one call', async () => {
        const caseId = seedCase({ mode: 'court', bench: [M.j1] });
        const r = await enter(M.j1, caseId);
        expect(r).toMatchObject({ entered: true, version: 1 });
        expect(judgmentOf(caseId)).toMatchObject({ state: 'entered', finding: 'not_proven' });
    });

    it('a judge who dissented and then signs reads that a new version is what enters', async () => {
        const caseId = seedCase({ mode: 'court', bench: [M.j1] });
        J.db.tables.government_judgments.push({ id: '9b2f0c1e-0000-4000-8000-000000000001', organization_id: ORG, case_id: caseId, state: 'draft', version: 1, finding: 'proven', body: BODY, drafted_by: M.j1, appeal_outcome: null, lapsed: false });
        await dissentJudgment(ORG, judge(M.j1), { caseId, version: 1, text: 'On reflection, no.' }, at);
        const r = await refusal(signJudgment(ORG, judge(M.j1), { caseId, version: 1 }, at));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'SIGNATURES_SHORT', message: signaturesShortWords('court') });
        expect(r.message).not.toBe(JUSTICE_WORDS.SIGNATURES_SHORT.words);
        expect((await enter(M.j1, caseId, { version: 1 })).entered).toBe(true);
    });

    it('the judgment is due only from the bench\'s turn, refused before it in words saying whose turn it is', async () => {
        const caseId = seedCase({ mode: 'court', bench: [M.j1], turn: 1 });
        expect(await refusal(enter(M.j1, caseId))).toMatchObject({ httpStatus: 409, clientCode: 'JUDGMENT_NOT_DUE', message: 'The judgment is due once every turn has been heard. Waiting on: the one putting the case.' });
        nothingWritten(caseId);
    });
});

// A judge signs or dissents from a text they can read. The preview (the live bench's own read) carries the current
// version's text, and a new version's text replaces it with every signature on the old one void.
describe("the preview carries the draft's text, so a signer reads what they sign", () => {
    it("the current version's text and finding, then the next version's with the old signatures gone", async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        await enter(M.j1, caseId, { finding: 'proven_no_sanction', body: BODY });
        const first = await previewJudgment(ORG, judge(M.j2), { caseId }, at);
        expect(first.draft).toMatchObject({ version: 1, finding: 'proven_no_sanction', appealOutcome: null, body: BODY, signed: [M.j1] });
        await enter(M.j2, caseId, { version: 1, finding: 'not_proven', body: `${BODY} Not made out.` });
        const second = await previewJudgment(ORG, judge(M.j1), { caseId }, at);
        expect(second.draft).toMatchObject({ version: 2, finding: 'not_proven', body: `${BODY} Not made out.`, signed: [M.j2], dissented: [] });
    });
});
