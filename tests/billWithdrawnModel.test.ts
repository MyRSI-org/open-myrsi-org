import { describe, it, expect } from 'vitest';
import { billPassage, billVerbs, parentWords } from '../components/views/government/legislation/billModel';
import { BILL_QUICK } from '../components/views/government/shell/govList';
import { BILL_LIST_STATUSES } from '../lib/governmentReads';

// =============================================================================
// A Proposed bill its author withdrew (gov:withdraw_legislation). The pure half: who is offered Withdraw bill, the
// passage rail of a withdrawn bill, and the Bills list's stage row still a partition of its statuses.
// =============================================================================

const viewer = (id: number, canManage = false) => ({ id, canManage, offices: [] });
const author = { id: 5, name: 'Me' } as never;

describe('Withdraw bill is the author’s, on a Proposed bill only', () => {
    it('the author of a Proposed bill is offered it; nobody else, and not in any other status', () => {
        expect(billVerbs({ status: 'Proposed', author }, viewer(5)).withdraw).toBe(true);
        expect(billVerbs({ status: 'Proposed', author }, viewer(6, true)).withdraw).toBe(false);
        for (const status of ['Draft', 'Debate', 'Voting', 'Passed', 'Failed', 'Vetoed', 'Withdrawn']) {
            expect(billVerbs({ status, author }, viewer(5, true)).withdraw, status).toBe(false);
        }
    });
});

describe('a withdrawn bill on the passage rail', () => {
    it('ends after Proposed in its own word, quiet: never debated or voted', () => {
        const rail = billPassage('Withdrawn', null);
        expect(rail.steps.map((s) => s.label)).toEqual(['Draft', 'Proposed', 'Debate', 'Voting', 'Withdrawn']);
        expect(rail.steps[4]).toMatchObject({ tone: 'mute' });
        expect(rail.done).toEqual(['Draft', 'Proposed', 'Decided']);
        expect(rail.current).toBe('');
    });

    it('what it sought of its parent act is said as sought, as a bill that fell', () => {
        expect(parentWords('Withdrawn', 'amends')).toBe('Sought to amend');
        expect(parentWords('Withdrawn', 'repeals')).toBe('Sought to repeal');
    });
});

describe('the Bills list knows Withdrawn', () => {
    it('the stage row is a partition of the list’s statuses: Withdrawn in exactly one pill, Did not pass', () => {
        expect(BILL_LIST_STATUSES).toContain('Withdrawn');
        const pills = BILL_QUICK.filter((o) => o.statuses !== null);
        const all = pills.flatMap((o) => [...(o.statuses ?? [])]);
        expect([...all].sort()).toEqual([...BILL_LIST_STATUSES].sort());
        expect(new Set(all).size).toBe(all.length);
        expect(pills.find((o) => o.statuses?.includes('Withdrawn'))?.label).toBe('Did not pass');
    });
});
