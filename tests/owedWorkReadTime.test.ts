// @vitest-environment node
// A row owed on a case is judged when it is READ (lib/db/peopleOpsReads/needsYou.ts judgeOwedCases), not only when it was
// written. A referral to command is owed to the break-glass holders free of the case at the time it is referred; one recused
// SINCE keeps the row, and it now says so: `recused` with the handle the Override takes when it would lift it for them, or
// null when it would not. Never the recusal's source. A holder still free reads today's row. Driven over the row store
// through the real referral, the real Action required read and the real Override.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/push', () => ({ sendPushToUsers: vi.fn(async () => undefined), sendPushToPermission: vi.fn(async () => undefined) }));

const { W, U, CASE, HELD, LONG_AGO, resetWorld } = await import('./fixtures/peopleOpsCaseWorld');
const { seedInterviews } = await import('./fixtures/interviewWorld');
const C = await import('../lib/db/hrCases');
const { readNeedsYou } = await import('../lib/db/peopleOpsReads/needsYou');
const { readCaseAccess } = await import('../lib/db/caseAccess');
const { openCaseHandle } = await import('../lib/caseHandle');

const ORG = 'org-1';
const as = (userId: number, permissions: string[] = HELD[userId] ?? []) => ({ userId, permissions });
const GLASS_ONLY = ['hr:case:break_glass'];
const GLASS_AND_OVERRIDE = ['hr:case:break_glass', 'hr:case:override_recusal'];

/** The referral's owed row for the break-glass holder, on the spine as Action required reads it (the world's notify only records). */
async function referred(): Promise<void> {
    await C.referToCommand(ORG, CASE.routine, as(U.owner));
    expect(W.notices).toEqual([expect.objectContaining({ to: { users: [U.glass] }, source: 'hr_case_referral', sourceId: CASE.routine })]);
    W.db.tables.notifications = [{
        id: 501, organization_id: ORG, user_id: U.glass, kind: 'action', source: 'hr_case_referral', source_id: CASE.routine,
        type: 'hr_case_referral', title: 'A case was referred to command', link: `?view=people-ops&case=${CASE.routine}`,
        resolved_at: null, created_at: LONG_AGO,
    }];
}
/** Named on the case after the referral: the holder is recused from it now (a named member, never a party). */
const namedLater = () => W.db.tables.hr_application_logs.push({
    id: 'log-later', organization_id: ORG, application_id: CASE.routine, user_id: U.owner, action_type: 'note', message: 'Named.',
    entry_kind: 'note', internal: true, statement_by_user_id: null, named_user_ids: [U.glass], link_source: null, link_id: null,
    edited_at: null, created_at: LONG_AGO,
});
const owedRow = async (permissions: string[]) => (await readNeedsYou(ORG, as(U.glass, permissions))).owed.rows.find((r) => r.id === 501);

beforeEach(() => {
    resetWorld();
    seedInterviews();
    // Only the break-glass holder outside the case is owed the referral (the subject and the complainant hold it too).
    HELD[U.glass] = GLASS_ONLY;
});

describe('a referral to command is re-judged when read', () => {
    it('a holder still free reads today\'s row, with no recusal mark', async () => {
        await referred();
        const row = await owedRow(GLASS_ONLY);
        expect(row).toBeDefined();
        expect(row).not.toHaveProperty('recused');
    });

    it('recused since, without the Override: the row says they are recused and offers nothing; never why', async () => {
        await referred();
        namedLater();
        const row = await owedRow(GLASS_ONLY);
        expect(row?.recused).toEqual({ override: null });
        expect(JSON.stringify(row)).not.toMatch(/named|statement|subject|complainant/i);
    });

    it('recused since, holding the Override: the row carries the handle the Override takes, and the Override lifts it', async () => {
        await referred();
        namedLater();
        HELD[U.glass] = GLASS_AND_OVERRIDE;
        const handle = (await owedRow(GLASS_AND_OVERRIDE))?.recused?.override;
        expect(typeof handle).toBe('string');
        expect(handle).not.toContain(CASE.routine);
        const caseId = openCaseHandle({ organizationId: ORG, userId: U.glass }, 'case', handle);
        expect(caseId).toBe(CASE.routine);
        await C.overrideRecusal(ORG, caseId as string, as(U.glass, GLASS_AND_OVERRIDE), 'Needed to decide the referral', 'handle');
        expect((await readCaseAccess(ORG, CASE.routine, as(U.glass, GLASS_AND_OVERRIDE)))?.access.level).not.toBe('withheld');
        // Lifted: the row is today's again.
        expect(await owedRow(GLASS_AND_OVERRIDE)).not.toHaveProperty('recused');
    });

    // Home's count leaves out a row no act of theirs moves, and the bell opens a judged row on Action required, never its case (which reads
    // withheld to them: "That case wasn't found."). It still marks nothing Open.
    it('Home\'s read (no marks) judges it too, and marks nothing Open', async () => {
        await referred();
        namedLater();
        const home = await readNeedsYou(ORG, as(U.glass, GLASS_ONLY), Date.now(), { marks: false });
        const row = home.owed.rows.find((r) => r.id === 501);
        expect(row?.recused).toEqual({ override: null });
        expect(row).not.toHaveProperty('opensCase');
        // Still free: Home's read carries nothing.
        resetWorld();
        seedInterviews();
        HELD[U.glass] = GLASS_ONLY;
        await referred();
        expect((await readNeedsYou(ORG, as(U.glass, GLASS_ONLY), Date.now(), { marks: false })).owed.rows.find((r) => r.id === 501)).not.toHaveProperty('recused');
    });
});
