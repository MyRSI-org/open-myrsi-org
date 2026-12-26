import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A challenge or a removal says WHAT it is about
// =============================================================================
// The record and the Cases row of an order or election challenge, or a removal, carry the subject: the order (its number and
// title), the election (its title) or the office the removal would end. It is read back only for cases the reader already let
// through; another member's draft order is never named (the orders reader's ONE rule); a failed read throws, never a case
// drawn without its subject; the other kinds carry none.

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/judgmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/judgmentWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/judgmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async (o) => (await import('./fixtures/judgmentWorld')).mockAbsences(await o()));
vi.mock('../lib/db/hrCases', async (o) => (await import('./fixtures/judgmentWorld')).mockHrCases(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/judgmentWorld')).mockStructure(await o()));
vi.mock('../lib/db/transfers', async (o) => (await import('./fixtures/judgmentWorld')).mockTransfers(await o()));
vi.mock('../lib/audit', async (o) => (await import('./fixtures/judgmentWorld')).mockAudit(await o()));

const { J, ORG, M, ORDER, ELECTION, resetJudgmentWorld, seedCase, caseRow } = await import('./fixtures/judgmentWorld');
const { DRAFT_ORDER, REMOVAL_SEAT } = await import('./fixtures/justiceDb');
const { readCaseRecord } = await import('../lib/db/government/reads/justice/caseRecord');
const { readCasesPage } = await import('../lib/db/government/reads/justice/lists');

type Row = Record<string, unknown>;
const reader = (id: number = M.senator) => ({ id, permissions: ['gov:view'] });
const Q = { limit: 25, after: null, q: null, stage: null, kind: null } as const;
const COUNTS = { hearing: 1, decided: 0, concluded: 0, lapsed: 0, ended: 0 };
const failOn = (table: string) => { J.db.fail = (call) => (call.table === table ? { code: 'XX000', message: 'boom' } : null); };

/** 030's answer for one seeded case (the SQL is proved elsewhere; here it only chooses the page). */
function answerPage(caseId: string): void {
    const c = caseRow(caseId);
    const before = J.db.rpc;
    J.db.rpc = async (fn: string, args: Row) => (fn === 'gov_case_list_page'
        ? {
            data: {
                rows: [{
                    id: caseId, refYear: 2026, refSeq: 9, kind: c.kind, mode: 'court', stage: 'hearing', state: 'hearing',
                    accusedId: c.accused_id ?? null, otherPartyId: null, closed: false, involved: false,
                    openedAt: '2026-10-12T12:00:00.123456+00:00', stageSince: null, paused: false, bench: [M.j1],
                }],
                next: null,
                counts: COUNTS,
            },
            error: null,
        }
        : before(fn, args));
}

beforeEach(() => {
    resetJudgmentWorld();
    Object.assign(J.db.tables.government_orders.find((o) => o.id === ORDER) as Row, { number: 'SO-4', title: 'Two hulls on salvage' });
    Object.assign(J.db.tables.government_orders.find((o) => o.id === DRAFT_ORDER) as Row, { number: null, title: 'A draft in progress' });
    Object.assign(J.db.tables.government_elections.find((e) => e.id === ELECTION) as Row, { title: 'Spring council' });
});

const challenge = (target: Row) => seedCase({ mode: 'court', kind: 'order_or_election', basis: 'seat', ...target, accusedId: null, otherPartyId: null, referredById: M.senator, turn: 2, bench: [M.j1] });

describe('the case record names its subject', () => {
    it('an order challenge: the order, by its number and title', async () => {
        const id = challenge({ orderId: ORDER });
        expect((await readCaseRecord(ORG, reader(), id))?.case.subject).toEqual({ kind: 'order', id: ORDER, number: 'SO-4', title: 'Two hulls on salvage' });
    });

    it('an election challenge: the election, by its title', async () => {
        const id = challenge({ electionId: ELECTION });
        expect((await readCaseRecord(ORG, reader(), id))?.case.subject).toEqual({ kind: 'election', id: ELECTION, title: 'Spring council' });
    });

    it('a removal: the office the seat is in', async () => {
        const id = seedCase({ mode: 'court', kind: 'office_removal', basis: 'seat', holderId: REMOVAL_SEAT, accusedId: M.filer, otherPartyId: null, referredById: M.senator, bench: [M.j1] });
        expect((await readCaseRecord(ORG, reader(), id))?.case.subject).toEqual({ kind: 'office', office: { id: 3, name: 'Herald', abolished: false } });
    });

    it("another member's draft order is never named; the other kinds carry none", async () => {
        const draft = challenge({ orderId: DRAFT_ORDER });
        expect((await readCaseRecord(ORG, reader(), draft))?.case.subject).toBeNull();
        expect(JSON.stringify(await readCaseRecord(ORG, reader(), draft))).not.toContain('A draft in progress');
        const dispute = seedCase({ mode: 'court', bench: [M.j1] });
        expect((await readCaseRecord(ORG, reader(), dispute))?.case.subject).toBeNull();
    });

    it('a subject that could not be read fails the record (strict), never a record without it', async () => {
        const id = challenge({ electionId: ELECTION });
        failOn('government_elections');
        await expect(readCaseRecord(ORG, reader(), id)).rejects.toThrow();
    });
});

describe('a Cases row names its subject', () => {
    it("an order challenge's row carries the order; a failed read fails the page", async () => {
        const id = challenge({ orderId: ORDER });
        answerPage(id);
        const page = await readCasesPage(ORG, reader(), { ...Q });
        expect(page.govCases[0].subject).toEqual({ kind: 'order', id: ORDER, number: 'SO-4', title: 'Two hulls on salvage' });
        failOn('government_orders');
        await expect(readCasesPage(ORG, reader(), { ...Q })).rejects.toThrow();
    });

    it("a removal's row carries the office; a member dispute's row carries none", async () => {
        const removal = seedCase({ mode: 'court', kind: 'office_removal', basis: 'seat', holderId: REMOVAL_SEAT, accusedId: M.filer, otherPartyId: null, referredById: M.senator, bench: [M.j1] });
        answerPage(removal);
        expect((await readCasesPage(ORG, reader(), { ...Q })).govCases[0].subject).toEqual({ kind: 'office', office: { id: 3, name: 'Herald', abolished: false } });
        resetJudgmentWorld();
        const dispute = seedCase({ mode: 'court', bench: [M.j1] });
        answerPage(dispute);
        expect((await readCasesPage(ORG, reader(), { ...Q })).govCases[0].subject).toBeNull();
    });
});
