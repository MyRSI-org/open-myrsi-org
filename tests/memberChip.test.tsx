import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react';
import React from 'react';
import type { DutyShiftWire, MemberChipData, User } from '../types';

// =============================================================================
// The member chip
// =============================================================================
// The REAL chip, rendered inside the roster MembersProvider publishes (the chip's own context) and
// the shell's chip links, with the two things the shell asks the app for stubbed: the view gate
// and the navigation. Pinned.
//   - three densities at 18 / 26 / 40 px, initials on the well when there is no picture;
//   - a link ONLY when the viewer can open 'member-record' AND the id is a member on the roster
//     it holds; otherwise text. It never resolves an unknown id — nothing is fetched, ever;
//   - the click navigates through viewMemberProfile with the ROSTER's user; a modified click is
//     the browser's (a new tab on the address);
//   - the duty pip: Available / Tasked / Lapsed (hatched), none for Off and none when the board is
//     not a reading this viewer may draw from (mode off, unknown, withheld);
//   - the peek: on hover (a pointer that can hover only) after a delay, on KEYBOARD focus at
//     once, dismissed by Escape and by leaving; a touch pointer never opens it;
//   - it renders only chip fields: a fixture carrying reputation, a rating, VIP, clearance,
//     conduct, the tier, a timezone, a Discord id and notes shows none of them anywhere;
//   - a withheld person is hatched with the reason, and names nobody.

const h = vi.hoisted(() => ({
    canOpen: true,
    askedViews: [] as string[],
    viewMemberProfile: vi.fn(),
}));

vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }),
}));
vi.mock('../lib/viewGates', () => ({
    canOpenView: (view: string) => { h.askedViews.push(view); return h.canOpen; },
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ viewMemberProfile: h.viewMemberProfile }),
}));

const { default: MemberChip, MemberAvatar } = await import('../components/shared/ui/surface/MemberChip');
const { MemberChipRosterContext, EMPTY_MEMBER_CHIP_ROSTER } = await import('../components/shared/ui/surface/memberChipRoster');
const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
type Roster = typeof EMPTY_MEMBER_CHIP_ROSTER;

const NOW = Date.parse('2026-09-26T12:00:00Z');
const LIVE_END = new Date(NOW + 2 * 3600_000).toISOString();

const shift = (over: Partial<DutyShiftWire> & Pick<DutyShiftWire, 'userId' | 'state'>): DutyShiftWire => ({
    id: `s${over.userId}`, capability: null,
    startedAt: new Date(NOW - 3600_000).toISOString(), endsAt: LIVE_END, toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null,
    ...over,
});

/** A roster row carrying every field the chip must NOT show. */
const ann = {
    id: 1, name: 'Ann Vale', avatarUrl: 'https://cdn.example/ann.png', rsiHandle: 'annv', callsign: 'Kestrel',
    rank: { id: 3, name: 'Ensign', iconUrl: 'https://cdn.example/ensign.png', sortOrder: 3 },
    unit: { id: 7, name: 'Alpha Wing' },
    position: { id: 2, name: 'Pilot' },
    tenureStartDate: '2021-07-14T00:00:00Z', createdAt: '2021-07-14T00:00:00Z',
    role: 'Admin', roleId: 4, permissions: ['admin:access'],
    reputation: 987654, averageRating: 4.73, isVip: true, isAffiliate: true,
    clearanceLevel: { id: 9, level: 5, name: 'COSMIC TOP' },
    conductRecord: [{ id: 1, type: 'Warning', reason: 'CONDUCT-REASON-XYZ' }],
    timezone: 'Europe/London', dateFormat: 'iso_24h', discordId: 'DISCORD-998877',
    adminNotes: 'ADMIN-NOTE-SECRET', personnelNotes: 'PERSONNEL-NOTE-SECRET',
} as unknown as User;

const bob = { id: 2, name: 'Bob Reyes', avatarUrl: '', rsiHandle: 'bob', rank: null, unit: null, createdAt: '2026-09-01T00:00:00Z' } as unknown as User;

const roster = (over: Partial<Roster> = {}, shifts: DutyShiftWire[] = []): Roster => ({
    byId: new Map([[ann.id, ann], [bob.id, bob]]),
    shiftFor: (id: number) => shifts.find((s) => s.userId === id) ?? null,
    shiftsVisible: true,
    clientRoleId: 9,
    prefs: { timezone: 'UTC', dateFormat: 'iso_24h' },
    ...over,
});

