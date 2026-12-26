import { consolePagesFor } from '../lib/adminConsole/pages';
import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { fullPermissionMap } from '../api/services';
import { permissionSatisfied } from '../lib/permissionImplications';
import { COMMS_SECTION_KEY } from '../components/views/tools/commsNetsModel';

// =============================================================================
// Admin › Radio after the nets moved to OPERATE › Comms › Nets
// =============================================================================
//   - the tab is gated on radio:manage — the permission every radio write needs — not on
//     admin:config:branding (a branding holder saw a tab whose saves 403'd; a Dispatcher never
//     saw it). Hidden, not disabled, for anyone else;
//   - the channel matrix, the colour pickers and the "Default Boot Frequency ID" are gone; the
//     tab links to Comms › Nets, opening it on the Nets section;
//   - it says whether LiveKit is set up, and shows no credential.
// Driven through the REAL AdminPanelView.

const h = vi.hoisted(() => {
    const noop = () => undefined;
    return {
        held: new Set<string>(),
        configured: true,
        pttKey: undefined as string | undefined,
        updateRadioConfig: vi.fn(async (_c: Record<string, unknown>) => undefined),
        page: 'home' as string,
        setActiveView: vi.fn(),
        data: { hydratedServiceRequests: [], rpcAction: async () => ({}), orgMeta: { features: {} } },
        members: { roles: [], allUsers: [], members: [], onDutyCount: 0, dutyMode: 'availability' },
        notification: { addToast: noop, confirm: async () => true },
        modals: {
            openAdjustReputationModal: noop, openReputationHistoryModal: noop,
            openAwardSingleCertModal: noop, openAwardSingleCommendModal: noop, openAddConductEntryModal: noop,
        },
    };
});

vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied: holds } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ hasPermission: (p: string) => holds([...h.held], p) }) };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => h.data }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.members }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ radioConfig: { channelName: 'dispatch', configured: h.configured, pttKey: h.pttKey }, updateRadioConfig: h.updateRadioConfig }),
}));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: [] }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        editingServiceType: null, setActiveView: h.setActiveView,
        consolePage: h.page, consoleItem: null, openConsole: (p: string) => { h.page = p; },
    }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
// The console's own reads are not this file's subject: they answer nothing (each block then says so).
vi.mock('../services/apiService', () => ({ default: { getStateSubset: async () => { throw new Error('offline'); } } }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => h.modals }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => h.notification }));

const AdminPanelView = (await import('../components/views/admin/AdminPanelView')).default;

beforeEach(() => {
    h.configured = true;
    h.pttKey = undefined;
    h.updateRadioConfig.mockReset();
    h.updateRadioConfig.mockImplementation(async () => undefined);
    h.page = 'home';
    h.setActiveView.mockReset();
    localStorage.clear();
});
afterEach(() => cleanup());

const LAZY = { timeout: 15_000 };
/** Open the console on Connections › Radio and wait for its lazy chunk: resolves to the page's own root. */
const openRadio = async () => {
    const link = await screen.findByRole('button', { name: /open comms › nets/i }, LAZY);
    return link.closest('[data-console-page="connections.radio"]') as HTMLElement;
};
const rail = () => screen.getByRole('navigation', { name: 'Admin console' });

describe('Admin › Radio — the gate', () => {
    it('is the permission its writes need', () => {
        // The write sits on comms:manage, with radio:manage (this tab's gate) as its alias.
        expect(fullPermissionMap['admin:update_radio_config']).toBe('comms:manage');
        expect(permissionSatisfied(['radio:manage'], fullPermissionMap['admin:update_radio_config'])).toBe(true);
    });

    it('a comms:manage holder sees the page, under Connections', async () => {
        h.held = new Set(['comms:manage']);
        h.page = 'connections.radio';
        render(<AdminPanelView />);
        const tab = await openRadio();
        expect(tab).not.toBeNull();
    });

    it('a radio:manage holder sees the page, under Connections (the alias)', async () => {
        h.held = new Set(['radio:manage']);
        h.page = 'connections.radio';
        render(<AdminPanelView />);
        const tab = await openRadio();
        expect(tab).not.toBeNull();
        // Their one Connections page: the area row is where they are (no index of one row).
        expect(within(rail()).getByRole('button', { name: 'Connections' })).toHaveAttribute('aria-current', 'location');
    });

    it('a branding holder without radio:manage does not (hidden, not disabled)', () => {
        h.held = new Set(['admin:config:branding']);
        render(<AdminPanelView />);
        // vacuity: the rail rendered — the branding holder's own area is there
        expect(within(rail()).getByRole('button', { name: 'Branding' })).toBeInTheDocument();
        // The client invite is Branding › Clients' now, so Connections is not theirs at all.
        expect(within(rail()).queryByRole('button', { name: 'Connections' })).toBeNull();
        expect(within(rail()).queryByRole('button', { name: 'Radio' })).toBeNull();
        expect(consolePagesFor([...h.held], () => true)).not.toContain('connections.radio');
        expect(consolePagesFor([...h.held], () => true).filter((p) => p.startsWith('connections.'))).toEqual([]);
        expect(consolePagesFor([...h.held], () => true)).toContain('public.legal');
    });
});

