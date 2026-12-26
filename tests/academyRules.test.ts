// lib/academy.ts's pure rules. The five publish checks (an assessment's lessons and links "not needed"), the recommend
// predicate (the server's acceptance and the grid's count, one function), a course's duration with untimed lessons (it
// says what it could not sum), a course's stage, and the note bounds.
import { describe, it, expect } from 'vitest';
import {
    ACADEMY_WORDS, LESSON_NOTE_MAX, NOT_NEEDED_WORDS, PUBLISH_CHECK_KEYS, PUBLISH_CHECK_LABELS, VERDICT_NOTE_MAX,
    courseDuration, courseStage, durationWords, minutesWords, noteFits, outstandingCompetencies, passesPublishChecks,
    publishChecks, publishRefusalWords, readyToRecommend, type PublishCheckInput, type RecommendInput,
} from '../lib/academy';

const lesson = (id: number, outcomeIds: number[] = [1]) => ({ id, title: `Lesson ${id}`, outcomeIds });
/** A cohort course passing all five. */
const GOOD: PublishCheckInput = {
    delivery: 'cohort',
    modules: [{ lessons: [lesson(10), lesson(11, [1, 2])] }],
    outcomes: [{ id: 1, required: true }, { id: 2, required: false }],
    instructors: [{ qualified: false }, { qualified: true }],
    certificate: { exists: true },
};
const stateOf = (c: PublishCheckInput) => Object.fromEntries(publishChecks(c).map((k) => [k.key, k.state]));

describe('publishChecks: the same five, in the card order', () => {
    it('a complete course passes all five', () => {
        const checks = publishChecks(GOOD);
        expect(checks.map((k) => k.key)).toEqual([...PUBLISH_CHECK_KEYS]);
        expect(checks.every((k) => k.state === 'pass')).toBe(true);
        expect(passesPublishChecks(checks)).toBe(true);
        expect(publishRefusalWords(checks)).toBeNull();
        expect(Object.keys(PUBLISH_CHECK_LABELS)).toEqual([...PUBLISH_CHECK_KEYS]);
    });

    it('1: a module with a lesson in it (modules with no lessons fail)', () => {
        expect(stateOf({ ...GOOD, modules: [] }).lessons).toBe('fail');
        expect(stateOf({ ...GOOD, modules: [{ lessons: [] }] }).lessons).toBe('fail');
    });

    it('2: a REQUIRED competency (an optional one alone fails)', () => {
        expect(stateOf({ ...GOOD, outcomes: [{ id: 1, required: false }] }).competency).toBe('fail');
        expect(stateOf({ ...GOOD, outcomes: [] }).competency).toBe('fail');
    });

    it('3: an assigned instructor who can run it (assigned but unqualified fails)', () => {
        expect(stateOf({ ...GOOD, instructors: [{ qualified: false }] }).instructor).toBe('fail');
        expect(stateOf({ ...GOOD, instructors: [] }).instructor).toBe('fail');
    });

    it('4: every lesson linked to a competency of this course, naming the ones that are not', () => {
        const c = { ...GOOD, modules: [{ lessons: [lesson(10), lesson(11, []), lesson(12, [99])] }] };
        const linked = publishChecks(c).find((k) => k.key === 'linked');
        expect(linked).toEqual({ key: 'linked', state: 'fail', unlinked: ['Lesson 11', 'Lesson 12'] });
        expect(publishRefusalWords(publishChecks(c))).toBe(
            `${ACADEMY_WORDS.PUBLISH_CHECKS.words} every lesson must teach a competency (Lesson 11, Lesson 12).`);
    });

    it('5: the certificate it awards still exists (awarding none passes)', () => {
        expect(stateOf({ ...GOOD, certificate: { exists: false } }).certificate).toBe('fail');
        expect(stateOf({ ...GOOD, certificate: null }).certificate).toBe('pass');
    });

    it("an assessment: 1 and 4 are not needed, 2, 3 and 5 still refuse", () => {
        const a: PublishCheckInput = { ...GOOD, delivery: 'assessment', modules: [] };
        expect(stateOf(a)).toEqual({ lessons: 'not_needed', competency: 'pass', instructor: 'pass', linked: 'not_needed', certificate: 'pass' });
        expect(passesPublishChecks(publishChecks(a))).toBe(true);
        expect(NOT_NEEDED_WORDS).toBe('Not needed: just an assessment');
        const bad = publishChecks({ ...a, outcomes: [], instructors: [], certificate: { exists: false } });
        expect(bad.filter((k) => k.state === 'fail').map((k) => k.key)).toEqual(['competency', 'instructor', 'certificate']);
    });

    it('the refusal names each failing check, in order', () => {
        const none = publishChecks({ delivery: 'cohort', modules: [], outcomes: [], instructors: [], certificate: { exists: false } });
        expect(passesPublishChecks(none)).toBe(false);
        expect(publishRefusalWords(none)).toBe("This course can't be published yet: it needs a module with a lesson in it; "
            + 'it needs a required competency; it needs an instructor who can run it; the certification it awards no longer exists.');
    });
});

