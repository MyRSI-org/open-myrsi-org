//       LEFT. Departure (lib/db/departure.ts) moves the member to the Client role and unit_id null and never clears
//       units.leader_id, so a team lead whose squad lead had left had the departed member as their "direct lead": nobody
//       live was recused, and the wing lead over them read and worked their conduct case in full. Now a lead who is not a
//       current member (read strictly, lib/db/recusal.ts readLeadStanding) is passed over like a vacancy, both ways. A
//       unit lead placed BELOW the unit they lead (a squad lead sitting in a team of their squad) took that team's lead
//       as their direct lead under Direct. Now the walk starts above the highest unit in their chain they lead: the wing
//       lead over the squad is recused, and the team lead stays out as the one the subject directly leads.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, UNIT, CASE, NOW, W, actor, resetWorld } = await import('./fixtures/peopleOpsReadsWorld');
const { readCaseworkPage } = await import('../lib/db/peopleOpsReads/casework');
const { openCaseHandle } = await import('../lib/caseHandle');
const { recusalReasons } = await import('../lib/recusal');

const TEAM = 102;
const base = { state: 'open' as const, kind: null, tier: null, owner: null, search: null, limit: 25, after: null };
type Row = Record<string, unknown>;
const unit = (id: number) => (W.db.tables.units as Row[]).find((u) => u.id === id)!;
const user = (id: number) => (W.db.tables.users as Row[]).find((u) => u.id === id)!;
const placeIn = (member: number, unitId: number | null) => { user(member).unit_id = unitId; };
const setScope = (scope: string) => {
    W.db.tables.settings = [{ organization_id: ORG, key: 'peopleOpsRecusal', value: { scope } }];
};
const rowOf = async (who: { userId: number; permissions: string[] }, caseId: string) => {
    const p = await readCaseworkPage(ORG, who, base, NOW);
    return p.rows.find((r) => (r.withheld ? openCaseHandle({ organizationId: ORG, userId: who.userId }, 'case', (r as { handle: string }).handle) : (r as { id: string }).id) === caseId) as Row | undefined;
};
/** What departure leaves (lib/db/departure.ts): departed, on the Client role, in no unit; units.leader_id untouched. */
const depart = (member: number) => {
    Object.assign(user(member), { departed_at: new Date(NOW - 86_400_000).toISOString(), role_id: 1, unit_id: null });
};

beforeEach(() => {
    resetWorld();
    // wing(100) > squad(101) > team(102).
    (W.db.tables.units as Row[]).push({ id: TEAM, organization_id: ORG, parent_unit_id: UNIT.squad, leader_id: null });
});

