// people_needs_you. Every band is the viewer's own, in SQL: their own open owed People Ops rows (never another member's,
// never another module's, never a resolved one), the interviews they lead or sit on, and only for a caseworker the cases
// they own and the unclaimed ones and the month's two head counts. A lead, sponsor or panellist sees only their own rows.
// Owned and unclaimed list ONLY cases the viewer can read; a withheld row is left out and no figure of either band counts
// it (no meta), so a recused caseworker cannot learn that a hidden case exists or is unowned.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, CASE, NOW, W, actor, owe, resetWorld, uuid } = await import('./fixtures/peopleOpsReadsWorld');
const { readNeedsYou } = await import('../lib/db/peopleOpsReads/needsYou');

beforeEach(() => {
    resetWorld();
    owe(U.lead, 'hr_transfer_stage', { source_id: 'transfer-1' });
    owe(U.panellist, 'hr_sponsor', { source_id: CASE.application });
    owe(U.lead, 'sanction_action', { source_id: 'sanction-1', type: 'sanction_action_owed' });
    owe(U.lead, 'hr_transfer_stage', { source_id: 'transfer-old', resolved_at: '2026-10-10T00:00:00Z' });
    owe(U.lead, 'request', { source_id: 'not-people-ops' });
    owe(U.lead, 'hr_sponsor', { source_id: 'fyi-row', kind: 'fyi' });
    owe(U.lead, 'hr_sponsor', { source_id: 'other-org', organization_id: 'org-2' });
    W.db.tables.hr_interviews.push(
        { id: uuid(500), application_id: CASE.application, template_id: null, interviewer_id: U.owner, scheduled_at: '2026-10-17T20:00:00Z', completed_at: null, status: 'Scheduled' },
        { id: uuid(501), application_id: CASE.application, template_id: null, interviewer_id: U.worker, scheduled_at: '2026-10-18T20:00:00Z', completed_at: null, status: 'Scheduled' },
        { id: uuid(502), application_id: CASE.foreign, template_id: null, interviewer_id: U.panellist, scheduled_at: '2026-10-18T20:00:00Z', completed_at: null, status: 'Scheduled' },
    );
    W.db.tables.hr_interview_panel.push({ id: 1, interview_id: uuid(500), user_id: U.panellist });
});

describe('a lead, sponsor or panellist reads only their own rows', () => {
    it('a lead: their two open People Ops owed rows, nothing resolved, fyi, from another module or another org', async () => {
        const n = await readNeedsYou(ORG, actor(U.lead, []), NOW);
        expect(n.owed.rows.map((r) => r.sourceId).sort()).toEqual(['sanction-1', 'transfer-1']);
        expect(n.owed.meta).toMatchObject({ returned: 2, saturated: false });
        expect(n.owned).toBeNull();
        expect(n.unclaimed).toBeNull();
        expect(n.month).toBeNull();
    });

    it('a panellist: their ask and the interview they sit on, this org\'s only; nobody else\'s', async () => {
        const n = await readNeedsYou(ORG, actor(U.panellist, []), NOW);
        expect(n.owed.rows.map((r) => r.sourceId)).toEqual([CASE.application]);
        expect(n.interviews.rows.map((r) => (r.withheld ? r.handle : r.id))).toEqual([uuid(500)]);
        expect(n.interviews.rows[0]).toMatchObject({ interviewerId: U.owner, panelIds: [U.panellist] });
        expect(JSON.stringify(n)).not.toContain('score');
    });

    it('an owed row carries its allowlisted facts only', async () => {
        const n = await readNeedsYou(ORG, actor(U.lead, []), NOW);
        for (const r of n.owed.rows) expect(Object.keys(r).sort()).toEqual(['createdAt', 'id', 'link', 'source', 'sourceId', 'title', 'type']);
    });
});

