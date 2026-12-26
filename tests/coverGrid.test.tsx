import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import React from 'react';
import type { DutyCover, DutyCoverSlot, User } from '../types';

// =============================================================================
// Personnel's Cover tab (Personnel 2e; Duty and Dispatch 10a "The week's cover")
// =============================================================================
// The REAL CoverTab over a `duty_cover` read, the REAL coverModel and address scheme, and the REAL MembersProvider's
// cover fetcher (over a fake API). What is pinned, all by rendering or by running:
//   - the gap is the loudest thing on the grid, and the head counts the gaps in the risk tone;
//   - Take is offered on a gap only (and claims that slot); a running slot whose holder is not on duty reads Nobody yet
//     and is offered from 15 minutes in, never before;
//   - the viewer's own slot reads You, and Drop is one tap (no confirm, no reason); an ended one offers nothing;
//   - a day with no watch is Not run; the zone is named in the grid's head; the weeks page by the kit Pager;
//   - a failed or incomplete read says Unavailable in words, never "no gaps";
//   - the address (?view=roster&tab=cover&week=<UTC day>) round-trips, the gap notice's link included, in every zone;
//   - the cover is read only while watched, and re-read on a cover signal only while watched.

const h = vi.hoisted(() => ({
    rpc: vi.fn(async (_action: string, _payload?: unknown) => ({})),
    getDutyCover: vi.fn(async (_week: string | null, _tz: string): Promise<unknown> => ({ mode: 'off' })),
}));

vi.mock('../contexts/DataCoreContext', () => ({
    DUTY_COVER_RELAY_EVENT: 'app:realtime:duty-cover',
    REALTIME_RECONNECTED_EVENT: 'app:realtime:reconnected',
    useDataCore: () => ({ rpcAction: h.rpc, registerSliceSetter: () => () => {}, touchMember: () => {} }),
}));
vi.mock('../services/apiService', () => ({ default: { getDutyCover: h.getDutyCover } }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewMemberProfile: vi.fn() }) }));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }),
}));

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;
const CoverTab = (await import('../components/views/personnel/duty/CoverTab')).default;
const model = await import('../components/views/personnel/duty/coverModel');
const { MembersProvider, useMembers } = await import('../contexts/MembersContext');
const { formatAddress, parseAddress } = await import('../lib/addressable');
const { coverLink } = await import('../lib/db/dutyWatches');
const { MemberChipRosterContext } = await import('../components/shared/ui/surface/memberChipRoster');

// The week of Monday 19 October 2026, in UTC. "Now" is Wednesday 19:10, ten minutes into Wednesday's watch.
const at = (iso: string) => Date.parse(iso);
const NOW = at('2026-10-21T19:10:00Z');
const slot = (over: Partial<DutyCoverSlot> & Pick<DutyCoverSlot, 'id' | 'startsAt' | 'endsAt'>): DutyCoverSlot => ({
    capability: 'Medical', holder: null, mine: false, gap: false, takeAt: null, ...over,
});
const SLOTS: DutyCoverSlot[] = [
    slot({ id: 'mon', startsAt: '2026-10-19T19:00:00Z', endsAt: '2026-10-19T23:00:00Z', holder: { id: 1 } }),
    slot({ id: 'tue', startsAt: '2026-10-20T19:00:00Z', endsAt: '2026-10-20T23:00:00Z', holder: { id: 99 }, mine: true }),
    // Running, its holder not on duty: a gap the server offers from 19:15.
    slot({ id: 'wed', startsAt: '2026-10-21T19:00:00Z', endsAt: '2026-10-21T23:00:00Z', holder: { id: 2 }, gap: true, takeAt: '2026-10-21T19:15:00Z' }),
    // Open: nobody holds it; offered at once.
    slot({ id: 'thu', startsAt: '2026-10-22T19:00:00Z', endsAt: '2026-10-22T23:00:00Z', gap: true, takeAt: '2026-10-21T19:09:00Z' }),
    slot({ id: 'fri', startsAt: '2026-10-23T19:00:00Z', endsAt: '2026-10-23T23:00:00Z', holder: { id: 99 }, mine: true }),
    slot({ id: 'sun', capability: 'Salvage', startsAt: '2026-10-25T20:00:00Z', endsAt: '2026-10-26T00:00:00Z', holder: { id: 3 } }),
];
const coverOf = (slots: DutyCoverSlot[] = SLOTS, gaps: number | null = 2, timeZone = 'UTC'): DutyCover => ({
    mode: 'watches', timeZone, week: 0, startsAt: '2026-10-19T00:00:00Z', endsAt: '2026-10-26T00:00:00Z', slots,
    meta: { returned: slots.length, cap: 400, saturated: false, ordering: 'starts_at' } as never, gaps,
});

