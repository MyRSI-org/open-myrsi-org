// What survived, each on the REAL reads over the reads world (the repo's supabase mock).
//
//   A team lead whose squad above is vacant had NOBODY
//       recused under Direct, so the wing lead over them (their nearest lead) read and worked their conduct case in full,
//       subject named; and that wing lead's team lead read the case about the wing lead. Now a member's direct lead is the
//       nearest ACTIVE lead above them, so both stay withheld. It leaves their Action required (owned lists readable cases
//       only) and never enters anyone's Unclaimed (it has an owner), and nothing releases it. One click moves every such
//       case at once (a unit-lead change could already do it to one). The chain of command is one direction-free reason,
//       `chain` ("You're recused; you're in their chain of command").
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, UNIT, CASE, NOW, W, actor, resetWorld } = await import('./fixtures/peopleOpsReadsWorld');
const { readCaseworkPage } = await import('../lib/db/peopleOpsReads/casework');
const { readNeedsYou } = await import('../lib/db/peopleOpsReads/needsYou');
const { openCaseHandle } = await import('../lib/caseHandle');
const { recusalReasons } = await import('../lib/recusal');

const OVERRIDE = 'hr:case:override_recusal';
const TEAM = 102;
const base = { state: 'open' as const, kind: null, tier: null, owner: null, search: null, limit: 25, after: null };
type Row = Record<string, unknown>;
const unit = (id: number) => (W.db.tables.units as Row[]).find((u) => u.id === id)!;
const placeIn = (member: number, unitId: number | null) => { (W.db.tables.users as Row[]).find((u) => u.id === member)!.unit_id = unitId; };
const setScope = (scope: string) => {
    W.db.tables.settings = [{ organization_id: ORG, key: 'peopleOpsRecusal', value: { scope } }];
};
const caseRow = (id: string) => (W.db.tables.hr_applications as Row[]).find((r) => r.id === id)!;
const rowOf = async (who: { userId: number; permissions: string[] }, caseId: string) => {
    const p = await readCaseworkPage(ORG, who, base, NOW);
    return p.rows.find((r) => (r.withheld ? openCaseHandle({ organizationId: ORG, userId: who.userId }, 'case', (r as { handle: string }).handle) : (r as { id: string }).id) === caseId) as Row | undefined;
};

beforeEach(() => {
    resetWorld();
    // wing(100) > squad(101) > team(102). The squad has no lead.
    (W.db.tables.units as Row[]).push({ id: TEAM, organization_id: ORG, parent_unit_id: UNIT.squad, leader_id: null });
    unit(UNIT.squad).leader_id = null;
});

