// wh-handle review HIGH 2: the raw-id oracle is closed. A caseworker holding a Sealed case's uuid from elsewhere (a
// fine's ledger line names it beside its subject) once read `people_case?id=<uuid>` as withheld, with the exact createdAt
// and tier that pick out its one withheld row in the register, so the handle hid nothing the join needed;
// `ban_appeal?id=<n>` did the same by counting small integers. Now a raw id read withheld is the ONE null (the handler's
// 404) a missing case gives, and the withheld view is reached only by the handle the viewer was given. The reviewer's two
// proofs, turned round: red if the rule is undone.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, CASE, NOW, actor, resetWorld } = await import('./fixtures/peopleOpsReadsWorld');
const { readCaseworkPage } = await import('../lib/db/peopleOpsReads/casework');
const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');
const { readBanAppeal, readBanAppealsPage } = await import('../lib/db/peopleOpsReads/banAppeals');
const { openCaseHandle } = await import('../lib/caseHandle');

beforeEach(() => { resetWorld(); });
const OPEN = { state: 'open' as const, kind: null, tier: null, owner: null, search: null, limit: 25, after: null };
const MISSING = '00000000-0000-4000-8000-0000000fffff';

describe('a raw id the viewer reads withheld answers as a missing case', () => {
    it("people_case by a ledger's uuid: the ONE null, so nothing joins it to a withheld register row; the row's handle still opens the withheld view", async () => {
        const worker = actor(U.worker, ['hr:recruiter']);
        const page = await readCaseworkPage(ORG, worker, OPEN, NOW);
        const withheld = page.rows.filter((r) => r.withheld) as Array<{ handle: string; sensitivity: string; createdAt: string }>;
        expect(withheld.length).toBeGreaterThan(0);
        expect(JSON.stringify(page)).not.toContain(CASE.sealed);

        // The uuid the ledger names beside the subject reads exactly as a uuid that is no case at all.
        expect(await readPeopleCase(ORG, worker, MISSING, null, NOW)).toBeNull();
        expect(await readPeopleCase(ORG, worker, CASE.sealed, null, NOW)).toBeNull();
        expect(await readPeopleCase(ORG, worker, CASE.sealed.toUpperCase(), null, NOW)).toBeNull();

        // By the handle the register gave this viewer (opened on the server, as api/query.ts does): the withheld view.
        const mine = withheld.find((r) => openCaseHandle({ organizationId: ORG, userId: U.worker }, 'case', r.handle) === CASE.sealed);
        expect(mine).toBeDefined();
        const byHandle = await readPeopleCase(ORG, worker, CASE.sealed, null, NOW, 'handle');
        expect(byHandle).toMatchObject({ view: 'withheld', caseRow: { withheld: true, sensitivity: mine?.sensitivity, createdAt: mine?.createdAt } });
        expect(JSON.stringify(byHandle)).not.toContain(CASE.sealed);
    });

    it('ban_appeal by its small integer id: counting 1..100 finds no withheld appeal, though the list holds withheld rows that open by handle', async () => {
        const lead = actor(U.lead, ['hr:recruiter', 'admin:user:ban']);
        const list = await readBanAppealsPage(ORG, lead, { state: null, limit: 25, before: null } as never);
        const withheld = list.rows.filter((r) => r.withheld) as Array<{ handle: string; createdAt: string }>;
        expect(withheld.length).toBeGreaterThan(0);
        const counted: number[] = [];
        for (let id = 1; id <= 100; id++) {
            const r = await readBanAppeal(ORG, lead, id);
            if (r && (r.appeal as { withheld?: boolean }).withheld) counted.push(id);
        }
        expect(counted).toEqual([]);
        // Appeal 70's withheld row, by its own handle (opened on the server): read withheld, its createdAt the list's.
        const row70 = withheld.find((w) => openCaseHandle({ organizationId: ORG, userId: U.lead }, 'appeal', w.handle) === '70');
        expect(row70).toBeDefined();
        expect((await readBanAppeal(ORG, lead, 70, 'handle'))?.appeal).toEqual({ handle: expect.stringMatching(/^h1_/), withheld: true, createdAt: row70?.createdAt });
    });
});
