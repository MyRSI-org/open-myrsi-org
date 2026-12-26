// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { handleKeyOf, mayActOnOwnRecord, OWN_RECORD_PERMISSION, OWN_RECORD_WORDS } from '../lib/ownRecord';
import { PERMISSION_SATISFIED_BY } from '../lib/permissionImplications';
import { NEVER_OFFICE_GRANTABLE } from '../lib/officeGrants';
import { DISPATCHER_DEFAULT_PERMS, MEMBER_DEFAULT_PERMS } from '../lib/db/seeder';

// lib/ownRecord.ts: who may lift a mark on their own record. An admin is whoever sets what every role may do, by that
// permission alone: nothing else confers it, no office carries it, and no seeded role but Admin holds it.
describe('acting on your own record', () => {
    it('is admin:config:roles alone', () => {
        expect(mayActOnOwnRecord([OWN_RECORD_PERMISSION])).toBe(true);
        for (const held of [undefined, null, [], ['admin:access'], ['admin:user:update', 'hr:admin', 'finance:manage', 'admin:user:update_role']]) expect(mayActOnOwnRecord(held)).toBe(false);
        expect(PERMISSION_SATISFIED_BY[OWN_RECORD_PERMISSION]).toBeUndefined();
    });

    it('no office carries it and no seeded role but Admin does', () => {
        expect([...NEVER_OFFICE_GRANTABLE]).toContain(OWN_RECORD_PERMISSION);
        for (const seeded of [DISPATCHER_DEFAULT_PERMS, MEMBER_DEFAULT_PERMS]) expect([...seeded]).not.toContain(OWN_RECORD_PERMISSION);
    });

    it('a handle is compared trimmed and case blind; no handle is nobody', () => {
        expect(handleKeyOf(' @TarGet ')).toBe('target');
        for (const none of [null, undefined, '', '  ', '@', 7]) expect(handleKeyOf(none)).toBeNull();
    });

    it('the words are plain: no identifier before a colon, no em dash', () => {
        for (const w of Object.values(OWN_RECORD_WORDS)) expect(w).toMatch(/^Someone else must [^:—]+\.$/);
    });
});
