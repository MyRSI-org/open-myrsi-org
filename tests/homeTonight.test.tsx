import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import React from 'react';
import { OperationStatus, type DutyMyWatch, type HydratedOperation } from '../types';

// Signature touch 01: the Bridge band's Tonight ribbon and the duty pill's watch. The REAL band renders against mocked
// contexts; what is pinned is the band's own law: the ribbon spans the top of the viewer's hour and eight hours on, draws
// the operations the viewer was sent in it (with their seats) and the viewer's own watch, opens the operation or the week,
// and is not drawn when nothing falls in the window or the operations were not read; the pill says the watch, never "No
// shift set", when the member has one.

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 16, 18, 50);
const at = (h: number, m = 0) => new Date(Date.UTC(2026, 10, 16, 0, 0) + h * HOUR + m * 60_000).toISOString();

const h = vi.hoisted(() => ({
    operations: [] as unknown[],
    opsState: 'ok' as string,
    myWatch: null as unknown,
    myWatchUnknown: false,
    dutyMode: 'watches' as string,
    shifts: [] as unknown[],
    viewOperationDetails: vi.fn(),
    openWeek: vi.fn(),
    openGovernment: vi.fn(),
    refreshDuty: vi.fn(async () => undefined),
}));

const fmt = Object.assign((iso?: string | null) => String(iso ?? ''), {
    date: (iso?: string | null) => String(iso ?? '').slice(0, 10),
    time: (iso?: string | null) => String(iso ?? '').slice(11, 16),
    prefs: { timezone: 'UTC', dateFormat: 'iso_24h' },
});

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Kestrel Vane', organizationId: 'org-1' }, hasPermission: () => true }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: { name: 'Lyra Org', iconUrl: '' }, publicPageConfig: {} }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ myShift: null, onDutyCount: 3, dutyMode: h.dutyMode, dutyUnknown: false, myWatch: h.myWatch, myWatchUnknown: h.myWatchUnknown, refreshDuty: h.refreshDuty }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: h.operations }) }));
vi.mock('../hooks/useOperationsRead', () => ({ useOperationsRead: () => ({ state: h.opsState }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ viewOperationDetails: h.viewOperationDetails, openWeek: h.openWeek, openGovernment: h.openGovernment }),
}));

import HomeStrip from '../components/views/home/HomeStrip';
import { nextOperation, tonightRibbon, watchHeldEnded, watchPillWords } from '../components/views/home/bridgeModel';
import { TonightVoteContext, useReportTonightVote, type TonightVoteSource } from '../components/views/home/tonightVote';

const op = (over: Partial<HydratedOperation> = {}): HydratedOperation => ({
    id: 'op-1', name: 'Lantern', status: OperationStatus.Scheduled, scheduledStart: at(21), scheduledEnd: at(23, 30),
    seatSummary: { total: 8, claimed: 6, mine: null },
    ...over,
} as unknown as HydratedOperation);

// A PIN operation off the viewer's roster as OperationsContext fills it: no name, withheld 'code', its window kept.
const pinStub = (over: Record<string, unknown> = {}): HydratedOperation => ({
    id: 'pin-1', status: OperationStatus.Scheduled, scheduledStart: at(20), scheduledEnd: at(22), isSpecial: true, withheld: 'code',
    name: '', participants: [], limitingMarkers: [], ...over,
} as unknown as HydratedOperation);
// A joint operation another org hosts, the viewer's org (org-1) invited and not yet accepted; and the server's marker.
const unaccepted = (): HydratedOperation => op({ id: 'ally-1', name: 'Allied sweep', organizationId: 'org-2', alliedOrgs: [{ organizationId: 'org-1', accepted: false }] } as Partial<HydratedOperation>);
const marked = (): HydratedOperation => op({ id: 'inv-1', name: 'Marked invite', organizationId: 'org-2', invitation: 'pending' } as Partial<HydratedOperation>);

