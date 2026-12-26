import { describe, it, expect } from 'vitest';

// =============================================================================
// The shared checker (lib/structure/requirements.ts): a member's facts × a position's bar → met / of / gaps.
// ADVICE ONLY: it ranks and warns, and nothing that calls it refuses anybody. These are its cases.
// =============================================================================

import {
    ladderOf, daysServed, meetsPosition, parseRequirements, normaliseRankAbbreviation, requirementKey,
    POSITION_REQUIREMENTS_MAX, TENURE_DAYS_MAX, TENURE_DAYS_MIN, type MemberFacts, type PositionBar,
} from '../lib/structure/requirements';

const NOW = Date.UTC(2026, 9, 3, 12, 0, 0);
const DAY = 86_400_000;
const ladder = ladderOf([{ id: 3, sortOrder: 30 }, { id: 1, sortOrder: 10 }, { id: 2, sortOrder: 20 }]);
const member = (over: Partial<MemberFacts> = {}): MemberFacts => ({
    userId: 1, unitId: 10, rankId: 2, certificationIds: new Set([100]), specialisationIds: new Set([200]),
    serviceStart: new Date(NOW - 45 * DAY).toISOString(), ...over,
});
const bar = (over: Partial<PositionBar> = {}): PositionBar => ({ unitId: null, minRankId: null, requirements: [], ...over });

describe('the ladder', () => {
    it('is most senior first, by sort order then id (legacy ranks all sat at 0)', () => {
        expect([...ladder.entries()]).toEqual([[1, 0], [2, 1], [3, 2]]);
        const tied = ladderOf([{ id: 9, sortOrder: 0 }, { id: 4, sortOrder: 0 }, { id: 6, sortOrder: null }]);
        expect([...tied.keys()]).toEqual([4, 6, 9]);
    });
});

describe('days served', () => {
    it('whole days, never negative, null when unknown', () => {
        expect(daysServed(new Date(NOW - 45 * DAY - 1000).toISOString(), NOW)).toBe(45);
        expect(daysServed(new Date(NOW + 5 * DAY).toISOString(), NOW)).toBe(0);
        expect(daysServed(null, NOW)).toBeNull();
        expect(daysServed('not a date', NOW)).toBeNull();
    });
});

describe('meetsPosition', () => {
    it('an empty bar is met by everybody (0 of 0)', () => {
        expect(meetsPosition(member(), bar(), ladder, NOW)).toEqual({ met: 0, of: 0, meets: true, gaps: [] });
    });

    it('the unit is the member\'s own unit (a sub-unit is not the unit)', () => {
        expect(meetsPosition(member({ unitId: 10 }), bar({ unitId: 10 }), ladder, NOW).meets).toBe(true);
        expect(meetsPosition(member({ unitId: 11 }), bar({ unitId: 10 }), ladder, NOW).gaps).toEqual([{ kind: 'unit', unitId: 10 }]);
        expect(meetsPosition(member({ unitId: null }), bar({ unitId: 10 }), ladder, NOW).meets).toBe(false);
    });

    it('the minimum rank is met by that rank or a more senior one; no rank, or a rank off the ladder, falls short', () => {
        expect(meetsPosition(member({ rankId: 2 }), bar({ minRankId: 2 }), ladder, NOW).meets).toBe(true);
        expect(meetsPosition(member({ rankId: 1 }), bar({ minRankId: 2 }), ladder, NOW).meets).toBe(true);
        expect(meetsPosition(member({ rankId: 3 }), bar({ minRankId: 2 }), ladder, NOW).gaps).toEqual([{ kind: 'rank', minRankId: 2, rankId: 3 }]);
        expect(meetsPosition(member({ rankId: null }), bar({ minRankId: 2 }), ladder, NOW).meets).toBe(false);
        expect(meetsPosition(member({ rankId: 99 }), bar({ minRankId: 2 }), ladder, NOW).meets).toBe(false);
        // a minimum the ladder does not know is never met (nobody is "at least" an unknown rank)
        expect(meetsPosition(member({ rankId: 1 }), bar({ minRankId: 98 }), ladder, NOW).meets).toBe(false);
    });

    it('certifications and specialisations by holding them; service time by whole days', () => {
        const b = bar({ requirements: [{ kind: 'certification', certificationId: 100 }, { kind: 'specialisation', specialisationId: 201 }, { kind: 'tenure_days', days: 60 }] });
        const r = meetsPosition(member(), b, ladder, NOW);
        expect(r).toEqual({
            met: 1, of: 3, meets: false,
            gaps: [{ kind: 'specialisation', specialisationId: 201 }, { kind: 'tenure_days', days: 60, served: 45 }],
        });
        expect(meetsPosition(member({ serviceStart: null }), bar({ requirements: [{ kind: 'tenure_days', days: 1 }] }), ladder, NOW).gaps)
            .toEqual([{ kind: 'tenure_days', days: 1, served: null }]);
        expect(meetsPosition(member(), bar({ requirements: [{ kind: 'tenure_days', days: 45 }] }), ladder, NOW).meets).toBe(true);
    });

    it('counts every part once: unit, rank and each row', () => {
        const r = meetsPosition(member({ unitId: 11 }), bar({ unitId: 10, minRankId: 1, requirements: [{ kind: 'certification', certificationId: 100 }] }), ladder, NOW);
        expect(r.of).toBe(3);
        expect(r.met).toBe(1);
    });
});

