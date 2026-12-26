import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { misplacedSidebarPaths } from './helpers/sidebarPaths';

// =============================================================================
// What the EAM record retired, as the reader meets it.
//   - the admin console has no EAM page: the second composer (uppercase, 256 characters, an arming
//     countdown, no ping, its "Active EAM" panel stuck on the last message forever) is gone. An
//     EAM is sent from Issue EAM (the header, the console's Home) and read in OPERATE ›
//     Broadcasts. Notices are written on Broadcasts, and the links page is Connections' (Links
//     members use).
//   - The field manual no longer describes the old EAM: the master volume does not govern it, it
//     has no acknowledgement countdown, and there is no Initiate → confirm → Arm → Transmit.
// The real AdminPanelView and HowItWorksNotes, rendered for a viewer who holds everything.
// =============================================================================

const h = vi.hoisted(() => ({
    held: new Set<string>(['admin:access', 'admin:broadcast:eam', 'admin:config:notices', 'admin:config:tools']),
    page: 'connections.links' as string,
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ hasPermission: (p: string) => h.held.has(p), currentUser: { id: 1 } }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        hydratedServiceRequests: [],
        rpcAction: async () => ({}),
        orgMeta: { features: new Proxy({}, { get: () => ({ enabled: true }) }) },
    }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ roles: [], allUsers: [], members: [], onDutyCount: 0, dutyMode: 'availability' }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ radioConfig: { channelName: '', configured: false } }) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: [] }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        editingServiceType: null, setActiveView: vi.fn(),
        consolePage: h.page, consoleItem: null, openConsole: (p: string) => { h.page = p; },
    }),
}));
// The console's own reads are not this file's subject.
vi.mock('../services/apiService', () => ({ default: { getStateSubset: async () => { throw new Error('offline'); } } }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: true } }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({
        openAdjustReputationModal: () => undefined, openReputationHistoryModal: () => undefined,
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: () => undefined, confirm: async () => true }) }));

const AdminPanelView = (await import('../components/views/admin/AdminPanelView')).default;
const HowItWorksNotes = (await import('./helpers/howItWorksAll')).default;

afterEach(cleanup);

describe('the admin console — no Broadcast area, no EAM page', () => {
    it('a sender who writes notices and links sees Connections (Links members use), and no Broadcast, Notices or EAM — on the rail or its phone sheet', () => {
        render(<AdminPanelView />);
        const rail = screen.getByRole('navigation', { name: 'Admin console' });
        // vacuity: the areas this viewer holds rendered.
        expect(within(rail).getByRole('button', { name: 'Connections' })).toHaveAttribute('aria-current', 'location');
        expect(within(rail).queryByRole('button', { name: /Broadcast|Notices|Resource links/ })).toBeNull();
        expect(within(rail).queryByRole('button', { name: /EAM|emergency/i })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Console areas' }));
        const sheet = screen.getByTestId('console-rail-sheet');
        const rows = within(sheet).getAllByRole('button').map((b) => b.textContent ?? '');
        expect(rows.some((r) => r.startsWith('Connections'))).toBe(true);
        expect(rows.some((r) => /^(Broadcast|Notices)|EAM|emergency/i.test(r))).toBe(false);
    });
});

describe('the field manual', () => {
    it('describes the EAM as it now works, and none of the old one', () => {
        render(<HowItWorksNotes />);
        const text = document.body.textContent ?? '';
        // vacuity: the sections rendered.
        expect(text).toMatch(/Volume Control/);
        // Gone: the volume governing it, the countdown, the arming ritual, "EAM state" on a dashboard tile.
        expect(text).not.toMatch(/EAM sirens|including alerts, EAM|acknowledgment countdown|3-sec countdown|Initiate → confirm|→ Transmit|EAM state/);
        // What is true now.
        expect(text).toContain('Emergency messages ignore it.');
        expect(text).toContain("Emergency messages ring at full volume and can't be muted.");
        expect(text).toContain("Silencing the tone doesn't acknowledge it.");
        expect(text).toMatch(/A second message within 10 minutes updates the first instead of ringing again\./);
        // Discord only where a channel is set: never promised unconditionally.
        expect(text).toContain('When a Discord emergency channel is set, it posts there too.');
        expect(text).not.toMatch(/It also posts to the Discord emergency channel\./);
        expect(text).toMatch(/Org › Broadcasts shows the last one and how far it got, opens a live one by itself, and keeps each one for 90 days, with who didn't get it\./);
        // Every sidebar direction in the manual names the group the manifest puts that row in.
        expect(misplacedSidebarPaths(text)).toEqual([]);
        // The console places it names are the registry's own words (placeOf), never a retired area.
        expect(text).toContain('Admin console › Connections › Links members use');
        expect(text).not.toMatch(/Broadcast › Resource links/);
    });
});
