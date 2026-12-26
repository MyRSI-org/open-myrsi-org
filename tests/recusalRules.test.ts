// lib/recusal.ts: each reason, the chain both ways, cycle-safe, no same-unit rule, and the override never covering a
// party. Each rule's test was proved red with the rule undone.
import { describe, it, expect } from 'vitest';
import { recusalReasons, overrideCovers, isParty, RECUSAL_CODES, type RecusalContext, type RecusalRelations } from '../lib/recusal';

// The org: Command (1, led by 10) › Wing (2, led by 20) › Squadron (3, led by 30). Logistics (4, led by 40) beside Wing.
const UNITS = [
    { id: 1, parentUnitId: null, leaderId: 10 },
    { id: 2, parentUnitId: 1, leaderId: 20 },
    { id: 3, parentUnitId: 2, leaderId: 30 },
    { id: 4, parentUnitId: 1, leaderId: 40 },
];
// Members: 10, 20, 30, 40 are the leads (each in the unit they lead); 31 and 32 are Squadron; 41 Logistics; 99 no unit.
const UNIT_OF = new Map<number, number | null>([[10, 1], [20, 2], [30, 3], [31, 3], [32, 3], [40, 4], [41, 4], [99, null]]);
const REL: RecusalRelations = { units: UNITS, unitOf: UNIT_OF };
const ctx = (over: Partial<RecusalContext> = {}): RecusalContext => ({ subjectId: 31, statementAuthorIds: [], namedIds: [], ...over });
const codes = (m: Map<number, { code: string }[]>, id: number): string[] => (m.get(id) ?? []).map((r) => r.code);

describe('each reason', () => {
    it('the subject', () => {
        expect(codes(recusalReasons(ctx(), [31], REL), 31)).toEqual(['subject']);
    });
    it('the complainant', () => {
        expect(codes(recusalReasons(ctx({ complainantId: 41 }), [41], REL), 41)).toEqual(['complainant']);
    });
    it('a statement author and a member named in a statement', () => {
        const m = recusalReasons(ctx({ statementAuthorIds: [41], namedIds: [99] }), [41, 99], REL);
        expect(codes(m, 41)).toEqual(['statement_author']);
        expect(codes(m, 99)).toEqual(['named']);
    });
    it('whoever made the decision being appealed', () => {
        expect(codes(recusalReasons(ctx({ appealedDeciderId: 41 }), [41], REL), 41)).toEqual(['appealed_decider']);
    });
    it("a caller's own relation, with its words", () => {
        const m = recusalReasons(ctx({ extra: [{ memberId: 41, reason: 'Advocate' }, { memberId: 99, reason: 'Referrer' }] }), [41, 99], REL);
        expect(m.get(41)).toEqual([{ code: 'extra', note: 'Advocate' }]);
        expect(m.get(99)).toEqual([{ code: 'extra', note: 'Referrer' }]);
    });
    it('a member with no relation is keyed with no reasons; every candidate once, in order', () => {
        const m = recusalReasons(ctx(), [41, 99, 41], REL);
        expect([...m.keys()]).toEqual([41, 99]);
        expect(m.get(41)).toEqual([]);
        expect(m.get(99)).toEqual([]);
    });
    it('reasons accumulate in the fixed order', () => {
        const m = recusalReasons(ctx({ complainantId: 20, statementAuthorIds: [20], namedIds: [20], appealedDeciderId: 20,
            extra: [{ memberId: 20, reason: 'x' }] }), [20], REL);
        expect(codes(m, 20)).toEqual(['complainant', 'statement_author', 'named', 'commands_subject', 'appealed_decider', 'extra']);
        expect([...RECUSAL_CODES]).toEqual(['subject', 'complainant', 'statement_author', 'named', 'commands_subject',
            'commanded_by_subject', 'appealed_decider', 'extra']);
    });
});

describe('the chain of command, both ways', () => {
    it("a lead at or above the subject's unit commands the subject (each lead up the tree, naming their unit)", () => {
        const m = recusalReasons(ctx(), [30, 20, 10, 40], REL);
        expect(m.get(30)).toEqual([{ code: 'commands_subject', unitId: 3 }]);
        expect(m.get(20)).toEqual([{ code: 'commands_subject', unitId: 2 }]);
        expect(m.get(10)).toEqual([{ code: 'commands_subject', unitId: 1 }]);
        expect(m.get(40), "a lead of a sibling branch is not in the subject's chain").toEqual([]);
    });
    it("the subject commands a member at or below the subject's lead seat", () => {
        const m = recusalReasons(ctx({ subjectId: 20 }), [30, 31, 41, 99, 10], REL);
        expect(m.get(30)).toEqual([{ code: 'commanded_by_subject', unitId: 2 }]);
        expect(m.get(31)).toEqual([{ code: 'commanded_by_subject', unitId: 2 }]);
        expect(m.get(41), 'another branch').toEqual([]);
        expect(m.get(99), 'no unit').toEqual([]);
        expect(m.get(10)).toEqual([{ code: 'commands_subject', unitId: 1 }]);
    });
    it('a subject in no unit has no chain above; the subject leading nothing commands nobody', () => {
        const m = recusalReasons(ctx({ subjectId: 99 }), [10, 20, 31], REL);
        expect([...m.values()].every((r) => r.length === 0)).toBe(true);
        expect(recusalReasons(ctx({ subjectId: 31 }), [32], REL).get(32)).toEqual([]);
    });
});

