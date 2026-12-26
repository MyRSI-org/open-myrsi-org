import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, waitFor } from '@testing-library/react';

// =============================================================================
// v16 Events EB: an answer is drawn from the act's own result (lib/db/events.ts answerEvent `{ eventId, myAnswer }`) the
// moment it lands, not only once the page's re-read does. On a slow re-read the pressed word reads pressed, so a second press
// is a take-back the member can see, never a quiet one. The event page through the real router harness.
// =============================================================================

const h = vi.hoisted(() => ({
    hold: false,
    detail: null as unknown,
    rpc: vi.fn(),
    fmt: Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Kael', organizationId: 'org-1', roleId: 2 }, hasPermission: (p: string) => p === 'operations:view' }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, units: [], orgMeta: { features: { operations: { enabled: true } }, clientRoleId: 9 } }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn() }) }));
vi.mock('../components/views/operations/centre/OperationsCentre', () => ({ default: () => <p data-testid="board">The board</p> }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: vi.fn(async () => {
            if (h.hold) return new Promise(() => undefined); // the re-read is still on the wire
            return h.detail;
        }),
    },
}));

const { evDetail, EV_A } = await import('./helpers/eventsFixtures');
const { EventsHarness } = await import('./helpers/eventsHarness');
type Handle = Parameters<typeof EventsHarness>[0]['handle'];

const pressed = (w: string) => screen.getByTestId(`event-answer-${w}`).getAttribute('aria-pressed');

beforeEach(() => {
    h.hold = false;
    h.detail = evDetail();
    h.rpc.mockReset();
    h.rpc.mockImplementation(async (_a: string, p: { eventId: string; answer: string }) => ({ eventId: p.eventId, myAnswer: p.answer }));
});
afterEach(cleanup);

const open = async () => {
    const handle: Handle = { current: null };
    render(<EventsHarness handle={handle} start={(n) => n.viewEvent(EV_A)} />);
    return screen.findByTestId('event-answer-going');
};

describe('the act\'s own answer is drawn at once', () => {
    it('Going reads pressed while the re-read is out, so a second press is the visible take-back', async () => {
        const going = await open();
        expect(pressed('going')).toBe('false');
        h.hold = true;
        await act(async () => { fireEvent.click(going); });
        await act(async () => { await Promise.resolve(); });
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(pressed('going')).toBe('true');
        expect(pressed('maybe')).toBe('false');
        // The second press takes it back, and the page says so at once.
        h.rpc.mockImplementation(async (_a: string, p: { eventId: string }) => ({ eventId: p.eventId, myAnswer: null }));
        await act(async () => { fireEvent.click(screen.getByTestId('event-answer-going')); });
        await act(async () => { await Promise.resolve(); });
        expect(h.rpc).toHaveBeenCalledTimes(2);
        expect(pressed('going')).toBe('false');
    });

    it('once the re-read lands, the page draws what the server holds', async () => {
        const going = await open();
        h.detail = evDetail({}, { myAnswer: 'maybe' });
        await act(async () => { fireEvent.click(going); });
        await waitFor(() => expect(pressed('maybe')).toBe('true'));
        expect(pressed('going')).toBe('false');
    });

    // The press paints at once and the re-read decides; an act result naming another event is never taken as this
    // event's answer, so once the re-read lands the page draws what the server holds.
    it('an act result that is not this event\'s answer is never trusted: the press paints, the re-read decides', async () => {
        const going = await open();
        h.rpc.mockImplementation(async () => ({ eventId: 'bbbbbbbb-0000-4000-8000-000000000009', myAnswer: 'going' }));
        h.detail = evDetail();
        await act(async () => { fireEvent.click(going); });
        await waitFor(() => expect(pressed('going')).toBe('false'));
    });
});