const renderIn = (ui: React.ReactElement, r: Roster = roster()) =>
    render(<ChipLinksProvider><MemberChipRosterContext value={r}>{ui}</MemberChipRosterContext></ChipLinksProvider>);

const setHover = (fine: boolean) => {
    Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: (q: string) => ({ matches: fine && q.includes('pointer: fine'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }),
    });
};

beforeEach(() => {
    h.canOpen = true;
    h.askedViews = [];
    h.viewMemberProfile.mockReset();
    setHover(false);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

const avatarPx = (root: HTMLElement): string | null => {
    const wrap = root.querySelector('[data-member-chip] span[style]') as HTMLElement | null;
    return wrap?.style.width ?? null;
};

describe('densities', () => {
    it('inline is an 18px avatar and the name, with no meta, no callsign and no pip', () => {
        const { container } = renderIn(<MemberChip userId={1} density="inline" now={NOW} shift={shift({ userId: 1, state: 'available' })} />);
        expect(avatarPx(container)).toBe('18px');
        expect(screen.getByText('Ann Vale')).toBeInTheDocument();
        expect(screen.queryByText('Ensign · Alpha Wing')).toBeNull();
        expect(screen.queryByText('Kestrel')).toBeNull();
        expect(container.querySelector('[data-pip]')).toBeNull();
    });

    it('row is 26px with "rank · unit" under the name, the callsign, the rank\'s insignia and the pip', () => {
        const { container } = renderIn(<MemberChip userId={1} density="row" now={NOW} shift={shift({ userId: 1, state: 'available' })} />);
        expect(avatarPx(container)).toBe('26px');
        expect(screen.getByText('Ensign · Alpha Wing')).toBeInTheDocument();
        expect(screen.getByText('Kestrel')).toBeInTheDocument();
        expect(container.querySelector('[data-rank-insignia] img')?.getAttribute('src')).toBe('https://cdn.example/ensign.png');
        // Its 28px slot is pulled in to the 16px and gap a small image takes, so the name keeps its width.
        expect(container.querySelector('[data-rank-insignia]')).toHaveClass('-mx-2');
        expect(container.querySelector('[data-pip]')?.getAttribute('data-pip')).toBe('Available');
    });

    it('an insignia that will not load goes from the chip, and none is drawn inline', () => {
        const { container } = renderIn(<MemberChip userId={1} density="card" now={NOW} />);
        fireEvent.error(container.querySelector('[data-rank-insignia] img') as HTMLImageElement);
        expect(container.querySelector('[data-rank-insignia]')).toBeNull();
        expect(screen.getByText('Ann Vale')).toBeInTheDocument();
        cleanup();
        expect(renderIn(<MemberChip userId={1} density="inline" now={NOW} />).container.querySelector('[data-rank-insignia]')).toBeNull();
    });

    it('a card says a long name whole, on a second line if need be; a row keeps it to one', () => {
        const name = (c: HTMLElement) => c.querySelector('[data-chip-name]') as HTMLElement;
        const card = name(renderIn(<MemberChip userId={1} density="card" now={NOW} />).container);
        expect(card).not.toHaveClass('truncate');
        // The table a card hovers over may forbid wrapping.
        expect(card).toHaveClass('whitespace-normal', 'wrap-break-word');
        cleanup();
        expect(name(renderIn(<MemberChip userId={1} density="row" now={NOW} />).container)).toHaveClass('truncate');
    });

    it('card is 40px with "rank · unit · tenure" and the duty line in the registry\'s words', () => {
        const { container } = renderIn(
            <MemberChip userId={1} density="card" now={NOW} shift={shift({ userId: 1, state: 'available', capability: 'Escort' })} />,
        );
        expect(avatarPx(container)).toBe('40px');
        expect(screen.getByText('Ensign · Alpha Wing · 5y 2m')).toBeInTheDocument();
        expect(container.querySelector('[data-status="Available"]')).not.toBeNull();
        expect(screen.getByText('Escort · ends 14:00')).toBeInTheDocument();
    });

    it('the duty line is the role and the end time only: a channel an older shift still carries is never shown', () => {
        // Going on duty asks only for the role; the wire no longer has a channel, so a stale object that
        // still holds one must not reach the line.
        const stale = { ...shift({ userId: 1, state: 'available', capability: 'Escort' }), channel: 'TAC-1', location: 'Orison' } as DutyShiftWire;
        const a = renderIn(<MemberChip userId={1} density="card" now={NOW} shift={stale} />);
        expect(screen.getByText('Escort · ends 14:00')).toBeInTheDocument();
        expect(a.container).not.toHaveTextContent('TAC-1');
        expect(a.container).not.toHaveTextContent('Orison');
        a.unmount();
        const tasked = { ...shift({ userId: 1, state: 'tasked', capability: 'Escort' }), channel: 'TAC-1' } as DutyShiftWire;
        const b = renderIn(<MemberChip userId={1} density="card" now={NOW} shift={tasked} />);
        expect(within(b.container).getByText('Escort')).toBeInTheDocument();
        expect(b.container).not.toHaveTextContent('TAC-1');
    });

    it('a caller\'s meta replaces the second line, and null draws none', () => {
        const a = renderIn(<MemberChip userId={1} density="row" meta="Pilot" now={NOW} />);
        expect(within(a.container).getByText('Pilot')).toBeInTheDocument();
        expect(within(a.container).queryByText('Ensign · Alpha Wing')).toBeNull();
        a.unmount();
        const b = renderIn(<MemberChip userId={1} density="row" meta={null} now={NOW} />);
        expect(b.container.querySelector('.font-mono.text-mute')).toBeNull();
    });

    it('draws the initials on the well without a picture, and when the picture fails to load', () => {
        const { container } = renderIn(<MemberChip userId={2} density="row" now={NOW} />);
        expect(container.querySelector('img')).toBeNull();
        expect(screen.getByText('BR')).toBeInTheDocument();
        cleanup();
        const second = renderIn(<MemberChip userId={1} density="inline" now={NOW} />);
        const img = second.container.querySelector('img') as HTMLImageElement;
        fireEvent.error(img);
        expect(second.container.querySelector('img')).toBeNull();
        expect(screen.getByText('AV')).toBeInTheDocument();
    });

    it('renders a mark as a word, never a colour alone', () => {
        renderIn(<MemberChip userId={1} density="row" mark="Lead" now={NOW} />);
        expect(screen.getByText('Lead')).toBeInTheDocument();
    });
});

describe('a link only when the record can be opened AND the member is on the roster', () => {
    it('links a roster member to their record address, and navigates with the roster\'s user', () => {
        renderIn(<MemberChip userId={1} density="row" now={NOW} />);
        const link = screen.getByRole('link', { name: "Open Ann Vale's record" });
        expect(link).toHaveAttribute('href', '?view=member-record&member=1');
        expect(h.askedViews).toContain('member-record');
        const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
        link.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(true);
        expect(h.viewMemberProfile).toHaveBeenCalledTimes(1);
        expect(h.viewMemberProfile).toHaveBeenCalledWith(ann);
    });

    it('leaves a modified click to the browser (a new tab on the address)', () => {
        // jsdom cannot open a tab: stop its navigation AFTER the chip has decided (bubble, on document).
        const stop = (e: Event) => e.preventDefault();
        document.addEventListener('click', stop);
        renderIn(<MemberChip userId={1} density="inline" now={NOW} />);
        const seen: boolean[] = [];
        const spy = (e: Event) => { seen.push(e.defaultPrevented); };
        screen.getByRole('link').addEventListener('click', spy);
        fireEvent.click(screen.getByRole('link'), { ctrlKey: true });
        fireEvent.click(screen.getByRole('link'), { metaKey: true });
        fireEvent.click(screen.getByRole('link'), { shiftKey: true });
        fireEvent.click(screen.getByRole('link'), { button: 1 });
        document.removeEventListener('click', stop);
        expect(h.viewMemberProfile).not.toHaveBeenCalled();
        expect(seen).toEqual([false, false, false, false]);
    });

    it('is plain text when the viewer cannot open records', () => {
        h.canOpen = false;
        renderIn(<MemberChip userId={1} density="row" now={NOW} />);
        expect(screen.queryByRole('link')).toBeNull();
        expect(screen.getByText('Ann Vale')).toBeInTheDocument();
    });

    it('is plain text for somebody the roster does not carry (a Client, departed, another org), and names them from the embed only', () => {
        const guest: MemberChipData = { id: 404, name: 'Kite' };
        renderIn(<MemberChip person={guest} density="row" now={NOW} />);
        expect(screen.queryByRole('link')).toBeNull();
        expect(screen.getByText('Kite')).toBeInTheDocument();
    });

    it('draws a roster member from the roster, whatever a stale embed says; the embed stands in only for somebody unknown', () => {
        renderIn(<MemberChip person={{ id: 1, name: 'Ann Old-Name', callsign: 'OldSign' }} density="row" now={NOW} />);
        expect(screen.getByText('Ann Vale')).toBeInTheDocument();
        expect(screen.getByText('Kestrel')).toBeInTheDocument();
        expect(screen.queryByText('Ann Old-Name')).toBeNull();
    });

    it('is plain text with link="none" (a picker row whose click is the assignment)', () => {
        renderIn(<MemberChip userId={1} density="row" link="none" now={NOW} />);
        expect(screen.queryByRole('link')).toBeNull();
    });

    it('is plain text outside the provider: the empty roster knows nobody', () => {
        render(<MemberChip userId={1} person={{ id: 1, name: 'Ann Vale' }} density="row" now={NOW} />);
        expect(screen.queryByRole('link')).toBeNull();
        expect(screen.getByText('Ann Vale')).toBeInTheDocument();
    });

    it('is plain text outside the shell\'s chip links: a roster member, the gate open, still never links or peeks', () => {
        render(<MemberChipRosterContext value={roster()}><MemberChip userId={1} density="row" now={NOW} /></MemberChipRosterContext>);
        expect(screen.queryByRole('link')).toBeNull();
        expect(screen.getByText('Ann Vale')).toBeInTheDocument();
        // The chip asked nothing of the app: the gate is the shell's question.
        expect(h.askedViews).toEqual([]);
    });

    it('never resolves an unknown id: the value glyph, and nothing is fetched', () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.reject(new Error('no fetch')));
        const { container } = renderIn(<MemberChip userId={999} density="row" now={NOW} />);
        expect(container.textContent).toBe('·');
        expect(screen.queryByRole('link')).toBeNull();
        expect(fetchSpy).not.toHaveBeenCalled();
        fetchSpy.mockRestore();
    });
});

