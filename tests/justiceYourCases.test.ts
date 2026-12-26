// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// "We should surface a case else where if there's an enduring need for access." The real reader over the row store and its
// real logic tree: a member of a case gets back to it from their own record, whatever they hold, and the read, the open and
// the rule (caseMembers) say the same people. The gates in front of it are tests/govReadsDispatch.test.ts; the section is
// tests/yourCasesSection.test.tsx.
// =============================================================================

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/judgmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/judgmentWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/judgmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async (o) => (await import('./fixtures/judgmentWorld')).mockAbsences(await o()));
vi.mock('../lib/db/hrCases', async (o) => (await import('./fixtures/judgmentWorld')).mockHrCases(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/judgmentWorld')).mockStructure(await o()));
vi.mock('../lib/db/transfers', async (o) => (await import('./fixtures/judgmentWorld')).mockTransfers(await o()));
vi.mock('../lib/audit', async (o) => (await import('./fixtures/judgmentWorld')).mockAudit(await o()));

const { J, ORG, NOW, DAY, M, iso, BODY, ORDER, ELECTION, resetJudgmentWorld, seedCase, caseRow, judge } = await import('./fixtures/judgmentWorld');
const { CLIENT_ROLE, ALLY_ORG } = await import('./fixtures/justiceDb');
const { addStatement, answerAdvocacy, nameAdvocate } = await import('../lib/db/government/justice/hearing');
const { withdrawCase } = await import('../lib/db/government/justice/lifecycle');
const { enterJudgment } = await import('../lib/db/government/justice/judgment');
const { CASE_MEMBER_COLUMNS, caseMemberTerms, caseMembers, casePartOf } = await import('../lib/db/government/justice/caseRow');
const { readCaseRecord } = await import('../lib/db/government/reads/justice/caseRecord');
const { readGovernmentJustice, readJusticeOwed } = await import('../lib/db/government/reads/justice/viewer');
const { readMyCases, REACHED_AT_TURN } = await import('../lib/db/government/reads/justice/mine');
const { MY_CASES_PAGE, decodeJusticeCursor } = await import('../lib/justiceReads');
const { pickListMeta, isKnownComplete } = await import('../lib/listMeta');
const { turnPlan } = await import('../lib/justice');
const { landMyCasesPage, CASE_PART_WORDS } = await import('../components/views/government/justice/justiceModel');

type Row = Record<string, unknown>;
const at = { now: new Date(NOW), rng: () => 0 };
const viewer = (id: number, permissions: string[] = []) => ({ id, permissions });
const GOV_VIEW = ['gov:view'];
const STRANGER = M.titled;
/** The columns a real row sets together: 029's CHECK gives a named Advocate a state. */
const named = (col: string, id: number | null) => (col === 'advocate_id' ? { advocate_id: id, advocate_state: id === null ? null : 'asked' } : { [col]: id });

const mine = (v: ReturnType<typeof viewer>, after: string | null = null) => readMyCases(ORG, v, { after });
const idsFor = async (v: ReturnType<typeof viewer>) => (await mine(v)).govMyCases.map((r) => r.id);

/** A challenge to the order: its author is the respondent, whoever else holds the office. */
function challenge(over: { closed?: boolean; turn?: number; election?: boolean } = {}): string {
    const id = seedCase({
        mode: 'court', kind: 'order_or_election', basis: 'seat', ...(over.election ? { electionId: ELECTION } : { orderId: ORDER }),
        accusedId: null, otherPartyId: null, referredById: M.senator, turn: over.turn ?? 2, bench: [M.j1],
    });
    Object.assign(caseRow(id), { hearing_closed: over.closed ?? true, allegation: 'sealed allegation words', turn_due_at: iso(NOW - DAY) });
    return id;
}

beforeEach(() => { resetJudgmentWorld(); });

describe('a member of a case gets back to it, whatever they hold', () => {
    it('a respondent with no gov:view sees their case and no other, a closed hearing included', async () => {
        const own = challenge({ closed: true });
        const someoneElses = seedCase({ mode: 'court' });
        const page = await mine(viewer(M.author));
        expect(page.govMyCases.map((r) => r.id)).toEqual([own]);
        expect(page.govMyCases.map((r) => r.id)).not.toContain(someoneElses);
    });

    it('the bell row resolved is not the end: once they have answered, it is still there, no longer their turn', async () => {
        const id = challenge({ closed: true });
        expect((await mine(viewer(M.author))).govMyCases[0].yourTurn).toBe(true);
        await addStatement(ORG, viewer(M.author), { caseId: id, body: 'The order stands on its terms.' }, at);
        const [row] = (await mine(viewer(M.author))).govMyCases;
        expect([row.id, row.yourTurn]).toEqual([id, false]);
    });

    it('each column of the rule, and a live judge, lets that member in; a judge who left is out', async () => {
        for (const col of CASE_MEMBER_COLUMNS) {
            const id = challenge({ turn: 4 });
            Object.assign(caseRow(id), { accused_id: null, other_party_id: null, referred_by_id: M.senator, putter_id: M.senator, respondent_id: null, ...named(col, STRANGER) });
            expect(await idsFor(viewer(STRANGER)), col).toEqual([id]);
            Object.assign(caseRow(id), named(col, col === 'referred_by_id' || col === 'putter_id' ? M.senator : null));
            expect(await idsFor(viewer(STRANGER)), `${col}, then not`).toEqual([]);
        }
        const heard = challenge();
        expect(await idsFor(viewer(M.j1))).toContain(heard);
        const seat = J.db.tables.government_case_bench.find((b) => b.case_id === heard && b.member_id === M.j1) as Row;
        seat.left_at = iso(NOW - DAY);
        expect(await idsFor(viewer(M.j1))).not.toContain(heard);
    });

    it('the read and the open agree, member by member, on what is listed; caseMembers is the test', async () => {
        const closed = challenge({ closed: true });
        const open = challenge({ closed: false, election: true });
        for (const who of [M.author, M.senator, M.j1, M.j2, STRANGER, M.filer, M.officer]) {
            for (const id of [closed, open]) {
                const c = caseRow(id);
                const bench = J.db.tables.government_case_bench.filter((b) => b.case_id === id && b.left_at == null).map((b) => b.member_id as number);
                const inIt = caseMembers({ row: c as never, bench }).has(who);
                expect((await idsFor(viewer(who))).includes(id), `${who} on ${id}`).toBe(inIt);
                // In it, the open never refuses them; the list never shows what the open would refuse.
                if (inIt) expect(await readCaseRecord(ORG, viewer(who), id), `${who} opens ${id}`).not.toBeNull();
            }
        }
    });
});

describe('gov:view adds nothing here', () => {
    it("a gov:view stranger's read lists neither a closed hearing nor an open one they may merely read", async () => {
        const closed = challenge({ closed: true });
        const open = challenge({ closed: false, election: true });
        expect(await readCaseRecord(ORG, viewer(STRANGER, GOV_VIEW), open)).not.toBeNull();
        expect(await readCaseRecord(ORG, viewer(STRANGER, GOV_VIEW), closed)).toBeNull();
        expect(await idsFor(viewer(STRANGER, GOV_VIEW))).toEqual([]);
        expect(await idsFor(viewer(M.officer2, ['gov:view', 'gov:admin']))).toEqual([]);
    });

    it('a member of a case reads the same list with gov:view or without', async () => {
        challenge({ closed: true });
        expect(await mine(viewer(M.author, GOV_VIEW))).toEqual(await mine(viewer(M.author)));
    });
});

describe('who reads nothing', () => {
    it('another org: their case is absent, and the org scope is on every read', async () => {
        const id = challenge({ closed: false });
        caseRow(id).organization_id = ALLY_ORG;
        expect(await idsFor(viewer(M.author))).toEqual([]);
        expect(J.db.calls.filter((c) => c.verb === 'select' && c.table.startsWith('government_case')).every((c) => c.preds.some((p) => p.col === 'organization_id' && p.val === ORG))).toBe(true);
    });

    it('no org, or no viewer, is refused rather than answered', async () => {
        await expect(readMyCases('', viewer(M.author), { after: null })).rejects.toThrow(/organizationId is required/);
        await expect(readMyCases(ORG, viewer(0), { after: null })).rejects.toThrow(/viewer is required/);
    });

    it.each([
        ['moved onto the Client role', (u: Row) => { u.role_id = CLIENT_ROLE; }],
        ['departed', (u: Row) => { u.departed_at = iso(NOW - DAY); }],
        ['a deleted account', (u: Row) => { u.deleted_at = iso(NOW - DAY); }],
    ])('a respondent %s reads nothing, gov:view or not, and the open refuses them the same', async (_what, change) => {
        const id = challenge({ closed: false });
        expect(await idsFor(viewer(M.author))).toEqual([id]);
        change(J.db.tables.users.find((u) => u.id === M.author) as Row);
        const page = await mine(viewer(M.author, GOV_VIEW));
        expect(page.govMyCases).toEqual([]);
        expect(page.govMyCasesNext).toBeNull();
        expect(await readCaseRecord(ORG, viewer(M.author, GOV_VIEW), id)).toBeNull();
    });

    it('someone not of this org reads nothing', async () => {
        challenge({ closed: false });
        expect(await idsFor(viewer(M.ally, GOV_VIEW))).toEqual([]);
    });
});

describe('the need endures', () => {
    const decided = async (id: string) => enterJudgment(ORG, judge(M.j1), { caseId: id, finding: 'proven', body: BODY, sanctions: [] }, at);

    it('an open case at any stage, and a judgment they can read again: decided, concluded, lapsed', async () => {
        const id = challenge({ turn: 4 });
        expect((await mine(viewer(M.author))).govMyCases[0].stage).toBe('hearing');
        await decided(id);
        expect((await mine(viewer(M.author))).govMyCases[0].id).toBe(id);
        for (const state of ['decided', 'concluded', 'lapsed']) {
            caseRow(id).state = state;
            const [row] = (await mine(viewer(M.author))).govMyCases;
            expect([row?.id, row?.stage, row?.yourTurn], state).toEqual([id, state, false]);
            expect(await readCaseRecord(ORG, viewer(M.author), id), state).not.toBeNull();
        }
    });

    it("a bench seat lists a case while it is live, and past that it is off the judge's list and still opens", async () => {
        const id = challenge({ turn: 4 });
        expect((await mine(viewer(M.j1))).govMyCases.map((r) => [r.id, r.stage])).toEqual([[id, 'hearing']]);
        await decided(id);
        caseRow(id).state = 'decided';
        expect((await mine(viewer(M.j1))).govMyCases.map((r) => [r.id, r.stage])).toEqual([[id, 'decided']]);
        for (const state of ['concluded', 'lapsed']) {
            caseRow(id).state = state;
            expect(await idsFor(viewer(M.j1)), state).toEqual([]);
            // Their seat is still live, so the rule admits them and the open still gives them the case, a closed hearing included.
            expect(caseRow(id).hearing_closed).toBe(true);
            expect(J.db.tables.government_case_bench.some((b) => b.case_id === id && b.member_id === M.j1 && b.left_at == null)).toBe(true);
            expect((await readCaseRecord(ORG, viewer(M.j1), id))?.case.id, state).toBe(id);
            // And it stays on the list of whoever a column names.
            expect(await idsFor(viewer(M.author)), state).toEqual([id]);
        }
    });

    it('a judge named by a column as well keeps the row past the live stages, by that column', async () => {
        const id = challenge({ turn: 4 });
        Object.assign(caseRow(id), { state: 'concluded', referred_by_id: M.j1 });
        expect(await idsFor(viewer(M.j1))).toEqual([id]);
    });

    it('a judged case stays for a respondent the hearing never got to, as a hearing does', async () => {
        const id = challenge({ turn: 1 });
        expect(await idsFor(viewer(M.author))).toEqual([id]);
        caseRow(id).state = 'concluded';
        expect(await idsFor(viewer(M.author))).toEqual([id]);
    });

    it.each(['withdrawn', 'ended'])('%s at the opening: each member told from the start keeps it, whichever column alone names them', async (state) => {
        const told = CASE_MEMBER_COLUMNS.filter((col) => REACHED_AT_TURN[col] === 1);
        expect(told).toEqual(['accused_id', 'other_party_id', 'referred_by_id', 'putter_id', 'advocate_id']);
        for (const col of told) {
            const id = challenge({ turn: 1, closed: false });
            Object.assign(caseRow(id), { state, accused_id: null, other_party_id: null, referred_by_id: M.senator, putter_id: M.senator, respondent_id: null, ...named(col, STRANGER) });
            expect(await idsFor(viewer(STRANGER)), col).toEqual([id]);
            Object.assign(caseRow(id), { state: 'hearing', ...named(col, col === 'referred_by_id' || col === 'putter_id' ? M.senator : null) });
        }
    });

    it('a case withdrawn before it reached the respondent is absent; the one who brought it and the one it reached keep it', async () => {
        const early = challenge({ turn: 1, closed: false });
        const late = challenge({ turn: 2, closed: false, election: true });
        for (const id of [early, late]) await withdrawCase(ORG, viewer(M.senator), { caseId: id, reason: 'No longer pressed.' }, at);
        expect(await idsFor(viewer(M.author))).toEqual([late]);
        expect((await idsFor(viewer(M.senator))).sort()).toEqual([early, late].sort());
        expect((await mine(viewer(M.senator))).govMyCases.every((r) => r.stage === 'ended')).toBe(true);
    });

    it('the bench leaves with a withdrawn case, so a judge keeps neither', async () => {
        const id = challenge({ turn: 2, closed: false });
        expect(await idsFor(viewer(M.j1))).toEqual([id]);
        await withdrawCase(ORG, viewer(M.senator), { caseId: id, reason: 'No longer pressed.' }, at);
        expect(await idsFor(viewer(M.j1))).toEqual([]);
    });

    it('a member called hears nothing until their turn: an unjudged end before it leaves them nothing', async () => {
        const id = seedCase({ mode: 'court', turn: 2 });
        Object.assign(caseRow(id), { called_id: STRANGER, state: 'withdrawn' });
        expect(await idsFor(viewer(STRANGER))).toEqual([]);
        caseRow(id).turn = REACHED_AT_TURN.called_id;
        expect(await idsFor(viewer(STRANGER))).toEqual([id]);
    });

    it("the turn a case reaches each late member is that member's turn in every plan", () => {
        for (const mode of ['court', 'tribunal'] as const) {
            for (const isAppeal of [false, true]) {
                const kind = isAppeal ? 'contested_conduct' : 'order_or_election';
                expect(turnPlan(mode, kind, false, isAppeal).find((t) => t.holder === 'respondent')?.turn, `${mode} respondent`).toBe(REACHED_AT_TURN.respondent_id);
            }
            for (const kind of ['contested_conduct', 'member_dispute', 'office_removal'] as const) {
                expect(turnPlan(mode, kind, true, false).find((t) => t.holder === 'called')?.turn, `${mode} ${kind} called`).toBe(REACHED_AT_TURN.called_id);
            }
        }
        expect(Object.keys(REACHED_AT_TURN).sort()).toEqual([...CASE_MEMBER_COLUMNS].sort());
    });

    it('Justice switched off keeps what is already there, as the open does', async () => {
        const id = challenge({ closed: false });
        (J.db.tables.government_configs[0] as Row).justice_mode = 'off';
        expect(await idsFor(viewer(M.author))).toEqual([id]);
        expect(await readCaseRecord(ORG, viewer(M.author), id)).not.toBeNull();
    });

    it('a paused case waits on nobody', async () => {
        const id = challenge({ closed: false });
        caseRow(id).paused_at = iso(NOW - DAY);
        const [row] = (await mine(viewer(M.author))).govMyCases;
        expect(row.yourTurn).toBe(false);
        expect(row.yourTurn).toBe((await readCaseRecord(ORG, viewer(M.author), id))?.may.speak);
    });
});

describe('an Advocate who declined is out of the case, on every path', () => {
    function asked(): string {
        const id = seedCase({ mode: 'court', turn: 1 });
        Object.assign(caseRow(id), { hearing_closed: true, advocate_id: STRANGER, advocate_state: 'asked' });
        return id;
    }
    const answers = ['gov:answer_advocacy'];
    const isOpenTo = async (who: number, id: string) => (await readCaseRecord(ORG, viewer(who), id))?.case.id === id;

    it('asked and not yet answered, in: the list and the open', async () => {
        const id = asked();
        expect(await idsFor(viewer(STRANGER))).toEqual([id]);
        expect(await isOpenTo(STRANGER, id)).toBe(true);
    });

    it('accepted, in: the list and the open, past the judgment too', async () => {
        const id = asked();
        await answerAdvocacy(ORG, viewer(STRANGER, answers), { caseId: id, accept: true });
        expect(caseRow(id).advocate_state).toBe('accepted');
        expect(await idsFor(viewer(STRANGER))).toEqual([id]);
        expect(await isOpenTo(STRANGER, id)).toBe(true);
        caseRow(id).state = 'concluded';
        expect(await idsFor(viewer(STRANGER))).toEqual([id]);
        expect(await isOpenTo(STRANGER, id)).toBe(true);
    });

    it('saying no takes them out through the real answer: the closed hearing no longer lists or opens, and their column is still there', async () => {
        const id = asked();
        await answerAdvocacy(ORG, viewer(STRANGER, answers), { caseId: id, accept: false });
        expect([caseRow(id).advocate_id, caseRow(id).advocate_state]).toEqual([STRANGER, 'declined']);
        expect(await idsFor(viewer(STRANGER))).toEqual([]);
        expect(await readCaseRecord(ORG, viewer(STRANGER), id)).toBeNull();
        expect(caseMembers({ row: caseRow(id) as never, bench: [] }).has(STRANGER)).toBe(false);
    });

    it.each(['hearing', 'decided', 'concluded', 'lapsed', 'withdrawn', 'ended'])('declined and the case %s: not listed, and a closed hearing does not open', async (state) => {
        const id = asked();
        Object.assign(caseRow(id), { advocate_state: 'declined', state, turn: 4 });
        expect(await idsFor(viewer(STRANGER)), state).toEqual([]);
        expect(await readCaseRecord(ORG, viewer(STRANGER), id), state).toBeNull();
    });

    it('a gov:view holder who declined reads an open hearing as any holder does, and a closed one not at all', async () => {
        const id = asked();
        Object.assign(caseRow(id), { advocate_state: 'declined', hearing_closed: false });
        expect(await readCaseRecord(ORG, viewer(STRANGER, GOV_VIEW), id)).not.toBeNull();
        expect(await idsFor(viewer(STRANGER, GOV_VIEW))).toEqual([]);
        caseRow(id).hearing_closed = true;
        expect(await readCaseRecord(ORG, viewer(STRANGER, GOV_VIEW), id)).toBeNull();
    });

    it("named again by the bench, the state is asked and they are back; someone else named, they stay out", async () => {
        const id = asked();
        await answerAdvocacy(ORG, viewer(STRANGER, answers), { caseId: id, accept: false });
        const bench = viewer(M.j1, ['gov:view', 'gov:name_advocate']);
        await nameAdvocate(ORG, bench, { caseId: id, memberId: STRANGER });
        expect([caseRow(id).advocate_id, caseRow(id).advocate_state]).toEqual([STRANGER, 'asked']);
        expect(await idsFor(viewer(STRANGER))).toEqual([id]);
        expect(await isOpenTo(STRANGER, id)).toBe(true);
        await answerAdvocacy(ORG, viewer(STRANGER, answers), { caseId: id, accept: false });
        expect(await idsFor(viewer(STRANGER))).toEqual([]);
        await nameAdvocate(ORG, bench, { caseId: id, memberId: M.officer });
        expect(caseRow(id).advocate_id).toBe(M.officer);
        expect(await idsFor(viewer(STRANGER))).toEqual([]);
        expect(await readCaseRecord(ORG, viewer(STRANGER), id)).toBeNull();
        expect(await idsFor(viewer(M.officer))).toEqual([id]);
    });

    it('declined but named by another column as well: in, by that column', async () => {
        const id = asked();
        Object.assign(caseRow(id), { advocate_state: 'declined', called_id: STRANGER, turn: 4 });
        expect(await idsFor(viewer(STRANGER))).toEqual([id]);
        expect(await isOpenTo(STRANGER, id)).toBe(true);
        expect((await mine(viewer(STRANGER))).govMyCases[0].part).toBe('called');
    });

    it('a case that ended unjudged: the Advocate it reached keeps it, one who declined does not, by the same term', async () => {
        const id = asked();
        Object.assign(caseRow(id), { state: 'withdrawn' });
        expect(await idsFor(viewer(STRANGER))).toEqual([id]);
        caseRow(id).advocate_state = 'declined';
        expect(await idsFor(viewer(STRANGER))).toEqual([]);
        // The reach term too: a member called the hearing never got to, who also declined, has neither.
        Object.assign(caseRow(id), { called_id: STRANGER, turn: 1 });
        expect(await idsFor(viewer(STRANGER))).toEqual([]);
    });

    it("the rest of Government agrees: no \"you are involved\", nothing owed", async () => {
        const id = asked();
        expect((await readGovernmentJustice(ORG, viewer(STRANGER))).involvedOpen).toBe(true);
        caseRow(id).advocate_state = 'declined';
        expect((await readGovernmentJustice(ORG, viewer(STRANGER))).involvedOpen).toBe(false);
        expect(await readJusticeOwed(ORG, viewer(STRANGER))).toEqual([]);
    });

    it('the term the tree uses says the state, and only for the Advocate', () => {
        const terms = caseMemberTerms(9);
        expect(terms).toContain('and(advocate_id.eq.9,advocate_state.neq.declined)');
        expect(terms.filter((t) => t.includes('advocate'))).toHaveLength(1);
        expect(terms.filter((t) => !t.includes('advocate')).every((t) => /^[a-z_]+\.eq\.9$/.test(t))).toBe(true);
    });
});

describe("the row names the viewer's part", () => {
    const row = async (who: number) => (await mine(viewer(who))).govMyCases[0];

    it.each([
        ['accused_id', 'accused', 'Accused'], ['other_party_id', 'other_party', 'Other party'], ['respondent_id', 'respondent', 'Respondent'],
        ['advocate_id', 'advocate', 'Advocate'], ['called_id', 'called', 'Called to speak'], ['putter_id', 'putter', 'Putting the case'],
        ['referred_by_id', 'referrer', 'Referred by you'],
    ])('%s alone reads %s', async (col, part, words) => {
        const id = challenge({ turn: 4 });
        Object.assign(caseRow(id), { accused_id: null, other_party_id: null, referred_by_id: M.senator, putter_id: M.senator, respondent_id: null, ...named(col, STRANGER) });
        expect((await row(STRANGER)).part).toBe(part);
        expect(CASE_PART_WORDS[part as keyof typeof CASE_PART_WORDS]).toBe(words);
    });

    it('a live seat reads Bench, and a case against someone never does', async () => {
        const id = challenge({ turn: 4 });
        expect((await row(M.j1)).part).toBe('bench');
        expect(CASE_PART_WORDS.bench).toBe('Bench');
        expect((await row(M.author)).part).toBe('respondent');
        expect(casePartOf({ row: caseRow(id) as never, bench: [M.j1] }, STRANGER)).toBeNull();
    });

    it('holding several parts, what the case is about comes first', async () => {
        const id = seedCase({ mode: 'court', turn: 4 });
        const read = (over: Row, bench: number[] = []) => casePartOf({ row: { ...caseRow(id), ...over } as never, bench }, STRANGER);
        expect(read({ accused_id: STRANGER, referred_by_id: STRANGER, putter_id: STRANGER })).toBe('accused');
        expect(read({ accused_id: STRANGER, respondent_id: STRANGER })).toBe('accused');
        expect(read({ respondent_id: STRANGER, called_id: STRANGER })).toBe('respondent');
        expect(read({ respondent_id: STRANGER, other_party_id: STRANGER })).toBe('respondent');
        expect(read({ other_party_id: STRANGER, putter_id: STRANGER })).toBe('other_party');
        expect(read({ other_party_id: STRANGER, advocate_id: STRANGER, advocate_state: 'accepted' })).toBe('other_party');
        expect(read({ advocate_id: STRANGER, advocate_state: 'accepted', called_id: STRANGER })).toBe('advocate');
        expect(read({ called_id: STRANGER }, [STRANGER])).toBe('called');
        expect(read({ putter_id: STRANGER, referred_by_id: STRANGER }, [STRANGER])).toBe('bench');
        expect(read({ putter_id: STRANGER, referred_by_id: STRANGER })).toBe('putter');
        expect(read({ referred_by_id: STRANGER })).toBe('referrer');
    });

    it('an Advocate who declined is not named as one: their other column reads, or none', async () => {
        const id = seedCase({ mode: 'court', turn: 4 });
        const read = (over: Row) => casePartOf({ row: { ...caseRow(id), advocate_id: STRANGER, advocate_state: 'declined', ...over } as never, bench: [] }, STRANGER);
        expect(read({})).toBeNull();
        expect(read({ called_id: STRANGER })).toBe('called');
        expect(read({ advocate_state: 'asked' })).toBe('advocate');
    });

    it('a page whose part is not one of ours does not land', () => {
        const good = { id: '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293', ref: '2026-06', kind: 'member_dispute', subject: null, stage: 'hearing', yourTurn: false, part: 'bench', openedAt: '2026-11-03T12:00:00.000000+00:00' };
        const land = (r: Row) => landMyCasesPage({ govMyCases: [r], govMyCasesNext: null, govMyCasesMeta: { cap: 25, returned: 1, saturated: false, oldestIncludedAt: null } });
        expect(land(good)?.rows).toHaveLength(1);
        expect(land({ ...good, part: 'judge' })).toBeNull();
        expect(land({ ...good, part: undefined })).toBeNull();
    });
});

describe('a case where it is your turn comes first', () => {
    const accused = (openedDaysAgo: number, turn: number) => {
        const id = seedCase({ mode: 'court', turn });
        caseRow(id).opened_at = iso(NOW - openedDaysAgo * DAY);
        return id;
    };

    it('an older case waiting on them sits above newer ones, the rest as they were', async () => {
        const newest = accused(1, 1);
        const mine2 = accused(2, 2);
        const middle = accused(3, 1);
        const turn = accused(4, 2);
        const oldest = accused(5, 1);
        const page = await mine(viewer(M.accused));
        expect(page.govMyCases.map((r) => r.id)).toEqual([mine2, turn, newest, middle, oldest]);
        expect(page.govMyCases.map((r) => r.yourTurn)).toEqual([true, true, false, false, false]);
    });

    it("the meta's oldest stays the page's oldest whichever row comes first, and a read with no turn keeps its order", async () => {
        const turnOldest = accused(9, 2);
        const newer = accused(1, 1);
        const page = await mine(viewer(M.accused));
        expect(page.govMyCases.map((r) => r.id)).toEqual([turnOldest, newer]);
        expect(page.govMyCasesMeta.oldestIncludedAt).toBe(iso(NOW - 9 * DAY));
        caseRow(turnOldest).turn = 1;
        expect((await mine(viewer(M.accused))).govMyCases.map((r) => r.id)).toEqual([newer, turnOldest]);
    });

    it('the cursor walks the keyset, not what is shown: past a page whose oldest row is their turn, every case once', async () => {
        const ids: string[] = [];
        for (let i = 0; i < MY_CASES_PAGE + 3; i++) ids.push(accused(i + 1, i === MY_CASES_PAGE - 1 ? 2 : 1));
        const one = await mine(viewer(M.accused));
        expect(one.govMyCases[0].id).toBe(ids[MY_CASES_PAGE - 1]);
        expect(decodeJusticeCursor(one.govMyCasesNext)).toEqual({ at: caseRow(ids[MY_CASES_PAGE - 1]).opened_at, id: ids[MY_CASES_PAGE - 1].toLowerCase() });
        const two = await mine(viewer(M.accused), one.govMyCasesNext);
        expect([...one.govMyCases, ...two.govMyCases].map((r) => r.id).sort()).toEqual([...ids].sort());
        expect(two.govMyCases.map((r) => r.id)).toEqual(ids.slice(MY_CASES_PAGE));
    });
});

describe('the row carries nothing the open does not give this viewer', () => {
    const ROW_KEYS = ['id', 'kind', 'openedAt', 'part', 'ref', 'stage', 'subject', 'yourTurn'];

    it.each([
        ['a closed hearing, the respondent, their turn', () => challenge({ closed: true }), M.author, 'respondent'],
        ['a closed hearing, who brought it', () => challenge({ closed: true }), M.senator, 'putter'],
        ['a closed hearing, the judge at the bench turn', () => challenge({ closed: true, turn: 4 }), M.j1, 'bench'],
        ['an open election challenge, its caller', () => challenge({ closed: false, election: true }), M.author, 'respondent'],
        ['a dispute, the accused', () => seedCase({ mode: 'court', turn: 2 }), M.accused, 'accused'],
    ])('%s: the field set is the same and each field equals the record', async (_what, make, who, part) => {
        const id = make();
        const [row] = (await mine(viewer(who))).govMyCases;
        const record = await readCaseRecord(ORG, viewer(who), id);
        expect(Object.keys(row).sort()).toEqual(ROW_KEYS);
        expect(row).toEqual({
            id: record?.case.id, ref: record?.case.ref, kind: record?.case.kind, subject: record?.case.subject, stage: record?.case.stage,
            yourTurn: record?.may.speak, openedAt: record?.case.openedAt, part,
        });
    });

    it('no name, no allegation and no member id anywhere on the wire', async () => {
        const id = challenge({ closed: true });
        J.db.tables.users.push({ id: 77, organization_id: ORG, role_id: 2, name: 'Sealed Witness', display_name: 'Sealed Witness', deleted_at: null, departed_at: null });
        caseRow(id).called_id = 77;
        const page = await mine(viewer(M.author));
        expect(page.govMyCases[0].part).toBe('respondent');
        // Their own part is the one word of this kind on the wire: it names no one else.
        const wire = JSON.stringify(page, (k, v) => (k === 'part' ? undefined : v));
        expect(wire).not.toContain('sealed allegation words');
        expect(wire).not.toContain('Sealed Witness');
        expect(wire).not.toMatch(/accused|otherParty|bench|referred|putter|advocate|called|respondent/i);
        // By value, not by substring: the row's random uuid and its timestamp can hold the digits of an id.
        const leaves: unknown[] = [];
        JSON.parse(wire, (_k, v) => { if (v === null || typeof v !== 'object') leaves.push(v); return v; });
        expect(leaves.length).toBeGreaterThan(3);
        for (const memberId of [M.author, 77]) {
            expect(leaves).not.toContain(memberId);
            expect(leaves).not.toContain(String(memberId));
        }
    });

    it('reads only named columns, and never the allegation', async () => {
        challenge();
        const select = J.db.calls.length;
        await mine(viewer(M.author));
        const read = J.db.calls.slice(select).find((c) => c.table === 'government_cases');
        expect(read?.columns).not.toContain('*');
        expect(read?.columns).not.toContain('allegation');
        expect(read?.columns).toContain('respondent_id');
    });

    it('another member\'s draft order is never named on a row (the subject\'s one rule)', async () => {
        const id = challenge({ closed: false });
        const order = J.db.tables.government_orders.find((o) => o.id === ORDER) as Row;
        Object.assign(order, { status: 'draft', issuer_user_id: M.author, title: 'A draft' });
        caseRow(id).referred_by_id = STRANGER;
        expect((await mine(viewer(M.author))).govMyCases[0].subject).toMatchObject({ kind: 'order', title: 'A draft' });
        expect((await mine(viewer(STRANGER))).govMyCases[0].subject).toBeNull();
    });
});

describe('capped and paged', () => {
    /** Cases of one accused, each opened a minute apart, the last of page 1 and the first of page 2 sharing an instant to the microsecond. */
    function many(n: number): string[] {
        const out: string[] = [];
        for (let i = 0; i < n; i++) {
            const id = seedCase({ mode: 'court', turn: 2 });
            const edge = i === MY_CASES_PAGE - 1 || i === MY_CASES_PAGE;
            caseRow(id).opened_at = edge ? iso(NOW - (MY_CASES_PAGE - 1) * 60_000).replace('Z', '123+00:00') : iso(NOW - i * 60_000);
            out.push(id);
        }
        return out;
    }

    it('a page holds 25; the cursor walks past the cap, every case once, newest first, a tie across the page\'s edge included', async () => {
        const made = many(MY_CASES_PAGE + 5);
        const first = await mine(viewer(M.accused));
        expect(first.govMyCases).toHaveLength(MY_CASES_PAGE);
        expect(first.govMyCasesNext).not.toBeNull();
        expect(pickListMeta(first.govMyCasesMeta)).toMatchObject({ cap: MY_CASES_PAGE, returned: MY_CASES_PAGE, saturated: true });
        expect(isKnownComplete(first.govMyCasesMeta)).toBe(false);
        expect(first.govMyCasesMeta.oldestIncludedAt).toBe(first.govMyCases[MY_CASES_PAGE - 1].openedAt);

        const second = await mine(viewer(M.accused), first.govMyCasesNext);
        expect(second.govMyCases).toHaveLength(5);
        expect(second.govMyCasesNext).toBeNull();
        expect(isKnownComplete(second.govMyCasesMeta)).toBe(true);

        const seen = [...first.govMyCases, ...second.govMyCases];
        expect(seen.map((r) => r.id).sort()).toEqual([...made].sort());
        const times = seen.map((r) => Date.parse(r.openedAt));
        expect(times).toEqual([...times].sort((a, b) => b - a));
    });

    it('exactly a full page has no next, and asks the database for one more than it shows', async () => {
        many(MY_CASES_PAGE);
        const before = J.db.calls.length;
        const page = await mine(viewer(M.accused));
        expect(page.govMyCases).toHaveLength(MY_CASES_PAGE);
        expect(page.govMyCasesNext).toBeNull();
        expect(J.db.calls.slice(before).find((c) => c.table === 'government_cases')?.limit).toBe(MY_CASES_PAGE + 1);
    });

    it('the cursor is the instant verbatim, microseconds kept', async () => {
        many(MY_CASES_PAGE + 1);
        const { govMyCases, govMyCasesNext } = await mine(viewer(M.accused));
        const cursor = decodeJusticeCursor(govMyCasesNext);
        expect(cursor).toMatchObject({ at: govMyCases[MY_CASES_PAGE - 1].openedAt, id: govMyCases[MY_CASES_PAGE - 1].id });
    });

    it('a cursor not of ours is refused, not read as page 1', async () => {
        await expect(mine(viewer(M.accused), 'not-a-cursor')).rejects.toThrow(/cursor/);
    });
});

describe('a read that fails says so', () => {
    it.each(['government_cases', 'government_case_bench', 'users'])('%s failing throws: never an empty for could-not-tell', async (table) => {
        challenge();
        J.db.fail = (call) => (call.table === table ? { code: 'XX000', message: 'boom' } : null);
        await expect(mine(viewer(M.author))).rejects.toThrow();
    });

    it("what the case is about failing fails the read, as the case's own read does", async () => {
        challenge();
        J.db.fail = (call) => (call.table === 'government_orders' ? { code: 'XX000', message: 'boom' } : null);
        await expect(mine(viewer(M.author))).rejects.toThrow();
    });

    it('the tripwire: a row the rule does not admit is never shown, the read throws', async () => {
        const id = challenge();
        const before = J.db.client.from;
        J.db.client.from = (t: string) => {
            const q = before(t) as { or: (s: string) => unknown };
            if (t === 'government_cases') q.or = () => q; // a read whose tree said nothing
            return q;
        };
        caseRow(id).referred_by_id = M.senator;
        await expect(mine(viewer(STRANGER))).rejects.toThrow(/not in/);
    });
});
