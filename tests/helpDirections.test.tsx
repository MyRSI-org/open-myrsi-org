import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

// =============================================================================
// The field manual sends members to places that exist
// =============================================================================
// The manual still said "My Account → Request Clearance", "My Account → Communications
// Uplink" (a card that no longer exists), a "Secure Comms Available" banner nothing draws,
// and that admins adjust a member's reputation. Rendered with every optional module on, so no
// section hides a stale line.

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => true, currentUser: { id: 1 } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: new Proxy({}, { get: () => ({ enabled: true }) }) } }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: true } }) }));

const HowItWorksNotes = (await import('./helpers/howItWorksAll')).default;

afterEach(cleanup);

describe('the manual\'s directions', () => {
    it('names Settings › Alerts and the record\'s Request clearance; no retired place, banner or member-reputation claim', () => {
        render(<HowItWorksNotes />);
        const text = document.body.textContent ?? '';
        // Retired places and claims.
        expect(text).not.toMatch(/Communications Uplink/);
        expect(text).not.toMatch(/My Account\s*→/);
        expect(text).not.toMatch(/Secure Comms Available|Enable Uplink|Register Device|Test Signal/);
        expect(text).not.toMatch(/adjust a member's reputation/i);
        // Where they went.
        expect(text).toContain('Settings › Alerts');
        expect(text).toMatch(/open My record from your avatar menu and choose Request clearance/);
        expect(text).toMatch(/In Alerts, click Turn on/);
    });

    // Fold 3: the Marketplace sends no seller reputation, and "Client conduct" is offered only on a Client's request. v15's
    // trader profile is retired; the Marketplace entry names the Trading record (tests/marketplaceHelp.test.tsx).
    it('the trading record claims no reputation score; the debrief\'s conduct assessment is a Client\'s', () => {
        render(<HowItWorksNotes />);
        const text = document.body.textContent ?? '';
        expect(text, 'vacuity: the Marketplace section rendered').toMatch(/Your Trading record holds your history/);
        expect(text).not.toMatch(/reputation score 0 to 100/i);
        expect(text).not.toMatch(/immediately adjusts client reputation/i);
        expect(text).toMatch(/On a Client's request, Client conduct affects their reputation with this org/);
    });

    // The subject file's AI read is generated (intel:manage, the org's own AI, the generator's own clearance) and read
    // only by whoever clears all it drew on; v15's analysis words stay gone. The record tools are on a subject file.
    it('says who generates the AI read and who sees it, and puts the record tools on a subject file', () => {
        render(<HowItWorksNotes />);
        const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');
        expect(text, 'vacuity: the console section rendered').toContain('Feeds and keys:');
        expect(text).not.toMatch(/AI Tactical Analysis|dossier analysis/i);
        expect(text).toContain('Intelligence managers can generate an AI summary of a file');
        expect(text).toContain("It is shown only to readers cleared for every record it used, and doesn't affect the assessment.");
        expect(text).not.toMatch(/Index's bulk tools/);
        expect(text).toContain("A subject file's record tools (tags, affiliation, delete) are for Intelligence managers.");
    });
});

// The Government card describes the module that ships, not v15's "eight common government models"; the seven founding
// shapes plus Custom (lib/governmentTemplates.ts), the restructure, seats that carry their powers, office grants
// behind the owner's switch, the booth's honest secrecy line and owed votes.
describe('the Government card', () => {
    it('names every shipped template and the shipped flows; nothing of the v15 card that no longer holds', async () => {
        const { GOVERNMENT_TEMPLATES } = await import('../lib/governmentTemplates');
        const { SECRECY_LINE } = await import('../components/views/government/elections/electionRecordModel');
        render(<HowItWorksNotes />);
        const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');
        expect(text, 'vacuity: the Government card rendered').toMatch(/Seats carry their powers/);
        for (const t of GOVERNMENT_TEMPLATES) expect(text, t.label).toContain(t.label);
        expect(text).toContain(SECRECY_LINE);
        expect(text).toMatch(/change your ballot until the polls close/);
        expect(text).toMatch(/Action required/);
        expect(text).toMatch(/to everyone or to named units/);
        expect(text).toMatch(/turns office grants on/);
        expect(text).not.toMatch(/eight common government models|Military Junta|Pirate Code|Westminster Parliament/);
        expect(text).not.toMatch(/canIssueOrders|Active orders can be Revoked but not edited/);
    });
});