describe('the duty pip', () => {
    it.each([
        ['available', 'Available'],
        ['tasked', 'Tasked'],
        ['lapsed', 'Lapsed'],
    ] as const)('%s reads %s (the word is there for a reader who cannot see the hue)', (state, word) => {
        const { container } = renderIn(<MemberChip userId={1} density="row" now={NOW} shift={shift({ userId: 1, state })} />);
        const pip = container.querySelector('[data-pip]') as HTMLElement;
        expect(pip.getAttribute('data-pip')).toBe(word);
        expect(within(pip).getByText(word)).toHaveClass('sr-only');
    });

    it('Lapsed is hatched, not a hue; only Available breathes', () => {
        const lapsed = renderIn(<MemberChip userId={1} density="row" now={NOW} shift={shift({ userId: 1, state: 'lapsed' })} />);
        const pipL = lapsed.container.querySelector('[data-pip]') as HTMLElement;
        expect(pipL.className).toMatch(/sf-hatch/);
        expect(pipL.className).not.toMatch(/animate/);
        lapsed.unmount();
        const avail = renderIn(<MemberChip userId={1} density="row" now={NOW} shift={shift({ userId: 1, state: 'available' })} />);
        expect((avail.container.querySelector('[data-pip]') as HTMLElement).className).toMatch(/motion-safe:animate-pulse-live/);
    });

    it('reads the clock here: an available row whose end has passed is Lapsed', () => {
        const { container } = renderIn(<MemberChip userId={1} density="row" now={NOW} shift={shift({ userId: 1, state: 'available', endsAt: new Date(NOW - 60_000).toISOString() })} />);
        expect(container.querySelector('[data-pip]')?.getAttribute('data-pip')).toBe('Lapsed');
    });

    it('defaults to the board\'s shift, and draws none when the board is not a reading (mode off / unknown / withheld)', () => {
        const board = [shift({ userId: 1, state: 'tasked' })];
        const on = renderIn(<MemberChip userId={1} density="row" now={NOW} />, roster({}, board));
        expect(on.container.querySelector('[data-pip]')?.getAttribute('data-pip')).toBe('Tasked');
        on.unmount();
        const off = renderIn(<MemberChip userId={1} density="row" now={NOW} />, roster({ shiftsVisible: false }, board));
        expect(off.container.querySelector('[data-pip]')).toBeNull();
    });

    it('draws none for Off (no lease) and when the caller passes null', () => {
        const a = renderIn(<MemberChip userId={1} density="row" now={NOW} />, roster({}, []));
        expect(a.container.querySelector('[data-pip]')).toBeNull();
        a.unmount();
        const b = renderIn(<MemberChip userId={1} density="row" now={NOW} shift={null} />, roster({}, [shift({ userId: 1, state: 'available' })]));
        expect(b.container.querySelector('[data-pip]')).toBeNull();
    });
});