describe('Direct lead only, a unit lead whose own lead has LEFT (leader_id still set)', () => {
    it('pure: a departed lead is passed over like a vacancy, so the live lead above is the direct lead', () => {
        const rel = (squadLead: number | null) => ({
            units: [
                { id: 100, parentUnitId: null, leaderId: 30 },
                { id: 101, parentUnitId: 100, leaderId: squadLead },
                { id: 102, parentUnitId: 101, leaderId: 20 },
            ],
            unitOf: new Map<number, number | null>([[20, 102], [30, 100]]),
            scope: 'direct' as const,
            // 62 has left: not a current member (lib/db/recusal.ts readLeadStanding).
            leadStanding: new Map([[30, true], [20, true], [62, false]]),
        });
        const about20 = { subjectId: 20, statementAuthorIds: [], namedIds: [] };
        // Vacant squad: the wing lead is the team lead's direct lead.
        expect(recusalReasons(about20, [30], rel(null)).get(30)).toEqual([{ code: 'commands_subject', unitId: 100 }]);
        // The squad's lead (62) has left: passed over, so the wing lead is the direct lead too.
        expect(recusalReasons(about20, [30], rel(62)).get(30)).toEqual([{ code: 'commands_subject', unitId: 100 }]);
        // Under the whole chain the wing lead is recused either way.
        expect(recusalReasons(about20, [30], { ...rel(62), scope: 'chain' }).get(30)).toEqual([{ code: 'commands_subject', unitId: 100 }]);
    });

    it('real reads: the wing lead stays withheld from the team lead\'s conduct case under Direct once the squad lead has left', async () => {
        unit(UNIT.wing).leader_id = U.lead;           // the lead sits in the wing (the world's placement)
        unit(UNIT.squad).leader_id = U.other;         // the squad's lead ...
        depart(U.other);                              // ... has left; leader_id stays
        unit(TEAM).leader_id = U.subject;
        placeIn(U.subject, TEAM);
        const boss = actor(U.lead, ['hr:recruiter']);

        // Whole chain: withheld.
        expect(await rowOf(boss, CASE.overdue)).toMatchObject({ withheld: true });
        // Direct: withheld too, the subject never named (the departed squad lead is passed over).
        setScope('direct');
        const row = await rowOf(boss, CASE.overdue);
        expect(row).toMatchObject({ withheld: true });
        expect(JSON.stringify(row)).not.toContain('Member Twenty');

        // Control: the same world with the squad's lead cleared (a vacancy) keeps the wing lead withheld under Direct.
        unit(UNIT.squad).leader_id = null;
        expect(await rowOf(boss, CASE.overdue)).toMatchObject({ withheld: true });
        // And a squad lead who is a current member frees the wing lead: they are the subject's direct lead.
        unit(UNIT.squad).leader_id = U.panellist;
        expect(await rowOf(boss, CASE.overdue)).toMatchObject({ withheld: false, level: 'full' });
    });

    it('real reads, the reverse: the team lead stays withheld from the case about the wing lead over them under Direct', async () => {
        unit(UNIT.wing).leader_id = U.worker;
        placeIn(U.worker, UNIT.wing);
        unit(UNIT.squad).leader_id = U.other;
        depart(U.other);
        unit(TEAM).leader_id = U.lead;
        placeIn(U.lead, TEAM);
        const report = actor(U.lead, ['hr:recruiter']);
        expect(await rowOf(report, CASE.aboutWorker)).toMatchObject({ withheld: true });
        setScope('direct');
        expect(await rowOf(report, CASE.aboutWorker)).toMatchObject({ withheld: true });
    });
});

describe('Direct lead only, a unit lead placed BELOW the unit they lead', () => {
    it('pure: the lead over the unit they lead is their direct lead; their own subordinate only as the one they lead', () => {
        // wing(100, lead 30) > squad(101, lead 20) > team(102, lead 40); 20 leads the squad but sits in the team.
        const rel = (scope: 'chain' | 'direct') => ({
            units: [
                { id: 100, parentUnitId: null, leaderId: 30 },
                { id: 101, parentUnitId: 100, leaderId: 20 },
                { id: 102, parentUnitId: 101, leaderId: 40 },
            ],
            unitOf: new Map<number, number | null>([[20, 102], [30, 100], [40, 102]]),
            scope,
            leadStanding: new Map([[30, true], [20, true], [40, true]]),
        });
        const about20 = { subjectId: 20, statementAuthorIds: [], namedIds: [] };
        // Whole chain: the wing lead is recused (20's chain runs team, squad, wing); so is the team lead.
        const chain = recusalReasons(about20, [30, 40], rel('chain'));
        expect(chain.get(30)).toEqual([{ code: 'commands_subject', unitId: 100 }]);
        expect(chain.get(40)?.length).toBeGreaterThan(0);
        // Direct: the walk starts above the squad 20 leads, so the wing's lead is 20's direct lead; the team lead (40) is
        // recused only because 20 is theirs.
        const direct = recusalReasons(about20, [30, 40], rel('direct'));
        expect(direct.get(30)).toEqual([{ code: 'commands_subject', unitId: 100 }]);
        expect(direct.get(40)).toEqual([{ code: 'commanded_by_subject', unitId: 101 }]);
    });

    it('real reads: the wing lead stays withheld from the squad lead\'s conduct case under Direct', async () => {
        unit(UNIT.wing).leader_id = U.lead;
        unit(UNIT.squad).leader_id = U.subject;       // the subject leads the squad ...
        unit(TEAM).leader_id = U.worker;
        placeIn(U.worker, TEAM);
        placeIn(U.subject, TEAM);                     // ... and sits in a team under it
        const boss = actor(U.lead, ['hr:recruiter']);
        const teamLead = actor(U.worker, ['hr:recruiter']);
        expect(await rowOf(boss, CASE.overdue)).toMatchObject({ withheld: true });
        setScope('direct');
        expect(await rowOf(boss, CASE.overdue)).toMatchObject({ withheld: true });
        // The team lead the subject directly leads stays out as well.
        expect(await rowOf(teamLead, CASE.overdue)).toMatchObject({ withheld: true });
    });
});