const watch = (over: Partial<DutyMyWatch> = {}): DutyMyWatch => ({
    id: 'w-1', capability: 'Dispatch', startsAt: at(22, 30), endsAt: at(25), before: null, after: null, ...over,
});

beforeEach(() => {
    h.operations = [];
    h.opsState = 'ok';
    h.myWatch = null;
    h.myWatchUnknown = false;
    h.dutyMode = 'watches';
    h.viewOperationDetails.mockReset();
    h.openWeek.mockReset();
    h.openGovernment.mockReset();
    h.refreshDuty.mockClear();
});
afterEach(cleanup);

describe('Tonight, the model', () => {
    it('spans the top of the viewer\'s hour and eight hours on, in their zone (a half-hour zone starts on its half hour)', () => {
        const t = tonightRibbon({ now: NOW, timezone: 'UTC', orgId: 'org-1', operations: [op()], watch: null });
        expect(t?.start).toBe(Date.parse(at(18)));
        expect(t?.end).toBe(Date.parse(at(26)));
        expect(t?.nowAt).toBeCloseTo((50 / 480) * 100, 5);
        // Adelaide is UTC+10:30 in November: 18:50 UTC is 05:20 there, so its hour began at 18:30 UTC.
        expect(tonightRibbon({ now: NOW, timezone: 'Australia/Adelaide', orgId: 'org-1', operations: [op()], watch: null })?.start).toBe(Date.parse(at(18, 30)));
    });

    it('places an operation by its start and end, leaves one outside the window, a concluded one and one in a third lane off', () => {
        const t = tonightRibbon({
            now: NOW, timezone: 'UTC', orgId: 'org-1', watch: null,
            operations: [
                op(),
                op({ id: 'late', scheduledStart: at(27), scheduledEnd: at(28) }),
                op({ id: 'done', status: OperationStatus.Concluded }),
                op({ id: 'b', scheduledStart: at(21, 30), scheduledEnd: at(22) }),
                op({ id: 'c', scheduledStart: at(21, 45), scheduledEnd: at(22) }),
            ],
        });
        expect(t?.blocks.map((b) => b.key)).toEqual(['op-op-1', 'op-b']);
        const first = t!.blocks[0];
        expect(first.left).toBeCloseTo(37.5, 5);
        expect(first.width).toBeCloseTo(31.25, 5);
        expect(t?.blocks.map((b) => b.lane)).toEqual([0, 1]);
    });

    it('puts the watch in a lane under the operations; nothing in the window draws no ribbon', () => {
        const t = tonightRibbon({ now: NOW, timezone: 'UTC', orgId: 'org-1', operations: [op()], watch: watch() });
        expect(t?.blocks.find((b) => b.kind === 'watch')).toMatchObject({ lane: 1 });
        expect(t?.lanes).toBe(2);
        expect(tonightRibbon({ now: NOW, timezone: 'UTC', orgId: 'org-1', operations: [], watch: null })).toBeNull();
        expect(tonightRibbon({ now: NOW, timezone: 'UTC', orgId: 'org-1', operations: null, watch: watch({ startsAt: at(30), endsAt: at(32) }) })).toBeNull();
    });

    it('the pill\'s watch: at its start ahead, until its end while it runs, nothing once it ended', () => {
        expect(watchPillWords(watch(), NOW)).toEqual({ lead: 'at', at: at(22, 30) });
        expect(watchPillWords(watch({ startsAt: at(18), endsAt: at(20) }), NOW)).toEqual({ lead: 'until', at: at(20) });
        expect(watchPillWords(watch({ startsAt: at(16), endsAt: at(18) }), NOW)).toBeNull();
        expect(watchPillWords(null, NOW)).toBeNull();
    });
});

