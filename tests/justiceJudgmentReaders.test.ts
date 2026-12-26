import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Who reads a judgment (gov_judgment?id=)
// =============================================================================
// gov:view, or anyone in its case (a party, whoever brought it, the bench); a closed hearing's judgment only to those in
// it; ONE 404 for everyone else, a draft, another org's, and a Client by the system Client ROLE ID (even a party). A
// judgment is published to whoever can open Government and never rides a MemberChip, the directory or the roster.

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/judgmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/judgmentWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/judgmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async (o) => (await import('./fixtures/judgmentWorld')).mockAbsences(await o()));
vi.mock('../lib/db/hrCases', async (o) => (await import('./fixtures/judgmentWorld')).mockHrCases(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/judgmentWorld')).mockStructure(await o()));
vi.mock('../lib/db/transfers', async (o) => (await import('./fixtures/judgmentWorld')).mockTransfers(await o()));
vi.mock('../lib/audit', async (o) => (await import('./fixtures/judgmentWorld')).mockAudit(await o()));

const { J, ORG, NOW, M, BODY, resetJudgmentWorld, seedCase, caseRow, judge } = await import('./fixtures/judgmentWorld');
const { enterJudgment } = await import('../lib/db/government/justice/judgment');
const { readJudgmentRecord } = await import('../lib/db/government/reads/justice/judgmentRecord');
const { readCaseRecord } = await import('../lib/db/government/reads/justice/caseRecord');
const { stripSensitiveUserFields } = await import('../lib/db/userFilters');
const { toChipData } = await import('../lib/memberChip');

const at = { now: new Date(NOW), rng: () => 0 };
const viewer = (id: number, permissions: string[] = []) => ({ id, permissions });

async function entered(o: Parameters<typeof seedCase>[0] = {}): Promise<{ caseId: string; judgmentId: string }> {
    const caseId = seedCase({ mode: 'court', bench: [M.j1], ...o });
    const r = await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [] }, at);
    return { caseId, judgmentId: r.judgmentId };
}

beforeEach(() => resetJudgmentWorld());

describe('gov:view, or a party', () => {
    it('a gov:view reader outside the case reads the document, its signatures and its appeal window', async () => {
        const { judgmentId, caseId } = await entered();
        const r = await readJudgmentRecord(ORG, viewer(M.senator, ['gov:view']), judgmentId);
        expect(r?.judgment).toMatchObject({ id: judgmentId, caseId, finding: 'proven', body: BODY, kind: 'member_dispute', mode: 'court' });
        expect(r?.signatures.map((s) => s.kind)).toEqual(['sign']);
        expect(r?.judgment.appealDueAt).toBeTruthy();
    });

    it('a party or whoever brought it reads it without gov:view, and may appeal inside the window', async () => {
        const { judgmentId } = await entered();
        for (const who of [M.accused, M.filer]) {
            const r = await readJudgmentRecord(ORG, viewer(who), judgmentId, at.now);
            expect(r?.judgment.id, String(who)).toBe(judgmentId);
            expect(r?.may.appeal, String(who)).toBe(true);
        }
        expect((await readJudgmentRecord(ORG, viewer(M.j1), judgmentId, at.now))?.may.appeal).toBe(false);
    });

    it('a member without gov:view who is not in the case: ONE 404', async () => {
        const { judgmentId } = await entered();
        expect(await readJudgmentRecord(ORG, viewer(M.senator), judgmentId)).toBeNull();
        expect(await readJudgmentRecord(ORG, viewer(M.senator, ['gov:participate']), judgmentId)).toBeNull();
    });

    it("a closed hearing's judgment: the parties read it, a gov:view reader outside it gets the 404", async () => {
        const { judgmentId, caseId } = await entered();
        caseRow(caseId).hearing_closed = true;
        expect(await readJudgmentRecord(ORG, viewer(M.senator, ['gov:view', 'gov:admin']), judgmentId)).toBeNull();
        expect((await readJudgmentRecord(ORG, viewer(M.accused), judgmentId))?.judgment.id).toBe(judgmentId);
    });

    it("a draft, a missing id and another org's judgment are the same 404", async () => {
        const { judgmentId } = await entered();
        const j = J.db.tables.government_judgments.find((x) => x.id === judgmentId) as Record<string, unknown>;
        expect(await readJudgmentRecord('org-2', viewer(M.senator, ['gov:view']), judgmentId)).toBeNull();
        expect(await readJudgmentRecord(ORG, viewer(M.senator, ['gov:view']), 'dddddddd-0000-4000-8000-000000000009')).toBeNull();
        expect(await readJudgmentRecord(ORG, viewer(M.senator, ['gov:view']), 'not-a-uuid')).toBeNull();
        Object.assign(j, { state: 'draft', entered_at: null, appeal_due_at: null });
        expect(await readJudgmentRecord(ORG, viewer(M.j1, ['gov:view']), judgmentId)).toBeNull();
    });
});

describe('a Client, by the system Client ROLE ID', () => {
    it('reads no judgment and no case, even as a party holding gov:view', async () => {
        const { judgmentId, caseId } = await entered({ accusedId: M.client });
        expect(await readJudgmentRecord(ORG, viewer(M.client, ['gov:view', 'gov:admin']), judgmentId)).toBeNull();
        expect(await readCaseRecord(ORG, viewer(M.client, ['gov:view', 'gov:admin']), caseId)).toBeNull();
        // The same member moved off the Client role reads both.
        (J.db.tables.users.find((u) => u.id === M.client) as Record<string, unknown>).role_id = 2;
        expect((await readJudgmentRecord(ORG, viewer(M.client), judgmentId))?.judgment.id).toBe(judgmentId);
        expect((await readCaseRecord(ORG, viewer(M.client), caseId))?.case.id).toBe(caseId);
    });

    it('a member who is not of this org reads nothing', async () => {
        const { judgmentId } = await entered();
        expect(await readJudgmentRecord(ORG, viewer(M.ally, ['gov:view']), judgmentId)).toBeNull();
    });
});

describe('never a chip, the directory or the roster', () => {
    it('a member row carrying court fields loses them on the roster strip and on the chip', () => {
        const court = { judgments: [{ id: 'x', ref: '2026-04' }], cases: [{ id: 'y' }], conductJudgments: ['x'] };
        const user = { id: M.accused, name: 'Ana', organizationId: ORG, role: 'Member', permissions: [], ...court } as never;
        const stripped = stripSensitiveUserFields(user, { id: M.senator, role: 'Member', permissions: ['gov:view', 'user:view:roster'] }) as unknown as Record<string, unknown>;
        const chip = toChipData(user) as unknown as Record<string, unknown>;
        for (const k of Object.keys(court)) {
            expect(stripped, k).not.toHaveProperty(k);
            expect(chip, k).not.toHaveProperty(k);
        }
    });
});
