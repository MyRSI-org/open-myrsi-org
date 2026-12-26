// lib/justice.ts's pure rules: the turn plans for both modes, a challenge and an appeal; the remedies per kind and
// finding; the lapse; the pause and the shift on resume; the reference; and the refusals in words (British, sentence
// case, no em dash). Each expectation fails if its rule is undone.
import { describe, it, expect } from 'vitest';
import {
    turnPlan, HEARING_MODES, JUSTICE_CASE_KINDS, STATEMENT_ROLES, CASE_TURN, TURN_HOURS, ANSWER_MIN_HOURS, sanctionsFor,
    JUDGMENT_FINDINGS, lapseOutcome, LAPSE_WORDS, pauseCovers, resumeShift, caseRef, JUSTICE_WORDS, JUSTICE_REFUSALS,
    noBenchWords, notYourTurnWords, END_REASON_WORDS, EDIT_MINUTES, LAPSE_DAYS, type PlannedTurn, type JusticeCaseKind,
} from '../lib/justice';
import { HR_SANCTION_KINDS, SANCTION_KINDS } from '../lib/sanctions';

const roles = (plan: readonly PlannedTurn[]) => plan.map((t) => t.roles.join('|'));
const holders = (plan: readonly PlannedTurn[]) => plan.map((t) => t.holder);
const PERSONAL: JusticeCaseKind[] = ['contested_conduct', 'member_dispute', 'office_removal'];

describe('turnPlan', () => {
    it('a Court: the case, the member or their Advocate, the called member, the reply, the bench', () => {
        for (const kind of PERSONAL) {
            const plan = turnPlan('court', kind, true, false);
            expect(roles(plan), kind).toEqual(['case', 'member|advocate', 'called', 'reply', 'bench']);
            expect(holders(plan), kind).toEqual(['putter', 'accused', 'called', 'putter', 'bench']);
            expect(plan.map((t) => t.turn)).toEqual([1, 2, 3, 4, 5]);
        }
        expect(roles(turnPlan('court', 'contested_conduct', false, false))).toEqual(['case', 'member|advocate', 'reply', 'bench']);
    });

    it('a Tribunal: the case, the member, the called member; no Advocate, no reply, no bench turn', () => {
        for (const kind of PERSONAL) {
            expect(roles(turnPlan('tribunal', kind, true, false)), kind).toEqual(['case', 'member', 'called']);
            expect(roles(turnPlan('tribunal', kind, false, false)), kind).toEqual(['case', 'member']);
        }
    });

    it("The accused's answer is the one answer window, at least 72 hours", () => {
        const plan = turnPlan('court', 'contested_conduct', true, false);
        expect(plan.filter((t) => t.answer).map((t) => t.turn)).toEqual([2]);
        expect(plan[1].minHours).toBe(ANSWER_MIN_HOURS);
        for (const t of plan.filter((x) => !x.answer)) expect(t.minHours).toBe(TURN_HOURS);
        expect(ANSWER_MIN_HOURS).toBe(72);
        expect(TURN_HOURS).toBe(72);
    });

    it('a challenge names no accused: the side that decided answers, with no call', () => {
        expect(roles(turnPlan('court', 'order_or_election', true, false))).toEqual(['case', 'answer', 'reply', 'bench']);
        expect(roles(turnPlan('tribunal', 'order_or_election', true, false))).toEqual(['case', 'answer']);
        expect(holders(turnPlan('tribunal', 'order_or_election', false, false))).toEqual(['putter', 'respondent']);
    });

    it('an appeal is heard on the record: the grounds, the answer, and in a Court the reply and the bench', () => {
        for (const kind of JUSTICE_CASE_KINDS) {
            for (const called of [true, false]) {
                expect(roles(turnPlan('court', kind, called, true)), kind).toEqual(['case', 'answer', 'reply', 'bench']);
                expect(roles(turnPlan('tribunal', kind, called, true)), kind).toEqual(['case', 'answer']);
                expect(turnPlan('court', kind, called, true).some((t) => t.answer)).toBe(false);
            }
        }
    });

    it('every plan fits the turn CHECK and uses only statement roles; proceed is never a turn of its own', () => {
        for (const mode of HEARING_MODES) for (const kind of JUSTICE_CASE_KINDS) for (const c of [true, false]) for (const a of [true, false]) {
            const plan = turnPlan(mode, kind, c, a);
            expect(plan.length).toBeGreaterThanOrEqual(2);
            expect(plan.length).toBeLessThanOrEqual(CASE_TURN.max);
            for (const t of plan) {
                for (const r of t.roles) expect(STATEMENT_ROLES).toContain(r);
                expect(t.roles).not.toContain('proceed');
            }
        }
    });
});

