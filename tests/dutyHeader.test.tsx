import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react';
import React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import { CREW_CALLSIGN_TAKEN } from '../lib/dutyCrew';

// =============================================================================
// Foundation 03 — the header's duty cell
// =============================================================================
// The member's own control renders from their own shift row and nothing else: no row ⇒ the on
// control (a popover with the three fields and one button); a running row ⇒ the kit Lease with
// Top up / Go off; the clock ended it ⇒ Start again with the old capability, and no extend or
// clear (nothing revives a lapsed lease). Duty mode off renders nothing for anyone. A viewer who
// cannot hold a shift sees the org's ONE on-duty reading as a chip in the org's words — never a
// name, never a member's state. The Quiet label reads the idle counter in minutes and is the
// same bucket dispatch reads. Every clock here is fixed: `now` comes from the header's own tick,
// never Date.now() in render.

const NOW = Date.parse('2026-09-20T20:00:00.000Z');
const MIN = 60_000;
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

const shift = (over: Record<string, unknown> = {}) => ({
    id: 'shift-1', userId: 5, capability: null,
    startedAt: at(-60 * MIN), endsAt: at((2 * 60 + 46) * MIN), toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null,
    state: 'available', ...over,
});
const LAPSED = { capability: 'Medical', endsAt: at(-10 * MIN), endedAt: at(-10 * MIN), endedReason: 'expired', state: 'lapsed' };

const h = vi.hoisted(() => ({
    permissions: [] as string[],
    currentUser: { id: 5, name: 'Pilot Five', avatarUrl: '/a.png', reputation: 12, role: 'Member', isDuty: false, rank: { name: 'Ensign' }, timezone: 'UTC', dateFormat: 'iso_24h' } as Record<string, unknown>,
    brandingConfig: { name: 'Lyra Org', iconUrl: '/icon.svg', dutyTimeoutMinutes: 30 } as Record<string, unknown>,
    serviceTypes: [] as Record<string, unknown>[],
    specializationTags: [] as Record<string, unknown>[],
    dutyMode: 'availability',
    onDutyCount: 0,
    dutyUnknown: false,
    refreshDuty: vi.fn(async () => undefined),
    myShift: null as Record<string, unknown> | null,
    dutyReads: 0,
    isTogglingDuty: false,
    idleTime: 0,
    startDuty: vi.fn(),
    topUpDuty: vi.fn(),
    endDuty: vi.fn(),
    clearDuty: vi.fn(),
    formCrew: vi.fn(),
    joinCrew: vi.fn(),
    leaveCrew: vi.fn(),
    elements: undefined as Record<string, unknown>[] | undefined,
    elementsUnknown: false,
    elementsWithheld: false,
    orgMeta: null as Record<string, unknown> | null,
    addToast: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: h.currentUser,
        logout: vi.fn(),
        hasPermission: (p: string) => h.permissions.includes(p),
        startDuty: h.startDuty,
        topUpDuty: h.topUpDuty,
        endDuty: h.endDuty,
        clearDuty: h.clearDuty,
        formCrew: h.formCrew,
        joinCrew: h.joinCrew,
        leaveCrew: h.leaveCrew,
    }),
}));
// The idle minute is the activity provider's own.
vi.mock('../contexts/ActivityContext', () => ({ useIdleMinutes: () => h.idleTime }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: h.orgMeta }) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: h.brandingConfig, radioConfig: { channelName: '', configured: false }, serviceTypes: h.serviceTypes }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: [],
        dutyMode: h.dutyMode,
        onDutyCount: h.onDutyCount,
        dutyUnknown: h.dutyUnknown,
        refreshDuty: h.refreshDuty,
        shifts: h.myShift ? [h.myShift] : [],
        myShift: h.myShift,
        dutyReads: h.dutyReads,
        shiftFor: (id: number) => (h.myShift && h.myShift.userId === id ? h.myShift : null),
        specializationTags: h.specializationTags,
        // The board's elements, and the viewer's own as MembersContext derives it (the shift's membership).
        elements: h.elements,
        elementsUnknown: h.elementsUnknown,
        elementsWithheld: h.elementsWithheld,
        myElement: (h.elements ?? []).find((e) => (e.members as { shiftId: string }[]).some((m) => h.myShift && m.shiftId === h.myShift.id)) ?? null,
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ volume: 50, setVolume: () => {}, addToast: h.addToast, playSound: () => {} }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ isRadioOpen: false, setIsRadioOpen: vi.fn(), isTogglingDuty: h.isTogglingDuty }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openIssueEamModal: vi.fn() }) }));
vi.mock('../contexts/RadioContext', () => ({
    useRadio: () => ({ isConnected: false, isTransmitting: false, activeSpeakers: [] }),
}));
vi.mock('../components/layout/HeaderNotificationsBell', () => ({ default: () => <div data-testid="bell" /> }));

const Header = (await import('../components/layout/Header')).default;

const renderHeader = () =>
    render(<Header activeView="dashboard" setActiveView={() => {}} toggleMobileSidebar={() => {}} isMobileSidebarOpen={false} />);

