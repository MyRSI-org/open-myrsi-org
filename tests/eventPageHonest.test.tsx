import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup, waitFor } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// v16 Events EB: an event's page, through the app's routing (?view=event-detail&event=<uuid>).
//   - the tiles GOING, MAYBE, NO REPLY NOT COUNTED; a count the server could not take reads Unavailable, never 0.
//   - the names going as MemberChips; names that could not be read say so with Try again, never "Nobody yet.";
//   - Going, Maybe, Can't: each sends its word (the same word again is the server's take-back), then the page reads again;
//     no answer buttons once answers close; 44 px targets on a phone;
//   - More (Change, Cancel) only where the server says mayChange, and never on a cancelled event; no file for a cancelled one;
//   - the ONE 404 in words; a failed read says so with Try again; another event is another page, a signal never remounts this one.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(['operations:view']),
    reads: [] as string[],
    answer: (_subset: string): unknown => null,
    fail: new Map<string, number>(),
    rpc: vi.fn(),
    toast: vi.fn(),
    confirm: vi.fn(),
    fmt: Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Kael', organizationId: 'org-1', roleId: 2 }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, units: [{ id: 3, name: 'Wolf Pack' }], orgMeta: { features: { operations: { enabled: true } }, clientRoleId: 9 } }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: h.confirm }) }));
vi.mock('../components/views/operations/centre/OperationsCentre', () => ({ default: () => <p data-testid="board">The board</p> }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: vi.fn(async (subset: string) => {
            h.reads.push(subset);
            for (const [prefix, status] of h.fail) if (subset.startsWith(prefix)) throw Object.assign(new Error('Failed'), { status });
            return h.answer(subset);
        }),
    },
}));

const { EventsHarness } = await import('./helpers/eventsHarness');
const { evDetail, evList, EV_A, EV_B } = await import('./helpers/eventsFixtures');
const { EVENT_MISSING } = await import('../components/views/events/EventPage');
type Handle = Parameters<typeof EventsHarness>[0]['handle'];
type Detail = ReturnType<typeof evDetail>;

let detailA: Detail;
const detailReads = (id = EV_A) => h.reads.filter((r) => r === `event_detail&id=${id}`);

function mount(id = EV_A) {
    const handle: Handle = { current: null };
    render(<EventsHarness handle={handle} start={(n) => n.viewEvent(id)} />);
    return handle;
}
const tile = (testId: string) => screen.getByTestId(testId).textContent;

beforeEach(() => {
    h.perms = new Set(['operations:view']);
    h.reads = [];
    h.fail = new Map();
    h.rpc.mockReset();
    h.toast.mockReset();
    h.confirm.mockReset();
    detailA = evDetail();
    h.answer = (s) => {
        if (s.startsWith(`event_detail&id=${EV_A}`)) return s.includes('&after=') ? { ...detailA, goingIds: [9], goingNext: null } : detailA;
        if (s.startsWith(`event_detail&id=${EV_B}`)) return evDetail({}, { id: EV_B, title: 'Wolf Pack race' });
        if (s.startsWith('events&')) return evList([]);
        return null;
    };
});
afterEach(cleanup);

