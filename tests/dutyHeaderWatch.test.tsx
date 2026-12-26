import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import React from 'react';

// =============================================================================
// The header's watch branch (Personnel 2f: "the watch sets the end time")
// =============================================================================
// In Watches mode, from the board's `myWatch` (the viewer's own held slot) while it can be answered (30 minutes before it
// starts to its end, the window the server's start allows):
//   - off duty, the control reads "Your watch 19:00 to 23:00" and offers Go on duty alone: no role picker, no end (no
//     "On for 3 hours"); going on sends the slot's id and nothing else;
//   - outside the window, below Watches, or with no watch, the control is Availability's, unchanged;
//   - already on duty on a shift ending first, the panel offers to stay on until the watch's end (the slot's id, which the
//     server takes as a top-up to that end); once the board carries the extended shift, the header reads that end;
//   - lapsed, Start again answers the watch;
//   - a watch the board could not read is said, never "no watch".

const NOW = Date.parse('2026-09-20T18:45:00.000Z');
const MIN = 60_000;
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
const START = Date.parse('2026-09-20T19:00:00.000Z');
const END = Date.parse('2026-09-20T23:00:00.000Z');

const watch = (over: Record<string, unknown> = {}) => ({
    id: 'w-1', capability: 'Medical', startsAt: new Date(START).toISOString(), endsAt: new Date(END).toISOString(), before: null, after: null, ...over,
});
const shift = (over: Record<string, unknown> = {}) => ({
    id: 'shift-1', userId: 5, capability: null, startedAt: at(-60 * MIN), endsAt: at(75 * MIN), toppedUpAt: null,
    endedAt: null, endedReason: null, clearedBy: null, state: 'available', ...over,
});

const h = vi.hoisted(() => ({
    dutyMode: 'watches',
    myShift: null as Record<string, unknown> | null,
    myWatch: null as Record<string, unknown> | null,
    myWatchUnknown: false,
    dutyReads: 0,
    startDuty: vi.fn(async (_i: unknown) => undefined),
    serviceTypes: [{ name: 'Medical' }] as Record<string, unknown>[],
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 5, name: 'Pilot Five', avatarUrl: '/a.png', role: 'Member', rank: { name: 'Ensign' }, timezone: 'UTC', dateFormat: 'iso_24h' },
        logout: vi.fn(),
        hasPermission: (p: string) => p === 'user:toggle_duty',
        idleTime: 0,
        startDuty: h.startDuty, topUpDuty: vi.fn(), endDuty: vi.fn(), clearDuty: vi.fn(),
        formCrew: vi.fn(), joinCrew: vi.fn(), leaveCrew: vi.fn(),
    }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: null }) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: { name: 'Lyra Org', dutyTimeoutMinutes: 30 }, radioConfig: { configured: false }, serviceTypes: h.serviceTypes }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: [], dutyMode: h.dutyMode, onDutyCount: 0, shifts: h.myShift ? [h.myShift] : [], myShift: h.myShift,
        specializationTags: [], elements: [], elementsUnknown: false, elementsWithheld: false, myElement: null,
        myWatch: h.myWatch, myWatchUnknown: h.myWatchUnknown, dutyReads: h.dutyReads,
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ volume: 50, setVolume: () => {}, addToast: vi.fn(), playSound: () => {} }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ isRadioOpen: false, setIsRadioOpen: vi.fn(), isTogglingDuty: false }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openIssueEamModal: vi.fn() }) }));
vi.mock('../contexts/RadioContext', () => ({ useRadio: () => ({ isConnected: false, isTransmitting: false, activeSpeakers: [], nets: [] }) }));
vi.mock('../components/layout/HeaderNotificationsBell', () => ({ default: () => <div data-testid="bell" /> }));

const Header = (await import('../components/layout/Header')).default;

const header = () => <Header activeView="dashboard" setActiveView={() => {}} toggleMobileSidebar={() => {}} isMobileSidebarOpen={false} />;
const trigger = () => screen.getByTestId('duty-toggle');
const openPanel = () => fireEvent.click(trigger());
const theStartForm = () => screen.queryByTestId('duty-start-form');

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    h.dutyMode = 'watches';
    h.myShift = null;
    h.myWatch = watch();
    h.myWatchUnknown = false;
    h.serviceTypes = [{ name: 'Medical' }];
    h.startDuty.mockClear();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('off duty, a held watch in its window', () => {
    it('reads "Your watch 19:00 to 23:00" and offers Go on duty alone: no role picker and no end', () => {
        render(header());
        expect(trigger()).toHaveTextContent(/Your watch\s*19:00 to 23:00/);
        openPanel();
        expect(screen.getByTestId('duty-watch')).toHaveTextContent('Your watch 19:00 to 23:00');
        expect(screen.getByRole('button', { name: 'Go on duty' })).toBeInTheDocument();
        expect(screen.queryByRole('combobox')).toBeNull();
        expect(screen.queryByText('On for 3 hours')).toBeNull();
        expect(theStartForm()).toBeNull();
    });

    it('Go on duty sends the slot\'s id and nothing else (the slot sets the end and the role)', async () => {
        render(header());
        openPanel();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go on duty' })); });
        expect(h.startDuty).toHaveBeenCalledTimes(1);
        expect(h.startDuty.mock.calls[0][0]).toStrictEqual({ watchId: 'w-1' });
    });

    it('opens 30 minutes before the watch starts and holds to its end, as the server\'s start does', () => {
        h.myWatch = watch({ startsAt: at(29 * MIN), endsAt: at(4 * 60 * MIN) });
        render(header());
        expect(trigger()).toHaveTextContent('Your watch');
        cleanup();
        h.myWatch = watch({ startsAt: at(-3 * 60 * MIN), endsAt: at(MIN) });
        render(header());
        expect(trigger()).toHaveTextContent('Your watch');
    });
});