const trigger = () => screen.getByTestId('duty-toggle');
const openCell = () => { fireEvent.click(trigger()); };
const chipIn = (el: HTMLElement, word: string) => el.querySelector(`[data-status="${word}"]`);
const lease = () => document.querySelector('[data-state]') as HTMLElement;

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    h.permissions = ['user:toggle_duty'];
    h.brandingConfig = { name: 'Lyra Org', iconUrl: '/icon.svg', dutyTimeoutMinutes: 30 };
    h.serviceTypes = [];
    h.specializationTags = [];
    h.dutyMode = 'availability';
    h.onDutyCount = 0;
    h.dutyUnknown = false;
    h.myShift = null;
    h.isTogglingDuty = false;
    h.idleTime = 0;
    h.elements = undefined;
    h.elementsUnknown = false;
    h.elementsWithheld = false;
    h.orgMeta = null;
    vi.clearAllMocks();
    h.formCrew.mockResolvedValue(undefined);
    h.joinCrew.mockResolvedValue(undefined);
    h.leaveCrew.mockResolvedValue(undefined);
    h.startDuty.mockResolvedValue(undefined);
    h.topUpDuty.mockResolvedValue(undefined);
    h.endDuty.mockResolvedValue(undefined);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the three renderings from the member’s own row', () => {
    it('off (no row): the on control — a real button, labelled, with the pinned test id', () => {
        renderHeader();
        const t = trigger();
        expect(t.tagName).toBe('BUTTON');
        expect(t).toHaveAttribute('type', 'button');
        expect(t).toHaveAttribute('aria-haspopup', 'dialog');
        expect(t).toHaveTextContent('Go on duty');
        expect(screen.queryByRole('switch')).toBeNull();
        expect(lease()).toBeNull();
    });

    it('live: the end time is on the header row, and the panel is the kit Lease with Top up / Go off', () => {
        h.myShift = shift({ capability: 'Medical' });
        renderHeader();
        const t = trigger();
        expect(t).toHaveAttribute('data-shift-state', 'live');
        expect(t).toHaveTextContent('Medical');
        expect(t).toHaveTextContent('2h 46m left');
        expect(chipIn(t, 'Expiring')).toBeNull();
        expect(chipIn(t, 'Lapsed')).toBeNull();

        openCell();
        const l = lease();
        expect(l).toHaveAttribute('data-state', 'live');
        expect(l).toHaveTextContent('Medical · 2h 46m left');
        expect(l).toHaveTextContent('YOU SET THIS AT 19:00');
        expect(screen.getByRole('button', { name: 'Top up' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Go off' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Start again' })).toBeNull();
        expect(screen.queryByRole('button', { name: /extend|end now/i })).toBeNull();
    });

    it('a row with no capability reads as plain "On duty" (on duty in copy means availability)', () => {
        h.myShift = shift();
        renderHeader();
        expect(trigger()).toHaveTextContent('On duty');
        openCell();
        expect(lease()).toHaveTextContent('On duty · 2h 46m left');
    });

    it('expiring: the Expiring chip on the row and in the Lease, and the top-up is still offered', async () => {
        h.myShift = shift({ endsAt: at(10 * MIN) });
        renderHeader();
        const t = trigger();
        expect(t).toHaveAttribute('data-shift-state', 'lapsing');
        expect(chipIn(t, 'Expiring')).not.toBeNull();
        expect(t).toHaveTextContent('10m left');
        openCell();
        expect(lease()).toHaveAttribute('data-state', 'lapsing');
        expect(chipIn(lease(), 'Expiring')).not.toBeNull();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Top up' })); });
        expect(h.topUpDuty).toHaveBeenCalledTimes(1);
    });

    it('lapsed: the Lapsed chip, the clock named as the cause, Start again only — and no heartbeat for self', () => {
        h.myShift = shift(LAPSED);
        renderHeader();
        const t = trigger();
        expect(t).toHaveAttribute('data-shift-state', 'lapsed');
        expect(chipIn(t, 'Lapsed')).not.toBeNull();
        expect(t).toHaveTextContent('ended');
        expect(t).not.toHaveTextContent('left');

        openCell();
        const l = lease();
        expect(l).toHaveAttribute('data-state', 'lapsed');
        expect(l).toHaveTextContent('Medical ended at 19:50');
        expect(l).toHaveTextContent('NOT CLEARED BY ANYONE · THE CLOCK DID IT');
        expect(l).not.toHaveTextContent('LAST HEARTBEAT');
        expect(screen.queryByRole('button', { name: 'Top up' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Go off' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Start again' })).toBeInTheDocument();
    });

    it('expiry is a read: a row the server still calls available reads lapsed once the clock passes', () => {
        h.myShift = shift({ endsAt: at(-1 * MIN), state: 'available' });
        renderHeader();
        expect(trigger()).toHaveAttribute('data-shift-state', 'lapsed');
        openCell();
        expect(screen.queryByRole('button', { name: 'Top up' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Start again' })).toBeInTheDocument();
    });

    it('goes off through endDuty and never through a toggle', async () => {
        h.myShift = shift();
        renderHeader();
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go off' })); });
        expect(h.endDuty).toHaveBeenCalledTimes(1);
        expect(h.startDuty).not.toHaveBeenCalled();
        expect(h.topUpDuty).not.toHaveBeenCalled();
    });
});

describe('duty mode off hides the surface', () => {
    it('renders nothing for a member who could otherwise go on duty', () => {
        h.dutyMode = 'off';
        h.myShift = shift();
        renderHeader();
        expect(screen.queryByTestId('duty-toggle')).toBeNull();
        expect(screen.queryByTestId('duty-crews-chip')).toBeNull();
        expect(lease()).toBeNull();
        expect(document.body.textContent).not.toMatch(/on duty|go on|shift|crews|quiet/i);
    });

    it('renders nothing for a client either — the org never claims to be answering', () => {
        h.permissions = [];
        h.dutyMode = 'off';
        h.onDutyCount = 4;
        renderHeader();
        expect(screen.queryByTestId('duty-crews-chip')).toBeNull();
        expect(document.body.textContent).not.toMatch(/crews|on duty/i);
    });
});

describe('the on form — the role, one button, nothing else (canvas 10a; no channel or location since 2026-10-04)', () => {
    it('sends the picked capability and nothing else, then closes', async () => {
        h.serviceTypes = [{ name: 'Medical', isActive: true }, { name: 'Salvage', isActive: true }];
        renderHeader();
        openCell();
        fireEvent.change(screen.getByLabelText('Capability'), { target: { value: 'Salvage' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'On for 3 hours' })); });
        expect(h.startDuty).toHaveBeenCalledTimes(1);
        const payload = h.startDuty.mock.calls[0][0] as Record<string, unknown>;
        expect(payload).toEqual({ capability: 'Salvage' });
        expect(screen.queryByTestId('duty-start-form')).toBeNull();
    });

    it('never asks for a channel, a location, urgency, a rota, a target or a second step: the form is the role picker and one button', () => {
        h.serviceTypes = [{ name: 'Medical', isActive: true }];
        renderHeader();
        openCell();
        const form = screen.getByTestId('duty-start-form');
        expect(form.querySelectorAll('input, select, textarea')).toHaveLength(1);
        expect(form.querySelectorAll('select')).toHaveLength(1);
        expect(form.querySelectorAll('button')).toHaveLength(1);
        expect(screen.queryByLabelText(/channel|location|net|where|urgen|priorit|until|hours|who|member/i)).toBeNull();
        expect(form).not.toHaveTextContent(/channel|location/i);
    });

    it('"Just on" is the first capability, and the picker is absent when the org has no words for one', () => {
        h.serviceTypes = [{ name: 'Medical', isActive: true }, { name: 'Retired', isActive: false }];
        renderHeader();
        openCell();
        const options = Array.from((screen.getByLabelText('Capability') as HTMLSelectElement).options).map((o) => o.textContent);
        expect(options).toEqual(['Just on', 'Medical']);
        cleanup();

        h.serviceTypes = [];
        h.specializationTags = [{ name: 'Rescue swimmer' }];
        renderHeader();
        openCell();
        expect(Array.from((screen.getByLabelText('Capability') as HTMLSelectElement).options).map((o) => o.textContent)).toEqual(['Just on', 'Rescue swimmer']);
        cleanup();

        h.specializationTags = [];
        renderHeader();
        openCell();
        expect(screen.queryByLabelText('Capability')).toBeNull();
        // No words for a role: the form is the one button.
        expect(screen.getByTestId('duty-start-form').querySelectorAll('input, select, textarea')).toHaveLength(0);
        expect(screen.getByRole('button', { name: 'On for 3 hours' })).toBeInTheDocument();
    });

    it('"Just on" submits a null capability', async () => {
        h.serviceTypes = [{ name: 'Medical', isActive: true }];
        renderHeader();
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'On for 3 hours' })); });
        expect(h.startDuty).toHaveBeenCalledWith({ capability: null });
    });

    it('a refusal is a toast with the server’s words and the form stays where it was', async () => {
        h.startDuty.mockRejectedValue(new Error('This org does not run shifts.'));
        renderHeader();
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'On for 3 hours' })); });
        expect(h.addToast).toHaveBeenCalledTimes(1);
        expect(h.addToast.mock.calls[0][3]).toMatchObject({ variant: 'error', description: 'This org does not run shifts.' });
        expect(screen.getByTestId('duty-start-form')).toBeInTheDocument();
    });
});

