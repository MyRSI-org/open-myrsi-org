import { describe, it, expect } from 'vitest';
import { JUDGED_CASES_SELECT } from '../lib/db/hr';
import { CASE_AUTH_SELECT } from '../lib/db/caseAccess';

// The staff case list reads each case with the columns that judge who may see it (the boot's one statement). A column that joins
// what judges a case must join the list's read with it, or the case is judged without it.
describe('the judged case list', () => {
    it('reads every column a case is judged on, once', () => {
        const top = JUDGED_CASES_SELECT.replace(/\w+:\w+!\w+\([^)]*\)/g, '').replace(/\w+(?::\w+)?(?:!\w+)?\([^()]*\)/g, '').split(',').map((c) => c.trim()).filter(Boolean);
        for (const column of CASE_AUTH_SELECT.split(',').map((c) => c.trim())) expect(top.filter((c) => c === column), column).toHaveLength(1);
    });
});
