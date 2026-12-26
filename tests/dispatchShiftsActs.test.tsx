import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act, waitFor } from '@testing-library/react';
import React from 'react';
import type { DutyCover, DutyCoverSlot } from '../types';

// =============================================================================
// The keeper's acts on Dispatch's Shifts tab, pressed on the Shifts tab's own copy of the Rota and the Cover and driven to
// the wire. The REAL ShiftsTab, RotaTab, CoverTab and useWeekCover over the REAL MembersProvider; only the rpc and the
// cover's read are fakes. What reaches the server.
//   - Rota, Add watches: `duty:add_watches` with the pattern in the keeper's zone (the days left of this week, the window, one
//     week, no capability picked: any), nobody assigned;
//   - Rota, Repeat last week: `duty:repeat_week` with the Monday before the week shown and the zone, nothing else;
//   - Rota, Remove (after its confirm): `duty:remove_watch` with the watch's id;
//   - Cover, Drop on the viewer's own slot: `duty:drop_watch` with the watch's id.
// =============================================================================

const VIEWER = 99;
// A Wednesday: this week's Monday is 23 November, last week's 16 November; Thursday to Sunday are still ahead.
const WEEK_NOW = Date.parse('2026-11-25T10:00:00.000Z');
const at = (hours: number) => new Date(WEEK_NOW + hours * 3_600_000).toISOString();

const h = vi.hoisted(() => ({
    rpc: vi.fn(async (_action: string, _payload?: unknown): Promise<unknown> => ({ added: 2 })),
    cover: null as unknown,
    getDutyCover: vi.fn(async (_week: string | null, _zone: string): Promise<unknown> => null),
    confirm: vi.fn(async (_opts: unknown) => true),
    addToast: vi.fn(),
}));

vi.mock('../contexts/DataCoreContext', () => ({
    DUTY_COVER_RELAY_EVENT: 'app:realtime:duty-cover',
    REALTIME_RECONNECTED_EVENT: 'app:realtime:reconnected',
    useDataCore: () => ({ rpcAction: h.rpc, registerSliceSetter: () => () => {}, touchMember: () => {} }),
}));
vi.mock('../services/apiService', () => ({ default: { getDutyCover: h.getDutyCover } }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: VIEWER, name: 'Keeper', role: 'Dispatcher', roleId: 3 },
        hasPermission: (p: string) => ['request:dispatch', 'user:toggle_duty'].includes(p),
    }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' }, date: (iso: string) => iso.slice(0, 10) }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: [] }) }));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast: h.addToast, confirm: h.confirm, playSound: () => {}, volume: 50, setVolume: () => {} }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewMemberProfile: vi.fn() }) }));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }),
}));

const { MembersProvider } = await import('../contexts/MembersContext');
const ShiftsTab = (await import('../components/views/operations/dispatch/ShiftsTab')).default;

const slot = (over: Partial<DutyCoverSlot> = {}): DutyCoverSlot => ({
    id: 'w-1', capability: 'Medical', startsAt: at(26), endsAt: at(30), holder: null, mine: false, gap: true, takeAt: at(-1), ...over,
});
const coverOf = (slots: DutyCoverSlot[]): DutyCover => ({
    mode: 'watches', timeZone: 'UTC', week: 0, startsAt: '2026-11-23T00:00:00.000Z', endsAt: '2026-11-30T00:00:00.000Z', slots,
    meta: { returned: slots.length, cap: 400, saturated: false } as never, gaps: slots.filter((s) => s.gap).length,
});
const sent = (action: string) => h.rpc.mock.calls.filter(([a]) => a === action).map(([, payload]) => payload);
const mount = async (cover: DutyCover) => {
    h.cover = cover;
    render(<MembersProvider><ShiftsTab /></MembersProvider>);
    await waitFor(() => expect(screen.getByTestId('rota-tab')).not.toHaveAttribute('aria-busy', 'true'));
    // The week's read has landed: the Rota draws it.
    await waitFor(() => expect(h.getDutyCover).toHaveBeenCalledWith(null, 'UTC'));
    await act(async () => { await Promise.resolve(); });
};

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(WEEK_NOW);
    h.rpc.mockClear();
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
    h.addToast.mockReset();
    h.getDutyCover.mockReset();
    h.getDutyCover.mockImplementation(async () => h.cover);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the Rota on the Shifts tab', () => {
    it('Add watches sends duty:add_watches with the pattern in the keeper\'s zone, nobody assigned', async () => {
        await mount(coverOf([]));
        const rota = screen.getByTestId('rota-tab');
        fireEvent.click(within(rota).getByRole('button', { name: 'Thursday' }));
        fireEvent.click(within(rota).getByRole('button', { name: 'Saturday' }));
        await act(async () => { fireEvent.click(within(rota).getByRole('button', { name: 'Add watches' })); });
        await waitFor(() => expect(sent('duty:add_watches')).toHaveLength(1));
        expect(sent('duty:add_watches')[0]).toEqual({
            capability: null, weekOf: '2026-11-23', days: [3, 5], start: '19:00', end: '23:00', weeks: 1, timeZone: 'UTC',
        });
        expect(h.rpc).toHaveBeenCalledTimes(1);
    });

    it('Repeat last week sends duty:repeat_week with the Monday before and the zone, nothing else', async () => {
        await mount(coverOf([]));
        await act(async () => { fireEvent.click(within(screen.getByTestId('rota-tab')).getByRole('button', { name: 'Repeat last week' })); });
        await waitFor(() => expect(sent('duty:repeat_week')).toHaveLength(1));
        expect(sent('duty:repeat_week')[0]).toEqual({ weekOf: '2026-11-16', timeZone: 'UTC' });
        expect(h.rpc).toHaveBeenCalledTimes(1);
    });

    it('Remove, once confirmed, sends duty:remove_watch with the watch\'s id', async () => {
        await mount(coverOf([slot({ id: 'w-7' })]));
        await act(async () => { fireEvent.click(within(screen.getByTestId('rota-slots')).getByRole('button', { name: /^Remove / })); });
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Remove this watch?', confirmText: 'Remove' }));
        await waitFor(() => expect(sent('duty:remove_watch')).toHaveLength(1));
        expect(sent('duty:remove_watch')[0]).toEqual({ watchId: 'w-7' });
        expect(h.rpc).toHaveBeenCalledTimes(1);
    });
});

describe('the Cover on the Shifts tab', () => {
    it('Drop on the viewer\'s own slot sends duty:drop_watch with the watch\'s id', async () => {
        await mount(coverOf([slot({ id: 'w-2', mine: true, gap: false, holder: { id: VIEWER }, takeAt: null })]));
        fireEvent.click(screen.getByRole('tab', { name: 'Cover' }));
        const cover = screen.getByTestId('cover-tab');
        await act(async () => { fireEvent.click(within(cover).getByRole('button', { name: /^Drop/ })); });
        await waitFor(() => expect(sent('duty:drop_watch')).toHaveLength(1));
        expect(sent('duty:drop_watch')[0]).toEqual({ watchId: 'w-2' });
        expect(sent('duty:claim_watch')).toHaveLength(0);
        expect(h.rpc).toHaveBeenCalledTimes(1);
    });
});