describe('Start again starts a NEW shift with the old capability', () => {
    it('passes exactly { capability } — nothing revives the lapsed row', async () => {
        h.myShift = shift(LAPSED);
        renderHeader();
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start again' })); });
        expect(h.startDuty).toHaveBeenCalledTimes(1);
        expect(h.startDuty).toHaveBeenCalledWith({ capability: 'Medical' });
        expect(h.topUpDuty).not.toHaveBeenCalled();
    });

    it('a lapsed plain shift starts again with no capability', async () => {
        h.myShift = shift({ ...LAPSED, capability: null });
        renderHeader();
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start again' })); });
        expect(h.startDuty).toHaveBeenCalledWith({ capability: null });
    });
});

describe('the Quiet label — the idle counter in minutes, the bucket dispatch reads', () => {
    it('shows at the org threshold on a live shift, in minutes, and never the old Idle shape', () => {
        h.myShift = shift();
        h.idleTime = 30;
        renderHeader();
        expect(screen.getByRole('status')).toHaveTextContent('Quiet · 30m');
        expect(document.body.textContent).not.toMatch(/idle/i);
    });

    it('is absent under the threshold, and follows the org’s own threshold', () => {
        h.myShift = shift();
        h.idleTime = 29;
        renderHeader();
        expect(screen.queryByRole('status')).toBeNull();
        cleanup();

        h.brandingConfig = { ...h.brandingConfig, dutyTimeoutMinutes: 10 };
        h.idleTime = 12;
        renderHeader();
        expect(screen.getByRole('status')).toHaveTextContent('Quiet · 12m');
    });

    it('is suppressed while tasked (a member on a job is not nagged) and absent once lapsed or off', () => {
        h.myShift = shift({ state: 'tasked' });
        h.idleTime = 90;
        renderHeader();
        expect(screen.queryByRole('status')).toBeNull();
        cleanup();

        h.myShift = shift(LAPSED);
        renderHeader();
        expect(screen.queryByRole('status')).toBeNull();
        cleanup();

        h.myShift = null;
        renderHeader();
        expect(screen.queryByRole('status')).toBeNull();
    });
});

describe('the client chip — the one reading, in the org’s words', () => {
    beforeEach(() => { h.permissions = []; });

    it('reads "{n} crews on duty" in the ok tone when crews are up', () => {
        h.onDutyCount = 3;
        renderHeader();
        const chip = screen.getByTestId('duty-crews-chip');
        expect(chip).toHaveTextContent('3 crews on duty');
        expect(chip).toHaveAttribute('data-tone', 'ok');
        expect(screen.queryByTestId('duty-toggle')).toBeNull();
    });

    it('one crew is a crew', () => {
        h.onDutyCount = 1;
        renderHeader();
        expect(screen.getByTestId('duty-crews-chip')).toHaveTextContent('1 crew on duty');
    });

    it('reads "No crews on duty" in the warn tone at zero — a warning in words, never a refusal', () => {
        h.onDutyCount = 0;
        renderHeader();
        const chip = screen.getByTestId('duty-crews-chip');
        expect(chip).toHaveTextContent('No crews on duty');
        expect(chip).toHaveAttribute('data-tone', 'warn');
    });

    it('is absent while the reading could not be taken: never "No crews on duty" for could not tell', () => {
        h.dutyUnknown = true;
        renderHeader();
        expect(screen.queryByTestId('duty-crews-chip')).toBeNull();
        expect(document.body.textContent).not.toContain('No crews on duty');
    });

    it('is absent when duty is off, and carries no name and no member state', () => {
        h.dutyMode = 'off';
        h.onDutyCount = 2;
        renderHeader();
        expect(screen.queryByTestId('duty-crews-chip')).toBeNull();
        cleanup();

        h.dutyMode = 'availability';
        // A shift row that somehow reached a client's context still never renders: the chip is a count.
        h.myShift = shift({ userId: 9, capability: 'Medical', state: 'tasked' });
        renderHeader();
        expect(screen.getByTestId('duty-crews-chip')).toHaveTextContent('2 crews on duty');
        expect(document.body.textContent).not.toMatch(/Medical|Tasked|Available|left|ended/);
        expect(lease()).toBeNull();
    });

    it('is never shown to a member who holds the control — the control is their reading', () => {
        h.permissions = ['user:toggle_duty'];
        h.onDutyCount = 3;
        renderHeader();
        expect(screen.queryByTestId('duty-crews-chip')).toBeNull();
        expect(screen.getByTestId('duty-toggle')).toBeInTheDocument();
    });
});

describe('the clock is the header’s own tick', () => {
    it('re-reads the remaining time on the kit tick without a Date.now() in render', () => {
        h.myShift = shift({ endsAt: at(16 * MIN) });
        renderHeader();
        expect(trigger()).toHaveTextContent('16m left');
        expect(chipIn(trigger(), 'Expiring')).toBeNull();
        act(() => { vi.advanceTimersByTime(60 * 1000); });
        expect(trigger()).toHaveTextContent('15m left');
        expect(chipIn(trigger(), 'Expiring')).not.toBeNull();
    });
});