describe('the peek (hover AND focus, pointer:fine only; a tap always navigates)', () => {
    const peek = () => document.querySelector('[data-member-peek]');

    it('opens on hover after the delay with the card, stays while hovered, and closes on leaving', () => {
        vi.useFakeTimers();
        setHover(true);
        renderIn(<MemberChip userId={1} density="inline" now={NOW} shift={shift({ userId: 1, state: 'available', capability: 'Escort' })} />);
        const wrap = document.querySelector('[data-member-chip]') as HTMLElement;
        fireEvent.mouseEnter(wrap);
        expect(peek()).toBeNull();
        act(() => { vi.advanceTimersByTime(400); });
        const panel = peek() as HTMLElement;
        expect(panel).not.toBeNull();
        expect(panel).toHaveAttribute('role', 'tooltip');
        expect(within(panel).getByText('Ensign · Alpha Wing · 5y 2m')).toBeInTheDocument();
        expect(screen.getByRole('link')).toHaveAttribute('aria-describedby', panel.id);
        fireEvent.mouseLeave(wrap);
        act(() => { vi.advanceTimersByTime(200); });
        expect(peek()).toBeNull();
    });

    it('opens on keyboard focus at once, and Escape dismisses it', () => {
        renderIn(<MemberChip userId={1} density="row" now={NOW} />);
        act(() => { screen.getByRole('link').focus(); });
        expect(peek()).not.toBeNull();
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(peek()).toBeNull();
        act(() => { screen.getByRole('link').blur(); });
        expect(peek()).toBeNull();
    });

    it('the focus a mouse press leaves behind does not open it (only the keyboard\'s does)', () => {
        renderIn(<MemberChip userId={1} density="row" now={NOW} />);
        const link = screen.getByRole('link');
        fireEvent.mouseDown(link);
        act(() => { link.focus(); });
        expect(peek()).toBeNull();
        act(() => { link.blur(); });
        act(() => { link.focus(); });
        expect(peek()).not.toBeNull();
    });

    it('a touch pointer never opens it on hover, and the tap still navigates', () => {
        vi.useFakeTimers();
        setHover(false);
        renderIn(<MemberChip userId={1} density="row" now={NOW} />);
        const wrap = document.querySelector('[data-member-chip]') as HTMLElement;
        fireEvent.mouseEnter(wrap);
        act(() => { vi.advanceTimersByTime(1000); });
        expect(peek()).toBeNull();
        fireEvent.click(screen.getByRole('link'));
        expect(h.viewMemberProfile).toHaveBeenCalledTimes(1);
    });

    it('has no peek on the card density (the card IS the peek), with peek={false}, or on plain text', () => {
        const card = renderIn(<MemberChip userId={1} density="card" now={NOW} />);
        act(() => { screen.getByRole('link').focus(); });
        expect(peek()).toBeNull();
        card.unmount();
        const off = renderIn(<MemberChip userId={1} density="row" peek={false} now={NOW} />);
        act(() => { screen.getByRole('link').focus(); });
        expect(peek()).toBeNull();
        off.unmount();
        h.canOpen = false;
        renderIn(<MemberChip userId={1} density="row" now={NOW} />);
        expect(document.querySelector('[data-member-chip] a')).toBeNull();
    });
});

