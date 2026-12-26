import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';

// =============================================================================
// The `radio` link (lib/commsVoice.ts RADIO_LINK) every voice notice carries (a move, an ask, an invite, an
// all-stations call) opens the DOCK. It is not a view: the bell's row (useOpenNotificationLink) and a push's url
// (`/?view=radio`, read at boot by AddressableRecords) open the radio over the screen the member is on — no
// navigation, no "could not be opened" toast, and the address bar never keeps `view=radio`. Harness: the real
// NavigationProvider, the real address bar and the real bell hook.
// =============================================================================

const h = vi.hoisted(() => ({ addToast: vi.fn(), openEam: vi.fn() }));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Pilot Five', role: 'Member', roleId: 2, permissions: [] }, hasPermission: () => false }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { clientRoleId: 1, features: {} } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => h.openEam }));
vi.mock('../services/apiService', () => ({
    default: {
        getServiceRequest: vi.fn(async () => { throw new Error('the radio link must not fetch a request'); }),
        getOperation: vi.fn(async () => { throw new Error('the radio link must not fetch an operation'); }),
    },
}));

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const AddressableRecords = (await import('../components/layout/AddressableRecords')).default;
const { useOpenNotificationLink } = await import('../hooks/useOpenNotificationLink');
const { RADIO_LINK } = await import('../lib/commsVoice');
const { useShellFlags } = await import('../contexts/useShellFlags');

function Shell() {
    const { activeView } = useNavigation();
    const { isRadioOpen } = useShellFlags();
    const open = useOpenNotificationLink();
    return (
        <>
            <AddressableRecords />
            <button type="button" onClick={() => open(RADIO_LINK)}>bell radio</button>
            <button type="button" onClick={() => open(`?view=${RADIO_LINK}`)}>bell radio address</button>
            <output data-testid="view">{activeView}</output>
            <output data-testid="dock">{isRadioOpen ? 'open' : 'shut'}</output>
        </>
    );
}

const flush = async () => { await act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); }); };

beforeEach(() => {
    h.addToast.mockReset();
    window.history.replaceState(null, '', '/');
});
afterEach(() => cleanup());

describe('the radio link opens the dock, wherever it comes from', () => {
    it('a bell row: the dock opens, nothing navigates, nothing is refused', async () => {
        render(<NavigationProvider><Shell /></NavigationProvider>);
        await flush();
        const viewBefore = screen.getByTestId('view').textContent;
        expect(screen.getByTestId('dock')).toHaveTextContent('shut');
        fireEvent.click(screen.getByRole('button', { name: 'bell radio' }));
        await flush();
        expect(screen.getByTestId('dock')).toHaveTextContent('open');
        expect(screen.getByTestId('view')).toHaveTextContent(viewBefore ?? '');
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('the address form a push url carries, followed from the bell, does the same', async () => {
        render(<NavigationProvider><Shell /></NavigationProvider>);
        await flush();
        fireEvent.click(screen.getByRole('button', { name: 'bell radio address' }));
        await flush();
        expect(screen.getByTestId('dock')).toHaveTextContent('open');
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('a push tapped (the app opens on /?view=radio): the dock opens over the start view and the bar forgets view=radio', async () => {
        window.history.replaceState(null, '', '/?view=radio');
        render(<NavigationProvider><Shell /></NavigationProvider>);
        await flush();
        await flush();
        expect(screen.getByTestId('dock')).toHaveTextContent('open');
        expect(screen.getByTestId('view')).not.toHaveTextContent('radio');
        expect(window.location.search).not.toContain('view=radio');
        expect(h.addToast).not.toHaveBeenCalled();
    });
});