const props = (over: Partial<React.ComponentProps<typeof CoverTab>> = {}) => ({
    offset: 0, zone: 'UTC', now: NOW, prefs: { timezone: 'UTC', dateFormat: 'iso_24h' },
    read: { week: null, zone: 'UTC', state: 'ready' as const, cover: coverOf() },
    canClaim: true, onTake: vi.fn(), onDrop: vi.fn(), onWeek: vi.fn(), onRetry: vi.fn(),
    ...over,
});

const cellsOf = (line: string) => {
    const row = screen.getAllByRole('row').find((r) => within(r).queryByRole('rowheader')?.textContent?.startsWith(line));
    if (!row) throw new Error(`no line ${line}`);
    return within(row).getAllByRole('cell');
};

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});
beforeEach(() => {
    vi.clearAllMocks();
});

describe('the gaps are the point: the loudest thing on the week', () => {
    it('Nobody yet is drawn in the risk tone and dashed, and the head counts the gaps in the risk tone', () => {
        render(<CoverTab {...props()} />);
        const med = cellsOf('Medical');
        expect(med.map((c) => c.getAttribute('data-cover-cell'))).toEqual(['covered', 'covered', 'gap', 'gap', 'covered', 'not-run', 'not-run']);
        for (const gap of med.filter((c) => c.getAttribute('data-cover-cell') === 'gap')) {
            expect(gap).toHaveTextContent('Nobody yet');
            expect(gap.querySelector('.border-dashed.border-risk\\/45')).not.toBeNull();
        }
        for (const covered of med.filter((c) => c.getAttribute('data-cover-cell') === 'covered')) expect(covered.querySelector('.border-risk\\/45')).toBeNull();
        const head = screen.getByTestId('cover-gaps');
        expect(head).toHaveTextContent('2 gaps');
        expect(head).toHaveClass('text-risk');
    });
});

