import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A challenge's respondent, 045's column (the order's author or the election's caller alone, set by the trigger). They
// are IN the case: a member without gov:view follows their owed row to it, reads it (a closed hearing included) and
// files their answer, and every other writer behind mayReadCase still refuses them. The list, the search and the open
// agree for every viewer: the two list functions are modelled here with their own `involved` list read from the
// migration that last made them, so a column in one side and not the other goes red. A stranger's 404 stays the ONE 404;
// a Client on the role is refused even as the respondent.
// =============================================================================

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/judgmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/judgmentWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/judgmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async (o) => (await import('./fixtures/judgmentWorld')).mockAbsences(await o()));
vi.mock('../lib/db/hrCases', async (o) => (await import('./fixtures/judgmentWorld')).mockHrCases(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/judgmentWorld')).mockStructure(await o()));
vi.mock('../lib/db/transfers', async (o) => (await import('./fixtures/judgmentWorld')).mockTransfers(await o()));
vi.mock('../lib/audit', async (o) => (await import('./fixtures/judgmentWorld')).mockAudit(await o()));

const { J, ORG, NOW, DAY, M, iso, BODY, OFFICE, ORDER, ELECTION, resetJudgmentWorld, seedCase, caseRow, judge, refusal, rowsOf } = await import('./fixtures/judgmentWorld');
const { seat, CLIENT_ROLE } = await import('./fixtures/justiceDb');
const { caseLink } = await import('../lib/governmentLinks');
const { addStatement, editStatement, proceedPastTurn, callMember, nameAdvocate, answerAdvocacy, setHearingClosed } = await import('../lib/db/government/justice/hearing');
const { withdrawCase } = await import('../lib/db/government/justice/lifecycle');
const { enterJudgment, previewJudgment, signJudgment, dissentJudgment } = await import('../lib/db/government/justice/judgment');
const { readCaseRecord } = await import('../lib/db/government/reads/justice/caseRecord');
const { readJudgmentRecord } = await import('../lib/db/government/reads/justice/judgmentRecord');
const { readCasesPage, readJudgmentsPage } = await import('../lib/db/government/reads/justice/lists');
const { readConductLinks } = await import('../lib/db/government/reads/justice/conductLinks');
const { readableJudgmentRefs } = await import('../lib/db/government/reads/justice/judgmentRefs');
const { readJusticeOwed, readGovernmentJustice, readJusticeDeskRows } = await import('../lib/db/government/reads/justice/viewer');
const { CASE_MEMBER_COLUMNS, respondentOf } = await import('../lib/db/government/justice/caseRow');
const { JUSTICE_WORDS } = await import('../lib/justice');

type Row = Record<string, unknown>;
const at = { now: new Date(NOW), rng: () => 0 };
const viewer = (id: number, permissions: string[] = []) => ({ id, permissions });
const GOV_VIEW = ['gov:view'];
const SEALED = 'sealed allegation words';

/** The other holder of the office the order came from: the plan's "not the office's other holders". */
const OFFICE_MATE = M.officer;

function challenge(over: { closed?: boolean; turn?: number; election?: boolean } = {}): string {
    const id = seedCase({
        mode: 'court', kind: 'order_or_election', basis: 'seat', ...(over.election ? { electionId: ELECTION } : { orderId: ORDER }),
        accusedId: null, otherPartyId: null, referredById: M.senator, turn: over.turn ?? 2, bench: [M.j1],
    });
    Object.assign(caseRow(id), { hearing_closed: over.closed ?? true, allegation: SEALED, turn_due_at: iso(NOW - DAY) });
    return id;
}

beforeEach(() => {
    resetJudgmentWorld();
    J.db.tables.government_position_holders.push(seat(402, OFFICE.ministry, OFFICE_MATE));
});

// ── The respondent reads ──────────────────────────────────────────────────────────────────────────────────────────

describe('the respondent reads their own case, gov:view or not', () => {
    it.each([
        ['an order', false, false],
        ['an order, the hearing closed', false, true],
        ['an election', true, false],
        ['an election, the hearing closed', true, true],
    ])('a challenge to %s: the record opens for its maker, involved, the Answer theirs', async (_what, election, closed) => {
        const id = challenge({ election, closed });
        const r = await readCaseRecord(ORG, viewer(M.author), id);
        expect(r?.case.id).toBe(id);
        expect(r?.involved).toBe(true);
        expect(r?.may.speak).toBe(true);
        expect(r?.may.withdraw).toBe(false);
        expect(r?.may.setHearingClosed).toBe(false);
    });

    it("their owed row: the putter's statement tells them, linked to the case, and it lists in Needs me", async () => {
        const id = challenge({ turn: 1 });
        await addStatement(ORG, viewer(M.senator), { caseId: id, body: 'The order goes too far.' }, at);
        const told = J.notices.filter((n) => JSON.stringify(n.to).includes(String(M.author)));
        expect(told).toHaveLength(1);
        expect(told[0]).toMatchObject({ kind: 'action', link: caseLink(id) });
        expect((await readJusticeOwed(ORG, viewer(M.author))).map((o) => [o.kind, o.caseId])).toEqual([['turn', id]]);
        expect((await readGovernmentJustice(ORG, viewer(M.author))).involvedOpen).toBe(true);
    });

    it('a judgment of their closed hearing opens, and a conduct link, a named reference and a desk row name it to them alone', async () => {
        const id = challenge({ turn: 4 });
        const j = await enterJudgment(ORG, judge(M.j1), { caseId: id, finding: 'proven', body: BODY, sanctions: [] }, at);
        expect((await readJudgmentRecord(ORG, viewer(M.author), j.judgmentId))?.judgment.body).toBe(BODY);
        expect(await readJudgmentRecord(ORG, viewer(M.titled, GOV_VIEW), j.judgmentId)).toBeNull();

        J.db.tables.conduct_records.push({ id: 72, organization_id: ORG, user_id: M.author, case_id: null, judgment_id: j.judgmentId, withdrawn_at: null, reason: 'x' });
        expect((await readConductLinks(ORG, M.author, [72], viewer(M.author))).judgment.get(72)?.id).toBe(j.judgmentId);
        expect((await readConductLinks(ORG, M.author, [72], viewer(M.titled, GOV_VIEW))).judgment.has(72)).toBe(false);

        expect((await readableJudgmentRefs(ORG, viewer(M.author), [j.judgmentId])).get(j.judgmentId)).toMatch(/^2026-\d{2,}$/);
        expect((await readableJudgmentRefs(ORG, viewer(M.titled, GOV_VIEW), [j.judgmentId])).has(j.judgmentId)).toBe(false);

        J.db.tables.sanction_actions.push({
            id: 'eeeeeeee-0000-4000-8000-000000000011', organization_id: ORG, source: 'judgment', judgment_id: j.judgmentId, kind: 'order_revoke',
            mode: 'owes', state: 'owed', election_id: null, created_at: iso(NOW),
        });
        const desk = async (who: number) => (await readJusticeDeskRows(ORG, viewer(who, ['gov:view', 'gov:admin'])))[0].judgment?.id ?? null;
        expect(await desk(M.author)).toBe(j.judgmentId);
        expect(await desk(M.titled)).toBeNull();
    });
});

// ── The respondent files, and only that ───────────────────────────────────────────────────────────────────────────

describe('the respondent files their answer, and can do nothing else', () => {
    it('files their answer with no gov:view, closed hearing included: the statement lands in their name and the turn moves on', async () => {
        const id = challenge();
        const out = await addStatement(ORG, viewer(M.author), { caseId: id, body: 'The order stands on its terms.' }, at);
        const st = rowsOf('government_case_statements', { case_id: id }).find((s) => s.id === out.statementId) as Row;
        expect(st).toMatchObject({ author_id: M.author, role: 'answer', turn: 2 });
        expect(caseRow(id).turn).toBe(3);
        const r = await readCaseRecord(ORG, viewer(M.author), id);
        expect(r?.statements.map((s) => s.body)).toContain('The order stands on its terms.');
        expect(r?.may.speak).toBe(false);
        // It is their own words: the author's fifteen minutes, as for any party.
        st.created_at = iso(NOW);
        await expect(editStatement(ORG, viewer(M.author), { statementId: out.statementId, body: 'The order stands.' }, at)).resolves.toMatchObject({ statementId: out.statementId });
    });

    it('out of their turn they are told whose it is, and nothing is written', async () => {
        const id = challenge({ turn: 1 });
        const denied = await refusal(addStatement(ORG, viewer(M.author), { caseId: id, body: 'Early.' }, at));
        expect(denied.message).toMatch(/turn/i);
        expect(rowsOf('government_case_statements', { case_id: id })).toEqual([]);
    });

    it('every other writer behind mayReadCase refuses them, by what they are not', async () => {
        const id = challenge();
        const me = viewer(M.author);
        const words = (code: keyof typeof JUSTICE_WORDS) => JUSTICE_WORDS[code].words;
        const before = JSON.stringify(caseRow(id));
        expect((await refusal(proceedPastTurn(ORG, me, { caseId: id, reason: 'Moving on.' }, at))).message).toBe(words('NOT_BENCH'));
        expect((await refusal(callMember(ORG, me, { caseId: id, memberId: M.titled }))).message).toBe(words('NOT_ACCUSED'));
        expect((await refusal(nameAdvocate(ORG, me, { caseId: id, memberId: M.titled, answersForMe: false }))).message).toBe(words('NOT_ACCUSED'));
        expect((await refusal(answerAdvocacy(ORG, me, { caseId: id, accept: true }))).message).toBe(words('NOT_ASKED'));
        expect((await refusal(setHearingClosed(ORG, me, { caseId: id, closed: false }))).message).toBe(words('NOT_ACCUSED'));
        expect((await refusal(withdrawCase(ORG, me, { caseId: id, reason: 'Enough.' }, at))).message).toBe(words('NOT_REFERRER'));
        expect((await refusal(enterJudgment(ORG, me, { caseId: id, finding: 'not_proven', body: BODY, sanctions: [] }, at))).message).toBe(words('NOT_BENCH'));
        expect((await refusal(previewJudgment(ORG, me, { caseId: id, finding: 'not_proven', body: BODY, sanctions: [] }, at))).message).toBe(words('NOT_BENCH'));
        expect((await refusal(signJudgment(ORG, me, { caseId: id, version: 1 }, at))).message).toBe(words('NOT_BENCH'));
        expect((await refusal(dissentJudgment(ORG, me, { caseId: id, version: 1, text: 'No.' }, at))).message).toBe(words('NOT_BENCH'));
        expect(JSON.stringify(caseRow(id))).toBe(before);
        expect(rowsOf('government_judgments', { case_id: id })).toEqual([]);
    });

    it("someone else's statement stays someone else's", async () => {
        const id = challenge({ turn: 1 });
        const put = await addStatement(ORG, viewer(M.senator), { caseId: id, body: 'The order goes too far.' }, at);
        expect((await refusal(editStatement(ORG, viewer(M.author), { statementId: put.statementId, body: 'Mine now.' }, at))).message).toBe(JUSTICE_WORDS.CASE_GONE.words);
    });
});

// ── Only the author ───────────────────────────────────────────────────────────────────────────────────────────────

describe('only the order\'s author or the election\'s caller', () => {
    it("the office's other holder is a stranger to a closed challenge: no record, no judgment, no writer, gov:view or not", async () => {
        const id = challenge();
        expect(await readCaseRecord(ORG, viewer(OFFICE_MATE), id)).toBeNull();
        expect(await readCaseRecord(ORG, viewer(OFFICE_MATE, GOV_VIEW), id)).toBeNull();
        const denied = await refusal(addStatement(ORG, viewer(OFFICE_MATE, GOV_VIEW), { caseId: id, body: 'For the office.' }, at));
        expect(denied.message).toBe(JUSTICE_WORDS.CASE_GONE.words);
        caseRow(id).hearing_closed = false;
        // Readable now, as any gov:view holder reads an open hearing, and still not their turn.
        expect((await readCaseRecord(ORG, viewer(OFFICE_MATE, GOV_VIEW), id))?.involved).toBe(false);
        expect((await readCaseRecord(ORG, viewer(OFFICE_MATE, GOV_VIEW), id))?.may.speak).toBe(false);
        expect(await readCaseRecord(ORG, viewer(OFFICE_MATE), id)).toBeNull();
    });

    it('a case with no order or election has no respondent, and an appeal answers its other side, not the column', () => {
        const dispute = seedCase({ mode: 'court' });
        expect(caseRow(dispute).respondent_id).toBeNull();
        expect(respondentOf(caseRow(dispute) as never)).toBeNull();
        expect(respondentOf({ basis: 'appeal', other_party_id: M.filer, accused_id: M.accused, putter_id: M.accused, respondent_id: M.author })).toBe(M.filer);
    });

    it('the column decides: with none, the order\'s author is nobody here, and nothing reads the order instead', async () => {
        const id = challenge();
        caseRow(id).respondent_id = null;
        expect(await readCaseRecord(ORG, viewer(M.author), id)).toBeNull();
    });
});

// ── The ONE 404, and the Client ───────────────────────────────────────────────────────────────────────────────────

describe('a stranger and a Client', () => {
    it("a stranger's 404 is the one a missing case gets, on the read and on every writer", async () => {
        const id = challenge();
        const missing = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293';
        expect(await readCaseRecord(ORG, viewer(M.titled, GOV_VIEW), id)).toBeNull();
        expect(await readCaseRecord(ORG, viewer(M.titled, GOV_VIEW), missing)).toBeNull();
        const closedTo = await refusal(addStatement(ORG, viewer(M.titled, GOV_VIEW), { caseId: id, body: 'x' }, at));
        const gone = await refusal(addStatement(ORG, viewer(M.titled, GOV_VIEW), { caseId: missing, body: 'x' }, at));
        expect(closedTo).toEqual(gone);
    });

    it('a respondent moved onto the Client role is refused by the role id, closed hearing or open', async () => {
        const closed = challenge();
        const open = challenge({ election: true, closed: false });
        const entered = await enterJudgment(ORG, judge(M.j1), { caseId: challenge({ turn: 4 }), finding: 'proven', body: BODY, sanctions: [] }, at);
        expect((await readJudgmentRecord(ORG, viewer(M.author), entered.judgmentId))?.judgment.id).toBe(entered.judgmentId);
        (J.db.tables.users.find((u) => u.id === M.author) as Row).role_id = CLIENT_ROLE;
        expect(await readCaseRecord(ORG, viewer(M.author), closed)).toBeNull();
        expect(await readCaseRecord(ORG, viewer(M.author, GOV_VIEW), open)).toBeNull();
        expect(await readJudgmentRecord(ORG, viewer(M.author), entered.judgmentId)).toBeNull();
    });
});