const enr = (over: Partial<RecommendInput> = {}): RecommendInput => ({
    status: 'in_progress', recommendedAt: null, attendance: null,
    verdicts: [{ outcomeId: 1, verdict: 'competent' }, { outcomeId: 2, verdict: 'competent' }], ...over,
});

describe('readyToRecommend: the one predicate', () => {
    it('competent in every required competency, on the run, not yet recommended', () => {
        expect(readyToRecommend(enr(), [1, 2])).toBe(true);
        expect(readyToRecommend(enr({ status: 'enrolled' }), [1, 2])).toBe(true);
    });
    it('a required competency not yet competent (or not yet assessed) refuses', () => {
        expect(readyToRecommend(enr({ verdicts: [{ outcomeId: 1, verdict: 'competent' }, { outcomeId: 2, verdict: 'not_yet_competent' }] }), [1, 2])).toBe(false);
        expect(readyToRecommend(enr({ verdicts: [{ outcomeId: 1, verdict: 'competent' }] }), [1, 2])).toBe(false);
        expect(outstandingCompetencies([1, 2, 3], enr().verdicts)).toEqual([3]);
    });
    it('an optional competency does not hold it back', () => {
        expect(readyToRecommend(enr({ verdicts: [{ outcomeId: 1, verdict: 'competent' }, { outcomeId: 2, verdict: 'not_yet_competent' }] }), [1])).toBe(true);
    });
    it('withdrawn or completed, already recommended, or marked absent: not ready', () => {
        expect(readyToRecommend(enr({ status: 'withdrawn' }), [1, 2])).toBe(false);
        expect(readyToRecommend(enr({ status: 'completed' }), [1, 2])).toBe(false);
        expect(readyToRecommend(enr({ recommendedAt: '2026-10-01T00:00:00Z' }), [1, 2])).toBe(false);
        expect(readyToRecommend(enr({ attendance: 'absent' }), [1, 2])).toBe(false);
        for (const a of ['present', 'late', 'excused'] as const) expect(readyToRecommend(enr({ attendance: a }), [1, 2]), a).toBe(true);
    });
    it("the grid's count is the predicate over the roster", () => {
        const roster = [enr(), enr({ attendance: 'absent' }), enr({ verdicts: [] }), enr({ status: 'enrolled' })];
        expect(roster.filter((e) => readyToRecommend(e, [1, 2])).length).toBe(2);
    });
});