// No per-member attendance figure: the cover names gaps, it never tallies people. The screen half: one member holding
// four of the week's watches is four chips, each in its own cell with no count, share or percentage beside it, and no
// holder's name is drawn anywhere outside a cell.
describe('no per-member attendance figure on the Cover', () => {
    it('a member holding four watches is four chips, each alone in its cell; no count, share or percentage anywhere', () => {
        const PEOPLE = [{ id: 1, name: 'Ann Kraus' }, { id: 2, name: 'Bob Osei' }, { id: 3, name: 'Cid Vance' }];
        const held: DutyCoverSlot[] = [
            slot({ id: 'h-mon', startsAt: '2026-10-19T19:00:00Z', endsAt: '2026-10-19T23:00:00Z', holder: { id: 1 } }),
            slot({ id: 'h-tue', startsAt: '2026-10-20T19:00:00Z', endsAt: '2026-10-20T23:00:00Z', holder: { id: 1 } }),
            slot({ id: 'h-wed', startsAt: '2026-10-21T19:00:00Z', endsAt: '2026-10-21T23:00:00Z', holder: { id: 2 } }),
            slot({ id: 'h-thu', startsAt: '2026-10-22T19:00:00Z', endsAt: '2026-10-22T23:00:00Z', holder: { id: 1 } }),
            slot({ id: 'h-fri', startsAt: '2026-10-23T19:00:00Z', endsAt: '2026-10-23T23:00:00Z', holder: { id: 99 }, mine: true }),
            slot({ id: 'h-sat', startsAt: '2026-10-24T19:00:00Z', endsAt: '2026-10-24T23:00:00Z', holder: { id: 1 } }),
            slot({ id: 'h-sun', capability: 'Salvage', startsAt: '2026-10-25T20:00:00Z', endsAt: '2026-10-26T00:00:00Z', holder: { id: 3 } }),
        ];
        const byId = new Map(PEOPLE.map((p) => [p.id, { ...p, avatarUrl: '', role: 'Member', permissions: [] } as unknown as User] as const));
        const { container } = render(
            <MemberChipRosterContext value={{ byId, shiftFor: () => null, shiftsVisible: false, clientRoleId: 9, prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }}>
                <CoverTab {...props({ read: { week: null, zone: 'UTC', state: 'ready', cover: coverOf(held, 0) } })} />
            </MemberChipRosterContext>,
        );
        expect(container.textContent).not.toMatch(/%|per ?cent/i);
        for (const cell of screen.getAllByRole('cell')) expect(cell.textContent, cell.textContent ?? '').not.toMatch(/\d/);
        expect(screen.getAllByText('Ann Kraus')).toHaveLength(4);
        for (const p of PEOPLE) {
            for (const el of screen.getAllByText(p.name)) expect(el.closest('td, [role="cell"]'), `${p.name} outside a cell`).not.toBeNull();
        }
    });
});

describe('Take: on a gap only, and the running no-show from 15 minutes in', () => {
    it('Take is offered on the open gap and claims that slot; no covered, own or empty cell offers it', () => {
        const p = props();
        render(<CoverTab {...p} />);
        const takes = screen.getAllByRole('button', { name: /^Take / });
        // The open Thursday gap and the grid's soonest "Take Thursday"; Wednesday is not yet 15 minutes in.
        expect(takes.map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Take Thursday, Medical 19:00 to 23:00', 'Take Thursday']);
        fireEvent.click(takes[0]);
        expect(p.onTake).toHaveBeenCalledWith(expect.objectContaining({ id: 'thu' }), 3);
        const med = cellsOf('Medical');
        for (const i of [0, 1, 4, 5, 6]) expect(within(med[i]).queryByRole('button', { name: /^Take/ })).toBeNull();
    });

    it('a running slot whose holder is not on duty reads Nobody yet, and Take comes only 15 minutes in', () => {
        const p = props();
        const { rerender } = render(<CoverTab {...p} />);
        const wed = () => cellsOf('Medical')[2];
        expect(wed()).toHaveAttribute('data-cover-cell', 'gap');
        expect(wed()).toHaveTextContent('Nobody yet');
        expect(within(wed()).queryByRole('button')).toBeNull();
        rerender(<CoverTab {...p} now={at('2026-10-21T19:16:00Z')} />);
        const take = within(wed()).getByRole('button', { name: 'Take Wednesday, Medical 19:00 to 23:00' });
        fireEvent.click(take);
        expect(p.onTake).toHaveBeenCalledWith(expect.objectContaining({ id: 'wed' }), 2);
        // The soonest gap is now Wednesday's.
        expect(screen.getByRole('button', { name: 'Take Wednesday' })).toBeInTheDocument();
    });

    it('a viewer who may not claim (the keeper without user:toggle_duty) is offered no Take and no Drop', () => {
        render(<CoverTab {...props({ canClaim: false, now: at('2026-10-21T19:16:00Z') })} />);
        expect(screen.queryByRole('button', { name: /^(Take|Drop)/ })).toBeNull();
        expect(cellsOf('Medical')[3]).toHaveTextContent('Nobody yet');
    });
});

describe('You, and Not run', () => {
    it('the viewer’s own slot reads You; Drop is one tap with no reason asked, and an ended one offers nothing', () => {
        const p = props();
        render(<CoverTab {...p} />);
        const med = cellsOf('Medical');
        expect(med[4]).toHaveAttribute('data-you', 'true');
        expect(med[4]).toHaveTextContent('You');
        fireEvent.click(within(med[4]).getByRole('button', { name: 'Drop Friday, Medical 19:00 to 23:00' }));
        expect(p.onDrop).toHaveBeenCalledTimes(1);
        expect(p.onDrop).toHaveBeenCalledWith(expect.objectContaining({ id: 'fri' }), 4);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.queryByRole('textbox')).toBeNull();
        // Tuesday has ended: You, nothing to drop.
        expect(med[1]).toHaveTextContent('You');
        expect(within(med[1]).queryByRole('button')).toBeNull();
    });

    it('a day with no watch on a line is Not run, said to a screen reader', () => {
        render(<CoverTab {...props()} />);
        const sal = cellsOf('Salvage');
        expect(sal.slice(0, 6).every((c) => c.getAttribute('data-cover-cell') === 'not-run')).toBe(true);
        expect(sal[0]).toHaveTextContent('Not run');
        expect(sal[6]).toHaveAttribute('data-cover-cell', 'covered');
    });
});

