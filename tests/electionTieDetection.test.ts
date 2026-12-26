import { describe, it, expect } from 'vitest';
import { findSeatTie, tallySimpleMajority, tallyProportional } from '../lib/db/government/internal';

const votesFor = (spec: Record<number, number>) =>
    Object.entries(spec).flatMap(([cid, n]) => Array.from({ length: n }, () => ({ candidate_id: Number(cid), rank_order: null })));

/**
 * The tie branch in concludeElection was DEAD: it tested `tied.length >
 * maxWinners` over `winners`, which is always `allResults.slice(0,
 * maxWinners)` — so a subset of it can never exceed maxWinners. The branch
 * never ran, and a tied election auto-seated whichever candidate Postgres
 * returned first.
 */
describe('A tie only counts when it straddles the cut line', () => {
    const tie = (spec: Record<number, number>, seats: number) =>
        findSeatTie(tallySimpleMajority(votesFor(spec), seats).allResults, seats);

    it('detects the 5-5 single-seat dead heat that used to seat an arbitrary winner', () => {
        expect(tie({ 1: 5, 2: 5 }, 1)).toEqual(expect.arrayContaining([1, 2]));
    });

    it('does NOT fire when the tie is BELOW the cut — [10,5,5] for one seat is a clean win', () => {
        // The obvious "are any candidates tied" predicate gets this wrong.
        expect(tie({ 1: 10, 2: 5, 3: 5 }, 1)).toBeNull();
    });

    it('DOES fire on [10,5,5,5] for three seats — the case the review\'s own predicate missed', () => {
        // Two of the 5s are seated and one is not, and nothing in the ballots says
        // which. Counting the tied group against maxWinners (3 > 3 is false) misses it.
        expect(tie({ 1: 10, 2: 5, 3: 5, 4: 5 }, 3)).toEqual(expect.arrayContaining([2, 3, 4]));
    });

    it('returns the WHOLE tied group, including members already inside the winner set', () => {
        // A runoff has to contain all of them, or it re-runs a contest some tied
        // candidates were arbitrarily excluded from.
        expect(tie({ 1: 10, 2: 5, 3: 5, 4: 5 }, 3)).toHaveLength(3);
    });

    it('is null when every candidate fits — no cut line exists', () => {
        expect(tie({ 1: 5, 2: 5 }, 2)).toBeNull();
        expect(tie({ 1: 5, 2: 5 }, 5)).toBeNull();
    });

    it('is null for an empty field or zero seats', () => {
        expect(findSeatTie([], 1)).toBeNull();
        expect(tie({ 1: 3, 2: 1 }, 0)).toBeNull();
    });

    it('is null for a clean ordering', () => {
        expect(tie({ 1: 9, 2: 4, 3: 1 }, 1)).toBeNull();
        expect(tie({ 1: 9, 2: 4, 3: 1 }, 2)).toBeNull();
    });
});

describe('D\'Hondt reported its own coin flips', () => {
    it('flags a quotient tie that excluded someone', () => {
        // Two candidates, equal votes, one seat: D'Hondt's `>` gave it to whichever
        // Map iteration reached first — insertion order, i.e. ballot arrival order.
        const r = tallyProportional(votesFor({ 1: 4, 2: 4 }), 1);
        expect(r.seatTie).toEqual(expect.arrayContaining([1, 2]));
    });

    it('does NOT flag a tie where every contender was seated anyway', () => {
        // Nothing was decided by luck, so there is nothing to run off.
        const r = tallyProportional(votesFor({ 1: 4, 2: 4 }), 2);
        expect(r.seatTie).toBeUndefined();
    });

    it('leaves seatTie undefined for a clean allocation', () => {
        expect(tallyProportional(votesFor({ 1: 10, 2: 3 }), 1).seatTie).toBeUndefined();
    });

    it('detects a tie on the SECOND seat, where the quotients are votes/2', () => {
        // 6,6,5 for two seats: candidate 1 takes seat one, then 1's quotient drops
        // to 6/2 = 3 and the seat-two contest is 6 vs 5 — clean. Make it 6,6,6 and
        // seat two is a genuine 6-vs-6 tie decided by Map order. This is the arm
        // the exact integer cross-multiplication protects.
        const r = tallyProportional(votesFor({ 1: 6, 2: 6, 3: 6 }), 2);
        expect(r.seatTie).toBeDefined();
        expect(r.seatTie!.length).toBeGreaterThan(1);
    });
});