describe('Availability\'s control, unchanged, everywhere else', () => {
    it.each([
        ['more than 30 minutes before it starts', () => { h.myWatch = watch({ startsAt: at(31 * MIN), endsAt: at(4 * 60 * MIN) }); }],
        ['once it has ended', () => { h.myWatch = watch({ startsAt: at(-4 * 60 * MIN), endsAt: at(0) }); }],
        ['below Watches (a board that still carried one)', () => { h.dutyMode = 'elements'; }],
        ['with no watch', () => { h.myWatch = null; }],
    ])('%s: Go on duty with the role picker and On for 3 hours', (_label, arrange) => {
        arrange();
        render(header());
        expect(trigger()).toHaveTextContent('Go on duty');
        expect(trigger()).not.toHaveTextContent('Your watch');
        openPanel();
        expect(theStartForm()).not.toBeNull();
        expect(screen.getByText('On for 3 hours')).toBeInTheDocument();
        expect(screen.queryByTestId('duty-watch')).toBeNull();
    });

    it('a watch the board could not read is said, and the plain control stays', () => {
        h.myWatch = null;
        h.myWatchUnknown = true;
        render(header());
        openPanel();
        expect(screen.getByTestId('duty-watch-unknown')).toHaveTextContent('Your watches couldn’t be read.');
        expect(screen.getByText('On for 3 hours')).toBeInTheDocument();
    });
});

describe('already on duty', () => {
    it('a shift ending before the watch offers to stay on until its end; the board\'s extended shift then reads that end', async () => {
        h.myShift = shift({ endsAt: at(75 * MIN) });   // 20:00, inside the watch
        const { rerender } = render(header());
        openPanel();
        expect(screen.getByTestId('duty-watch')).toHaveTextContent('Your watch 19:00 to 23:00');
        expect(trigger()).toHaveTextContent('1h 15m left');
        expect(screen.queryByTestId('duty-watch-on')).toBeNull();
        const stay = screen.getByRole('button', { name: 'Stay on until 23:00' });
        await act(async () => { fireEvent.click(stay); });
        expect(h.startDuty.mock.calls[0][0]).toStrictEqual({ watchId: 'w-1' });
        // The server extended the live shift to the slot's end (never shortened): the board carries it, the header reads it.
        h.myShift = shift({ endsAt: new Date(END).toISOString(), toppedUpAt: at(0) });
        h.dutyReads += 1;
        rerender(header());
        expect(screen.queryByRole('button', { name: /^Stay on until/ })).toBeNull();
        expect(screen.getByTestId('duty-watch-on')).toHaveTextContent('On until 23:00');
        expect(trigger()).toHaveTextContent('4h 15m left');
    });

    it('Stay on until, pressed and held, says "Staying on", never "Going on"; off duty, Go on duty still says "Going on duty"', async () => {
        h.startDuty.mockImplementation(() => new Promise<undefined>(() => undefined));
        try {
            h.myShift = shift({ endsAt: at(75 * MIN) });
            const view = render(header());
            openPanel();
            await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stay on until 23:00' })); });
            expect(h.startDuty.mock.calls[0][0]).toStrictEqual({ watchId: 'w-1' });
            expect(screen.getByTestId('duty-changing')).toHaveTextContent('Staying on');
            expect(trigger()).not.toHaveTextContent('Going on');
            view.unmount();
            h.myShift = null;
            render(header());
            openPanel();
            await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go on duty' })); });
            expect(screen.getByTestId('duty-changing')).toHaveTextContent('Going on duty');
        } finally {
            h.startDuty.mockImplementation(async () => undefined);
        }
    });

    it('a shift already running past the watch offers nothing more and reads its own end; the watch is still named', () => {
        h.myShift = shift({ endsAt: new Date(END + 30 * MIN).toISOString() });
        render(header());
        openPanel();
        expect(screen.getByTestId('duty-watch')).toHaveTextContent('Your watch 19:00 to 23:00');
        expect(screen.getByTestId('duty-watch-on')).toHaveTextContent('On until 23:30');
        expect(screen.queryByRole('button', { name: /^Stay on until/ })).toBeNull();
    });

    it('lapsed in the window, Start again answers the watch', async () => {
        h.myShift = shift({ endsAt: at(-5 * MIN), endedAt: at(-5 * MIN), endedReason: 'expired', state: 'lapsed', capability: 'Escort' });
        render(header());
        openPanel();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start again' })); });
        expect(h.startDuty.mock.calls[0][0]).toStrictEqual({ watchId: 'w-1' });
    });
});
