import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import React from 'react';

// =============================================================================
// The client's top bar
// =============================================================================
// A Client is served in the org's own bar in place of the member sidebar and header (DashboardApp draws it for a Client
// alone: tests/dashboardGates.test.tsx holds that). Pinned here by driving the bar: the org's mark and name go Home; the
// client's places come from the manifest's own gates (CLIENT_NAV), the open one is aria-current (My requests on the
// thread too) and My requests counts the client's own rows, hidden at zero; on a phone the places fold into a menu; the
// menu keeps everything the sidebar's foot and the header's menu gave a Client; a newer build is said on the bar; the
// header's two other things a Client had stay: the org's crew count (off Home, whose hero says it) and the door to the radio
// dock where the org has a voice server (a Client joins their own request's net there).

const h = vi.hoisted(() => ({
    currentUser: { id: 7, name: 'Tala Renn', avatarUrl: '', reputation: 55, role: 'Client' } as Record<string, unknown> | null,
    rows: [] as unknown[],
    serverBuildVersion: null as string | null,
    logout: vi.fn(),
    setVolume: vi.fn(),
    playSound: vi.fn(),
    addToast: vi.fn(),
    canInstall: false,
    phone: false,
    radioConfig: {} as Record<string, unknown>,
    starCommsConfig: {} as Record<string, unknown>,
    isRadioOpen: false,
    setIsRadioOpen: vi.fn(),
    radio: { isConnected: false, isTransmitting: false, activeSpeakers: [] as unknown[], nets: [] as Array<{ room: string; name: string }>, talkRoom: null as string | null },
    duty: { dutyMode: 'availability' as string, onDutyCount: 3, dutyUnknown: false },
}));

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.currentUser, logout: h.logout }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ hydratedServiceRequests: h.rows }) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({
        serverBuildVersion: h.serverBuildVersion, brandingConfig: { name: 'Lyra Org', iconUrl: '', newRequestSoundUrl: '' }, publicPageConfig: { enabled: false },
        radioConfig: h.radioConfig, starCommsConfig: h.starCommsConfig,
    }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ isRadioOpen: h.isRadioOpen, setIsRadioOpen: h.setIsRadioOpen }) }));
vi.mock('../contexts/RadioContext', () => ({ useRadio: () => h.radio }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.duty }));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ volume: 40, setVolume: h.setVolume, addToast: h.addToast, playSound: h.playSound }),
}));
vi.mock('../hooks/usePWAInstall', () => ({ usePWAInstall: () => ({ canInstall: h.canInstall, isInstalled: false, promptInstall: vi.fn(), iosSteps: false }) }));
vi.mock('../components/layout/HeaderNotificationsBell', () => ({ default: () => <button type="button">Notifications</button> }));
vi.mock('../components/layout/usePhoneBar', () => ({ usePhoneBar: () => h.phone }));

const ClientTopBar = (await import('../components/layout/ClientTopBar')).default;

const gate = (perms: string[] = []) => ({ hasPermission: (p: string) => perms.includes(p), isClient: true, features: undefined, governmentsEnabled: false });
const go = vi.fn();
const renderBar = (view = 'dashboard', perms: string[] = []) => render(<ClientTopBar activeView={view} setActiveView={go} gate={gate(perms)} />);
const places = () => within(screen.getByRole('navigation', { name: 'Your places' })).getAllByRole('button');
const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'Your account' }));
/** The open menu's body (the places on the bar carry a My account of their own). */
const menu = () => screen.getByTestId('avatar-menu-head').parentElement as HTMLElement;

beforeEach(() => {
    vi.clearAllMocks();
    h.currentUser = { id: 7, name: 'Tala Renn', avatarUrl: '', reputation: 55, role: 'Client' };
    h.rows = [];
    h.serverBuildVersion = null;
    h.canInstall = false;
    h.phone = false;
    h.radioConfig = {};
    h.starCommsConfig = {};
    h.isRadioOpen = false;
    h.radio = { isConnected: false, isTransmitting: false, activeSpeakers: [], nets: [], talkRoom: null };
    h.duty = { dutyMode: 'availability', onDutyCount: 3, dutyUnknown: false };
});
afterEach(() => cleanup());