describe('a caseworker also reads the cases they own and the unclaimed ones, readable only', () => {
    it('owned and unclaimed are open cases through caseAccess; never a case about them; no figure on either band', async () => {
        const n = await readNeedsYou(ORG, actor(U.worker, ['hr:recruiter']), NOW);
        expect(n.owned?.rows).toEqual([]);
        expect(n.unclaimed?.rows.map((r) => [r.withheld ? null : r.id, r.withheld])).toEqual([
            [CASE.restricted, false], [CASE.appeal, false], [CASE.application, false], [CASE.restrictedApp, false],
        ]);
        expect(n.unclaimed?.meta).toBeNull();
        expect(n.unclaimed?.more).toBe(false);
        expect(n.interviews.rows.map((r) => (r.withheld ? r.handle : r.id))).toEqual([uuid(501)]);
        expect(n.month).toEqual({ opened: expect.any(Number), decided: expect.any(Number) });
    });

    it('the owner reads their owned cases (a sealed one too: the owner\'s path is full)', async () => {
        const n = await readNeedsYou(ORG, actor(U.owner, ['hr:recruiter']), NOW);
        expect(n.owned?.rows.map((r) => [r.withheld ? null : r.id, r.withheld])).toEqual([[CASE.overdue, false], [CASE.sealed, false], [CASE.aboutWorker, false]]);
        expect(n.owned?.meta).toBeNull();
    });

    it('a recused caseworker\'s unclaimed band leaves the cases they cannot read out, and nothing counts them', async () => {
        const n = await readNeedsYou(ORG, actor(U.lead, ['hr:recruiter']), NOW);
        expect(n.unclaimed?.rows.map((r) => [r.withheld ? null : r.id, r.withheld])).toEqual([[CASE.application, false], [CASE.restrictedApp, false]]);
        expect(n.unclaimed?.meta).toBeNull();
        expect(n.unclaimed?.more).toBe(false);
        const wire = JSON.stringify(n);
        expect(wire).not.toContain(CASE.restricted);
        expect(wire).not.toContain(CASE.appeal);
        expect(wire).not.toContain('"withheld":true');
        expect(n.owed.rows.map((r) => r.sourceId).sort()).toEqual(['sanction-1', 'transfer-1']);
    });

    it('a band past its ceiling says more only for a further READABLE case, never for a withheld one', async () => {
        const base = W.db.tables.hr_applications.find((r) => r.id === CASE.application)!;
        // 100 readable unclaimed cases fill the band (two seeded, 98 more); a withheld one past them (about the lead's own
        // squad) must not say "more".
        for (let i = 0; i < 98; i++) W.db.tables.hr_applications.push({ ...base, id: uuid(1000 + i), created_at: new Date(NOW - 9 * 86_400_000 + i * 1000).toISOString() });
        const restricted = W.db.tables.hr_applications.find((r) => r.id === CASE.restricted)!;
        restricted.created_at = new Date(NOW - 86_400_000).toISOString();
        const n = await readNeedsYou(ORG, actor(U.lead, ['hr:recruiter']), NOW);
        expect(n.unclaimed?.rows).toHaveLength(100);
        expect(n.unclaimed?.rows.some((r) => !r.withheld && r.id === CASE.restricted)).toBe(false);
        expect(n.unclaimed?.more).toBe(false);
        // Control: one more READABLE case past the page does say more.
        W.db.tables.hr_applications.push({ ...base, id: uuid(2000), created_at: new Date(NOW - 3_600_000).toISOString() });
        expect((await readNeedsYou(ORG, actor(U.lead, ['hr:recruiter']), NOW)).unclaimed?.more).toBe(true);
    });

    it('the month counts leave out the cases about the viewer', async () => {
        W.db.tables.hr_applications.find((r) => r.id === CASE.aboutWorker)!.created_at = new Date(NOW - 5 * 86_400_000).toISOString();
        const worker = await readNeedsYou(ORG, actor(U.worker, ['hr:recruiter']), NOW);
        const owner = await readNeedsYou(ORG, actor(U.owner, ['hr:recruiter']), NOW);
        expect((owner.month?.opened ?? 0) - (worker.month?.opened ?? 0)).toBe(1);
    });
});

describe('strict', () => {
    it('a failed owed read throws, never an empty band', async () => {
        W.db.fail = (c) => (c.table === 'notifications' ? { code: 'XX000', message: 'down' } : null);
        await expect(readNeedsYou(ORG, actor(U.lead, []), NOW)).rejects.toThrow();
    });
});