describe("Only what is on the viewer's board (review fix 1)", () => {
    it('a PIN stub and a joint operation the org has not accepted are left off; an accepted one is drawn', () => {
        const accepted = op({ id: 'ally-2', name: 'Joint patrol', organizationId: 'org-2', alliedOrgs: [{ organizationId: 'org-1', accepted: true }] } as Partial<HydratedOperation>);
        const t = tonightRibbon({ now: NOW, timezone: 'UTC', orgId: 'org-1', watch: null, operations: [pinStub(), unaccepted(), marked(), accepted] });
        expect(t?.blocks.map((b) => b.key)).toEqual(['op-ally-2']);
        expect(tonightRibbon({ now: NOW, timezone: 'UTC', orgId: 'org-1', watch: null, operations: [pinStub(), unaccepted(), marked()] })).toBeNull();
    });

    it('Next up never names a stub or an unaccepted invite, even when one starts sooner', () => {
        const lantern = op({ scheduledStart: at(21, 30) });
        const soonest = (ops: HydratedOperation[]) => nextOperation(ops, NOW, 'org-1')?.id ?? null;
        expect(soonest([pinStub(), lantern])).toBe('op-1');
        expect(soonest([unaccepted(), lantern])).toBe('op-1');
        expect(soonest([marked(), lantern])).toBe('op-1');
        expect(soonest([pinStub(), unaccepted(), marked()])).toBeNull();
    });

    it('on the band: no nameless block, no invite to press, and the launch line names the operation on the board', () => {
        h.operations = [pinStub({ scheduledStart: at(19, 10) }), unaccepted(), marked(), op()];
        render(<HomeStrip now={NOW} />);
        const blocks = within(screen.getByTestId('tonight-ribbon')).getAllByTestId('tonight-op');
        expect(blocks.map((b) => b.getAttribute('aria-label'))).toEqual(['Lantern, 21:00 to 23:30, 6 of 8 crewed']);
        expect(screen.getByTestId('band-live').querySelector('[data-band-next]')).toHaveTextContent(/^Lantern launches in/);
    });
});

describe('A running operation stays on Tonight while it runs (review fix 2)', () => {
    const live = (over: Partial<HydratedOperation> = {}) => op({ status: OperationStatus.Active, scheduledStart: at(16), scheduledEnd: at(18), activeStartTime: at(16, 30), ...over });

    it('past its planned end: placed from when it went live, said "from", drawn to an hour past now', () => {
        const t = tonightRibbon({ now: NOW, timezone: 'UTC', orgId: 'org-1', watch: null, operations: [live()] });
        const b = t!.blocks[0];
        expect(b).toMatchObject({ key: 'op-op-1', startsAt: Date.parse(at(16, 30)), endsAt: null, left: 0 });
        expect(b.width).toBeCloseTo(((NOW + HOUR - Date.parse(at(18))) / (8 * HOUR)) * 100, 5);
    });

    it('with no end at all, live for hours: still drawn; within its plan: to its planned end', () => {
        const noEnd = tonightRibbon({ now: NOW, timezone: 'UTC', orgId: 'org-1', watch: null, operations: [live({ scheduledStart: at(15), scheduledEnd: undefined })] });
        expect(noEnd?.blocks[0]).toMatchObject({ startsAt: Date.parse(at(16, 30)), endsAt: null });
        const inPlan = tonightRibbon({ now: NOW, timezone: 'UTC', orgId: 'org-1', watch: null, operations: [live({ scheduledStart: at(18), scheduledEnd: at(21), activeStartTime: at(18, 5) })] });
        expect(inPlan?.blocks[0]).toMatchObject({ startsAt: Date.parse(at(18, 5)), endsAt: Date.parse(at(21)) });
        // A concluded one whose window ended is still gone.
        expect(tonightRibbon({ now: NOW, timezone: 'UTC', orgId: 'org-1', watch: null, operations: [live({ status: OperationStatus.Concluded })] })).toBeNull();
    });

    it("on the band it is the operation's button, said from when it went live", () => {
        h.operations = [live()];
        render(<HomeStrip now={NOW} />);
        expect(within(screen.getByTestId('tonight-ribbon')).getByRole('button', { name: 'Lantern, from 16:30, 6 of 8 crewed' })).toBeInTheDocument();
    });
});