describe('it renders only chip fields', () => {
    it('shows none of reputation, a rating, VIP, clearance, conduct, the tier, a timezone, a Discord id or notes — row, card and peek', () => {
        renderIn(
            <>
                <MemberChip userId={1} density="row" now={NOW} />
                <MemberChip userId={1} density="card" now={NOW} />
                <MemberChip person={ann as unknown as MemberChipData} density="card" now={NOW} />
            </>,
        );
        act(() => { screen.getAllByRole('link')[0].focus(); });
        expect(document.querySelector('[data-member-peek]')).not.toBeNull();
        const text = document.body.textContent ?? '';
        for (const leak of ['987654', '4.73', 'COSMIC', 'CONDUCT-REASON', 'Admin', 'Europe/London', 'DISCORD-998877', 'ADMIN-NOTE', 'PERSONNEL-NOTE', 'VIP', 'annv']) {
            expect(text, leak).not.toContain(leak);
        }
        expect(document.body.innerHTML).not.toMatch(/987654|DISCORD-998877|ADMIN-NOTE|Europe\/London/);
    });
});

describe('a withheld person', () => {
    it('is hatched, the same size, says Withheld with the reason, and names nobody', () => {
        const { container } = renderIn(<MemberChip userId={1} density="row" withheld={{ reason: 'Outside your access' }} now={NOW} />);
        expect(screen.getByText('Withheld')).toBeInTheDocument();
        expect(screen.getByText('Outside your access')).toBeInTheDocument();
        const hatch = container.querySelector('.sf-hatch') as HTMLElement;
        expect(hatch.style.width).toBe('26px');
        expect(container.textContent).not.toContain('Ann');
        expect(screen.queryByRole('link')).toBeNull();
        expect(container.innerHTML).not.toMatch(/blur/);
    });
});