describe('sanctionsFor', () => {
    it('only Proven carries remedies: Not proven and Proven, no sanction carry none', () => {
        for (const kind of PERSONAL) {
            expect(sanctionsFor(kind, 'not_proven')).toEqual([]);
            expect(sanctionsFor(kind, 'proven_no_sanction')).toEqual([]);
        }
        expect(sanctionsFor('order_or_election', 'not_proven', 'order')).toEqual([]);
        expect(sanctionsFor('order_or_election', 'proven_no_sanction', 'election')).toEqual([]);
    });

    it("conduct, a dispute and a removal offer People Ops' seven personal sanctions; a removal has its seat ticked", () => {
        for (const kind of PERSONAL) {
            const offers = sanctionsFor(kind, 'proven');
            expect(offers.map((o) => o.kind), kind).toEqual([...HR_SANCTION_KINDS]);
            expect(offers.filter((o) => o.preselected).map((o) => o.kind), kind).toEqual(kind === 'office_removal' ? ['seat_removal'] : []);
        }
    });

    it('a challenge offers only its own revoke or void, and must say which it is', () => {
        expect(sanctionsFor('order_or_election', 'proven', 'order')).toEqual([{ kind: 'order_revoke', preselected: false }]);
        expect(sanctionsFor('order_or_election', 'proven', 'election')).toEqual([{ kind: 'election_void', preselected: false }]);
        expect(() => sanctionsFor('order_or_election', 'proven')).toThrow();
    });

    it("every offer is a tracker kind, and never an appeal's undo (reseat, ban review, rank restore, refund)", () => {
        for (const kind of JUSTICE_CASE_KINDS) for (const f of JUDGMENT_FINDINGS) {
            for (const o of sanctionsFor(kind, f, 'order')) {
                expect(SANCTION_KINDS).toContain(o.kind);
                expect(['reseat', 'ban_review', 'rank_restore', 'fine_refund']).not.toContain(o.kind);
            }
        }
    });
});

describe('lapseOutcome', () => {
    it('a first hearing lapses not proven, with no appeal outcome', () => {
        expect(lapseOutcome(null)).toEqual({ finding: 'not_proven', appealOutcome: null, words: LAPSE_WORDS.hearing });
        expect(LAPSE_WORDS.hearing).toContain(`${LAPSE_DAYS} days`);
    });
    it("an appeal lapses the accused's way: a judgment against them is replaced, one for them upheld", () => {
        expect(lapseOutcome({ finding: 'proven' })).toEqual({ finding: 'not_proven', appealOutcome: 'replaced', words: 'Lapsed on appeal: not proven.' });
        expect(lapseOutcome({ finding: 'proven_no_sanction' }).appealOutcome).toBe('replaced');
        expect(lapseOutcome({ finding: 'not_proven' })).toEqual({ finding: 'not_proven', appealOutcome: 'upheld', words: LAPSE_WORDS.appealUpheld });
    });
});

