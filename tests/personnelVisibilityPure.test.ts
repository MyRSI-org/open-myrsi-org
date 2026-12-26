// Who reads another member's probation, and a Client's reputation.
//
// Ruling 11: "Members see their own probation on their own record, and HR and people who edit members see it on
// anyone's. Other members don't see it." And the fold's reputation fix: a Client's score reaches only client-facing
// staff. Both are LITERAL permission sets (lib/personnelVisibility.ts), read with `includes` the way every re-add
// in lib/db/userFilters.ts is. This file holds the sets to the catalogue and to the Member defaults: a misspelt
// name would re-add for nobody, and a Member default in either set would re-add for everyone.

import { describe, it, expect } from 'vitest';
import {
    CLIENT_REPUTATION_PERMS, PROBATION_VISIBLE_PERMS, holdsAnyOf, mayReadProbation,
} from '../lib/personnelVisibility';
import { HR_CASE_FILE_PERMS } from '../lib/hrPerms';
import { MEMBER_DEFAULT_PERMS } from '../lib/db/seeder';
import { permissionCatalogue } from './fixtures/permissionCatalogue';

describe('the two sets', () => {
    it('are exactly these permissions', () => {
        expect([...PROBATION_VISIBLE_PERMS]).toEqual(['admin:user:update', 'hr:recruiter', 'hr:manager', 'hr:admin']);
        expect([...CLIENT_REPUTATION_PERMS]).toEqual(['admin:view:clients', 'admin:user:adjust_reputation', 'hr:recruiter', 'hr:manager', 'hr:admin', 'request:dispatch']);
    });

    it('every entry is a real permission (the catalogue the notice audiences are held to)', () => {
        const catalogue = permissionCatalogue();
        expect(catalogue.size, 'vacuity: the catalogue was read').toBeGreaterThan(50);
        for (const p of [...PROBATION_VISIBLE_PERMS, ...CLIENT_REPUTATION_PERMS]) expect(catalogue.has(p), p).toBe(true);
    });

    it('holds no Member default, so a stock member re-adds neither', () => {
        expect(MEMBER_DEFAULT_PERMS.length, 'vacuity: the Member defaults were read').toBeGreaterThan(5);
        expect(MEMBER_DEFAULT_PERMS, 'vacuity: hr:view is a Member default').toContain('hr:view');
        for (const p of [...PROBATION_VISIBLE_PERMS, ...CLIENT_REPUTATION_PERMS]) expect(MEMBER_DEFAULT_PERMS, p).not.toContain(p);
        expect(holdsAnyOf(MEMBER_DEFAULT_PERMS, PROBATION_VISIBLE_PERMS)).toBe(false);
        expect(holdsAnyOf(MEMBER_DEFAULT_PERMS, CLIENT_REPUTATION_PERMS)).toBe(false);
        expect(mayReadProbation(false, MEMBER_DEFAULT_PERMS)).toBe(false);
    });

    it('lists every HR rung in both (literal, so none relies on the ladder), and triage in neither', () => {
        for (const rung of HR_CASE_FILE_PERMS) {
            expect(PROBATION_VISIBLE_PERMS, rung).toContain(rung);
            expect(CLIENT_REPUTATION_PERMS, rung).toContain(rung);
        }
        expect(CLIENT_REPUTATION_PERMS).not.toContain('request:triage');
        expect(PROBATION_VISIBLE_PERMS).not.toContain('hr:view');
    });

    it('cannot be changed at run time', () => {
        expect(Object.isFrozen(PROBATION_VISIBLE_PERMS)).toBe(true);
        expect(Object.isFrozen(CLIENT_REPUTATION_PERMS)).toBe(true);
    });
});

describe('holdsAnyOf: a literal includes', () => {
    it('is true for any one entry of the set, and false for none, for a ladder neighbour, or for no list', () => {
        for (const p of PROBATION_VISIBLE_PERMS) expect(holdsAnyOf(['hr:view', p], PROBATION_VISIBLE_PERMS), p).toBe(true);
        expect(holdsAnyOf(['hr:view'], PROBATION_VISIBLE_PERMS)).toBe(false);
        expect(holdsAnyOf(['admin:user'], PROBATION_VISIBLE_PERMS)).toBe(false);
        expect(holdsAnyOf(['admin:user:update:self'], PROBATION_VISIBLE_PERMS)).toBe(false);
        expect(holdsAnyOf([], CLIENT_REPUTATION_PERMS)).toBe(false);
        expect(holdsAnyOf(null, CLIENT_REPUTATION_PERMS)).toBe(false);
        expect(holdsAnyOf(undefined, CLIENT_REPUTATION_PERMS)).toBe(false);
        expect(holdsAnyOf('request:dispatch' as unknown as string[], CLIENT_REPUTATION_PERMS)).toBe(false);
        expect(holdsAnyOf(['request:triage', 'request:accept'], CLIENT_REPUTATION_PERMS)).toBe(false);
        expect(holdsAnyOf(['request:dispatch'], CLIENT_REPUTATION_PERMS)).toBe(true);
    });
});

describe('mayReadProbation', () => {
    it('the member always reads their own, with no permission at all', () => {
        expect(mayReadProbation(true, [])).toBe(true);
        expect(mayReadProbation(true, null)).toBe(true);
    });
    it('another member only with a probation permission', () => {
        expect(mayReadProbation(false, ['hr:view'])).toBe(false);
        expect(mayReadProbation(false, [])).toBe(false);
        expect(mayReadProbation(false, undefined)).toBe(false);
        for (const p of PROBATION_VISIBLE_PERMS) expect(mayReadProbation(false, [p]), p).toBe(true);
    });
});
