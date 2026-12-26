import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import React from 'react';
import type { DutyCover, DutyCoverSlot, DutyShiftWire } from '../types';

// =============================================================================
// Take and Drop on the Cover tab show in the cell from the press, as the cover would read it and no more; the gaps in the head
// are the read's, a running slot is covered only by a holder on duty, nobody is offered a slot no read has offered, a double
// click is one act, and a refusal puts the cell back. The REAL DutyRosterView and CoverTab.
// =============================================================================
const NOW = Date.parse('2026-11-25T10:00:00.000Z'); // a Wednesday
const HOUR = 3_600_000;
const iso = (h: number) => new Date(NOW + h * HOUR).toISOString();

const h = vi.hoisted(() => ({
    cover: null as unknown,
    shifts: [] as unknown[],
    claimWatch: vi.fn(async (_id: string): Promise<void> => undefined),
    dropWatch: vi.fn(async (_id: string): Promise<void> => undefined),
    addToast: vi.fn(),
    clearDuty: vi.fn(async (_id: number): Promise<unknown> => undefined),
    watchCover: vi.fn((_w: string | null, _z: string) => () => {}),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        members: [{ id: 99, name: 'Me', avatarUrl: '', role: 'Member', permissions: [] }], units: [], ranks: [], usersMeta: null, rosterState: 'loaded',
        dutyMode: 'watches', onDutyCount: h.shifts.length, shifts: h.shifts,
        myShift: (h.shifts as DutyShiftWire[]).find((s) => s.userId === 99) ?? null, shiftFor: () => null,
        dutyUnknown: false, shiftsWithheld: false, refreshDuty: vi.fn(), refreshRoster: vi.fn(),
        elements: [], elementsWithheld: false, elementsUnknown: false, myElement: null, specializationTags: [],
        cover: h.cover, watchCover: h.watchCover, refreshCover: vi.fn(), claimWatch: h.claimWatch, dropWatch: h.dropWatch,
        addWatches: vi.fn(), repeatWatchWeek: vi.fn(), removeWatch: vi.fn(),
    }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 99, name: 'Me' }, hasPermission: (p: string) => p === 'user:toggle_duty',
        clearDuty: h.clearDuty, leaveCrew: vi.fn(), standDownCrew: vi.fn(), standDownCrewAsOfficer: vi.fn(),
    }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: [] }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: async () => true, addToast: h.addToast }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ viewMemberProfile: vi.fn(), rosterTab: 'cover', rosterWeek: null, openRoster: vi.fn(), replaceRoster: vi.fn() }),
}));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }) }));
vi.mock('../lib/viewGates', () => ({ canOpenView: () => true }));

const DutyRosterView = (await import('../components/views/personnel/DutyRosterView')).default;
const { paintedSlot, weekAddressOf } = await import('../components/views/personnel/duty/coverModel');

