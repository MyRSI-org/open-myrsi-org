import { describe, it, expect } from 'vitest';
import { isClientTier } from '../lib/clientTier';

// =============================================================================
// ui-lows, retargeted (ux-guard): the bulk clearance dialog had no opener and is gone. Its rule stands on the one
// predicate every member-side picker reads: Clients are left out by the system Client ROLE ID (orgMeta.clientRoleId),
// never by the derived tier. A Client whose tier reads "Member" is a Client; a member on a permission-light custom role
// whose tier derives "Client" is not (they carry a clearance).
// =============================================================================

const orgMeta = { clientRoleId: 5 };
const person = (name: string, roleId: number, role: string) => ({ name, roleId, role });
const people = [person('Ann Vale', 7, 'Member'), person('Cal Client', 5, 'Member'), person('Lia Light', 9, 'Client')];

describe('bulk clearance: who is offered', () => {
    it('the Client by role id is left out; the light custom role deriving "Client" is offered', () => {
        const offered = people.filter((u) => !isClientTier(u, orgMeta)).map((u) => u.name);
        expect(offered).toEqual(['Ann Vale', 'Lia Light']);
    });
});