describe('no same-unit rule', () => {
    it("sharing the subject's unit, or being led by the same lead, recuses nobody", () => {
        const m = recusalReasons(ctx({ subjectId: 31 }), [32], REL);
        expect(m.get(32)).toEqual([]);
        const m2 = recusalReasons(ctx({ subjectId: 41 }), [31, 32], REL);
        expect(m2.get(31)).toEqual([]);
    });
});

describe('cycle-safe', () => {
    it('a parent cycle ends the walk (no hang, no throw) and still finds a lead on it', () => {
        const cyc = [
            { id: 1, parentUnitId: 3, leaderId: 10 },
            { id: 2, parentUnitId: 1, leaderId: 20 },
            { id: 3, parentUnitId: 2, leaderId: 30 },
            { id: 5, parentUnitId: 5, leaderId: 50 },
        ];
        const unitOf = new Map<number, number | null>([[31, 3], [10, 1], [20, 2], [50, 5], [51, 5]]);
        const m = recusalReasons(ctx({ subjectId: 31 }), [10, 20, 50], { units: cyc, unitOf });
        expect(m.get(10)).toEqual([{ code: 'commands_subject', unitId: 1 }]);
        expect(m.get(20)).toEqual([{ code: 'commands_subject', unitId: 2 }]);
        expect(m.get(50)).toEqual([]);
        const self = recusalReasons(ctx({ subjectId: 51 }), [50], { units: cyc, unitOf });
        expect(self.get(50)).toEqual([{ code: 'commands_subject', unitId: 5 }]);
    });
});

describe('strict: never "not recused" for what could not be read', () => {
    it("throws when the subject's or a candidate's unit was not read", () => {
        expect(() => recusalReasons(ctx({ subjectId: 77 }), [10], REL)).toThrow(/unit of member 77/);
        expect(() => recusalReasons(ctx(), [78], REL)).toThrow(/unit of member 78/);
    });
    it("throws when the subject's unit, a candidate's unit, or a parent on the walk up is not in units", () => {
        // Command (1, lead 10) is missing: the walk up from the subject's Squadron reaches it and cannot read it.
        const noCommand = UNITS.filter((u) => u.id !== 1);
        expect(() => recusalReasons(ctx(), [10, 20], { units: noCommand, unitOf: UNIT_OF })).toThrow(/unit 1 was not read/);
        expect(() => recusalReasons(ctx(), [10, 20], { units: [], unitOf: UNIT_OF })).toThrow(/unit 3 was not read/);
        // The subject is in no unit; the candidate's own unit (Logistics, 4) was not read.
        const noLogistics = UNITS.filter((u) => u.id !== 4);
        expect(() => recusalReasons(ctx({ subjectId: 99 }), [41], { units: noLogistics, unitOf: UNIT_OF })).toThrow(/unit 4 was not read/);
        // Every unit the walks reach was read: a missing unit elsewhere in the org decides nothing.
        expect(recusalReasons(ctx(), [20], { units: noLogistics, unitOf: UNIT_OF }).get(20)).toEqual([{ code: 'commands_subject', unitId: 2 }]);
    });
    it('throws on a context with no subject or a candidate that is not an id', () => {
        expect(() => recusalReasons({ ...ctx(), subjectId: 0 }, [10], REL)).toThrow(/subjectId/);
        expect(() => recusalReasons(ctx(), [Number.NaN], REL)).toThrow(/candidate/);
    });
});

describe('the override never covers a party', () => {
    it('the subject and the complainant are parties; every other reason is covered', () => {
        const m = recusalReasons(ctx({ complainantId: 41, statementAuthorIds: [99], appealedDeciderId: 32 }), [31, 41, 99, 30, 32], REL);
        expect(isParty(m.get(31)!)).toBe(true);
        expect(overrideCovers(m.get(31)!)).toBe(false);
        expect(isParty(m.get(41)!)).toBe(true);
        expect(overrideCovers(m.get(41)!)).toBe(false);
        expect(overrideCovers(m.get(99)!)).toBe(true);
        expect(overrideCovers(m.get(30)!)).toBe(true);
        expect(overrideCovers(m.get(32)!)).toBe(true);
        expect(overrideCovers([]), 'nothing to override').toBe(false);
    });
});