describe('A late operation stays on Tonight, said late', () => {
    // Scheduled 16:00 to 18:00, never launched; now 18:50, the window from 18:00: the centre's Tonight keeps it as LATE.
    const late = (over: Partial<HydratedOperation> = {}) => op({ scheduledStart: at(16), scheduledEnd: at(18), ...over });

    it('the model keeps it, marked late, from its planned start to an hour past now', () => {
        const b = tonightRibbon({ now: NOW, timezone: 'UTC', orgId: 'org-1', watch: null, operations: [late()] })!.blocks[0];
        expect(b).toMatchObject({ key: 'op-op-1', late: true, startsAt: Date.parse(at(16)), endsAt: null, left: 0 });
        expect(b.width).toBeCloseTo(((NOW + HOUR - Date.parse(at(18))) / (8 * HOUR)) * 100, 5);
        // One still ahead is not late.
        expect(tonightRibbon({ now: NOW, timezone: 'UTC', orgId: 'org-1', watch: null, operations: [op()] })!.blocks[0].late).toBeUndefined();
    });

    it('on the band its block says LATE', () => {
        h.operations = [late()];
        render(<HomeStrip now={NOW} />);
        const block = within(screen.getByTestId('tonight-ribbon')).getByRole('button', { name: 'Lantern, late, from 16:00, 6 of 8 crewed' });
        expect(within(block).getByTestId('tonight-op-late')).toHaveTextContent('LATE');
    });
});

describe('Tonight on the band', () => {
    const ribbon = () => screen.getByTestId('tonight-ribbon');

    it('draws the operation with its seats, opens it, and names the window', () => {
        h.operations = [op()];
        render(<HomeStrip now={NOW} />);
        expect(ribbon()).toHaveAttribute('aria-label', 'Tonight, 18:00 to 02:00');
        const block = within(ribbon()).getByRole('button', { name: 'Lantern, 21:00 to 23:30, 6 of 8 crewed' });
        const cells = within(block).getByTestId('tonight-seat-cells').querySelectorAll('[data-seat]');
        expect(cells).toHaveLength(8);
        expect(within(block).getByTestId('tonight-seat-cells').querySelectorAll('[data-seat="held"]')).toHaveLength(6);
        expect(block).toHaveTextContent('6/8');
        fireEvent.click(block);
        expect(h.viewOperationDetails).toHaveBeenCalledWith(h.operations[0]);
        expect(screen.getByTestId('tonight-now')).toHaveTextContent('Now 18:50');
        // A percentage reads back to six significant digits, as a browser's CSSOM gives it.
        expect(screen.getByTestId('tonight-needle').style.left).toMatch(/%$/);
        expect(parseFloat(screen.getByTestId('tonight-needle').style.left)).toBeCloseTo((50 / 480) * 100, 3);
    });

    it('signature touch 05: the block\'s seats are the kit strip, the viewer\'s own seat in the accent', () => {
        h.operations = [op({ seatSummary: { total: 8, claimed: 6, mine: { slotId: 3, label: 'Medic', element: 'Cutlass Red' } } })];
        render(<HomeStrip now={NOW} />);
        const cells = within(ribbon()).getByTestId('tonight-seat-cells');
        expect(cells.querySelectorAll('[data-seat]')).toHaveLength(8);
        expect(cells.querySelectorAll('[data-seat="mine"]')).toHaveLength(1);
        expect(cells.querySelectorAll('[data-seat="held"]')).toHaveLength(5);
    });

    it('labels every hour where they fit and only the two ends and the middle where they do not, so no two meet on a phone', () => {
        h.operations = [op()];
        render(<HomeStrip now={NOW} />);
        const labels = [...screen.getByTestId('tonight-hours').children];
        expect(labels).toHaveLength(9);
        expect(labels.flatMap((l, i) => (l.classList.contains('hidden') ? [] : [i]))).toEqual([0, 4, 8]);
    });

    it('draws the member\'s own watch, which opens their week; Your week does too', () => {
        h.myWatch = watch();
        render(<HomeStrip now={NOW} />);
        fireEvent.click(within(ribbon()).getByRole('button', { name: 'Your watch, Dispatch, 22:30 to 01:00' }));
        expect(h.openWeek).toHaveBeenCalledWith('mine');
        h.openWeek.mockReset();
        fireEvent.click(within(ribbon()).getByRole('button', { name: 'Your week' }));
        expect(h.openWeek).toHaveBeenCalledWith('mine');
    });

    it('is not drawn when nothing falls in the window, nor from operations that were not read', () => {
        render(<HomeStrip now={NOW} />);
        expect(screen.queryByTestId('tonight-ribbon')).toBeNull();
        cleanup();
        h.operations = [op()];
        h.opsState = 'loading';
        render(<HomeStrip now={NOW} />);
        expect(screen.queryByTestId('tonight-ribbon')).toBeNull();
    });

    it('an org that runs no duty draws no watch', () => {
        h.dutyMode = 'off';
        h.myWatch = watch();
        render(<HomeStrip now={NOW} />);
        expect(screen.queryByTestId('tonight-ribbon')).toBeNull();
    });
});