describe('Admin › Radio — what is left', () => {
    beforeEach(() => {
        h.held = new Set(['radio:manage']);
        h.page = 'connections.radio';
    });

    it('no channel matrix, no colour pickers, no boot-frequency field', async () => {
        render(<AdminPanelView />);
        const tab = await openRadio();
        expect(screen.queryByText(/frequency matrix/i)).toBeNull();
        expect(screen.queryByText(/default boot frequency/i)).toBeNull();
        expect(tab.querySelector('input')).toBeNull();
        expect(tab.querySelector('select')).toBeNull();
    });

    it('its link opens OPERATE › Comms on the Nets section', async () => {
        render(<AdminPanelView />);
        await openRadio();
        fireEvent.click(screen.getByRole('button', { name: /open comms › nets/i }));
        expect(localStorage.getItem(COMMS_SECTION_KEY)).toBe(JSON.stringify('nets'));
        expect(h.setActiveView).toHaveBeenCalledWith('radio-control');
    });

    it('says whether LiveKit is set up, and never shows a key', async () => {
        render(<AdminPanelView />);
        await openRadio();
        expect(screen.getByTestId('radio-livekit-ready')).toHaveTextContent('LiveKit is set up.');
        cleanup();
        h.configured = false;
        render(<AdminPanelView />);
        await openRadio();
        expect(screen.getByTestId('radio-livekit-missing')).toHaveTextContent("LiveKit isn't set up.");
        expect(screen.queryByLabelText(/key|secret/i)).toBeNull();
    });
});

describe("Admin › Radio — the org's default push-to-talk key", () => {
    beforeEach(() => { h.held = new Set(['comms:manage']); h.page = 'connections.radio'; });

    it('names the default as a default, Right Ctrl when the org set none', async () => {
        render(<AdminPanelView />);
        await openRadio();
        expect(screen.getByTestId('radio-ptt-default')).toHaveTextContent('Default push-to-talk key: Right Ctrl');
        expect(screen.queryByRole('button', { name: /back to/i })).toBeNull();
    });

    it('Change, then the key pressed, saves it (admin:update_radio_config { pttKey }); Escape puts it back', async () => {
        render(<AdminPanelView />);
        await openRadio();
        fireEvent.click(screen.getByRole('button', { name: 'Change' }));
        expect(screen.getByText('Press the key you want')).toBeInTheDocument();
        fireEvent.keyDown(window, { code: 'Escape' });
        expect(h.updateRadioConfig).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Change' }));
        fireEvent.keyDown(window, { code: 'Digit3' });
        expect(screen.getByRole('alert')).toHaveTextContent('Keys 1 to 4 answer your nets. Pick another key.');
        fireEvent.keyDown(window, { code: 'F13' });
        expect(h.updateRadioConfig).toHaveBeenCalledWith({ pttKey: 'F13' });
    });

    it('an org key other than Right Ctrl shows it, and offers the way back', async () => {
        h.pttKey = 'KeyV';
        render(<AdminPanelView />);
        await openRadio();
        expect(screen.getByTestId('radio-ptt-default')).toHaveTextContent('Default push-to-talk key: V');
        fireEvent.click(screen.getByRole('button', { name: 'Back to Right Ctrl' }));
        expect(h.updateRadioConfig).toHaveBeenCalledWith({ pttKey: null });
    });

    it("a refused save says the server's words, without the support reference", async () => {
        h.updateRadioConfig.mockImplementation(async () => { throw new Error("That key can't be used for push-to-talk. Pick another. (ref: 1a2b)"); });
        render(<AdminPanelView />);
        await openRadio();
        fireEvent.click(screen.getByRole('button', { name: 'Change' }));
        fireEvent.keyDown(window, { code: 'KeyQ' });
        expect(await screen.findByRole('alert')).toHaveTextContent(/^That key can't be used for push-to-talk\. Pick another\.$/);
    });
});
