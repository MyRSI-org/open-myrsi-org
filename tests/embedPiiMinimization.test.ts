import { describe, it, expect } from 'vitest';
import { toHydratedWarrant } from '../lib/db/mappers';

describe('toMiniUser embed minimization', () => {
    it('warrant issuedByUser keeps identity but blanks private fields under a widened join', () => {
        const dbWarrant: any = {
            id: 'w1', target_rsi_handle: 'BadGuy', reason: 'x', action: 'Kill',
            uec_reward: 1, status: 'Standing', issued_by: 101, claimed_by: null,
            source_feed_id: null, external_id: null, notes: null, created_at: 'now',
            issuedBy: {
                id: 101, name: 'kestrel', display_name: null,
                avatar_url: 'https://cdn.discordapp.com/avatars/123/abc.png', role_id: 2,
                // Simulate a widened join leaking sensitive columns:
                discord_id: '123456789012345678',
                admin_notes: 'secret admin note', personnel_notes: 'secret hr note',
                clearance_level: 5,
                conductRecord: [{ id: 'c1', type: 'warning', reason: 'oops', created_at: 'now' }],
                limiting_markers: [{ marker: 'NOFORN' }],
                // user:toggle_duty is what makes this resolve to the Member TIER.
                // Tier is inferred from permissions alone now (the role NAME is not
                // consulted at all), and warrant:view is not a tier-bearing perm — so
                // without this the embed would read Client and this test would be
                // asserting tier inference rather than the PII blanking it is about.
                role: { name: 'Member', role_permissions: [{ permission: { name: 'warrant:view' } }, { permission: { name: 'user:toggle_duty' } }] },
            },
            feed: { label: 'Alliance: Skyhawks Security' },
        };

        const u: any = toHydratedWarrant(dbWarrant).issuedByUser;

        // Identity and role id preserved; the tier is derived from the permissions, so it is blanked with them
        expect(u.name).toBe('kestrel');
        expect(u.roleId).toBe(2);
        expect(u.role).toBeUndefined();
        expect(JSON.parse(JSON.stringify(u))).not.toHaveProperty('role');
        // Private / security fields blanked regardless of what the join selected
        expect(u.discordId).toBe('');
        expect(u.adminNotes).toBeUndefined();
        expect(u.personnelNotes).toBeUndefined();
        expect(u.clearanceLevel).toBeUndefined();
        expect(u.conductRecord).toEqual([]);
        expect(u.limitingMarkers).toEqual([]);
        expect(u.permissions).toEqual([]);
    });
});