// A certificate held but past its refresh interval is a gap that reads "needs review", counted as unmet wherever
// requirements are checked, and still only advice: the member keeps it, nothing refuses.
describe('a held, stale certificate', () => {
    const b = bar({ requirements: [{ kind: 'certification', certificationId: 100 }, { kind: 'specialisation', specialisationId: 200 }] });

    it('is an unmet gap marked stale, counted as short', () => {
        const r = meetsPosition(member({ staleCertificationIds: new Set([100]) }), b, ladder, NOW);
        expect(r).toEqual({ met: 1, of: 2, meets: false, gaps: [{ kind: 'certification', certificationId: 100, stale: true }] });
    });

    it('a current holding meets it; a certificate not held is the plain gap, never stale', () => {
        expect(meetsPosition(member({ staleCertificationIds: new Set() }), b, ladder, NOW)).toEqual({ met: 2, of: 2, meets: true, gaps: [] });
        expect(meetsPosition(member(), b, ladder, NOW).meets).toBe(true);
        // stale names a certificate the member does not hold: the gap is "not held", not "needs review".
        expect(meetsPosition(member({ certificationIds: new Set(), staleCertificationIds: new Set([100]) }), b, ladder, NOW).gaps)
            .toEqual([{ kind: 'certification', certificationId: 100 }]);
    });

    it('advises only: the answer is a count and gaps, with nothing that refuses or revokes', () => {
        const facts = member({ staleCertificationIds: new Set([100]) });
        const r = meetsPosition(facts, b, ladder, NOW);
        expect(Object.keys(r).sort()).toEqual(['gaps', 'meets', 'met', 'of']);
        // The member keeps the certificate: the checker never changes their facts.
        expect([...facts.certificationIds]).toEqual([100]);
    });
});

describe('parseRequirements — refused, never repaired', () => {
    it('takes the three kinds', () => {
        expect(parseRequirements([
            { kind: 'certification', certificationId: 1 }, { kind: 'specialisation', specialisationId: 2 }, { kind: 'tenure_days', days: 30 },
        ])).toEqual([{ kind: 'certification', certificationId: 1 }, { kind: 'specialisation', specialisationId: 2 }, { kind: 'tenure_days', days: 30 }]);
        expect(parseRequirements([])).toEqual([]);
    });

    it('drops the extra fields a client sends (only the kind\'s own field is kept)', () => {
        expect(parseRequirements([{ kind: 'certification', certificationId: 1, organization_id: 'x', tenure_days: 5 }])).toEqual([{ kind: 'certification', certificationId: 1 }]);
    });

    it('refuses what is not a requirement list', () => {
        expect(() => parseRequirements(null)).toThrow('Requirements must be a list.');
        expect(() => parseRequirements({ 0: {} })).toThrow('Requirements must be a list.');
        for (const bad of [{ kind: 'rank', rankId: 1 }, { kind: 'certification', certificationId: '1' }, { kind: 'certification', certificationId: 0 },
            { kind: 'specialisation' }, { kind: 'tenure_days', days: 1.5 }, null, 'x']) {
            expect(() => parseRequirements([bad]), JSON.stringify(bad)).toThrow('A requirement is a certification, a specialisation or a number of days.');
        }
        expect(() => parseRequirements([{ kind: 'tenure_days', days: TENURE_DAYS_MIN - 1 }])).toThrow('Time in the org is 1 to 3650 days.');
        expect(() => parseRequirements([{ kind: 'tenure_days', days: TENURE_DAYS_MAX + 1 }])).toThrow('Time in the org is 1 to 3650 days.');
        expect(() => parseRequirements([{ kind: 'tenure_days', days: 5 }, { kind: 'tenure_days', days: 6 }])).toThrow('A requirement is listed twice.');
        expect(() => parseRequirements(Array.from({ length: POSITION_REQUIREMENTS_MAX + 1 }, (_, i) => ({ kind: 'certification', certificationId: i + 1 }))))
            .toThrow('A position can have at most 20 requirements.');
    });

    it('one key per target (017\'s unique indexes)', () => {
        expect(requirementKey({ kind: 'certification', certificationId: 4 })).toBe('certification:4');
        expect(requirementKey({ kind: 'specialisation', specialisationId: 4 })).toBe('specialisation:4');
        expect(requirementKey({ kind: 'tenure_days', days: 4 })).toBe(requirementKey({ kind: 'tenure_days', days: 9 }));
    });
});

describe('normaliseRankAbbreviation', () => {
    it('trims; empty or null clears; undefined is "not sent"', () => {
        expect(normaliseRankAbbreviation('  Lt Cdr  ')).toBe('Lt Cdr');
        expect(normaliseRankAbbreviation('   ')).toBeNull();
        expect(normaliseRankAbbreviation(null)).toBeNull();
        expect(normaliseRankAbbreviation(undefined)).toBeUndefined();
    });

    it('refuses over 8 characters (counted as characters, not UTF-16 units), a control character, or not text', () => {
        expect(normaliseRankAbbreviation('Lieutena')).toBe('Lieutena');
        expect(() => normaliseRankAbbreviation('Lieutenan')).toThrow('A short name is at most 8 characters.');
        expect(normaliseRankAbbreviation('🚀🚀🚀🚀🚀🚀🚀🚀')).toBe('🚀🚀🚀🚀🚀🚀🚀🚀');
        for (const c of ['\u0000', '\u0007', '\u001f', '\u007f', '\u0085', '\u009f']) {
            expect(() => normaliseRankAbbreviation(`L${c}t`), JSON.stringify(c)).toThrow('A short name cannot hold a control character.');
        }
        expect(() => normaliseRankAbbreviation(8)).toThrow('A short name is text.');
    });
});