// =============================================================================
// The crew branch
// =============================================================================
// In Elements mode and above a running shift's panel carries the crews, read from the board's elements only: Form a
// crew (the callsign, then Go; net and hull after) and the live crews to join; crewed, the header cell reads the
// callsign and the panel names the crew with Leave. Availability's control is unchanged; Off hides it all.
const member = (shiftId: string, over: Record<string, unknown> = {}) => ({ shiftId, seat: 'crew', isLead: false, ...over });
const crew = (over: Record<string, unknown> = {}) => ({
    id: 'el-r1', kind: 'crew', callsign: 'Rescue 1', capability: 'Medical',
    members: [member('s-a', { seat: 'pilot', isLead: true }), member('s-b')],
    state: 'free', standsDownAt: null, net: { name: 'MED-NET', heard: true }, ...over,
});
const solo = (shiftId: string) => ({ id: `el-solo-${shiftId}`, kind: 'solo', callsign: null, capability: null, members: [member(shiftId, { seat: 'pilot', isLead: true })], state: 'free', standsDownAt: null, net: null });

describe('the crew branch (Elements mode and above)', () => {
    beforeEach(() => {
        h.dutyMode = 'elements';
        h.myShift = shift({ capability: 'Medical' });
        h.elements = [crew(), solo('shift-1')];
    });

    it('on duty alone: the cell reads the shift, and the panel offers Form a crew and the live crews to join', () => {
        renderHeader();
        expect(trigger()).toHaveTextContent('Medical');
        openCell();
        expect(screen.getByRole('button', { name: 'Form a crew' })).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Crews on duty' })).toBeInTheDocument();
        const row = screen.getByRole('button', { name: 'Join Rescue 1' }).closest('li') as HTMLElement;
        expect(row).toHaveTextContent('Rescue 1');
        // The kit's one shape (CrewCard): count, hull, net, and Free or Tasked in words.
        expect(row.querySelector('[data-crew-card="crew"]')).not.toBeNull();
        expect(row.querySelector('[data-crew-facts]')).toHaveTextContent('2 crew · MED-NET');
        expect(row.querySelector('[data-crew-state]')).toHaveTextContent('Free');
        // A solo is nobody to join, and the callsign carries the capture marking.
        expect(screen.getAllByRole('button', { name: /^Join / })).toHaveLength(1);
        expect(row.querySelector('[data-capture="classified"]')).toHaveTextContent('Rescue 1');
    });

    it('a crew on a job says Tasked in words, and its hull as the board projected it', () => {
        h.elements = [crew({ state: 'tasked', hull: { until: at(60 * MIN), hull: { name: 'Cutlass Red' } } }), crew({ id: 'el-s2', callsign: 'Salvage 2', hull: null }), solo('shift-1')];
        renderHeader();
        openCell();
        const tasked = screen.getByRole('button', { name: 'Join Rescue 1' }).closest('li') as HTMLElement;
        expect(tasked.querySelector('[data-crew-state]')).toHaveTextContent('Tasked');
        expect(tasked.querySelector('[data-crew-facts]')).toHaveTextContent('2 crew · Cutlass Red · MED-NET');
        const free = screen.getByRole('button', { name: 'Join Salvage 2' }).closest('li') as HTMLElement;
        expect(free.querySelector('[data-crew-state]')).toHaveTextContent('Free');
        expect(free.querySelector('[data-crew-facts]')).toHaveTextContent('2 crew · No hull · MED-NET');
    });

    it('Form a crew: the callsign, then Go, sends the callsign alone and folds once it formed', async () => {
        renderHeader();
        openCell();
        fireEvent.click(screen.getByRole('button', { name: 'Form a crew' }));
        const form = screen.getByTestId('duty-form-crew');
        expect(form.querySelectorAll('input, select, textarea')).toHaveLength(1);
        fireEvent.change(within(form).getByLabelText('Callsign'), { target: { value: 'Rescue 2' } });
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Go' })); });
        expect(h.formCrew).toHaveBeenCalledTimes(1);
        expect(h.formCrew).toHaveBeenCalledWith('Rescue 2');
        expect(h.startDuty).not.toHaveBeenCalled();
        expect(screen.queryByTestId('duty-form-crew')).toBeNull();
        expect(screen.getByRole('button', { name: 'Form a crew' })).toBeInTheDocument();
    });

    it('a callsign the server would refuse is refused in words first, and nothing is sent', async () => {
        renderHeader();
        openCell();
        fireEvent.click(screen.getByRole('button', { name: 'Form a crew' }));
        const form = screen.getByTestId('duty-form-crew');
        // Another live crew holds it, whatever its case.
        fireEvent.change(within(form).getByLabelText('Callsign'), { target: { value: 'rescue 1' } });
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Go' })); });
        expect(within(form).getByRole('alert')).toHaveTextContent(CREW_CALLSIGN_TAKEN);
        // Not a callsign at all.
        fireEvent.change(within(form).getByLabelText('Callsign'), { target: { value: '!' } });
        expect(within(form).getByRole('alert')).toHaveTextContent(/\S/);
        expect(within(form).getByRole('alert')).not.toHaveTextContent(CREW_CALLSIGN_TAKEN);
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Go' })); });
        expect(h.formCrew).not.toHaveBeenCalled();
    });

    it('a refused form is a toast with the server’s words, and the form stays', async () => {
        h.formCrew.mockRejectedValue(new Error('This org does not run crews.'));
        renderHeader();
        openCell();
        fireEvent.click(screen.getByRole('button', { name: 'Form a crew' }));
        fireEvent.change(screen.getByLabelText('Callsign'), { target: { value: 'Rescue 2' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go' })); });
        expect(h.addToast).toHaveBeenCalledWith('Duty was not changed', null, '', expect.objectContaining({ variant: 'error', description: 'This org does not run crews.' }));
        expect(screen.getByTestId('duty-form-crew')).toBeInTheDocument();
    });

    it('Join sends the crew’s id and nothing else', async () => {
        renderHeader();
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Join Rescue 1' })); });
        expect(h.joinCrew).toHaveBeenCalledTimes(1);
        expect(h.joinCrew).toHaveBeenCalledWith('el-r1');
    });

    it('crewed: the cell reads the callsign, and the panel names the crew with Leave and offers no form or join', async () => {
        h.elements = [
            crew({ members: [member('s-a', { seat: 'pilot', isLead: true }), member('s-b'), member('shift-1')] }),
            crew({ id: 'el-s2', callsign: 'Salvage 2', members: [member('s-c', { isLead: true })] }),
        ];
        renderHeader();
        expect(trigger()).toHaveTextContent('Rescue 1');
        expect(trigger()).not.toHaveTextContent('Medical');
        openCell();
        const mine = screen.getByTestId('duty-my-crew');
        expect(within(mine).getByRole('heading', { name: 'Your crew' })).toBeInTheDocument();
        expect(mine).toHaveTextContent('Rescue 1');
        expect(mine).toHaveTextContent('3 crew');
        expect(mine).not.toHaveTextContent('You lead');
        expect(screen.queryByRole('button', { name: 'Form a crew' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Join Salvage 2' })).toBeNull();
        await act(async () => { fireEvent.click(within(mine).getByRole('button', { name: 'Leave' })); });
        expect(h.leaveCrew).toHaveBeenCalledTimes(1);
        // The Lease still names the shift, with its own offers.
        expect(lease()).toHaveTextContent('Medical');
        expect(screen.getByRole('button', { name: 'Go off' })).toBeInTheDocument();
    });

    it('alone or crewed, the panel carries the ship they may set; Availability does not', () => {
        h.permissions = ['user:toggle_duty', 'fleet:manage_own'];
        h.elements = [{ ...solo('shift-1'), hull: null }];
        renderHeader();
        openCell();
        expect(within(screen.getByTestId('duty-crew-branch')).getByRole('button', { name: 'Set ship' })).toBeInTheDocument();
        cleanup();
        h.elements = [crew({ hull: null, members: [member('s-a', { seat: 'pilot', isLead: true }), member('shift-1')] })];
        renderHeader();
        openCell();
        expect(within(screen.getByTestId('duty-my-crew')).getByRole('button', { name: 'Set ship' })).toBeInTheDocument();
        cleanup();
        h.dutyMode = 'availability';
        renderHeader();
        openCell();
        expect(screen.queryByRole('button', { name: 'Set ship' })).toBeNull();
    });

    it('the lead is told they lead', () => {
        h.elements = [crew({ members: [member('shift-1', { seat: 'pilot', isLead: true }), member('s-b')] })];
        renderHeader();
        openCell();
        expect(screen.getByTestId('duty-my-crew')).toHaveTextContent('2 crew · You lead');
    });

    it('elements the server could not read are said, and nothing is offered on a guess', () => {
        h.elements = [];
        h.elementsUnknown = true;
        renderHeader();
        openCell();
        expect(screen.getByTestId('duty-crews-unknown')).toHaveTextContent('Crews couldn’t be read.');
        expect(screen.queryByRole('button', { name: 'Form a crew' })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Join / })).toBeNull();
    });

    it('withheld elements draw nothing of crews', () => {
        h.elements = undefined;
        h.elementsWithheld = true;
        renderHeader();
        openCell();
        expect(screen.queryByTestId('duty-crew-branch')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Form a crew' })).toBeNull();
    });

    it('a lapsed shift offers Start again and no crew', () => {
        h.myShift = shift(LAPSED);
        renderHeader();
        openCell();
        expect(screen.getByRole('button', { name: 'Start again' })).toBeInTheDocument();
        expect(screen.queryByTestId('duty-crew-branch')).toBeNull();
    });

    it('off duty, the on control is the same one: no crew before a shift', () => {
        h.myShift = null;
        renderHeader();
        openCell();
        expect(screen.getByTestId('duty-start-form')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Form a crew' })).toBeNull();
    });

    it('Watches mode carries the same branch (each mode a superset)', () => {
        h.dutyMode = 'watches';
        renderHeader();
        openCell();
        expect(screen.getByRole('button', { name: 'Form a crew' })).toBeInTheDocument();
    });

    it('Availability is unchanged: no crew branch, even when a board still carries elements', () => {
        h.dutyMode = 'availability';
        renderHeader();
        expect(trigger()).toHaveTextContent('Medical');
        openCell();
        expect(screen.queryByTestId('duty-crew-branch')).toBeNull();
        expect(screen.getByRole('button', { name: 'Top up' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Go off' })).toBeInTheDocument();
    });

    it('Off hides the control, crews and all', () => {
        h.dutyMode = 'off';
        renderHeader();
        expect(screen.queryByTestId('duty-toggle')).toBeNull();
        expect(screen.queryByText('Rescue 1')).toBeNull();
    });

    // Nothing of crews for a viewer who may not go on duty (the server refuses duty:form_crew / duty:join_crew without
    // user:toggle_duty). The board still carries the elements in the first two: getDutyBoard sends them to dispatch class.
    // Each case asserts the one reading the viewer does get, so a case cannot pass on a header that drew nothing.
    const noCrewControl = () => {
        expect(screen.queryByTestId('duty-toggle')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Form a crew' })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Join / })).toBeNull();
        expect(screen.queryByText('Rescue 1')).toBeNull();
        expect(screen.queryByTestId('duty-crew-branch')).toBeNull();
        expect(screen.getByTestId('duty-crews-chip')).toBeInTheDocument();
    };

    it('a dispatcher (request:dispatch, no user:toggle_duty) whose board carries the elements sees no crew control', () => {
        h.permissions = ['request:dispatch'];
        h.myShift = null;
        renderHeader();
        noCrewControl();
    });

    it('a member who lost user:toggle_duty while their shift row is still on the board sees no crew control', () => {
        h.permissions = [];
        renderHeader();
        noCrewControl();
    });

    it('a Client (by the Client role id), with the elements withheld, sees nothing of crews', () => {
        const base = h.currentUser;
        h.currentUser = { ...base, roleId: 9 };
        h.orgMeta = { clientRoleId: 9 };
        h.permissions = [];
        h.myShift = null;
        h.elements = undefined;
        h.elementsWithheld = true;
        try {
            renderHeader();
            noCrewControl();
        } finally {
            h.currentUser = base;
        }
    });
});

// =============================================================================
// The member's own line from the press; what the press is doing, then what the server answered, until the first board that began
// after the answer lands. No end time is ever counted here, and nothing is on duty before the server said so.
// =============================================================================
describe('a press paints the member\'s own line, then settles', () => {
    const held = () => { let yes: (v?: unknown) => void = () => undefined; let no: (e: Error) => void = () => undefined; const p = new Promise<unknown>((a, b) => { yes = a; no = b; }); return { p, yes, no }; };
    const el = () => <Header activeView="dashboard" setActiveView={() => {}} toggleMobileSidebar={() => {}} isMobileSidebarOpen={false} />;
    const row = (over: Record<string, unknown> = {}) => ({
        id: 'shift-1', organization_id: 'o', user_id: 5, capability: null, started_at: at(0), ends_at: at(2 * 60 * MIN),
        topped_up_at: null, ended_at: null, ended_reason: null, cleared_by: null, ...over,
    });
    const taken = (answer: unknown, board: Promise<unknown>, reads = h.dutyReads) => ({ answer, reads, board });
    const land = (next: Record<string, unknown> | null, rerender: (ui: React.ReactElement) => void) => { h.myShift = next; h.dutyReads += 1; rerender(el()); };

    it('Go on duty: "Going on duty" from the press with no time on it and the panel open; at the answer the server\'s end; the board then', async () => {
        const start = held(); const board = held();
        h.startDuty.mockReturnValue(start.p);
        const { rerender } = render(el());
        openCell();
        fireEvent.click(screen.getByRole('button', { name: 'On for 3 hours' }));
        expect(trigger()).toHaveTextContent('Going on duty');
        expect(trigger()).not.toHaveTextContent(/left/);
        expect(trigger()).not.toHaveTextContent('On duty');
        expect(screen.getByTestId('duty-start-form')).toBeInTheDocument();
        // The answer's end is drawn (two hours, as the server wrote it), never a three hours counted here.
        await act(async () => { start.yes(taken(row(), board.p)); });
        expect(trigger()).toHaveTextContent('2h left');
        expect(screen.queryByTestId('duty-start-form')).toBeNull();
        // A board that is not a reading of the duty subset (a boot bundle's, an older one) takes nothing off.
        h.myShift = shift({ id: 'shift-0', capability: 'Cargo', endsAt: at(10 * MIN) });
        rerender(el());
        expect(trigger()).toHaveTextContent('2h left');
        expect(trigger()).not.toHaveTextContent('Cargo');
        land(shift({ capability: 'Medical', endsAt: at(90 * MIN) }), rerender);
        expect(trigger()).toHaveTextContent('Medical');
        expect(trigger()).toHaveTextContent('1h 30m left');
    });

    it('the first board after the answer says, while the act\'s own read is still out: an officer cleared them', async () => {
        h.startDuty.mockResolvedValue(taken(row({ ends_at: at(3 * 60 * MIN) }), new Promise(() => undefined)));
        const { rerender } = render(el());
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'On for 3 hours' })); });
        expect(trigger()).toHaveTextContent('3h left');
        land(null, rerender);
        expect(trigger()).toHaveTextContent('Go on duty');
        expect(trigger()).not.toHaveTextContent('left');
    });

    it('a board landed while the press was out: nothing of the answer is drawn over it, the press\'s word stands until the board behind', async () => {
        const start = held();
        h.startDuty.mockReturnValue(start.p);
        const { rerender } = render(el());
        openCell();
        fireEvent.click(screen.getByRole('button', { name: 'On for 3 hours' }));
        land(null, rerender);
        expect(trigger()).toHaveTextContent('Going on duty');
        // Two had landed at the answer; the header has drawn one.
        await act(async () => { start.yes(taken(row(), new Promise(() => undefined), h.dutyReads + 1)); });
        expect(trigger()).toHaveTextContent('Going on duty');
        expect(trigger()).not.toHaveTextContent('left');
        land(null, rerender);
        expect(trigger()).toHaveTextContent('Going on duty');
        land(null, rerender);
        expect(trigger()).toHaveTextContent('Go on duty');
    });

    it('a board landed at the answer and not drawn yet is one of them', async () => {
        const start = held();
        h.startDuty.mockReturnValue(start.p);
        const { rerender } = render(el());
        openCell();
        fireEvent.click(screen.getByRole('button', { name: 'On for 3 hours' }));
        await act(async () => { start.yes(taken(row(), new Promise(() => undefined), h.dutyReads + 1)); });
        expect(trigger()).toHaveTextContent('Going on duty');
        land(null, rerender);
        expect(trigger()).toHaveTextContent('Going on duty');
        land(shift({ endsAt: at(90 * MIN) }), rerender);
        expect(trigger()).toHaveTextContent('1h 30m left');
    });

    it('off the same: brought on again while Go off was out, the answer takes nobody off', async () => {
        const end = held();
        h.myShift = shift();
        h.endDuty.mockReturnValue(end.p);
        const { rerender } = render(el());
        openCell();
        fireEvent.click(screen.getByRole('button', { name: 'Go off' }));
        land(shift({ id: 'shift-2', endsAt: at(3 * 60 * MIN) }), rerender);
        await act(async () => { end.yes(taken(true, new Promise(() => undefined))); });
        expect(trigger()).toHaveTextContent('Going off');
        expect(trigger()).not.toHaveTextContent('Go on duty');
        land(shift({ id: 'shift-2', endsAt: at(3 * 60 * MIN) }), rerender);
        expect(trigger()).toHaveTextContent('3h left');
    });

    it('a board landed before the press is older than the write: the answer is drawn at once', async () => {
        h.startDuty.mockImplementation(async () => taken(row(), new Promise(() => undefined)));
        const { rerender } = render(el());
        land(null, rerender);
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'On for 3 hours' })); });
        expect(trigger()).toHaveTextContent('2h left');
    });

    it('on duty answered, its board out: the next press stands on that answer, and so does its refusal', async () => {
        const top = held();
        h.startDuty.mockResolvedValue(taken(row({ ends_at: at(3 * 60 * MIN) }), new Promise(() => undefined)));
        h.topUpDuty.mockReturnValue(top.p);
        const { rerender } = render(el());
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'On for 3 hours' })); });
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Top up' })); });
        expect(trigger()).toHaveAttribute('data-shift-state', 'live');
        expect(trigger()).toHaveTextContent('On dutyTopping up');
        await act(async () => { top.no(new Error('Failed to fetch')); });
        expect(trigger()).toHaveTextContent('On duty3h left');
        land(shift({ endsAt: at(90 * MIN) }), rerender);
        expect(trigger()).toHaveTextContent('1h 30m left');
    });

    it('the answer\'s board lands while the next press is out: that press\'s word lies over it, and its refusal leaves it', async () => {
        const end = held();
        h.startDuty.mockResolvedValue(taken(row({ ends_at: at(3 * 60 * MIN) }), new Promise(() => undefined)));
        h.endDuty.mockReturnValue(end.p);
        const { rerender } = render(el());
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'On for 3 hours' })); });
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go off' })); });
        land(shift({ capability: 'Medical', endsAt: at(90 * MIN) }), rerender);
        expect(trigger()).toHaveTextContent('MedicalGoing off');
        await act(async () => { end.no(new Error('No.')); });
        expect(trigger()).toHaveTextContent('Medical1h 30m left');
    });

    it('off answered, no board read since: Go on duty pressed and refused never reads On duty', async () => {
        const start = held();
        h.myShift = shift();
        h.endDuty.mockResolvedValue(taken(true, Promise.resolve()));
        h.startDuty.mockReturnValue(start.p);
        render(el());
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go off' })); });
        expect(trigger()).toHaveTextContent('Go on duty');
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'On for 3 hours' })); });
        expect(trigger()).not.toHaveAttribute('data-shift-state');
        expect(trigger()).toHaveTextContent('Going on duty');
        await act(async () => { start.no(new Error('That role is retired.')); });
        expect(trigger()).not.toHaveAttribute('data-shift-state');
        expect(trigger()).toHaveTextContent('Go on duty');
        expect(h.addToast.mock.calls.at(-1)![3]).toMatchObject({ description: 'That role is retired.' });
    });

    it('Start again: the new shift draws nothing of the lapsed shift\'s crew until a board reads it', async () => {
        h.dutyMode = 'elements';
        // The board landed while the shift ran; the clock has ended it since, and no board has landed after.
        h.myShift = shift({ capability: 'Medical', endsAt: at(-10_000) });
        h.elements = [{ id: 'e-2', kind: 'crew', callsign: 'RESCUE 1', members: [{ shiftId: 'shift-1', seat: null, isLead: true }], state: 'free' }];
        h.startDuty.mockResolvedValue(taken(row({ id: 'shift-2', capability: 'Medical', ends_at: at(3 * 60 * MIN) }), new Promise(() => undefined)));
        const { rerender } = render(el());
        expect(trigger()).toHaveTextContent('Lapsed');
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start again' })); });
        expect(trigger()).toHaveTextContent('Medical3h left');
        expect(trigger()).not.toHaveTextContent('RESCUE 1');
        expect(screen.queryByTestId('duty-my-crew')).toBeNull();
        expect(screen.queryByTestId('duty-crew-branch')).toBeNull();
        // The board reads the new shift: the crews it holds are offered.
        h.elements = [{ id: 'e-3', kind: 'solo', callsign: null, members: [{ shiftId: 'shift-2', seat: null, isLead: true }], state: 'free' }];
        land(shift({ id: 'shift-2', capability: 'Medical', endsAt: at(3 * 60 * MIN) }), rerender);
        expect(screen.getByTestId('duty-crew-branch')).toBeInTheDocument();
    });

    it('Top up is the same shift: its crew stays on the header under the answer', async () => {
        h.dutyMode = 'elements';
        h.myShift = shift();
        h.elements = [{ id: 'e-2', kind: 'crew', callsign: 'RESCUE 1', members: [{ shiftId: 'shift-1', seat: null, isLead: true }], state: 'free' }];
        h.topUpDuty.mockResolvedValue(taken(row({ ends_at: at(3 * 60 * MIN) }), new Promise(() => undefined)));
        render(el());
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Top up' })); });
        expect(trigger()).toHaveTextContent('RESCUE 13h left');
        expect(screen.getByTestId('duty-my-crew')).toBeInTheDocument();
    });

    it('an answer that is not a live shift paints none: the press\'s word stands until the board', async () => {
        const board = held();
        h.startDuty.mockResolvedValue(taken(null, board.p));
        const { rerender } = render(el());
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'On for 3 hours' })); });
        expect(trigger()).toHaveTextContent('Going on duty');
        rerender(el());
        expect(trigger()).toHaveTextContent('Going on duty');
        land(shift(), rerender);
        expect(trigger()).toHaveTextContent('2h 46m left');
    });

    it('Go off: "Going off" while it is out, off at a yes, and the control is free then; the count is the board\'s', async () => {
        const end = held(); const board = held();
        h.myShift = shift();
        h.endDuty.mockReturnValue(end.p);
        const { rerender } = render(el());
        openCell();
        fireEvent.click(screen.getByRole('button', { name: 'Go off' }));
        expect(trigger()).toHaveTextContent('Going off');
        expect(trigger()).not.toHaveTextContent('left');
        await act(async () => { end.yes(taken(true, board.p)); });
        expect(trigger()).toHaveTextContent('Go on duty');
        land(null, rerender);
        await act(async () => { board.yes(); });
        expect(trigger()).toHaveTextContent('Go on duty');
    });

    it('Go off answered with nothing live: the line is not taken off on a guess, the board says', async () => {
        const board = held();
        h.myShift = shift();
        h.endDuty.mockResolvedValue(taken(false, board.p));
        const { rerender } = render(el());
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go off' })); });
        expect(trigger()).toHaveTextContent('Going off');
        land(shift(LAPSED), rerender);
        expect(trigger()).toHaveTextContent('Lapsed');
    });

    it('Top up: the new end is the answer\'s, and a refusal puts the line back with the server\'s words', async () => {
        const board = held();
        h.myShift = shift({ state: 'tasked' });
        h.topUpDuty.mockResolvedValueOnce(taken(row({ ends_at: at(3 * 60 * MIN) }), board.p));
        const { rerender } = render(el());
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Top up' })); });
        expect(trigger()).toHaveTextContent('3h left');
        land(shift({ endsAt: at(3 * 60 * MIN) }), rerender);
        await act(async () => { board.yes(); });
        const refused = held();
        h.topUpDuty.mockReturnValueOnce(refused.p);
        fireEvent.click(screen.getByRole('button', { name: 'Top up' }));
        expect(trigger()).toHaveTextContent('Topping up');
        await act(async () => { refused.no(new Error('No live shift to top up')); });
        expect(trigger()).toHaveTextContent('3h left');
        expect(h.addToast.mock.calls.at(-1)![3]).toMatchObject({ description: 'No live shift to top up' });
    });

    it('a press while one is out sends nothing', async () => {
        const end = held();
        h.myShift = shift();
        h.endDuty.mockReturnValue(end.p);
        render(el());
        openCell();
        fireEvent.click(screen.getByRole('button', { name: 'Go off' }));
        // Go off closes the panel; opened again while the press is out, nothing in it sends.
        openCell();
        fireEvent.click(screen.getByRole('button', { name: 'Top up' }));
        fireEvent.click(screen.getByRole('button', { name: 'Go off' }));
        await act(async () => undefined);
        expect(h.endDuty).toHaveBeenCalledTimes(1);
        expect(h.topUpDuty).not.toHaveBeenCalled();
        await act(async () => { end.yes(taken(true, Promise.resolve())); });
        // Nothing was queued behind it either.
        expect(h.endDuty).toHaveBeenCalledTimes(1);
        expect(h.topUpDuty).not.toHaveBeenCalled();
    });

    it('a crew\'s act keeps its control to the board read: Join is not offered again between the answer and it', async () => {
        const board = held();
        h.dutyMode = 'elements';
        h.myShift = shift();
        h.elements = [
            { id: 'e-1', kind: 'solo', callsign: null, members: [{ shiftId: 'shift-1', seat: null, isLead: true }], state: 'free' },
            { id: 'e-2', kind: 'crew', callsign: 'RESCUE 1', members: [], state: 'free' },
        ];
        h.joinCrew.mockResolvedValue(taken(null, board.p));
        render(el());
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Join RESCUE 1' })); });
        expect(screen.getByRole('button', { name: 'Join RESCUE 1' })).toBeDisabled();
        await act(async () => { board.yes(); });
        expect(screen.getByRole('button', { name: 'Join RESCUE 1' })).toBeEnabled();
    });
});

