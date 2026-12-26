import { describe, it, expect } from 'vitest';
import {
    DISPUTED_WORD, JUDGMENTS_PUBLISHED_WORDS, byJudgmentWords, judgmentOrderedWords, justiceOwedWords, removalRecommendedWords,
} from '../lib/justice';

// =============================================================================
// The Justice words other screens draw (pure). No em dash on any of them (tests/noEmDashOnScreen.test.ts holds the
// screens; these are the words they take).
// =============================================================================

describe('the Justice words', () => {
    it("'s labels name the judgment by its reference", () => {
        expect(removalRecommendedWords('2026-04')).toBe('Removal recommended by judgment 2026-04');
        expect(byJudgmentWords('2026-04')).toBe('By judgment 2026-04');
        expect(DISPUTED_WORD).toBe('Disputed');
    });

    it('Judgments are published to whoever can open Government, said before a Dispute', () => {
        expect(JUDGMENTS_PUBLISHED_WORDS).toMatch(/published/);
        expect(JUDGMENTS_PUBLISHED_WORDS).toMatch(/every member who can open Government/);
    });

    it('what a hearing waits on, and an owed act of a judgment, readable or not', () => {
        expect(justiceOwedWords('answer', '2026-04')).toBe('Case 2026-04 waits on your answer');
        expect(justiceOwedWords('turn', '2026-04')).toBe('Case 2026-04 waits on your statement');
        expect(justiceOwedWords('sign', '2026-04')).toBe('Case 2026-04: sign or dissent the draft judgment');
        expect(justiceOwedWords('judgment', '2026-04')).toBe('Case 2026-04: judgment due');
        expect(judgmentOrderedWords('seat_removal', '2026-03')).toBe('Unseat the holder, as judgment 2026-03 ordered');
        expect(judgmentOrderedWords('order_revoke', null)).toBe('Revoke the order, as a judgment ordered');
        expect(judgmentOrderedWords('election_void', '2026-03')).toBe('Void the election, as judgment 2026-03 ordered');
        for (const w of [removalRecommendedWords('1'), byJudgmentWords('1'), JUDGMENTS_PUBLISHED_WORDS, justiceOwedWords('sign', '1')]) {
            expect(w).not.toMatch(/—/);
        }
    });
});