describe('Direct lead only, a unit lead under a vacant unit', () => {
    it('pure: the team lead\'s nearest lead (the wing) is recused under the chain and under direct (fixed)', () => {
        const rel = (scope: 'chain' | 'direct') => ({
            units: [
                { id: 100, parentUnitId: null, leaderId: 30 },
                { id: 101, parentUnitId: 100, leaderId: null },
                { id: 102, parentUnitId: 101, leaderId: 20 },
            ],
            unitOf: new Map<number, number | null>([[20, 102], [30, 100]]),
            scope,
            leadStanding: new Map([[30, true], [20, true]]),
        });
        const about20 = { subjectId: 20, statementAuthorIds: [], namedIds: [] };
        expect(recusalReasons(about20, [30], rel('chain')).get(30)).toEqual([{ code: 'commands_subject', unitId: 100 }]);
        expect(recusalReasons(about20, [30], rel('direct')).get(30)).toEqual([{ code: 'commands_subject', unitId: 100 }]);
        const about30 = { subjectId: 30, statementAuthorIds: [], namedIds: [] };
        expect(recusalReasons(about30, [20], rel('chain')).get(20)).toEqual([{ code: 'commanded_by_subject', unitId: 100 }]);
        expect(recusalReasons(about30, [20], rel('direct')).get(20)).toEqual([{ code: 'commanded_by_subject', unitId: 100 }]);
    });

    it('real reads: the wing lead stays withheld from the conduct case about the team lead under direct (fixed)', async () => {
        // The subject leads the team and sits in it; the squad above is vacant; the lead leads the wing and sits in it.
        unit(TEAM).leader_id = U.subject;
        placeIn(U.subject, TEAM);
        unit(UNIT.wing).leader_id = U.lead;
        const boss = actor(U.lead, ['hr:recruiter']);
        expect(await rowOf(boss, CASE.overdue)).toMatchObject({ withheld: true });
        setScope('direct');
        const row = await rowOf(boss, CASE.overdue);
        expect(row).toMatchObject({ withheld: true });
        expect(JSON.stringify(row)).not.toContain('Member Twenty');
    });

    it('real reads: the team lead stays withheld from the case about the wing lead over them under direct (fixed)', async () => {
        // CASE.aboutWorker is about the worker: make them the wing's lead; the lead leads the team and sits in it.
        unit(UNIT.wing).leader_id = U.worker;
        placeIn(U.worker, UNIT.wing);
        unit(TEAM).leader_id = U.lead;
        placeIn(U.lead, TEAM);
        const report = actor(U.lead, ['hr:recruiter']);
        expect(await rowOf(report, CASE.aboutWorker)).toMatchObject({ withheld: true });
        setScope('direct');
        expect(await rowOf(report, CASE.aboutWorker)).toMatchObject({ withheld: true });
    });
});

describe('Direct back to Whole chain orphans a case given under Direct', () => {
    it('the owner now reads it withheld; it is in nobody\'s Action required (not theirs, not Unclaimed)', async () => {
        // The squad's lead is another member; the lead leads the wing above it. Under Direct the lead is free of the case.
        unit(UNIT.squad).leader_id = U.other;
        unit(UNIT.wing).leader_id = U.lead;
        caseRow(CASE.overdue).assigned_recruiter_id = U.lead;
        const lead = actor(U.lead, ['hr:recruiter']);
        const caseworker = actor(U.owner, ['hr:recruiter']);
        const ownedIds = async (who: typeof lead) => ((await readNeedsYou(ORG, who, NOW)).owned?.rows ?? []).map((r) => (r as { id?: string }).id);
        const unclaimedIds = async (who: typeof lead) => ((await readNeedsYou(ORG, who, NOW)).unclaimed?.rows ?? []).map((r) => (r as { id?: string }).id);

        setScope('direct');
        expect(await ownedIds(lead)).toContain(CASE.overdue);

        setScope('chain');
        expect(await rowOf(lead, CASE.overdue)).toMatchObject({ withheld: true });
        expect(await ownedIds(lead)).not.toContain(CASE.overdue);
        expect(await unclaimedIds(caseworker)).not.toContain(CASE.overdue);
        // Still owned by the lead: nothing on the flip released it.
        expect(caseRow(CASE.overdue).assigned_recruiter_id).toBe(U.lead);
    });
});

describe('The chain reason carries no direction', () => {
    it('the viewer leads the team they sit in; the subject leads the squad straight above: the row says only "chain"', async () => {
        unit(UNIT.squad).leader_id = U.subject;
        placeIn(U.subject, UNIT.squad);
        unit(TEAM).leader_id = U.worker;
        placeIn(U.worker, TEAM);
        const holder = actor(U.worker, ['hr:recruiter', OVERRIDE]);
        setScope('direct');
        const row = await rowOf(holder, CASE.overdue) as { withheld: boolean; recusal?: { why: string[] } };
        expect(row.withheld).toBe(true);
        expect(row.recusal?.why).toEqual(['chain']);
        // The other way, the same key: the lead over the subject (the wing's lead, their direct lead) reads `chain` too.
        unit(UNIT.wing).leader_id = U.lead;
        const wing = await rowOf(actor(U.lead, ['hr:recruiter', OVERRIDE]), CASE.overdue) as { recusal?: { why: string[] } };
        expect(wing.recusal?.why).toEqual(['chain']);
    });
});