describe('the pause and the resume', () => {
    const now = '2026-10-17T12:00:00.000Z';
    it('every hearing pauses, and every case whose appeal window is still open', () => {
        expect(pauseCovers({ state: 'hearing', appealDueAt: null }, now)).toBe(true);
        expect(pauseCovers({ state: 'decided', appealDueAt: '2026-10-20T00:00:00.000Z' }, now)).toBe(true);
        expect(pauseCovers({ state: 'concluded', appealDueAt: '2026-10-20T00:00:00.000Z' }, now)).toBe(true);
        expect(pauseCovers({ state: 'decided', appealDueAt: '2026-10-17T12:00:00.000Z' }, now)).toBe(false);
        expect(pauseCovers({ state: 'decided', appealDueAt: null }, now)).toBe(false);
        expect(pauseCovers({ state: 'lapsed', appealDueAt: null }, now)).toBe(false);
        expect(pauseCovers({ state: 'withdrawn', appealDueAt: null }, now)).toBe(false);
    });
    it('a resume moves each clock on by the paused time, never back, and leaves an unset clock unset', () => {
        const paused = '2026-10-01T00:00:00.000Z';
        expect(resumeShift('2026-10-10T00:00:00.000Z', paused, '2026-10-03T12:00:00.000Z')).toBe('2026-10-12T12:00:00.000Z');
        expect(resumeShift('2026-10-10T00:00:00.000Z', paused, paused)).toBe('2026-10-10T00:00:00.000Z');
        expect(resumeShift('2026-10-10T00:00:00.000Z', paused, '2026-09-30T00:00:00.000Z')).toBe('2026-10-10T00:00:00.000Z');
        expect(resumeShift(null, paused, '2026-10-03T12:00:00.000Z')).toBeNull();
        expect(() => resumeShift('not a date', paused, now)).toThrow();
    });
});

describe('caseRef', () => {
    it('the year and its number, at least two digits', () => {
        expect(caseRef(2026, 4)).toBe('2026-04');
        expect(caseRef(2026, 12)).toBe('2026-12');
        expect(caseRef(2027, 123)).toBe('2027-123');
    });
    it('refuses what the reference CHECK refuses', () => {
        expect(() => caseRef(1999, 1)).toThrow();
        expect(() => caseRef(10000, 1)).toThrow();
        expect(() => caseRef(2026, 0)).toThrow();
        expect(() => caseRef(2026, 1.5)).toThrow();
    });
});

describe('the words', () => {
    const all = [
        ...JUSTICE_REFUSALS.map((c) => JUSTICE_WORDS[c].words), ...Object.values(LAPSE_WORDS), ...Object.values(END_REASON_WORDS),
        noBenchWords('hr'), noBenchWords('appeal'), noBenchWords('party'), notYourTurnWords('the bench'),
    ];
    it('every refusal has words and an HTTP status', () => {
        expect(Object.keys(JUSTICE_WORDS).sort()).toEqual([...JUSTICE_REFUSALS].sort());
        for (const c of JUSTICE_REFUSALS) expect([400, 403, 404, 409]).toContain(JUSTICE_WORDS[c].status);
    });
    it('sentence case, no em dash, British spelling', () => {
        for (const w of all) {
            expect(w, w).toMatch(/^[A-Z]/);
            expect(w, w).not.toMatch(/[—–]|--/);
            expect(w, w).not.toMatch(/\b\w+(?:iz(?:e|es|ed|ing)|ization)\b|\b(?:color|favor|honor|center|license|judgement)\b/i);
            for (const sentence of w.split(/(?<=\.) /)) {
                for (const word of sentence.split(' ').slice(1)) {
                    if (/^[A-Z]/.test(word)) expect(['People', 'Ops', 'Justice', 'Government'], w).toContain(word.replace(/[.,:]$/, ''));
                }
            }
        }
        expect(JUSTICE_REFUSALS.every((c) => JUSTICE_WORDS[c].words.endsWith('.'))).toBe(true);
    });
    it('NO_BENCH says where the case stays; NOT_YOUR_TURN says whose turn it is; EDIT_WINDOW says the window', () => {
        expect(noBenchWords('hr')).toBe('Not enough judges without a conflict to hear this case. It stays with People Ops.');
        expect(noBenchWords('appeal')).toBe('Not enough judges without a conflict to hear this case. The judgment stands.');
        for (const b of ['subject', 'party', 'seat'] as const) expect(noBenchWords(b)).toBe("Not enough judges without a conflict to hear this case. It can't be heard.");
        expect(notYourTurnWords('the bench')).toBe("It's not your turn. Waiting on: the bench.");
        expect(JUSTICE_WORDS.EDIT_WINDOW.words).toBe(`A statement can be changed for ${EDIT_MINUTES} minutes. Add a new one instead.`);
        expect(END_REASON_WORDS.member_left).toBe('Ended: the member left');
    });
});
