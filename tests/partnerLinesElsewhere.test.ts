// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { orgAskWords } from '../components/views/warehouse/warehouseModel';

// =============================================================================
// Withdrawals' "Requested by <org>"
// =============================================================================
// An allied org's kit ask has no member of ours behind it: the row and the decision card say "Requested by <org>", the
// label the org asked under (its name when it asked), never "A member"; a member's own ask keeps its member's name.

describe('who asked, on Withdrawals', () => {
    it('an org ask is "Requested by <its label>"; an org ask with no label still names an org, never a member', () => {
        expect(orgAskWords({ requesterOrgId: 'org-cv', requesterLabel: 'Crimson Vanguard' })).toBe('Requested by Crimson Vanguard');
        expect(orgAskWords({ requesterOrgId: 'org-cv', requesterLabel: '   ' })).toBe('Requested by an allied org');
        expect(orgAskWords({ requesterOrgId: 'org-cv', requesterLabel: null })).toBe('Requested by an allied org');
    });

    it("a member's ask is not an org's (null: the member's name stands)", () => {
        expect(orgAskWords({ requesterOrgId: null, requesterLabel: null })).toBeNull();
        expect(orgAskWords({ requesterOrgId: undefined, requesterLabel: 'Crimson Vanguard' })).toBeNull();
    });
});