describe('The vote on Tonight', () => {
    const vote = (over: Partial<TonightVoteSource> = {}): TonightVoteSource => ({
        key: 'bill-7', title: 'Charter amendment 7', closesAt: at(20, 50), target: { page: 'bills', record: { kind: 'bill', id: '7' } } as TonightVoteSource['target'], ...over,
    });

    it('the soonest owed vote is flagged at its close and opens the vote', () => {
        render(<HomeStrip now={NOW} vote={vote()} />);
        const flag = screen.getByRole('button', { name: 'Charter amendment 7, vote closes 20:50' });
        expect(flag).toHaveTextContent('closes 20:50');
        fireEvent.click(flag);
        expect(h.openGovernment).toHaveBeenCalledWith('bills', { kind: 'bill', id: '7' });
    });

    it('a vote that closes after the window, or with no close, is not on the ribbon', () => {
        render(<HomeStrip now={NOW} vote={vote({ closesAt: at(30) })} />);
        expect(screen.queryByTestId('tonight-ribbon')).toBeNull();
        cleanup();
        render(<HomeStrip now={NOW} vote={vote({ closesAt: null })} />);
        expect(screen.queryByTestId('tonight-ribbon')).toBeNull();
    });

    // Window 18:00 to 02:00 (NOW 18:50). verify fix 3: the flag sits on the side of its line with the more room, capped to it.
    const flagAt = (closesAt: string) => {
        render(<HomeStrip now={NOW} vote={vote({ closesAt })} />);
        return screen.getByTestId('tonight-vote');
    };

    it('verify fix 3: past the window\'s middle the flag reads to the left of its line, so the band never cuts its close time', () => {
        // 23:15 is 65.6% along: a phone's left-anchored flag ran ~16px past the band's clip here.
        const flag = flagAt(at(23, 15));
        expect(flag.style.left).toBe('');
        expect(flag.style.right).toBe('calc(34.375% + 8px)');
        expect(flag.style.maxWidth).toBe('calc(65.625% - 8px)');
        cleanup();
        // Just past the middle (22:01) it already flips; the middle itself (22:00) still reads to the right.
        expect(flagAt(at(22, 1)).style.right).not.toBe('');
        cleanup();
        const middle = flagAt(at(22));
        expect(middle.style.left).toBe('calc(50% + 8px)');
        expect(middle.style.maxWidth).toBe('calc(50% - 8px)');
    });

    it('verify fix 3: before the middle it reads to the right, capped to the room left; the title gives way, the close time never', () => {
        const flag = flagAt(at(20));
        expect(flag.style.right).toBe('');
        expect(flag.style.left).toBe('calc(25% + 8px)');
        expect(flag.style.maxWidth).toBe('calc(75% - 8px)');
        expect(flag.querySelector('[data-vote-title]')).toHaveClass('min-w-0', 'truncate');
        expect(flag.querySelector('[data-vote-closes]')).toHaveClass('flex-none');
        expect(flag.querySelector('[data-vote-closes]')).toHaveTextContent('closes 20:00');
    });

    it('the strip hands its vote up while mounted and takes it off the ribbon when it goes', () => {
        const report = vi.fn();
        function Strip() { useReportTonightVote(vote()); return null; }
        const { unmount } = render(<TonightVoteContext value={report}><Strip /></TonightVoteContext>);
        expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'bill-7', title: 'Charter amendment 7', closesAt: at(20, 50) }));
        unmount();
        expect(report).toHaveBeenLastCalledWith(null);
    });
});

