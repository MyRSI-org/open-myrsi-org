import { describe, it, expect } from 'vitest';
import { permissionSatisfied, PERMISSION_SATISFIED_BY } from '../lib/permissionImplications';
import { HR_CASE_FILE_PERMS, HR_CASE_LOG_PERM } from '../lib/hrPerms';
import { fullPermissionMap } from '../api/services';

// =============================================================================
// =============================================================================
// THE FAILURE, precisely. `hr:get_application_logs` was gated on the single string
// 'hr:recruiter', while UnifiedCaseFileView gated its fetch on
// HR_CASE_FILE_PERMS.some(hasPermission) — recruiter|manager|admin. So a manager- or
// admin-only custom role passed the CLIENT gate, fired the RPC, ate a 403 into a
// swallowed catch, and got an empty pane. Worse than the empty pane: every open of
// that view emitted a FALSE authz.permission_denied audit record, so a UI bug and a
// genuine intrusion attempt were indexed under the same event.
//
// The resolution is that HR is a LADDER: hr:manager and hr:admin subsume
// hr:recruiter. The data layer already assumed exactly that in three places —
// canReadHRCaseFiles, the officer/interviewer eligibility scopes, and the case-file
// staff query all test the same three-permission set — while the dispatcher asked for
// one string. Recording the ladder in PERMISSION_SATISFIED_BY makes the two sides
// agree by construction rather than by two lists being edited together.
//
// This test is what the original change lacked: nothing compared the two, so the
// drift was invisible until someone with the wrong role opened the view.

describe('everyone the CLIENT lets through, the SERVER lets through', () => {
    it('each HR_CASE_FILE_PERM alone satisfies the server gate', () => {
        for (const perm of HR_CASE_FILE_PERMS) {
            expect(
                permissionSatisfied([perm], HR_CASE_LOG_PERM),
                `a role holding only ${perm} passes the client gate but is refused by the server — ` +
                'empty pane, swallowed 403, and a false authz.permission_denied audit record',
            ).toBe(true);
        }
    });

    it('the dispatcher really gates the case-file read on that permission', () => {
        // Ties the constant to the live map. Without this the two could agree with each other and
        // both disagree with what api/services.ts actually enforces. hr:get_application_logs retired
        // with the v15 application file (the log rides people_case); the vetting record's read
        // (VettingChecks) is the file read left on this gate.
        expect(fullPermissionMap['hr:get_application_logs']).toBeUndefined();
        expect(fullPermissionMap['hr:get_application_data']).toBe(HR_CASE_LOG_PERM);
    });

    it('the ladder is recorded where every gate reads it', () => {
        // Not as a second literal list: PERMISSION_SATISFIED_BY is consulted by the
        // dispatcher AND the read gate, so an implication that lived in only one of
        // them would be a caller who can write something they cannot read back.
        expect(PERMISSION_SATISFIED_BY['hr:recruiter']).toEqual(['hr:manager', 'hr:admin']);
    });
});

describe('the ladder does not widen further than intended', () => {
    it('hr:view does NOT satisfy the case-log gate', () => {
        // hr:view is a seeded MEMBER default covering self-service career management.
        // If it climbed the ladder, every member in the org could read the staff audit
        // trail on their own case file — which is the thing the gate exists for.
        expect(permissionSatisfied(['hr:view'], HR_CASE_LOG_PERM)).toBe(false);
    });

    it('an unrelated staff permission does not satisfy it', () => {
        for (const perm of ['intel:manage', 'admin:access', 'operations:manage', 'warehouse:manage']) {
            expect(permissionSatisfied([perm], HR_CASE_LOG_PERM), `${perm} must not reach HR case logs`).toBe(false);
        }
    });

    it('holding nothing satisfies nothing', () => {
        expect(permissionSatisfied([], HR_CASE_LOG_PERM)).toBe(false);
        expect(permissionSatisfied(undefined, HR_CASE_LOG_PERM)).toBe(false);
    });

    it('the ladder points UPWARDS only — hr:recruiter does not satisfy hr:manager', () => {
        // The direction matters: a recruiter must not inherit management gates.
        expect(permissionSatisfied(['hr:recruiter'], 'hr:manager')).toBe(false);
        expect(permissionSatisfied(['hr:recruiter'], 'hr:admin')).toBe(false);
    });
});
