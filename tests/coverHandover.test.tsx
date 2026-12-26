import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react';
import React from 'react';

// =============================================================================
// The header's handover line
// =============================================================================
// The line is the board's `myWatch` handover, which the server reads off the cover (the slot of the same capability
// ending exactly as the viewer's starts, and the one starting exactly as it ends). Driven through the REAL MembersProvider
// (the board lands through its slice setter, the names through its roster and the chip) and the REAL header:
//   - From and To name the holders of the joining slots, as member chips from the roster;
//   - a joining slot with no holder reads "To Nobody yet" (the gap); a side no slot joins is not drawn, and with neither
//     the line is not drawn; a former member reads by the label the server sends;
//   - the line is current with the cover: a cover signal re-reads the board for a viewer with a watch line (somebody
//     dropping the next slot turns "To K. Osei" into "To Nobody yet"), and for nobody else.

const NOW = Date.parse('2026-09-20T18:45:00.000Z');
const at = (iso: string) => iso;

const h = vi.hoisted(() => ({
    setters: {} as Record<string, (data: unknown) => void>,
    permissions: ['user:toggle_duty'] as string[],
    startDuty: vi.fn(async (_i: unknown) => undefined),
}));

vi.mock('../contexts/DataCoreContext', () => ({
    DUTY_COVER_RELAY_EVENT: 'app:realtime:duty-cover',
    REALTIME_RECONNECTED_EVENT: 'app:realtime:reconnected',
    useDataCore: () => ({
        rpcAction: vi.fn(async () => ({})),
        registerSliceSetter: (key: string, fn: (data: unknown) => void) => { h.setters[key] = fn; return () => {}; },
        touchMember: () => {},
    }),
}));
vi.mock('../services/apiService', () => ({ default: { getDutyCover: vi.fn() } }));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 5, name: 'Pilot Five', avatarUrl: '/a.png', role: 'Member', rank: { name: 'Ensign' }, timezone: 'UTC', dateFormat: 'iso_24h' },
        logout: vi.fn(),
        hasPermission: (p: string) => h.permissions.includes(p),
        idleTime: 0,
        startDuty: h.startDuty, topUpDuty: vi.fn(), endDuty: vi.fn(), clearDuty: vi.fn(),
        formCrew: vi.fn(), joinCrew: vi.fn(), leaveCrew: vi.fn(),
    }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: null }) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: { name: 'Lyra Org', dutyTimeoutMinutes: 30 }, radioConfig: { configured: false }, serviceTypes: [] }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ volume: 50, setVolume: () => {}, addToast: vi.fn(), playSound: () => {} }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ isRadioOpen: false, setIsRadioOpen: vi.fn(), isTogglingDuty: false, viewMemberProfile: vi.fn() }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openIssueEamModal: vi.fn() }) }));
vi.mock('../contexts/RadioContext', () => ({ useRadio: () => ({ isConnected: false, isTransmitting: false, activeSpeakers: [], nets: [] }) }));
vi.mock('../components/layout/HeaderNotificationsBell', () => ({ default: () => <div data-testid="bell" /> }));

const { MembersProvider, useMembers } = await import('../contexts/MembersContext');
const Header = (await import('../components/layout/Header')).default;

type Joins = { holder: { id: number } | { former: string } | null } | null;
const myWatch = (before: Joins, after: Joins) => ({
    id: 'w-1', capability: 'Medical', startsAt: at('2026-09-20T19:00:00.000Z'), endsAt: at('2026-09-20T23:00:00.000Z'), before, after,
});
const board = (watch: unknown, extra: Record<string, unknown> = {}) => ({
    mode: 'watches', onDutyCount: 0, shifts: [], ...(watch ? { myWatch: watch } : {}), ...extra,
});
const user = (id: number, name: string) => ({ id, name, avatarUrl: null, roleId: 2, role: 'Member', isDuty: false });