describe('the bar', () => {
    it('is the org\'s: its mark and name go Home, and the bar names no page (no heading in it)', () => {
        renderBar('requests');
        const bar = screen.getByTestId('client-top-bar');
        expect(within(bar).queryAllByRole('heading')).toHaveLength(0);
        fireEvent.click(screen.getByTestId('client-top-bar-org'));
        expect(go).toHaveBeenCalledWith('dashboard');
        expect(screen.getByTestId('client-top-bar-org')).toHaveTextContent('Lyra Org');
    });

    it('carries the client\'s places by the manifest\'s gates: Marketplace only where its gate opens', () => {
        renderBar();
        expect(places().map((b) => b.getAttribute('data-client-place'))).toEqual(['dashboard', 'requests', 'account']);
    });

    it('lights the open place, and My requests on the request\'s own page too', () => {
        const first = renderBar('dashboard');
        expect(places()[0]).toHaveAttribute('aria-current', 'page');
        expect(places().filter((b) => b.hasAttribute('aria-current'))).toHaveLength(1);
        first.unmount();
        renderBar('request-detail');
        expect(places()[1]).toHaveAttribute('aria-current', 'page');
        fireEvent.click(places()[2]);
        expect(go).toHaveBeenCalledWith('account');
    });

    it('counts the client\'s own requests on My requests, and shows no count at zero', () => {
        const first = renderBar();
        expect(screen.queryByTestId('nav-count-requests')).toBeNull();
        first.unmount();
        h.rows = [{ id: 'SR-1', clientId: 7 }, { id: 'SR-2', clientId: 7 }, { id: 'SR-3', clientId: 8 }];
        renderBar();
        expect(within(places()[1]).getByTestId('nav-count-requests')).toHaveTextContent('2');
    });

    it('says a newer build on the bar, with its reload; nothing when the builds agree', () => {
        const first = renderBar();
        expect(screen.queryByTestId('client-new-build')).toBeNull();
        first.unmount();
        h.serverBuildVersion = '99.0.0';
        renderBar();
        expect(screen.getByTestId('client-new-build')).toHaveAccessibleName('New build · reload');
    });

    it('on a phone folds the places into a menu by the org\'s name', () => {
        h.phone = true;
        renderBar('requests');
        expect(screen.queryByRole('navigation', { name: 'Your places' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
        expect(places().map((b) => b.textContent)).toEqual(['Home', 'My requests', 'My account']);
        expect(places()[1]).toHaveAttribute('aria-current', 'page');
    });
});

describe('the radio: the door to the dock, where the org has a voice server', () => {
    it('on a desk a pill opens and closes the dock; absent, never greyed, with no voice server', () => {
        const first = renderBar('requests');
        expect(screen.queryByTestId('radio-chip')).toBeNull();
        expect(screen.queryByRole('button', { name: /^Radio/ })).toBeNull();
        first.unmount();
        h.radioConfig = { configured: true };
        renderBar('requests');
        const pill = screen.getByTestId('radio-chip');
        expect(pill).toHaveAccessibleName('Radio');
        expect(pill).toHaveAttribute('aria-pressed', 'false');
        fireEvent.click(pill);
        expect(h.setIsRadioOpen).toHaveBeenCalledWith(true);
    });

    it('Star Comms is a voice server too; while connected the pill names the hot net and says its state in words', () => {
        h.starCommsConfig = { configured: true };
        h.isRadioOpen = true;
        h.radio = { isConnected: true, isTransmitting: false, activeSpeakers: [], nets: [{ room: 'r-1', name: 'Your request' }], talkRoom: 'r-1' };
        renderBar();
        const pill = screen.getByTestId('radio-chip');
        expect(pill).toHaveAccessibleName('Radio · Your request · connected');
        expect(pill).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByTestId('radio-chip-label')).toHaveTextContent('Your request');
        fireEvent.click(pill);
        expect(h.setIsRadioOpen).toHaveBeenCalledWith(false);
    });

    it('on a phone the radio is a row in the menu that opens the dock, never a pill on the bar', () => {
        h.phone = true;
        const first = renderBar();
        openMenu();
        expect(within(menu()).queryByRole('button', { name: 'Radio' })).toBeNull();
        first.unmount();
        h.radioConfig = { configured: true };
        renderBar();
        expect(screen.queryByTestId('radio-chip')).toBeNull();
        openMenu();
        fireEvent.click(within(menu()).getByRole('button', { name: 'Radio' }));
        expect(h.setIsRadioOpen).toHaveBeenCalledWith(true);
    });
});

describe('the crew count: the org\'s one on-duty reading', () => {
    it('is said on the bar on a desk off Home, in the org\'s words; Home\'s hero says it there', () => {
        const first = renderBar('requests');
        expect(screen.getByTestId('duty-crews-chip')).toHaveTextContent('3 crews on duty');
        expect(screen.getByTestId('duty-crews-chip').tagName).not.toBe('BUTTON');
        first.unmount();
        const home = renderBar('dashboard');
        expect(screen.queryByTestId('duty-crews-chip')).toBeNull();
        home.unmount();
        h.duty = { dutyMode: 'availability', onDutyCount: 0, dutyUnknown: false };
        renderBar('request-detail');
        expect(screen.getByTestId('duty-crews-chip')).toHaveTextContent('No crews on duty');
    });

    it.each([
        ['duty off', { dutyMode: 'off', onDutyCount: 0, dutyUnknown: false }],
        ['a reading that could not be taken', { dutyMode: 'availability', onDutyCount: 0, dutyUnknown: true }],
    ])('says nothing with %s: never a confident zero', (_label, duty) => {
        h.duty = duty;
        renderBar('account');
        expect(screen.queryByTestId('duty-crews-chip')).toBeNull();
        expect(document.body.textContent).not.toMatch(/on duty/);
    });

    it('is not on the phone\'s bar', () => {
        h.phone = true;
        renderBar('requests');
        expect(screen.queryByTestId('duty-crews-chip')).toBeNull();
    });
});

describe('the client\'s menu: what the sidebar\'s foot and the header\'s menu gave them', () => {
    it('names who is signed in as a Client, with their reputation here, and never a rank or a role\'s name', () => {
        renderBar();
        openMenu();
        const head = screen.getByTestId('avatar-menu-head');
        expect(head).toHaveTextContent('Tala Renn');
        expect(head).toHaveTextContent('Client');
        expect(screen.getByTestId('avatar-menu-reputation')).toHaveTextContent('55');
    });

    it('holds My account, What\'s new with the build, the audio volume and its test, and Sign out everywhere', () => {
        renderBar();
        openMenu();
        fireEvent.click(within(menu()).getByRole('button', { name: 'My account' }));
        expect(go).toHaveBeenCalledWith('account');
        openMenu();
        fireEvent.click(within(menu()).getByRole('button', { name: /What's new/ }));
        expect(go).toHaveBeenCalledWith('changelog');
        openMenu();
        expect(screen.queryByRole('link', { name: /news|roadmap/i })).toBeNull();
        fireEvent.change(screen.getByRole('slider', { name: 'Audio volume' }), { target: { value: '70' } });
        expect(h.setVolume).toHaveBeenCalledWith(70);
        fireEvent.click(screen.getByRole('button', { name: 'Test audio' }));
        expect(h.addToast).toHaveBeenCalledWith('No sound configured', null, '', expect.objectContaining({ variant: 'warning' }));
        fireEvent.click(screen.getByRole('button', { name: 'Sign out everywhere' }));
        expect(h.logout).toHaveBeenCalledTimes(1);
    });

    it('offers Install app only while there is a way in, and Help in the menu only on a phone', () => {
        const first = renderBar();
        openMenu();
        expect(screen.queryByRole('button', { name: 'Install app' })).toBeNull();
        expect(within(menu()).queryByRole('button', { name: 'Help' })).toBeNull();
        first.unmount();
        h.canInstall = true;
        h.phone = true;
        renderBar();
        openMenu();
        expect(screen.getByRole('button', { name: 'Install app' })).toBeInTheDocument();
        expect(within(menu()).getByRole('button', { name: 'Help' })).toBeInTheDocument();
    });

    it('draws nothing without a signed-in client', () => {
        h.currentUser = null;
        renderBar();
        expect(screen.queryByTestId('client-top-bar')).toBeNull();
    });
});
