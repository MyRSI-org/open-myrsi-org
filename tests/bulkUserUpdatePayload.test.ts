import { describe, it, expect } from 'vitest';
import { bulkUserUpdate, BULK_USER_UPDATE_IDS_MAX } from '../lib/db/system';

// A bulk award's user_update names the awarded members so their open records re-read (an award is not on the lite roster
// row). The payload stays id-only and bounded: over the cap, or with nobody awarded, it names nobody.
describe('bulkUserUpdate', () => {
    it('names the awarded members, id-only', () => {
        expect(bulkUserUpdate([4, 9])).toEqual({ bulk: true, count: 2, userIds: [4, 9] });
    });

    it('names nobody when nobody was awarded', () => {
        expect(bulkUserUpdate([])).toEqual({ bulk: true, count: 0 });
    });

    it('names nobody over the cap, and never more than the cap', () => {
        const many = Array.from({ length: BULK_USER_UPDATE_IDS_MAX + 1 }, (_, i) => i + 1);
        expect(bulkUserUpdate(many)).toEqual({ bulk: true, count: many.length });
        const atCap = many.slice(0, BULK_USER_UPDATE_IDS_MAX);
        expect(bulkUserUpdate(atCap).userIds).toHaveLength(BULK_USER_UPDATE_IDS_MAX);
    });

    it('drops anything that is not a positive integer id', () => {
        expect(bulkUserUpdate([3, -1, 0, 1.5, Number.NaN] as number[]).userIds).toEqual([3]);
    });
});