describe('MemberAvatar', () => {
    it('names itself only when asked (a stack of faces with no printed names)', () => {
        render(<MemberAvatar person={{ name: 'Ann Vale', avatarUrl: null }} size={28} label="Ann Vale, lead" />);
        expect(screen.getByRole('img', { name: 'Ann Vale, lead' })).toBeInTheDocument();
    });
});

// A linked chip starts the record's CODE when it is about to be used (a resting pointer, the focus, a press), through
// lib/screenPreload.ts's one door, and never its data; the record's read starts with the press itself, in navigation.
describe('the record\'s code on intent', () => {
    const recordCode = () => {
        const c = { here: false, preload: vi.fn(async () => { c.here = true; }), isLoaded: () => c.here };
        return c;
    };
    afterEach(async () => {
        const { registerViewCode } = await import('../lib/screenPreload');
        registerViewCode({}, {});
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('a resting pointer or the focus on a linked chip starts member-record\'s code once each, and fetches nothing', async () => {
        const { registerViewCode, HOVER_MS } = await import('../lib/screenPreload');
        const code = recordCode();
        const other = recordCode();
        registerViewCode({ 'member-record': code, me: other }, {});
        const fetchSpy = vi.fn(() => Promise.reject(new Error('no fetch')));
        vi.stubGlobal('fetch', fetchSpy);
        vi.useFakeTimers();
        renderIn(<MemberChip userId={1} density="row" now={NOW} />);
        const link = screen.getByRole('link', { name: "Open Ann Vale's record" });
        fireEvent.pointerEnter(link);
        act(() => { vi.advanceTimersByTime(HOVER_MS); });
        expect(code.preload).toHaveBeenCalledTimes(1);
        fireEvent.pointerLeave(link);
        fireEvent.focus(link);
        expect(code.preload).toHaveBeenCalledTimes(2);
        expect(other.preload).not.toHaveBeenCalled();
        // Code only: no read, and no navigation, until the press.
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(h.viewMemberProfile).not.toHaveBeenCalled();
    });

    it('an unlinked chip (the viewer cannot open records) starts nothing', async () => {
        const { registerViewCode, HOVER_MS } = await import('../lib/screenPreload');
        const code = recordCode();
        registerViewCode({ 'member-record': code }, {});
        h.canOpen = false;
        vi.useFakeTimers();
        const { container } = renderIn(<MemberChip userId={1} density="row" now={NOW} />);
        const chip = container.querySelector('[data-member-chip]') as HTMLElement;
        fireEvent.pointerEnter(chip);
        fireEvent.pointerDown(chip);
        fireEvent.focus(chip);
        act(() => { vi.advanceTimersByTime(HOVER_MS * 2); });
        expect(code.preload).not.toHaveBeenCalled();
    });
});
