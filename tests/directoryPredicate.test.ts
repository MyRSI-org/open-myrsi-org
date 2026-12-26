import { describe, it, expect } from 'vitest';
import { isDirectoryMember, directoryOf } from '../lib/directory';

// WHY THIS FILE EXISTS
// --------------------
// Four different "who is in this org" predicates existed (MembersContext's tier filter, two admin
// counts, the unit roster), and they disagreed: a permission-light custom role fell to the Client TIER
// and vanished from the member list, while the unit roster counted real Clients. lib/directory.ts is
// now the one predicate, keyed on the system Client ROLE ID — never a role name or the derived tier
// while the id is known. These tests pin that, the fallback while it is unknown, and that a departed
// row is out.

const CLIENT_ROLE = 4;
const ctx = { clientRoleId: CLIENT_ROLE };

describe('isDirectoryMember', () => {
    it('the Client ROLE ID is out, whatever tier its holder derives', () => {
        expect(isDirectoryMember({ roleId: CLIENT_ROLE, role: 'Client' }, ctx)).toBe(false);
        // A drifted Client role that holds admin:access still derives the Admin tier: still a Client.
        expect(isDirectoryMember({ roleId: CLIENT_ROLE, role: 'Admin' }, ctx)).toBe(false);
    });

    it('a member on a permission-light custom role (derived tier Client) is IN while the role id is known', () => {
        expect(isDirectoryMember({ roleId: 12, role: 'Client' }, ctx)).toBe(true);
        expect(isDirectoryMember({ roleId: 2, role: 'Member' }, ctx)).toBe(true);
    });

    it('while the Client role id is not known, the derived tier stands in', () => {
        for (const unknown of [{ clientRoleId: null }, {}, null, undefined]) {
            expect(isDirectoryMember({ roleId: CLIENT_ROLE, role: 'Client' }, unknown)).toBe(false);
            expect(isDirectoryMember({ roleId: CLIENT_ROLE, role: 'Member' }, unknown)).toBe(true);
        }
    });

    it('a departed row is out, even on a member role', () => {
        expect(isDirectoryMember({ roleId: 2, role: 'Member', deletedAt: '2026-09-01T00:00:00Z' }, ctx)).toBe(false);
        expect(isDirectoryMember({ roleId: 2, role: 'Member', deletedAt: null }, ctx)).toBe(true);
    });

    it('nothing is not a member', () => {
        expect(isDirectoryMember(null, ctx)).toBe(false);
        expect(isDirectoryMember(undefined, ctx)).toBe(false);
    });
});

describe('directoryOf', () => {
    it('keeps the members, in their order, and drops Clients and the departed', () => {
        const users = [
            { id: 1, roleId: 2, role: 'Member' },
            { id: 2, roleId: CLIENT_ROLE, role: 'Client' },
            { id: 3, roleId: 12, role: 'Client' },
            { id: 4, roleId: 3, role: 'Dispatcher', deletedAt: '2026-09-01T00:00:00Z' },
            { id: 5, roleId: 1, role: 'Admin' },
        ];
        const members = directoryOf(users, ctx);
        expect(members.map(u => u.id)).toEqual([1, 3, 5]);
        // The same objects, not copies: a list shape, never a projection.
        expect(members[0]).toBe(users[0]);
    });

    it('an empty roster is an empty directory', () => {
        expect(directoryOf([], ctx)).toEqual([]);
    });
});
