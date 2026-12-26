import { describe, it, expect } from 'vitest';
import { isClientTier } from '../lib/clientTier';

// =============================================================================
// Which app a viewer gets, from the SERVER's fact
// =============================================================================
// The server's client boundary is the system Client ROLE ID (isClientCaller), never the
// name-derived tier: a member on a permission-light custom role derives to `role: 'Client'`
// (inferUserRoleTier's fallback) and must still get the member shell. The boot bundle carries
// `orgMeta.clientRoleId`; the derived tier is the fallback only while orgMeta is absent.

const CLIENT_ROLE = 3;

describe('isClientTier', () => {
    it('reads the role id against orgMeta.clientRoleId when the bundle carries it', () => {
        expect(isClientTier({ roleId: CLIENT_ROLE, role: 'Client' }, { clientRoleId: CLIENT_ROLE })).toBe(true);
        expect(isClientTier({ roleId: 9, role: 'Member' }, { clientRoleId: CLIENT_ROLE })).toBe(false);
    });

    it('a member whose derived tier fell back to Client stays a member when the role id says so', () => {
        // The permission-light custom role: inferUserRoleTier says 'Client', the row says role 9.
        expect(isClientTier({ roleId: 9, role: 'Client' }, { clientRoleId: CLIENT_ROLE })).toBe(false);
    });

    it('a Client whose derived tier reads otherwise is still a Client — the role id wins', () => {
        // A Client role that somehow carries a dispatch perm derives to 'Dispatcher'; the product is still the client app.
        expect(isClientTier({ roleId: CLIENT_ROLE, role: 'Dispatcher' }, { clientRoleId: CLIENT_ROLE })).toBe(true);
    });

    it('falls back to the derived tier only while orgMeta (or its id) is absent', () => {
        expect(isClientTier({ roleId: 9, role: 'Client' }, null)).toBe(true);
        expect(isClientTier({ roleId: 9, role: 'Client' }, undefined)).toBe(true);
        expect(isClientTier({ roleId: 9, role: 'Client' }, { clientRoleId: null })).toBe(true);
        expect(isClientTier({ roleId: 9, role: 'Client' }, {})).toBe(true);
        expect(isClientTier({ roleId: 9, role: 'Member' }, null)).toBe(false);
    });

    it('nobody signed in is not a Client', () => {
        expect(isClientTier(null, { clientRoleId: CLIENT_ROLE })).toBe(false);
        expect(isClientTier(undefined, null)).toBe(false);
    });
});
