import { describe, it, expect } from 'vitest';
import { permissionSatisfied, PERMISSION_SATISFIED_BY } from '../lib/permissionImplications';

// =============================================================================
// =============================================================================
// The remediation closed 60 findings and was itself never reviewed. When it was, the
// dominant shape was: a rule articulated correctly, applied to the sites in view, and
// structurally identical siblings left untouched — often in the same file, under a
// comment or a test implying the whole class was covered. These pin the fixes.

describe('the HR ladder is complete, and stops where it should', () => {
    it('hr:admin satisfies an hr:manager gate — the rung the client already assumed', () => {
        // Three client gates (Delete Case File, Manage Vacancy, and the case-officer
        // select's canManage leg) treated hr:admin as subsuming hr:manager while the
        // server did not, so an hr:admin-only role got controls that 403'd. The seeded
        // descriptions read as a ladder: View HR Dashboard < Manage Recruitment Cases
        // < Manage HR Department < Full HR Administration.
        expect(permissionSatisfied(['hr:admin'], 'hr:manager')).toBe(true);
    });

    it('is transitive in effect — hr:admin also satisfies hr:recruiter', () => {
        // Pre-expanded rather than walked, matching the academy ladder's convention.
        expect(permissionSatisfied(['hr:admin'], 'hr:recruiter')).toBe(true);
        expect(permissionSatisfied(['hr:manager'], 'hr:recruiter')).toBe(true);
    });

    it('still points UPWARDS only', () => {
        expect(permissionSatisfied(['hr:manager'], 'hr:admin')).toBe(false);
        expect(permissionSatisfied(['hr:recruiter'], 'hr:manager')).toBe(false);
        expect(permissionSatisfied(['hr:recruiter'], 'hr:admin')).toBe(false);
    });

    it('hr:manage:positions is NOT a rung — it is a separate capability', () => {
        // 'Manage Job Roles' governs job-role DEFINITIONS, not case files. An org that
        // withheld it meant to; the client gate was narrowed to match rather than the
        // server widened. If this ever goes green, someone made positions reachable by
        // every HR manager and admin without saying so.
        expect(permissionSatisfied(['hr:manager'], 'hr:manage:positions')).toBe(false);
        expect(permissionSatisfied(['hr:admin'], 'hr:manage:positions')).toBe(false);
        expect(PERMISSION_SATISFIED_BY['hr:manage:positions']).toBeUndefined();
    });

    it('hr:view still cannot climb anything', () => {
        // A seeded MEMBER default for self-service career management.
        for (const target of ['hr:recruiter', 'hr:manager', 'hr:admin', 'hr:manage:positions']) {
            expect(permissionSatisfied(['hr:view'], target), `hr:view must not satisfy ${target}`).toBe(false);
        }
    });
});

// The client HR gates' two source pins (the case-officer select on hr:manager, the delete waiting for the server) lived on
// the v15 application file, retired onto the case file: its Give is hr:reassign_case (hr:manager), and a case is closed,
// never deleted. HR's positions door is pinned by behaviour in tests/hrOverview.test.tsx.
