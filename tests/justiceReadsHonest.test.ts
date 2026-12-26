import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Justice's reads are honest
// =============================================================================
// Strict: a read that fails throws (the subset's 500) or answers its block unavailable, never [] or 0; a list's meta is
// listMetaOf's on the rows it shows, its counts and cursor exactly what 030 answered; a deleted member reads "Former member
// N"; a bundle key it could not read is null, never false; the sixth seat power reads on the office and the structure; the
// Overview's figure is null while Justice is off.

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/judgmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/judgmentWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/judgmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async (o) => (await import('./fixtures/judgmentWorld')).mockAbsences(await o()));
vi.mock('../lib/db/hrCases', async (o) => (await import('./fixtures/judgmentWorld')).mockHrCases(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/judgmentWorld')).mockStructure(await o()));
vi.mock('../lib/db/transfers', async (o) => (await import('./fixtures/judgmentWorld')).mockTransfers(await o()));
vi.mock('../lib/audit', async (o) => (await import('./fixtures/judgmentWorld')).mockAudit(await o()));

const { J, ORG, NOW, M, OFFICE, BODY, ORDER, ELECTION, resetJudgmentWorld, seedCase, caseRow } = await import('./fixtures/judgmentWorld');
const { readCasesPage, readJudgmentsPage } = await import('../lib/db/government/reads/justice/lists');
const { readCaseRecord } = await import('../lib/db/government/reads/justice/caseRecord');
const { readJusticeSetup } = await import('../lib/db/government/reads/justice/setup');
const { readGovernmentJustice, readJusticeOwed } = await import('../lib/db/government/reads/justice/viewer');
const { readConductLinks } = await import('../lib/db/government/reads/justice/conductLinks');
const { readGovOverview } = await import('../lib/db/government/reads/overview');
const { readGovCitizen } = await import('../lib/db/government/reads/citizen');
const { readOfficeRecord } = await import('../lib/db/government/reads/office');
const { decodeJusticeCursor } = await import('../lib/justiceReads');

type Row = Record<string, unknown>;
const viewer = (id: number, permissions: string[] = ['gov:view']) => ({ id, permissions });
const Q = { limit: 25, after: null, q: null, stage: null, kind: null } as const;
const JQ = { limit: 25, after: null, q: null, finding: null, kind: null } as const;
const COUNTS = { hearing: 2, decided: 1, concluded: 0, lapsed: 0, ended: 3 };
const AT1 = '2026-10-12T12:00:00.123456+00:00';
const AT2 = '2026-10-11T08:30:00.000001+00:00';
const row = (o: Row = {}): Row => ({
    id: 'cccccccc-0000-4000-8000-000000000001', refYear: 2026, refSeq: 4, kind: 'member_dispute', mode: 'court', stage: 'hearing', state: 'hearing',
    accusedId: M.accused, otherPartyId: M.filer, closed: false, involved: false, openedAt: AT1, stageSince: AT1, paused: false, bench: [M.j1], ...o,
});

function rpc(answer: Row | null, error: Row | null = null): void {
    const before = J.db.rpc;
    J.db.rpc = async (fn: string, args: Row) => (fn === 'gov_case_list_page' || fn === 'gov_judgment_list_page'
        ? { data: answer, error: error as never } : before(fn, args));
}
const failOn = (table: string) => { J.db.fail = (call) => (call.table === table ? { code: 'XX000', message: 'boom' } : null); };

beforeEach(() => resetJudgmentWorld());

describe('the lists land what 030 answered, and nothing it did not', () => {
    it("a page: its rows hydrated, its meta listMetaOf's on those rows, its counts and its cursor (the instant verbatim)", async () => {
        (J.db.tables.users.find((u) => u.id === M.accused) as Row).name = 'Ana';
        rpc({ rows: [row(), row({ id: 'cccccccc-0000-4000-8000-000000000002', refSeq: 123, openedAt: AT2 })], next: { at: AT2, id: 'cccccccc-0000-4000-8000-000000000002' }, counts: COUNTS });
        const p = await readCasesPage(ORG, viewer(M.senator), { ...Q });
        expect(p.govCases.map((r) => r.ref)).toEqual(['2026-04', '2026-123']);
        expect(p.govCases[0].accused?.name).toBe('Ana');
        expect(p.govCases[0].bench.map((b) => b.id)).toEqual([M.j1]);
        expect(p.govCasesMeta).toEqual({ cap: 25, returned: 2, saturated: false, oldestIncludedAt: AT2 });
        expect(p.govCasesCounts).toEqual(COUNTS);
        expect(decodeJusticeCursor(p.govCasesNext)).toEqual({ at: AT2, id: 'cccccccc-0000-4000-8000-000000000002' });
    });

    it('a failed call is a throw, never an empty page', async () => {
        rpc(null, { code: '42883', message: 'function does not exist' });
        await expect(readCasesPage(ORG, viewer(M.senator), { ...Q })).rejects.toThrow();
        await expect(readJudgmentsPage(ORG, viewer(M.senator), { ...JQ })).rejects.toThrow();
    });

    it.each([
        ['rows that are not a list', { rows: null, next: null, counts: COUNTS }],
        ['more rows than a page', { rows: Array.from({ length: 26 }, (_, i) => row({ id: `cccccccc-0000-4000-8000-${String(i).padStart(12, '0')}` })), next: null, counts: COUNTS }],
        ['a stage count missing', { rows: [], next: null, counts: { hearing: 1 } }],
        ['a count that is not a whole number', { rows: [], next: null, counts: { ...COUNTS, ended: 1.5 } }],
        ['a count of something else', { rows: [], next: null, counts: { ...COUNTS, withheld: 4 } }],
        ['a cursor that is not one', { rows: [row()], next: { at: 'yesterday', id: 'x' }, counts: COUNTS }],
        ['a row of an unknown kind', { rows: [row({ kind: 'brawl' })], next: null, counts: COUNTS }],
    ])('%s is a throw', async (_what, answer) => {
        rpc(answer as Row);
        await expect(readCasesPage(ORG, viewer(M.senator), { ...Q })).rejects.toThrow();
    });

    it('the Judgments page lands its finding counts and its rows', async () => {
        rpc({
            rows: [{ id: 'dddddddd-0000-4000-8000-000000000001', caseId: 'cccccccc-0000-4000-8000-000000000001', refYear: 2026, refSeq: 4, kind: 'member_dispute', mode: 'court',
                finding: 'lapsed', appealOutcome: null, isAppeal: false, replaced: false, accusedId: M.accused, otherPartyId: null, closed: false, involved: false, enteredAt: AT1 }],
            next: null, counts: { not_proven: 0, proven: 2, proven_no_sanction: 0, lapsed: 1 },
        });
        const p = await readJudgmentsPage(ORG, viewer(M.senator), { ...JQ });
        expect(p.govJudgments[0]).toMatchObject({ ref: '2026-04', finding: 'lapsed', replaced: false, otherParty: null });
        expect(p.govJudgmentsCounts).toEqual({ not_proven: 0, proven: 2, proven_no_sanction: 0, lapsed: 1 });
        expect(p.govJudgmentsMeta).toEqual({ cap: 25, returned: 1, saturated: false, oldestIncludedAt: AT1 });
        expect(p.govJudgmentsNext).toBeNull();
    });
});

describe('the records are strict', () => {
    it('a case whose statements could not be read is a throw, never a record without them', async () => {
        const id = seedCase({ mode: 'court', bench: [M.j1] });
        failOn('government_case_statements');
        await expect(readCaseRecord(ORG, viewer(M.senator), id)).rejects.toThrow();
    });

    it('a deleted member reads as their former-member label', async () => {
        const id = seedCase({ mode: 'court', bench: [M.j1] });
        Object.assign(J.db.tables.users.find((u) => u.id === M.accused) as Row, { name: 'Former member 7', deleted_at: '2026-10-15T00:00:00.000Z' });
        const r = await readCaseRecord(ORG, viewer(M.senator), id);
        expect(r?.case.accused?.name).toBe('Former member 7');
    });

    it('the record says whose turn it is in words, and what this viewer may do', async () => {
        const id = seedCase({ mode: 'court', bench: [M.j1], turn: 2 });
        const accused = await readCaseRecord(ORG, viewer(M.accused, []), id);
        expect(accused?.turn?.awaiting).toBe("the member's answer");
        expect(accused?.may).toMatchObject({ speak: true, setHearingClosed: true, withdraw: false, enterJudgment: false });
        const judgeView = await readCaseRecord(ORG, viewer(M.j1), id);
        expect(judgeView?.may).toMatchObject({ speak: false, enterJudgment: false });
        caseRow(id).turn = 4;
        expect((await readCaseRecord(ORG, viewer(M.j1), id))?.may.enterJudgment).toBe(true);
    });
});

describe('per viewer, elsewhere', () => {
    it("the bundle's keys: involved and mayRefer from what was read; null when it could not be read, never false", async () => {
        seedCase({ mode: 'court', bench: [M.j1] });
        expect(await readGovernmentJustice(ORG, viewer(M.accused, []))).toEqual({ involvedOpen: true, mayRefer: true });
        expect(await readGovernmentJustice(ORG, viewer(M.senator))).toEqual({ involvedOpen: false, mayRefer: true });
        J.db.tables.government_configs[0].justice_mode = 'off';
        expect((await readGovernmentJustice(ORG, viewer(M.senator))).mayRefer).toBe(false);
        failOn('government_configs');
        expect((await readGovernmentJustice(ORG, viewer(M.senator))).mayRefer).toBeNull();
        failOn('government_cases');
        expect((await readGovernmentJustice(ORG, viewer(M.senator))).involvedOpen).toBeNull();
    });

    it("Needs me: the member's answer, the bench's judgment, a panel draft to sign; the citizen block unavailable on a failed read", async () => {
        const court = seedCase({ mode: 'court', bench: [M.j1], turn: 2 });
        const due = seedCase({ mode: 'court', bench: [M.j1] });
        expect((await readJusticeOwed(ORG, viewer(M.accused, []))).map((o) => [o.kind, o.caseId])).toEqual(expect.arrayContaining([['answer', court]]));
        expect((await readJusticeOwed(ORG, viewer(M.j1))).map((o) => [o.kind, o.caseId])).toEqual([['judgment', due]]);
        const panel = seedCase({ mode: 'tribunal', bench: [M.j2, M.j3, M.j4] });
        J.db.tables.government_judgments.push({ id: 'dddddddd-0000-4000-8000-000000000003', organization_id: ORG, case_id: panel, state: 'draft', version: 2, finding: 'proven', body: BODY });
        J.db.tables.government_judgment_signatures.push({ id: 's1', organization_id: ORG, judgment_id: 'dddddddd-0000-4000-8000-000000000003', member_id: M.j2, version: 2, kind: 'sign', office_label: 'Judge' });
        expect((await readJusticeOwed(ORG, viewer(M.j3))).map((o) => o.kind)).toEqual(['sign']);
        expect(await readJusticeOwed(ORG, viewer(M.j2))).toEqual([]);
        failOn('government_case_bench');
        expect((await readGovCitizen(ORG, viewer(M.j1))).justice).toEqual({ state: 'unavailable' });
    });

    // The respondent of a challenge is the order's issuer or the election's creator (M.author made both), the case's own
    // column.
    it.each([
        ['an order', { orderId: ORDER }],
        ['an election', { electionId: ELECTION }],
    ])("a challenge to %s: its maker's turn is in Needs me and they are in an open case; their lines unavailable on a failed read", async (_what, target) => {
        const challenge = seedCase({ mode: 'court', kind: 'order_or_election', basis: 'seat', ...target, accusedId: null, otherPartyId: null, referredById: M.senator, turn: 2, bench: [M.j1] });
        expect((await readJusticeOwed(ORG, viewer(M.author))).map((o) => [o.kind, o.caseId])).toEqual([['turn', challenge]]);
        expect((await readGovernmentJustice(ORG, viewer(M.author))).involvedOpen).toBe(true);
        expect(await readJusticeOwed(ORG, viewer(M.officer))).toEqual([]);
        expect((await readGovernmentJustice(ORG, viewer(M.officer))).involvedOpen).toBe(false);
        failOn('government_cases');
        await expect(readJusticeOwed(ORG, viewer(M.author))).rejects.toThrow();
        expect((await readGovernmentJustice(ORG, viewer(M.author))).involvedOpen).toBeNull();
    });

    it("the Overview's figure is unavailable when 030 could not be asked; its court rows when a read failed", async () => {
        rpc(null, { code: 'XX000', message: 'boom' });
        const o = await readGovOverview(ORG, viewer(M.senator, ['gov:view', 'gov:admin']));
        expect(o.floor.cases).toEqual({ state: 'unavailable' });
        failOn('sanction_actions');
        expect((await readGovOverview(ORG, viewer(M.senator, ['gov:view', 'gov:admin']))).justice).toEqual({ state: 'unavailable' });
    });

    it('a conduct link that could not be read is a throw (the record then says so), never an entry with no link', async () => {
        failOn('conduct_records');
        await expect(readConductLinks(ORG, M.accused, [7], viewer(M.senator))).rejects.toThrow();
    });
});

describe('the sixth seat power and the setup page', () => {
    it('an office that can judge says so on its record and in the structure', async () => {
        const office = await readOfficeRecord(ORG, viewer(M.senator), OFFICE.judging);
        expect(office?.carries.powers.judge).toBe(true);
        expect((await readOfficeRecord(ORG, viewer(M.senator), OFFICE.senate))?.carries.powers.judge).toBe(false);
        const o = await readGovOverview(ORG, viewer(M.senator));
        const offices = o.structure.state === 'ok' ? [...o.structure.data.branches.flatMap((b) => b.offices), ...o.structure.data.unbranched] : [];
        expect(offices.find((x) => x.id === OFFICE.judging)?.powers?.judge).toBe(true);
    });

    it('the setup page: the mode, the judging offices with their seats, the judges who can sit, the open cases as 030 counts them', async () => {
        rpc({ rows: [], next: null, counts: { ...COUNTS, hearing: 4 } });
        const s = await readJusticeSetup(ORG, viewer(M.senator, ['gov:view', 'gov:admin']), new Date(NOW));
        expect(s).toMatchObject({ mode: 'tribunal', hearsRemoval: false, saved: true, judges: { state: 'ok', data: 5 }, openCases: { state: 'ok', data: 4 } });
        expect(s.offices).toEqual({ state: 'ok', data: [{ id: OFFICE.judging, name: 'Tribunal member', abolished: false, seats: 5, holders: 5 }] });
        failOn('government_configs');
        await expect(readJusticeSetup(ORG, viewer(M.senator, ['gov:view', 'gov:admin']))).rejects.toThrow();
    });
});