describe('Event page: the tiles and the names', () => {
    it('draws the exact counts, No reply as not counted, and the names going as chips', async () => {
        mount();
        await screen.findByTestId('event-tiles');
        expect(tile('event-going')).toBe('Going3');
        expect(tile('event-maybe')).toBe('Maybe1');
        expect(tile('event-noreply')).toBe('No replyNot counted');
        const names = within(screen.getByTestId('event-going-names'));
        expect(names.getByText('Rhea Voss')).toBeTruthy();
        expect(names.getByText('Kael Dorn')).toBeTruthy();
    });

    it('a count the server could not take reads Unavailable, never 0', async () => {
        detailA = evDetail({ going: null, maybe: null });
        mount();
        await screen.findByTestId('event-tiles');
        expect(tile('event-going')).toBe('GoingUnavailable');
        expect(tile('event-maybe')).toBe('MaybeUnavailable');
        expect(screen.getByTestId('event-tiles').textContent).not.toMatch(/0/);
    });

    it('names that could not be read say so with Try again, never "Nobody yet."; none going says so', async () => {
        detailA = evDetail({ goingIds: null });
        mount();
        const unavailable = await screen.findByTestId('event-names-unavailable');
        expect(unavailable.textContent).toContain("Couldn't read the names going.");
        expect(screen.queryByTestId('event-names-none')).toBeNull();
        detailA = evDetail({ goingIds: [] });
        fireEvent.click(within(unavailable).getByRole('button', { name: 'Try again' }));
        expect((await screen.findByTestId('event-names-none')).textContent).toBe('Nobody yet.');
    });

    it('the names going page on the kit Pager: Next reads the page after the last id, Previous steps back with no read', async () => {
        detailA = evDetail({ goingNext: 8 });
        mount();
        const names = await screen.findByTestId('event-going-names');
        expect(within(names).queryByText('Show more')).toBeNull();
        const pager = within(names).getByRole('navigation', { name: 'Pages of names going' });
        expect(within(names).getAllByRole('listitem')).toHaveLength(2);
        fireEvent.click(within(pager).getByRole('button', { name: 'Next' }));
        await waitFor(() => expect(h.reads).toContain(`event_detail&id=${EV_A}&after=8`));
        await waitFor(() => expect(pager).toHaveTextContent('Page 2'));
        // One page at a time: the second page's one name, never appended to the first.
        expect(within(names).getAllByRole('listitem')).toHaveLength(1);
        // The last page: Next is hidden, never greyed.
        expect(pager.querySelector('[data-move="fwd"]')).toHaveAttribute('aria-hidden', 'true');
        // The new page takes the focus at its heading, never left on the Pager at the foot of names not yet read.
        await waitFor(() => expect(document.activeElement).toBe(within(names).getByRole('heading', { name: 'Who is going' })), { timeout: timeBudget(3_000) });
        const reads = h.reads.length;
        fireEvent.click(within(pager).getByRole('button', { name: 'Previous' }));
        await waitFor(() => expect(pager).toHaveTextContent('Page 1'));
        expect(within(names).getAllByRole('listitem')).toHaveLength(2);
        expect(h.reads).toHaveLength(reads);
    });

    it('a later page of names that could not be read says so, and Try again asks for the same page', async () => {
        detailA = evDetail({ goingNext: 8 });
        h.fail.set(`event_detail&id=${EV_A}&after=8`, 500);
        mount();
        const names = await screen.findByTestId('event-going-names');
        fireEvent.click(within(within(names).getByRole('navigation', { name: 'Pages of names going' })).getByRole('button', { name: 'Next' }));
        const unread = await screen.findByTestId('event-names-more-unavailable');
        expect(within(names).queryByRole('navigation', { name: 'Pages of names going' })).toBeNull();
        h.fail.clear();
        fireEvent.click(within(unread).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(within(names).getByRole('navigation', { name: 'Pages of names going' })).toHaveTextContent('Page 2'));
        expect(h.reads.filter((r) => r === `event_detail&id=${EV_A}&after=8`)).toHaveLength(2);
    });
});

