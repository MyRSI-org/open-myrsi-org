import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The draw on the case record: the eligible COUNT and the drawn names only
// =============================================================================
// The eligible ids are an audit record. The pool less them would tell the accused which judge was set aside, and in a small
// org that names the complainant People Ops withheld. So the record a party, a judge or a plain gov:view reader gets says
// "drawn at random from N" and names only who was drawn; the eligible names (and how many were set aside) reach only a
// gov:admin who is no party, referrer, putter, Advocate, member called or judge on the case, nor a challenge's respondent.

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/judgmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/judgmentWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/judgmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async (o) => (await import('./fixtures/judgmentWorld')).mockAbsences(await o()));
vi.mock('../lib/db/hrCases', async (o) => (await import('./fixtures/judgmentWorld')).mockHrCases(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/judgmentWorld')).mockStructure(await o()));
vi.mock('../lib/db/transfers', async (o) => (await import('./fixtures/judgmentWorld')).mockTransfers(await o()));
vi.mock('../lib/audit', async (o) => (await import('./fixtures/judgmentWorld')).mockAudit(await o()));

const { J, ORG, M, ORDER, ELECTION, resetJudgmentWorld, seedCase, caseRow } = await import('./fixtures/judgmentWorld');
const { readCaseRecord } = await import('../lib/db/government/reads/justice/caseRecord');

type Row = Record<string, unknown>;
const viewer = (id: number, permissions: string[] = ['gov:view']) => ({ id, permissions });
/** The judges who could sit and were not drawn: their names must never reach a reader below. */
const UNDRAWN = [M.j2, M.j3, M.j4, M.j5];
const nameOf = (id: number) => `Judge-name-${id}`;

let caseId: string;
beforeEach(() => {
    resetJudgmentWorld();
    for (const u of J.db.tables.users) u.name = nameOf(u.id as number);
    caseId = seedCase({ mode: 'court', bench: [M.j1] });
    // The opening draw: five could sit, two were set aside, j1 was drawn.
    Object.assign(J.db.tables.government_case_draws.find((d) => d.case_id === caseId) as Row, {
        eligible: [M.j1, M.j2, M.j3, M.j4, M.j5], drawn: [M.j1], recused_count: 2, drawn_at: '2026-10-12T12:00:00.000Z',
    });
    Object.assign(caseRow(caseId), { advocate_id: M.author, advocate_state: 'accepted', called_id: M.titled });
});

/** Every way an undrawn judge could leak: their id as a number anywhere, or their name. */
function leaks(record: unknown): string[] {
    const text = JSON.stringify(record);
    const out: string[] = [];
    for (const id of UNDRAWN) {
        if (text.includes(nameOf(id))) out.push(`name ${id}`);
        if (new RegExp(`[\\[,:]${id}[\\],}]`).test(text)) out.push(`id ${id}`);
    }
    return out;
}

describe('a party, a judge and a plain reader', () => {
    it.each([
        ['the accused', M.accused], ['the other party and referrer', M.filer], ['the advocate', M.author], ['the member called', M.titled],
        ['the judge', M.j1], ['a gov:view reader outside the case', M.senator],
    ])('%s: the eligible count and the drawn name only', async (_who, id) => {
        const r = await readCaseRecord(ORG, viewer(id), caseId);
        expect(r).not.toBeNull();
        expect(r?.draws).toEqual([{ drawNo: 1, reason: 'opening', eligibleCount: 5, drawn: [{ id: M.j1, name: nameOf(M.j1), avatarUrl: null }], drawnAt: '2026-10-12T12:00:00.000Z' }]);
        expect(r).not.toHaveProperty('drawAudit');
        expect(leaks(r)).toEqual([]);
        expect(JSON.stringify(r)).not.toMatch(/recused/i);
    });
});

describe('a gov:admin', () => {
    it('outside the case also gets the audit: who could sit, and how many were set aside', async () => {
        const r = await readCaseRecord(ORG, viewer(M.senator, ['gov:view', 'gov:admin']), caseId);
        expect(r?.drawAudit).toEqual([{
            drawNo: 1, recusedCount: 2,
            eligible: [M.j1, M.j2, M.j3, M.j4, M.j5].map((id) => ({ id, name: nameOf(id), avatarUrl: null })),
        }]);
    });

    it.each([
        ['the accused', M.accused], ['the other party and referrer', M.filer], ['the advocate', M.author], ['the member called', M.titled], ['the judge', M.j1],
    ])('who is %s never gets it', async (_who, id) => {
        const r = await readCaseRecord(ORG, viewer(id, ['gov:view', 'gov:admin']), caseId);
        expect(r).not.toBeNull();
        expect(r).not.toHaveProperty('drawAudit');
        expect(leaks(r)).toEqual([]);
    });

    it('who is only putting the case never gets it', async () => {
        Object.assign(caseRow(caseId), { putter_id: M.officer });
        const r = await readCaseRecord(ORG, viewer(M.officer, ['gov:view', 'gov:admin']), caseId);
        expect(r).not.toHaveProperty('drawAudit');
        expect(leaks(r)).toEqual([]);
    });

    // The Admin role holds every permission, so an Admin who issued an order is enough.
    it.each([
        ['an order', { orderId: ORDER }],
        ['an election', { electionId: ELECTION }],
    ])('who answers a challenge to %s as its respondent never gets it; an admin outside it does', async (_what, target) => {
        const challenge = seedCase({ mode: 'court', kind: 'order_or_election', basis: 'seat', ...target, accusedId: null, otherPartyId: null, referredById: M.senator, turn: 2, bench: [M.j1] });
        Object.assign(J.db.tables.government_case_draws.find((d) => d.case_id === challenge) as Row, {
            eligible: [M.j1, M.j2, M.j3, M.j4, M.j5], drawn: [M.j1], recused_count: 2, drawn_at: '2026-10-12T12:00:00.000Z',
        });
        const r = await readCaseRecord(ORG, viewer(M.author, ['gov:view', 'gov:admin']), challenge);
        expect(r?.may.speak).toBe(true);
        expect(r?.involved).toBe(true);
        expect(r).not.toHaveProperty('drawAudit');
        expect(leaks(r)).toEqual([]);
        expect((await readCaseRecord(ORG, viewer(M.officer, ['gov:view', 'gov:admin']), challenge))?.drawAudit?.[0].recusedCount).toBe(2);
    });
});