describe('The duty pill and the watch', () => {
    it('says the watch ahead, never No shift set, when the member has one', () => {
        h.myWatch = watch();
        render(<HomeStrip now={NOW} />);
        const pill = screen.getByTestId('band-duty-state');
        expect(pill).toHaveTextContent('Your watch at 22:30');
        expect(pill).not.toHaveTextContent('No shift set');
    });

    it('review fix 3: a watch the board could not read is said, never No shift set', () => {
        h.myWatchUnknown = true;
        render(<HomeStrip now={NOW} />);
        const pill = screen.getByTestId('band-duty-state');
        expect(pill).toHaveTextContent("Couldn't read your watch");
        expect(pill).not.toHaveTextContent('No shift set');
        expect(pill.querySelector('[data-band-watch="unknown"]')).not.toBeNull();
        cleanup();
        // A watch it did read still wins.
        h.myWatch = watch();
        render(<HomeStrip now={NOW} />);
        expect(screen.getByTestId('band-duty-state')).toHaveTextContent('Your watch at 22:30');
    });

    it('verify fix 2: a held watch that has ended is could not tell: the pill claims nothing, and the board is read once, at its end', () => {
        // The board read at 17:00 held the running 16:00 to 18:00 watch; it sends the running OR the next, so at 18:50 the
        // next is unknown, not absent.
        h.myWatch = watch({ startsAt: at(16), endsAt: at(18) });
        const { rerender } = render(<HomeStrip now={NOW} />);
        expect(screen.queryByTestId('band-duty-state')).toBeNull();
        expect(screen.getByTestId('home-band')).not.toHaveTextContent('No shift set');
        expect(h.refreshDuty).toHaveBeenCalledTimes(1);
        // The clock ticks on: the same ended watch is not read for again.
        rerender(<HomeStrip now={NOW + 30_000} />);
        expect(h.refreshDuty).toHaveBeenCalledTimes(1);
        // The board read again: the next watch is said.
        h.myWatch = watch({ id: 'w-2', startsAt: at(23), endsAt: at(25) });
        rerender(<HomeStrip now={NOW + 60_000} />);
        expect(screen.getByTestId('band-duty-state')).toHaveTextContent('Your watch at 23:00');
        expect(h.refreshDuty).toHaveBeenCalledTimes(1);
        expect(watchHeldEnded(watch({ endsAt: at(18) }), NOW)).toBe(true);
        expect(watchHeldEnded(watch({ endsAt: at(20) }), NOW)).toBe(false);
        expect(watchHeldEnded(null, NOW)).toBe(false);
    });

    it('verify fix 2: a watch still running or ahead reads the board for nothing', () => {
        h.myWatch = watch();
        render(<HomeStrip now={NOW} />);
        expect(h.refreshDuty).not.toHaveBeenCalled();
    });

    it('says until its end while the watch runs, and No shift set with no watch', () => {
        h.myWatch = watch({ startsAt: at(18), endsAt: at(20) });
        render(<HomeStrip now={NOW} />);
        expect(screen.getByTestId('band-duty-state')).toHaveTextContent('Your watch until 20:00');
        cleanup();
        h.myWatch = null;
        render(<HomeStrip now={NOW} />);
        expect(screen.getByTestId('band-duty-state')).toHaveTextContent('No shift set');
    });
});