let refreshDuty: Mock<() => Promise<void>>;
function Wire() {
    const m = useMembers();
    React.useEffect(() => m.registerRefreshDuty(refreshDuty), [m]);
    return null;
}
const land = (b: unknown) => act(() => { h.setters.duty({ duty: b }); });
const mount = async (b: unknown) => {
    render(
        <MembersProvider>
            <Wire />
            <Header activeView="dashboard" setActiveView={() => {}} toggleMobileSidebar={() => {}} isMobileSidebarOpen={false} />
        </MembersProvider>,
    );
    act(() => {
        h.setters.users({ users: [user(5, 'Pilot Five'), user(7, 'K. Osei'), user(8, 'R. Vance')], usersMeta: null });
        h.setters.currentUser({ currentUser: { id: 5 } });
    });
    await land(b);
};
const openPanel = () => fireEvent.click(screen.getByTestId('duty-toggle'));
const handover = () => screen.queryByTestId('duty-watch-handover');

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    h.setters = {};
    h.permissions = ['user:toggle_duty'];
    h.startDuty.mockClear();
    refreshDuty = vi.fn(async () => undefined);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('From and To, from the slots that join the watch on the cover', () => {
    it('From names the holder handing over, To the holder taking on, each as the member\'s chip', async () => {
        await mount(board(myWatch({ holder: { id: 7 } }, { holder: { id: 8 } })));
        openPanel();
        const line = handover() as HTMLElement;
        expect(within(screen.getByTestId('duty-watch-from')).getByText('From')).toBeInTheDocument();
        expect(screen.getByTestId('duty-watch-from').querySelector('[data-member-chip]')).toHaveTextContent('K. Osei');
        expect(screen.getByTestId('duty-watch-to').querySelector('[data-member-chip]')).toHaveTextContent('R. Vance');
        expect(line).toHaveTextContent(/^From.*K\. Osei\s*To.*R\. Vance$/);
    });

    it('a joining slot nobody holds reads "To Nobody yet", in the risk tone', async () => {
        await mount(board(myWatch({ holder: { id: 7 } }, { holder: null })));
        openPanel();
        expect(screen.getByTestId('duty-watch-to')).toHaveTextContent(/^To\s*Nobody yet$/);
        expect(within(screen.getByTestId('duty-watch-to')).getByText('Nobody yet')).toHaveClass('text-risk');
        expect(screen.getByTestId('duty-watch-from')).toHaveTextContent('K. Osei');
    });

    it('a side no slot joins is not drawn; with neither, there is no line; a former member reads by the server\'s label', async () => {
        await mount(board(myWatch(null, { holder: { former: 'A former member' } })));
        openPanel();
        expect(screen.queryByTestId('duty-watch-from')).toBeNull();
        expect(screen.getByTestId('duty-watch-to')).toHaveTextContent(/^Tos*A former member$/);
        await land(board(myWatch(null, null)));
        expect(handover()).toBeNull();
        expect(screen.getByTestId('duty-watch')).toHaveTextContent('Your watch 19:00 to 23:00');
        // A board that no longer carries it (dropped, or the mode lowered) clears it: the plain control returns.
        await land(board(null));
        expect(screen.queryByTestId('duty-watch')).toBeNull();
        expect(screen.getByTestId('duty-toggle')).toHaveTextContent('Go on duty');
    });
});

describe('the line stays current with the cover', () => {
    it('a cover signal re-reads the board for a viewer with a watch line, and the next board\'s gap reads Nobody yet', async () => {
        await mount(board(myWatch({ holder: { id: 7 } }, { holder: { id: 8 } })));
        openPanel();
        expect(screen.getByTestId('duty-watch-to')).toHaveTextContent('R. Vance');
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:duty-cover')); });
        expect(refreshDuty).toHaveBeenCalledTimes(1);
        // R. Vance dropped the next slot: the board read again carries it as a gap.
        await land(board(myWatch({ holder: { id: 7 } }, { holder: null })));
        expect(screen.getByTestId('duty-watch-to')).toHaveTextContent(/To\s*Nobody yet/);
    });

    it('a viewer the board gave no watch line (or below Watches) does not re-read the board on a cover signal', async () => {
        await mount(board(null));
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:duty-cover')); });
        expect(refreshDuty).not.toHaveBeenCalled();
        await land(board(myWatch(null, null), { mode: 'elements' }));
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:duty-cover')); });
        expect(refreshDuty).not.toHaveBeenCalled();
        // A watch line the board could not read is re-read too: it is not "no watch".
        await land(board(null, { myWatchUnknown: true }));
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:duty-cover')); });
        expect(refreshDuty).toHaveBeenCalledTimes(1);
    });
});