const slot = (over: Partial<DutyCoverSlot> = {}): DutyCoverSlot => ({
    id: 'w-1', capability: 'Medical', startsAt: iso(26), endsAt: iso(30), holder: null, mine: false, gap: true, takeAt: iso(-1), ...over,
});
const coverOf = (slots: DutyCoverSlot[], gaps: number): DutyCover => ({
    mode: 'watches', timeZone: 'UTC', week: 0, startsAt: '2026-11-23T00:00:00.000Z', endsAt: '2026-11-30T00:00:00.000Z', slots,
    meta: { returned: slots.length, cap: 400, saturated: false } as never, gaps,
});
const read = (cover: DutyCover) => ({ week: weekAddressOf(0, 'UTC', NOW), zone: 'UTC', state: 'ready', cover });
const tab = () => within(screen.getByTestId('cover-tab'));
// The grid draws the week twice (a table, and stacked for a phone): the first of each.
const button = (name: RegExp) => tab().getAllByRole('button', { name })[0];
const has = (name: RegExp) => tab().queryAllByRole('button', { name }).length > 0;
const gaps = () => screen.getByTestId('cover-gaps').textContent;
const held = () => { let yes: () => void = () => undefined; let no: (e: Error) => void = () => undefined; const p = new Promise<void>((a, b) => { yes = a; no = b; }); return { p, yes, no }; };

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    vi.clearAllMocks();
    h.shifts = [];
    h.cover = read(coverOf([slot()], 1));
    h.claimWatch.mockImplementation(async () => undefined);
    h.dropWatch.mockImplementation(async () => undefined);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('Take and Drop paint, then settle', () => {
    it('Take: the cell is the viewer\'s from the press and stands until the cover lands; the gaps in the head are the read\'s', async () => {
        const claim = held();
        h.claimWatch.mockReturnValue(claim.p);
        const { rerender } = render(<DutyRosterView />);
        fireEvent.click(button(/^Take/));
        expect(has(/^Take/)).toBe(false);
        expect(has(/^Drop/)).toBe(true);
        expect(gaps()).toMatch(/1 gap/);
        await act(async () => { claim.yes(); });
        expect(has(/^Drop/)).toBe(true);
        expect(gaps()).toMatch(/1 gap/);
        expect(h.addToast.mock.calls.at(-1)![3]).toMatchObject({ variant: 'success' });
        h.cover = read(coverOf([slot({ holder: { id: 99 }, mine: true, gap: false, takeAt: null })], 0));
        rerender(<DutyRosterView />);
        expect(has(/^Drop/)).toBe(true);
        expect(gaps()).not.toMatch(/1 gap/);
    });

    it('a double click on Take takes it once: the second press lands on Drop and is the same press', async () => {
        render(<DutyRosterView />);
        fireEvent.click(button(/^Take/));
        fireEvent.click(button(/^Drop/));
        await act(async () => undefined);
        expect(h.claimWatch).toHaveBeenCalledTimes(1);
        expect(h.dropWatch).not.toHaveBeenCalled();
        act(() => { vi.setSystemTime(NOW + 600); });
        await act(async () => { fireEvent.click(button(/^Drop/)); });
        expect(h.dropWatch).toHaveBeenCalledWith('w-1');
    });

    it('a refused Take puts the cell back, in the server\'s words', async () => {
        h.claimWatch.mockImplementation(async () => { throw new Error('Someone has this watch already.'); });
        render(<DutyRosterView />);
        await act(async () => { fireEvent.click(button(/^Take/)); });
        expect(has(/^Take/)).toBe(true);
        expect(has(/^Drop/)).toBe(false);
        expect(h.addToast.mock.calls.at(-1)![3]).toMatchObject({ variant: 'error', description: 'Someone has this watch already.' });
    });

    it('Drop: the cell is Nobody yet from the press, and nobody is offered it until a read offers it', async () => {
        const drop = held();
        h.dropWatch.mockReturnValue(drop.p);
        h.cover = read(coverOf([slot({ holder: { id: 99 }, mine: true, gap: false, takeAt: null })], 0));
        render(<DutyRosterView />);
        fireEvent.click(button(/^Drop/));
        expect(has(/^Drop/)).toBe(false);
        expect(has(/^Take/)).toBe(false);
        expect(tab().getAllByText(/Nobody yet/).length).toBeGreaterThan(0);
        expect(gaps()).not.toMatch(/1 gap/);
        await act(async () => { drop.no(new Error('That watch has ended.')); });
        expect(has(/^Drop/)).toBe(true);
    });
});

describe('paintedSlot: as the cover would read it, and no more', () => {
    const running = slot({ startsAt: iso(-1), endsAt: iso(3) });
    it('a slot taken ahead is covered; one already running is covered only by a holder on duty', () => {
        expect(paintedSlot(slot(), 'taken', 99, false, NOW)).toMatchObject({ holder: { id: 99 }, mine: true, gap: false, takeAt: null });
        expect(paintedSlot(running, 'taken', 99, false, NOW)).toMatchObject({ mine: true, gap: true, takeAt: null });
        expect(paintedSlot(running, 'taken', 99, true, NOW)).toMatchObject({ mine: true, gap: false });
    });
    it('a dropped one is nobody\'s and offered to no one', () => {
        expect(paintedSlot(slot({ holder: { id: 99 }, mine: true, gap: false }), 'dropped', 99, true, NOW)).toMatchObject({ holder: null, mine: false, gap: true, takeAt: null });
    });
});
