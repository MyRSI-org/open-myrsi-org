// Review 1211: the findings that survived, each proved on the REAL reads over the reads world (the repo's supabase mock).
// Both are fixed, so their tests now hold the fix and were red before it.
//
//   "Direct lead only" recused NOBODY in the chain when the subject leads the unit
//       they are placed in: their own direct superior (the lead of the unit above) read the case in full, and a unit
//       lead placed in their own unit was never recused from a case about their direct superior. Now a member's direct
//       lead is the nearest ACTIVE lead above them (lib/recusal.ts directSeatStrict), so both are recused under Direct
//       as under the whole chain. The reason words identified the subject; "they lead your unit" named exactly one
//       member (the lead of the viewer's own unit), and "they're in a unit you lead" named the subject's unit. The chain
//       of command is now one direction-free reason, `chain` ("You're recused: you're in their chain of command").
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, UNIT, CASE, NOW, W, actor, resetWorld } = await import('./fixtures/peopleOpsReadsWorld');
const { readCaseworkPage } = await import('../lib/db/peopleOpsReads/casework');
const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');
const { openCaseHandle } = await import('../lib/caseHandle');
const { recusalReasons } = await import('../lib/recusal');

const OVERRIDE = 'hr:case:override_recusal';
const base = { state: 'open' as const, kind: null, tier: null, owner: null, search: null, limit: 25, after: null };
type Row = Record<string, unknown>;
const units = () => W.db.tables.units as Row[];
const unit = (id: number) => units().find((u) => u.id === id)!;
const placeIn = (member: number, unitId: number | null) => { (W.db.tables.users as Row[]).find((u) => u.id === member)!.unit_id = unitId; };
const setScope = (scope: string) => { (W.db.tables.settings ||= []).push({ organization_id: ORG, key: 'peopleOpsRecusal', value: { scope } }); };
const rowOf = async (who: { userId: number; permissions: string[] }, caseId: string) => {
    const p = await readCaseworkPage(ORG, who, base, NOW);
    return p.rows.find((r) => (r.withheld ? openCaseHandle({ organizationId: ORG, userId: who.userId }, 'case', (r as { handle: string }).handle) : (r as { id: string }).id) === caseId) as Row | undefined;
};

beforeEach(() => { resetWorld(); });

describe('Direct lead only and a self-led unit', () => {
    it('pure: the subject leads the squad they sit in; the wing lead above them is recused under the chain and under direct', () => {
        const rel = (scope: 'chain' | 'direct') => ({
            units: [
                { id: 100, parentUnitId: null, parent_unit_id: null, leaderId: 30 },
                { id: 101, parentUnitId: 100, parent_unit_id: 100, leaderId: 20 },
            ],
            unitOf: new Map<number, number | null>([[20, 101], [30, 100]]),
            scope,
            leadStanding: new Map([[30, true], [20, true]]),
        });
        const ctx = { subjectId: 20, statementAuthorIds: [], namedIds: [] };
        expect(recusalReasons(ctx, [30], rel('chain') as never).get(30)).toEqual([{ code: 'commands_subject', unitId: 100 }]);
        expect(recusalReasons(ctx, [30], rel('direct') as never).get(30)).toEqual([{ code: 'commands_subject', unitId: 100 }]);
        // The other way: a case about the wing lead (30); the squad lead (20), placed in the squad they lead.
        const about30 = { subjectId: 30, statementAuthorIds: [], namedIds: [] };
        expect(recusalReasons(about30, [20], rel('chain') as never).get(20)).toEqual([{ code: 'commanded_by_subject', unitId: 100 }]);
        expect(recusalReasons(about30, [20], rel('direct') as never).get(20)).toEqual([{ code: 'commanded_by_subject', unitId: 100 }]);
    });

    it('real reads: under direct, the squad lead\'s own superior stays withheld from the conduct case about the squad lead', async () => {
        // The subject (20) leads the squad and sits in it; the lead (30) leads the wing above it and sits in the wing.
        unit(UNIT.squad).leader_id = U.subject;
        unit(UNIT.wing).leader_id = U.lead;
        const boss = actor(U.lead, ['hr:recruiter']);
        expect(await rowOf(boss, CASE.overdue)).toMatchObject({ withheld: true });
        setScope('direct');
        const row = await rowOf(boss, CASE.overdue);
        expect(row).toMatchObject({ withheld: true });
        expect(JSON.stringify(row)).not.toContain('Member Twenty');
        // By id the withheld case is the ONE null, as under the whole chain.
        expect(await readPeopleCase(ORG, boss, CASE.overdue, null, NOW, 'id')).toBeNull();
    });

    it('real reads: under direct, a squad lead (placed in their squad) stays withheld from the case about the wing lead over them', async () => {
        // CASE.aboutWorker's subject is the worker: make them the wing's lead, and the lead (30) the squad's lead, in the squad.
        unit(UNIT.wing).leader_id = U.worker;
        placeIn(U.worker, UNIT.wing);
        unit(UNIT.squad).leader_id = U.lead;
        placeIn(U.lead, UNIT.squad);
        const report = actor(U.lead, ['hr:recruiter']);
        expect(await rowOf(report, CASE.aboutWorker)).toMatchObject({ withheld: true });
        setScope('direct');
        expect(await rowOf(report, CASE.aboutWorker)).toMatchObject({ withheld: true });
    });
});

describe('The reason says the chain of command, never which way it runs', () => {
    const recusalOf = async (who: { userId: number; permissions: string[] }) =>
        (await rowOf(who, CASE.overdue) as { withheld: boolean; recusal?: { kind: string; ladderStage: string; why: string[] } });

    it('the subject leads the viewer\'s unit: `chain`, under both scopes, the same bytes as the lead over the subject reads', async () => {
        // The world: the lead heads the subject's squad (the lead over the subject).
        const over = await recusalOf(actor(U.lead, ['hr:recruiter', OVERRIDE]));
        // The worker sits in the squad, which the subject (20) now leads; the worker holds casework and the override.
        unit(UNIT.squad).leader_id = U.subject;
        placeIn(U.worker, UNIT.squad);
        const holder = actor(U.worker, ['hr:recruiter', OVERRIDE]);
        for (const scope of ['chain', 'direct']) {
            if (scope === 'direct') setScope('direct');
            const row = await recusalOf(holder);
            expect(row.withheld).toBe(true);
            expect(row.recusal).toEqual({ kind: 'conduct', ladderStage: 'reported', referred: false, why: ['chain'] });
            expect(JSON.stringify(row.recusal)).toBe(JSON.stringify(over.recusal));
        }
    });

    it('the viewer leads the subject\'s unit: `chain`, no unit, no word of leading', async () => {
        const row = await recusalOf(actor(U.lead, ['hr:recruiter', OVERRIDE]));
        expect(row.recusal?.why).toEqual(['chain']);
        expect(JSON.stringify(row.recusal)).not.toMatch(/lead|unit|squad|\d{3}/i);
        expect(units().filter((u) => u.leader_id === U.lead).map((u) => u.id)).toEqual([UNIT.squad]);
    });
});