describe('courseDuration: summed, and says what it could not sum', () => {
    it('every lesson timed: the sum', () => {
        const d = courseDuration('cohort', [{ estimatedMinutes: 40 }, { estimatedMinutes: 120 }]);
        expect(d).toEqual({ kind: 'summed', minutes: 160 });
        expect(durationWords(d)).toBe('2h 40m');
    });
    it('an untimed lesson is counted as untimed, never as 0', () => {
        const d = courseDuration('self_paced', [{ estimatedMinutes: 40 }, { estimatedMinutes: null }, { estimatedMinutes: undefined }]);
        expect(d).toEqual({ kind: 'partial', minutes: 40, untimed: 2 });
        expect(durationWords(d)).toBe('At least 40m: 2 lessons have no time given');
        expect(durationWords({ kind: 'partial', minutes: 60, untimed: 1 })).toBe('At least 1h: 1 lesson has no time given');
    });
    it('no lesson timed: unknown, not 0', () => {
        const d = courseDuration('cohort', [{ estimatedMinutes: null }]);
        expect(d).toEqual({ kind: 'unknown', untimed: 1 });
        expect(durationWords(d)).not.toMatch(/\b0m\b/);
    });
    it('no lessons yet; an assessment has none to sum', () => {
        expect(courseDuration('cohort', [])).toEqual({ kind: 'no_lessons' });
        expect(courseDuration('assessment', [{ estimatedMinutes: 30 }])).toEqual({ kind: 'assessment' });
    });
    it('minutes in 13e\'s form', () => {
        expect([0, 18, 60, 160].map(minutesWords)).toEqual(['0m', '18m', '1h', '2h 40m']);
    });
});

describe('courseStage (moved from the client)', () => {
    const s = (status: 'scheduled' | 'in_progress' | 'completed' | 'cancelled', enrollmentCount: number, courseId = 'c') => ({ courseId, status, enrollmentCount });
    it('status maps to stage; published with someone on a live run is running', () => {
        expect(courseStage({ id: 'c', status: 'draft' }, [])).toBe('draft');
        expect(courseStage({ id: 'c', status: 'pending_approval' }, [])).toBe('review');
        expect(courseStage({ id: 'c', status: 'archived' }, [s('in_progress', 3)])).toBe('archived');
        expect(courseStage({ id: 'c', status: 'published' }, [s('scheduled', 0)])).toBe('published');
        expect(courseStage({ id: 'c', status: 'published' }, [s('scheduled', 2)])).toBe('running');
    });
    it("a finished or cancelled run, or another course's, does not make it running", () => {
        expect(courseStage({ id: 'c', status: 'published' }, [s('completed', 9), s('cancelled', 4), s('in_progress', 5, 'other')])).toBe('published');
    });
});

describe('the note bounds the CHECKs hold', () => {
    it('never blank, at most the bound in characters', () => {
        expect(noteFits('Missed the night lift', VERDICT_NOTE_MAX)).toBe(true);
        expect(noteFits('   ', VERDICT_NOTE_MAX)).toBe(false);
        expect(noteFits('', LESSON_NOTE_MAX)).toBe(false);
        expect(noteFits('é'.repeat(VERDICT_NOTE_MAX), VERDICT_NOTE_MAX)).toBe(true);
        expect(noteFits('x'.repeat(VERDICT_NOTE_MAX + 1), VERDICT_NOTE_MAX)).toBe(false);
    });

    it('blank is whitespace of any kind, not only spaces: the same characters the CHECKs read (review MEDIUM 2)', () => {
        // Tabs, line breaks, a no-break space, an ideographic space and a byte-order mark alone are blank.
        for (const s of ['\n\t\n', '\u00a0', ' \r\n ', '\u3000', '\ufeff', '\u2028\u2029', '\v\f']) expect(noteFits(s, LESSON_NOTE_MAX), JSON.stringify(s)).toBe(false);
        // A zero-width space is not whitespace to either side, so it is a (poor) note, not a blank one.
        expect(noteFits('\u200b', LESSON_NOTE_MAX)).toBe(true);
        expect(noteFits('\n\tSee the brief\n', LESSON_NOTE_MAX)).toBe(true);
        // Every character of the Basic Multilingual Plane: blank exactly when trim() makes it empty, so the class written
        // out for the database is trim()'s whole set and nothing beside it.
        const differ: number[] = [];
        for (let c = 1; c <= 0xffff; c++) {
            const ch = String.fromCharCode(c);
            if (noteFits(ch, VERDICT_NOTE_MAX) !== (ch.trim() !== '')) differ.push(c);
        }
        expect(differ).toEqual([]);
    });
});