describe('Event page: answering', () => {
    it('each word sends itself, the pressed one is the viewer\'s answer, and the page reads again after', async () => {
        detailA = evDetail({}, { myAnswer: 'cant' });
        h.rpc.mockResolvedValue({ eventId: EV_A, myAnswer: null });
        mount();
        const group = await screen.findByTestId('event-answers');
        expect(within(group).getAllByRole('button').map((b) => [b.textContent, b.getAttribute('aria-pressed')]))
            .toEqual([['Going', 'false'], ['Maybe', 'false'], ["Can't", 'true']]);
        await waitFor(() => expect(detailReads()).toHaveLength(1));
        await act(async () => { fireEvent.click(screen.getByTestId('event-answer-cant')); });
        expect(h.rpc).toHaveBeenCalledWith('event:answer', { eventId: EV_A, answer: 'cant' });
        await waitFor(() => expect(detailReads()).toHaveLength(2));
        await act(async () => { fireEvent.click(screen.getByTestId('event-answer-going')); });
        expect(h.rpc).toHaveBeenLastCalledWith('event:answer', { eventId: EV_A, answer: 'going' });
    });

    it('every answer target is 44 px on a phone', async () => {
        mount();
        const group = await screen.findByTestId('event-answers');
        for (const b of within(group).getAllByRole('button')) expect(b.className).toMatch(/(^|\s)min-h-11(\s|$)/);
    });

    it('no answer buttons once answers close; the viewer\'s own answer is said', async () => {
        detailA = evDetail({ answersOpen: false }, { myAnswer: 'maybe' });
        mount();
        expect((await screen.findByTestId('event-answers-closed')).textContent).toBe('Answers are closed. You said Maybe.');
        expect(screen.queryByTestId('event-answers')).toBeNull();
    });

    it('a word lights the moment it is pressed, before the server answers; the one read after lands once the write settles', async () => {
        let land: (v: unknown) => void = () => undefined;
        h.rpc.mockImplementation(() => new Promise((r) => { land = r; }));
        mount();
        const going = await screen.findByTestId('event-answer-going');
        await waitFor(() => expect(detailReads()).toHaveLength(1));
        act(() => { fireEvent.click(going); });
        expect(going.getAttribute('aria-pressed')).toBe('true');
        await act(async () => { await Promise.resolve(); });
        expect(h.rpc).toHaveBeenCalledWith('event:answer', { eventId: EV_A, answer: 'going' });
        expect(detailReads()).toHaveLength(1);
        // The same word again, pressed while the first is out, waits for it and goes dark at once (the server's take-back).
        act(() => { fireEvent.click(going); });
        expect(going.getAttribute('aria-pressed')).toBe('false');
        expect(h.rpc).toHaveBeenCalledTimes(1);
        detailA = evDetail({}, { myAnswer: null });
        await act(async () => { land({ eventId: EV_A, myAnswer: 'going' }); });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(2));
        expect(detailReads()).toHaveLength(1);
        await act(async () => { land({ eventId: EV_A, myAnswer: null }); });
        await waitFor(() => expect(detailReads()).toHaveLength(2));
        expect(screen.getByTestId('event-answer-going').getAttribute('aria-pressed')).toBe('false');
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('a refused answer goes back and says the server\'s words under the three, never a toast', async () => {
        h.rpc.mockRejectedValue(new Error('Answers have closed.'));
        mount();
        const going = await screen.findByTestId('event-answer-going');
        await act(async () => { fireEvent.click(going); });
        expect(screen.getByTestId('event-answer-going').getAttribute('aria-pressed')).toBe('false');
        expect(screen.getByTestId('event-answer-refused').textContent).toBe('Answers have closed.');
        expect(screen.getByRole('alert').textContent).toBe('Answers have closed.');
        expect(h.toast).not.toHaveBeenCalled();
    });
});

describe('Event page: Change and Cancel, hidden never greyed', () => {
    it('no More where the server says the viewer may not change it', async () => {
        mount();
        await screen.findByTestId('event-tiles');
        expect(screen.queryByTestId('event-more')).toBeNull();
    });

    it('More offers Change and Cancel to whoever may; Cancel asks first, then cancels and reads again', async () => {
        detailA = evDetail({ mayChange: true });
        h.confirm.mockResolvedValue(true);
        h.rpc.mockResolvedValue({ eventId: EV_A, cancelledAt: '2026-11-16T10:00:00Z' });
        mount();
        fireEvent.click(await screen.findByTestId('event-more'));
        expect(screen.getByTestId('event-change')).toBeTruthy();
        await act(async () => { fireEvent.click(screen.getByTestId('event-cancel')); });
        expect(h.confirm).toHaveBeenCalled();
        expect(h.rpc).toHaveBeenCalledWith('event:cancel', { eventId: EV_A });
        await waitFor(() => expect(detailReads()).toHaveLength(2));
    });

    it('never on a cancelled event, whatever mayChange says, and a cancelled event makes no calendar file', async () => {
        detailA = evDetail({ mayChange: true, answersOpen: true }, { cancelledAt: '2026-11-16T10:00:00Z' });
        mount();
        expect(await screen.findByTestId('event-cancelled')).toBeTruthy();
        expect(screen.queryByTestId('event-more')).toBeNull();
        expect(screen.queryByTestId('event-calendar')).toBeNull();
        expect(screen.queryByTestId('event-answers')).toBeNull();
    });

    it('Change sends only what moved (an unchanged start is never sent), and a signal mid-edit keeps the typing', async () => {
        detailA = evDetail({ mayChange: true });
        h.rpc.mockResolvedValue(detailA.event);
        mount();
        fireEvent.click(await screen.findByTestId('event-more'));
        fireEvent.click(screen.getByTestId('event-change'));
        fireEvent.change(within(screen.getByTestId('event-change-form')).getByTestId('event-place'), { target: { value: 'Lorville' } });
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:event-refresh')); });
        await waitFor(() => expect(detailReads()).toHaveLength(2));
        expect((within(screen.getByTestId('event-change-form')).getByTestId('event-place') as HTMLInputElement).value).toBe('Lorville');
        await act(async () => { fireEvent.click(screen.getByTestId('event-change-save')); });
        expect(h.rpc).toHaveBeenCalledWith('event:update', { eventId: EV_A, placeLabel: 'Lorville' });
    });
});

describe('Event page: Add to calendar', () => {
    it('gives a file named for the event, with its title, start and place and nobody\'s name', async () => {
        const blobs: Blob[] = [];
        const create = vi.fn((b: Blob) => { blobs.push(b); return 'blob:x'; });
        Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() });
        const clicks: string[] = [];
        const spy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicks.push(this.download); });
        mount();
        fireEvent.click(await screen.findByTestId('event-calendar'));
        expect(clicks).toEqual(['friday-pub-night.ics']);
        const text = await blobs[0].text();
        expect(text).toContain('SUMMARY:Friday pub night');
        expect(text).toContain('DTSTART:20261120T190000Z');
        expect(text).toContain('LOCATION:Area18\\, ArcCorp');
        expect(text).not.toContain('DTEND');
        expect(text).not.toMatch(/Rhea|Kael/);
        spy.mockRestore();
    });
});