describe('the shift an answer carries', () => {
    it('is the server\'s row: its own end, the state the board gave the same shift, and none for anything else', async () => {
        const { shiftOfAnswer } = await import('../components/layout/dutyPaint');
        const r = { id: 'shift-1', user_id: 5, capability: 'Medical', started_at: at(0), ends_at: at(60 * MIN), topped_up_at: at(0), ended_at: null };
        const was = shift({ state: 'tasked' }) as never;
        expect(shiftOfAnswer(r, was)).toMatchObject({ id: 'shift-1', userId: 5, endsAt: at(60 * MIN), toppedUpAt: at(0), state: 'tasked' });
        expect(shiftOfAnswer(r, null)).toMatchObject({ state: 'available' });
        expect(shiftOfAnswer(r, shift(LAPSED) as never)).toMatchObject({ state: 'available' });
        expect(shiftOfAnswer({ ...r, id: 'shift-2' }, was)).toMatchObject({ id: 'shift-2', state: 'available' });
        for (const bad of [null, true, 'x', {}, { ...r, ends_at: 'soon' }, { ...r, ends_at: null }, { ...r, ended_at: at(0) }, { ...r, user_id: '5' }]) expect(shiftOfAnswer(bad, was)).toBeNull();
    });
});

// Go off closes the panel with the press, and a Go off whose answer the board has not read yet holds its own verb; a second press
// sends no second duty:end until the board lands. Duty that could not be read offers no control of one's own.
describe('Go off is sent once; nothing is offered over duty that could not be read', () => {
    const el = () => <Header activeView="dashboard" setActiveView={() => {}} toggleMobileSidebar={() => {}} isMobileSidebarOpen={false} />;
    const land = (next: Record<string, unknown> | null, rerender: (ui: React.ReactElement) => void) => { h.myShift = next; h.dutyReads += 1; rerender(el()); };

    it('the answer arrives before the board read: the panel is closed, and Go off again sends nothing until the board lands', async () => {
        h.dutyReads = 0;
        h.myShift = shift();
        let answer: (v: unknown) => void = () => undefined;
        h.endDuty.mockImplementation(() => new Promise((done) => { answer = done; }));
        const { rerender } = render(el());
        openCell();
        expect(trigger()).toHaveAttribute('aria-expanded', 'true');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go off' })); });
        expect(trigger()).toHaveAttribute('aria-expanded', 'false');
        // A board begun before the write lands while the press is out (the shift still runs there), then the answer: the board
        // has not read it yet.
        land(shift(), rerender);
        await act(async () => { answer({ answer: true, reads: h.dutyReads, board: new Promise(() => undefined) }); });
        expect(trigger()).toHaveTextContent('Going off');
        openCell();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go off' })); });
        expect(h.endDuty).toHaveBeenCalledTimes(1);
        land(null, rerender);
        expect(trigger()).toHaveTextContent('Go on duty');
    });

    it('duty that could not be read: no Go on duty, no shift of one\'s own; read, the control is there', () => {
        h.dutyUnknown = true;
        renderHeader();
        expect(screen.queryByTestId('duty-toggle')).toBeNull();
        expect(document.body.textContent).not.toContain('Go on duty');
        cleanup();
        h.myShift = shift();
        renderHeader();
        expect(screen.queryByTestId('duty-toggle')).toBeNull();
        cleanup();
        h.dutyUnknown = false;
        h.myShift = null;
        renderHeader();
        expect(trigger()).toHaveTextContent('Go on duty');
    });

    it('duty that could not be read says so, with Try again; a board that lands draws the control again', () => {
        h.dutyUnknown = true;
        h.refreshDuty.mockClear();
        const { rerender } = render(el());
        const pill = screen.getByTestId('duty-unread');
        expect(pill).toHaveTextContent("Duty couldn't be read");
        expect(document.body.textContent).not.toContain('Go on duty');
        fireEvent.click(within(pill).getByRole('button', { name: 'Try again' }));
        expect(h.refreshDuty).toHaveBeenCalledTimes(1);
        h.dutyUnknown = false;
        rerender(el());
        expect(screen.queryByTestId('duty-unread')).toBeNull();
        expect(trigger()).toHaveTextContent('Go on duty');
    });

    // On a touch screen a pill's 44px reach is a positioned :before (styles/surfaces.css), which paints over any
    // unpositioned child. Read by the stylesheet's own coarse-pointer selectors against the header as it renders.
    it('on a touch screen no pill reach lies over Try again, and a pill that is a button still has one', () => {
        const reaches: string[] = [];
        postcss.parse(readFileSync(path.join(__dirname, '..', 'styles', 'surfaces.css'), 'utf8')).walkAtRules('media', (at) => {
            if (!/pointer:\s*coarse/.test(at.params)) return;
            at.walkRules((r) => {
                if (!r.nodes.some((n) => n.type === 'decl' && n.prop === 'position' && n.value === 'absolute')) return;
                for (const s of r.selectors) if (/::before$/.test(s.trim())) reaches.push(s.trim().replace(/::before$/, ''));
            });
        });
        expect(reaches.length).toBeGreaterThan(0);
        h.dutyUnknown = true;
        render(el());
        const again = within(screen.getByTestId('duty-unread')).getByRole('button', { name: 'Try again' });
        for (let e: Element | null = again.parentElement; e; e = e.parentElement) {
            for (const s of reaches) expect(e.matches(s), `${s} over Try again`).toBe(false);
        }
        const buttonPill = document.querySelector('button.shell-pill');
        expect(buttonPill).not.toBeNull();
        expect(reaches.some((s) => buttonPill!.matches(s))).toBe(true);
    });

    it("Try again pressed, the board lands and the pill goes: focus moves to the duty control that took its place, never to the body", async () => {
        h.dutyUnknown = true;
        const { rerender } = render(el());
        const again = within(screen.getByTestId('duty-unread')).getByRole('button', { name: 'Try again' });
        again.focus();
        fireEvent.click(again);
        h.dutyUnknown = false;
        rerender(el());
        await act(async () => { await Promise.resolve(); });
        expect(screen.queryByTestId('duty-unread')).toBeNull();
        expect(document.activeElement).toBe(screen.getByTestId('duty-toggle'));
    });

    it('without the permission, or with duty off, nothing is said of it', () => {
        h.dutyUnknown = true;
        h.dutyMode = 'off';
        renderHeader();
        expect(screen.queryByTestId('duty-unread')).toBeNull();
        cleanup();
        h.dutyMode = 'availability';
        h.permissions = [];
        renderHeader();
        expect(screen.queryByTestId('duty-unread')).toBeNull();
    });
});