describe('the zone, the week and its pages', () => {
    it('names the viewer’s zone in the grid’s head and the week in the card’s', () => {
        render(<CoverTab {...props({ zone: 'Europe/London', read: { week: null, zone: 'Europe/London', state: 'ready', cover: coverOf(SLOTS, 2, 'Europe/London') } })} />);
        expect(screen.getAllByRole('columnheader')[0]).toHaveTextContent('Europe/London');
        expect(screen.getByRole('heading', { name: 'This week’s cover' })).toBeInTheDocument();
    });

    it('pages by the kit Pager in week words, four weeks back and four ahead', () => {
        const p = props();
        const { rerender } = render(<CoverTab {...p} />);
        const pager = () => screen.getByRole('navigation', { name: 'Cover weeks' });
        // A week is not a page. Where it is in week words, and the moves name the week.
        expect(pager().querySelector('[aria-live]')?.textContent).toBe('This week');
        expect(pager().textContent).not.toMatch(/Page|\bof 9\b/);
        fireEvent.click(within(pager()).getByRole('button', { name: 'Next week' }));
        expect(p.onWeek).toHaveBeenCalledWith(1);
        fireEvent.click(within(pager()).getByRole('button', { name: 'Previous week' }));
        expect(p.onWeek).toHaveBeenCalledWith(-1);
        rerender(<CoverTab {...p} offset={2} />);
        expect(pager().querySelector('[aria-live]')?.textContent).toBe('2 weeks ahead');
        rerender(<CoverTab {...p} offset={-1} />);
        expect(pager().querySelector('[aria-live]')?.textContent).toBe('1 week back');
        rerender(<CoverTab {...p} offset={4} />);
        expect(screen.getByRole('heading', { name: /^Week of / })).toBeInTheDocument();
        expect(within(pager()).getByText('Next week').closest('button')).toHaveAttribute('aria-hidden', 'true');
    });
});

describe('Unavailable, never "no gaps"', () => {
    it.each([
        ['a failed read', { week: null, zone: 'UTC', state: 'failed' as const, cover: null }],
        ['the server could not read it', { week: null, zone: 'UTC', state: 'ready' as const, cover: { mode: 'watches', unavailable: true } as DutyCover }],
    ])('%s says Unavailable in words and draws no cell and no count', (_name, read) => {
        render(<CoverTab {...props({ read })} />);
        expect(screen.getByRole('status')).toHaveTextContent('Unavailable');
        expect(screen.getByRole('status')).toHaveTextContent('The cover couldn’t be read.');
        expect(document.querySelector('[data-cover-cell]')).toBeNull();
        expect(screen.queryByTestId('cover-gaps')).toBeNull();
        expect(document.body.textContent).not.toMatch(/no gaps|0 gaps|Nobody yet/i);
        expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    });

    it('an incomplete read (a saturated meta, or no gap count) is Unavailable on the wire, never a partial week', () => {
        const raw = { ...coverOf(), meta: { returned: 400, cap: 400, saturated: true } };
        expect(model.asCover(raw)).toEqual({ mode: 'watches', unavailable: true });
        expect(model.asCover({ ...coverOf(), gaps: null })).toEqual({ mode: 'watches', unavailable: true });
        expect(model.asCover({ ...coverOf(), slots: [{ id: 'x' }] })).toBeNull();
        expect(model.asCover(coverOf())).toEqual(coverOf());
    });
});

