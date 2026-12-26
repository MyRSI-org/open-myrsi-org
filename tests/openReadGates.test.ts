import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SUBSET_REQUIRED_PERMISSION } from '../api/query';

// A read with no line in the permission map is open to any signed-in member. This says which may have none.
const source = readFileSync(join(process.cwd(), 'api/query.ts'), 'utf8');
/** Judged by whose record it is, in their own readers. */
const JUDGED_BY_ITS_READER = ['request_detail', 'user_detail'];

describe('no read opens by a line left out of the permission map', () => {
    it('every read of one record names its permission, but the two that are judged by whose it is', () => {
        const details = [...new Set([...source.matchAll(/case '(\w+_detail)':/g)].map((m) => m[1]))];
        expect(details.length).toBeGreaterThan(15);
        expect(details.filter((d) => !SUBSET_REQUIRED_PERMISSION[d]).sort()).toEqual(JUDGED_BY_ITS_READER);
    });
});
