// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { billOutlook } from '../components/views/government/legislation/billModel';
import type { GovDivision, GovDivisionSeat } from '../lib/governmentReads';

// The government chamber: the tally and its sentences beside the chamber, from the division a bill already has
// (concludeLegislationVote: more for than against passes, a tie fails, abstentions count for neither, seats since left count).

let n = 0;
const seat = (vote: GovDivisionSeat['vote'], held = true): GovDivisionSeat => {
    n += 1;
    return { office: { id: 1, name: 'Councillor' } as GovDivisionSeat['office'], holder: held ? ({ id: n, name: `M${n}` } as GovDivisionSeat['holder']) : null, vote };
};
const division = (spec: { for?: number; against?: number; abstain?: number; notYet?: number; vacant?: number; formerFor?: number; formerAgainst?: number }): GovDivision => ({
    seats: [
        ...Array.from({ length: spec.for ?? 0 }, () => seat('for')),
        ...Array.from({ length: spec.against ?? 0 }, () => seat('against')),
        ...Array.from({ length: spec.abstain ?? 0 }, () => seat('abstain')),
        ...Array.from({ length: spec.notYet ?? 0 }, () => seat(null)),
        ...Array.from({ length: spec.vacant ?? 0 }, () => seat(null, false)),
    ],
    formerSeats: [
        ...Array.from({ length: spec.formerFor ?? 0 }, () => ({ office: { id: 1, name: 'Councillor' } as GovDivisionSeat['office'], person: null, vote: 'for' as const })),
        ...Array.from({ length: spec.formerAgainst ?? 0 }, () => ({ office: { id: 1, name: 'Councillor' } as GovDivisionSeat['office'], person: null, vote: 'against' as const })),
    ],
});
const words = (o: ReturnType<typeof billOutlook>) => o.lines.map((l) => (l.detail ? `${l.title}: ${l.detail}` : l.title));

describe('billOutlook: the tally and its sentences', () => {
    it('still voting, passing, the rest could tie it: one more for settles it (the drawn case)', () => {
        const o = billOutlook(division({ for: 9, against: 4, abstain: 2, notYet: 5, vacant: 1 }), 'Voting');
        expect(o).toMatchObject({ seats: 21, voted: 15, for: 9, against: 4, abstain: 2, notVoted: 5, vacant: 1, passesNow: true });
        expect(words(o)).toEqual([
            'Passes if concluded now: More for than against passes it.',
            'Not settled: The 5 seats yet to vote could tie it, and a tie fails.',
            'One more vote for settles it.',
        ]);
    });

    it('pass, settled: the seats yet to vote cannot change it', () => {
        expect(words(billOutlook(division({ for: 8, against: 2, notYet: 3 }), 'Voting'))).toEqual([
            'Passes if concluded now: More for than against passes it.',
            'Settled: The 3 seats yet to vote cannot change it.',
        ]);
    });

    it('fail, settled at the tie edge: the seats yet to vote can at best tie it, and a tie fails', () => {
        expect(words(billOutlook(division({ for: 2, against: 5, notYet: 3 }), 'Voting'))).toEqual([
            'Fails if concluded now: More for than against passes it.',
            'Settled: The 3 seats yet to vote cannot change it.',
        ]);
    });

    it('fail, still voting: the rest could pass it, and what settles it is said on the against side', () => {
        expect(words(billOutlook(division({ for: 3, against: 5, notYet: 4 }), 'Voting'))).toEqual([
            'Fails if concluded now: More for than against passes it.',
            'Not settled: The 4 seats yet to vote could pass it.',
            'One more vote against settles it.',
        ]);
    });

    it('a tie fails, and a passing lead the rest could overturn says so', () => {
        expect(words(billOutlook(division({ for: 4, against: 4, notYet: 1 }), 'Voting'))).toEqual([
            'Fails if concluded now: A tie fails.',
            'Not settled: The one seat yet to vote could pass it.',
            'One more vote against settles it.',
        ]);
        expect(words(billOutlook(division({ for: 5, against: 4, notYet: 5 }), 'Voting'))).toEqual([
            'Passes if concluded now: More for than against passes it.',
            'Not settled: The 5 seats yet to vote could turn it.',
            '3 more votes for settle it.',
        ]);
    });

    it('every held seat voted; votes from seats since left still count', () => {
        const o = billOutlook(division({ for: 2, against: 3, vacant: 1, formerFor: 2 }), 'Voting');
        expect(o).toMatchObject({ for: 4, against: 3, voted: 5, seats: 6, passesNow: true });
        expect(words(o)).toEqual(['Passes if concluded now: More for than against passes it.', 'Every held seat has voted.']);
    });

    it('a decided bill says its tally and no "if concluded now"', () => {
        const o = billOutlook(division({ for: 6, against: 2 }), 'Passed');
        expect(o.lines).toEqual([]);
        expect(o.for).toBe(6);
    });
});