describe('the address: ?view=roster&tab=cover&week=<UTC day>', () => {
    it('round-trips the tab and the week; the Roster is the bare view; a day that is not one is dropped', () => {
        const href = formatAddress('/', { view: 'roster', rosterTab: 'cover', rosterWeek: '2026-10-29' });
        expect(href).toBe('/?view=roster&tab=cover&week=2026-10-29');
        expect(parseAddress(href.slice(1))).toEqual({ view: 'roster', rosterTab: 'cover', rosterWeek: '2026-10-29' });
        expect(parseAddress('?view=roster&tab=rota&week=2026-11-05')).toEqual({ view: 'roster', rosterTab: 'rota', rosterWeek: '2026-11-05' });
        expect(formatAddress('/', { view: 'roster', rosterTab: 'roster', rosterWeek: '2026-10-29' })).toBe('/?view=roster');
        expect(parseAddress('?view=roster&tab=cover&week=2026-02-30')).toEqual({ view: 'roster', rosterTab: 'cover' });
        expect(parseAddress('?view=roster&tab=nope&week=2026-10-29')).toEqual({ view: 'roster' });
    });

    it('the gap notice’s link opens the Cover on its week (by the slot’s start, tests/coverLinkWeek.test.ts)', () => {
        const parsed = parseAddress(coverLink('2026-10-29T19:00:00Z'));
        expect(parsed).toEqual({ view: 'roster', rosterTab: 'cover', rosterWeek: '2026-10-29T1900Z' });
        expect(model.coverOffsetOf(parsed.rosterWeek, 'UTC', NOW)).toBe(1);
    });

    it.each(['UTC', 'Europe/London', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'America/Los_Angeles'])('the week this screen writes names the same week back in %s', (zone) => {
        for (const offset of [-4, -1, 1, 3, 4]) {
            const day = model.weekAddressOf(offset, zone, NOW);
            expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
            expect(model.coverOffsetOf(day, zone, NOW)).toBe(offset);
        }
        expect(model.weekAddressOf(0, zone, NOW)).toBeNull();
    });
});

describe('the cover fetcher (MembersContext): read only while watched', () => {
    let members: ReturnType<typeof useMembers> | null = null;
    const Probe = () => { members = useMembers(); return null; };

    it('reads the week on watch and on each cover signal, and nothing once unwatched', async () => {
        h.getDutyCover.mockResolvedValue(coverOf());
        render(<MembersProvider><Probe /></MembersProvider>);
        expect(h.getDutyCover).not.toHaveBeenCalled();
        let unwatch: () => void = () => {};
        await act(async () => { unwatch = (members as NonNullable<typeof members>).watchCover('2026-10-29', 'Europe/London'); });
        expect(h.getDutyCover).toHaveBeenCalledTimes(1);
        expect(h.getDutyCover).toHaveBeenLastCalledWith('2026-10-29', 'Europe/London');
        expect(members!.cover).toMatchObject({ week: '2026-10-29', zone: 'Europe/London', state: 'ready' });
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:duty-cover')); });
        expect(h.getDutyCover).toHaveBeenCalledTimes(2);
        act(() => unwatch());
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:duty-cover')); });
        expect(h.getDutyCover).toHaveBeenCalledTimes(2);
    });

    it('a failed read lands as failed, with no cover kept', async () => {
        h.getDutyCover.mockRejectedValue(new Error('500'));
        render(<MembersProvider><Probe /></MembersProvider>);
        await act(async () => { members!.watchCover(null, 'UTC'); });
        expect(members!.cover).toEqual({ week: null, zone: 'UTC', state: 'failed', cover: null });
    });
});