describe('Event page: the read and the route', () => {
    it('the ONE 404 says so in words; a failed read says so with Try again', async () => {
        h.fail.set('event_detail&', 404);
        mount();
        expect((await screen.findByTestId('event-missing')).textContent).toBe(EVENT_MISSING);
        cleanup();
        h.fail.set('event_detail&', 500);
        mount();
        const failed = await screen.findByTestId('event-unavailable');
        expect(failed.textContent).toContain("Couldn't read the event.");
        h.fail.clear();
        fireEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
        expect(await screen.findByTestId('event-tiles')).toBeTruthy();
    });

    it('another event is another page (its own read), and the crumb goes back to the Events tab', async () => {
        const nav = mount();
        await screen.findByTestId('event-tiles');
        act(() => nav.current!.viewEvent(EV_B));
        await waitFor(() => expect(detailReads(EV_B)).toHaveLength(1));
        expect(await screen.findByRole('heading', { name: 'Wolf Pack race' })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Events' }));
        await waitFor(() => expect(nav.current!.view()).toBe('operations'));
        expect(await screen.findByTestId('events-tab')).toBeTruthy();
    });
});

describe('The page holds its event drawn for a report picture (lib/support/drawnRelation.ts)', () => {
    it('held as its reader only while the read is on screen: not loading, not a miss; leaving releases it', async () => {
        const { drawnRelationOf } = await import('../lib/support/drawnRelation');
        h.fail.set('event_detail&', 404);
        mount();
        await screen.findByTestId('event-missing');
        expect(drawnRelationOf('event', EV_A)).toBeNull();
        cleanup();
        h.fail.clear();
        mount();
        expect(drawnRelationOf('event', EV_A)).toBeNull();
        await screen.findByTestId('event-tiles');
        // The hold is taken in an effect, one step after the tiles draw.
        await waitFor(() => expect(drawnRelationOf('event', EV_A)).toEqual({ tie: 'reader', reads: [] }), { timeout: timeBudget(3_000) });
        cleanup();
        expect(drawnRelationOf('event', EV_A)).toBeNull();
    });
});
