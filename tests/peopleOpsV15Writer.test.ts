// The mapping's step 5d gives every v15 row the same shape.
import { describe, it, expect } from 'vitest';
import { caseShapeOfReferral } from '../lib/db/hr';

describe("v15's case writer files a case 's words", () => {
    it('the three internal sources are their kinds, on the first rung of their ladder, about the member', () => {
        expect(caseShapeOfReferral('INTERNAL_TRANSFER', 12)).toEqual({ kind: 'transfer', internal: false, ladder_stage: 'losing_unit', subject_user_id: 12 });
        expect(caseShapeOfReferral('SECURITY_VETTING', 12)).toEqual({ kind: 'vetting', internal: false, ladder_stage: 'requested', subject_user_id: 12 });
        expect(caseShapeOfReferral('INTERNAL_CASE', 12)).toEqual({ kind: 'conduct', internal: false, ladder_stage: 'reported', subject_user_id: 12 });
    });

    it('every other source is an application with no ladder and no subject; an internal one says so', () => {
        for (const src of ['INTERNAL_JOB', 'Internal Application: Marine', 'Job: Marine']) {
            expect(caseShapeOfReferral(src, 12)).toEqual({ kind: 'application', internal: true, ladder_stage: null, subject_user_id: null });
        }
        for (const src of ['WEBSITE_APPLICATION', 'komm in die gruppe', 'Leitung', 'N/A', 'New Hire', 'Promotion', 'Recruitment', null, undefined]) {
            expect(caseShapeOfReferral(src, 12)).toEqual({ kind: 'application', internal: false, ladder_stage: null, subject_user_id: null });
        }
    });
});
